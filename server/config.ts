// Inventory's settings, from one YAML file (INVENTORY_CONFIG): the units products are counted in, the warehouses and
// their locations, how stock is valued, whether it may go below zero, the reasons a movement takes, which adjustments
// need a manager's approval and who approves, how counts work and how often each class of product is counted, when
// stock is slow and lots expire soon, the CSV layout, and the links to Invoices and Purchasing. As in the other products, the file is
// the only way in: no screen or API route changes these. It is applied whole or not at all, read again within a minute
// of a change, and a file with a mistake leaves the last good version in place. Products, stock, movements and counts
// are kept in the database and changed in the UI.
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { parse } from "yaml";

export interface Unit {
  /** The UN/ECE Rec. 20 code, as Invoices writes it: C62 piece, KGM kilogram, LTR litre. */
  code: string;
  name: string;
  /** Decimal places a quantity in this unit takes, 0 to 3. */
  decimals: number;
}

export interface Warehouse {
  id: string;
  name: string;
  /** Shelves, bins or rooms; stock without one is in the warehouse itself. */
  locations: string[];
}

export interface Link {
  url: string;
  /** The name of the environment variable that holds the token, never the token itself. */
  token: string;
  everyMinutes: number;
}

export type Valuation = "average" | "fifo";

export interface Config {
  timeZone: string;
  units: Unit[];
  /** The first is where receipts and sales go when they name none. */
  warehouses: Warehouse[];
  valuation: Valuation;
  /** Whether a movement by hand may take stock below zero. Sales from Invoices are recorded even then. */
  negativeStock: boolean;
  reasons: { adjustment: string[]; issue: string[] };
  approvals: {
    /** Adjustments by hand worth more than this, in kuruş, wait for a manager; 0 for every one, null for none. */
    adjustmentsOver: number | null;
    /** Members who approve counts and adjustments besides editors. */
    approvers: string[];
  };
  counts: {
    /** Counters do not see what the stock says until the count is sent. */
    blind: boolean;
    /** Days between counts of a product, by its ABC class. */
    cycle: { a: number; b: number; c: number };
  };
  /** A product with stock and nothing out for this many days is slow. */
  slowAfterDays: number;
  /** Lots that expire within this many days are shown. */
  expiryWarnDays: number;
  exports: { separator: ";" | "," | "\t"; decimal: "," | "." };
  invoices: (Link & { warehouse: string; catalog: boolean }) | null;
  /** Goods Purchasing received, read from its feed into a warehouse. */
  purchasing: (Link & { warehouse: string; location: string | null }) | null;
}

const ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const ENV = /^[A-Z][A-Z0-9_]{0,63}$/;
const UNIT = /^[A-Z0-9]{1,3}$/;
const TOP = [
  "time_zone",
  "units",
  "warehouses",
  "valuation",
  "negative_stock",
  "reasons",
  "approvals",
  "counts",
  "reorder",
  "expiry",
  "exports",
  "invoices",
  "purchasing",
];
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

export const DEFAULT_UNITS: Unit[] = [
  { code: "C62", name: "piece", decimals: 0 },
  { code: "KGM", name: "kg", decimals: 3 },
  { code: "LTR", name: "litre", decimals: 3 },
  { code: "MTR", name: "metre", decimals: 2 },
  { code: "MTK", name: "m²", decimals: 2 },
  { code: "SET", name: "set", decimals: 0 },
  { code: "PR", name: "pair", decimals: 0 },
  { code: "BX", name: "box", decimals: 0 },
];

function keys(v: Record<string, unknown>, at: string, allowed: string[]) {
  const extra = Object.keys(v).filter((k) => !allowed.includes(k));
  if (extra.length) throw new Error(`${at}: unknown ${extra.join(", ")}; it takes ${allowed.join(", ")}.`);
}

function text(v: unknown, at: string, max = 80): string {
  if ((typeof v !== "string" && typeof v !== "number") || !String(v).trim() || String(v).length > max)
    throw new Error(`${at} is a text of 1 to ${max} characters.`);
  return String(v).trim();
}

function env(v: unknown, at: string): string {
  if (typeof v !== "string" || !ENV.test(v))
    throw new Error(`${at} is the name of an environment variable, such as INVENTORY_INVOICES_TOKEN, never the secret itself.`);
  return v;
}

function bool(v: unknown, at: string, fallback: boolean): boolean {
  if (v === undefined) return fallback;
  if (typeof v !== "boolean") throw new Error(`${at} is true or false.`);
  return v;
}

