import { describe, expect, it } from "vitest";
import { formatTransferBytes, transferPercent, transferSpeed } from "./transfer-types";

describe("transfer formatting", () => {
  it("progress is clamped to 0–100 and unknown total is 0", () => {
    expect(transferPercent({ done: 50, total: 100 })).toBe(50);
    expect(transferPercent({ done: 200, total: 100 })).toBe(100);
    expect(transferPercent({ done: 10, total: 0 })).toBe(0);
  });
  it("bytes are human readable", () => {
    expect(formatTransferBytes(0)).toBe("0 B");
    expect(formatTransferBytes(1536)).toBe("1.5 KB");
    expect(formatTransferBytes(1024 * 1024)).toBe("1.0 MB");
    expect(formatTransferBytes(-1)).toBe("—");
  });
  it("speed is only shown for running transfers after a sample window", () => {
    expect(transferSpeed({ status: "running", done: 0, startedAt: 0 }, 2000)).toBeNull();
    expect(transferSpeed({ status: "done", done: 1024, startedAt: 0 }, 2000)).toBeNull();
    expect(transferSpeed({ status: "running", done: 1024 * 1024, startedAt: 0 }, 2000)).toBe("512 KB/s");
  });
});
