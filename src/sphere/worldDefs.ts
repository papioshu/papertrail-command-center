/* The home screen's three worlds (owner 2026-12-01): MAIN (everything else, the Book of Secrets sphere), BOMBSQUAD
   (green) and CLOUD CHASERS (red). A project belongs to a world by its workspace name. Each world has its own look in the
   particle engine: colour and structure, so a world reads as its own place rather than a recolour. */
export type V3 = [number, number, number];
export type WorldId = "main" | "bombsquad" | "flywing";

export type WorldStyle = {
  shell: [V3, V3]; // surface dust, two ends of a gradient
  ribbon: V3;
  ribbonHot: V3;
  atmo: V3; // atmosphere / rim
  line: V3; // link arcs
  tint: V3; // node colours are pulled toward this, so brand colours sit inside the world's palette
  ribbons: number; // relative to the quality tier (1 = as tiered)
  ribbonLat: number; // how far ribbons wander from their great circle
  rings: number; // tight orbital rings (BOMBSQUAD)
  wings: number; // broad mirrored sweeping bands (CLOUD CHASERS)
  embers: number; // extra halo particles that sit further out (CLOUD CHASERS)
};

export type World = { id: WorldId; name: string; tagline: string; glow: string; match: RegExp | null; style: WorldStyle };

export const WORLDS: World[] = [
  {
    id: "main", name: "PAPERTRAIL", tagline: "Book of Secrets · every other project", glow: "#8b7bff", match: null,
    style: { shell: [[0.22, 0.45, 1.0], [0.45, 0.78, 1.0]], ribbon: [0.72, 0.62, 1.0], ribbonHot: [1.0, 0.72, 0.95], atmo: [0.16, 0.3, 1.0], line: [0.7, 0.6, 1.0], tint: [0.5, 0.43, 0.67], ribbons: 1, ribbonLat: 1.1, rings: 0, wings: 0, embers: 0 },
  },
  {
    id: "bombsquad", name: "BOMBSQUAD", tagline: "Squad world · site, bounty board, vault", glow: "#3ee08f", match: /bomb|bmbsqd/i,
    style: { shell: [[0.05, 0.42, 0.2], [0.3, 0.95, 0.55]], ribbon: [0.35, 1.0, 0.6], ribbonHot: [0.85, 1.0, 0.55], atmo: [0.08, 0.75, 0.32], line: [0.5, 1.0, 0.65], tint: [0.25, 0.62, 0.38], ribbons: 0.5, ribbonLat: 0.5, rings: 3, wings: 0, embers: 0 },
  },
  {
    id: "flywing", name: "CLOUD CHASERS", tagline: "FLY WING GENESIS · mint, media, contracts", glow: "#ff4d5e", match: /fly ?wing/i,
    style: { shell: [[0.5, 0.06, 0.1], [1.0, 0.36, 0.3]], ribbon: [1.0, 0.42, 0.38], ribbonHot: [1.0, 0.8, 0.55], atmo: [0.85, 0.12, 0.16], line: [1.0, 0.55, 0.5], tint: [0.7, 0.3, 0.3], ribbons: 0.5, ribbonLat: 0.8, rings: 0, wings: 2, embers: 1 },
  },
];

export const worldById = (id: string | null | undefined) => WORLDS.find((w) => w.id === id) ?? WORLDS[0];

/** The world a workspace belongs to: the first branded world whose pattern matches, else MAIN. */
export function worldOf(workspace: string | null | undefined): WorldId {
  return WORLDS.find((w) => w.match?.test(workspace ?? ""))?.id ?? "main";
}
