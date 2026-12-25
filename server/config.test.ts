import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { configWarnings, parseConfig, watchConfig } from "./config.ts";

describe("inventory.yaml", () => {
  it("reads the shipped file", () => {
    const c = parseConfig(readFileSync(new URL("../config/inventory.yaml", import.meta.url), "utf8"));
    expect(c.timeZone).toBe("Europe/Istanbul");
    expect(c.units.map((u) => u.code)).toEqual(["C62", "KGM", "LTR", "MTR", "SET", "BX"]);
    expect(c.units[1]).toEqual({ code: "KGM", name: "kg", decimals: 3 });
    expect(c.warehouses.map((w) => w.id)).toEqual(["ist", "ank"]);
    expect(c.warehouses[0]!.locations).toContain("B-02");
    expect(c.valuation).toBe("average");
    expect(c.negativeStock).toBe(false);
    expect(c.reasons.adjustment).toContain("Damaged");
    expect(c.approvals).toEqual({ adjustmentsOver: 250000, approvers: ["depo@example.com"] });
    expect(c.counts).toEqual({ blind: true, cycle: { a: 30, b: 90, c: 180 } });
    expect([c.slowAfterDays, c.expiryWarnDays]).toEqual([90, 30]);
    expect(c.invoices).toBeNull();
  });

  it("starts with one warehouse, the common units and every adjustment approved, with an empty file", () => {
    const c = parseConfig("");
    expect(c.warehouses).toEqual([{ id: "main", name: "Main warehouse", locations: [] }]);
    expect(c.units.find((u) => u.code === "C62")).toEqual({ code: "C62", name: "piece", decimals: 0 });
    expect(c.approvals.adjustmentsOver).toBe(0);
    expect(parseConfig("approvals: { adjustments_over: none }").approvals.adjustmentsOver).toBeNull();
  });

  it("links Invoices by the name of the variable that holds the token, into a warehouse in the file", () => {
    const c = parseConfig("warehouses: { ist: Istanbul, ank: Ankara }\ninvoices: { url: http://invoices:8080/, warehouse: ank }");
    expect(c.invoices).toEqual({ url: "http://invoices:8080", token: "INVENTORY_INVOICES_TOKEN", everyMinutes: 5, warehouse: "ank", catalog: true });
    expect(() => parseConfig("invoices: { url: http://invoices:8080, token: secret-value }")).toThrow("environment variable");
    expect(() => parseConfig("invoices: { url: http://invoices.example.com }")).toThrow("https://");
    expect(() => parseConfig("invoices: { url: http://invoices:8080, warehouse: izm }")).toThrow("izm is not under warehouses");
  });

  it("says which field is wrong", () => {
    const cases: Array<[string, string]> = [
      ["colour: red", "unknown colour"],
      ["units: { piece: piece }", "UN/ECE"],
      ["units: { KGM: { name: kg, decimals: 4 } }", "decimals is 0 to 3"],
      ["warehouses: { Istanbul: x }", "lowercase"],
      ["warehouses: { ist: { name: Istanbul, locations: [A, A] } }", "each once"],
      ["valuation: lifo", "average"],
      ["negative_stock: maybe", "true or false"],
      ["approvals: { approvers: [someone] }", "email"],
      ["approvals: { adjustments_over: lots }", "TRY"],
      ["counts: { cycle: { a: 90d, b: 30d } }", "at least as often"],
      ["expiry: { warn_before: 2y }", "1d to 365d"],
      ["exports: { separator: ',', decimal: ',' }", "must differ"],
      ["time_zone: Mars/Olympus", "not a time zone"],
      ["- a list", "a map of settings"],
      ["a: [", "not YAML"],
    ];
    for (const [yaml, error] of cases) expect(() => parseConfig(yaml), yaml).toThrow(error);
  });

  it("warns about a token that is not set, an approver who is not a member, and a unit products use that the file left out", () => {
    const c = parseConfig("units: { C62: piece }\napprovals: { approvers: [depo@example.com] }\ninvoices: { url: http://invoices:8080 }");
    expect(configWarnings(c, {}, ["ali@example.com"], ["C62", "KGM"])).toEqual([
      "invoices: INVENTORY_INVOICES_TOKEN is not set, so sales are not read from Invoices.",
      "approvals.approvers: depo@example.com is not a member of Inventory.",
      "units: KGM is used by products but is not in the file; it is shown by its code.",
    ]);
  });

  it("keeps the last good file when a new one has a mistake", () => {
    const dir = mkdtempSync(join(tmpdir(), "inventory-config-"));
    const path = join(dir, "inventory.yaml");
    writeFileSync(path, "valuation: fifo\n");
    const applied: string[] = [];
    const w = watchConfig(path, (c) => (applied.push(c.valuation), []), { everyMs: 60_000 });
    expect(w.state).toMatchObject({ error: null });
    writeFileSync(path, "valuation: lifo\n");
    w.read();
    expect(w.state.error).toContain("valuation is average");
    expect(applied).toEqual(["fifo"]);
    w.stop();
  });
});
