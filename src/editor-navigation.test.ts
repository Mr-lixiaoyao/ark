import { describe, expect, it } from "vitest";
import {
  EMPTY_EDITOR_NAVIGATION,
  editorNavigationAvailability,
  recordEditorNavigation,
  stepEditorNavigation,
  syncEditorNavigation,
  type EditorLocation,
} from "./editor-navigation";

const at = (tabId: string, line: number, column = 1): EditorLocation => ({
  tabId,
  path: `/repo/${tabId}`,
  line,
  column,
});

describe("editor navigation history", () => {
  it("records file locations and truncates the forward branch", () => {
    let state = recordEditorNavigation(EMPTY_EDITOR_NAVIGATION, at("a.ts", 8), at("b.ts", 1));
    state = recordEditorNavigation(state, at("b.ts", 23), at("c.ts", 4));
    expect(state.entries).toEqual([at("a.ts", 8), at("b.ts", 23), at("c.ts", 4)]);

    state = stepEditorNavigation(state, -1).state;
    state = recordEditorNavigation(state, at("b.ts", 23), at("d.ts", 2));
    expect(state.entries).toEqual([at("a.ts", 8), at("b.ts", 23), at("d.ts", 2)]);
    expect(editorNavigationAvailability(state)).toEqual({ back: true, fwd: false });
  });

  it("syncs the current cursor before stepping without adding an entry", () => {
    let state = recordEditorNavigation(EMPTY_EDITOR_NAVIGATION, at("a.ts", 1), at("b.ts", 1));
    state = syncEditorNavigation(state, at("b.ts", 42, 7));
    const back = stepEditorNavigation(state, -1);
    const forward = stepEditorNavigation(back.state, 1);
    expect(forward.target).toEqual(at("b.ts", 42, 7));
  });

  it("deduplicates an identical destination", () => {
    const state = recordEditorNavigation(EMPTY_EDITOR_NAVIGATION, null, at("a.ts", 3));
    expect(recordEditorNavigation(state, at("a.ts", 3), at("a.ts", 3))).toEqual(state);
  });
});