function days(v: unknown, at: string, min: number, max: number): number {
  const m = /^(\d{1,4})\s*d$/.exec(String(v ?? "").trim());
  const n = m ? Number(m[1]) : typeof v === "number" && Number.isInteger(v) ? v : NaN;
  if (!(n >= min && n <= max)) throw new Error(`${at} is ${min}d to ${max}d, such as 30d.`);
  return n;
}

/** A TRY amount in the file, such as 2500 or 2500.50, in kuruş. */
function lira(v: unknown, at: string): number {
  const s = typeof v === "number" ? v.toFixed(2) : String(v ?? "").trim();
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) throw new Error(`${at} is an amount in TRY, such as 2500 or 2500.50.`);
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
}

/** An address of another product: https://, or http:// inside the install (localhost, or a host without dots). */
function baseUrl(raw: unknown, at: string): string {
  const url = typeof raw === "string" ? URL.parse(raw.trim()) : null;
  const inside = url && (/^(localhost|127\.0\.0\.1)$/.test(url.hostname) || !url.hostname.includes("."));
  if (!url || (url.protocol !== "https:" && !(url.protocol === "http:" && inside)) || url.search || url.hash)
    throw new Error(`${at} is an https:// address, such as https://invoices.example.com (http:// only for a host without dots, such as http://invoices:8080).`);
  return url.origin + url.pathname.replace(/\/$/, "");
}

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
function email(v: unknown, at: string): string {
  if (typeof v !== "string" || !EMAIL.test(v.trim()) || v.length > 254) throw new Error(`${at} is an email address.`);
  return v.trim().toLowerCase();
}

function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function list(v: unknown, at: string, fallback: string[], max = 40): string[] {
  if (v === undefined) return fallback;
  if (!Array.isArray(v) || v.length > max) throw new Error(`${at} is a list of up to ${max} texts.`);
  const out = v.map((x, i) => text(x, `${at}[${i}]`, 60));
  if (new Set(out.map((x) => x.toLocaleLowerCase("tr"))).size !== out.length) throw new Error(`${at}: each once.`);
  return out;
}

