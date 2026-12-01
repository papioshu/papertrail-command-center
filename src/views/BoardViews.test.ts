import { describe, expect, it, vi } from "vitest";
vi.mock("@excalidraw/excalidraw", () => ({}));
vi.mock("../api", () => ({ api: {} }));
import { shotCsv, storyOrder, vaultNote } from "./BoardViews";

const f = (id: string, x: number, y: number, shot: object = {}, name = id) => ({ id, type: "frame", version: 1, x, y, width: 100, name, customData: { shot } });

describe("storyboard", () => {
  it("orders shots by scene (numeric), then rows, then left to right", () => {
    const shots = [f("c", 0, 0, { scene: "10" }), f("b", 500, 0, { scene: "2" }), f("a2", 300, 10, { scene: "2" }), f("row2", 0, 400, { scene: "2" }), f("first", 0, 0, { scene: "1" })];
    expect(storyOrder(shots).map((s) => s.id)).toEqual(["first", "a2", "b", "row2", "c"]);
  });
  it("writes a quoted CSV shot list with names and task titles", () => {
    const csv = shotCsv([{ ...f("s1", 0, 0, { scene: "1", duration: 2.5, dialogue: 'He says "go", then, runs\nfast', assignee: "u1" }, "Open"), customData: { task: "t1", shot: { scene: "1", duration: 2.5, dialogue: 'He says "go", then, runs\nfast', assignee: "u1" } } }], () => "Rich", () => "Animatic");
    const [head, row] = csv.trim().split("\r\n");
    expect(head).toBe('"#","Scene","Shot","Seconds","Angle","Movement","Action","Dialogue","Status","Assigned","Task"');
    expect(row).toBe('"1","1","Open","2.5","","","","He says ""go"", then, runs\nfast","draft","Rich","Animatic"');
  });
});

describe("Book of Secrets note", () => {
  it("lists words top to bottom, linked notes once, open comments; skips deleted items", () => {
    const els = [
      { type: "text", x: 0, y: 50, text: "second\nline" },
      { type: "text", x: 0, y: 0, text: "first" },
      { type: "text", x: 0, y: 9, text: "gone", isDeleted: true },
      { type: "rectangle", x: 0, y: 0, link: "ptcc-note:" + encodeURIComponent("02 Projects/Fly/Shot list.md") },
      { type: "text", x: 5, y: 5, text: " ", link: "ptcc-note:" + encodeURIComponent("02 Projects/Fly/Shot list.md") },
    ];
    expect(vaultNote("Pitch", "FLY", "2026-12-01 17:00", "Pitch 1.png", els, [{ who: "Rich", text: "move\nthis" }])).toBe(
      "# Pitch\n\nBoard in FLY, saved 2026-12-01 17:00 from Command Center (BOARDS).\n\n![[Pitch 1.png]]\n\n## On the board\n- first\n- second / line\n\n" +
      "## Linked notes\n- [[02 Projects/Fly/Shot list|Shot list]]\n\n## Open comments\n- **Rich:** move / this\n");
    // Teammates' text can't run in Obsidian (Dataview/Templater) or break out of a wikilink.
    const bad = [{ type: "text", x: 0, y: 0, text: "`$= dv.x()` <% tp %> ![x](https://t.co/a.png) [[Secret]]" },
      { type: "rectangle", x: 0, y: 0, link: "ptcc-note:" + encodeURIComponent("x]]\n`$=1`.md") }, { type: "rectangle", x: 0, y: 0, link: "ptcc-note:%E0%A4%A" }];
    expect(vaultNote("`T`", "P", "t", "B.png", bad, [{ who: "<b>", text: "`= 1`" }])).toBe(
      "# 'T'\n\nBoard in P, saved t from Command Center (BOARDS).\n\n![[B.png]]\n\n## On the board\n- '\\$\\= dv.x\\(\\)' &lt;\\% tp \\%&gt; \\!\\[x\\]\\(https://t.co/a.png\\) \\[\\[Secret\\]\\]\n\n## Open comments\n- **&lt;b&gt;:** '\\= 1'\n");
    // A typed backslash can't cancel the escape.
    expect(vaultNote("B", "P", "t", "B.png", [{ type: "text", x: 0, y: 0, text: "\\![x\\](u)" }], [])).toContain("- \\\\\\!\\[x\\\\\\]\\(u\\)\n");
    expect(vaultNote("B", "P", "t", "B.png", [], [])).toBe("# B\n\nBoard in P, saved t from Command Center (BOARDS).\n\n![[B.png]]\n");
  });
});
