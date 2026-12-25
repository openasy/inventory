// Inventory: products (one SKU each, variants grouped), the stock by warehouse, location and lot, the ledger of
// movements that is the only way the stock changes, adjustments and counts approved by a manager, receipts from
// Purchasing, sales and returns from Invoices, reorder points and the valuation. Reports, the CSV export and import are
// in reports.ts; the HTTP layer (app.ts) is outside.
//
// Who may do what: every member (the user role is enough) sees the stock, scans, receives, issues, transfers, counts
// and asks for adjustments; viewers also see values, reports and the settings; editors keep the products, reverse
// movements and approve counts and adjustments, as do the approvers the file names; admins manage members and tokens.
// Nobody approves their own count or adjustment.
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { atLeast } from "@openasy/auth";
import { configWarnings, type Config, type ConfigFileState, type Unit } from "./config.ts";
import { invoicesLink, purchasingLink, type InvoicesLink, type PurchasingLink, type ReceivedLine, type SoldLine } from "./links.ts";
import { log } from "./log.ts";
import {
  addDays,
  bad,
  body,
  conflict,
  createStore,
  day,
  forbidden,
  InventoryError,
  isObj,
  kurus,
  localDay,
  MINUTE,
  notFound,
  optText,
  quantity,
  text,
  units,
  valueOf,
  type Actor,
} from "./store.ts";

export { InventoryError, type Actor, type ProblemCode } from "./store.ts";

// ------------------------------------------------------------------ rows

export interface ItemRow {
  id: string;
  sku: string;
  name: string;
  category: string | null;
  unit: string;
  barcode: string | null;
  description: string | null;
  tracking: "none" | "lot" | "serial";
  expires: number;
  group_name: string | null;
  attributes: string | null;
  cost: number;
  min_qty: number | null;
  max_qty: number | null;
  source: "manual" | "import" | "invoices";
  active: number;
  created_at: string;
  updated_at: string;
}

interface PackRow {
  item_id: string;
  unit: string;
  factor: number;
  barcode: string | null;
}

interface LotRow {
  id: string;
  item_id: string;
  code: string;
  expires: string | null;
  created_at: string;
}

export interface MoveRow {
  seq: number;
  id: string;
  batch: string;
  type: MoveType;
  item_id: string;
  lot_id: string | null;
  from_wh: string | null;
  from_loc: string | null;
  to_wh: string | null;
  to_loc: string | null;
  qty: number;
  value: number;
  reason: string | null;
  reference: string | null;
  partner: string | null;
  note: string | null;
  source: Source;
  external_id: string | null;
  reverses: number | null;
  by_name: string;
  by_email: string | null;
  date: string;
  at: string;
}

interface AdjustmentRow {
  id: string;
  item_id: string;
  warehouse: string;
  location: string;
  lot_id: string;
  qty: number;
  value: number;
  reason: string;
  note: string | null;
  state: "pending" | "approved" | "rejected" | "applied";
  by_name: string;
  by_email: string | null;
  at: string;
  decided_by: string | null;
  decided_at: string | null;
  comment: string | null;
  batch: string | null;
}

interface CountRow {
  id: string;
  number: number;
  warehouse: string;
  location: string | null;
  kind: "full" | "cycle" | "partial";
  state: "open" | "submitted" | "approved" | "cancelled";
  blind: number;
  note: string | null;
  by_name: string;
  by_email: string | null;
  at: string;
  submitted_by: string | null;
  submitted_email: string | null;
  submitted_at: string | null;
  decided_by: string | null;
  decided_at: string | null;
  comment: string | null;
  batch: string | null;
}

interface CountLineRow {
  count_id: string;
  item_id: string;
  location: string;
  lot_id: string;
  expected: number;
  counted: number | null;
  by_name: string | null;
  at: string | null;
}

export type MoveType = "receipt" | "issue" | "transfer" | "adjustment" | "count" | "sale" | "return";
type Source = "manual" | "scan" | "purchasing" | "invoices" | "import" | "count" | "approval";
type Place = { wh: string; loc: string };

export interface InventoryOptions {
  env?: Record<string, string | undefined>;
  clock?: () => number;
  fileState?: () => ConfigFileState | null;
  /** For tests: what talks to Invoices and Purchasing, instead of the real clients. */
  invoices?: (c: Config) => InvoicesLink | null;
  purchasing?: (c: Config) => PurchasingLink | null;
}

interface LinkState {
  okAt: string | null;
  errorAt: string | null;
  error: string | null;
}

const SKU = /^\S{1,64}$/;
const BARCODE = /^[\x21-\x7e]{1,64}$/;