/** Reads the file's text. Throws with the field at fault, so one message says what to fix. */
export function parseConfig(raw: string): Config {
  let doc: unknown;
  try {
    doc = raw.trim() ? parse(raw) : {};
  } catch (err) {
    throw new Error(`The file is not YAML: ${(err as Error).message.split("\n")[0]}`);
  }
  if (doc === null || doc === undefined) doc = {};
  if (!isObj(doc)) throw new Error("The file is a map of settings, such as time_zone: Europe/Istanbul.");
  keys(doc, "The file", TOP);

  const timeZone = doc.time_zone === undefined ? "Europe/Istanbul" : text(doc.time_zone, "time_zone", 64);
  if (!validTimeZone(timeZone)) throw new Error(`time_zone: ${timeZone} is not a time zone, such as Europe/Istanbul.`);

  // Units, by their UN/ECE code.
  let units = DEFAULT_UNITS;
  if (doc.units !== undefined) {
    if (!isObj(doc.units) || !Object.keys(doc.units).length)
      throw new Error("units is a map of a UN/ECE unit code to its name and decimals, such as KGM: { name: kg, decimals: 3 }.");
    units = Object.entries(doc.units).map(([code, v]) => {
      const at = `units.${code}`;
      if (!UNIT.test(code)) throw new Error(`${at}: a unit is its UN/ECE Rec. 20 code in capitals, such as C62, KGM or LTR.`);
      if (typeof v === "string") return { code, name: text(v, at, 40), decimals: 0 };
      if (!isObj(v)) throw new Error(`${at} is a name, or a map with name and decimals.`);
      keys(v, at, ["name", "decimals"]);
      const decimals = v.decimals === undefined ? 0 : v.decimals;
      if (typeof decimals !== "number" || !Number.isInteger(decimals) || decimals < 0 || decimals > 3) throw new Error(`${at}.decimals is 0 to 3.`);
      return { code, name: text(v.name, `${at}.name`, 40), decimals };
    });
  }

  // Warehouses and their locations.
  let warehouses: Warehouse[] = [{ id: "main", name: "Main warehouse", locations: [] }];
  if (doc.warehouses !== undefined) {
    if (!isObj(doc.warehouses) || !Object.keys(doc.warehouses).length)
      throw new Error("warehouses is a map of an id to its name and locations, such as ist: { name: Istanbul, locations: [A-01, A-02] }.");
    warehouses = Object.entries(doc.warehouses).map(([id, v]) => {
      const at = `warehouses.${id}`;
      if (!ID.test(id)) throw new Error(`${at}: an id is lowercase letters, digits and -, up to 32.`);
      if (typeof v === "string") return { id, name: text(v, at), locations: [] };
      if (!isObj(v)) throw new Error(`${at} is a name, or a map with name and locations.`);
      keys(v, at, ["name", "locations"]);
      const locations = list(v.locations, `${at}.locations`, [], 2000);
      for (const l of locations) if (l.length > 40) throw new Error(`${at}.locations: ${l} is longer than 40 characters.`);
      return { id, name: text(v.name, `${at}.name`), locations };
    });
  }
  if (warehouses.length > 50) throw new Error("warehouses: up to 50.");

  const valuation = doc.valuation === undefined ? "average" : doc.valuation;
  if (valuation !== "average" && valuation !== "fifo") throw new Error("valuation is average (weighted average cost) or fifo (first in, first out).");

  // Reasons a movement by hand takes.
  const rs = doc.reasons ?? {};
  if (!isObj(rs)) throw new Error("reasons is a map with adjustment and issue, each a list.");
  keys(rs, "reasons", ["adjustment", "issue"]);
  const reasons = {
    adjustment: list(rs.adjustment, "reasons.adjustment", ["Damaged", "Lost", "Found", "Expired", "Correction"]),
    issue: list(rs.issue, "reasons.issue", ["Internal use", "Sample", "Scrap"]),
  };
  if (!reasons.adjustment.length) throw new Error("reasons.adjustment needs at least one reason.");

  // Approvals.
  const ap = doc.approvals ?? {};
  if (!isObj(ap)) throw new Error("approvals is a map with adjustments_over and approvers.");
  keys(ap, "approvals", ["adjustments_over", "approvers"]);
  const ar = ap.approvers ?? [];
  if (!Array.isArray(ar)) throw new Error("approvals.approvers is a list of members' emails, such as [depo@example.com].");
  const approvals = {
    adjustmentsOver:
      ap.adjustments_over === undefined
        ? 0
        : ap.adjustments_over === null || ap.adjustments_over === "none"
          ? null
          : lira(ap.adjustments_over, "approvals.adjustments_over"),
    approvers: [...new Set(ar.map((e, i) => email(e, `approvals.approvers[${i}]`)))],
  };

  // Counts.
  const ct = doc.counts ?? {};
  if (!isObj(ct)) throw new Error("counts is a map with blind and cycle.");
  keys(ct, "counts", ["blind", "cycle"]);
  const cy = ct.cycle ?? {};
  if (!isObj(cy)) throw new Error("counts.cycle is a map with a, b and c, such as { a: 30d, b: 90d, c: 180d }.");
  keys(cy, "counts.cycle", ["a", "b", "c"]);
  const cycle = {
    a: cy.a === undefined ? 30 : days(cy.a, "counts.cycle.a", 1, 730),
    b: cy.b === undefined ? 90 : days(cy.b, "counts.cycle.b", 1, 730),
    c: cy.c === undefined ? 180 : days(cy.c, "counts.cycle.c", 1, 730),
  };
  if (cycle.a > cycle.b || cycle.b > cycle.c) throw new Error("counts.cycle: class a is counted at least as often as b, and b as c.");

  const ro = doc.reorder ?? {};
  if (!isObj(ro)) throw new Error("reorder is a map with slow_after.");
  keys(ro, "reorder", ["slow_after"]);
  const ex = doc.expiry ?? {};
  if (!isObj(ex)) throw new Error("expiry is a map with warn_before.");
  keys(ex, "expiry", ["warn_before"]);

  // What the CSV export looks like.
  const xp = doc.exports ?? {};
  if (!isObj(xp)) throw new Error("exports is a map with separator and decimal.");
  keys(xp, "exports", ["separator", "decimal"]);
  const separator = xp.separator === undefined ? ";" : xp.separator === "tab" ? "\t" : xp.separator;
  if (separator !== ";" && separator !== "," && separator !== "\t") throw new Error('exports.separator is ";", "," or tab.');
  const decimal = xp.decimal ?? ",";
  if (decimal !== "," && decimal !== ".") throw new Error('exports.decimal is "," or ".".');
  if (separator === decimal) throw new Error("exports.separator and exports.decimal must differ.");

  /** A link to another product: its address, the variable that holds the token, how often it is read, and a warehouse. */
  const link = (v: unknown, at: string, token: string, extra: string[]) => {
    if (!isObj(v)) throw new Error(`${at} is a map with url, token, every, warehouse${extra.map((x) => ` and ${x}`).join("")}.`);
    keys(v, at, ["url", "token", "every", "warehouse", ...extra]);
    const m = /^(\d{1,4})\s*m$/.exec(String(v.every ?? "5m").trim());
    const everyMinutes = m ? Number(m[1]) : NaN;
    if (!(everyMinutes >= 1 && everyMinutes <= 1440)) throw new Error(`${at}.every is 1m to 1440m, such as 5m.`);
    const warehouse = v.warehouse === undefined ? warehouses[0]!.id : text(v.warehouse, `${at}.warehouse`, 32);
    if (!warehouses.some((w) => w.id === warehouse)) throw new Error(`${at}.warehouse: ${warehouse} is not under warehouses.`);
    return { v, url: baseUrl(v.url, `${at}.url`), token: v.token === undefined ? token : env(v.token, `${at}.token`), everyMinutes, warehouse };
  };

  // The links to Invoices and Purchasing.
  let invoices: Config["invoices"] = null;
  if (doc.invoices !== undefined && doc.invoices !== null) {
    const { v, ...l } = link(doc.invoices, "invoices", "INVENTORY_INVOICES_TOKEN", ["catalog"]);
    invoices = { ...l, catalog: bool(v.catalog, "invoices.catalog", true) };
  }
  let purchasing: Config["purchasing"] = null;
  if (doc.purchasing !== undefined && doc.purchasing !== null) {
    const { v, ...l } = link(doc.purchasing, "purchasing", "INVENTORY_PURCHASING_TOKEN", ["location"]);
    let location: string | null = null;
    if (v.location !== undefined && v.location !== null) {
      location = text(v.location, "purchasing.location", 40);
      if (!warehouses.find((w) => w.id === l.warehouse)!.locations.includes(location))
        throw new Error(`purchasing.location: ${location} is not a location of ${l.warehouse}.`);
    }
    purchasing = { ...l, location };
  }

  return {
    timeZone,
    units,
    warehouses,
    valuation,
    negativeStock: bool(doc.negative_stock, "negative_stock", false),
    reasons,
    approvals,
    counts: { blind: bool(ct.blind, "counts.blind", true), cycle },
    slowAfterDays: ro.slow_after === undefined ? 90 : days(ro.slow_after, "reorder.slow_after", 7, 730),
    expiryWarnDays: ex.warn_before === undefined ? 30 : days(ex.warn_before, "expiry.warn_before", 1, 365),
    exports: { separator, decimal },
    invoices,
    purchasing,
  };
}

