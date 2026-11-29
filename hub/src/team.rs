//! Teams (D062): people form a team first; the team owns its workspaces and everyone on it is in every one of them,
//! with their team role. A workspace joins its owner's team when its owner is known. Taking someone out of one
//! workspace leaves a revoked row there, so filling the team never puts them back. Every workspace of a team has the
//! same owner (settle files by owner; a transfer moves the workspace to a team of its own), so a fill only ever spreads
//! what that owner already decided.
use crate::store::{err, new_id, now, R};
use rusqlite::{params, Connection, OptionalExtension};

/// The team a workspace belongs to.
pub fn of(c: &Connection, ws: &str) -> R<Option<String>> {
    c.query_row("SELECT team_id FROM workspaces WHERE id = ?1", [ws], |r| r.get(0)).optional().map(Option::flatten).map_err(err)
}

/// The team's live workspaces.
pub fn workspaces(c: &Connection, team: &str) -> R<Vec<String>> {
    let mut st = c.prepare("SELECT id FROM workspaces WHERE team_id = ?1 AND deleted = 0 ORDER BY name").map_err(err)?;
    let v = st.query_map([team], |r| r.get(0)).and_then(Iterator::collect).map_err(err);
    v
}

/// Puts every workspace that has an owner but no team into its owner's team (a new team if the owner has none),
/// then fills that team. Idempotent; runs at startup and after an invitation is redeemed.
pub fn settle(c: &Connection) -> R<()> {
    let mut st = c
        .prepare(
            "SELECT w.id, m.user_id, u.name FROM workspaces w JOIN memberships m ON m.workspace_id = w.id AND m.role = 'owner' AND m.revoked = 0
             JOIN users u ON u.id = m.user_id WHERE w.team_id IS NULL AND w.deleted = 0 GROUP BY w.id ORDER BY w.created_at, w.id",
        )
        .map_err(err)?;
    let loose: Vec<(String, String, String)> = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).and_then(Iterator::collect).map_err(err)?;
    for (ws, owner, name) in loose {
        let team: Option<String> = c
            .query_row(
                "SELECT w.team_id FROM workspaces w JOIN memberships m ON m.workspace_id = w.id AND m.user_id = ?1 AND m.role = 'owner' AND m.revoked = 0
                 WHERE w.team_id IS NOT NULL AND w.deleted = 0 ORDER BY w.created_at LIMIT 1",
                [&owner],
                |r| r.get(0),
            )
            .optional()
            .map_err(err)?;
        let team = match team {
            Some(t) => t,
            None => {
                let t = new_id("t")?;
                c.execute("INSERT INTO teams(id, name, created_at) VALUES(?1,?2,?3)", params![t, format!("{name}'s team"), now()]).map_err(err)?;
                t
            }
        };
        c.execute("UPDATE workspaces SET team_id = ?1 WHERE id = ?2", params![team, ws]).map_err(err)?;
        fill(c, &team)?;
    }
    Ok(())
}

/// Everyone active in any of the team's workspaces gets a membership in each one they have no row in yet, with
/// their highest role elsewhere on the team (an owner elsewhere comes in as admin) and that role's title. Someone
/// let into only some projects of a workspace stays where they were put.
/// Returns how many memberships were added.
pub fn fill(c: &Connection, team: &str) -> R<usize> {
    let mut st = c
        .prepare(
            "SELECT m.user_id, CASE m.role WHEN 'owner' THEN 'admin' ELSE m.role END, CASE m.role WHEN 'owner' THEN NULL ELSE m.title END
             FROM memberships m JOIN workspaces w ON w.id = m.workspace_id AND w.team_id = ?1 AND w.deleted = 0
             JOIN users u ON u.id = m.user_id AND u.revoked = 0
             WHERE m.revoked = 0 AND m.scope IS NULL
             ORDER BY m.user_id, CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'editor' THEN 2 WHEN 'contributor' THEN 3 ELSE 4 END",
        )
        .map_err(err)?;
    let rows: Vec<(String, String, Option<String>)> = st.query_map([team], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).and_then(Iterator::collect).map_err(err)?;
    let mut added = 0;
    let mut last = String::new();
    for (user, role, title) in rows {
        if user == last {
            continue; // first row per person is their highest role
        }
        last = user.clone();
        for ws in workspaces(c, team)? {
            added += c
                .execute(
                    // A named role travels only where the workspace has one by that name at the same level.
                    "INSERT OR IGNORE INTO memberships(workspace_id, user_id, role, title, created_at)
                     VALUES(?1, ?2, ?3, (SELECT name FROM roles WHERE workspace_id = ?1 AND name = ?4 AND base = ?3), ?5)",
                    params![ws, user, role, title, now()],
                )
                .map_err(err)?;
        }
    }
    Ok(added)
}
