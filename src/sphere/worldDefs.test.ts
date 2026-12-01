import { describe, expect, it } from "vitest";
import { worldById, worldOf, WORLDS } from "./worldDefs";

describe("worlds", () => {
  it("files workspaces into BOMBSQUAD, FLYWING or MAIN", () => {
    expect(worldOf("BOMBSQUAD")).toBe("bombsquad");
    expect(worldOf("BMBSQD merch")).toBe("bombsquad");
    expect(worldOf("FLY WING GENESIS")).toBe("flywing");
    expect(worldOf("FLYWING")).toBe("flywing");
    expect(worldOf("Papertrail Command Center")).toBe("main");
    expect(worldOf("UNSORTED")).toBe("main");
    expect(worldOf(null)).toBe("main");
  });
  it("falls back to MAIN for unknown ids, and every world has its own look", () => {
    expect(worldById("nope").id).toBe("main");
    expect(new Set(WORLDS.map((w) => w.style.atmo.join())).size).toBe(3);
  });
});
