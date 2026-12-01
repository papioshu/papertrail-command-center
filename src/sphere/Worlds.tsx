import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties } from "react";
import type { Row } from "../api";
import { WORLDS, worldById, type WorldId } from "./worldDefs";

/* Home: three worlds in one orbital system (owner 2026-12-01). The focused world is the full particle sphere (one
   WebGL context, as before); the other two orbit it as small worlds drawn in CSS. The orbit is pure CSS animation
   (compositor only, no JS loop), stops under reduced motion and when the pointer rests on a world. Clicking one
   zooms it in: the current world falls back, the engine is rebuilt in the new world's look, then eases forward. */
const Sphere = lazy(() => import("./Sphere"));

export default function Worlds({ world, setWorld, projects, counts, links, selected, highlightWorkspace, onHover, onOpen }: {
  world: WorldId; setWorld: (w: WorldId) => void; projects: Row[]; counts: Record<WorldId, number>; links: Row[];
  selected: string | null; highlightWorkspace?: string | null; onHover: (id: string | null) => void; onOpen: (id: string) => void;
}) {
  const w = worldById(world);
  const others = WORLDS.filter((x) => x.id !== world);
  const [phase, setPhase] = useState<"in" | "out" | "enter">("in");
  const [launch, setLaunch] = useState<WorldId | null>(null);
  const fallback = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(fallback.current), []);

  const go = (id: WorldId) => {
    if (id === world || phase === "out") return;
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
    <div className="worlds" data-world={world} style={{ ["--wglow" as string]: w.glow } as CSSProperties}>
      <div className="orbit-path" aria-hidden />
      <div className={`world-core ${phase}`} onAnimationEnd={() => setPhase("in")}>
        <Suspense fallback={<div className="sphere" />}>
          {projects.length > 0
            ? <Sphere key={world} projects={projects} links={links} selected={selected} highlightWorkspace={highlightWorkspace} look={w.style} onReady={ready} onHover={onHover} onOpen={onOpen} />
            : <div className="sphere"><div className="empty world-empty">No projects in {w.name} yet.</div></div>}
        </Suspense>
      </div>
      {others.map((o, i) => (
        // keyed by the focused world too: both small worlds restart together, half an orbit apart
        <button key={`${world}:${o.id}`} className={`moon ${i ? "b" : "a"} ${launch === o.id ? "launch" : ""}`} data-w={o.id} onClick={() => go(o.id)}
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
