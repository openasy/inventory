// Reports over the stock and the ledger: its value, slow stock, lots that expire, the ABC classes and what came in and
// went out; the CSV export of the stock and the movements; and the import of products and opening stock from CSV.
import { createHash, randomUUID } from "node:crypto";
import { csvText, parseCsv, parseDay } from "./csv.ts";
import type { Inventory, ItemRow, MoveRow } from "./inventory.ts";
import { log } from "./log.ts";
import { addDays, bad, body, conflict, day, InventoryError, text, units, valueOf, type Actor } from "./store.ts";

/** "1.234,5", "1,234.5", "12,5" or "12" as a number; null when it is none of these. */
export function parseNumber(raw: string): number | null {
  let s = raw.trim().replace(/\s/g, "");
  if (!s) return null;
  const neg = s.startsWith("-");
  if (neg) s = s.slice(1);
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  if (lastComma > lastDot) s = s.replace(/\./g, "").replace(",", ".");
  else if (lastDot > lastComma && lastComma >= 0) s = s.replace(/,/g, "");
  else if (lastDot >= 0 && s.split(".").length > 2) s = s.replace(/\./g, "");
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  return (neg ? -1 : 1) * Number(s);
}

// The columns of an import, by their headers in English, Turkish or German.
const HEADERS: Record<string, string[]> = {
  sku: ["sku", "code", "stock code", "stok kodu", "kod", "artikelnummer", "artikel-nr", "art.-nr."],
  name: ["name", "product", "ürün", "ürün adı", "ad", "bezeichnung", "artikel", "produkt"],
  unit: ["unit", "birim", "einheit"],
  category: ["category", "kategori", "kategorie"],
  barcode: ["barcode", "ean", "gtin", "barkod", "strichcode"],
  cost: ["cost", "unit cost", "maliyet", "birim maliyet", "kosten", "einstandspreis"],
  min: ["min", "minimum", "reorder point", "asgari", "mindestbestand"],
  max: ["max", "maximum", "azami", "höchstbestand"],
  tracking: ["tracking", "takip", "verfolgung"],
  warehouse: ["warehouse", "depo", "lager"],
  location: ["location", "bin", "raf", "konum", "lagerplatz"],
  quantity: ["quantity", "qty", "stock", "on hand", "miktar", "stok", "menge", "bestand"],
  lot: ["lot", "batch", "serial", "parti", "seri no", "charge", "seriennummer"],
  expires: ["expires", "expiry", "son kullanma", "skt", "mhd", "verfallsdatum"],
};

