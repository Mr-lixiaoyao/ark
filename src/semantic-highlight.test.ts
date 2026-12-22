import { describe, expect, it } from "vitest";
import { scanSemanticHighlights } from "./semantic-highlight";

describe("terminal semantic highlight scanner", () => {
  it("colors URLs, IPv4, paths and numbers without overlapping", () => {
    const line = "GET http://10.0.0.8:8080/api/v1 10.20.200.14:22 /var/log/nginx.log 12.5% 42";
    const tokens = scanSemanticHighlights(line);
    const kinds = tokens.map((t) => t.kind);
    expect(kinds).toContain("url");
    expect(kinds).toContain("ip");
    expect(kinds).toContain("path");
    expect(kinds).toContain("number");
    const slices = tokens.map((t) => line.slice(t.start, t.start + t.length));
    expect(slices).toContain("http://10.0.0.8:8080/api/v1");
    expect(slices).toContain("10.20.200.14");
    expect(slices).toContain("/var/log/nginx.log");
    expect(slices).toContain("12.5%");
    for (let i = 1; i < tokens.length; i++) {
      expect(tokens[i].start).toBeGreaterThanOrEqual(tokens[i - 1].start + tokens[i - 1].length);
    }
  });
  it("highlights status keywords with semantic colors", () => {
    const line = "ERROR: failed request; WARNING and success";
    const tokens = scanSemanticHighlights(line);
    expect(tokens.filter((t) => t.kind === "status").map((t) => line.slice(t.start, t.start + t.length))).toEqual(["ERROR", "failed", "WARNING", "success"]);
  });
  it("does not treat invalid IPv4 or plain words as highlights", () => {
    expect(scanSemanticHighlights("999.1.1.1 hello").filter((t) => t.kind === "ip")).toEqual([]);
    expect(scanSemanticHighlights("hello world")).toEqual([]);
  });
});
