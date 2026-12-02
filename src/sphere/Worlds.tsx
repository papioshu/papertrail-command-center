import { lazy, Suspense, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { Row } from "../api";
import type { MiniScreen } from "./engine";
import type { SphereCtl } from "./Sphere";
import { WORLDS, worldById, worldOf, type WorldId } from "./worldDefs";

/* Home: three worlds in one orbital system (owner 2026-12-01, refined 2026-12-02). The focused world is the full
   particle sphere; the other two are the same kind of globe at a smaller scale, drawn by the same engine into the
   same canvas (one WebGL context), orbiting it in depth. A small world is one click target (no node picking or
   labels); clicking it brings it forward while the focused one shrinks onto its place on the orbit.
   Without WebGL the small worlds fall back to the CSS globes on a CSS orbit. */
const Sphere = lazy(() => import("./Sphere"));

export default function Worlds({ world, setWorld, projects, allProjects, counts, links, selected, highlightWorkspace, onHover, onOpen }: {
  world: WorldId; setWorld: (w: WorldId) => void; projects: Row[]; allProjects: Row[]; counts: Record<WorldId, number>; links: Row[];
  selected: string | null; highlightWorkspace?: string | null; onHover: (id: string | null) => void; onOpen: (id: string) => void;
}) {
  const w = worldById(world);
  // orbit places: a world brought forward hands its place to the one it replaces, so nothing jumps
  const [slots, setSlots] = useState<WorldId[]>(() => WORLDS.filter((x) => x.id !== world).map((x) => x.id));
  const order = slots.includes(world) ? slots.map((s) => (s === world ? WORLDS.find((x) => x.id !== world && !slots.includes(x.id))!.id : s)) : slots;
  const others = order.map((id) => worldById(id));
  const minis = useMemo(() => others.map((o) => ({ id: o.id, style: o.style, projects: allProjects.filter((p) => worldOf(p.workspace) === o.id) })), [order.join(), allProjects]); // eslint-disable-line react-hooks/exhaustive-deps
  const ctl = useRef<SphereCtl | null>(null);
  const moons = useRef<Record<string, HTMLButtonElement | null>>({});
  const [gl, setGl] = useState(false);
  // every frame: the click targets follow the small worlds the engine just drew (direct style writes, no render)
  const place = (list: MiniScreen[]) => {
    if (!gl) setGl(true);
    for (const m of list) {
      const el = moons.current[m.id];
      if (!el) continue;
      el.style.translate = `${m.x.toFixed(1)}px ${m.y.toFixed(1)}px`;
      el.style.setProperty("--ms", `${(m.r * 2.1).toFixed(1)}px`);
      el.style.zIndex = m.z > 0 ? "6" : "4";
      el.style.setProperty("--md", m.hidden ? "0" : m.z > 0 ? "1" : "0.55");
      el.style.pointerEvents = m.hidden ? "none" : "";
      el.tabIndex = m.hidden ? -1 : 0; // the world dots above still switch to it
      if (m.hidden && document.activeElement === el) el.blur();
    }
  };
  const [phase, setPhase] = useState<"in" | "out" | "enter">("in");
  const [launch, setLaunch] = useState<WorldId | null>(null);
  const fallback = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(fallback.current), []);

  const go = (id: WorldId) => {
    if (id === world || phase === "out") return;
    const swapped = order.map((s) => (s === id ? world : s));
    if (ctl.current?.swap(id, () => { setSlots(swapped); setWorld(id); })) return;
    setSlots(swapped);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) { setWorld(id); return; }
    setLaunch(id);
    setPhase("out");
    window.setTimeout(() => {
      setWorld(id);
      setLaunch(null);
      // the new engine reports ready after its first frame; never leave the world hidden if it doesn't
      fallback.current = window.setTimeout(() => setPhase("enter"), 1500);
    }, 320);
  };
  const ready = () => { window.clearTimeout(fallback.current); setPhase((p) => (p === "out" ? "enter" : p)); };

  return (
    <div className={`worlds ${gl && projects.length ? "gl" : ""}`} data-world={world} style={{ ["--wglow" as string]: w.glow } as CSSProperties}>
      <div className="orbit-path" aria-hidden />
      <div className={`world-core ${phase}`} onAnimationEnd={() => setPhase("in")}>
        <Suspense fallback={<div className="sphere" />}>
          {projects.length > 0
            ? <Sphere projects={projects} links={links} selected={selected} highlightWorkspace={highlightWorkspace} look={w.style} onReady={ready} onHover={onHover} onOpen={onOpen}
                worldId={world} minis={minis} onMinis={place} ctl={ctl} />
            : <div className="sphere"><div className="empty world-empty">No projects in {w.name} yet.</div></div>}
        </Suspense>
      </div>
      {others.map((o, i) => (
        // CSS orbit (no WebGL) restarts both small worlds together, half an orbit apart; the engine's orbit carries on
        <button key={gl ? o.id : `${world}:${o.id}`} ref={(el) => { moons.current[o.id] = el; }} className={`moon ${i ? "b" : "a"} ${launch === o.id ? "launch" : ""}`} data-w={o.id} onClick={() => go(o.id)}
          onPointerEnter={() => ctl.current?.hold(o.id)} onPointerLeave={() => ctl.current?.hold(null)} onFocus={() => ctl.current?.hold(o.id)} onBlur={() => ctl.current?.hold(null)}
          style={{ ["--mc" as string]: o.glow } as CSSProperties} aria-label={`Focus the ${o.name} world (${counts[o.id]} projects)`} title={o.tagline}>
          <span className="moon-y">
            <span className="moon-globe"><span className="moon-ring" /></span>
            <span className="moon-label">{o.name}<small>{counts[o.id]} project{counts[o.id] === 1 ? "" : "s"}</small></span>
          </span>
        </button>
      ))}
      <div className="world-tag">
        <span className="label">World</span>
        <b>{w.name}</b>
        <span className="world-dots" role="group" aria-label="Worlds">
          {WORLDS.map((x) => <button key={x.id} className={x.id === world ? "on" : ""} style={{ ["--mc" as string]: x.glow } as CSSProperties} onClick={() => go(x.id)} aria-label={`${x.name} world`} aria-pressed={x.id === world} title={x.name} />)}
        </span>
      </div>
    </div>
  );
}