export function createReports(x: Inventory) {
  const { q, one, run, tx, iso } = x.store;

  const lotRef = (id: string | null) => {
    const l = id ? one<{ id: string; code: string; expires: string | null }>("SELECT id, code, expires FROM lots WHERE id = ?", id) : undefined;
    return l ? { id: l.id, code: l.code, expires: l.expires } : null;
  };

  /** The stock's value now, by warehouse, category or product. Viewers and up. */
  function value(p: URLSearchParams) {
    const by = p.get("by") ?? "warehouse";
    if (!["warehouse", "category", "item"].includes(by)) throw bad("by is warehouse, category or item.");
    const wh = p.get("warehouse") ? x.warehouse(p.get("warehouse")) : null;
    const rows = new Map<string, { id: string; label: string; quantity: number | null; value: number; items: Set<string> }>();
    for (const s of q<{ item_id: string; warehouse: string; qty: number }>(
      `SELECT item_id, warehouse, SUM(qty) AS qty FROM stock ${wh ? "WHERE warehouse = ?" : ""} GROUP BY item_id, warehouse`,
      ...(wh ? [wh] : []),
    )) {
      if (s.qty <= 0) continue;
      const item = x.itemById(s.item_id)!;
      const key = by === "warehouse" ? s.warehouse : by === "category" ? (item.category ?? "") : item.id;
      const label =
        by === "warehouse"
          ? (x.cfg().warehouses.find((w) => w.id === s.warehouse)?.name ?? s.warehouse)
          : by === "category"
            ? (item.category ?? "")
            : item.name;
      const r = rows.get(key) ?? { id: key, label, quantity: by === "item" ? 0 : null, value: 0, items: new Set<string>() };
      r.value += valueOf(s.qty, x.unitCost(item));
      if (r.quantity !== null) r.quantity += s.qty;
      r.items.add(item.id);
      rows.set(key, r);
    }
    const list = [...rows.values()]
      .sort((a, b) => b.value - a.value)
      .map((r) => ({ id: r.id, label: r.label, quantity: r.quantity === null ? null : units(r.quantity), value: r.value, items: r.items.size }));
    return { by, valuation: x.cfg().valuation, total: list.reduce((n, r) => n + r.value, 0), rows: list };
  }

  /** Products with stock and nothing out (sold or issued) for `days`, the file's slow_after by default. */
  function slow(who: Actor, p: URLSearchParams) {
    const days = p.get("days") ? Number(p.get("days")) : x.cfg().slowAfterDays;
    if (!Number.isInteger(days) || days < 1 || days > 3650) throw bad("days is 1 to 3650.");
    const since = addDays(x.today(), -days);
    const items = q<ItemRow & { last_out: string | null; last_in: string | null }>(
      `SELECT i.*, (SELECT MAX(date) FROM moves m WHERE m.item_id = i.id AND m.type IN ('issue', 'sale') AND m.reverses IS NULL) AS last_out,
              (SELECT MAX(date) FROM moves m WHERE m.item_id = i.id AND m.type = 'receipt' AND m.reverses IS NULL) AS last_in
       FROM items i WHERE i.active = 1 AND (SELECT SUM(qty) FROM stock s WHERE s.item_id = i.id) > 0`,
    )
      .filter((i) => !i.last_out || i.last_out < since)
      .map((i) => {
        const n = x.onHand(i.id);
        return { item: x.itemRef(i), onHand: units(n), value: x.money(who, valueOf(n, x.unitCost(i))), lastOut: i.last_out, lastIn: i.last_in };
      })
      .sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
    return { days, items };
  }

  /** Lots with stock that expire within `days` (the file's warn_before by default), and those expired already. */
  function expiring(who: Actor, p: URLSearchParams) {
    const days = p.get("days") ? Number(p.get("days")) : x.cfg().expiryWarnDays;
    if (!Number.isInteger(days) || days < 0 || days > 3650) throw bad("days is 0 to 3650.");
    const until = addDays(x.today(), days);
    const lots = q<{ item_id: string; lot_id: string; warehouse: string; location: string; qty: number; expires: string }>(
      `SELECT s.item_id, s.lot_id, s.warehouse, s.location, s.qty, l.expires FROM stock s JOIN lots l ON l.id = s.lot_id
       WHERE s.qty > 0 AND l.expires IS NOT NULL AND l.expires <= ? ORDER BY l.expires, s.warehouse, s.location`,
      until,
    ).map((r) => {
      const item = x.itemById(r.item_id)!;
      return {
        item: x.itemRef(item),
        lot: lotRef(r.lot_id)!,
        warehouse: r.warehouse,
        location: r.location || null,
        quantity: units(r.qty),
        value: x.money(who, valueOf(r.qty, x.unitCost(item))),
        expired: r.expires < x.today(),
      };
    });
    return { days, lots };
  }

  /** Each product's class by what went out in the last year, and when it is next due for counting. */
  function abc(who: Actor) {
    const classes = x.abc();
    const since = addDays(x.today(), -365);
    const out = new Map(
      q<{ item_id: string; v: number }>(
        "SELECT item_id, SUM(value) AS v FROM moves WHERE type IN ('issue', 'sale') AND reverses IS NULL AND date >= ? GROUP BY item_id",
        since,
      ).map((r) => [r.item_id, r.v]),
    );
    const total = [...out.values()].reduce((n, v) => n + Math.max(0, v), 0);
    const cycle = x.cfg().counts.cycle;
    const items = q<ItemRow>("SELECT * FROM items WHERE active = 1").map((i) => {
      const k = classes.get(i.id) ?? "c";
      const last = one<{ at: string | null }>("SELECT MAX(at) AS at FROM counted WHERE item_id = ?", i.id)!.at;
      return {
        item: x.itemRef(i),
        class: k,
        outValue: x.money(who, out.get(i.id) ?? 0),
        share: total ? Math.round(((out.get(i.id) ?? 0) / total) * 1000) / 10 : 0,
        onHand: units(x.onHand(i.id)),
        lastCounted: last,
        nextCount: last ? addDays(last.slice(0, 10), cycle[k]) : null,
      };
    });
    items.sort((a, b) => (b.outValue ?? 0) - (a.outValue ?? 0) || a.item.name.localeCompare(b.item.name));
    const n = (k: string) => items.filter((i) => i.class === k).length;
    return { cycle, classes: { a: n("a"), b: n("b"), c: n("c") }, items };
  }

  /** What came in and went out of each product between two days. */
  function flow(who: Actor, p: URLSearchParams) {
    const to = p.get("to") ? day(p.get("to"), "to") : x.today();
    const from = p.get("from") ? day(p.get("from"), "from") : `${to.slice(0, 7)}-01`;
    if (from > to) throw bad("from is on or before to.");
    const rows = new Map<string, { in: number; out: number; inValue: number; outValue: number }>();
    for (const m of q<MoveRow>("SELECT * FROM moves WHERE date >= ? AND date <= ? AND type != 'transfer'", from, to)) {
      const r = rows.get(m.item_id) ?? { in: 0, out: 0, inValue: 0, outValue: 0 };
      if (m.to_wh) ((r.in += m.qty), (r.inValue += m.value));
      else ((r.out += m.qty), (r.outValue += m.value));
      rows.set(m.item_id, r);
    }
    const byType = q<{ type: string; n: number; v: number }>(
      "SELECT type, COUNT(*) AS n, SUM(value) AS v FROM moves WHERE date >= ? AND date <= ? GROUP BY type",
      from,
      to,
    ).map((r) => ({ type: r.type, moves: r.n, value: x.money(who, r.v) }));
    return {
      from,
      to,
      types: byType,
      items: [...rows]
        .map(([id, r]) => ({
          item: x.itemRef(x.itemById(id)!),
          in: units(r.in),
          out: units(r.out),
          inValue: x.money(who, r.inValue),
          outValue: x.money(who, r.outValue),
        }))
        .sort((a, b) => (b.outValue ?? 0) - (a.outValue ?? 0) || b.out - a.out),
    };
  }

  // ------------------------------------------------------------------ CSV out

  const decimal = (n: number) => {
    const s = String(Math.round(n * 1000) / 1000);
    return x.cfg().exports.decimal === "," ? s.replace(".", ",") : s;
  };
  const lira = (kurus: number) => decimal(kurus / 100);

  function exportStock(who: Actor) {
    const c = x.cfg();
    const rows: Array<Array<string | number | null>> = [
      ["sku", "name", "category", "unit", "warehouse", "location", "lot", "expires", "quantity", "unit_cost", "value"],
    ];
    for (const s of q<{ item_id: string; warehouse: string; location: string; lot_id: string; qty: number }>(
      "SELECT s.* FROM stock s JOIN items i ON i.id = s.item_id ORDER BY i.sku, s.warehouse, s.location",
    )) {
      const i = x.itemById(s.item_id)!;
      const lot = lotRef(s.lot_id || null);
      const cost = x.unitCost(i);
      rows.push([
        i.sku,
        i.name,
        i.category,
        i.unit,
        s.warehouse,
        s.location || null,
        lot?.code ?? null,
        lot?.expires ?? null,
        decimal(units(s.qty)),
        lira(cost),
        lira(valueOf(s.qty, cost)),
      ]);
    }
    log("info", "audit", { action: "exported", what: "stock", by: who.name });
    return { filename: `stock-${x.today()}.csv`, text: csvText(rows, c.exports.separator) };
  }

  function exportMoves(who: Actor, p: URLSearchParams) {
    const to = p.get("to") ? day(p.get("to"), "to") : x.today();
    const from = p.get("from") ? day(p.get("from"), "from") : `${to.slice(0, 7)}-01`;
    if (from > to) throw bad("from is on or before to.");
    const rows: Array<Array<string | number | null>> = [
      ["date", "type", "sku", "name", "lot", "from", "to", "quantity", "unit", "value", "reason", "reference", "partner", "source", "by", "reverses"],
    ];
    for (const m of q<MoveRow>("SELECT * FROM moves WHERE date >= ? AND date <= ? ORDER BY seq", from, to)) {
      const i = x.itemById(m.item_id)!;
      const place = (wh: string | null, loc: string | null) => (wh ? (loc ? `${wh}/${loc}` : wh) : null);
      rows.push([
        m.date,
        m.type,
        i.sku,
        i.name,
        lotRef(m.lot_id)?.code ?? null,
        place(m.from_wh, m.from_loc),
        place(m.to_wh, m.to_loc),
        decimal(units(m.qty)),
        i.unit,
        lira(m.value),
        m.reason,
        m.reference,
        m.partner,
        m.source,
        m.by_name,
        m.reverses,
      ]);
    }
    log("info", "audit", { action: "exported", what: "moves", from, to, by: who.name });
    return { filename: `movements-${from}-to-${to}.csv`, text: csvText(rows, x.cfg().exports.separator) };
  }

  // ------------------------------------------------------------------ CSV in

  /**
   * Products and opening stock from a spreadsheet: a row adds the product when its SKU is new (or changes the fields
   * given when it is not), and receives its quantity into the warehouse, location and lot named. A row taken before
   * (the same product, place, lot, quantity and cost) is skipped, so the same file imported twice adds nothing.
   */
  function importCsv(who: Actor, raw: unknown) {
    const b = body(raw, ["csv", "filename", "dryRun"]);
    const csv = text(b.csv, "csv", 8 * 1024 * 1024);
    const filename = typeof b.filename === "string" ? b.filename.slice(0, 200) : null;
    const dry = b.dryRun === true;
    const rows = parseCsv(csv);
    if (rows.length < 2) throw bad("The file has a header row and at least one row of products.");
    const header = rows[0]!.map((h) => h.trim().toLocaleLowerCase("tr"));
    const col: Record<string, number> = {};
    for (const [k, names] of Object.entries(HEADERS)) {
      const at = header.findIndex((h) => names.includes(h));
      if (at >= 0) col[k] = at;
    }
    if (col.sku === undefined) throw bad("No column is the SKU: name it sku, stok kodu or Artikelnummer.");
    const get = (r: string[], k: string) => (col[k] === undefined ? "" : (r[col[k]!] ?? "").trim());
    const problems: Array<{ line: number; error: string }> = [];
    let added = 0;
    let changed = 0;
    let stocked = 0;
    let duplicates = 0;
    const batch = randomUUID();
    const work = () => {
      rows.slice(1).forEach((r, n) => {
        const line = n + 2;
        try {
          const sku = get(r, "sku");
          if (!sku) throw bad("sku is empty.");
          const fields: Record<string, unknown> = {};
          const set = (k: string, v: unknown) => {
            if (v !== "" && v !== null && v !== undefined) fields[k] = v;
          };
          set("name", get(r, "name"));
          set("unit", get(r, "unit").toUpperCase());
          set("category", get(r, "category"));
          set("barcode", get(r, "barcode"));
          const tracking = get(r, "tracking").toLowerCase();
          if (tracking)
            set(
              "tracking",
              ["lot", "parti", "charge", "batch"].includes(tracking) ? "lot" : ["serial", "seri", "serie"].includes(tracking) ? "serial" : "none",
            );
          for (const k of ["min", "max"]) {
            const v = get(r, k);
            if (v) {
              const num = parseNumber(v);
              if (num === null) throw bad(`${k}: ${v} is not a number.`);
              fields[k] = num;
            }
          }
          const costRaw = get(r, "cost");
          if (costRaw) {
            const c = parseNumber(costRaw.replace(/TL|TRY|₺/gi, ""));
            if (c === null || c < 0) throw bad(`cost: ${costRaw} is not an amount.`);
            fields.cost = Math.round(c * 100);
          }
          let item = one<ItemRow>("SELECT * FROM items WHERE sku = ?", sku);
          if (!item) {
            if (!fields.name) throw bad(`${sku} is a new product: it needs a name.`);
            if (fields.tracking === "lot" && get(r, "expires")) fields.expires = true;
            item = x.insertItem(who, { sku, ...fields }, "import");
            added++;
          } else if (Object.keys(fields).length) {
            const { tracking: _t, unit: _u, ...rest } = fields;
            if (Object.keys(rest).length) {
              x.updateItem(who, item.id, rest);
              changed++;
            }
            item = x.itemById(item.id)!;
          }
          const qRaw = get(r, "quantity");
          if (!qRaw) return;
          const qty = parseNumber(qRaw);
          if (qty === null || qty < 0) throw bad(`quantity: ${qRaw} is not a quantity.`);
          if (!qty) return;
          const expires = get(r, "expires");
          const exp = expires ? parseDay(expires) : null;
          if (expires && !exp) throw bad(`expires: ${expires} is not a day.`);
          const wh = x.warehouse(get(r, "warehouse") || undefined);
          const key = createHash("sha256")
            .update([item.sku, wh, get(r, "location"), get(r, "lot"), qty, fields.cost ?? ""].join("\u0000"))
            .digest("hex")
            .slice(0, 32);
          if (one("SELECT 1 FROM moves WHERE external_id = ? LIMIT 1", `import-${key}`)) {
            duplicates++;
            return;
          }
          const lot = get(r, "lot");
          const l = x.inLine(
            {
              item: item.id,
              quantity: qty,
              location: get(r, "location") || undefined,
              unitCost: fields.cost,
              ...(item.tracking === "serial" ? { serials: lot ? lot.split(/[,|]/).map((s) => s.trim()) : undefined } : { lot: lot || undefined }),
              expires: exp ?? undefined,
            },
            `line ${line}`,
            wh,
          );
          x.receiveLines(who, [l], {
            reference: filename ? `Import ${filename}` : "Import",
            partner: null,
            note: "Opening stock",
            source: "import",
            date: x.today(),
            batch,
            externalId: `import-${key}`,
          });
          stocked++;
        } catch (err) {
          if (!(err instanceof InventoryError)) throw err;
          problems.push({ line, error: err.message });
        }
      });
      if (dry) throw new DryRun();
    };
    try {
      tx(work);
    } catch (err) {
      if (!(err instanceof DryRun)) throw err;
    }
    if (!dry && !added && !changed && !stocked && problems.length && !duplicates)
      throw conflict(`Nothing could be imported: ${problems[0]!.error} (line ${problems[0]!.line})`);
    if (!dry) {
      run(
        "INSERT INTO imports (id, filename, by_name, at, added, changed, stocked, skipped) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        batch,
        filename,
        who.name,
        iso(),
        added,
        changed,
        stocked,
        problems.length,
      );
      log("info", "audit", { action: "imported", filename, added, changed, stocked, duplicates, skipped: problems.length, by: who.name });
    }
    return { dryRun: dry, added, changed, stocked, duplicates, skipped: problems.length, problems: problems.slice(0, 50) };
  }

  const listImports = () =>
    q<{ id: string; filename: string | null; by_name: string; at: string; added: number; changed: number; stocked: number; skipped: number }>(
      "SELECT * FROM imports ORDER BY at DESC LIMIT 20",
    ).map((r) => ({ id: r.id, filename: r.filename, by: r.by_name, at: r.at, added: r.added, changed: r.changed, stocked: r.stocked, skipped: r.skipped }));

  return { value, slow, expiring, abc, flow, exportStock, exportMoves, importCsv, listImports };
}

class DryRun extends Error {}

export type Reports = ReturnType<typeof createReports>;
