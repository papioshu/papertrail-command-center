//! D062: people form a team; the team owns its workspaces and everyone on it is in all of them.
mod common;
use common::*;
use serde_json::json;

#[test]
fn a_team_shares_its_people_roles_and_removals_across_its_workspaces() {
    let fx = fixture();
    let ws = fx.ws.clone();
    let (ws2, inv) = ptcc_hub::api::new_workspace(&fx.hub.db.lock().unwrap(), "BOMBSQUAD").unwrap();
    assert_eq!(fx.call("POST", "/v1/redeem", Some("owner"), json!({ "token": inv })).code, 200);
    // One team for Paper's workspaces; the outsider's OARA is its own team.
    let me = fx.call("GET", "/v1/me", Some("owner"), json!({}));
    let teams: Vec<_> = me.body["workspaces"].as_array().unwrap().iter().map(|w| w["team"]["id"].clone()).collect();
    assert!(teams.len() == 2 && teams[0] == teams[1] && teams[0].is_string(), "{me:?}");
    let team = teams[0].as_str().unwrap().to_string();
    assert_eq!(me.body["workspaces"][0]["team"]["name"], "Rich's team");
    let out = fx.call("GET", "/v1/me", Some("outsider"), json!({}));
    assert_ne!(out.body["workspaces"][0]["team"]["id"], team.as_str());

    // A new invitation to either workspace puts the newcomer in both.
    let inv = fx.call("POST", &format!("/v1/workspaces/{ws2}/invitations"), Some("owner"), json!({ "role": "contributor" }));
    let r = fx.hub.handle("POST", "/v1/redeem", None, json!({ "token": inv.body["token"], "name": "Hokage" }).to_string().as_bytes());
    let tok = format!("Bearer {}", r.body["device"]["token"].as_str().unwrap());
    let hokage = r.body["user_id"].as_str().unwrap().to_string();
    for w in [&ws, &ws2] {
        assert_eq!(fx.hub.handle("GET", &format!("/v1/workspaces/{w}"), Some(&tok), b"").body["role"], "contributor", "{w}");
    }

    // A role change is made team-wide.
    assert_eq!(fx.call("PATCH", &format!("/v1/workspaces/{ws}/members/{hokage}"), Some("owner"), json!({ "role": "editor" })).code, 200);
    assert_eq!(fx.hub.handle("GET", &format!("/v1/workspaces/{ws2}"), Some(&tok), b"").body["role"], "editor");

    // Renaming: owners only.
    assert_eq!(fx.call("PATCH", &format!("/v1/teams/{team}"), Some("admin"), json!({ "name": "Crew" })).code, 404);
    assert_eq!(fx.call("PATCH", &format!("/v1/teams/{team}"), Some("owner"), json!({ "name": "Papertrail Crew" })).code, 200);
    assert_eq!(fx.call("GET", "/v1/me", Some("admin"), json!({})).body["workspaces"][0]["team"]["name"], "Papertrail Crew");

    // Off the team: out of every workspace at once, and keys that reached them stop.
    let key = fx.call("POST", &format!("/v1/people/{hokage}/api-keys"), Some("owner"), json!({ "name": "Dash", "access": "read", "workspaces": [ws, ws2] }));
    let key = format!("Bearer {}", key.body["token"].as_str().unwrap());
    assert_eq!(fx.call("DELETE", &format!("/v1/teams/{team}/members/{hokage}"), Some("admin"), json!({})).code, 403, "owner only");
    assert_eq!(fx.call("DELETE", &format!("/v1/teams/{team}/members/{hokage}"), Some("owner"), json!({})).code, 200);
    for w in [&ws, &ws2] {
        assert_eq!(fx.hub.handle("GET", &format!("/v1/workspaces/{w}"), Some(&tok), b"").code, 404);
    }
    assert_eq!(fx.hub.handle("GET", "/v1/me", Some(&key), b"").code, 401);
    assert_eq!(fx.call("DELETE", &format!("/v1/teams/{team}/members/{hokage}"), Some("owner"), json!({})).code, 404);
}

#[test]
fn existing_workspaces_form_their_owners_team_on_upgrade() {
    let fx = fixture();
    let (ws2, inv) = ptcc_hub::api::new_workspace(&fx.hub.db.lock().unwrap(), "BOMBSQUAD").unwrap();
    {
        // As before D062: a second workspace with only Paper in it and no teams at all.
        let c = fx.hub.db.lock().unwrap();
        c.execute_batch("UPDATE workspaces SET team_id = NULL; DELETE FROM teams;").unwrap();
    }
    assert_eq!(fx.call("POST", "/v1/redeem", Some("owner"), json!({ "token": inv })).code, 200);
    // Redeeming settles every loose workspace (startup does the same): FLY WING's people are now in BOMBSQUAD too.
    assert_eq!(fx.call("GET", &format!("/v1/workspaces/{ws2}"), Some("editor"), json!({})).body["role"], "editor");
    let n: i64 = fx.hub.db.lock().unwrap().query_row("SELECT count(DISTINCT team_id) FROM workspaces WHERE team_id IS NOT NULL", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 2, "Paper's team and the outsider's");
}

#[test]
fn a_handed_over_workspace_leaves_the_team_so_its_new_owner_cant_reach_the_rest() {
    let fx = fixture();
    let ws = fx.ws.clone();
    let (ws2, inv) = ptcc_hub::api::new_workspace(&fx.hub.db.lock().unwrap(), "BOMBSQUAD").unwrap();
    assert_eq!(fx.call("POST", "/v1/redeem", Some("owner"), json!({ "token": inv })).code, 200);
    let admin = fx.user("admin").to_string();
    assert_eq!(fx.call("POST", &format!("/v1/workspaces/{ws2}/transfer"), Some("owner"), json!({ "user_id": admin })).code, 200);
    let me = fx.call("GET", "/v1/me", Some("admin"), json!({}));
    let team = |w: &str| me.body["workspaces"].as_array().unwrap().iter().find(|x| x["id"] == w).unwrap()["team"]["id"].clone();
    assert_ne!(team(&ws), team(&ws2));
    // The new owner invites a stranger into BOMBSQUAD: FLY WING (still Paper's) doesn't get them.
    let inv = fx.call("POST", &format!("/v1/workspaces/{ws2}/invitations"), Some("admin"), json!({ "role": "editor" }));
    let r = fx.hub.handle("POST", "/v1/redeem", None, json!({ "token": inv.body["token"], "name": "Stranger" }).to_string().as_bytes());
    let tok = format!("Bearer {}", r.body["device"]["token"].as_str().unwrap());
    assert_eq!(fx.hub.handle("GET", &format!("/v1/workspaces/{ws2}"), Some(&tok), b"").code, 200);
    assert_eq!(fx.hub.handle("GET", &format!("/v1/workspaces/{ws}"), Some(&tok), b"").code, 404);
}
