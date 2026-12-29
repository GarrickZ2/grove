import { describe, expect, it } from "vitest";
import {
  fitOrbitBottom,
  fitOrbitSurfaces,
  fitOrbitWidths,
  isOrbitPanelOpen,
  migrateToOrbitSlots,
  openOrbitPanel,
  orbitSlotFor,
  terminalPositionOf,
  toggleOrbitPanel,
  ORBIT_BOTTOM_MIN,
  ORBIT_CHAT_MIN,
  ORBIT_DOCK_MAX,
  ORBIT_SIDE_MIN,
  visibilityToPersist,
  shownOrbitSurfaces,
  withAgentRule,
  withOrbitFront,
  type OrbitDockState,
} from "./orbitDock";

const base: OrbitDockState = {
  auxType: null,
  auxVisible: false,
  chatVisible: true,
  infoType: null,
  infoVisible: false,
  bottomVisible: false,
};

describe("orbitSlotFor", () => {
  it("docks the terminal below, the graph and info panels on the right, the rest on the left", () => {
    expect(orbitSlotFor("terminal", "aux")).toBe("bottom");
    expect(orbitSlotFor("graph", "aux")).toBe("dock");
    expect(orbitSlotFor("git", "info")).toBe("dock");
    expect(orbitSlotFor("plugin:x", "info")).toBe("dock");
    expect(orbitSlotFor("review", "aux")).toBe("aux");
    expect(orbitSlotFor("plugin:y", "aux")).toBe("aux");
  });
});

describe("toggleOrbitPanel", () => {
  it("opens a dock panel, switches to another, and closes the one showing", () => {
    const git = toggleOrbitPanel(base, "git", "dock");
    expect(git).toMatchObject({ infoType: "git", infoVisible: true });
    const notes = toggleOrbitPanel(git, "notes", "dock");
    expect(notes).toMatchObject({ infoType: "notes", infoVisible: true });
    expect(toggleOrbitPanel(notes, "notes", "dock")).toMatchObject({ infoType: "notes", infoVisible: false });
  });

  it("docks the terminal on the left when the setting says so", () => {
    expect(orbitSlotFor("terminal", "aux", "left")).toBe("aux");
    expect(terminalPositionOf("left")).toBe("left");
    expect(terminalPositionOf(undefined)).toBe("bottom");
    expect(toggleOrbitPanel({ ...base, auxType: "review", auxVisible: true }, "terminal", "aux"))
      .toMatchObject({ auxType: "terminal", auxVisible: true, bottomVisible: false });
  });

  it("toggles the bottom terminal independently of the other docks", () => {
    const open = toggleOrbitPanel({ ...base, infoType: "git", infoVisible: true }, "terminal", "bottom");
    expect(open).toMatchObject({ bottomVisible: true, infoVisible: true });
    expect(toggleOrbitPanel(open, "terminal", "bottom").bottomVisible).toBe(false);
  });

  it("brings the Agent back when the left panel closes", () => {
    const review = toggleOrbitPanel({ ...base, chatVisible: false }, "review", "aux");
    expect(review).toMatchObject({ auxType: "review", auxVisible: true, chatVisible: false });
    expect(toggleOrbitPanel(review, "review", "aux")).toMatchObject({ auxVisible: false, chatVisible: true });
  });

  it("openOrbitPanel never closes", () => {
    const open = openOrbitPanel(base, "stats", "dock");
    expect(openOrbitPanel(open, "stats", "dock")).toBe(open);
    expect(isOrbitPanelOpen(open, "stats", "dock")).toBe(true);
  });
});

describe("migrateToOrbitSlots", () => {
  it("carries an open terminal over when its position changes", () => {
    expect(migrateToOrbitSlots({ ...base, bottomVisible: true }, "left"))
      .toMatchObject({ auxType: "terminal", auxVisible: true, bottomVisible: false });
    const left = { ...base, auxType: "terminal", auxVisible: true };
    expect(migrateToOrbitSlots(left, "left")).toBe(left);
    expect(migrateToOrbitSlots(left, "bottom"))
      .toMatchObject({ auxType: null, auxVisible: false, bottomVisible: true });
  });

  it("moves a saved left-column terminal to the bottom dock", () => {
    expect(migrateToOrbitSlots({ ...base, auxType: "terminal", auxVisible: true }))
      .toMatchObject({ auxType: null, auxVisible: false, bottomVisible: true });
  });

  it("moves an open graph to the right dock and leaves other panels alone", () => {
    expect(migrateToOrbitSlots({ ...base, auxType: "graph", auxVisible: true, infoType: "git" }))
      .toMatchObject({ auxType: null, infoType: "graph", infoVisible: true });
    const review = { ...base, auxType: "review", auxVisible: true };
    expect(migrateToOrbitSlots(review)).toBe(review);
  });
});

describe("fitOrbitWidths / fitOrbitBottom", () => {
  it("keeps the Agent its minimum width", () => {
    const fit = fitOrbitWidths(1200, { aux: 900, dock: 500 }, { aux: true, dock: true, chat: true });
    expect(fit.dock).toBe(500);
    expect(fit.aux).toBe(1200 - ORBIT_CHAT_MIN - 500);
  });

  it("caps the dock and never goes below the side minimum", () => {
    expect(fitOrbitWidths(3000, { aux: 500, dock: 2000 }, { aux: false, dock: true, chat: true }).dock).toBe(ORBIT_DOCK_MAX);
    expect(fitOrbitWidths(500, { aux: 500, dock: 400 }, { aux: true, dock: true, chat: true }).aux).toBe(ORBIT_SIDE_MIN);
  });

  it("passes sizes through before the shell is measured", () => {
    expect(fitOrbitWidths(0, { aux: 1, dock: 2 }, { aux: true, dock: true, chat: true })).toEqual({ aux: 1, dock: 2 });
    expect(fitOrbitBottom(0, 999)).toBe(999);
  });

  it("bounds the terminal height", () => {
    expect(fitOrbitBottom(800, 50)).toBe(ORBIT_BOTTOM_MIN);
    expect(fitOrbitBottom(800, 700)).toBe(800 - 220);
  });
});

