import { describe, expect, it } from "vitest";
import { createEditEpochs } from "./edit-epoch";

describe("createEditEpochs（保存期间又编辑的判据）", () => {
  it("未编辑过的标签快照相等", () => {
    const epochs = createEditEpochs();
    const snapshot = epochs.snapshot("a.ts");
    expect(snapshot).toBe(0);
    expect(epochs.unchanged("a.ts", snapshot)).toBe(true);
  });

  it("bump 之后旧快照不再相等（保存落盘期间编辑过）", () => {
    const epochs = createEditEpochs();
    const snapshot = epochs.snapshot("a.ts");
    epochs.bump("a.ts");
    expect(epochs.unchanged("a.ts", snapshot)).toBe(false);
    expect(epochs.unchanged("a.ts", epochs.snapshot("a.ts"))).toBe(true);
  });

  it("按标签隔离：别的标签变化不影响本标签", () => {
    const epochs = createEditEpochs();
    const snapshot = epochs.snapshot("a.ts");
    epochs.bump("b.ts");
    expect(epochs.unchanged("a.ts", snapshot)).toBe(true);
  });
});
