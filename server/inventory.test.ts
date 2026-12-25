import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "./config.ts";
import { catalogItem, receivedLine, soldLine } from "./fakes.ts";
import { gtinValid } from "./inventory.ts";
import { ALI, DENIZ, FATMA, HAKAN, LINKED, SETTINGS, seedItems, startApp, type TestApp } from "./test-app.ts";

let app: TestApp;
afterEach(() => app?.close());

const ist = (location?: string) => ({ warehouse: "ist", ...(location && { location }) });

describe("products", () => {
  beforeEach(async () => {
    app = await startApp();
  });

  it("are added by editors with their units, packs and barcodes, and found by SKU, barcode or a pack's barcode", async () => {
    const { cable } = await seedItems(app);
    expect(cable).toMatchObject({ sku: "CBL-USB-C", unit: "C62", min: 20, max: 120, packs: [{ unit: "BX", factor: 12 }], onHand: 0, level: "out" });
    expect((await app.as(ALI)("POST", "/api/v1/items", { sku: "X", name: "X" })).status).toBe(403);
    expect((await app.as(FATMA)("POST", "/api/v1/items", { sku: "CBL-USB-C", name: "Again" })).status).toBe(409);
    expect((await app.as(FATMA)("POST", "/api/v1/items", { sku: "B", name: "Bad barcode", barcode: "8690000000013" })).body.detail).toContain("check digit");
    expect((await app.as(FATMA)("POST", "/api/v1/items", { sku: "U", name: "Unit", unit: "XYZ" })).status).toBe(422);
    expect((await app.as(ALI)("GET", "/api/v1/items/8690000000012")).body.sku).toBe("CBL-USB-C");
    const pack = (await app.as(ALI)("GET", "/api/v1/lookup?code=8690000000029")).body;
    expect(pack).toMatchObject({ kind: "pack", pack: { unit: "BX", factor: 12 }, item: { sku: "CBL-USB-C" } });
    expect((await app.as(ALI)("GET", "/api/v1/lookup?code=ist/A-01")).body).toMatchObject({
      kind: "location",
      location: { warehouse: "ist", location: "A-01" },
    });
    expect((await app.as(ALI)("GET", "/api/v1/lookup?code=nothing")).status).toBe(404);
  });

  it("keep their SKU, unit and tracking once they have moved, and are archived rather than deleted", async () => {
    const { cable, laptop } = await seedItems(app);
    await app.as(ALI)("POST", "/api/v1/moves", { type: "receipt", item: cable.id, quantity: 5, ...ist() });
    expect((await app.as(FATMA)("PATCH", `/api/v1/items/${cable.id}`, { unit: "KGM" })).status).toBe(409);
    expect((await app.as(FATMA)("DELETE", `/api/v1/items/${cable.id}`)).status).toBe(409);
    expect((await app.as(FATMA)("PATCH", `/api/v1/items/${cable.id}`, { active: false, min: 10 })).body).toMatchObject({ active: false, min: 10 });
    expect((await app.as(FATMA)("DELETE", `/api/v1/items/${laptop.id}`)).status).toBe(204);
    expect((await app.as(ALI)("GET", "/api/v1/items?status=archived")).body.items.map((i: any) => i.sku)).toEqual(["CBL-USB-C"]);
  });

  it("groups variants and lists the others on a variant's page", async () => {
    const f = app.as(FATMA);
    await f("POST", "/api/v1/items", { sku: "TS-M", name: "T-shirt M", group: "T-shirt", attributes: { size: "M" } });
    await f("POST", "/api/v1/items", { sku: "TS-L", name: "T-shirt L", group: "T-shirt", attributes: { size: "L" } });
    const m = (await app.as(ALI)("GET", "/api/v1/items/TS-M")).body;
    expect(m.attributes).toEqual({ size: "M" });
    expect(m.variants).toMatchObject([{ sku: "TS-L", attributes: { size: "L" } }]);
  });

  it("checks GTIN check digits", () => {
    expect([gtinValid("8690000000012"), gtinValid("8690000000013"), gtinValid("ABC-1"), gtinValid("96385074")]).toEqual([true, false, true, true]);
  });
});

