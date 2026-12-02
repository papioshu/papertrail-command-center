import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { api, dashboardClosed, on, onConnection, openOnPc, PHONE, phonePaired, TEAMMATE, teamTools, type LaunchReq, type Row } from "./api";
import { ago, Barcode, Boundary, LaunchDialog, NavCtx, useAsync, type View } from "./ui";
import Overview from "./views/Overview";
import Login from "./Login";

// Heavy views load only when opened.
const Projects = lazy(() => import("./views/Projects"));
const Workspace = lazy(() => import("./views/Workspace"));
const Agents = lazy(() => import("./views/Agents"));
const Launchpad = lazy(() => import("./views/Launchpad"));
const Graph = lazy(() => import("./views/Graph"));
const Discovery = lazy(() => import("./views/Discovery"));
const Timeline = lazy(() => import("./views/Timeline"));
const Settings = lazy(() => import("./views/Settings"));
const Actions = lazy(() => import("./views/Actions"));
const Chat = lazy(() => import("./views/Chat"));
const Team = lazy(() => import("./views/Team"));
const Calendar = lazy(() => import("./views/Calendar"));
import { syncTeamCalendars } from "./calsync";
import GhostButton from "./Ghost";

// PapertrailOS bracketed bottom navigation.
// Every view stays; grouped so the bar reads as four kinds of place instead of twelve equal words.
/* Navigation (owner 2026-12-02: "make it obvious where to go and how to get back"): five sections plus Settings
   instead of twelve equal buttons. Every page is still here: a section's pages show as tabs in the bar at the top
   of the page, with Back and a breadcrumb. Home stays bare so the worlds are the centrepiece. */
const SECTIONS: { id: string; label: string; hint: string; views: [View, string][] }[] = [
  { id: "home", label: "HOME", hint: "The three worlds", views: [["overview", "Home"]] },
  { id: "work", label: "WORK", hint: "Projects, action items, calendar", views: [["projects", "Projects"], ["actions", "Action items"], ["calendar", "Calendar"]] },
  { id: "team", label: "TEAM", hint: "Team workspaces, boards, media, chat", views: [["team", "Workspaces"], ["chat", "Chat"]] },
  { id: "agents", label: "AGENTS", hint: "Agents and launches", views: [["agents", "Agents"], ["launchpad", "Launchpad"]] },
  { id: "intel", label: "INTEL", hint: "Graph, discovery, timeline", views: [["graph", "The Graph"], ["discovery", "Discovery"], ["timeline", "Timeline"]] },
  { id: "system", label: "SETTINGS", hint: "Settings", views: [["settings", "Settings"]] },
];
const sectionOf = (v: View) => (v === "workspace" ? SECTIONS[0] : SECTIONS.find((s) => s.views.some(([k]) => k === v)) ?? SECTIONS[0]);
const labelOf = (v: View) => (v === "workspace" ? "Workspace" : SECTIONS.flatMap((s) => s.views).find(([k]) => k === v)?.[1] ?? v);

function SectionBar({ view, params, crumb, nav, back, canBack }: { view: View; params: Row; crumb: string | null; nav: (v: View, p?: Row) => void; back: () => void; canBack: boolean }) {
  if (view === "overview") return null;
  const s = sectionOf(view);
  const pages = s.views.filter(([k]) => !PHONE || k === "team" || PHONE_VIEWS.includes(k));
  const deep = crumb ?? (view === "projects" && params.id ? String(params.id) : view === "workspace" && params.ws ? String(params.ws) : null);
  return (
    <div className="secbar">
      <button className="btn sm ghost" onClick={back} title={canBack ? "Back to the previous page (mouse back button, or Esc on a detail page)" : "Back to Home"}>← {canBack ? "Back" : "Home"}</button>
      <nav className="crumbs" aria-label="You are here">
        <button onClick={() => nav("overview")}>Home</button><span>›</span>
        {s.id !== "home" && <><button onClick={() => nav(s.views[0][0])}>{s.label}</button><span>›</span></>}
        {deep ? <><button onClick={() => nav(view)}>{labelOf(view)}</button><span>›</span><b>{deep}</b></> : <b>{labelOf(view)}</b>}
      </nav>
      {pages.length > 1 && (
        <div className="subtabs sec" role="tablist" aria-label={s.label}>
          {pages.map(([k, l]) => <button key={k} role="tab" aria-selected={view === k} className={view === k ? "on" : ""} onClick={() => nav(k)}>{l}</button>)}
        </div>
      )}
    </div>
  );
}