/** A GTIN (EAN-8, UPC-A, EAN-13, GTIN-14) has a check digit; other barcodes are taken as they are. */
export function gtinValid(code: string): boolean {
  if (!/^\d+$/.test(code) || ![8, 12, 13, 14].includes(code.length)) return true;
  const digits = code.split("").map(Number);
  const check = digits.pop()!;
  const sum = digits.reverse().reduce((n, d, i) => n + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

export function createInventory(db: DatabaseSync, opts: InventoryOptions = {}) {
  const clock = opts.clock ?? Date.now;
  const env = opts.env ?? process.env;
  const store = createStore(db, clock);
  const { q, one, run, tx, iso } = store;
  let config: Config | null = null;
  let configText = "";
  let invoices: InvoicesLink | null = null;
  let purchasing: PurchasingLink | null = null;
  const links: Record<"invoices" | "purchasing", LinkState> = {
    invoices: { okAt: null, errorAt: null, error: null },
    purchasing: { okAt: null, errorAt: null, error: null },
  };
  const counters = {
    moves: new Map<string, number>(),
    decisions: new Map<string, number>(),
    syncs: new Map<string, number>(),
  };
  const count = (m: Map<string, number>, k: string, n = 1) => m.set(k, (m.get(k) ?? 0) + n);
  const lastSync = { invoices: 0, purchasing: 0 };

  // ------------------------------------------------------------------ settings

  function cfg(): Config {
    if (!config) throw new InventoryError(503, "not-available", "The settings file is not applied yet.");
    return config;
  }
  const today = () => localDay(clock(), cfg().timeZone);
  const getState = (k: string) => one<{ value: string }>("SELECT value FROM state WHERE key = ?", k)?.value ?? null;
  const setState = (k: string, v: string) => run("INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", k, v);

  const team = (): Array<{ email: string; name: string }> => {
    try {
      return q("SELECT email, name FROM auth_users WHERE status != 'disabled'");
    } catch {
      return [];
    }
  };

  function setConfig(c: Config, raw: string): string[] {
    const before = getState("valuation");
    config = c;
    configText = raw;
    invoices = opts.invoices ? opts.invoices(c) : c.invoices ? invoicesLink({ url: c.invoices.url, token: env[c.invoices.token] }) : null;
    purchasing = opts.purchasing ? opts.purchasing(c) : c.purchasing ? purchasingLink({ url: c.purchasing.url, token: env[c.purchasing.token] }) : null;
    // Switching to FIFO values what is there by its layers from then on; switching to average keeps today's value.
    if (before !== c.valuation) {
      tx(() => {
        if (c.valuation === "fifo")
          for (const v of q<{ item_id: string; qty: number }>("SELECT item_id, qty FROM valuation"))
            run("UPDATE valuation SET value = ? WHERE item_id = ?", v.qty > 0 ? layerValue(v.item_id) : 0, v.item_id);
        setState("valuation", c.valuation);
      });
      if (before) log("info", "audit", { action: "valuation-changed", from: before, to: c.valuation });
    }
    lastSync.invoices = lastSync.purchasing = 0;
    const used = q<{ unit: string }>("SELECT DISTINCT unit FROM items").map((r) => r.unit);
    return configWarnings(
      c,
      env,
      team().map((m) => m.email.toLowerCase()),
      used,
    );
  }

  function settings() {
    return { file: opts.fileState?.() ?? null, yaml: configText, config };
  }

  // ------------------------------------------------------------------ who may do what

  const isViewer = (who: Actor) => atLeast(who.role, "viewer");
  const isEditor = (who: Actor) => atLeast(who.role, "editor");
  /** Approves counts and adjustments: editors, and the members the file names. */
  const canApprove = (who: Actor) => isEditor(who) || (!!who.email && cfg().approvals.approvers.includes(who.email.toLowerCase()));
  const money = (who: Actor, v: number) => (isViewer(who) ? v : null);

  // ------------------------------------------------------------------ units, warehouses and locations

  const unitOf = (code: string): Unit => cfg().units.find((u) => u.code === code) ?? { code, name: code, decimals: 3 };
  const decimalsOf = (item: ItemRow) => (item.tracking === "serial" ? 0 : unitOf(item.unit).decimals);

  function warehouse(raw: unknown, field = "warehouse"): string {
    if (raw === undefined || raw === null || raw === "") return cfg().warehouses[0]!.id;
    const w = cfg().warehouses.find((x) => x.id === raw);
    if (!w)
      throw bad(
        `${field}: ${String(raw)} is not a warehouse; the file has ${cfg()
          .warehouses.map((x) => x.id)
          .join(", ")}.`,
      );
    return w.id;
  }
  const warehouseName = (id: string) => cfg().warehouses.find((w) => w.id === id)?.name ?? id;

  function location(wh: string, raw: unknown, field = "location"): string {
    if (raw === undefined || raw === null || raw === "") return "";
    const l = text(raw, field, 40);
    const w = cfg().warehouses.find((x) => x.id === wh)!;
    const found = w.locations.find((x) => x.toLocaleLowerCase("tr") === l.toLocaleLowerCase("tr"));
    if (!found) throw bad(`${field}: ${l} is not a location of ${w.name}${w.locations.length ? `; it has ${w.locations.slice(0, 10).join(", ")}` : ""}.`);
    return found;
  }

  // ------------------------------------------------------------------ products

  const itemById = (id: string) => one<ItemRow>("SELECT * FROM items WHERE id = ?", id);
  function mustItem(ref: unknown, field = "item"): ItemRow {
    if (typeof ref !== "string" || !ref.trim()) throw bad(`${field} is a product's id, SKU or barcode.`);
    const r = ref.trim();
    const item =
      itemById(r) ??
      one<ItemRow>("SELECT * FROM items WHERE sku = ?", r) ??
      one<ItemRow>("SELECT * FROM items WHERE barcode = ?", r) ??
      one<ItemRow>("SELECT i.* FROM items i JOIN packs p ON p.item_id = i.id WHERE p.barcode = ?", r);
    if (!item) throw notFound(`The product ${r}`);
    return item;
  }

  const packsOf = (id: string) => q<PackRow>("SELECT * FROM packs WHERE item_id = ? ORDER BY factor", id);
  const reorderOf = (id: string) => q<{ warehouse: string; min_qty: number | null; max_qty: number | null }>("SELECT * FROM reorder WHERE item_id = ?", id);
  const lotOf = (id: string | null) => (id ? one<LotRow>("SELECT * FROM lots WHERE id = ?", id) : undefined);

  function valuationOf(id: string) {
    return one<{ qty: number; value: number }>("SELECT qty, value FROM valuation WHERE item_id = ?", id) ?? { qty: 0, value: 0 };
  }
  /** The cost of a unit now, in kuruş: the value over the quantity, or the product's cost when there is none. */
  function unitCost(item: ItemRow): number {
    const v = valuationOf(item.id);
    return v.qty > 0 ? Math.round((v.value * 1000) / v.qty) : item.cost;
  }

  const onHand = (id: string, wh?: string) =>
    one<{ n: number | null }>(`SELECT SUM(qty) AS n FROM stock WHERE item_id = ?${wh ? " AND warehouse = ?" : ""}`, ...(wh ? [id, wh] : [id]))!.n ?? 0;

  type Level = "ok" | "low" | "out";
  const levelOf = (qty: number, min: number | null): Level => (qty <= 0 ? "out" : min !== null && qty < min ? "low" : "ok");

  const itemRef = (i: ItemRow) => ({ id: i.id, sku: i.sku, name: i.name, unit: i.unit });

  function itemOut(i: ItemRow, who: Actor, levels?: Map<string, number>) {
    const byWh =
      levels ??
      new Map(
        q<{ warehouse: string; n: number }>("SELECT warehouse, SUM(qty) AS n FROM stock WHERE item_id = ? GROUP BY warehouse", i.id).map((r) => [
          r.warehouse,
          r.n,
        ]),
      );
    const rules = new Map(reorderOf(i.id).map((r) => [r.warehouse, r]));
    const total = [...byWh.values()].reduce((n, x) => n + x, 0);
    const v = valuationOf(i.id);
    return {
      id: i.id,
      sku: i.sku,
      name: i.name,
      category: i.category,
      unit: i.unit,
      barcode: i.barcode,
      description: i.description,
      tracking: i.tracking,
      expires: !!i.expires,
      group: i.group_name,
      attributes: i.attributes ? (JSON.parse(i.attributes) as Record<string, string>) : {},
      packs: packsOf(i.id).map((p) => ({ unit: p.unit, factor: units(p.factor), barcode: p.barcode })),
      min: i.min_qty === null ? null : units(i.min_qty),
      max: i.max_qty === null ? null : units(i.max_qty),
      onHand: units(total),
      level: levelOf(total, i.min_qty),
      warehouses: cfg().warehouses.map((w) => {
        const n = byWh.get(w.id) ?? 0;
        const r = rules.get(w.id);
        return {
          warehouse: w.id,
          onHand: units(n),
          min: r?.min_qty == null ? null : units(r.min_qty),
          max: r?.max_qty == null ? null : units(r.max_qty),
          level: r ? levelOf(n, r.min_qty) : n > 0 ? ("ok" as Level) : ("out" as Level),
        };
      }),
      cost: money(who, i.cost),
      averageCost: money(who, unitCost(i)),
      value: money(who, v.qty > 0 ? v.value : 0),
      source: i.source,
      active: !!i.active,
      createdAt: i.created_at,
      updatedAt: i.updated_at,
    };
  }

  function listItems(who: Actor, p: URLSearchParams) {
    const status = p.get("status") ?? "active";
    if (!["active", "archived", "all"].includes(status)) throw bad("status is active, archived or all.");
    const level = p.get("level");
    if (level && !["ok", "low", "out"].includes(level)) throw bad("level is ok, low or out.");
    const wh = p.get("warehouse") ? warehouse(p.get("warehouse")) : null;
    const search = (p.get("q") ?? "").trim().toLocaleLowerCase("tr");
    const category = p.get("category");
    const group = p.get("group");
    const rows = q<ItemRow>(
      `SELECT * FROM items ${status === "all" ? "" : `WHERE active = ${status === "active" ? 1 : 0}`} ORDER BY name COLLATE NOCASE, sku`,
    ).filter(
      (i) =>
        (!search || `${i.sku} ${i.name} ${i.barcode ?? ""} ${i.category ?? ""}`.toLocaleLowerCase("tr").includes(search)) &&
        (!category || i.category === category) &&
        (!group || i.group_name === group),
    );
    const levels = new Map<string, Map<string, number>>();
    for (const r of q<{ item_id: string; warehouse: string; n: number }>("SELECT item_id, warehouse, SUM(qty) AS n FROM stock GROUP BY item_id, warehouse")) {
      if (!levels.has(r.item_id)) levels.set(r.item_id, new Map());
      levels.get(r.item_id)!.set(r.warehouse, r.n);
    }
    return rows
      .map((i) => itemOut(i, who, levels.get(i.id) ?? new Map()))
      .filter((i) => {
        if (!level) return true;
        if (!wh) return i.level === level;
        return i.warehouses.find((w) => w.warehouse === wh)!.level === level;
      });
  }

  function getItem(who: Actor, ref: string) {
    const i = mustItem(ref);
    const stock = q<{ warehouse: string; location: string; lot_id: string; qty: number }>(
      "SELECT warehouse, location, lot_id, qty FROM stock WHERE item_id = ? ORDER BY warehouse, location, lot_id",
      i.id,
    );
    const lots = q<LotRow & { qty: number | null }>(
      "SELECT l.*, (SELECT SUM(qty) FROM stock s WHERE s.lot_id = l.id) AS qty FROM lots l WHERE l.item_id = ? ORDER BY l.expires IS NULL, l.expires, l.code",
      i.id,
    );
    const counted = q<{ warehouse: string; at: string }>("SELECT warehouse, at FROM counted WHERE item_id = ?", i.id);
    const variants = i.group_name
      ? q<ItemRow>("SELECT * FROM items WHERE group_name = ? AND id != ? ORDER BY sku", i.group_name, i.id).map((v) => ({
          ...itemRef(v),
          attributes: v.attributes ? (JSON.parse(v.attributes) as Record<string, string>) : {},
          onHand: units(onHand(v.id)),
        }))
      : [];
    return {
      ...itemOut(i, who),
      stock: stock.map((s) => {
        const lot = lotOf(s.lot_id || null);
        return {
          warehouse: s.warehouse,
          location: s.location || null,
          lot: lot ? { id: lot.id, code: lot.code, expires: lot.expires } : null,
          quantity: units(s.qty),
        };
      }),
      lots: lots.filter((l) => (l.qty ?? 0) > 0).map((l) => ({ id: l.id, code: l.code, expires: l.expires, quantity: units(l.qty ?? 0) })),
      moves: q<MoveRow>("SELECT * FROM moves WHERE item_id = ? ORDER BY seq DESC LIMIT 20", i.id).map((m) => moveOut(m, who)),
      class: abc().get(i.id) ?? "c",
      counted: counted.map((c) => ({ warehouse: c.warehouse, at: c.at })),
      variants,
    };
  }

  function itemFields(b: Record<string, unknown>, i: Partial<ItemRow>, moved: boolean) {
    if (b.sku !== undefined) {
      const s = text(b.sku, "sku", 64);
      if (!SKU.test(s)) throw bad("sku is up to 64 characters without spaces.");
      if (moved && s !== i.sku) throw conflict("The SKU of a product with movements does not change: Invoices and Purchasing know it by it.");
      i.sku = s;
    }
    if (b.name !== undefined) i.name = text(b.name, "name", 200);
    if (b.category !== undefined) i.category = optText(b.category, "category", 80) ?? null;
    if (b.unit !== undefined) {
      const u = text(b.unit, "unit", 8);
      if (!cfg().units.some((x) => x.code === u))
        throw bad(
          `unit: ${u} is not a unit in the file; it has ${cfg()
            .units.map((x) => x.code)
            .join(", ")}.`,
        );
      if (moved && u !== i.unit) throw conflict("The unit of a product with movements does not change.");
      i.unit = u;
    }
    if (b.barcode !== undefined) {
      const c = optText(b.barcode, "barcode", 64) ?? null;
      if (c && (!BARCODE.test(c) || !gtinValid(c))) throw bad(`barcode: ${c} is not a valid barcode; a GTIN's last digit is its check digit.`);
      i.barcode = c;
    }
    if (b.description !== undefined) i.description = optText(b.description, "description", 2000) ?? null;
    if (b.tracking !== undefined) {
      if (b.tracking !== "none" && b.tracking !== "lot" && b.tracking !== "serial") throw bad("tracking is none, lot or serial.");
      if (moved && b.tracking !== i.tracking) throw conflict("How a product with movements is tracked does not change.");
      i.tracking = b.tracking;
    }
    if (b.expires !== undefined) {
      if (typeof b.expires !== "boolean") throw bad("expires is true when its lots have an expiry date.");
      i.expires = b.expires ? 1 : 0;
    }
    if (i.expires && i.tracking === "none") throw bad("expires needs tracking by lot or serial: the expiry date is a lot's.");
    if (b.group !== undefined) i.group_name = optText(b.group, "group", 200) ?? null;
    if (b.attributes !== undefined) {
      if (b.attributes === null) i.attributes = null;
      else {
        if (!isObj(b.attributes) || Object.keys(b.attributes).length > 10)
          throw bad("attributes is a map of up to 10 names to values, such as { size: M, colour: red }.");
        const a: Record<string, string> = {};
        for (const [k, v] of Object.entries(b.attributes)) a[text(k, "attributes", 40)] = text(v, `attributes.${k}`, 80);
        i.attributes = Object.keys(a).length ? JSON.stringify(a) : null;
      }
    }
    if (b.cost !== undefined) i.cost = kurus(b.cost, "cost");
    const dec = i.tracking === "serial" ? 0 : unitOf(i.unit!).decimals;
    if (b.min !== undefined) i.min_qty = b.min === null ? null : quantity(b.min, "min", dec, { zero: true });
    if (b.max !== undefined) i.max_qty = b.max === null ? null : quantity(b.max, "max", dec, { zero: true });
    if (i.min_qty != null && i.max_qty != null && i.max_qty < i.min_qty) throw bad("max is at least min.");
    if (b.active !== undefined) {
      if (typeof b.active !== "boolean") throw bad("active is true or false.");
      i.active = b.active ? 1 : 0;
    }
  }

  function setPacks(item: ItemRow, raw: unknown) {
    if (!Array.isArray(raw) || raw.length > 10) throw bad("packs is a list of up to 10 { unit, factor, barcode }: the units the product also comes in.");
    const seen = new Set<string>();
    const packs = raw.map((p, n) => {
      const x = body(p, ["unit", "factor", "barcode"]);
      const u = text(x.unit, `packs[${n}].unit`, 8);
      if (!cfg().units.some((y) => y.code === u)) throw bad(`packs[${n}].unit: ${u} is not a unit in the file.`);
      if (u === item.unit || seen.has(u)) throw bad(`packs[${n}].unit: ${u} is the product's own unit or given twice.`);
      seen.add(u);
      const factor = quantity(x.factor, `packs[${n}].factor`, decimalsOf(item));
      const barcode = optText(x.barcode, `packs[${n}].barcode`, 64) ?? null;
      if (barcode && (!BARCODE.test(barcode) || !gtinValid(barcode))) throw bad(`packs[${n}].barcode is not a valid barcode.`);
      return { u, factor, barcode };
    });
    run("DELETE FROM packs WHERE item_id = ?", item.id);
    for (const p of packs) {
      if (p.barcode && one("SELECT 1 FROM items WHERE barcode = ?", p.barcode)) throw conflict(`The barcode ${p.barcode} is a product's already.`);
      try {
        run("INSERT INTO packs (item_id, unit, factor, barcode) VALUES (?, ?, ?, ?)", item.id, p.u, p.factor, p.barcode);
      } catch {
        throw conflict(`The barcode ${p.barcode} is another product's already.`);
      }
    }
  }

  function setReorder(item: ItemRow, raw: unknown) {
    if (!Array.isArray(raw)) throw bad("reorder is a list of { warehouse, min, max }: a warehouse's own minimum and maximum.");
    const dec = decimalsOf(item);
    const rules = raw.map((r, n) => {
      const x = body(r, ["warehouse", "min", "max"]);
      const wh = warehouse(x.warehouse, `reorder[${n}].warehouse`);
      const min = x.min === null || x.min === undefined ? null : quantity(x.min, `reorder[${n}].min`, dec, { zero: true });
      const max = x.max === null || x.max === undefined ? null : quantity(x.max, `reorder[${n}].max`, dec, { zero: true });
      if (min !== null && max !== null && max < min) throw bad(`reorder[${n}]: max is at least min.`);
      return { wh, min, max };
    });
    if (new Set(rules.map((r) => r.wh)).size !== rules.length) throw bad("reorder: each warehouse once.");
    run("DELETE FROM reorder WHERE item_id = ?", item.id);
    for (const r of rules)
      if (r.min !== null || r.max !== null) run("INSERT INTO reorder (item_id, warehouse, min_qty, max_qty) VALUES (?, ?, ?, ?)", item.id, r.wh, r.min, r.max);
  }

  const ITEM_FIELDS = [
    "sku",
    "name",
    "category",
    "unit",
    "barcode",
    "description",
    "tracking",
    "expires",
    "group",
    "attributes",
    "cost",
    "min",
    "max",
    "active",
  ];

  function insertItem(who: Actor, raw: unknown, source: ItemRow["source"]) {
    const b = body(raw, [...ITEM_FIELDS, "packs", "reorder"]);
    if (b.sku === undefined || b.name === undefined) throw bad("sku and name are needed.");
    const i: Partial<ItemRow> = { unit: cfg().units[0]!.code, tracking: "none", expires: 0, cost: 0, min_qty: null, max_qty: null, active: 1 };
    itemFields({ ...b, unit: b.unit ?? i.unit }, i, false);
    if (one("SELECT 1 FROM items WHERE sku = ?", i.sku!)) throw conflict(`A product has the SKU ${i.sku} already.`);
    if (i.barcode && (one("SELECT 1 FROM items WHERE barcode = ?", i.barcode) || one("SELECT 1 FROM packs WHERE barcode = ?", i.barcode)))
      throw conflict(`The barcode ${i.barcode} is another product's already.`);
    const id = randomUUID();
    const now = iso();
    tx(() => {
      run(
        `INSERT INTO items (id, sku, name, category, unit, barcode, description, tracking, expires, group_name, attributes, cost, min_qty, max_qty, source, active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        i.sku!,
        i.name!,
        i.category ?? null,
        i.unit!,
        i.barcode ?? null,
        i.description ?? null,
        i.tracking!,
        i.expires!,
        i.group_name ?? null,
        i.attributes ?? null,
        i.cost!,
        i.min_qty ?? null,
        i.max_qty ?? null,
        source,
        i.active!,
        now,
        now,
      );
      const row = itemById(id)!;
      if (b.packs !== undefined) setPacks(row, b.packs);
      if (b.reorder !== undefined) setReorder(row, b.reorder);
    });
    log("info", "audit", { action: "product-added", sku: i.sku, by: who.name });
    return itemById(id)!;
  }

  function createItem(who: Actor, raw: unknown) {
    return itemOut(insertItem(who, raw, "manual"), who);
  }

  function updateItem(who: Actor, ref: string, raw: unknown) {
    const i = mustItem(ref);
    const b = body(raw, [...ITEM_FIELDS, "packs", "reorder"]);
    const moved = !!one("SELECT 1 FROM moves WHERE item_id = ? LIMIT 1", i.id);
    const next: ItemRow = { ...i };
    itemFields(b, next, moved);
    if (next.sku !== i.sku && one("SELECT 1 FROM items WHERE sku = ? AND id != ?", next.sku, i.id))
      throw conflict(`A product has the SKU ${next.sku} already.`);
    if (
      next.barcode &&
      next.barcode !== i.barcode &&
      (one("SELECT 1 FROM items WHERE barcode = ? AND id != ?", next.barcode, i.id) || one("SELECT 1 FROM packs WHERE barcode = ?", next.barcode))
    )
      throw conflict(`The barcode ${next.barcode} is another product's already.`);
    tx(() => {
      run(
        `UPDATE items SET sku = ?, name = ?, category = ?, unit = ?, barcode = ?, description = ?, tracking = ?, expires = ?, group_name = ?, attributes = ?,
           cost = ?, min_qty = ?, max_qty = ?, active = ?, updated_at = ? WHERE id = ?`,
        next.sku,
        next.name,
        next.category,
        next.unit,
        next.barcode,
        next.description,
        next.tracking,
        next.expires,
        next.group_name,
        next.attributes,
        next.cost,
        next.min_qty,
        next.max_qty,
        next.active,
        iso(),
        i.id,
      );
      if (b.packs !== undefined) setPacks(next, b.packs);
      if (b.reorder !== undefined) setReorder(next, b.reorder);
    });
    log("info", "audit", { action: "product-changed", sku: next.sku, fields: Object.keys(b), by: who.name });
    return itemOut(itemById(i.id)!, who);
  }

  function removeItem(who: Actor, ref: string) {
    const i = mustItem(ref);
    if (one("SELECT 1 FROM moves WHERE item_id = ? LIMIT 1", i.id) || one("SELECT 1 FROM count_lines WHERE item_id = ? LIMIT 1", i.id))
      throw conflict("A product with movements or counts stays in the ledger; archive it instead.");
    tx(() => {
      run("DELETE FROM adjustments WHERE item_id = ?", i.id);
      run("DELETE FROM lots WHERE item_id = ?", i.id);
      run("DELETE FROM valuation WHERE item_id = ?", i.id);
      run("DELETE FROM layers WHERE item_id = ?", i.id);
      run("DELETE FROM items WHERE id = ?", i.id);
    });
    log("info", "audit", { action: "product-deleted", sku: i.sku, by: who.name });
  }

  /** What a scanned code is: a product's SKU or barcode, a pack's barcode, a lot or serial number, or a location. */
  function lookup(who: Actor, p: URLSearchParams) {
    const code = (p.get("code") ?? "").trim();
    if (!code) throw bad("code is what was scanned or typed.");
    const item = one<ItemRow>("SELECT * FROM items WHERE sku = ? OR barcode = ?", code, code);
    if (item) return { kind: "item" as const, item: getItem(who, item.id), pack: null, lot: null, location: null };
    const pack = one<PackRow>("SELECT * FROM packs WHERE barcode = ?", code);
    if (pack)
      return { kind: "pack" as const, item: getItem(who, pack.item_id), pack: { unit: pack.unit, factor: units(pack.factor) }, lot: null, location: null };
    const lot = one<LotRow>("SELECT * FROM lots WHERE code = ? ORDER BY created_at DESC", code);
    if (lot)
      return { kind: "lot" as const, item: getItem(who, lot.item_id), pack: null, lot: { id: lot.id, code: lot.code, expires: lot.expires }, location: null };
    // A location as its label prints it: warehouse/location, or a location's name when only one warehouse has it.
    const [a, b] = code.includes("/") ? code.split("/", 2) : [null, code];
    for (const w of cfg().warehouses) {
      if (a !== null && a !== w.id) continue;
      const l = w.locations.find((x) => x.toLocaleLowerCase("tr") === b!.toLocaleLowerCase("tr"));
      if (l) {
        const here = q<{ item_id: string; lot_id: string; qty: number }>(
          "SELECT item_id, lot_id, qty FROM stock WHERE warehouse = ? AND location = ? AND qty != 0",
          w.id,
          l,
        );
        return {
          kind: "location" as const,
          item: null,
          pack: null,
          lot: null,
          location: {
            warehouse: w.id,
            location: l,
            stock: here.map((s) => {
              const lt = lotOf(s.lot_id || null);
              return { item: itemRef(itemById(s.item_id)!), lot: lt ? { id: lt.id, code: lt.code, expires: lt.expires } : null, quantity: units(s.qty) };
            }),
          },
        };
      }
    }
    throw notFound(`Nothing with the code ${code}`);
  }

  // ------------------------------------------------------------------ the valuation

  const layerValue = (id: string) =>
    q<{ qty: number; unit_cost: number }>("SELECT qty, unit_cost FROM layers WHERE item_id = ?", id).reduce((n, l) => n + valueOf(l.qty, l.unit_cost), 0);
  const setValuation = (id: string, qty: number, value: number) =>
    run(
      "INSERT INTO valuation (item_id, qty, value) VALUES (?, ?, ?) ON CONFLICT (item_id) DO UPDATE SET qty = excluded.qty, value = excluded.value",
      id,
      qty,
      value,
    );

  /** Goods coming in at a cost a unit: their value, kept in the product's value and as a layer for FIFO. */
  function valueIn(item: ItemRow, qty: number, cost: number): number {
    const v = valuationOf(item.id);
    const value = valueOf(qty, cost);
    const after = v.qty + qty;
    // What fills stock that had gone below zero was already sold; only what is left over is kept.
    const kept = v.qty < 0 ? Math.max(0, after) : qty;
    if (kept > 0) run("INSERT INTO layers (item_id, qty, unit_cost, at) VALUES (?, ?, ?, ?)", item.id, kept, cost, iso());
    let next = after <= 0 ? 0 : v.qty < 0 ? valueOf(after, cost) : v.value + value;
    if (cfg().valuation === "fifo") next = after > 0 ? layerValue(item.id) : 0;
    setValuation(item.id, after, next);
    return value;
  }

  /** Goods going out: their value by the file's valuation, taken from the product's value and its oldest layers. */
  function valueOut(item: ItemRow, qty: number): number {
    const v = valuationOf(item.id);
    const fallback = unitCost(item);
    let left = qty;
    let fifo = 0;
    let lastCost = fallback;
    for (const l of q<{ id: number; qty: number; unit_cost: number }>("SELECT id, qty, unit_cost FROM layers WHERE item_id = ? ORDER BY id", item.id)) {
      const take = Math.min(left, l.qty);
      fifo += valueOf(take, l.unit_cost);
      lastCost = l.unit_cost;
      if (take === l.qty) run("DELETE FROM layers WHERE id = ?", l.id);
      else run("UPDATE layers SET qty = qty - ? WHERE id = ?", take, l.id);
      left -= take;
      if (!left) break;
    }
    if (left > 0) fifo += valueOf(left, lastCost);
    let value: number;
    if (cfg().valuation === "fifo") value = fifo;
    else if (v.qty <= 0) value = valueOf(qty, fallback);
    else if (qty >= v.qty) value = v.value + valueOf(qty - v.qty, fallback);
    else value = Math.round((v.value * qty) / v.qty);
    const after = v.qty - qty;
    setValuation(item.id, after, after > 0 ? (cfg().valuation === "fifo" ? layerValue(item.id) : v.value - value) : 0);
    return value;
  }

  // ------------------------------------------------------------------ the ledger

  function addStock(item: string, p: Place, lot: string, delta: number) {
    run(
      "INSERT INTO stock (item_id, warehouse, location, lot_id, qty) VALUES (?, ?, ?, ?, ?) ON CONFLICT (item_id, warehouse, location, lot_id) DO UPDATE SET qty = qty + excluded.qty",
      item,
      p.wh,
      p.loc,
      lot,
      delta,
    );
    run("DELETE FROM stock WHERE item_id = ? AND warehouse = ? AND location = ? AND lot_id = ? AND qty = 0", item, p.wh, p.loc, lot);
  }

  interface Write {
    type: MoveType;
    item: ItemRow;
    lot: string;
    from: Place | null;
    to: Place | null;
    qty: number;
    /** Kuruş a unit for goods coming in; the product's cost now when left out. */
    cost?: number;
    reason?: string | null;
    reference?: string | null;
    partner?: string | null;
    note?: string | null;
    source: Source;
    externalId?: string | null;
    reverses?: number | null;
    by: Actor;
    date: string;
    batch: string;
  }

  /** Writes one movement and what it does to the stock and its value, in the caller's transaction. */
  function write(w: Write): MoveRow {
    let value: number;
    if (w.from && w.to) value = valueOf(w.qty, unitCost(w.item));
    else if (w.to) value = valueIn(w.item, w.qty, w.cost ?? unitCost(w.item));
    else value = valueOut(w.item, w.qty);
    if (w.from) addStock(w.item.id, w.from, w.lot, -w.qty);
    if (w.to) addStock(w.item.id, w.to, w.lot, w.qty);
    const id = randomUUID();
    run(
      `INSERT INTO moves (id, batch, type, item_id, lot_id, from_wh, from_loc, to_wh, to_loc, qty, value, reason, reference, partner, note, source, external_id, reverses, by_name, by_email, date, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      w.batch,
      w.type,
      w.item.id,
      w.lot || null,
      w.from?.wh ?? null,
      w.from ? w.from.loc : null,
      w.to?.wh ?? null,
      w.to ? w.to.loc : null,
      w.qty,
      value,
      w.reason ?? null,
      w.reference ?? null,
      w.partner ?? null,
      w.note ?? null,
      w.source,
      w.externalId ?? null,
      w.reverses ?? null,
      w.by.name,
      w.by.email,
      w.date,
      iso(),
    );
    count(counters.moves, w.type);
    const row = one<MoveRow>("SELECT * FROM moves WHERE id = ?", id)!;
    if (w.to && !w.from) settle(w, w.to);
    return row;
  }

  /**
   * Goods sold before they arrived left the stock below zero where the sale took them from. When goods come in to the
   * same warehouse, they fill that first, with a transfer in the ledger that says so.
   */
  function settle(w: Write, to: Place) {
    for (const r of q<{ location: string; qty: number }>(
      "SELECT location, qty FROM stock WHERE item_id = ? AND warehouse = ? AND lot_id = ? AND qty < 0 AND location != ?",
      w.item.id,
      to.wh,
      w.lot,
      to.loc,
    )) {
      const take = Math.min(-r.qty, stockAt(w.item.id, to.wh, to.loc, w.lot));
      if (take > 0)
        write({
          type: "transfer",
          item: w.item,
          lot: w.lot,
          from: to,
          to: { wh: to.wh, loc: r.location },
          qty: take,
          reason: "Covers stock sold before it arrived",
          reference: w.reference,
          source: w.source,
          by: w.by,
          date: w.date,
          batch: w.batch,
        });
    }
  }

  /**
   * Where goods leave from: the stock of the product in the warehouse (and location and lot, when given), the lots
   * that expire first first (FEFO), then the oldest. Short stock is refused, or taken below zero where allowed.
   */
  function pick(item: ItemRow, wh: string, loc: string | null, lot: string | null, qty: number, allowNegative: boolean) {
    const rows = q<{ location: string; lot_id: string; qty: number }>(
      `SELECT s.location, s.lot_id, s.qty FROM stock s LEFT JOIN lots l ON l.id = s.lot_id
       WHERE s.item_id = ? AND s.warehouse = ? AND s.qty > 0${loc !== null ? " AND s.location = ?" : ""}${lot !== null ? " AND s.lot_id = ?" : ""}
       ORDER BY l.expires IS NULL, l.expires, l.created_at, s.location`,
      item.id,
      wh,
      ...(loc !== null ? [loc] : []),
      ...(lot !== null ? [lot] : []),
    );
    const out: Array<{ loc: string; lot: string; qty: number }> = [];
    let left = qty;
    for (const r of rows) {
      if (!left) break;
      const take = Math.min(left, r.qty);
      out.push({ loc: r.location, lot: r.lot_id, qty: take });
      left -= take;
    }
    if (left > 0) {
      if (!allowNegative) {
        const where = [warehouseName(wh), loc, lot ? lotOf(lot)?.code : null].filter(Boolean).join(", ");
        throw conflict(`Only ${units(qty - left)} ${unitOf(item.unit).name} of ${item.sku} in ${where}; stock does not go below zero.`);
      }
      const at = out.find((o) => o.loc === (loc ?? "") && o.lot === (lot ?? ""));
      if (at) at.qty += left;
      else out.push({ loc: loc ?? "", lot: lot ?? "", qty: left });
    }
    return out;
  }

  function moveOut(m: MoveRow, who: Actor) {
    const item = itemById(m.item_id)!;
    const lot = lotOf(m.lot_id);
    const reversedBy = one<{ id: string }>("SELECT id FROM moves WHERE reverses = ?", m.seq);
    const reverses = m.reverses ? one<{ id: string }>("SELECT id FROM moves WHERE seq = ?", m.reverses) : undefined;
    return {
      id: m.id,
      seq: m.seq,
      batch: m.batch,
      type: m.type,
      item: itemRef(item),
      lot: lot ? { id: lot.id, code: lot.code, expires: lot.expires } : null,
      from: m.from_wh ? { warehouse: m.from_wh, location: m.from_loc || null } : null,
      to: m.to_wh ? { warehouse: m.to_wh, location: m.to_loc || null } : null,
      quantity: units(m.qty),
      value: money(who, m.value),
      reason: m.reason,
      reference: m.reference,
      partner: m.partner,
      note: m.note,
      source: m.source,
      reverses: reverses?.id ?? null,
      reversedBy: reversedBy?.id ?? null,
      by: m.by_name,
      date: m.date,
      at: m.at,
    };
  }

  function listMoves(who: Actor, p: URLSearchParams) {
    const where: string[] = [];
    const args: Array<string | number> = [];
    const item = p.get("item");
    if (item) (where.push("item_id = ?"), args.push(mustItem(item).id));
    const wh = p.get("warehouse");
    if (wh) (where.push("(from_wh = ? OR to_wh = ?)"), args.push(warehouse(wh), warehouse(wh)));
    const type = p.get("type");
    if (type) {
      const types = type.split(",");
      if (types.some((t) => !["receipt", "issue", "transfer", "adjustment", "count", "sale", "return"].includes(t)))
        throw bad("type is receipt, issue, transfer, adjustment, count, sale or return, or several with commas.");
      where.push(`type IN (${types.map(() => "?").join(", ")})`);
      args.push(...types);
    }
    const from = p.get("from");
    if (from) (where.push("date >= ?"), args.push(day(from, "from")));
    const to = p.get("to");
    if (to) (where.push("date <= ?"), args.push(day(to, "to")));
    const batch = p.get("batch");
    if (batch) (where.push("batch = ?"), args.push(batch));
    const before = Number(p.get("before") ?? 0);
    if (before > 0) (where.push("seq < ?"), args.push(before));
    const limit = Math.min(500, Math.max(1, Number(p.get("limit") ?? 100) || 100));
    const rows = q<MoveRow>(`SELECT * FROM moves ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY seq DESC LIMIT ?`, ...args, limit + 1);
    return { moves: rows.slice(0, limit).map((m) => moveOut(m, who)), more: rows.length > limit };
  }

  function getMove(who: Actor, id: string) {
    const m = one<MoveRow>("SELECT * FROM moves WHERE id = ?", id);
    if (!m) throw notFound("The movement");
    return moveOut(m, who);
  }

  // ------------------------------------------------------------------ lots

  function lotFor(item: ItemRow, code: unknown, expires: unknown, field: string, create: boolean): string {
    if (item.tracking === "none") {
      if (code !== undefined && code !== null && code !== "") throw bad(`${field}: ${item.sku} is not tracked by lot or serial.`);
      return "";
    }
    const c = text(code, field, 64);
    const found = one<LotRow>("SELECT * FROM lots WHERE item_id = ? AND code = ?", item.id, c);
    const exp = expires === undefined || expires === null || expires === "" ? null : day(expires, `${field} expiry`);
    if (found) {
      if (exp && found.expires && exp !== found.expires) throw conflict(`The lot ${c} of ${item.sku} expires on ${found.expires}, not ${exp}.`);
      if (exp && !found.expires) run("UPDATE lots SET expires = ? WHERE id = ?", exp, found.id);
      return found.id;
    }
    if (!create) throw notFound(`The lot ${c} of ${item.sku}`);
    if (item.expires && !exp) throw bad(`${field}: ${item.sku} needs the lot's expiry date, YYYY-MM-DD.`);
    const id = randomUUID();
    run("INSERT INTO lots (id, item_id, code, expires, created_at) VALUES (?, ?, ?, ?, ?)", id, item.id, c, exp, iso());
    return id;
  }

  // ------------------------------------------------------------------ receiving

  interface InLine {
    item: ItemRow;
    qty: number;
    wh: string;
    loc: string;
    lots: Array<{ lot: string; qty: number }>;
    cost: number;
  }

  /** A line of goods coming in: the product, the quantity in its unit or a pack's, where, its lot or serials, its cost. */
  function inLine(raw: Record<string, unknown>, prefix: string, wh: string): InLine {
    const at = (k: string) => (prefix ? `${prefix}.${k}` : k);
    const item = mustItem(raw.item ?? raw.sku, at("item"));
    if (!item.active) throw conflict(`${item.sku} is archived.`);
    const qty = inUnits(item, raw.quantity, raw.unit, at("quantity"));
    const loc = location(wh, raw.location, at("location"));
    const cost = raw.unitCost === undefined || raw.unitCost === null ? unitCost(item) : kurus(raw.unitCost, at("unitCost"));
    let lots: InLine["lots"];
    if (item.tracking === "serial") {
      if (!Array.isArray(raw.serials) || raw.serials.length * 1000 !== qty)
        throw bad(`${at("serials")}: ${item.sku} is tracked by serial number: give one for each of the ${units(qty)}.`);
      const codes = raw.serials.map((s, n) => text(s, `${at("serials")}[${n}]`, 64));
      if (new Set(codes).size !== codes.length) throw bad(`${at("serials")}: each serial number once.`);
      lots = codes.map((c) => {
        const id = lotFor(item, c, raw.expires, at("serials"), true);
        if (onHandLot(id) > 0) throw conflict(`The serial number ${c} of ${item.sku} is in stock already.`);
        return { lot: id, qty: 1000 };
      });
    } else {
      if (raw.serials !== undefined) throw bad(`${at("serials")}: ${item.sku} is not tracked by serial number.`);
      lots = [{ lot: lotFor(item, raw.lot, raw.expires, at("lot"), true), qty }];
    }
    return { item, qty, wh, loc, lots, cost };
  }
  const onHandLot = (lot: string) => one<{ n: number | null }>("SELECT SUM(qty) AS n FROM stock WHERE lot_id = ?", lot)!.n ?? 0;

  /** A quantity in the product's unit, or in a pack it comes in, as thousandths of its unit. */
  function inUnits(item: ItemRow, raw: unknown, unit: unknown, field: string, o: { negative?: boolean; zero?: boolean } = {}): number {
    if (unit === undefined || unit === null || unit === item.unit) return quantity(raw, field, decimalsOf(item), o);
    const pack = packsOf(item.id).find((p) => p.unit === unit);
    if (!pack)
      throw bad(
        `unit: ${item.sku} is counted in ${item.unit}${
          packsOf(item.id).length
            ? ` or ${packsOf(item.id)
                .map((p) => p.unit)
                .join(", ")}`
            : ""
        }, not ${String(unit)}.`,
      );
    const n = quantity(raw, field, 3, o);
    const t = Math.round((n * pack.factor) / 1000);
    if (t % 10 ** (3 - decimalsOf(item))) throw bad(`${field}: ${units(n)} ${pack.unit} is not a whole quantity of ${item.unit}.`);
    return t;
  }

  function receiveLines(
    who: Actor,
    lines: InLine[],
    o: { reference: string | null; partner: string | null; note: string | null; source: Source; date: string; batch: string; externalId?: string | null },
  ) {
    const out: MoveRow[] = [];
    for (const l of lines) {
      for (const lot of l.lots)
        out.push(
          write({
            type: "receipt",
            item: l.item,
            lot: lot.lot,
            from: null,
            to: { wh: l.wh, loc: l.loc },
            qty: lot.qty,
            cost: l.cost,
            reference: o.reference,
            partner: o.partner,
            note: o.note,
            source: o.source,
            externalId: o.externalId,
            by: who,
            date: o.date,
            batch: o.batch,
          }),
        );
      if (l.cost) run("UPDATE items SET cost = ?, updated_at = ? WHERE id = ?", l.cost, iso(), l.item.id);
    }
    return out;
  }

  function dateOf(raw: unknown): string {
    if (raw === undefined || raw === null || raw === "") return today();
    const d = day(raw, "date");
    if (d > today()) throw bad("date is today or before: stock moves when goods do.");
    return d;
  }

  /**
   * For Purchasing: what arrived for an order, once by its external_id. Each line is a product by its SKU (or id or
   * barcode), the quantity in its unit or a pack's, and the unit cost paid, which values the stock.
   */
  function createReceipt(who: Actor, raw: unknown, source: Source = "purchasing") {
    const b = body(raw, ["external_id", "warehouse", "reference", "supplier", "date", "note", "lines"]);
    const ext = b.external_id === undefined || b.external_id === null ? null : text(b.external_id, "external_id", 120);
    if (ext) {
      const seen = one<{ id: string }>("SELECT id FROM receipts WHERE external_id = ?", ext);
      if (seen) return { ...receiptOut(seen.id, who), existing: true };
    }
    const wh = warehouse(b.warehouse);
    if (!Array.isArray(b.lines) || !b.lines.length || b.lines.length > 500)
      throw bad("lines is a list of 1 to 500 { sku, quantity, unit, unitCost, lot, expires, serials, location }.");
    const lines = (b.lines as unknown[]).map((l, n) =>
      inLine(body(l, ["sku", "item", "quantity", "unit", "unitCost", "lot", "expires", "serials", "location"]), `lines[${n}]`, wh),
    );
    const id = randomUUID();
    const date = dateOf(b.date);
    const reference = optText(b.reference, "reference", 120) ?? null;
    const supplier = optText(b.supplier, "supplier", 200) ?? null;
    tx(() => {
      run(
        "INSERT INTO receipts (id, external_id, warehouse, reference, supplier, date, source, by_name, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        id,
        ext,
        wh,
        reference,
        supplier,
        date,
        source,
        who.name,
        iso(),
      );
      receiveLines(who, lines, { reference, partner: supplier, note: optText(b.note, "note", 500) ?? null, source, date, batch: id, externalId: ext });
    });
    log("info", "audit", { action: "received", reference, supplier, lines: lines.length, source, by: who.name });
    return { ...receiptOut(id, who), existing: false };
  }

  function receiptOut(id: string, who: Actor) {
    const r = one<{ id: string; external_id: string | null; warehouse: string; reference: string | null; supplier: string | null; date: string; at: string }>(
      "SELECT * FROM receipts WHERE id = ?",
      id,
    )!;
    const moves = q<MoveRow>("SELECT * FROM moves WHERE batch = ? ORDER BY seq", id).map((m) => moveOut(m, who));
    return {
      id: r.id,
      externalId: r.external_id,
      warehouse: r.warehouse,
      reference: r.reference,
      supplier: r.supplier,
      date: r.date,
      at: r.at,
      moves,
      value: money(
        who,
        moves.reduce((n, m) => n + (m.value ?? 0), 0),
      ),
    };
  }

  // ------------------------------------------------------------------ movements by hand

  /**
   * A movement by hand or from the scanner: a receipt, an issue with its reason, a transfer between warehouses or
   * locations, or an adjustment, which waits for a manager when it is worth more than the file allows.
   */
  function createMove(who: Actor, raw: unknown) {
    const b = body(raw, [
      "type",
      "item",
      "quantity",
      "unit",
      "warehouse",
      "location",
      "to",
      "lot",
      "expires",
      "serials",
      "unitCost",
      "reason",
      "reference",
      "partner",
      "note",
      "date",
      "scanned",
    ]);
    if (b.scanned !== undefined && typeof b.scanned !== "boolean") throw bad("scanned is true when the product was scanned.");
    const source: Source = b.scanned ? "scan" : "manual";
    const type = b.type;
    const date = dateOf(b.date);
    const note = optText(b.note, "note", 500) ?? null;
    const reference = optText(b.reference, "reference", 120) ?? null;
    const batch = randomUUID();
    const c = cfg();
    if (type === "receipt") {
      const wh = warehouse(b.warehouse);
      const line = inLine(b, "", wh);
      const partner = optText(b.partner, "partner", 200) ?? null;
      const moves = tx(() => {
        run(
          "INSERT INTO receipts (id, external_id, warehouse, reference, supplier, date, source, by_name, at) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)",
          batch,
          wh,
          reference,
          partner,
          date,
          source,
          who.name,
          iso(),
        );
        return receiveLines(who, [line], { reference, partner, note, source, date, batch });
      });
      return { batch, moves: moves.map((m) => moveOut(m, who)), adjustment: null };
    }
    if (type !== "issue" && type !== "transfer" && type !== "adjustment") throw bad("type is receipt, issue, transfer or adjustment.");
    const item = mustItem(b.item);
    if (!item.active) throw conflict(`${item.sku} is archived.`);
    const wh = warehouse(b.warehouse);
    const loc = b.location === undefined || b.location === null || b.location === "" ? null : location(wh, b.location);
    if (type === "adjustment") return adjust(who, item, b, wh, loc ?? "", batch, date, note, source);
    const qty = inUnits(item, b.quantity, b.unit, "quantity");
    const lots = outLots(item, b, qty);
    if (type === "issue") {
      const reason = text(b.reason, "reason", 120);
      if (!c.reasons.issue.includes(reason) && !reference)
        throw bad(`reason is one of ${c.reasons.issue.join(", ")}, or give a reference such as a work order.`);
      const moves = tx(() =>
        lots.flatMap((l) =>
          pick(item, wh, loc, l.lot, l.qty, c.negativeStock).map((p) =>
            write({
              type: "issue",
              item,
              lot: p.lot,
              from: { wh, loc: p.loc },
              to: null,
              qty: p.qty,
              reason,
              reference,
              partner: optText(b.partner, "partner", 200) ?? null,
              note,
              source,
              by: who,
              date,
              batch,
            }),
          ),
        ),
      );
      log("info", "audit", { action: "issued", sku: item.sku, quantity: units(qty), reason, by: who.name });
      return { batch, moves: moves.map((m) => moveOut(m, who)), adjustment: null };
    }
    // A transfer.
    if (!isObj(b.to)) throw bad("to is { warehouse, location }: where the goods go.");
    const t = body(b.to, ["warehouse", "location"]);
    const toWh = warehouse(t.warehouse ?? wh, "to.warehouse");
    const toLoc = location(toWh, t.location, "to.location");
    if (toWh === wh && toLoc === (loc ?? "") && loc !== null) throw bad("to is another warehouse or location than where the goods are.");
    const moves = tx(() =>
      lots.flatMap((l) =>
        pick(item, wh, loc, l.lot, l.qty, c.negativeStock)
          .filter((p) => !(toWh === wh && p.loc === toLoc))
          .map((p) =>
            write({
              type: "transfer",
              item,
              lot: p.lot,
              from: { wh, loc: p.loc },
              to: { wh: toWh, loc: toLoc },
              qty: p.qty,
              reason: optText(b.reason, "reason", 120) ?? null,
              reference,
              note,
              source,
              by: who,
              date,
              batch,
            }),
          ),
      ),
    );
    if (!moves.length) throw bad("The goods are in that location already.");
    return { batch, moves: moves.map((m) => moveOut(m, who)), adjustment: null };
  }

  /** The lots goods leave from: the serials or lot named, or none, so the ones that expire first are picked. */
  function outLots(item: ItemRow, b: Record<string, unknown>, qty: number): Array<{ lot: string | null; qty: number }> {
    if (item.tracking === "serial" && Array.isArray(b.serials)) {
      if (b.serials.length * 1000 !== qty) throw bad(`serials: give one for each of the ${units(qty)}.`);
      return b.serials.map((s, n) => ({ lot: lotFor(item, s, undefined, `serials[${n}]`, false), qty: 1000 }));
    }
    if (b.serials !== undefined) throw bad(`serials: ${item.sku} is not tracked by serial number, or give them as a list.`);
    if (b.lot !== undefined && b.lot !== null && b.lot !== "") return [{ lot: lotFor(item, b.lot, undefined, "lot", false), qty }];
    return [{ lot: null, qty }];
  }

  // ------------------------------------------------------------------ adjustments

  function adjust(
    who: Actor,
    item: ItemRow,
    b: Record<string, unknown>,
    wh: string,
    loc: string,
    batch: string,
    date: string,
    note: string | null,
    source: Source,
  ) {
    const c = cfg();
    const qty = inUnits(item, b.quantity, b.unit, "quantity", { negative: true });
    const reason = text(b.reason, "reason", 120);
    if (!c.reasons.adjustment.includes(reason)) throw bad(`reason is one of ${c.reasons.adjustment.join(", ")}.`);
    let lot = "";
    if (item.tracking !== "none") {
      if (qty > 0 && item.tracking === "serial" && qty !== 1000) throw bad("An adjustment of a serial number is one unit: adjust each on its own.");
      lot = lotFor(item, b.lot ?? (Array.isArray(b.serials) ? b.serials[0] : undefined), b.expires, "lot", qty > 0);
    }
    if (qty < 0 && !c.negativeStock) {
      const here = one<{ n: number | null }>(
        "SELECT SUM(qty) AS n FROM stock WHERE item_id = ? AND warehouse = ? AND location = ? AND lot_id = ?",
        item.id,
        wh,
        loc,
        lot,
      )!.n;
      if ((here ?? 0) + qty < 0) throw conflict(`Only ${units(here ?? 0)} ${unitOf(item.unit).name} of ${item.sku} there; stock does not go below zero.`);
    }
    const value = valueOf(Math.abs(qty), unitCost(item));
    const over = c.approvals.adjustmentsOver;
    const pending = over !== null && (over === 0 || value > over);
    const id = randomUUID();
    const result = tx(() => {
      run(
        `INSERT INTO adjustments (id, item_id, warehouse, location, lot_id, qty, value, reason, note, state, by_name, by_email, at, batch)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        item.id,
        wh,
        loc,
        lot,
        qty,
        value,
        reason,
        note,
        pending ? "pending" : "applied",
        who.name,
        who.email,
        iso(),
        pending ? null : batch,
      );
      if (pending) return [];
      return [applyAdjustment(one<AdjustmentRow>("SELECT * FROM adjustments WHERE id = ?", id)!, who, batch, date, source)];
    });
    log("info", "audit", { action: pending ? "adjustment-requested" : "adjusted", sku: item.sku, quantity: units(qty), reason, value, by: who.name });
    return {
      batch: pending ? null : batch,
      moves: result.map((m) => moveOut(m, who)),
      adjustment: adjustmentOut(one<AdjustmentRow>("SELECT * FROM adjustments WHERE id = ?", id)!, who),
    };
  }

  function applyAdjustment(a: AdjustmentRow, by: Actor, batch: string, date: string, source: Source): MoveRow {
    const item = itemById(a.item_id)!;
    const place = { wh: a.warehouse, loc: a.location };
    return write({
      type: "adjustment",
      item,
      lot: a.lot_id,
      from: a.qty < 0 ? place : null,
      to: a.qty > 0 ? place : null,
      qty: Math.abs(a.qty),
      reason: a.reason,
      note: a.note,
      source,
      by: a.state === "pending" ? { ...by, name: a.by_name, email: a.by_email } : by,
      date,
      batch,
    });
  }

  function adjustmentOut(a: AdjustmentRow, who: Actor) {
    const item = itemById(a.item_id)!;
    const lot = lotOf(a.lot_id || null);
    return {
      id: a.id,
      item: itemRef(item),
      warehouse: a.warehouse,
      location: a.location || null,
      lot: lot ? { id: lot.id, code: lot.code, expires: lot.expires } : null,
      quantity: units(a.qty),
      value: money(who, a.value),
      reason: a.reason,
      note: a.note,
      state: a.state,
      by: a.by_name,
      at: a.at,
      decidedBy: a.decided_by,
      decidedAt: a.decided_at,
      comment: a.comment,
      batch: a.batch,
      canDecide: a.state === "pending" && canApprove(who) && !mine(who, a.by_email),
    };
  }
  const mine = (who: Actor, email: string | null) => !!who.email && !!email && who.email.toLowerCase() === email.toLowerCase();

  function listAdjustments(who: Actor, p: URLSearchParams) {
    const state = p.get("state") ?? "pending";
    if (!["pending", "approved", "rejected", "applied", "all"].includes(state)) throw bad("state is pending, approved, rejected, applied or all.");
    return q<AdjustmentRow>(
      `SELECT * FROM adjustments ${state === "all" ? "" : "WHERE state = ?"} ORDER BY at DESC LIMIT 200`,
      ...(state === "all" ? [] : [state]),
    ).map((a) => adjustmentOut(a, who));
  }

  function decideAdjustment(who: Actor, id: string, raw: unknown, approve: boolean) {
    const b = body(raw ?? {}, ["comment"]);
    const comment = optText(b.comment, "comment", 500) ?? null;
    const a = one<AdjustmentRow>("SELECT * FROM adjustments WHERE id = ?", id);
    if (!a) throw notFound("The adjustment");
    if (!canApprove(who)) throw forbidden("Adjustments are approved by editors and the approvers in the file.");
    if (mine(who, a.by_email)) throw forbidden("Nobody approves their own adjustment.");
    if (a.state !== "pending") throw conflict(`The adjustment is ${a.state} already.`);
    if (!approve && !comment) throw bad("comment says why it is rejected.");
    const batch = randomUUID();
    tx(() => {
      if (approve) {
        if (a.qty < 0 && !cfg().negativeStock) {
          const here = one<{ n: number | null }>(
            "SELECT SUM(qty) AS n FROM stock WHERE item_id = ? AND warehouse = ? AND location = ? AND lot_id = ?",
            a.item_id,
            a.warehouse,
            a.location,
            a.lot_id,
          )!.n;
          if ((here ?? 0) + a.qty < 0) throw conflict(`Only ${units(here ?? 0)} there now; stock does not go below zero. Reject it and adjust again.`);
        }
        applyAdjustment(a, who, batch, today(), "approval");
      }
      run(
        "UPDATE adjustments SET state = ?, decided_by = ?, decided_at = ?, comment = ?, batch = ? WHERE id = ?",
        approve ? "approved" : "rejected",
        who.name,
        iso(),
        comment,
        approve ? batch : null,
        a.id,
      );
    });
    count(counters.decisions, approve ? "approved" : "rejected");
    log("info", "audit", { action: approve ? "adjustment-approved" : "adjustment-rejected", sku: itemById(a.item_id)!.sku, by: who.name });
    return adjustmentOut(one<AdjustmentRow>("SELECT * FROM adjustments WHERE id = ?", a.id)!, who);
  }

  // ------------------------------------------------------------------ reversing

  /** Puts a movement right with one that undoes it; the first stays in the ledger. */
  function reverse(who: Actor, id: string, raw: unknown) {
    const b = body(raw ?? {}, ["reason"]);
    const reason = text(b.reason, "reason", 200);
    const m = one<MoveRow>("SELECT * FROM moves WHERE id = ?", id);
    if (!m) throw notFound("The movement");
    if (m.reverses) throw conflict("This movement reverses another; make a new movement instead.");
    if (one("SELECT 1 FROM moves WHERE reverses = ?", m.seq)) throw conflict("This movement is reversed already.");
    if (m.source === "invoices") throw conflict("A sale comes from Invoices: cancel or credit the invoice there.");
    const item = itemById(m.item_id)!;
    const from = m.to_wh ? { wh: m.to_wh, loc: m.to_loc ?? "" } : null;
    const to = m.from_wh ? { wh: m.from_wh, loc: m.from_loc ?? "" } : null;
    const batch = randomUUID();
    const back = tx(() => {
      if (from && !cfg().negativeStock) {
        const here = one<{ n: number | null }>(
          "SELECT SUM(qty) AS n FROM stock WHERE item_id = ? AND warehouse = ? AND location = ? AND lot_id = ?",
          item.id,
          from.wh,
          from.loc,
          m.lot_id ?? "",
        )!.n;
        if ((here ?? 0) < m.qty) throw conflict(`Only ${units(here ?? 0)} of ${item.sku} are there now to take back.`);
      }
      return write({
        type: m.type,
        item,
        lot: m.lot_id ?? "",
        from,
        to,
        qty: m.qty,
        // What comes back comes back at the value it left with.
        cost: to && !from ? Math.round((m.value * 1000) / m.qty) : undefined,
        reason,
        reference: m.reference,
        partner: m.partner,
        source: "manual",
        reverses: m.seq,
        by: who,
        date: today(),
        batch,
      });
    });
    log("info", "audit", { action: "reversed", move: m.id, sku: item.sku, reason, by: who.name });
    return moveOut(back, who);
  }

  // ------------------------------------------------------------------ reorder

  /**
   * What to order: products under their minimum, overall or in a warehouse with its own, with the quantity that
   * brings them to their maximum (or back to the minimum when there is none).
   */
  function reorder(who: Actor, p: URLSearchParams) {
    const wh = p.get("warehouse") ? warehouse(p.get("warehouse")) : null;
    const rows: Array<{
      item: ReturnType<typeof itemRef> & { category: string | null };
      warehouse: string | null;
      onHand: number;
      min: number;
      max: number | null;
      suggested: number;
      level: Level;
      unitCost: number | null;
      lastReceived: string | null;
    }> = [];
    for (const i of q<ItemRow>("SELECT * FROM items WHERE active = 1 ORDER BY name COLLATE NOCASE")) {
      const lastReceived = one<{ d: string | null }>("SELECT MAX(date) AS d FROM moves WHERE item_id = ? AND type = 'receipt' AND reverses IS NULL", i.id)!.d;
      const add = (where: string | null, n: number, min: number | null, max: number | null) => {
        if (min === null || n >= min) return;
        const target = max ?? min;
        const raw = Math.max(target - n, 0);
        const step = 10 ** (3 - decimalsOf(i));
        rows.push({
          item: { ...itemRef(i), category: i.category },
          warehouse: where,
          onHand: units(n),
          min: units(min),
          max: max === null ? null : units(max),
          suggested: units(Math.ceil(raw / step) * step),
          level: levelOf(n, min),
          unitCost: money(who, unitCost(i)),
          lastReceived,
        });
      };
      if (!wh) add(null, onHand(i.id), i.min_qty, i.max_qty);
      for (const r of reorderOf(i.id)) if (!wh || r.warehouse === wh) add(r.warehouse, onHand(i.id, r.warehouse), r.min_qty, r.max_qty);
    }
    return { items: rows };
  }

  /** Stock levels by product and warehouse, for Purchasing and the export. */
  function stock(who: Actor, p: URLSearchParams) {
    const wh = p.get("warehouse") ? warehouse(p.get("warehouse")) : null;
    const sku = p.get("sku");
    const item = sku ? mustItem(sku, "sku") : null;
    const rows = q<{ item_id: string; warehouse: string; location: string; lot_id: string; qty: number }>(
      `SELECT * FROM stock WHERE 1 = 1${wh ? " AND warehouse = ?" : ""}${item ? " AND item_id = ?" : ""} ORDER BY item_id, warehouse, location`,
      ...(wh ? [wh] : []),
      ...(item ? [item.id] : []),
    );
    return {
      stock: rows.map((r) => {
        const i = itemById(r.item_id)!;
        const lot = lotOf(r.lot_id || null);
        return {
          item: itemRef(i),
          warehouse: r.warehouse,
          location: r.location || null,
          lot: lot ? { id: lot.id, code: lot.code, expires: lot.expires } : null,
          quantity: units(r.qty),
          value: money(who, valueOf(r.qty, unitCost(i))),
        };
      }),
    };
  }

  // ------------------------------------------------------------------ ABC classes

  /** A products' class by what went out in the last year, by value: A the first 80%, B the next 15%, C the rest. */
  function abc(): Map<string, "a" | "b" | "c"> {
    const since = addDays(today(), -365);
    const rows = q<{ item_id: string; v: number }>(
      "SELECT item_id, SUM(value) AS v FROM moves WHERE type IN ('issue', 'sale') AND reverses IS NULL AND from_wh IS NOT NULL AND date >= ? GROUP BY item_id ORDER BY v DESC",
      since,
    );
    const total = rows.reduce((n, r) => n + Math.max(0, r.v), 0);
    const out = new Map<string, "a" | "b" | "c">();
    let before = 0;
    for (const r of rows) {
      const share = total ? before / total : 1;
      out.set(r.item_id, share < 0.8 ? "a" : share < 0.95 ? "b" : "c");
      before += Math.max(0, r.v);
    }
    return out;
  }

  // ------------------------------------------------------------------ counts

  function mustCount(id: string): CountRow {
    const c = one<CountRow>("SELECT * FROM counts WHERE id = ?", id) ?? one<CountRow>("SELECT * FROM counts WHERE number = ?", Number(id) || -1);
    if (!c) throw notFound("The count");
    return c;
  }

  const stockAt = (item: string, wh: string, loc: string, lot: string) =>
    one<{ n: number | null }>("SELECT SUM(qty) AS n FROM stock WHERE item_id = ? AND warehouse = ? AND location = ? AND lot_id = ?", item, wh, loc, lot)!.n ??
    0;

  function countOut(c: CountRow, who: Actor) {
    const lines = q<CountLineRow>("SELECT * FROM count_lines WHERE count_id = ?", c.id);
    const counted = lines.filter((l) => l.counted !== null);
    const diffs = counted.filter((l) => l.counted !== l.expected);
    const value = diffs.reduce((n, l) => n + valueOf(l.counted! - l.expected, unitCost(itemById(l.item_id)!)), 0);
    return {
      id: c.id,
      number: c.number,
      warehouse: c.warehouse,
      location: c.location,
      kind: c.kind,
      state: c.state,
      blind: !!c.blind,
      note: c.note,
      by: c.by_name,
      at: c.at,
      submittedBy: c.submitted_by,
      submittedAt: c.submitted_at,
      decidedBy: c.decided_by,
      decidedAt: c.decided_at,
      comment: c.comment,
      lines: lines.length,
      counted: counted.length,
      differences: c.state === "open" && c.blind && !canApprove(who) ? null : diffs.length,
      value: c.state === "open" && c.blind && !canApprove(who) ? null : money(who, value),
      canDecide: c.state === "submitted" && canApprove(who) && !mine(who, c.submitted_email),
    };
  }

  function countDetail(c: CountRow, who: Actor) {
    const hide = c.state === "open" && !!c.blind && !canApprove(who);
    return {
      ...countOut(c, who),
      items: q<CountLineRow>("SELECT * FROM count_lines WHERE count_id = ?", c.id)
        .map((l) => {
          const item = itemById(l.item_id)!;
          const lot = lotOf(l.lot_id || null);
          const diff = l.counted === null ? null : l.counted - l.expected;
          return {
            item: { ...itemRef(item), barcode: item.barcode, tracking: item.tracking },
            location: l.location || null,
            lot: lot ? { id: lot.id, code: lot.code, expires: lot.expires } : null,
            expected: hide ? null : units(l.expected),
            counted: l.counted === null ? null : units(l.counted),
            difference: hide || diff === null ? null : units(diff),
            value: hide || diff === null ? null : money(who, valueOf(diff, unitCost(item))),
            by: l.by_name,
            at: l.at,
          };
        })
        .sort((a, b) => (a.location ?? "").localeCompare(b.location ?? "") || a.item.name.localeCompare(b.item.name)),
    };
  }

  function listCounts(who: Actor, p: URLSearchParams) {
    const state = p.get("state");
    if (state && !["open", "submitted", "approved", "cancelled"].includes(state)) throw bad("state is open, submitted, approved or cancelled.");
    return q<CountRow>(`SELECT * FROM counts ${state ? "WHERE state = ?" : ""} ORDER BY number DESC LIMIT 200`, ...(state ? [state] : [])).map((c) =>
      countOut(c, who),
    );
  }

  /** Products due for counting in a warehouse by their class, the ones never counted first. */
  function dueForCount(wh: string) {
    const classes = abc();
    const cycle = cfg().counts.cycle;
    const now = today();
    return q<{ id: string; last: string | null }>(
      `SELECT i.id, c.at AS last FROM items i LEFT JOIN counted c ON c.item_id = i.id AND c.warehouse = ?
       WHERE i.active = 1 AND EXISTS (SELECT 1 FROM stock s WHERE s.item_id = i.id AND s.warehouse = ?)
       ORDER BY c.at IS NOT NULL, c.at`,
      wh,
      wh,
    ).filter((r) => !r.last || r.last.slice(0, 10) <= addDays(now, -cycle[classes.get(r.id) ?? "c"]));
  }

  function createCount(who: Actor, raw: unknown) {
    const b = body(raw, ["warehouse", "location", "kind", "items", "category", "note"]);
    const wh = warehouse(b.warehouse);
    const loc = b.location === undefined || b.location === null || b.location === "" ? null : location(wh, b.location);
    const kind = b.kind ?? "full";
    if (kind !== "full" && kind !== "cycle" && kind !== "partial") throw bad("kind is full, cycle or partial.");
    let ids: string[];
    if (kind === "full")
      ids = q<{ id: string }>(
        `SELECT DISTINCT s.item_id AS id FROM stock s JOIN items i ON i.id = s.item_id WHERE i.active = 1 AND s.warehouse = ?${loc ? " AND s.location = ?" : ""}`,
        ...(loc ? [wh, loc] : [wh]),
      ).map((r) => r.id);
    else if (kind === "cycle") ids = dueForCount(wh).map((r) => r.id);
    else {
      const category = optText(b.category, "category", 80);
      if (b.items !== undefined) {
        if (!Array.isArray(b.items) || !b.items.length || b.items.length > 1000) throw bad("items is a list of 1 to 1000 products' ids or SKUs.");
        ids = [...new Set(b.items.map((x, n) => mustItem(x, `items[${n}]`).id))];
      } else if (category) ids = q<{ id: string }>("SELECT id FROM items WHERE category = ? AND active = 1", category).map((r) => r.id);
      else throw bad("A partial count names its items or a category.");
    }
    if (!ids.length) throw bad(kind === "cycle" ? "No product is due for counting there." : "There is nothing to count there.");
    const id = randomUUID();
    const number = (one<{ n: number | null }>("SELECT MAX(number) AS n FROM counts")!.n ?? 0) + 1;
    tx(() => {
      run(
        "INSERT INTO counts (id, number, warehouse, location, kind, state, blind, note, by_name, by_email, at) VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?)",
        id,
        number,
        wh,
        loc,
        kind,
        cfg().counts.blind ? 1 : 0,
        optText(b.note, "note", 500) ?? null,
        who.name,
        who.email,
        iso(),
      );
      for (const item of ids) {
        const rows = q<{ location: string; lot_id: string; qty: number }>(
          `SELECT location, lot_id, qty FROM stock WHERE item_id = ? AND warehouse = ?${loc ? " AND location = ?" : ""}`,
          ...(loc ? [item, wh, loc] : [item, wh]),
        );
        if (!rows.length) rows.push({ location: loc ?? "", lot_id: "", qty: 0 });
        for (const r of rows)
          run("INSERT INTO count_lines (count_id, item_id, location, lot_id, expected) VALUES (?, ?, ?, ?, ?)", id, item, r.location, r.lot_id, r.qty);
      }
    });
    log("info", "audit", { action: "count-started", number, warehouse: wh, kind, items: ids.length, by: who.name });
    return countDetail(mustCount(id), who);
  }

  function getCount(who: Actor, id: string) {
    return countDetail(mustCount(id), who);
  }

  /** What was found of a product in a place: added to the count, or changed; null clears it. */
  function setLine(who: Actor, id: string, raw: unknown) {
    const c = mustCount(id);
    if (c.state !== "open")
      throw conflict(c.state === "submitted" ? "The count is sent for approval; it is changed when it is sent back." : `The count is ${c.state}.`);
    const b = body(raw, ["item", "location", "lot", "expires", "counted", "unit", "add"]);
    const item = mustItem(b.item);
    const loc = c.location ?? location(c.warehouse, b.location);
    if (c.location && b.location && location(c.warehouse, b.location) !== c.location) throw bad(`This count is of ${c.location} only.`);
    const lot = item.tracking === "none" ? lotFor(item, b.lot, undefined, "lot", false) : lotFor(item, b.lot, b.expires, "lot", true);
    const key = [c.id, item.id, loc, lot] as const;
    const line = one<CountLineRow>("SELECT * FROM count_lines WHERE count_id = ? AND item_id = ? AND location = ? AND lot_id = ?", ...key);
    if (b.add !== undefined && typeof b.add !== "boolean") throw bad("add is true to add to what was counted, as a scanner does.");
    tx(() => {
      if (b.counted === null) {
        if (line)
          run("UPDATE count_lines SET counted = NULL, by_name = NULL, at = NULL WHERE count_id = ? AND item_id = ? AND location = ? AND lot_id = ?", ...key);
        return;
      }
      let n = inUnits(item, b.counted, b.unit, "counted", { zero: true });
      if (b.add && line?.counted != null) n += line.counted;
      if (item.tracking === "serial" && n > 1000) throw bad("A serial number is one unit.");
      const expected = stockAt(item.id, c.warehouse, loc, lot);
      if (line)
        run(
          "UPDATE count_lines SET counted = ?, expected = ?, by_name = ?, at = ? WHERE count_id = ? AND item_id = ? AND location = ? AND lot_id = ?",
          n,
          expected,
          who.name,
          iso(),
          ...key,
        );
      else
        run(
          "INSERT INTO count_lines (count_id, item_id, location, lot_id, expected, counted, by_name, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          ...key,
          expected,
          n,
          who.name,
          iso(),
        );
    });
    return countDetail(c, who);
  }

  function submitCount(who: Actor, id: string) {
    const c = mustCount(id);
    if (c.state !== "open") throw conflict(`The count is ${c.state}.`);
    if (!one("SELECT 1 FROM count_lines WHERE count_id = ? AND counted IS NOT NULL", c.id)) throw bad("Nothing is counted yet.");
    run("UPDATE counts SET state = 'submitted', submitted_by = ?, submitted_email = ?, submitted_at = ? WHERE id = ?", who.name, who.email, iso(), c.id);
    log("info", "audit", { action: "count-submitted", number: c.number, by: who.name });
    return countDetail(mustCount(c.id), who);
  }

  function decideCount(who: Actor, id: string, raw: unknown, approve: boolean) {
    const b = body(raw ?? {}, ["comment"]);
    const comment = optText(b.comment, "comment", 500) ?? null;
    const c = mustCount(id);
    if (!canApprove(who)) throw forbidden("Counts are approved by editors and the approvers in the file.");
    if (c.state !== "submitted") throw conflict(`The count is ${c.state}, not waiting for approval.`);
    if (mine(who, c.submitted_email)) throw forbidden("Nobody approves the count they sent.");
    if (!approve && !comment) throw bad("comment says what to count again.");
    const batch = randomUUID();
    tx(() => {
      if (approve) {
        for (const l of q<CountLineRow>("SELECT * FROM count_lines WHERE count_id = ? AND counted IS NOT NULL", c.id)) {
          const diff = l.counted! - l.expected;
          const item = itemById(l.item_id)!;
          if (diff) {
            const place = { wh: c.warehouse, loc: l.location };
            write({
              type: "count",
              item,
              lot: l.lot_id,
              from: diff < 0 ? place : null,
              to: diff > 0 ? place : null,
              qty: Math.abs(diff),
              reason: `Count ${c.number}`,
              reference: `count-${c.number}`,
              source: "count",
              by: { ...who, name: l.by_name ?? c.by_name },
              date: today(),
              batch,
            });
          }
          run(
            "INSERT INTO counted (item_id, warehouse, at) VALUES (?, ?, ?) ON CONFLICT (item_id, warehouse) DO UPDATE SET at = excluded.at",
            l.item_id,
            c.warehouse,
            iso(),
          );
        }
        run("UPDATE counts SET state = 'approved', decided_by = ?, decided_at = ?, comment = ?, batch = ? WHERE id = ?", who.name, iso(), comment, batch, c.id);
      } else
        run(
          "UPDATE counts SET state = 'open', decided_by = ?, decided_at = ?, comment = ?, submitted_by = NULL, submitted_email = NULL, submitted_at = NULL WHERE id = ?",
          who.name,
          iso(),
          comment,
          c.id,
        );
    });
    count(counters.decisions, approve ? "approved" : "returned");
    log("info", "audit", { action: approve ? "count-approved" : "count-returned", number: c.number, by: who.name });
    return countDetail(mustCount(c.id), who);
  }

  function cancelCount(who: Actor, id: string) {
    const c = mustCount(id);
    if (c.state !== "open" && c.state !== "submitted") throw conflict(`The count is ${c.state}.`);
    if (!isEditor(who) && !mine(who, c.by_email)) throw forbidden("A count is cancelled by who started it, or an editor.");
    run("UPDATE counts SET state = 'cancelled', decided_by = ?, decided_at = ? WHERE id = ?", who.name, iso(), c.id);
    log("info", "audit", { action: "count-cancelled", number: c.number, by: who.name });
  }

  // ------------------------------------------------------------------ Invoices and Purchasing

  /** Keeps a line that cannot be applied yet, with why, to try again until it can. */
  function miss(
    ext: string,
    source: "invoices" | "purchasing",
    o: { code: string | null; quantity: number; unit: string; reference: string; date: string },
    reason: string,
    data: unknown,
  ) {
    run(
      `INSERT INTO unmatched (external_id, source, code, quantity, unit, reference, date, reason, data, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (external_id) DO UPDATE SET reason = excluded.reason`,
      ext,
      source,
      o.code,
      o.quantity,
      o.unit,
      o.reference,
      o.date,
      reason,
      JSON.stringify(data),
      iso(),
    );
  }
  const done = (ext: string) => !!one("SELECT 1 FROM moves WHERE external_id = ? LIMIT 1", ext);

  // Units as people write them on an order: pcs, adet, kg, kutu.
  const UNIT_WORDS: Record<string, string> = {
    pcs: "C62",
    pc: "C62",
    piece: "C62",
    pieces: "C62",
    ea: "C62",
    each: "C62",
    adet: "C62",
    ad: "C62",
    stk: "C62",
    stück: "C62",
    kg: "KGM",
    kilo: "KGM",
    l: "LTR",
    lt: "LTR",
    litre: "LTR",
    liter: "LTR",
    m: "MTR",
    metre: "MTR",
    meter: "MTR",
    m2: "MTK",
    "m²": "MTK",
    box: "BX",
    kutu: "BX",
    koli: "BX",
    karton: "BX",
    set: "SET",
    takım: "SET",
    pair: "PR",
    çift: "PR",
    paar: "PR",
  };
  /** The thousandths of a product's unit in one of a unit as written: its own code or name, a word for it, or a pack. */
  function factorOf(item: ItemRow, written: string): number | null {
    const w = written.trim();
    const lower = w.toLocaleLowerCase("tr");
    const code = cfg().units.find((u) => u.code === w || u.name.toLocaleLowerCase("tr") === lower)?.code ?? UNIT_WORDS[lower] ?? w.toUpperCase();
    if (code === item.unit) return 1000;
    return packsOf(item.id).find((p) => p.unit === code)?.factor ?? null;
  }

  /** A line Invoices issued or took back: a sale out of the file's warehouse, or a return into it, once by its seq. */
  function applySold(l: SoldLine, by: Actor) {
    const c = cfg();
    const ext = `invoices-${l.seq}`;
    if (done(ext)) return run("DELETE FROM unmatched WHERE external_id = ?", ext);
    const keep = (reason: string) => miss(ext, "invoices", { code: l.code, quantity: l.quantity, unit: l.unit, reference: l.number, date: l.date }, reason, l);
    const item = one<ItemRow>("SELECT * FROM items WHERE sku = ?", l.code);
    if (!item) return keep(`No product has the SKU ${l.code}.`);
    const factor = factorOf(item, l.unit);
    if (!factor) return keep(`${item.sku} is counted in ${item.unit}, and the invoice's line is in ${l.unit}.`);
    const qty = Math.round(Math.abs(l.quantity) * factor);
    if (!qty) return run("DELETE FROM unmatched WHERE external_id = ?", ext);
    const wh = c.invoices?.warehouse ?? c.warehouses[0]!.id;
    const batch = randomUUID();
    tx(() => {
      if (l.quantity < 0)
        for (const p of pick(item, wh, null, null, qty, true))
          write({
            type: "sale",
            item,
            lot: p.lot,
            from: { wh, loc: p.loc },
            to: null,
            qty: p.qty,
            reference: l.number,
            source: "invoices",
            externalId: ext,
            by,
            date: l.date,
            batch,
          });
      else
        write({
          type: "return",
          item,
          lot: "",
          from: null,
          to: { wh, loc: "" },
          qty,
          reference: l.number,
          source: "invoices",
          externalId: ext,
          by,
          date: l.date,
          batch,
        });
      run("DELETE FROM unmatched WHERE external_id = ?", ext);
    });
  }

  /**
   * A line Purchasing received: into the file's warehouse at the price paid (in TRY; another currency is valued at the
   * product's cost), once by its seq. A product tracked by lot takes Purchasing's receipt number as its lot, and one
   * tracked by serial number the serials it gives; one whose lots expire waits, as Purchasing does not know the date.
   */
  function applyReceived(l: ReceivedLine, by: Actor) {
    const c = cfg();
    const ext = `purchasing-${l.seq}`;
    if (done(ext)) return run("DELETE FROM unmatched WHERE external_id = ?", ext);
    const keep = (reason: string) =>
      miss(ext, "purchasing", { code: l.sku, quantity: l.quantity / 1000, unit: l.unit, reference: l.order, date: l.receivedOn }, reason, l);
    if (!l.sku) return keep(`The order line "${l.description}" names no SKU.`);
    const item = one<ItemRow>("SELECT * FROM items WHERE sku = ?", l.sku);
    if (!item) return keep(`No product has the SKU ${l.sku}.`);
    if (!item.active) return keep(`${item.sku} is archived.`);
    const factor = factorOf(item, l.unit);
    if (!factor) return keep(`${item.sku} is counted in ${item.unit}, and the order's line is in ${l.unit}.`);
    const qty = Math.round((l.quantity * factor) / 1000);
    const step = 10 ** (3 - decimalsOf(item));
    if (!qty || qty % step) return keep(`${l.quantity / 1000} ${l.unit} is not a whole quantity of ${item.unit}.`);
    if (item.tracking === "serial" && l.serials.length * 1000 !== qty)
      return keep(`${item.sku} needs a serial number for each unit; Purchasing gave ${l.serials.length}.`);
    if (item.tracking === "lot" && item.expires) return keep(`${item.sku}'s lots expire: receive it by hand with the lot's date.`);
    const p = c.purchasing ?? { warehouse: c.warehouses[0]!.id, location: null };
    const cost = l.currency === "TRY" ? Math.round((l.unitPrice * 1000) / factor) : undefined;
    const batch = randomUUID();
    try {
      tx(() => {
        const line = inLine(
          {
            item: item.id,
            quantity: units(qty),
            location: p.location ?? undefined,
            unitCost: cost,
            ...(item.tracking === "serial" ? { serials: l.serials } : item.tracking === "lot" ? { lot: l.receipt } : {}),
          },
          "",
          p.warehouse,
        );
        run(
          "INSERT INTO receipts (id, external_id, warehouse, reference, supplier, date, source, by_name, at) VALUES (?, ?, ?, ?, ?, ?, 'purchasing', ?, ?)",
          batch,
          ext,
          p.warehouse,
          l.order,
          l.supplier,
          l.receivedOn,
          by.name,
          iso(),
        );
        receiveLines(by, [line], {
          reference: l.order,
          partner: l.supplier,
          note: l.receipt,
          source: "purchasing",
          date: l.receivedOn,
          batch,
          externalId: ext,
        });
        run("DELETE FROM unmatched WHERE external_id = ?", ext);
      });
    } catch (err) {
      if (!(err instanceof InventoryError)) throw err;
      keep(err.message);
    }
  }

  /** What could not be applied before may be now: a product added, a pack given. */
  function retryUnmatched() {
    for (const u of q<{ source: string; data: string }>("SELECT source, data FROM unmatched ORDER BY date, external_id")) {
      const by: Actor = { id: u.source, name: u.source === "invoices" ? "Invoices" : "Purchasing", role: "editor", email: null };
      if (u.source === "invoices") applySold(JSON.parse(u.data) as SoldLine, by);
      else applyReceived(JSON.parse(u.data) as ReceivedLine, by);
    }
  }

  async function syncInvoices() {
    if (!invoices || !config?.invoices) return;
    const by: Actor = { id: "invoices", name: "Invoices", role: "editor", email: null };
    try {
      if (config.invoices.catalog)
        for (const p of await invoices.catalog()) {
          if (one("SELECT 1 FROM items WHERE sku = ?", p.code)) continue;
          if (!config.units.some((u) => u.code === p.unit)) continue;
          insertItem(by, { sku: p.code, name: p.name, unit: p.unit }, "invoices");
        }
      let after = Number(getState("invoices.after") ?? 0);
      for (let page = 0; page < 20; page++) {
        const { lines, next } = await invoices.stockMovements(after, 500);
        for (const l of lines) applySold(l, by);
        if (next > after) setState("invoices.after", String((after = next)));
        if (lines.length < 500) break;
      }
      Object.assign(links.invoices, { okAt: iso(), error: null });
      count(counters.syncs, "invoices:ok");
    } catch (err) {
      Object.assign(links.invoices, { errorAt: iso(), error: err instanceof Error ? err.message : String(err) });
      count(counters.syncs, "invoices:failed");
      log("warn", "reading Invoices failed", { error: links.invoices.error });
    }
  }

  async function syncPurchasing() {
    if (!purchasing || !config?.purchasing) return;
    const by: Actor = { id: "purchasing", name: "Purchasing", role: "editor", email: null };
    try {
      let after = Number(getState("purchasing.after") ?? 0);
      for (let page = 0; page < 20; page++) {
        const { lines, next } = await purchasing.received(after, 500);
        for (const l of lines) applyReceived(l, by);
        if (next > after) setState("purchasing.after", String((after = next)));
        if (lines.length < 500) break;
      }
      Object.assign(links.purchasing, { okAt: iso(), error: null });
      count(counters.syncs, "purchasing:ok");
    } catch (err) {
      Object.assign(links.purchasing, { errorAt: iso(), error: err instanceof Error ? err.message : String(err) });
      count(counters.syncs, "purchasing:failed");
      log("warn", "reading Purchasing failed", { error: links.purchasing.error });
    }
  }

  // ------------------------------------------------------------------ the caller, the summary, the background

  function me(who: Actor) {
    const c = cfg();
    return {
      member: { id: who.id, name: who.name, email: who.email, role: who.role },
      canApprove: canApprove(who),
      warehouses: c.warehouses,
      units: c.units,
      reasons: c.reasons,
      valuation: c.valuation,
      negativeStock: c.negativeStock,
      blindCounts: c.counts.blind,
      adjustmentsOver: c.approvals.adjustmentsOver === null ? null : money(who, c.approvals.adjustmentsOver),
      today: today(),
    };
  }

  function summary(who: Actor) {
    const items = listItems(who, new URLSearchParams());
    const warn = addDays(today(), cfg().expiryWarnDays);
    const approver = canApprove(who);
    return {
      products: items.length,
      low: items.filter((i) => i.level === "low").length,
      out: items.filter((i) => i.level === "out" && (i.min !== null || one("SELECT 1 FROM moves WHERE item_id = ? LIMIT 1", i.id))).length,
      reorder: reorder(who, new URLSearchParams()).items.length,
      toApprove: approver
        ? q<{ by_email: string | null }>("SELECT by_email FROM adjustments WHERE state = 'pending'").filter((a) => !mine(who, a.by_email)).length +
          q<{ submitted_email: string | null }>("SELECT submitted_email FROM counts WHERE state = 'submitted'").filter((c) => !mine(who, c.submitted_email))
            .length
        : 0,
      openCounts: one<{ n: number }>("SELECT COUNT(*) AS n FROM counts WHERE state = 'open'")!.n,
      expiring: one<{ n: number }>(
        "SELECT COUNT(DISTINCT l.id) AS n FROM lots l JOIN stock s ON s.lot_id = l.id WHERE s.qty > 0 AND l.expires IS NOT NULL AND l.expires <= ?",
        warn,
      )!.n,
      unmatched: one<{ n: number }>("SELECT COUNT(*) AS n FROM unmatched")!.n,
      value: money(who, one<{ v: number | null }>("SELECT SUM(value) AS v FROM valuation WHERE qty > 0")!.v ?? 0),
    };
  }

  let ticking = false;
  async function tick() {
    if (ticking || !config) return;
    ticking = true;
    try {
      const now = clock();
      if (invoices && config.invoices && now - lastSync.invoices >= config.invoices.everyMinutes * MINUTE) {
        lastSync.invoices = now;
        await syncInvoices();
      }
      if (purchasing && config.purchasing && now - lastSync.purchasing >= config.purchasing.everyMinutes * MINUTE) {
        lastSync.purchasing = now;
        await syncPurchasing();
      }
      retryUnmatched();
    } catch (err) {
      log("error", "background work failed", { error: String(err) });
    } finally {
      ticking = false;
    }
  }

  function integrations() {
    const c = config;
    const unmatched = (source: string) =>
      q<{ external_id: string; code: string | null; quantity: number; unit: string; reference: string | null; date: string; reason: string }>(
        "SELECT * FROM unmatched WHERE source = ? ORDER BY date DESC LIMIT 50",
        source,
      ).map((u) => ({ id: u.external_id, code: u.code, quantity: u.quantity, unit: u.unit, reference: u.reference, date: u.date, reason: u.reason }));
    return {
      invoices: {
        configured: !!c?.invoices,
        ...links.invoices,
        url: c?.invoices?.url ?? null,
        warehouse: c?.invoices?.warehouse ?? null,
        catalog: c?.invoices?.catalog ?? null,
        after: Number(getState("invoices.after") ?? 0),
        sales: one<{ n: number }>("SELECT COUNT(DISTINCT external_id) AS n FROM moves WHERE source = 'invoices'")!.n,
        unmatched: unmatched("invoices"),
      },
      purchasing: {
        configured: !!c?.purchasing,
        ...links.purchasing,
        url: c?.purchasing?.url ?? null,
        warehouse: c?.purchasing?.warehouse ?? null,
        after: Number(getState("purchasing.after") ?? 0),
        receipts: one<{ n: number }>("SELECT COUNT(*) AS n FROM receipts WHERE source = 'purchasing'")!.n,
        last: one<{ at: string | null }>("SELECT MAX(at) AS at FROM receipts WHERE source = 'purchasing'")!.at,
        unmatched: unmatched("purchasing"),
      },
    };
  }

  function gauges() {
    const levels = { ok: 0, low: 0, out: 0 };
    if (config) for (const i of listItems({ id: "metrics", name: "metrics", role: "viewer", email: null }, new URLSearchParams())) levels[i.level]++;
    const counts: Record<string, number> = {};
    for (const r of q<{ state: string; n: number }>("SELECT state, COUNT(*) AS n FROM counts GROUP BY state")) counts[r.state] = r.n;
    return {
      levels,
      value: one<{ v: number | null }>("SELECT SUM(value) AS v FROM valuation WHERE qty > 0")!.v ?? 0,
      counts,
      pendingAdjustments: one<{ n: number }>("SELECT COUNT(*) AS n FROM adjustments WHERE state = 'pending'")!.n,
      unmatched: one<{ n: number }>("SELECT COUNT(*) AS n FROM unmatched")!.n,
      links: Object.fromEntries((["invoices", "purchasing"] as const).filter((k) => config?.[k]).map((k) => [k, links[k].error ? 0 : 1])) as Record<
        string,
        number
      >,
      counters,
    };
  }

  return {
    store,
    config: () => config,
    cfg,
    today,
    setConfig,
    settings,
    canApprove,
    isViewer,
    money,
    unitOf,
    decimalsOf,
    warehouse,
    location,
    mustItem,
    itemById,
    itemOut,
    itemRef,
    unitCost,
    onHand,
    insertItem,
    receiveLines,
    inLine,
    abc,
    dueForCount,
    listItems,
    getItem,
    createItem,
    updateItem,
    removeItem,
    lookup,
    listMoves,
    getMove,
    createMove,
    createReceipt,
    receipt: (who: Actor, id: string) => {
      if (!one("SELECT 1 FROM receipts WHERE id = ?", id)) throw notFound("The receipt");
      return receiptOut(id, who);
    },
    reverse,
    listAdjustments,
    decideAdjustment,
    reorder,
    stock,
    listCounts,
    createCount,
    getCount,
    setLine,
    submitCount,
    decideCount,
    cancelCount,
    syncInvoices,
    syncPurchasing,
    retryUnmatched,
    me,
    summary,
    tick,
    integrations,
    gauges,
  };
}
export type Inventory = ReturnType<typeof createInventory>;