describe("the ledger", () => {
  beforeEach(async () => {
    app = await startApp();
  });

  it("values receipts at their cost and the stock at the average, in boxes or pieces", async () => {
    const { cable } = await seedItems(app);
    const ali = app.as(ALI);
    const r1 = await ali("POST", "/api/v1/moves", { type: "receipt", item: "CBL-USB-C", quantity: 30, unitCost: 4000, ...ist("A-01") });
    expect(r1.status).toBe(201);
    expect(r1.body.moves[0]).toMatchObject({ type: "receipt", quantity: 30, value: null, to: { warehouse: "ist", location: "A-01" } });
    await ali("POST", "/api/v1/moves", { type: "receipt", item: cable.id, quantity: 2, unit: "BX", unitCost: 5000, ...ist("A-01") });
    const item = (await app.as(HAKAN)("GET", `/api/v1/items/${cable.id}`)).body;
    // 30 at 40 TL and 24 at 50 TL: 2,400 TL for 54, 44.44 TL each.
    expect(item).toMatchObject({ onHand: 54, value: 240000, averageCost: 4444, level: "ok" });
    expect((await ali("GET", `/api/v1/items/${cable.id}`)).body.value).toBeNull();
    expect((await ali("POST", "/api/v1/moves", { type: "receipt", item: cable.id, quantity: 1.5, ...ist() })).body.detail).toContain("whole number");
  });

  it("issues with a reason, never below zero, and moves stock between warehouses at its value", async () => {
    const { cable } = await seedItems(app);
    const ali = app.as(ALI);
    await ali("POST", "/api/v1/moves", { type: "receipt", item: cable.id, quantity: 30, unitCost: 4000, ...ist("A-01") });
    expect((await ali("POST", "/api/v1/moves", { type: "issue", item: cable.id, quantity: 2, ...ist() })).status).toBe(422);
    expect((await ali("POST", "/api/v1/moves", { type: "issue", item: cable.id, quantity: 2, reason: "Gift", ...ist() })).status).toBe(422);
    const issued = await ali("POST", "/api/v1/moves", { type: "issue", item: cable.id, quantity: 2, reason: "Sample", ...ist() });
    expect(issued.body.moves[0]).toMatchObject({ from: { warehouse: "ist", location: "A-01" }, quantity: 2 });
    const short = await ali("POST", "/api/v1/moves", { type: "issue", item: cable.id, quantity: 40, reason: "Sample", ...ist() });
    expect(short.status).toBe(409);
    expect(short.body.detail).toContain("Only 28 piece of CBL-USB-C");
    const moved = await ali("POST", "/api/v1/moves", { type: "transfer", item: cable.id, quantity: 10, ...ist(), to: { warehouse: "ank" } });
    expect(moved.body.moves[0]).toMatchObject({ type: "transfer", from: { warehouse: "ist", location: "A-01" }, to: { warehouse: "ank", location: null } });
    const item = (await app.as(HAKAN)("GET", `/api/v1/items/${cable.id}`)).body;
    expect(item.warehouses).toMatchObject([
      { warehouse: "ist", onHand: 18 },
      { warehouse: "ank", onHand: 10 },
    ]);
    expect(item.value).toBe(28 * 4000);
    expect((await ali("POST", "/api/v1/moves", { type: "transfer", item: cable.id, quantity: 1, ...ist("A-09"), to: { warehouse: "ank" } })).status).toBe(422);
  });

  it("puts a mistake right with a movement that reverses it, once", async () => {
    const { cable } = await seedItems(app);
    const r = (await app.as(ALI)("POST", "/api/v1/moves", { type: "receipt", item: cable.id, quantity: 30, unitCost: 4000, ...ist() })).body;
    expect((await app.as(ALI)("POST", `/api/v1/moves/${r.moves[0].id}/reverse`, { reason: "Wrong product" })).status).toBe(403);
    const back = await app.as(FATMA)("POST", `/api/v1/moves/${r.moves[0].id}/reverse`, { reason: "Wrong product" });
    expect(back.status).toBe(201);
    expect(back.body).toMatchObject({ type: "receipt", from: { warehouse: "ist" }, to: null, quantity: 30, value: 120000, reverses: r.moves[0].id });
    expect((await app.as(FATMA)("POST", `/api/v1/moves/${r.moves[0].id}/reverse`, { reason: "Again" })).status).toBe(409);
    expect((await app.as(FATMA)("POST", `/api/v1/moves/${back.body.id}/reverse`, { reason: "Again" })).status).toBe(409);
    expect((await app.as(HAKAN)("GET", `/api/v1/moves/${r.moves[0].id}`)).body.reversedBy).toBe(back.body.id);
    expect((await app.as(HAKAN)("GET", `/api/v1/items/${cable.id}`)).body).toMatchObject({ onHand: 0, value: 0 });
  });

  it("values what goes out by FIFO when the file says so", async () => {
    const { cable } = await seedItems(app);
    const ali = app.as(ALI);
    await ali("POST", "/api/v1/moves", { type: "receipt", item: cable.id, quantity: 10, unitCost: 1000, ...ist() });
    await ali("POST", "/api/v1/moves", { type: "receipt", item: cable.id, quantity: 10, unitCost: 2000, ...ist() });
    const fifo = SETTINGS.replace("valuation: average", "valuation: fifo");
    app.x.setConfig(parseConfig(fifo), fifo);
    const out = (await app.as(HAKAN)("POST", "/api/v1/moves", { type: "issue", item: cable.id, quantity: 15, reason: "Sample", ...ist() })).body;
    expect(out.moves[0].value).toBe(10 * 1000 + 5 * 2000);
    expect((await app.as(HAKAN)("GET", `/api/v1/items/${cable.id}`)).body).toMatchObject({ onHand: 5, value: 10000 });
  });

  it("tracks lots with their expiry, picks the one that expires first, and lists what expires soon", async () => {
    const { serum } = await seedItems(app);
    const ali = app.as(ALI);
    expect((await ali("POST", "/api/v1/moves", { type: "receipt", item: serum.id, quantity: 10, ...ist() })).status).toBe(422);
    expect((await ali("POST", "/api/v1/moves", { type: "receipt", item: serum.id, quantity: 10, lot: "L2", ...ist() })).body.detail).toContain("expiry");
    await ali("POST", "/api/v1/moves", { type: "receipt", item: serum.id, quantity: 10, lot: "L2", expires: "2027-06-30", ...ist("B-01") });
    await ali("POST", "/api/v1/moves", { type: "receipt", item: serum.id, quantity: 5, lot: "L1", expires: "2026-11-20", ...ist("A-02") });
    const out = (await ali("POST", "/api/v1/moves", { type: "issue", item: serum.id, quantity: 7, reason: "Internal use", ...ist() })).body;
    expect(out.moves.map((m: any) => [m.lot.code, m.quantity])).toEqual([
      ["L1", 5],
      ["L2", 2],
    ]);
    await ali("POST", "/api/v1/moves", { type: "receipt", item: serum.id, quantity: 3, lot: "L0", expires: "2026-11-25", ...ist() });
    const soon = (await ali("GET", "/api/v1/reports/expiring")).body;
    expect(soon.lots).toMatchObject([{ lot: { code: "L0" }, quantity: 3, expired: false }]);
    expect((await ali("GET", `/api/v1/lookup?code=L2`)).body).toMatchObject({ kind: "lot", lot: { code: "L2", expires: "2027-06-30" } });
  });

  it("tracks serial numbers one unit each", async () => {
    const { laptop } = await seedItems(app);
    const ali = app.as(ALI);
    expect((await ali("POST", "/api/v1/moves", { type: "receipt", item: laptop.id, quantity: 2, serials: ["S1"], ...ist() })).status).toBe(422);
    const r = await ali("POST", "/api/v1/moves", { type: "receipt", item: laptop.id, quantity: 2, serials: ["S1", "S2"], ...ist() });
    expect(r.body.moves.map((m: any) => m.lot.code)).toEqual(["S1", "S2"]);
    expect((await ali("POST", "/api/v1/moves", { type: "receipt", item: laptop.id, quantity: 1, serials: ["S1"], ...ist() })).status).toBe(409);
    const out = await ali("POST", "/api/v1/moves", { type: "issue", item: laptop.id, quantity: 1, serials: ["S2"], reason: "Internal use", ...ist() });
    expect(out.body.moves[0].lot.code).toBe("S2");
  });
});

