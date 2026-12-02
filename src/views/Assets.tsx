import { useState } from "react";
import { fmtBytes, LazyThumb } from "./thumbs";
import { api, type Row } from "../api";
import { ago, Empty, ErrBox, Modal, useAsync, useNav } from "../ui";

/** Project folders & art (D065). A project's real folders, but only roots the owner allowed: its repo, its Book of
 *  Secrets folder and folders linked on purpose (concept art, lore...). Listed one level at a time; thumbnails are
 *  shrunk once and cached, so a folder of large artwork doesn't keep full-size images in memory. Nothing is shared
 *  until the owner shares one file to a team workspace. */

export const IMG = /\.(png|jpe?g|gif|webp|svg)$/i;
const KIND: Record<string, string> = { repo: "Local directory · git", vault: "Book of Secrets", linked: "Linked folder" };
const RANK: Record<string, number> = { owner: 0, admin: 1, editor: 2, contributor: 3, viewer: 4 };
export const canUpload = (role: string) => (RANK[role] ?? 9) <= RANK.contributor;

/** The project page's "Folders & art" tab. */
export default function ProjectAssets({ project, initialRoot, initialRel = "", initialFile }: { project: string; initialRoot?: string; initialRel?: string; initialFile?: string }) {
  const info = useAsync(() => api.assetsGet(project), [project]);
  const [root, setRoot] = useState<string>(initialRoot ?? "");
  const [rel, setRel] = useState(initialRel);
  const [all, setAll] = useState(false);
  const [view, setView] = useState<Row | null>(initialFile ? { name: initialFile } : null); // a file node on the globe opens its preview
  const [editing, setEditing] = useState(false);
  const roots: Row[] = info.data?.roots ?? [];
  const cur = roots.find((r) => r.id === root) ?? roots.find((r) => r.kind === "linked" && r.exists) ?? roots.find((r) => r.exists);
  const list = useAsync(() => (cur ? api.assetsList(project, cur.id, rel, all) : Promise.resolve(null)), [project, cur?.id, rel, all]);
  if (info.error) return <ErrBox error={info.error} />;
  if (!info.data) return <div className="skeleton" />;
  const d = info.data;
  const crumbs = rel ? rel.split("/") : [];
  const entries: Row[] = list.data?.entries ?? [];
  const pics = entries.filter((e) => !e.dir && IMG.test(e.name));
  const path = (n: string) => (rel ? `${rel}/${n}` : n);
  const pick = (id: string) => { setRoot(id); setRel(""); };
  const full = view && !view.size ? entries.find((e) => e.name === view.name) ?? view : view;

  return (
    <div className="assets">
      <aside className="assets-roots">
        {(d.site || d.github) && (
          <div className="col" style={{ gap: 6, marginBottom: 12 }}>
            {d.site && <button className="btn sm primary" onClick={() => api.openUrl(d.site)} title={d.site}>Open website ↗</button>}
            {d.github && <button className="btn sm" onClick={() => api.openUrl(d.github)} title={d.github}>GitHub repository ↗</button>}
          </div>
        )}
        <div className="label" style={{ fontSize: 8.5, marginBottom: 6 }}>Folders</div>
        {roots.map((r) => (
          <button key={r.id} className={`assets-root ${cur?.id === r.id ? "on" : ""}`} disabled={!r.exists} onClick={() => pick(r.id)} title={r.exists ? r.path : `${r.path} (not on this PC)`}>
            <b>{r.label}</b>
            <span className="dim small">{r.kind === "linked" ? d.categories.find((c: string[]) => c[0] === r.category)?.[1] ?? "Linked" : KIND[r.kind]}{r.kind === "repo" && d.github ? " + GitHub" : ""}{!r.exists ? " · missing" : ""}</span>
          </button>
        ))}
        {!roots.length && <span className="dim small">No folders yet.</span>}
        <button className="btn sm ghost" style={{ marginTop: 10 }} onClick={() => setEditing(true)}>Link a folder / website…</button>
        <p className="dim small" style={{ marginTop: 10 }}>Shown only on this PC. Nothing here is shared until you share a file to a team workspace.</p>
      </aside>
      <section className="assets-main">
        {!cur ? <Empty>This project has no folders on this PC yet. Link one to browse its artwork here.</Empty> : (
          <>
            <div className="row wrap" style={{ gap: 6, alignItems: "center", marginBottom: 10 }}>
              <button className="crumb" onClick={() => setRel("")}>{cur.label}</button>
              {crumbs.map((c, i) => <span key={i} className="row" style={{ gap: 6 }}>›<button className="crumb" onClick={() => setRel(crumbs.slice(0, i + 1).join("/"))}>{c}</button></span>)}
              <span style={{ flex: 1 }} />
              <label className="small dim row" style={{ gap: 4 }} title="node_modules, build output and caches are hidden by default"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Show build & dependency folders</label>
              <button className="btn sm ghost" onClick={() => api.assetsOpen(project, cur.id, rel).catch(() => {})}>Open in Explorer</button>
            </div>
            {list.error ? <ErrBox error={list.error} /> : !list.data ? <div className="skeleton" /> : (
              <>
                {pics.length > 0 && (
                  <div className="asset-grid" style={{ marginBottom: 14 }}>
                    {pics.map((e) => (
                      <button key={e.name} className="asset-tile" onClick={() => setView(e)} title={e.name}>
                        <LazyThumb k={`${project}|${cur.id}|${path(e.name)}|${e.mtime}`} load={() => api.assetsRead(project, cur.id, path(e.name))} alt={e.name} />
                        <span className="ellipsis small">{e.name}</span>
                      </button>
                    ))}
                  </div>
                )}
                <div className="col" style={{ gap: 1 }}>
                  {entries.filter((e) => e.dir || !IMG.test(e.name)).map((e) => (
                    <div key={e.name} className="metaline" style={{ cursor: e.dir ? "pointer" : "default" }} onClick={() => e.dir && setRel(path(e.name))}>
                      <span className="ellipsis">{e.dir ? "📁 " : ""}{/\.RECOVERY-NOTE\.md$/i.test(e.name) && !entries.some((x) => x.name === e.name.replace(/\.RECOVERY-NOTE\.md$/i, "")) ? <><span style={{ color: "var(--gold)" }}>⚠ missing image:</span> {e.name.replace(/\.RECOVERY-NOTE\.md$/i, "")} <span className="dim">(only its recovery note is here)</span></> : e.name}</span>
                      <b>{e.dir ? "" : `${fmtBytes(Number(e.size))}${/\.(psd|ai|kra|procreate|clip)$/i.test(e.name) ? " · no preview" : ""}`}</b>
                    </div>
                  ))}
                  {!entries.length && <Empty>This folder is empty.</Empty>}
                  {(list.data.skipped > 0 || list.data.truncated) && <div className="dim small" style={{ marginTop: 6 }}>{list.data.skipped > 0 && `${list.data.skipped} hidden (dot files, secret-looking names${all ? "" : ", build folders"}). `}{list.data.truncated && "Showing the first 500 items."}</div>}
                </div>
              </>
            )}
          </>
        )}
      </section>
      {full && cur && <Preview project={project} projectName={String(d.name)} root={cur} rel={path(full.name)} e={full} onClose={() => setView(null)} />}
      {editing && <LinkEditor project={project} d={d} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); info.reload(); }} />}
    </div>
  );
}

