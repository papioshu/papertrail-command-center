import { useEffect, useState } from "react";
import { api, type Row } from "../api";
import { ago, Card, DataTable, ErrBox, useAsync } from "../ui";

/** Phone access (D027): read-only, over Tailscale, one QR-paired key per phone. */
function PhoneAccess() {
  const st = useAsync(() => api.phoneStatus(), []);
  const [name, setName] = useState("Galaxy Z Fold");
  const [pair, setPair] = useState<{ url: string; qr_svg: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { const t = setInterval(st.reload, 5000); return () => clearInterval(t); }, [st.reload]);
  const d = st.data;
  const run = (f: Promise<unknown>) => { setErr(null); f.then(() => setTimeout(st.reload, 400), (e) => setErr(String(e))); };
  return (
    <Card title="Phone access · read-only">
      <div className="col">
        <label className="row"><input type="checkbox" checked={!!d?.enabled} onChange={(e) => { if (!e.target.checked) setPair(null); run(api.phoneSetEnabled(e.target.checked)); }} /> Let paired phones open this dashboard over Tailscale</label>
        {d?.enabled && !d.tailscale_ip && <div className="notice">Tailscale isn't signed in on this PC. Open Tailscale from the system tray and sign in. Install the Tailscale app on the phone and sign in with the same account.</div>}
        {d?.enabled && d.tailscale_ip && <div className="small">Phone address: <span className="mono">{d.url}</span>{d.listening?.some((a: string) => a.startsWith(d.tailscale_ip)) ? <span className="chip ok" style={{ marginLeft: 8 }}>listening</span> : <span className="chip warn" style={{ marginLeft: 8 }}>starting</span>}</div>}
        {d?.error && <ErrBox error={d.error} />}
        <div className="row wrap">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} aria-label="Phone name" />
          <button className="btn primary" disabled={!d?.enabled || !d?.tailscale_ip} onClick={() => { setErr(null); api.phonePair(name).then((r) => { setPair(r); st.reload(); }, (e) => setErr(String(e))); }}>Pair a phone</button>
        </div>
        {pair && (
          <div className="col" style={{ alignItems: "flex-start" }}>
            <img src={`data:image/svg+xml;utf8,${encodeURIComponent(pair.qr_svg)}`} alt="Pairing QR code" style={{ width: 220, height: 220, borderRadius: 8 }} />
            <div className="small">Scan with the phone's camera and open the link. The key is shown only now, so close this when done.</div>
            <button className="btn sm" onClick={() => setPair(null)}>Done</button>
          </div>
        )}
        {err && <ErrBox error={err} />}
        {(d?.devices ?? []).map((x: Row) => (
          <div key={x.id} className="row small">
            <b>{x.name}</b><span className="dim">paired {ago(x.paired)} · {x.last_seen ? `last used ${ago(x.last_seen)}` : "not used since this app started"}</span>
            <button className="btn sm danger" style={{ marginLeft: "auto" }} onClick={() => run(api.phoneRevoke(x.id))}>Revoke</button>
          </div>
        ))}
        <div className="dim small">The phone can read everything here but can't change anything, launch agents or open files. Revoking cuts a phone off at once.</div>
      </div>
    </Card>
  );
}