/** Things to fix that do not stop the file from being applied: secrets that are not set, approvers who are not members. */
export function configWarnings(c: Config, environment: Record<string, string | undefined>, members: string[], usedUnits: string[] = []): string[] {
  const w: string[] = [];
  if (c.invoices && !environment[c.invoices.token]) w.push(`invoices: ${c.invoices.token} is not set, so sales are not read from Invoices.`);
  if (c.purchasing && !environment[c.purchasing.token]) w.push(`purchasing: ${c.purchasing.token} is not set, so goods received in Purchasing are not read.`);
  for (const e of c.approvals.approvers) if (!members.includes(e)) w.push(`approvals.approvers: ${e} is not a member of Inventory.`);
  for (const u of usedUnits) if (!c.units.some((x) => x.code === u)) w.push(`units: ${u} is used by products but is not in the file; it is shown by its code.`);
  return [...new Set(w)];
}

export interface ConfigFileState {
  path: string;
  /** When the file was last read and applied, or null if it never was. */
  appliedAt: string | null;
  /** Why the file on disk is not what is applied; the last good version stays until it is fixed. */
  error: string | null;
  /** Things to fix that did not stop the file from being applied. */
  warnings: string[];
}

/**
 * Reads the file now and whenever it changes (checked every `everyMs`, by size, time and content), and hands each new
 * version and its text to `apply`, which returns warnings or throws to refuse it. A file that cannot be read or applied
 * leaves the last good version in place. `stop()` ends the polling.
 */
export function watchConfig(
  path: string,
  apply: (config: Config, text: string) => string[],
  { everyMs = 60_000, onChange }: { everyMs?: number; onChange?: (state: ConfigFileState) => void } = {},
) {
  const state: ConfigFileState = { path, appliedAt: null, error: null, warnings: [] };
  let seen = "";
  const read = () => {
    let raw: string;
    let stamp: string;
    try {
      const st = statSync(path);
      raw = readFileSync(path, "utf8");
      stamp = `${st.size}:${st.mtimeMs}:${createHash("sha256").update(raw).digest("hex")}`;
    } catch (err) {
      const error = `Cannot read ${path}: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}`;
      if (state.error !== error) ((state.error = error), onChange?.(state));
      return;
    }
    if (stamp === seen) return;
    seen = stamp;
    try {
      state.warnings = apply(parseConfig(raw), raw);
      Object.assign(state, { appliedAt: new Date().toISOString(), error: null });
    } catch (err) {
      state.error = (err as Error).message;
    }
    onChange?.(state);
  };
  read();
  const timer = setInterval(read, everyMs);
  timer.unref();
  return { state, read, stop: () => clearInterval(timer) };
}
