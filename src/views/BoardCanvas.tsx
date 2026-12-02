import { useCallback, useEffect, useRef, useState } from "react";
import {
  CaptureUpdateAction,
  convertToExcalidrawElements,
  Excalidraw,
  exportToBlob,
  loadFromBlob,
  MainMenu,
  reconcileElements,
  restoreElements,
  serializeAsJSON,
  viewportCoordsToSceneCoords,
} from "@excalidraw/excalidraw";
import type { BinaryFileData, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import "@excalidraw/excalidraw/index.css";
import { api, on, type Row } from "../api";
import { LazyThumb } from "./thumbs";
import { NOTE_LINK, notePath, patchEls, Roadmap, Storyboard, vaultNote } from "./BoardViews";

/** One board's canvas (D044), loaded only when a board is opened. Every Excalidraw element is its own hub record
 *  (kind board_el, last writer wins), so edits merge per element and reach the other members live: while a board is
 *  open the PC syncs every second. Pasted or dropped images are uploaded as workspace media (folder "Boards"), stored
 *  once by hash on the hub, and the element points at that media record. */

// Fonts ship with the app (scripts/excalidraw-fonts.mjs); the CDN fallback is blocked by the CSP.
(window as unknown as { EXCALIDRAW_ASSET_PATH: string }).EXCALIDRAW_ASSET_PATH = import.meta.env.BASE_URL + "excalidraw-assets/";

// Excalidraw's dark theme draws the canvas through invert(93%) hue-rotate(180deg), so colors are given pre-inverted:
// these show as near-black (#121212), green-black (#151815), cream paper (#d8cfc0), its ink (#2a2437), light ink (#ece8fb).
const BG = { grid: "#ffffff", blackboard: "#f6faf7" } as const;
const NOTE_FILL = "#2c2110";
const NOTE_INK = "#ebe4fb";
const INK = "#050117";
const EL_MAX = 256 * 1024;

type El = { id: string; version: number; isDeleted?: boolean; type: string; fileId?: string | null } & Record<string, unknown>;

const mimeOf = (name: string) => (/\.png$/i.test(name) ? "image/png" : /\.jpe?g$/i.test(name) ? "image/jpeg" : /\.gif$/i.test(name) ? "image/gif" : /\.webp$/i.test(name) ? "image/webp" : /\.svg$/i.test(name) ? "image/svg+xml" : "image/png");
const dataUrl = (b: Blob) => new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(new Error("Couldn't read that file.")); r.readAsDataURL(b); });
// Docs (D048): PDFs get a page-1 preview, Word-type files a card, text/Markdown becomes a text note. Clicking a doc's
// link saves the file from workspace media.
const DOC = /\.(pdf|docx?|odt|rtf|pages|md|markdown|txt)$/i;
const TEXT = /\.(md|markdown|txt)$/i;
const DOC_LINK = "ptcc-doc:";
const size = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
async function pdfPreview(file: File): Promise<Blob> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false }).promise;
  const page = await pdf.getPage(1);
  const vp = page.getViewport({ scale: 600 / page.getViewport({ scale: 1 }).width });
  const cv = document.createElement("canvas");
  cv.width = Math.ceil(vp.width); cv.height = Math.ceil(vp.height);
  await page.render({ canvasContext: cv.getContext("2d")!, viewport: vp }).promise;
  pdf.destroy();
  return new Promise((ok, no) => cv.toBlob((b) => (b ? ok(b) : no(new Error("Couldn't draw that PDF page."))), "image/png"));
}
// Excalidraw colors a cursor by hashing the collaborator's id (it ignores `color`), so each person on the board gets one
// of these ids, picked to hash to well-spaced hues: violet, teal, green, amber, coral, pink, blue, lime.
const CURSOR_IDS = ["ptcc-5", "ptcc-11", "ptcc-18", "ptcc-52", "ptcc-55", "ptcc-44", "ptcc-9", "ptcc-64"];
const stamp = () => new Date().toISOString().slice(0, 16).replace("T", " ").replace(":", "");

// "@Profit" in a comment notifies Profit (desktop); shown highlighted.
const withMentions = (t: string) => t.split(/(@[\w.-]+)/).map((part, i) => (i % 2 ? <b key={i} className="mention">{part}</b> : part));

