import { describe, expect, it } from "vitest";
import { CODE128, code128 } from "./labels.tsx";

describe("Code 128", () => {
  it("has 107 patterns of 11 modules, and a stop of 13", () => {
    expect(CODE128).toHaveLength(107);
    const sums = CODE128.map((p) => p.split("").reduce((n, d) => n + Number(d), 0));
    expect(sums.slice(0, 106).every((s) => s === 11)).toBe(true);
    expect(sums[106]).toBe(13);
    expect(new Set(CODE128).size).toBe(107);
  });

  it("writes a start B, the text, its check value and the stop", () => {
    // 104 + 48·1 + 42·2 + 42·3 + 17·4 + 18·5 + 19·6 + 35·7 = 879, and 879 mod 103 = 55.
    const widths = code128("PJJ123C")!;
    expect(widths.length).toBe(6 * 9 + 7);
    expect(widths.slice(0, 6).join("")).toBe(CODE128[104]);
    expect(widths.slice(-13, -7).join("")).toBe(CODE128[55]);
    expect(code128("Ğ")).toBeNull();
  });
});