describe("adjustments and counts", () => {
  beforeEach(async () => {
    app = await startApp();
  });

  it("applies small adjustments at once and holds larger ones for an approver who is not the one who asked", async () => {
    const { cable } = await seedItems(app);
    const ali = app.as(ALI);
    await ali("POST", "/api/v1/moves", { type: "receipt", item: cable.id, quantity: 30, unitCost: 4000, ...ist() });
    const small = (await ali("POST", "/api/v1/moves", { type: "adjustment", item: cable.id, quantity: -2, reason: "Damaged", ...ist() })).body;
    expect(small).toMatchObject({ adjustment: { state: "applied", quantity: -2 }, moves: [{ type: "adjustment", quantity: 2 }] });
    expect((await ali("POST", "/api/v1/moves", { type: "adjustment", item: cable.id, quantity: -2, reason: "Bored", ...ist() })).status).toBe(422);
    const big = (await ali("POST", "/api/v1/moves", { type: "adjustment", item: cable.id, quantity: -26, reason: "Lost", ...ist() })).body;
    expect(big).toMatchObject({ batch: null, moves: [], adjustment: { state: "pending", quantity: -26, canDecide: false } });
    expect((await ali("POST", `/api/v1/adjustments/${big.adjustment.id}/approve`, {})).status).toBe(403);
    expect((await app.as(HAKAN)("POST", `/api/v1/adjustments/${big.adjustment.id}/approve`, {})).status).toBe(403);
    expect((await app.as(DENIZ)("POST", `/api/v1/adjustments/${big.adjustment.id}/reject`, {})).status).toBe(422);
    expect((await app.as(DENIZ)("GET", "/api/v1/summary")).body.toApprove).toBe(1);
    const ok = await app.as(DENIZ)("POST", `/api/v1/adjustments/${big.adjustment.id}/approve`, {});
    expect(ok.body).toMatchObject({ state: "approved", decidedBy: "Deniz Kaya" });
    expect((await ali("GET", `/api/v1/items/${cable.id}`)).body.onHand).toBe(2);
    expect((await ali("GET", `/api/v1/moves?batch=${ok.body.batch}`)).body.moves[0]).toMatchObject({ by: "Ali Demir", source: "approval" });
  });

  it("counts blind, and changes the stock by the differences once someone else approves them", async () => {
    const { cable, serum } = await seedItems(app);
    const ali = app.as(ALI);
    await ali("POST", "/api/v1/moves", { type: "receipt", item: cable.id, quantity: 30, unitCost: 4000, ...ist("A-01") });
    await ali("POST", "/api/v1/moves", { type: "receipt", item: serum.id, quantity: 4, lot: "L1", expires: "2027-01-31", ...ist("B-01") });
    const c = (await ali("POST", "/api/v1/counts", { warehouse: "ist", kind: "full" })).body;
    expect(c).toMatchObject({ number: 1, state: "open", blind: true, lines: 2, differences: null });
    expect(c.items.every((l: any) => l.expected === null)).toBe(true);
    await ali("PUT", `/api/v1/counts/${c.id}/lines`, { item: "8690000000012", location: "A-01", counted: 1, add: true });
    await ali("PUT", `/api/v1/counts/${c.id}/lines`, { item: "8690000000029", location: "A-01", counted: 2, unit: "BX", add: true });
    await ali("PUT", `/api/v1/counts/${c.id}/lines`, { item: serum.id, location: "B-01", lot: "L1", counted: 4 });
    // A lot found that the stock did not know.
    await ali("PUT", `/api/v1/counts/${c.id}/lines`, { item: serum.id, location: "B-01", lot: "L9", expires: "2027-03-31", counted: 2 });
    const sent = (await ali("POST", `/api/v1/counts/${c.id}/submit`)).body;
    expect(sent).toMatchObject({ state: "submitted", counted: 3, differences: 2 });
    expect((await ali("PUT", `/api/v1/counts/${c.id}/lines`, { item: serum.id, location: "B-01", lot: "L1", counted: 3 })).status).toBe(409);
    const asDeniz = (await app.as(DENIZ)("GET", `/api/v1/counts/${c.id}`)).body;
    expect(asDeniz.items.find((l: any) => l.item.sku === "CBL-USB-C")).toMatchObject({ expected: 30, counted: 25, difference: -5 });
    const back = await app.as(DENIZ)("POST", `/api/v1/counts/${c.id}/return`, { comment: "Count A-01 again" });
    expect(back.body).toMatchObject({ state: "open", comment: "Count A-01 again" });
    await ali("PUT", `/api/v1/counts/${c.id}/lines`, { item: cable.id, location: "A-01", counted: 26 });
    await ali("POST", `/api/v1/counts/${c.id}/submit`);
    expect((await ali("POST", `/api/v1/counts/${c.id}/approve`, {})).status).toBe(403);
    const done = (await app.as(FATMA)("POST", `/api/v1/counts/${c.id}/approve`, {})).body;
    expect(done.state).toBe("approved");
    const moves = (await app.as(HAKAN)("GET", `/api/v1/moves?type=count`)).body.moves;
    expect(moves.map((m: any) => [m.item.sku, m.lot?.code ?? null, m.from ? -m.quantity : m.quantity]).sort()).toEqual([
      ["CBL-USB-C", null, -4],
      ["SRM-500", "L9", 2],
    ]);
    expect((await ali("GET", `/api/v1/items/${cable.id}`)).body.onHand).toBe(26);
    // Counted today, so nothing is due for the cycle.
    expect((await ali("POST", "/api/v1/counts", { warehouse: "ist", kind: "cycle" })).status).toBe(422);
  });

  it("starts a partial count for a category, and lets who started it cancel it", async () => {
    await seedItems(app);
    const c = (await app.as(ALI)("POST", "/api/v1/counts", { warehouse: "ank", kind: "partial", category: "Cables" })).body;
    expect(c.items).toMatchObject([{ item: { sku: "CBL-USB-C" }, location: null }]);
    expect((await app.as(DENIZ)("DELETE", `/api/v1/counts/${c.id}`)).status).toBe(403);
    expect((await app.as(ALI)("DELETE", `/api/v1/counts/${c.id}`)).status).toBe(204);
    expect((await app.as(ALI)("POST", `/api/v1/counts/${c.id}/submit`)).status).toBe(409);
  });
});