export default function BoardCanvas({ ws, wsName = "", board, b, me, canDraw, onBack, onErr, reload, placeMedia, onPlaced }: { ws: string; wsName?: string; board: Row; b: Row; me: string; canDraw: boolean; onBack: () => void; onErr: (e: string) => void; reload: () => void; placeMedia?: string; onPlaced?: () => void }) {
  const [xapi, setXapi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [status, setStatus] = useState("");
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [restoring, setRestoring] = useState("");
  const recOf = useRef(new Map<string, string>()); // element id -> board_el record id
  const known = useRef(new Map<string, number>()); // element id -> last version sent or received
  const files = useRef(new Set<string>()); // media record ids already handed to the canvas
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const timer = useRef<number | undefined>(undefined);
  const title = String(board.fields?.title ?? "Board");
  const bg = board.fields?.bg === "blackboard" ? "blackboard" : "grid";
  const project = String(board.project_id);
  // The board covers the page's error box, so errors also show in the board bar.
  const fail = useCallback((e: unknown) => { setStatus(String(e)); onErr(String(e)); }, [onErr]);
  const versions = (b.records ?? []).filter((r: Row) => r.kind === "media" && r.fields?.board === board.id && /\.excalidraw$/.test(String(r.fields?.name))).sort((x: Row, y: Row) => String(y.updated_at).localeCompare(String(x.updated_at)));
  const mediaName = (id: string) => String((b.records ?? []).find((r: Row) => r.id === id)?.fields?.name ?? "image.png");

  // Images: fetched from the hub one at a time, only for elements on this board.
  const loadFiles = useCallback(async (x: ExcalidrawImperativeAPI, els: readonly El[]) => {
    for (const el of els) {
      const id = el.fileId;
      if (el.type !== "image" || !id || el.isDeleted || files.current.has(id)) continue;
      files.current.add(id);
      try {
        const name = mediaName(id);
        const url = (await api.hubFile(ws, id, name)) as string;
        x.addFiles([{ id, dataURL: url, mimeType: mimeOf(name), created: Date.now() } as unknown as BinaryFileData]);
      } catch {
        files.current.delete(id);
      }
    }
  }, [ws, b.records]); // eslint-disable-line react-hooks/exhaustive-deps

  const fetchEls = useCallback(async () => {
    const out: El[] = [];
    for (const r of await api.hubBoardEls(ws, board.id)) {
      try {
        const el = JSON.parse(r.data ?? "") as El;
        if (el && typeof el.id === "string") { recOf.current.set(el.id, r.id); out.push(el); }
      } catch { /* a malformed element is skipped, never fatal */ }
    }
    return out;
  }, [ws, board.id]);

  const initial = useRef<Promise<unknown> | null>(null);
  if (!initial.current) {
    initial.current = fetchEls().then((els) => {
      for (const el of els) known.current.set(el.id, el.version);
      return {
        elements: restoreElements(els as never, null),
        appState: { viewBackgroundColor: BG[bg], gridModeEnabled: bg === "grid", gridSize: 20, gridStep: 5, theme: "dark", currentItemStrokeColor: INK, name: title },
        scrollToContent: true,
      };
    }, (e) => { fail(e); return { elements: [], appState: { viewBackgroundColor: BG[bg], theme: "dark" } }; });
  }

  useEffect(() => { if (xapi) initial.current?.then(() => loadFiles(xapi, xapi.getSceneElementsIncludingDeleted() as unknown as El[])); }, [xapi, loadFiles]);

  // Live: sync every second while open; apply other members' newer elements as they arrive.
  useEffect(() => {
    api.hubLive(true).catch(() => {});
    return () => { api.hubLive(false).catch(() => {}); };
  }, []);
  useEffect(() => {
    if (!xapi) return;
    const un = on("hub-changed", async () => {
      const incoming = (await fetchEls()).filter((el) => el.version > (known.current.get(el.id) ?? -1));
      if (!incoming.length) return;
      for (const el of incoming) known.current.set(el.id, el.version);
      const merged = reconcileElements(xapi.getSceneElementsIncludingDeleted(), incoming as never, xapi.getAppState());
      xapi.updateScene({ elements: merged, captureUpdate: CaptureUpdateAction.NEVER });
      loadFiles(xapi, incoming);
    });
    return () => { un.then((f) => f()); };
  }, [xapi, fetchEls, loadFiles]);

  // Local edits: after a short pause, each element whose version moved is written (one record per element).
  const push = useCallback(() => {
    if (!xapi || !canDraw) return;
    chain.current = chain.current.then(async () => {
      let n = 0;
      for (const el of xapi.getSceneElementsIncludingDeleted() as unknown as El[]) {
        if (known.current.get(el.id) === el.version) continue;
        const data = JSON.stringify(el);
        if (data.length > EL_MAX) { setStatus("One drawing is too large to share; split it up."); continue; }
        const rec = recOf.current.get(el.id);
        if (!rec && el.isDeleted) { known.current.set(el.id, el.version); continue; }
        known.current.set(el.id, el.version);
        try {
          if (rec) await api.hubEdit(ws, "update", "board_el", project, { data }, rec);
          else recOf.current.set(el.id, await api.hubEdit(ws, "create", "board_el", project, { board: board.id, data }));
        } catch (e) {
          known.current.delete(el.id); // not saved: the next pass sends it again
          throw e;
        }
        n++;
      }
      if (n) setStatus("Saved");
    }).catch((e) => { setStatus(""); fail(e); window.clearTimeout(timer.current); timer.current = window.setTimeout(() => push(), 3000); });
  }, [xapi, canDraw, ws, project, board.id, fail]); // eslint-disable-line react-hooks/exhaustive-deps
  const onChange = useCallback(() => { window.clearTimeout(timer.current); timer.current = window.setTimeout(push, 250); }, [push]);

  // Presence (B3): who else has this board open, with their cursor and selection. Twice a second while visible.
  const pointer = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    if (!xapi) return;
    const tick = async () => {
      if (document.hidden) return;
      const p = pointer.current;
      const sel = Object.keys(xapi.getAppState().selectedElementIds ?? {});
      const r = await api.hubPresence(ws, board.id, p ? { x: p.x, y: p.y, sel } : {}).catch(() => null);
      if (!r) return;
      // Ordered by user id, so everyone on the board gets a different color (up to 8).
      const people = [...r.people].sort((a: Row, c: Row) => String(a.user).localeCompare(String(c.user)));
      const collaborators = new Map(people.map((u: Row, i: number) => [String(u.user), {
        id: CURSOR_IDS[i % CURSOR_IDS.length], username: String(u.name),
        pointer: { x: u.x, y: u.y, tool: "pointer" }, selectedElementIds: Object.fromEntries((u.sel ?? []).map((id: string) => [id, true])),
      }]));
      xapi.updateScene({ collaborators: collaborators as never, captureUpdate: CaptureUpdateAction.NEVER });
    };
    const t = window.setInterval(tick, 500);
    return () => { window.clearInterval(t); api.hubPresence(ws, board.id, { leave: true }).catch(() => {}); };
  }, [xapi, ws, board.id]);
  useEffect(() => () => { window.clearTimeout(timer.current); push(); }, [push]);

  // Pasted / dropped images become workspace media first; the element then names the media record.
  const generateIdForFile = useCallback(async (file: File) => {
    if (file.size > 25 * 1024 * 1024) throw new Error("Images can be at most 25 MB.");
    setStatus("Uploading image…");
    const id = await api.hubUpload(ws, project, file.name || `pasted ${stamp()}.png`, `On board: ${title}`, "Boards", await dataUrl(file));
    files.current.add(id);
    setStatus("Image saved to workspace media");
    reload();
    return id;
  }, [ws, project, title, reload]);

  const addNote = () => {
    if (!xapi) return;
    const st = xapi.getAppState();
    const z = st.zoom.value;
    const x = -st.scrollX + st.width / 2 / z - 110, y = -st.scrollY + st.height / 2 / z - 70;
    const els = convertToExcalidrawElements([{
      type: "rectangle", x, y, width: 220, height: 140, backgroundColor: NOTE_FILL, fillStyle: "solid", strokeColor: NOTE_FILL, roughness: 0,
      roundness: { type: 3 }, label: { text: "Note", strokeColor: NOTE_INK, fontSize: 20 },
    } as never]);
    xapi.updateScene({ elements: [...xapi.getSceneElementsIncludingDeleted(), ...els], appState: { selectedElementIds: { [els[0].id]: true } } as never, captureUpdate: CaptureUpdateAction.IMMEDIATELY });
  };

  // Artwork from workspace media (D065): the element names the media record (its fileId), so it stays linked to the
  // original file; its link ↗ downloads that original. Placed at the middle of the view, at most 420 px across.
  const placeArt = useCallback(async (id: string) => {
    if (!xapi) return;
    try {
      const name = mediaName(id);
      const url = String(await api.hubFile(ws, id, name));
      const d = await new Promise<{ w: number; h: number }>((ok) => { const im = new Image(); im.onload = () => ok({ w: im.naturalWidth || 300, h: im.naturalHeight || 300 }); im.onerror = () => ok({ w: 300, h: 300 }); im.src = url; });
      const k = Math.min(1, 420 / Math.max(d.w, d.h));
      files.current.add(id);
      xapi.addFiles([{ id, dataURL: url, mimeType: mimeOf(name), created: Date.now() } as unknown as BinaryFileData]);
      const st = xapi.getAppState();
      const z = st.zoom.value;
      const w = d.w * k, h = d.h * k;
      const els = convertToExcalidrawElements([{ type: "image", x: -st.scrollX + st.width / 2 / z - w / 2, y: -st.scrollY + st.height / 2 / z - h / 2, width: w, height: h, fileId: id, link: DOC_LINK + id } as never]);
      xapi.updateScene({ elements: [...xapi.getSceneElementsIncludingDeleted(), ...els], appState: { selectedElementIds: { [els[0].id]: true } } as never, captureUpdate: CaptureUpdateAction.IMMEDIATELY });
      setStatus(`Placed ${name}`);
    } catch (e) { fail(e); }
  }, [xapi, ws, b.records, fail]); // eslint-disable-line react-hooks/exhaustive-deps
  const placed = useRef(false);
  useEffect(() => {
    if (!xapi || !placeMedia || placed.current || !canDraw) return;
    placed.current = true;
    initial.current?.then(() => placeArt(placeMedia)).finally(() => onPlaced?.());
  }, [xapi, placeMedia, canDraw, placeArt, onPlaced]);
  const [addOpen, setAddOpen] = useState(false);
  const [artOpen, setArtOpen] = useState(false);
  const [artQ, setArtQ] = useState("");
  const art = (b.records ?? []).filter((r: Row) => {
    const f = r.fields ?? {};
    if (r.kind !== "media" || f.board || !/\.(png|jpe?g|gif|webp|svg)$/i.test(String(f.name))) return false;
    const hay = [f.name, f.folder, f.caption, ...(f.tags ?? [])].join(" ").toLowerCase();
    return artQ.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w.replace(/^#/, "")));
  }).slice(0, 150);

  // Save a version: a PNG (as seen, also the board's thumbnail) and the editable .excalidraw file, both saved into the
  // workspace's media under "Boards" and tagged with this board, so they survive a rename.
  const exportBoard = async (label = "") => {
    if (!xapi) return;
    setStatus("Saving version…");
    const elements = xapi.getSceneElements();
    const appState = xapi.getAppState();
    const fileMap = xapi.getFiles();
    const name = `${title}${label ? ` — ${label}` : ""} ${stamp()}`;
    const png = await exportToBlob({ elements, appState: { ...appState, exportBackground: true, exportWithDarkMode: true }, files: fileMap, mimeType: "image/png", exportPadding: 32 });
    await api.hubUpload(ws, project, `${name}.png`, `Export of board ${title}`, "Boards", await dataUrl(png), board.id);
    const json = serializeAsJSON(elements, appState, fileMap, "local");
    await api.hubUpload(ws, project, `${name}.excalidraw`, `Editable copy of board ${title}`, "Boards", await dataUrl(new Blob([json], { type: "application/json" })), board.id);
    setStatus("Version saved to MEDIA › Boards");
    reload();
  };
  const save = (label = "") => exportBoard(label).then(() => setLabel(""), (e) => { setStatus(""); fail(e); });

  // Restore: the current board is saved as a version first, then every element is replaced by the saved one for
  // everyone (versions bumped past the live ones, so last-writer-wins keeps the restore).
  const restore = async (v: Row) => {
    if (!xapi) return;
    try {
      await exportBoard("before restore");
      setStatus("Restoring…");
      const url = String(await api.hubFile(ws, v.id, String(v.fields?.name)));
      const bin = atob(url.slice(url.indexOf(",") + 1));
      const scene = await loadFromBlob(new Blob([Uint8Array.from(bin, (ch) => ch.charCodeAt(0))], { type: "application/json" }), null, null);
      const now = xapi.getSceneElementsIncludingDeleted();
      const top = Math.max(0, ...now.map((e) => e.version), ...scene.elements.map((e) => e.version)) + 1;
      const bump = <T extends object>(e: T, extra: object = {}) => ({ ...e, ...extra, version: top, versionNonce: (Math.random() * 2 ** 31) | 0, updated: Date.now() });
      const keep = new Set(scene.elements.map((e) => e.id));
      xapi.addFiles(Object.values(scene.files ?? {}));
      xapi.updateScene({
        elements: [...now.filter((e) => !keep.has(e.id)).map((e) => bump(e, { isDeleted: true })), ...scene.elements.map((e) => bump(e))] as never,
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      loadFiles(xapi, scene.elements as unknown as El[]);
      setRestoring(""); setVersionsOpen(false);
      setStatus(`Restored ${String(v.fields?.name).replace(/\.excalidraw$/, "")}`);
    } catch (e) { setStatus(""); fail(e); }
  };

  // Docs dropped or picked: each becomes workspace media plus elements placed where it was dropped (or mid-screen).
  const addDocs = async (list: File[], at?: { x: number; y: number }) => {
    if (!xapi || !list.length) return;
    const st = xapi.getAppState();
    let { x, y } = at ?? { x: -st.scrollX + st.width / 2 / st.zoom.value - 150, y: -st.scrollY + st.height / 2 / st.zoom.value - 100 };
    try {
      for (const f of list) {
        if (f.size > 50 * 1024 * 1024) throw new Error(`${f.name} is over 50 MB.`);
        setStatus(`Adding ${f.name}…`);
        let els;
        if (TEXT.test(f.name)) {
          const text = (await f.text()).slice(0, 8000);
          els = convertToExcalidrawElements([{ type: "text", x, y, text, fontSize: 16, strokeColor: INK } as never]);
        } else {
          const media = await api.hubUpload(ws, project, f.name, `On board: ${title}`, "Boards", await dataUrl(f));
          const label = `📄 ${f.name}\n${size(f.size)} · link ↗ saves it`;
          if (/\.pdf$/i.test(f.name)) {
            const png = await pdfPreview(f).catch(() => null);
            if (png) {
              const pid = await api.hubUpload(ws, project, `${f.name} page 1.png`, `Preview of ${f.name}`, "Boards", await dataUrl(png));
              files.current.add(pid);
              xapi.addFiles([{ id: pid, dataURL: await dataUrl(png), mimeType: "image/png", created: Date.now() } as unknown as BinaryFileData]);
              const img = await createImageBitmap(png);
              const h = Math.round((300 * img.height) / img.width);
              els = convertToExcalidrawElements([
                { type: "image", x, y, width: 300, height: h, fileId: pid, link: DOC_LINK + media } as never,
                { type: "text", x, y: y + h + 8, text: label, fontSize: 14, strokeColor: INK, link: DOC_LINK + media } as never,
              ]);
            }
          }
          els ??= convertToExcalidrawElements([{
            type: "rectangle", x, y, width: 300, height: 90, backgroundColor: NOTE_FILL, fillStyle: "solid", strokeColor: NOTE_FILL, roughness: 0, roundness: { type: 3 },
            link: DOC_LINK + media, label: { text: label, strokeColor: NOTE_INK, fontSize: 16 },
          } as never]);
        }
        xapi.updateScene({ elements: [...xapi.getSceneElementsIncludingDeleted(), ...els], captureUpdate: CaptureUpdateAction.IMMEDIATELY });
        x = Math.max(...els.map((el) => el.x + el.width)) + 40; // next doc to the right
      }
      setStatus(list.length > 1 ? `Added ${list.length} docs` : `Added ${list[0].name}`);
      reload();
    } catch (e) { setStatus(""); fail(e); }
  };
  const onDocDrop = (e: React.DragEvent) => {
    const list = [...e.dataTransfer.files].filter((f) => DOC.test(f.name));
    if (!list.length || !xapi || !canDraw) return; // images and .excalidraw files go to the canvas as before
    e.preventDefault(); e.stopPropagation();
    const p = viewportCoordsToSceneCoords({ clientX: e.clientX, clientY: e.clientY }, xapi.getAppState());
    addDocs(list, { x: p.x, y: p.y });
  };
  // A doc's link saves the file (its media record) through the browser's download.
  const openDoc = useCallback(async (el: { link?: string | null }, ev: CustomEvent<{ nativeEvent: MouseEvent | React.PointerEvent<HTMLCanvasElement> }>) => {
    const np = notePath(el.link);
    if (np) {
      ev.preventDefault();
      api.vaultNoteOpen(np).then(() => setStatus(`Opened ${np.split("/").pop()}`), (e) => setStatus(String(e)));
      return;
    }
    if (!el.link?.startsWith(DOC_LINK)) return;
    ev.preventDefault();
    const id = el.link.slice(DOC_LINK.length);
    const name = mediaName(id);
    try {
      const a = document.createElement("a");
      a.href = String(await api.hubFile(ws, id, name)); a.download = name; a.click();
      setStatus(`Saved ${name} to Downloads`);
    } catch (e) { fail(e); }
  }, [ws, b.records, fail]); // eslint-disable-line react-hooks/exhaustive-deps

  // Import: adds a .excalidraw file's elements to this board; its images are uploaded as workspace media first.
  const importBoard = async (f: File | undefined) => {
    if (!xapi || !f) return;
    try {
      setStatus("Importing…");
      const scene = await loadFromBlob(f, null, null);
      const remap = new Map<string, string>();
      for (const file of Object.values(scene.files ?? {})) {
        const id = await api.hubUpload(ws, project, `imported ${stamp()}.${(file.mimeType.split("/")[1] ?? "png").replace("jpeg", "jpg").replace("svg+xml", "svg")}`, `Imported into board ${title}`, "Boards", file.dataURL);
        remap.set(file.id, id);
        files.current.add(id);
        xapi.addFiles([{ ...file, id } as BinaryFileData]);
      }
      const have = new Set(xapi.getSceneElementsIncludingDeleted().map((e) => e.id));
      const added = scene.elements.filter((e) => !have.has(e.id) && !e.isDeleted).map((e) => ("fileId" in e && e.fileId && remap.has(e.fileId) ? { ...e, fileId: remap.get(e.fileId) } : e));
      xapi.updateScene({ elements: [...xapi.getSceneElementsIncludingDeleted(), ...(added as never[])], captureUpdate: CaptureUpdateAction.IMMEDIATELY });
      setStatus(`Imported ${added.length} items`);
      reload();
    } catch (e) { setStatus(""); fail(e); }
  };

  // Comments (B4): a pin is a board_note at a spot on the board; replies name their pin. Each is its own record, so
  // two people commenting at once never overwrite each other. Drawn over the canvas, following its scroll and zoom.
  const notes: Row[] = (b.records ?? []).filter((r: Row) => r.kind === "board_note" && r.fields?.board === board.id);
  const byTime = (x: Row, y: Row) => String(x.updated_at).localeCompare(String(y.updated_at));
  const pins = notes.filter((n) => !n.fields?.reply_to && typeof n.fields?.x === "number").sort(byTime);
  const open = pins.filter((p) => !p.fields?.done).length;
  const nameOf = (id: string) => String((b.members ?? []).find((m: Row) => m.user_id === id)?.name ?? (id === me ? "You" : "Someone"));
  const [view, setView] = useState({ x: 0, y: 0, z: 1 });
  const [placing, setPlacing] = useState(false);
  const [thread, setThread] = useState<{ id: string } | { x: number; y: number } | null>(null);
  const [text, setText] = useState("");
  const [side, setSide] = useState<"" | "story" | "road">("");
  useEffect(() => { if (xapi) { const st = xapi.getAppState(); setView({ x: st.scrollX, y: st.scrollY, z: st.zoom.value }); } }, [xapi]);
  const at = (x: number, y: number) => ({ left: (x + view.x) * view.z, top: (y + view.y) * view.z });
  const openPin = thread && "id" in thread ? pins.find((p) => p.id === thread.id) : undefined;
  const spot = openPin ? { x: Number(openPin.fields.x), y: Number(openPin.fields.y) } : thread && "x" in thread ? thread : null;
  const shown = openPin ? [openPin, ...notes.filter((n) => n.fields?.reply_to === openPin.id).sort(byTime)] : [];
  const note = (action: "create" | "update" | "delete", fields: Row | null, id?: string) =>
    api.hubEdit(ws, action, "board_note", project, fields, id).then((nid) => { reload(); return nid; }, (e) => { fail(e); throw e; });
  const send = async () => {
    const t = text.trim();
    if (!t || !thread) return;
    if ("id" in thread) await note("create", { board: board.id, reply_to: thread.id, text: t });
    else setThread({ id: String(await note("create", { board: board.id, x: thread.x, y: thread.y, text: t })) });
    setText("");
  };

  // Storyboard / roadmap (B5): side panels over this board's frames and the project's hub tasks.
  const saveFile = async (name: string, blob: Blob) => {
    await api.hubUpload(ws, project, name, `From board ${title}`, "Boards", await dataUrl(blob));
    setStatus(`${name} saved to MEDIA › Boards`);
    reload();
  };
  // Book of Secrets (B6, D063), on a PC with the vault: link a note to the selected items, or save the board into a
  // project's vault folder (PNG + Markdown note) after a preview of the exact files and text. Nothing is replaced.
  const [targets, setTargets] = useState<Row[] | null>(null); // projects with a vault folder; null = no vault here
  useEffect(() => { api.vaultBoardTargets().then(setTargets, () => setTargets(null)); }, []);
  // The board's own vault project: the local project shared into this hub project, else one named like the project,
  // else like the workspace (a "Boards" project in BOMBSQUAD belongs to BOMBSQUAD). Its notes are listed first.
  const projName = String((b.projects ?? []).find((p: Row) => p.id === project)?.name ?? "").toLowerCase();
  const named = (n: string) => targets?.find((t) => n && String(t.name).toLowerCase() === n);
  const home = targets?.find((t) => t.id === b.links?.[project]) ?? named(projName) ?? named(wsName.toLowerCase());
  const [vaultOpen, setVaultOpen] = useState<"" | "link" | "save">("");
  const [noteQ, setNoteQ] = useState("");
  const [found, setFound] = useState<Row[]>([]);
  useEffect(() => {
    if (vaultOpen !== "link") return;
    const t = window.setTimeout(() => api.vaultNotes(noteQ, home?.id).then(setFound, (e) => setStatus(String(e))), 200);
    return () => window.clearTimeout(t);
  }, [vaultOpen, noteQ, home?.id]);
  const selected = () => new Set(xapi ? Object.keys(xapi.getAppState().selectedElementIds ?? {}) : []);
  const linkNote = (path: string | null) => {
    const ids = selected();
    if (!xapi || !ids.size) { setStatus("Select something on the board first."); return; }
    patchEls(xapi, ids, () => ({ link: path ? NOTE_LINK + encodeURIComponent(path) : null }) as never);
    setStatus(path ? `Linked ${path.split("/").pop()} — click its link ↗ to open` : "Note link removed");
    setVaultOpen("");
  };
  const [bos, setBos] = useState<{ target: string; stamp: string; png: string; md: string; paths: string[] } | null>(null);
  const prepVault = async (target: string) => {
    if (!xapi || !target) return;
    try {
      setStatus("Preparing preview…");
      const when = stamp();
      const paths = await api.vaultBoardSave(target, title, when, "", "", true);
      const elements = xapi.getSceneElements();
      const blob = await exportToBlob({ elements, appState: { ...xapi.getAppState(), exportBackground: true, exportWithDarkMode: true }, files: xapi.getFiles(), mimeType: "image/png", exportPadding: 32 });
      const projName = String((b.projects ?? []).find((p: Row) => p.id === project)?.name ?? "this workspace");
      const md = vaultNote(title, projName, new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC", paths[0].split(/[\\/]/).pop()!, elements as never,
        pins.filter((p) => !p.fields?.done).map((p) => ({ who: nameOf(p.created_by), text: String(p.fields?.text ?? "") })));
      setBos({ target, stamp: when, png: await dataUrl(blob), md, paths });
      setStatus("");
    } catch (e) { setBos(null); setStatus(String(e)); }
  };
  const openSave = () => {
    if (vaultOpen === "save") { setVaultOpen(""); return; }
    setVaultOpen("save");
    const pick = home ?? targets?.[0];
    if (pick) prepVault(String(pick.id)); else setBos(null);
  };
  const writeVault = async () => {
    if (!bos) return;
    try {
      const out = await api.vaultBoardSave(bos.target, title, bos.stamp, bos.png, bos.md);
      setStatus(`Saved to the Book of Secrets: ${out[1].split(/[\\/]/).slice(-3).join(" › ")}`);
      setVaultOpen(""); setBos(null);
    } catch (e) { setStatus(String(e)); }
  };

  const sideProps = (x: ExcalidrawImperativeAPI) => ({ x, ws, project, title, b, canDraw, fail, reload, save: saveFile });

  return (
    <div className={`board-shell ${bg}`}>
      <div className="board-bar">
        <button className="btn sm ghost" onClick={onBack}>← Boards</button>
        <span className="board-name">{title}</span>
        <span className="chip">{bg === "grid" ? "Dark grid" : "Blackboard"}</span>
        <span className="chip live" title="Changes sync to the workspace every second while this board is open">LIVE</span>
        {!canDraw && <span className="chip">view only</span>}
        <span className="dim small">{status}</span>
        <span style={{ flex: 1 }} />
        {canDraw && <button className={`btn sm ${placing ? "primary" : ""}`} onClick={() => { setPlacing(!placing); setThread(null); }} title="Click a spot on the board to pin a comment there. @name notifies them.">{placing ? "Click the board…" : `💬 Comment${open ? ` (${open})` : ""}`}</button>}
        <button className={`btn sm ${side === "story" ? "primary" : ""}`} aria-pressed={side === "story"} onClick={() => setSide(side === "story" ? "" : "story")} title="Shots in order: each frame is a shot">🎬 Storyboard</button>
        <button className={`btn sm ${side === "road" ? "primary" : ""}`} aria-pressed={side === "road"} onClick={() => setSide(side === "road" ? "" : "road")} title="This project's tasks and milestones, linked to the board">🗺 Roadmap</button>
        {/* One "Add" menu instead of four buttons (declutter 2026-12-02); every way of adding stays. */}
        {canDraw && (
          <span className="add-menu">
            <button className={`btn sm ${addOpen ? "primary" : ""}`} aria-haspopup="menu" aria-expanded={addOpen} onClick={() => setAddOpen(!addOpen)}>＋ Add ▾</button>
            {addOpen && (
              <div className="add-pop card" role="menu">
                <button role="menuitem" className="btn sm ghost" onClick={() => { setAddOpen(false); addNote(); }}>Note</button>
                <button role="menuitem" className="btn sm ghost" onClick={() => { setAddOpen(false); setArtOpen(true); }}>Artwork from workspace media…</button>
                <label role="menuitem" className="btn sm ghost" style={{ cursor: "pointer" }} title="PDF, Word, text or Markdown; or drop them on the board">Doc (PDF, Word, text)…<input type="file" multiple accept=".pdf,.doc,.docx,.odt,.rtf,.pages,.md,.markdown,.txt" hidden onChange={(e) => { addDocs([...(e.target.files ?? [])]); e.target.value = ""; setAddOpen(false); }} /></label>
                <label role="menuitem" className="btn sm ghost" style={{ cursor: "pointer" }}>Import a board file…<input type="file" accept=".excalidraw,application/json" hidden onChange={(e) => { importBoard(e.target.files?.[0]); e.target.value = ""; setAddOpen(false); }} /></label>
              </div>
            )}
          </span>
        )}
        {canDraw && <button className="btn sm" onClick={() => setVersionsOpen(!versionsOpen)} aria-expanded={versionsOpen}>Versions{versions.length ? ` (${versions.length})` : ""}</button>}
        {targets && canDraw && <button className={`btn sm ${vaultOpen === "link" ? "primary" : ""}`} aria-expanded={vaultOpen === "link"} onClick={() => setVaultOpen(vaultOpen === "link" ? "" : "link")} title="Link a Book of Secrets note to the selected items">📓 Link note</button>}
        {targets && <button className={`btn sm ${vaultOpen === "save" ? "primary" : ""}`} aria-expanded={vaultOpen === "save"} onClick={openSave} title="Save this board (picture + note) into a project's Book of Secrets folder; you see the files first">📓 Save to vault</button>}
        {canDraw && <button className="btn sm primary" onClick={() => save()}>Save to workspace</button>}
      </div>
      {artOpen && (
        <div className="card board-versions">
          <div className="row"><span className="small dim">Click artwork to place it in the middle of the view. It stays linked to the original file in workspace media.</span><span style={{ flex: 1 }} /><button className="btn sm ghost" onClick={() => setArtOpen(false)}>Close</button></div>
          <input className="input" autoFocus placeholder="Search name, tag or folder" aria-label="Search workspace artwork" value={artQ} onChange={(e) => setArtQ(e.target.value)} />
          {!art.length ? <div className="dim small">No images in this workspace's media{artQ ? " match" : " yet. Add artwork on the MEDIA tab"}.</div> : (
            <div className="asset-grid" style={{ maxHeight: 300, overflow: "auto" }}>
              {art.map((r: Row) => (
                <button key={r.id} className="asset-tile" onClick={() => placeArt(String(r.id))} title={String(r.fields?.name)}>
                  <LazyThumb k={`hub|${r.id}`} load={() => api.hubFile(ws, r.id, String(r.fields?.name)) as Promise<string>} alt={String(r.fields?.name)} h={90} />
                  <span className="ellipsis small">{r.fields?.name}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {vaultOpen === "link" && (
        <div className="card board-versions">
          <div className="small dim">Select items on the board, then pick a Book of Secrets note. Its link ↗ opens the note on a PC that has it.</div>
          <input className="input" autoFocus placeholder="Search notes, e.g. fly shot list" aria-label="Search Book of Secrets notes" value={noteQ} onChange={(e) => setNoteQ(e.target.value)} />
          <div className="col" style={{ gap: 2, maxHeight: 260, overflow: "auto" }}>
            {!found.length ? <div className="dim small">No notes match.</div> : found.map((n: Row, i: number) => (
              <div key={n.path} className="col" style={{ gap: 2 }}>
              {(i === 0 || found[i - 1].near !== n.near) && <div className="dim small" style={{ marginTop: i ? 6 : 0 }}>{n.near ? `In ${home?.name ?? "this project"}` : "Elsewhere in the Book of Secrets"}</div>}
              <button className="btn sm ghost" style={{ justifyContent: "flex-start", textAlign: "left" }} title={n.path} onClick={() => linkNote(String(n.path))}>
                <b>{n.name}</b>&nbsp;<span className="dim small">{String(n.path).split("/").slice(0, -1).join(" › ")}</span>
              </button>
              </div>
            ))}
          </div>
          <div className="row" style={{ gap: 6 }}>
            <button className="btn sm ghost" onClick={() => linkNote(null)}>Remove link from selected</button>
            <button className="btn sm ghost" style={{ marginLeft: "auto" }} onClick={() => setVaultOpen("")}>Close</button>
          </div>
        </div>
      )}
      {vaultOpen === "save" && (
        <div className="card board-versions" style={{ width: 480 }}>
          <b className="small">Save to the Book of Secrets</b>
          {!targets?.length ? <div className="dim small">No project here has a Book of Secrets folder.</div> : (
            <>
              <select className="input" aria-label="Project folder" value={bos?.target ?? ""} onChange={(e) => prepVault(e.target.value)}>
                {!bos && <option value="">Pick a project…</option>}
                {targets.map((t: Row) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
              {bos && (
                <>
                  <div className="small dim">Writes 2 new files (nothing is replaced):</div>
                  <div className="mono" style={{ fontSize: 11, overflowWrap: "anywhere" }}>{bos.paths.map((p) => <div key={p}>{p}</div>)}</div>
                  <img src={bos.png} alt="Board picture to save" style={{ maxWidth: "100%", maxHeight: 140, objectFit: "contain", alignSelf: "flex-start" }} />
                  <pre className="small" style={{ maxHeight: 200, overflow: "auto", whiteSpace: "pre-wrap", margin: 0 }}>{bos.md}</pre>
                </>
              )}
              <div className="row" style={{ gap: 6 }}>
                <button className="btn sm primary" disabled={!bos} onClick={writeVault}>Write these 2 files</button>
                <button className="btn sm ghost" style={{ marginLeft: "auto" }} onClick={() => { setVaultOpen(""); setBos(null); }}>Cancel</button>
              </div>
            </>
          )}
        </div>
      )}
      {versionsOpen && (
        <div className="card board-versions">
          <div className="row" style={{ gap: 6 }}>
            <input className="input" placeholder="Label, e.g. pitch draft" value={label} aria-label="Version label" maxLength={60}
              onChange={(e) => setLabel(e.target.value)} onKeyDown={(e) => e.key === "Enter" && save(label.trim())} style={{ flex: 1 }} />
            <button className="btn sm primary" onClick={() => save(label.trim())}>Save version</button>
          </div>
          {!versions.length ? <div className="dim small">No saved versions yet.</div> : versions.map((v: Row) => (
            <div key={v.id} className="row" style={{ gap: 6, alignItems: "center" }}>
              <span className="small" style={{ flex: 1 }}>{String(v.fields?.name).replace(/\.excalidraw$/, "")}</span>
              {restoring === v.id ? (
                <>
                  <button className="btn sm" style={{ color: "var(--signal)" }} onClick={() => restore(v)}>Restore for everyone</button>
                  <button className="btn sm ghost" onClick={() => setRestoring("")}>Keep</button>
                </>
              ) : <button className="btn sm ghost" onClick={() => setRestoring(v.id)}>Restore</button>}
            </div>
          ))}
        </div>
      )}
      <div className="board-canvas" onDropCapture={onDocDrop} onDragOverCapture={(e) => e.preventDefault()}>
        <Excalidraw
          excalidrawAPI={setXapi}
          initialData={initial.current as never}
          theme="dark"
          viewModeEnabled={!canDraw}
          onChange={onChange}
          onPointerUpdate={({ pointer: p }) => { pointer.current = { x: p.x, y: p.y }; }}
          isCollaborating
          generateIdForFile={generateIdForFile}
          onLinkOpen={openDoc}
          onScrollChange={(x, y, zoom) => setView({ x, y, z: zoom.value })}
          UIOptions={{ canvasActions: { changeViewBackgroundColor: false, toggleTheme: false, loadScene: false, saveToActiveFile: false, export: false } }}
        >
          <MainMenu>
            <MainMenu.DefaultItems.SaveAsImage />
            <MainMenu.DefaultItems.ClearCanvas />
            <MainMenu.DefaultItems.Help />
          </MainMenu>
        </Excalidraw>
        {xapi && side && (side === "story" ? <Storyboard {...sideProps(xapi)} /> : <Roadmap {...sideProps(xapi)} />)}
        {pins.map((p) => (
          <button key={p.id} className={`pin ${p.fields?.done ? "done" : ""} ${openPin?.id === p.id ? "open" : ""}`} style={at(Number(p.fields.x), Number(p.fields.y))}
            title={`${nameOf(p.created_by)}: ${p.fields?.text}`} aria-label={`Comment by ${nameOf(p.created_by)}`}
            onClick={() => { setThread(openPin?.id === p.id ? null : { id: p.id }); setText(""); }}>
            {p.fields?.done ? "✓" : nameOf(p.created_by).slice(0, 1).toUpperCase()}
          </button>
        ))}
        {placing && xapi && (
          <div className="pin-catch" onPointerDown={(e) => {
            const pt = viewportCoordsToSceneCoords({ clientX: e.clientX, clientY: e.clientY }, xapi.getAppState());
            setPlacing(false); setThread({ x: pt.x, y: pt.y }); setText("");
          }} />
        )}
        {spot && (
          <div className="card pin-thread" style={{ left: Math.max(8, Math.min(at(spot.x, spot.y).left + 22, window.innerWidth - 340)), top: Math.max(8, at(spot.x, spot.y).top - 10) }}>
            {shown.map((n) => (
              <div key={n.id} className="col" style={{ gap: 2 }}>
                <div className="small"><b>{nameOf(n.created_by)}</b> <span className="dim">{String(n.updated_at ?? "").slice(0, 16).replace("T", " ")}</span>
                  {n.created_by === me && <button className="btn sm ghost" style={{ marginLeft: 6 }} onClick={() => note("delete", null, n.id).then(() => n === openPin && setThread(null), () => {})}>Delete</button>}</div>
                <div className="small" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{withMentions(String(n.fields?.text ?? ""))}</div>
              </div>
            ))}
            {canDraw && <textarea className="input" rows={2} autoFocus maxLength={2000} value={text} aria-label={openPin ? "Reply" : "Comment"}
              placeholder={openPin ? "Reply… (@name to notify)" : "Comment… (@name to notify)"} onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send().catch(() => {}); } if (e.key === "Escape") setThread(null); }} />}
            <div className="row" style={{ gap: 6 }}>
              {canDraw && <button className="btn sm primary" disabled={!text.trim()} onClick={() => send().catch(() => {})}>{openPin ? "Reply" : "Pin it"}</button>}
              {canDraw && openPin && <button className="btn sm" onClick={() => note("update", { done: !openPin.fields?.done }, openPin.id).catch(() => {})}>{openPin.fields?.done ? "Reopen" : "Resolve"}</button>}
              <button className="btn sm ghost" style={{ marginLeft: "auto" }} onClick={() => setThread(null)}>Close</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