function Preview({ project, projectName, root, rel, e, onClose }: { project: string; projectName: string; root: Row; rel: string; e: Row; onClose: () => void }) {
  const src = useAsync(() => api.assetsRead(project, root.id, rel), [project, root.id, rel]);
  const [sharing, setSharing] = useState(false);
  return (
    <Modal title={e.name} onClose={onClose} foot={
      <div className="row" style={{ gap: 8 }}>
        <button className="btn sm" onClick={() => api.assetsOpen(project, root.id, rel)}>Show in Explorer</button>
        {!sharing && <button className="btn sm primary" onClick={() => setSharing(true)}>Share to a team workspace…</button>}
      </div>}>
      <div className="asset-preview">{src.error ? <ErrBox error={src.error} /> : src.data ? <img src={src.data} alt={e.name} /> : <div className="skeleton" />}</div>
      <div className="dim small" style={{ marginTop: 8 }}>{root.label} › {rel} · {fmtBytes(Number(e.size))}{e.mtime ? ` · changed ${ago(new Date(e.mtime * 1000).toISOString())}` : ""} · on this PC only</div>
      {sharing && <ShareForm project={project} projectName={projectName} root={root} rel={rel} name={e.name} size={Number(e.size)} onDone={onClose} />}
    </Modal>
  );
}