describe("Purchasing", () => {
  beforeEach(async () => {
    app = await startApp();
  });

  it("sends what arrived once by its external_id, and reads what to order and the stock", async () => {
    const { cable, serum } = await seedItems(app);
    expect((await app.as(ALI)("GET", "/api/v1/reorder")).body.items).toMatchObject([{ item: { sku: "CBL-USB-C" }, onHand: 0, min: 20, suggested: 120 }]);
    const receipt = {
      external_id: "purchasing-delivery-17",
      warehouse: "ist",
      reference: "PO-2026-0042",
      supplier: "Anadolu Kablo A.Ş.",
      lines: [
        { sku: "CBL-USB-C", quantity: 100, unitCost: 4200, location: "A-01" },
        { sku: "SRM-500", quantity: 12, unitCost: 1900, lot: "L7", expires: "2027-05-31" },
      ],
    };
    const first = await app.as(ALI)("POST", "/api/v1/receipts", receipt);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({
      existing: false,
      reference: "PO-2026-0042",
      moves: [{ item: { sku: "CBL-USB-C" }, partner: "Anadolu Kablo A.Ş." }, { lot: { code: "L7" } }],
    });
    const again = await app.as(ALI)("POST", "/api/v1/receipts", receipt);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ existing: true, id: first.body.id });
    expect((await app.as(ALI)("GET", `/api/v1/items/${cable.id}`)).body.onHand).toBe(100);
    expect((await app.as(ALI)("GET", "/api/v1/reorder")).body.items).toEqual([]);
    const stock = (await app.as(HAKAN)("GET", "/api/v1/stock?sku=SRM-500")).body.stock;
    expect(stock).toMatchObject([{ item: { id: serum.id }, warehouse: "ist", lot: { code: "L7" }, quantity: 12, value: 22800 }]);
    expect((await app.as(ALI)("POST", "/api/v1/receipts", { ...receipt, external_id: "x", lines: [{ sku: "NOPE", quantity: 1 }] })).status).toBe(404);
  });
});