/** App updates from the team hub (D042): the owner publishes a build; one press installs it. */
function Updates() {
  const [st, setSt] = useState<Row | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const check = () => { setErr(null); setBusy(true); api.updateCheck().then(setSt, (e) => setErr(String(e))).finally(() => setBusy(false)); };
  const install = () => { setErr(null); setBusy(true); api.updateInstall().catch((e) => { setErr(String(e)); setBusy(false); }); };
  return (
    <Card title="Updates">
      <div className="col">
        <div className="row wrap">
          <button className="btn primary" disabled={busy} onClick={check}>{busy && !st?.available ? "Checking…" : "Check for updates"}</button>
          {st?.available && <button className="btn" disabled={busy} onClick={install}>{busy ? "Updating… the app will reopen" : "Update now"}</button>}
        </div>
        {st && !st.published && <div className="small">No build has been published on your team's hub yet.</div>}
        {st?.published && !st.available && <div className="small">You're up to date{st.commit ? ` (build ${st.commit})` : ""}.</div>}
        {st?.available && <div className="small">A new build is ready{st.commit ? ` (${st.commit}` : ""}{st.built_at ? `, ${ago(st.built_at)})` : st.commit ? ")" : ""}. Update now closes the app, installs it and opens it again.</div>}
        {err && <ErrBox error={err} />}
        <div className="dim small">Updates come from your team's hub (Paper's PC) over Tailscale. The download is checked for damage, not signed: only update from a hub you trust.</div>
      </div>
    </Card>
  );
}

/** Google accounts for CALENDAR (D047, D051): the main one, plus extra ones beside it; each can be signed out alone. */
function GoogleAccounts() {
  const [st, setSt] = useState<Row | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const load = () => api.gcalStatus().then(setSt, (e) => setErr(String(e)));
  useEffect(() => { load(); }, []);
  const run = (p: Promise<unknown>) => { setErr(null); setBusy(true); p.then(load, (e) => setErr(String(e))).finally(() => setBusy(false)); };
  if (!st) return null;
  return (
    <Card title="Google Calendar accounts">
      <div className="col">
        {!st.connected ? <div className="small">Not connected. Connect your main account on the CALENDAR tab.</div> : (
          <div className="row wrap" style={{ gap: 8, alignItems: "center" }}>
            <span className="small">Main account{st.connected_at ? `, since ${String(st.connected_at).slice(0, 10)}` : ""}</span>
            <button className="btn sm ghost" disabled={busy} onClick={() => run(api.gcalDisconnect())}>Disconnect</button>
          </div>
        )}
        {((st.accounts ?? []) as string[]).map((a) => (
          <div key={a} className="row wrap" style={{ gap: 8, alignItems: "center" }}>
            <span className="small">{a}</span>
            <button className="btn sm ghost" disabled={busy} title="Your main account stays signed in" onClick={() => run(api.gcalDisconnect(a))}>Disconnect</button>
          </div>
        ))}
        {st.connected && <div className="row"><button className="btn sm" disabled={busy} onClick={() => { setAdding(true); run(api.gcalConnect(true).finally(() => setAdding(false))); }}>{adding ? "Finish signing in in your browser…" : "+ Add another Google account"}</button></div>}
        {err && <ErrBox error={err} />}
        <div className="dim small">Extra accounts sit beside your main one; their calendars show on CALENDAR and can be team calendars. While the Google app is in Testing, add each email as a test user first.</div>
      </div>
    </Card>
  );
}

/** Ghost voice on this PC (D052): a one-time download of the local speech engine (whisper.cpp + English model). */
function GhostVoice() {
  const [st, setSt] = useState<Row | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.voiceStatus().then(setSt, (e) => setErr(String(e)));
  useEffect(() => { load(); }, []);
  return (
    <Card title="Ghost voice">
      <div className="col">
        {st?.installed ? <div className="small">Ready. Hold <b>🎙 Ghost</b> in the top bar, or hold <b>Ctrl+Space</b>, and speak. Try "what's due this week", "add task … to BOMBSQUAD due Friday", "open OARA", "what's on my calendar".</div> : (
          <div className="row wrap" style={{ gap: 8 }}>
            <button className="btn primary" disabled={busy} onClick={() => { setErr(null); setBusy(true); api.voiceInstall().then(load, (e) => setErr(String(e))).finally(() => setBusy(false)); }}>{busy ? "Downloading… (about 160 MB)" : "Download speech engine"}</button>
          </div>
        )}
        {err && <ErrBox error={err} />}
        <div className="dim small">Speech is turned into text on this PC by whisper.cpp (free, offline); it runs only while you talk to Ghost. Phones: the team page has Ask Ghost, "Hey Ghost" and a Siri shortcut.</div>
      </div>
    </Card>
  );
}

const SETTINGS_TABS: [string, string][] = [["general", "General"], ["accounts", "Accounts & devices"], ["sources", "Sources"], ["advanced", "Advanced"], ["diagnostics", "Diagnostics"]];

export default function Settings() {
  const s = useAsync(() => api.settings(), []);
  const diag = useAsync(() => api.diagnostics(), [], ["projects-updated"]);
  const cli = useAsync(() => api.cliInfo(), []);
  const [form, setForm] = useState<Row | null>(null);
  const [sec, setSec] = useState(() => localStorage.getItem("pt-settings-tab") ?? "general");
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  const [reg, setReg] = useState({ name: "", path: "", workspace: "" });

  useEffect(() => {
    if (s.data) setForm({
      ...s.data,
      project_roots: (s.data.project_roots ?? []).join("\n"),
      presets: JSON.stringify(s.data.presets, null, 2),
      workstream_aliases: JSON.stringify(s.data.workstream_aliases, null, 2),
      workspace_groups: JSON.stringify(s.data.workspace_groups ?? {}, null, 2),
    });
  }, [s.data]);

  async function save(patch?: Row) {
    setMsg({});
    try {
      const p = patch ?? {
        vault_path: form!.vault_path || null,
        project_roots: String(form!.project_roots).split(/\r?\n/).map((x) => x.trim()).filter(Boolean),
        claude_dir: form!.claude_dir,
        codex_dir: form!.codex_dir,
        refresh_minutes: Number(form!.refresh_minutes),
        discovery_refresh_hours: Number(form!.discovery_refresh_hours),
        close_to_tray: !!form!.close_to_tray,
        chat_url: form!.chat_url,
        presets: JSON.parse(form!.presets),
        workstream_aliases: JSON.parse(form!.workstream_aliases),
        workspace_groups: JSON.parse(form!.workspace_groups),
      };
      if (p.presets && !Array.isArray(p.presets)) throw new Error("presets must be a JSON array");
      await api.saveSettings(p);
      setMsg({ ok: "Saved. Re-indexing in the background." });
      s.reload();
    } catch (e) {
      setMsg({ err: String(e) });
    }
  }
  if (s.error) return <ErrBox error={s.error} />;
  if (!form) return <div className="skeleton" />;
  const field = (k: string, label: string, type = "text") => (
    <label className="col" style={{ gap: 4 }}>
      <span className="label">{label}</span>
      <input className="input mono" type={type} value={form[k] ?? ""} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />
    </label>
  );
  const d = diag.data;
  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="page-head">
        <div><h1>Settings</h1><div className="sub">Indexing · startup · presets · privacy · diagnostics</div></div>
        <div className="right"><button className="btn primary" onClick={() => save()}>Save settings</button></div>
      </div>
      {msg.ok && <div className="notice">{msg.ok}</div>}
      {msg.err && <ErrBox error={msg.err} />}
      {/* Declutter (2026-12-02): one section at a time instead of eleven cards; every setting is still here. */}
      <div className="tabs" role="tablist">
        {SETTINGS_TABS.map(([k, l]) => <button key={k} role="tab" aria-selected={sec === k} className={sec === k ? "on" : ""} onClick={() => { setSec(k); localStorage.setItem("pt-settings-tab", k); }}>{l}</button>)}
      </div>
      {sec === "general" && (
      <div className="grid g2">
        <Card title="Windows">
          <div className="col">
            <label className="row"><input type="checkbox" checked={!!s.data!.autostart} onChange={(e) => save({ autostart: e.target.checked })} /> Start at Windows login</label>
            <label className="row"><input type="checkbox" checked={!!form.close_to_tray} onChange={(e) => setForm({ ...form, close_to_tray: e.target.checked })} /> Closing the window keeps it in the tray (Quit from the tray menu)</label>
            <label className="row"><input type="checkbox" checked={s.data!.notifications !== false} onChange={(e) => save({ notifications: e.target.checked })} /> Windows alerts: new blockers, indexing problems, projects waiting on NOW tasks (daily)</label>
            <div className="dim small">Agents you launch run in their own terminal windows and keep running if this app exits.</div>
          </div>
        </Card>
        <Updates />
      </div>
      )}
      {sec === "accounts" && (
      <div className="grid g2">
        <GoogleAccounts />
        <GhostVoice />
        <PhoneAccess />
      </div>
      )}
      {sec === "sources" && (
      <div className="grid g2">
        <Card title="Sources">
          <div className="col">
            {field("vault_path", "Book of Secrets vault")}
            <label className="col" style={{ gap: 4 }}>
              <span className="label">Project roots (one per line; scanned two levels deep for repos)</span>
              <textarea className="input" rows={3} value={form.project_roots} onChange={(e) => setForm({ ...form, project_roots: e.target.value })} />
            </label>
            <div className="grid g2">{field("claude_dir", "Claude data dir")}{field("codex_dir", "Codex data dir")}</div>
            {field("chat_url", "Chat slide-out URL (https)")}
            <div className="dim small">For a specific channel: in the chat panel, right-click the channel › Copy Link, paste it here, Save.</div>
            <div className="row wrap">
              <button className="btn" onClick={() => api.toggleChat(true).catch((e) => setMsg({ err: String(e) }))}>Sign in to Discord with QR</button>
              <span className="dim small">Opens Discord's login with a QR code: scan it with the Discord app on your phone (Scan QR Code). Close the window when it shows your servers; the Chat panel stays signed in.</span>
            </div>
            <div className="grid g2">{field("refresh_minutes", "Re-index every (minutes)", "number")}{field("discovery_refresh_hours", "Discovery every (hours)", "number")}</div>
            <div className="dim small">Excluded from scans: node_modules, .git internals, dist, build, .next, .cache, .venv, target, backups. .env files and credentials are never read.</div>
          </div>
        </Card>
      </div>
      )}
      {sec === "advanced" && (
      <div className="grid g2">
        <Card title="Launch presets (JSON)">
          <textarea className="input" rows={14} value={form.presets} onChange={(e) => setForm({ ...form, presets: e.target.value })} />
          <div className="dim small" style={{ marginTop: 6 }}>Fields: id, name, agent ("claude" | "codex" | "any"), project (project id or null for all), task.</div>
        </Card>
        <Card title="Workstream aliases (JSON)">
          <textarea className="input" rows={6} value={form.workstream_aliases} onChange={(e) => setForm({ ...form, workstream_aliases: e.target.value })} />
          <div className="dim small" style={{ marginTop: 6 }}>Rename or merge git-derived workstreams, e.g. {"{\"board\": \"Skating\", \"combat\": \"Combat\"}"}.</div>
          <div className="sep" />
          <span className="label">Workspace groups (JSON)</span>
          <textarea className="input" rows={7} value={form.workspace_groups} onChange={(e) => setForm({ ...form, workspace_groups: e.target.value })} style={{ marginTop: 6 }} />
          <div className="dim small" style={{ marginTop: 6 }}>Workspace or project name → the workspace it belongs to. Chains work (GH05tkin → OARA → Outsider Collective). Similar names merge automatically.</div>
          <div className="sep" />
          <span className="label">Register a project manually</span>
          <div className="row wrap" style={{ marginTop: 6 }}>
            <input className="input" placeholder="Name" value={reg.name} onChange={(e) => setReg({ ...reg, name: e.target.value })} />
            <input className="input mono" placeholder="C:\\path\\to\\repo" value={reg.path} onChange={(e) => setReg({ ...reg, path: e.target.value })} style={{ flex: 1 }} />
            <input className="input" placeholder="Workspace" value={reg.workspace} onChange={(e) => setReg({ ...reg, workspace: e.target.value })} />
            <button className="btn" onClick={() => api.registerProject(reg.name, reg.path, reg.workspace || undefined).then(() => { setMsg({ ok: `Registered ${reg.name}.` }); setReg({ name: "", path: "", workspace: "" }); }, (e) => setMsg({ err: String(e) }))}>Register</button>
          </div>
        </Card>
        <Card title="CLIs">
          <div className="col small mono">
            <div>claude: {cli.data?.claude ? `${cli.data.claude.version} · ${cli.data.claude.path}` : "not found"}</div>
            <div>codex: {cli.data?.codex ? `${cli.data.codex.version} · ${cli.data.codex.path}` : "not found"}</div>
            <div>terminal: {cli.data?.wt ?? "wt.exe not found, console fallback"}</div>
            <div>git: {cli.data?.git ?? "not found"}</div>
          </div>
          <div className="dim small" style={{ marginTop: 6 }}>Uses your installed, signed-in CLIs. No API keys; no permission-bypass flags.</div>
        </Card>
      </div>
      )}
      {sec === "diagnostics" && (
      <div className="col" style={{ gap: 14 }}>
        <Card title="Diagnostics" right={<><button className="btn sm" onClick={() => api.backup().then((p) => setMsg({ ok: `Backup written: ${p}` }), (e) => setMsg({ err: String(e) }))}>Back up DB</button>{d && <button className="btn sm" onClick={() => api.openPath(d.data_dir)}>Data folder</button>}</>}>
          {d && (
            <div className="col small">
              <div className="mono">{Object.entries(d.counts ?? {}).map(([k, v]) => `${k} ${v}`).join(" · ")}</div>
              <div className="mono dim">db {(d.db_bytes / 1048576).toFixed(1)} MB · pid {d.pid} · {d.data_dir}</div>
            </div>
          )}
        </Card>
      </div>
      )}
      {sec === "diagnostics" && (
      <Card title={`Index errors (${d?.errors?.length ?? 0})`} body={false}>
        <DataTable rows={d?.errors ?? []} height={260} cols={[
          { key: "ts", label: "When", width: "14%", render: (r) => ago(r.ts) },
          { key: "scope", label: "Scope", width: "18%" },
          { key: "message", label: "Message", width: "68%" },
        ]} />
      </Card>
      )}
    </div>
  );
}