describe("Agent visibility", () => {
  it("keeps the Agent unless another panel is open", () => {
    const none = { ...base, chatVisible: false };
    expect(withAgentRule(none).chatVisible).toBe(true);
    expect(withAgentRule({ ...none, auxType: "review" }).chatVisible).toBe(true);
    for (const hidden of [{ ...none, auxType: "artifacts", auxVisible: true }, { ...none, infoType: "graph", infoVisible: true }, { ...none, bottomVisible: true }]) {
      expect(withAgentRule(hidden)).toBe(hidden);
    }
    // Closing the last of them brings it back.
    expect(withAgentRule(toggleOrbitPanel({ ...none, infoType: "graph", infoVisible: true }, "graph", "dock")).chatVisible).toBe(true);
    expect(withAgentRule(toggleOrbitPanel({ ...none, bottomVisible: true }, "terminal", "bottom")).chatVisible).toBe(true);
  });

  it("never saves the automatic narrow-window collapse", () => {
    // Desktop: Agent + Artifacts + Graph dock. Narrowing collapsed to Artifacts only.
    const desktop = { auxType: "artifacts", auxVisible: true, chatVisible: true, infoVisible: true };
    const collapsed = { auxType: "artifacts", auxVisible: true, chatVisible: false, infoVisible: false };
    expect(visibilityToPersist(collapsed, desktop, true)).toEqual(desktop);
  });

  it("saves the user's own desktop choice, with the Agent rule", () => {
    const hidden = { auxType: "artifacts", auxVisible: true, chatVisible: false, infoVisible: false };
    expect(visibilityToPersist(hidden, hidden, false)).toEqual(hidden);
    const infoOnly = { auxType: null, auxVisible: false, chatVisible: false, infoType: "graph", infoVisible: true };
    expect(visibilityToPersist(infoOnly, infoOnly, false)).toEqual(infoOnly);
    const nothing = { ...infoOnly, infoVisible: false };
    expect(visibilityToPersist(nothing, nothing, false).chatVisible).toBe(true);
  });
});

describe("a shell without room for every surface", () => {
  const both: OrbitDockState = { ...base, auxType: "review", auxVisible: true, infoType: "git", infoVisible: true, panelFront: "aux", agentFront: true };
  const NARROW = ORBIT_CHAT_MIN + ORBIT_SIDE_MIN - 1;
  const MEDIUM = ORBIT_CHAT_MIN + ORBIT_SIDE_MIN * 2 - 1;
  const shown = (state: OrbitDockState, width: number) => Object.entries(shownOrbitSurfaces(state, width)).filter(([, on]) => on).map(([key]) => key).sort().join("+");
  const press = (state: OrbitDockState, key: string, slot: "aux" | "dock" | "bottom", width: number) => withOrbitFront(state, toggleOrbitPanel(state, key, slot, width));

  it("shows one surface, or one panel beside the Agent, or everything", () => {
    expect(shown(both, NARROW)).toBe("chat");
    expect(shown({ ...both, agentFront: false }, NARROW)).toBe("aux");
    expect(shown({ ...both, chatVisible: false }, NARROW)).toBe("aux");
    expect(shown(both, MEDIUM)).toBe("aux+chat");
    expect(shown({ ...both, panelFront: "dock" }, MEDIUM)).toBe("chat+dock");
    expect(shown(both, MEDIUM + 1)).toBe("aux+chat+dock");
    // Not measured yet.
    expect(fitOrbitSurfaces(0, { aux: true, dock: true, chat: true }, both)).toEqual({ aux: true, dock: true, chat: true });
  });

  it("brings a covered panel to the front instead of closing it, then closes it to the Agent", () => {
    const git = press(both, "git", "dock", NARROW);
    expect(shown(git, NARROW)).toBe("dock");
    const review = press(git, "review", "aux", NARROW);
    expect(shown(review, NARROW)).toBe("aux");
    expect(shown(review, MEDIUM + 1)).toBe("aux+chat+dock");
    const closed = press(review, "review", "aux", NARROW);
    expect(closed.auxVisible).toBe(false);
    expect(shown(closed, NARROW)).toBe("chat");
  });

  it("opens a new panel in front", () => {
    const editor = press({ ...base, agentFront: true }, "editor", "aux", NARROW);
    expect(shown(editor, NARROW)).toBe("aux");
    expect(shown(press(editor, "notes", "dock", MEDIUM), MEDIUM)).toBe("chat+dock");
  });

  it("leaves a right panel for the terminal, which sits under the Agent", () => {
    const git = press(base, "git", "dock", NARROW);
    const terminal = press(git, "terminal", "bottom", NARROW);
    expect(shown(terminal, NARROW)).toBe("chat");
    const back = press(terminal, "git", "dock", NARROW);
    expect(isOrbitPanelOpen(back, "terminal", "bottom", NARROW)).toBe(false);
    const again = press(back, "terminal", "bottom", NARROW);
    expect(again.bottomVisible).toBe(true);
    expect(shown(again, NARROW)).toBe("chat");
    // With the Agent hidden the terminal shows alone.
    const alone = press({ ...back, chatVisible: false }, "terminal", "bottom", NARROW);
    expect(shown(alone, NARROW)).toBe("");
    expect(isOrbitPanelOpen(alone, "terminal", "bottom", NARROW)).toBe(true);
  });
});