describe("Purchasing's feed", () => {
  beforeEach(async () => {
    app = await startApp({ settings: LINKED });
    await seedItems(app);
  });

  it("takes what arrived once, into the file's place at the price paid, and keeps what it cannot match until it can", async () => {
    const f = app.fakes.state;
    f.received = [
      receivedLine(4, "CBL-USB-C", 60),
      receivedLine(5, "LT-14", 2, { unitPrice: 3_400_000, serials: ["SN1", "SN2"] }),
      receivedLine(6, "PAPER", 10, { unit: "box" }),
      receivedLine(7, null, 1, { description: "Whiteboard" }),
      receivedLine(8, "CBL-USB-C", 1, { kind: "asset" }),
      receivedLine(9, "SRM-500", 5),
    ];
    await app.x.syncPurchasing();
    await app.x.syncPurchasing();
    const cable = (await app.as(HAKAN)("GET", "/api/v1/items/CBL-USB-C")).body;
    expect(cable.stock).toEqual([{ warehouse: "ist", location: "A-01", lot: null, quantity: 60 }]);
    const moves = (await app.as(HAKAN)("GET", "/api/v1/moves?item=CBL-USB-C")).body.moves;
    expect(moves).toMatchObject([{ type: "receipt", quantity: 60, reference: "PO-2026-0031", source: "purchasing", value: 252_000 }]);
    expect((await app.as(HAKAN)("GET", "/api/v1/items/LT-14")).body.lots.map((l: any) => l.code).sort()).toEqual(["SN1", "SN2"]);
    const link = (await app.as(HAKAN)("GET", "/api/v1/integrations")).body.purchasing;
    expect(link).toMatchObject({ configured: true, after: 9, receipts: 2, error: null });
    expect(link.unmatched.map((u: any) => u.code)).toEqual(expect.arrayContaining(["PAPER", null, "SRM-500"]));
    expect(link.unmatched).toHaveLength(3);
    expect(app.fakes.calls("purchasing")[0]!.query).toBe("?after=0&kind=stock&limit=500");
    // The product is added with the unit as a pack; the next round applies the line once.
    await app.as(FATMA)("POST", "/api/v1/items", { sku: "PAPER", name: "Paper A4", packs: [{ unit: "BX", factor: 5 }] });
    app.x.retryUnmatched();
    app.x.retryUnmatched();
    expect((await app.as(HAKAN)("GET", "/api/v1/items/PAPER")).body.onHand).toBe(50);
    f.fail.purchasing.push(503);
    await app.x.syncPurchasing();
    expect((await app.as(HAKAN)("GET", "/api/v1/integrations")).body.purchasing.error).toContain("503");
  });
});