function ShareForm({ project, projectName, root, rel, name, size, onDone }: { project: string; projectName: string; root: Row; rel: string; name: string; size: number; onDone: () => void }) {
  const st = useAsync(() => api.hubStatus().catch(() => null), []);
  const wss: Row[] = (st.data?.workspaces ?? []).filter((w: Row) => canUpload(String(w.role)));
  const [ws, setWs] = useState("");
  const w = ws || wss.find((x) => projectName.toUpperCase().includes(String(x.name).toUpperCase().split(" ")[0]))?.id || wss[0]?.id || "";
  const b = useAsync(() => (w ? api.hubBoard(w) : Promise.resolve(null)), [w]);
  const hubProjects: Row[] = b.data?.projects ?? [];
  const [hp, setHp] = useState("");
  const target = hp || hubProjects.find((p) => p.name === projectName)?.id || hubProjects.find((p) => p.name === "General")?.id || hubProjects[0]?.id || "";
  const [folder, setFolder] = useState(root.kind === "linked" ? String(root.label) : "");
  const [tags, setTags] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  if (st.data === null || (st.data && !wss.length)) return <div className="dim small" style={{ marginTop: 10 }}>You aren't in a team workspace where you can add media.</div>;
  const wsName = wss.find((x) => x.id === w)?.name ?? "";
  const go = () => {
    setBusy(true); setMsg("");
    api.assetsShare(project, root.id, rel, w, target, folder, tags.split(/[,\s]+/).filter(Boolean)).then(() => { setMsg(`Shared to ${wsName}.`); window.setTimeout(onDone, 900); }, (e) => setMsg(String(e))).finally(() => setBusy(false));
  };
  return (
    <div className="card" style={{ marginTop: 12, padding: 12 }}>
      <div className="row wrap" style={{ gap: 8 }}>
        <select className="input" value={w} onChange={(e) => { setWs(e.target.value); setHp(""); }} aria-label="Workspace">{wss.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
        <select className="input" value={target} onChange={(e) => setHp(e.target.value)} aria-label="Project in the workspace">{hubProjects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        <input className="input" placeholder="Folder (e.g. Characters)" value={folder} onChange={(e) => setFolder(e.target.value)} aria-label="Folder" />
        <input className="input" placeholder="Tags, comma separated" value={tags} onChange={(e) => setTags(e.target.value)} aria-label="Tags" />
      </div>
      <div className="dim small" style={{ margin: "8px 0" }}>Uploads this one file ({fmtBytes(size)}, original resolution) to <b>{wsName}</b>. Members who can see that project's media can open it. It records "{projectName} › {root.label} › {rel}" as its source, not where it is on this PC.</div>
      <div className="row" style={{ gap: 8 }}><button className="btn sm primary" disabled={busy || !target} onClick={go}>{busy ? "Sharing…" : `Share ${name}`}</button><span className="small">{msg}</span></div>
    </div>
  );
}

function LinkEditor({ project, d, onClose, onSaved }: { project: string; d: Row; onClose: () => void; onSaved: () => void }) {
  const [site, setSite] = useState(String(d.site ?? ""));
  const [rows, setRows] = useState<Row[]>((d.roots as Row[]).filter((r) => r.kind === "linked").map((r) => ({ label: r.label, category: r.category, path: r.path })));
  const [err, setErr] = useState("");
  const set = (i: number, k: string, v: string) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  return (
    <Modal title={`Folders & website · ${d.name}`} onClose={onClose} foot={
      <div className="row" style={{ gap: 8 }}><span className="small" style={{ color: "var(--red)" }}>{err}</span><button className="btn sm primary" onClick={() => api.assetsSet(project, site, rows).then(onSaved, (e) => setErr(String(e)))}>Save</button></div>}>
      <div className="col" style={{ gap: 10 }}>
        <label className="col small" style={{ gap: 4 }}>Website address (only one you have configured)
          <input className="input" placeholder="https://…" value={site} onChange={(e) => setSite(e.target.value)} /></label>
        <div className="small">Linked folders: browse them here; files stay on this PC unless you share one.</div>
        {rows.map((r, i) => (
          <div key={i} className="row wrap" style={{ gap: 6 }}>
            <input className="input" style={{ width: 150 }} placeholder="Name" value={r.label} onChange={(e) => set(i, "label", e.target.value)} aria-label="Folder name" />
            <select className="input" value={r.category} onChange={(e) => set(i, "category", e.target.value)} aria-label="Category">{(d.categories as string[][]).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            <input className="input" style={{ flex: 1, minWidth: 240 }} placeholder="C:\\Projectwork\\…" value={r.path} onChange={(e) => set(i, "path", e.target.value)} aria-label="Folder path" />
            <button className="btn sm ghost" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label={`Remove ${r.label || "folder"}`}>Remove</button>
          </div>
        ))}
        <button className="btn sm" style={{ alignSelf: "flex-start" }} onClick={() => setRows([...rows, { label: "", category: "concept-art", path: "" }])}>+ Folder</button>
      </div>
    </Modal>
  );
}

/** Home: what the focused world holds, by category, with a clear way in and a way to add artwork. */
export function WorldAssets({ projects, teamWs }: { projects: Row[]; teamWs: Row[] }) {
  const ids = projects.map((p) => String(p.id));
  const ov = useAsync(() => (ids.length ? api.assetsOverview(ids) : Promise.resolve([])), [ids.join(",")]);
  const boards = useAsync(() => Promise.all(teamWs.map((t) => api.hubBoard(String(t.id)).catch(() => null))), [teamWs.map((t) => t.id).join(",")], ["hub-changed"]);
  const { nav } = useNav();
  if (!ov.data) return null;
  const cats = new Map<string, { label: string; images: number; files: number; go: () => void }>();
  const add = (k: string, label: string, images: number, files: number, go: () => void) => {
    const c = cats.get(k);
    if (c) { c.images += images; c.files += files; } else cats.set(k, { label, images, files, go });
  };
  const sites = ov.data.filter((p) => p.site); // repos already show as the world's nodes
  for (const p of ov.data) for (const f of p.folders as Row[]) if (f.exists) add(f.category, CAT[f.category] ?? f.label, f.images, f.files, () => nav("projects", { id: p.project, tab: "assets", root: f.root }));
  let media = 0, bds = 0;
  for (const b of boards.data ?? []) {
    media += (b?.records ?? []).filter((r: Row) => r.kind === "media" && !/^Boards$/.test(String(r.fields?.folder ?? ""))).length;
    bds += (b?.records ?? []).filter((r: Row) => r.kind === "board").length;
  }
  const ws = teamWs[0];
  const missing = ["concept-art", "lore", "characters"].filter((k) => !cats.has(k)).map((k) => CAT[k]);
  return (
    <div className="world-assets">
      <div className="label" style={{ fontSize: 8.5, marginBottom: 4 }}>What's here</div>
      {sites.map((p) => (
        <div key={p.project} className="metaline" style={{ cursor: "pointer" }} onClick={() => nav("projects", { id: p.project, tab: "assets" })}>
          <span className="ellipsis">🌐 {String(p.site).replace(/^https?:\/\//, "")}</span><b>website</b>
        </div>
      ))}
      {[...cats.entries()].map(([k, c]) => (
        <div key={k} className="metaline" style={{ cursor: "pointer" }} onClick={c.go} title="Browse on this PC">
          <span>{c.label}</span><b>{c.images ? `${c.images} images` : `${c.files} files`}</b>
        </div>
      ))}
      {ws && <div className="metaline" style={{ cursor: "pointer" }} onClick={() => nav("team", { open: ws.id, tab: "media" })}><span>Shared media</span><b>{media} files</b></div>}
      {ws && <div className="metaline" style={{ cursor: "pointer" }} onClick={() => nav("team", { open: ws.id, tab: "boards" })}><span>Boards</span><b>{bds}</b></div>}
      {missing.length > 0 && projects.length > 0 && <div className="dim small" style={{ marginTop: 4 }}>Not linked yet: {missing.join(", ")}.</div>}
      {ws && canUpload(String(ws.role)) && <button className="btn sm primary" style={{ marginTop: 8 }} onClick={() => nav("team", { open: ws.id, tab: "media", add: 1 })}>+ Add artwork</button>}
    </div>
  );
}
const CAT: Record<string, string> = { website: "Website", "concept-art": "Concept Art", lore: "Lore", characters: "Characters", media: "Media", boards: "Boards", production: "Production", other: "Other" };