/** TEAM from the phone or Paper's Command Center (D057): workspaces are edited on the team page, signed in as
 *  yourself, so edits carry your own name and role (this view speaks for Paper's PC and only reads). */
function TeamHandoff() {
  const url = useAsync(() => (TEAMMATE ? Promise.resolve(teamTools()) : api.settings().then((s) => (s.ghost_url ? `${s.ghost_url}/?stay=1` : null))), []).data;
  useEffect(() => { if (url) location.href = url; }, [url]);
  return <div className="empty">{url === null ? "The team page needs Tailscale HTTPS on the PC." : "Opening your workspaces…"}</div>;
}

function Search({ go }: { go: (v: View, p: Row) => void }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Row[]>([]);
  useEffect(() => {
    if (q.trim().length < 2) return setHits([]);
    const t = setTimeout(() => api.search(q).then(setHits, () => setHits([])), 180);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <div className="search" style={{ position: "relative" }}>
      <input className="input" style={{ width: "100%" }} placeholder="Search the paper trail…" value={q} onChange={(e) => setQ(e.target.value)} />
      {hits.length > 0 && (
        <div className="card" style={{ position: "absolute", top: 38, right: 0, width: 480, maxHeight: 440, overflow: "auto", zIndex: 30, padding: "4px 14px" }}>
          {hits.map((h, i) => (
            <div key={i} className="li click" onClick={() => { setQ(""); go(h.kind === "project" ? "projects" : "timeline", h.kind === "project" ? { id: h.project_id } : { project: h.project_id, q }); }}>
              <span className="chip">{h.kind}</span>
              <span className="small">{h.snip}</span>
              <span className="dim small">{h.project}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// Phone (D027): read views only. Anything else stays on the PC.
const PHONE_VIEWS: View[] = ["overview", "workspace", "projects", "timeline", ...(TEAMMATE ? [] : (["chat", "agents"] as View[]))];

/** Top-bar update button (D042): checks the team hub at launch and every 30 min, lights up when a build is waiting. */
function UpdateButton() {
  const [ready, setReady] = useState(false);
  const [label, setLabel] = useState("Update");
  const check = (quiet: boolean) => api.updateCheck().then(
    (r) => { setReady(!!r.available); if (!quiet) setLabel(r.available ? "Update" : r.published ? "Up to date" : "No build yet"); },
    (e) => { if (!quiet) alertless(String(e)); });
  useEffect(() => { check(true); const t = setInterval(() => check(true), 30 * 60_000); return () => clearInterval(t); }, []);
  useEffect(() => { if (label === "Update" || label === "Updating…") return; const t = setTimeout(() => setLabel("Update"), 4000); return () => clearTimeout(t); }, [label]);
  const click = () => {
    if (!ready) return void check(false);
    setLabel("Updating…");
    api.updateInstall().catch((e) => { setLabel("Update"); alertless(String(e)); });
  };
  if (!ready) return null; // checking by hand lives in the System menu
  return (
    <button className={`btn sm desk-only${ready ? " primary" : ""}`} onClick={click} disabled={label === "Updating…"}
      title={ready ? "A new build is ready: installs it and reopens the app" : "Check your team's hub for a new build"}>
      {ready && label === "Update" ? "UPDATE READY" : label}
    </button>
  );
}

type SavedChat = { name: string; url: string };

/** Chat slide-out button + saved chats (a group DM, a channel): pick one to open the panel right on it. */
function ChatButton() {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<SavedChat[]>([]);
  const [name, setName] = useState("");
  const [unread, setUnread] = useState(false);
  useEffect(() => { const u = on("chat-unread", setUnread); return () => { u.then((f) => f()); }; }, []);
  const fail = (e: unknown) => alertless(String(e));
  useEffect(() => { if (open) api.settings().then((s) => setSaved((s.chat_saved as SavedChat[]) ?? []), fail); }, [open]);
  const store = (next: SavedChat[]) => api.saveSettings({ chat_saved: next }).then(() => setSaved(next), fail);
  const save = () => api.chatCurrent().then((url) => { store([...saved.filter((c) => c.url !== url), { name: name.trim() || "Chat", url }]); setName(""); }, fail);
  return (
    <div className="row" style={{ position: "relative", gap: 4 }}>
      <button className="btn sm" style={{ position: "relative" }} onClick={() => api.toggleChat().catch(fail)}
        title={unread ? "New messages" : "Chat sidebar (Discord by default; set the URL in Settings)"} aria-label={unread ? "Chat, new messages" : "Chat"}>
        Chat{unread && <span className="unread-dot" />}
      </button>
      <button className="btn sm" onClick={() => setOpen(!open)} aria-expanded={open} aria-label="Saved chats" title="Saved chats">▾</button>
      {open && (
        <div className="card" style={{ position: "absolute", top: 38, right: 0, width: 320, zIndex: 30, padding: "8px 12px" }}>
          {saved.length === 0 && <div className="dim small">No saved chats yet. Open a chat in the panel (a group DM, a channel), name it below and save it.</div>}
          {saved.map((c) => (
            <div key={c.url} className="li click" onClick={() => { setOpen(false); api.toggleChat(false, c.url).catch(fail); }}>
              <span className="small">{c.name}</span>
              <span style={{ flex: 1 }} />
              <button className="btn sm ghost" aria-label={`Remove ${c.name}`} onClick={(e) => { e.stopPropagation(); store(saved.filter((x) => x.url !== c.url)); }}>✕</button>
            </div>
          ))}
          <div className="row" style={{ marginTop: 8, gap: 6 }}>
            <input className="input" style={{ flex: 1 }} aria-label="Saved chat name" placeholder="Name, e.g. Team DM" value={name}
              onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && save()} />
            <button className="btn sm" onClick={save}>Save open chat</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** System status, with the utility actions folded in (owner 2026-12-01: fewer loud buttons up top). */
function SystemMenu({ busy, offline, status, lastRefresh }: { busy: boolean; offline: number; status: Row; lastRefresh: string | null }) {
  const [open, setOpen] = useState(false);
  const [upd, setUpd] = useState("");
  // ONLINE means this PC is on Tailscale (teammates and phones reach it only then). Checked every 15 s and on focus.
  const [ts, setTs] = useState<boolean | null>(null);
  useEffect(() => {
    if (PHONE) return; // the phone shows its own link to the PC (RECONNECTING)
    const check = () => { api.tailscaleUp().then(setTs, () => setTs(false)); };
    check();
    const t = setInterval(check, 15_000);
    window.addEventListener("focus", check);
    return () => { clearInterval(t); window.removeEventListener("focus", check); };
  }, []);
  const down = !PHONE && ts === false;
  const text = offline ? "RECONNECTING" : down ? "DISCONNECTED" : busy ? `${String(status.stage ?? status.state).toUpperCase()}${status.total ? ` ${status.done}/${status.total}` : ""}` : status.state === "error" ? "DEGRADED" : "ONLINE";
  const inner = (
    <>
      <div className="label" style={{ fontSize: 9 }}>System status</div>
      <div className="v"><span className={`dot ${down ? "err" : busy || offline ? "busy" : status.state === "error" ? "err" : ""}`} />{text}</div>
    </>
  );
  if (PHONE) return <div className="sysstat">{inner}</div>;
  const check = () => { setUpd("Checking…"); api.updateCheck().then((r) => setUpd(r.available ? "A new build is ready: use UPDATE READY up top" : r.published ? "Up to date" : "No team build published yet"), (e) => setUpd(String(e))); };
  return (
    <div className="sysstat" style={{ position: "relative" }}>
      <button className="sysbtn" onClick={() => setOpen(!open)} aria-expanded={open} title="System: re-index, updates">{inner}</button>
      {open && (
        <div className="card sysmenu" onMouseLeave={() => setOpen(false)}>
          {down && <div className="small" style={{ color: "var(--signal)" }}>Tailscale is off on this PC: phones and teammates can't reach it. Turn it on from the tray (or TEAM).</div>}
          <div className="dim small">Indexed {lastRefresh ? ago(lastRefresh) : "not yet"}</div>
          <button className="btn sm" disabled={busy} onClick={() => { api.refresh(); setOpen(false); }} title="Re-index projects, git and sessions">Re-index now</button>
          <button className="btn sm" onClick={check}>Check for updates</button>
          {upd && <div className="small">{upd}</div>}
        </div>
      )}
    </div>
  );
}

function Unpaired() {
  return (
    <div className="login"><div className="login-panel" style={{ textAlign: "center" }}>
      <div className="display" style={{ fontSize: 18, letterSpacing: ".2em" }}>Pair this phone</div>
      <div className="small">On the PC open <b>Settings › Phone access</b>, choose <b>Pair a phone</b>, then scan the QR code with this phone's camera.</div>
      <div className="dim small">Tailscale must be on, on this phone and on the PC.</div>
    </div></div>
  );
}

/** Phone: a slim bar while the PC can't be reached. The page keeps showing what it had; calls resume on their own. */
function Reconnecting() {
  const [since, setSince] = useState(0);
  const [, tick] = useState(0);
  const [opening, setOpening] = useState<string | null>(null);
  useEffect(() => onConnection((t) => { setSince(t); if (!t) setOpening(null); }), []);
  useEffect(() => { if (!since) return; const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, [since]);
  if (!since) return null;
  const s = Math.round((Date.now() - since) / 1000);
  if (dashboardClosed()) {
    const open = async () => { setOpening("Starting the dashboard on your PC…"); const e = await openOnPc(); if (e) setOpening(e); };
    return (
      <div className="reconnect" role="status">
        <span className="dot busy" />{opening ?? "The dashboard is closed on your PC."}
        {opening !== "Starting the dashboard on your PC…" && <button className="btn sm" style={{ marginLeft: 10 }} onClick={open}>Open it</button>}
      </div>
    );
  }
  return (
    <div className="reconnect" role="status">
      <span className="dot busy" />Reconnecting to your PC…{s >= 15 ? " Check that Tailscale is on, on this phone and on the PC." : ""}
    </div>
  );
}

// Phone: where you were, so a tab Android reloads in the background reopens on the same page or chat.
const SPOT = "pt-phone-spot";
const savedSpot = (): { view: View; params: Row } | null => {
  if (!PHONE) return null;
  try { const s = JSON.parse(localStorage.getItem(SPOT) ?? "null"); return s && PHONE_VIEWS.includes(s.view) ? s : null; } catch { return null; }
};

// Errors surface in the status bar, never as blocking browser dialogs.
let alertless: (m: string) => void = () => {};

export default function App() {
  const [view, setView] = useState<View>(() => savedSpot()?.view ?? "overview");
  // undefined = checking; null = not signed in (login shows until signed in or skipped)
  const [me, setMe] = useState<Row | null | undefined>(undefined);
  // Solo use for now (owner 2026-11-03): no sign-in screen at launch; "Sign in" in the top bar still opens it.
  const [gate, setGate] = useState(false);
  useEffect(() => { api.team().then((t) => { setMe(t.me); if (t.me) setGate(false); }, () => setMe(null)); }, []);
  const [params, setParams] = useState<Row>(() => savedSpot()?.params ?? {});
  useEffect(() => { if (PHONE) localStorage.setItem(SPOT, JSON.stringify({ view, params })); }, [view, params]);
  // Team calendars (D048) stay current while the app runs; a no-op unless this PC connected Google and mapped one.
  useEffect(() => { if (PHONE) return; const run = () => { syncTeamCalendars().catch(() => {}); }; const t0 = setTimeout(run, 20_000); const t = setInterval(run, 10 * 60_000); return () => { clearTimeout(t0); clearInterval(t); }; }, []);
  const [status, setStatus] = useState<Row>({ state: "idle" });
  const [lastRefresh, setLastRefresh] = useState<string | null>(null);
  const [launching, setLaunching] = useState<{ p: Row; agent?: "claude" | "codex"; mode?: LaunchReq["mode"]; preset?: string; task?: string } | null>(null);

  useEffect(() => {
    api.status().then((s) => { setStatus(s.status); setLastRefresh(s.last_refresh); }, () => {});
    const off = on("index-status", (s: Row) => {
      setStatus(s);
      if (s.state === "idle") setLastRefresh(s.at);
    });
    return () => { off.then((f) => f()); };
  }, []);

  const [notice, setNotice] = useState<string | null>(null);
  const [unpaired, setUnpaired] = useState(PHONE && !phonePaired());
  useEffect(() => { const f = () => setUnpaired(true); window.addEventListener("pt-unpaired", f); return () => window.removeEventListener("pt-unpaired", f); }, []);
  alertless = setNotice;
  const hist = useRef<{ view: View; params: Row }[]>([]);
  const [crumb, setCrumb] = useState<string | null>(null); // a detail page's name for the breadcrumb
  const [visit, setVisit] = useState(0); // every navigation remounts the page (a section click starts it fresh)
  const go = (v: View, p: Row) => { setView(v); setParams(p); setCrumb(null); setVisit((n) => n + 1); };
  const nav = (v: View, p: Row = {}) => {
    if (v !== view || JSON.stringify(p) !== JSON.stringify(params)) hist.current = [...hist.current.slice(-40), { view, params }];
    go(v, p);
  };
  const back = () => { const prev = hist.current.pop(); if (prev) go(prev.view, prev.params); else go("overview", {}); };
  // From a project page, Escape or the mouse "back" button returns to the dashboard home (the map).
  useEffect(() => {
    const detail = (view === "projects" && params.id) || view === "workspace";
    const key = (e: KeyboardEvent) => { if (detail && e.key === "Escape" && !document.querySelector(".scrim, .board-shell")) back(); };
    const mouse = (e: MouseEvent) => { if (e.button === 3) { e.preventDefault(); back(); } };
    window.addEventListener("keydown", key);
    window.addEventListener("mouseup", mouse);
    return () => { window.removeEventListener("keydown", key); window.removeEventListener("mouseup", mouse); };
  }, [view, params]);
  const launch = (p: Row, agent?: "claude" | "codex", mode?: LaunchReq["mode"], preset?: string, task?: string) => setLaunching({ p, agent, mode, preset, task });
  const busy = status.state === "indexing" || status.state === "discovery";
  const [offline, setOffline] = useState(0);
  useEffect(() => (PHONE ? onConnection(setOffline) : undefined), []);
  const blocked = PHONE && !PHONE_VIEWS.includes(view);
  const page = PHONE && view === "team" ? <TeamHandoff /> : blocked ? <div className="empty">This page is on the PC only. The phone is read-only.</div> : { overview: <Overview />, workspace: <Workspace />, projects: <Projects />, actions: <Actions />, team: <Team />, calendar: <Calendar />, chat: <Chat />, agents: <Agents />, launchpad: <Launchpad />, graph: <Graph />, discovery: <Discovery />, timeline: <Timeline />, settings: <Settings /> }[view];

  return (
    <NavCtx.Provider value={{ nav, params, launch, crumb: setCrumb }}>
      <div className="backdrop" />
      <div className="shell">
        <header className="topbar">
          <div className="wordmark" onClick={() => nav("overview")}>
            <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden><path d="M2 11 22 2l-6 20-4-8z" fill="var(--fg)" /><path d="m12 14 10-12-13 15z" fill="var(--violet-soft)" /></svg>
            <div>
              <div className="name">PAPERTRAIL // COMMAND CENTER</div>
              <div className="tag">TRACK. CONNECT. REMEMBER.</div>
            </div>
          </div>
          <div className="spacer" />
          <Search go={nav} />
          {PHONE ? null : me ? (
            <span className="userchip" title="Signed in: your name goes on action items">
              <span className="avatar" style={{ background: me.color }}>{String(me.name)[0]}</span>{me.name}
              <button className="btn sm ghost" onClick={() => api.logout().then(() => { setMe(null); setGate(true); })}>Lock</button>
            </span>
          ) : <button className="btn sm" onClick={() => setGate(true)}>Sign in</button>}
          {TEAMMATE && <a className="btn sm" href={teamTools()} title="Your workspaces, boards and tasks">Team tools ↩</a>}
          {PHONE ? null : <UpdateButton />}
          {PHONE ? null : <GhostButton />}
          {PHONE ? null : <ChatButton />}
          <SystemMenu busy={busy} offline={offline} status={status} lastRefresh={lastRefresh} />
          <div className="ptbadge">PT</div>
        </header>
        <main className="main">
          <SectionBar view={view} params={params} crumb={crumb} nav={nav} back={back} canBack={hist.current.length > 0} />
          <Boundary name={view} key={visit}>
            <Suspense fallback={<div className="skeleton" />}>{page}</Suspense>
          </Boundary>
        </main>
        <footer className="bottombar">
          <span>PAPERTRAIL CC v0.1.0</span>
          <Barcode value="papertrail-command-center" width={110} height={14} />
          <span>INDEXED {lastRefresh ? ago(lastRefresh).toUpperCase() : "PENDING"}</span>
          {status.state === "error" && <span style={{ color: "var(--signal)" }}>{String(status.message)}</span>}
          {notice && <span style={{ color: "var(--signal)", cursor: "pointer" }} onClick={() => setNotice(null)}>{notice} ✕</span>}
          <nav className="bnav">
            <span className="br">[</span>
            {SECTIONS.filter((g) => !PHONE || g.views.some(([k]) => k === "team" || PHONE_VIEWS.includes(k))).map((g) => (
              <button key={g.id} className={`sec-btn ${sectionOf(view).id === g.id ? "on" : ""}`} title={g.hint}
                onClick={() => nav(g.views.find(([k]) => !PHONE || k === "team" || PHONE_VIEWS.includes(k))?.[0] ?? g.views[0][0])}>{g.label}</button>
            ))}
            <span className="br">]</span>
          </nav>
        </footer>
      </div>
      {PHONE && <Reconnecting />}
      {unpaired && <Unpaired />}
      {gate && me !== undefined && <Login onDone={(m) => { setMe(m); setGate(false); }} />}
      {launching && <LaunchDialog project={launching.p} agent={launching.agent} mode={launching.mode} preset={launching.preset} task={launching.task} onClose={() => setLaunching(null)} />}
    </NavCtx.Provider>
  );
}