describe("Invoices", () => {
  beforeEach(async () => {
    app = await startApp({ settings: LINKED });
  });

  it("adds its stock products, takes sales out and returns back in, and keeps what it cannot match until it can", async () => {
    const f = app.fakes.state;
    f.catalog = [catalogItem("MUG-01", "Mug"), catalogItem("SVC-1", "Installation", { stock: false })];
    f.movements = [soldLine(1, "MUG-01", -3), soldLine(2, "MUG-01", 1), soldLine(3, "GHOST", -2)];
    await app
      .as(ALI)("POST", "/api/v1/moves", { type: "receipt", item: "MUG-01", quantity: 2, unitCost: 5000, ...ist() })
      .catch(() => {});
    await app.x.syncInvoices();
    const mug = (await app.as(HAKAN)("GET", "/api/v1/items/MUG-01")).body;
    expect(mug).toMatchObject({ source: "invoices", onHand: -2 });
    expect((await app.as(HAKAN)("GET", "/api/v1/items/SVC-1")).status).toBe(404);
    const sales = (await app.as(HAKAN)("GET", "/api/v1/moves?type=sale,return")).body.moves;
    expect(sales.map((m: any) => [m.type, m.quantity, m.reference])).toEqual([
      ["return", 1, "ABC2026000000002"],
      ["sale", 3, "ABC2026000000001"],
    ]);
    const links = (await app.as(HAKAN)("GET", "/api/v1/integrations")).body.invoices;
    expect(links).toMatchObject({ configured: true, after: 3, unmatched: [{ code: "GHOST", quantity: -2 }] });
    expect(app.fakes.calls("invoices").map((c) => c.query)).toContain("?after=0&limit=500");
    // The product is added; the next round, a read and a retry, applies the line once.
    await app.as(FATMA)("POST", "/api/v1/items", { sku: "GHOST", name: "Ghost" });
    for (let i = 0; i < 2; i++) {
      await app.x.syncInvoices();
      app.x.retryUnmatched();
    }
    expect((await app.as(HAKAN)("GET", "/api/v1/items/GHOST")).body.onHand).toBe(-2);
    expect((await app.as(HAKAN)("GET", "/api/v1/integrations")).body.invoices.unmatched).toEqual([]);
    f.fail.invoices.push(503);
    await app.x.syncInvoices();
    expect((await app.as(HAKAN)("GET", "/api/v1/integrations")).body.invoices.error).toContain("503");
    expect((await app.as(FATMA)("POST", `/api/v1/moves/${sales[1].id}/reverse`, { reason: "x" })).status).toBe(409);
    // Goods that arrive fill what was sold before they did, with a transfer that says so.
    await app.as(ALI)("POST", "/api/v1/moves", { type: "receipt", item: "MUG-01", quantity: 5, unitCost: 5000, ...ist("A-01") });
    const after = (await app.as(HAKAN)("GET", "/api/v1/items/MUG-01")).body;
    expect(after.stock).toEqual([{ warehouse: "ist", location: "A-01", lot: null, quantity: 3 }]);
    expect((await app.as(HAKAN)("GET", "/api/v1/moves?item=MUG-01&type=transfer")).body.moves).toMatchObject([
      { quantity: 2, from: { location: "A-01" }, to: { location: null }, reason: "Covers stock sold before it arrived" },
    ]);
  });
});

describe("reports and CSV", () => {
  beforeEach(async () => {
    app = await startApp();
  });

  it("imports products and opening stock once, and exports the stock and the movements", async () => {
    const csv = [
      "Stok kodu;Ürün adı;Birim;Kategori;Miktar;Birim maliyet;Depo;Raf;Asgari",
      "KLV-01;Klavye;C62;Aksesuar;12;450,50;ist;A-02;5",
      "MS-01;Mouse;C62;Aksesuar;3;199;ank;;10",
      "XX;;C62;;1;;;;",
    ].join("\n");
    const dry = (await app.as(FATMA)("POST", "/api/v1/imports", { csv, dryRun: true })).body;
    expect(dry).toMatchObject({ dryRun: true, added: 2, stocked: 2, skipped: 1, problems: [{ line: 4 }] });
    expect((await app.as(FATMA)("GET", "/api/v1/items")).body.items).toEqual([]);
    expect((await app.as(FATMA)("POST", "/api/v1/imports", { csv, filename: "stok.csv" })).body).toMatchObject({ added: 2, stocked: 2 });
    expect((await app.as(FATMA)("POST", "/api/v1/imports", { csv, filename: "stok.csv" })).body).toMatchObject({ added: 0, stocked: 0, duplicates: 2 });
    const klv = (await app.as(HAKAN)("GET", "/api/v1/items/KLV-01")).body;
    expect(klv).toMatchObject({ onHand: 12, min: 5, cost: 45050, value: 540600, category: "Aksesuar" });
    expect((await app.as(HAKAN)("GET", "/api/v1/reorder")).body.items).toMatchObject([{ item: { sku: "MS-01" }, onHand: 3, min: 10, suggested: 7 }]);
    const stock = await app.as(HAKAN)("GET", "/api/v1/exports/stock");
    expect(stock.headers.get("content-disposition")).toContain("stock-2026-11-02.csv");
    expect(stock.body).toContain("KLV-01;Klavye;Aksesuar;C62;ist;A-02;;;12;450,5;5406");
    const moves = (await app.as(HAKAN)("GET", "/api/v1/exports/moves")).body;
    expect(moves).toContain("receipt;KLV-01");
    expect((await app.as(ALI)("GET", "/api/v1/exports/stock")).status).toBe(403);
  });

  it("values the stock by warehouse and category, and finds slow stock and ABC classes", async () => {
    const { cable, serum } = await seedItems(app);
    const ali = app.as(ALI);
    await ali("POST", "/api/v1/moves", { type: "receipt", item: cable.id, quantity: 30, unitCost: 4000, ...ist() });
    await ali("POST", "/api/v1/moves", { type: "receipt", item: serum.id, quantity: 10, unitCost: 1000, lot: "L1", expires: "2027-01-01", warehouse: "ank" });
    await ali("POST", "/api/v1/moves", { type: "issue", item: cable.id, quantity: 10, reason: "Sample", ...ist() });
    const v = (await app.as(HAKAN)("GET", "/api/v1/reports/value?by=warehouse")).body;
    expect(v).toMatchObject({
      total: 90000,
      rows: [
        { id: "ist", value: 80000 },
        { id: "ank", value: 10000 },
      ],
    });
    expect((await app.as(HAKAN)("GET", "/api/v1/reports/value?by=category")).body.rows.map((r: any) => r.label)).toEqual(["Cables", "Medical"]);
    expect((await app.as(ALI)("GET", "/api/v1/reports/value")).status).toBe(403);
    expect((await app.as(HAKAN)("GET", "/api/v1/reports/slow")).body.items.map((i: any) => i.item.sku)).toEqual(["SRM-500"]);
    const abc = (await app.as(HAKAN)("GET", "/api/v1/reports/abc")).body;
    expect(abc.items[0]).toMatchObject({ item: { sku: "CBL-USB-C" }, class: "a", share: 100 });
    const flow = (await app.as(HAKAN)("GET", "/api/v1/reports/flow")).body;
    expect(flow.items.find((i: any) => i.item.sku === "CBL-USB-C")).toMatchObject({ in: 30, out: 10, outValue: 40000 });
  });
});
