// Writes openapi.json (ADR 0014, 0024). Run `npm run openapi` after changing the API; a test fails when the file is out
// of date. Sign-in routes come from @openasy/auth and are merged in when the description is served.
import { readFileSync, writeFileSync } from "node:fs";

type S = Record<string, unknown>;
const ref = (n: string) => ({ $ref: `#/components/schemas/${n}` });
const str = { type: "string" };
const int = { type: "integer" };
const num = { type: "number" };
const bool = { type: "boolean" };
const dt = { type: "string", format: "date-time" };
const day = { type: "string", format: "date", examples: ["2026-11-02"] };
const qty = (description = "In the product's unit; up to as many decimal places as the unit takes.") => ({ type: "number", description });
const kurus = (description = "In kuruş; null below the viewer role.") => ({ anyOf: [{ type: "integer" }, { type: "null" }], description });
const nul = (s: S) => ({ anyOf: [s, { type: "null" }] });
const arr = (s: S) => ({ type: "array", items: s });
const en = (...values: string[]) => ({ type: "string", enum: values });
const obj = (properties: Record<string, S>, required = Object.keys(properties)) => ({ type: "object", required, properties });
const map = { type: "object" };

const problem = { $ref: "#/components/responses/Problem" };
const ok = (schema: S, description = "OK") => ({ description, content: { "application/json": { schema } } });
const noContent = (description: string) => ({ description });
const SECURE = [{ session: [] }, { apiToken: [] }, { adminToken: [] }];
const id = (what: string, name = "id") => [{ name, in: "path", required: true, description: `The ${what}.`, schema: str }];
const query = (name: string, description: string, schema: S = str) => ({ name, in: "query", required: false, description, schema });
const json = (schema: S) => ({ required: true, content: { "application/json": { schema } } });
const optJson = (schema: S) => ({ required: false, content: { "application/json": { schema } } });
const csv = { description: "The CSV.", content: { "text/csv": { schema: str } } };

/** An operation that needs a role (ADR 0003), with the refusals every such operation can answer. */
function op(role: "user" | "viewer" | "editor" | "admin", o: S & { responses: Record<string, unknown> }) {
  return {
    ...o,
    security: SECURE,
    "x-openasy-role": role,
    description: [o.description, role === "user" ? "Any member (the user role is enough)." : `Needs the ${role} role.`].filter(Boolean).join("\n\n"),
    responses: { ...o.responses, "401": problem, "403": problem },
  };
}
const pub = (o: S & { responses: Record<string, unknown> }) => ({ ...o, security: [] });

const ItemRef = obj({ id: str, sku: str, name: str, unit: { type: "string", description: "A UN/ECE Rec. 20 unit code, such as C62 (piece) or KGM." } });
const LotRef = obj({ id: str, code: { type: "string", description: "The lot or serial number." }, expires: nul(day) });
const Place = obj({ warehouse: str, location: nul(str) });
const level = { ...en("ok", "low", "out"), description: "out at or below zero, low under the minimum." };
const moveType = en("receipt", "issue", "transfer", "adjustment", "count", "sale", "return");
const Lines = obj(
  {
    sku: { type: "string", description: "The product's SKU, id or barcode; item is the same." },
    item: str,
    quantity: qty("In the product's unit, or in unit when it is one of its packs."),
    unit: { type: "string", description: "A pack the product comes in, such as BX; its own unit when left out." },
    unitCost: { type: "integer", description: "Kuruş a unit of the product paid; the product's cost now when left out." },
    lot: { type: "string", description: "For products tracked by lot." },
    expires: day,
    serials: { ...arr(str), description: "For products tracked by serial number: one for each unit." },
    location: str,
  },
  ["quantity"],
);

const schemas: Record<string, S> = {
  Problem: obj(
    {
      type: { type: "string", format: "uri" },
      title: str,
      status: int,
      code: {
        type: "string",
        description: "Stable; match on this.",
        enum: [
          "invalid-token",
          "invalid-json",
          "invalid-body",
          "forbidden",
          "not-found",
          "conflict",
          "not-available",
          "link-failed",
          "rate-limited",
          "payload-too-large",
          "unsupported-media-type",
          "internal-error",
          "unauthenticated",
          "invalid-credentials",
          "mfa-required",
          "mfa-setup-required",
          "cross-site",
        ],
      },
      detail: str,
    },
    ["type", "title", "status", "code"],
  ),
  Status: obj({ status: str }),
  Version: obj({ product: { const: "inventory" }, version: str }),
  ProductList: obj({ products: arr(obj({ id: str, url: str })) }),
  Settings: obj({ file: nul(map), yaml: str, config: nul(map) }),
  Integrations: obj({ invoices: map, purchasing: map }),
  Warehouse: obj({ id: str, name: str, locations: arr(str) }),
  Unit: obj({ code: str, name: str, decimals: int }),
  Me: obj({
    member: obj({ id: str, name: str, email: nul(str), role: str }),
    canApprove: { type: "boolean", description: "Whether the caller approves counts and adjustments: an editor, or an approver in the file." },
    warehouses: arr(ref("Warehouse")),
    units: arr(ref("Unit")),
    reasons: obj({ adjustment: arr(str), issue: arr(str) }),
    valuation: en("average", "fifo"),
    negativeStock: bool,
    blindCounts: bool,
    adjustmentsOver: kurus("Adjustments worth more wait for approval; 0 for every one, null for none or below the viewer role."),
    today: day,
  }),
  Summary: obj({
    products: { type: "integer", description: "Active products." },
    low: { type: "integer", description: "Under their minimum." },
    out: { type: "integer", description: "At or below zero, with a minimum or a movement." },
    reorder: { type: "integer", description: "Lines on the reorder list." },
    toApprove: { type: "integer", description: "Counts and adjustments the caller may approve." },
    openCounts: int,
    expiring: { type: "integer", description: "Lots in stock that expire within the file's warn_before, or have." },
    unmatched: { type: "integer", description: "Lines from Invoices not applied yet." },
    value: kurus("The stock's value."),
  }),
  Item: obj({
    id: str,
    sku: str,
    name: str,
    category: nul(str),
    unit: str,
    barcode: nul(str),
    description: nul(str),
    tracking: en("none", "lot", "serial"),
    expires: { type: "boolean", description: "Its lots have an expiry date." },
    group: { ...nul(str), description: "The product the variant belongs to." },
    attributes: { type: "object", description: "What sets a variant apart, such as { size: M }." },
    packs: arr(obj({ unit: str, factor: qty("Of the product's unit in one."), barcode: nul(str) })),
    min: nul(num),
    max: nul(num),
    onHand: qty("In all warehouses."),
    level,
    warehouses: arr(obj({ warehouse: str, onHand: num, min: nul(num), max: nul(num), level })),
    cost: kurus("A unit's cost when a receipt names none: the last paid, or as set."),
    averageCost: kurus("A unit's value now, by the valuation."),
    value: kurus(),
    source: en("manual", "import", "invoices"),
    active: bool,
    createdAt: dt,
    updatedAt: dt,
  }),
  ItemDetail: {
    allOf: [
      ref("Item"),
      obj({
        stock: arr(obj({ warehouse: str, location: nul(str), lot: nul(LotRef), quantity: num })),
        lots: arr(obj({ id: str, code: str, expires: nul(day), quantity: num })),
        moves: { ...arr(ref("Move")), description: "The last 20." },
        class: { ...en("a", "b", "c"), description: "By what went out in the last year, by value." },
        counted: arr(obj({ warehouse: str, at: dt })),
        variants: arr(obj({ id: str, sku: str, name: str, unit: str, attributes: map, onHand: num })),
      }),
    ],
  },
  ItemInput: {
    type: "object",
    additionalProperties: false,
    properties: {
      sku: str,
      name: str,
      category: nul(str),
      unit: { type: "string", description: "A unit in the file; C62 (piece) when left out." },
      barcode: nul(str),
      description: nul(str),
      tracking: en("none", "lot", "serial"),
      expires: bool,
      group: nul(str),
      attributes: nul(map),
      cost: { type: "integer", description: "In kuruş." },
      min: nul(num),
      max: nul(num),
      active: bool,
      packs: arr(obj({ unit: str, factor: num, barcode: nul(str) }, ["unit", "factor"])),
      reorder: arr(obj({ warehouse: str, min: nul(num), max: nul(num) }, ["warehouse"])),
    },
  },
  Lookup: obj({
    kind: en("item", "pack", "lot", "location"),
    item: nul(ref("ItemDetail")),
    pack: nul(obj({ unit: str, factor: num })),
    lot: nul(LotRef),
    location: nul(obj({ warehouse: str, location: str, stock: arr(obj({ item: ItemRef, lot: nul(LotRef), quantity: num })) })),
  }),
  Move: obj({
    id: str,
    seq: { type: "integer", description: "Its place in the ledger." },
    batch: { type: "string", description: "Movements made together share it." },
    type: moveType,
    item: ItemRef,
    lot: nul(LotRef),
    from: { ...nul(Place), description: "Where it left; null for goods coming in." },
    to: { ...nul(Place), description: "Where it went; null for goods going out." },
    quantity: qty(),
    value: kurus("What the goods were worth as they moved."),
    reason: nul(str),
    reference: { ...nul(str), description: "An order, invoice or count number." },
    partner: { ...nul(str), description: "The supplier or customer." },
    note: nul(str),
    source: en("manual", "scan", "purchasing", "invoices", "import", "count", "approval"),
    reverses: { ...nul(str), description: "The movement this one undoes." },
    reversedBy: nul(str),
    by: str,
    date: day,
    at: dt,
  }),
  MoveList: obj({ moves: arr(ref("Move")), more: { type: "boolean", description: "Ask again with before=<the last seq>." } }),
  MoveInput: {
    type: "object",
    additionalProperties: false,
    required: ["type", "item", "quantity"],
    properties: {
      type: en("receipt", "issue", "transfer", "adjustment"),
      item: { type: "string", description: "The product's id, SKU or barcode." },
      quantity: qty("Above 0; an adjustment's is below 0 to take away."),
      unit: { type: "string", description: "One of the product's packs, such as BX." },
      warehouse: { type: "string", description: "The file's first when left out." },
      location: str,
      to: obj({ warehouse: str, location: str }, []),
      lot: str,
      expires: day,
      serials: arr(str),
      unitCost: { type: "integer", description: "For a receipt, in kuruş a unit." },
      reason: { type: "string", description: "Needed for an issue and an adjustment: one of the file's reasons." },
      reference: str,
      partner: str,
      note: str,
      date: day,
      scanned: bool,
    },
  },
  MoveResult: obj({
    batch: nul(str),
    moves: arr(ref("Move")),
    adjustment: { ...nul(ref("Adjustment")), description: "For an adjustment: applied, or pending approval with no movements yet." },
  }),
  Adjustment: obj({
    id: str,
    item: ItemRef,
    warehouse: str,
    location: nul(str),
    lot: nul(LotRef),
    quantity: qty("Below 0 takes away."),
    value: kurus(),
    reason: str,
    note: nul(str),
    state: en("pending", "approved", "rejected", "applied"),
    by: str,
    at: dt,
    decidedBy: nul(str),
    decidedAt: nul(dt),
    comment: nul(str),
    batch: nul(str),
    canDecide: bool,
  }),
  Count: obj({
    id: str,
    number: int,
    warehouse: str,
    location: nul(str),
    kind: en("full", "cycle", "partial"),
    state: en("open", "submitted", "approved", "cancelled"),
    blind: { type: "boolean", description: "Counters do not see what the stock says while it is open." },
    note: nul(str),
    by: str,
    at: dt,
    submittedBy: nul(str),
    submittedAt: nul(dt),
    decidedBy: nul(str),
    decidedAt: nul(dt),
    comment: { ...nul(str), description: "Why it was sent back, or the approver's note." },
    lines: int,
    counted: int,
    differences: { ...nul(int), description: "null while a blind count is open, below the approvers." },
    value: kurus("Of the differences."),
    canDecide: bool,
  }),
  CountDetail: {
    allOf: [
      ref("Count"),
      obj({
        items: arr(
          obj({
            item: obj({ id: str, sku: str, name: str, unit: str, barcode: nul(str), tracking: en("none", "lot", "serial") }),
            location: nul(str),
            lot: nul(LotRef),
            expected: { ...nul(num), description: "The stock when the line was counted; null while a blind count is open." },
            counted: nul(num),
            difference: nul(num),
            value: kurus(),
            by: nul(str),
            at: nul(dt),
          }),
        ),
      }),
    ],
  },
  Receipt: obj({
    id: str,
    externalId: nul(str),
    warehouse: str,
    reference: nul(str),
    supplier: nul(str),
    date: day,
    at: dt,
    moves: arr(ref("Move")),
    value: kurus(),
  }),
  ReceiptResult: { allOf: [ref("Receipt"), obj({ existing: { type: "boolean", description: "true when this external_id was received before." } })] },
  ReceiptInput: {
    type: "object",
    additionalProperties: false,
    required: ["lines"],
    properties: {
      external_id: { type: "string", description: "Purchasing's id of the delivery: the same is taken once." },
      warehouse: { type: "string", description: "The file's first when left out." },
      reference: { type: "string", description: "The purchase order's number." },
      supplier: str,
      date: day,
      note: str,
      lines: arr(Lines),
    },
  },
  Stock: obj({ stock: arr(obj({ item: ItemRef, warehouse: str, location: nul(str), lot: nul(LotRef), quantity: num, value: kurus() })) }),
  Reorder: obj({
    items: arr(
      obj({
        item: obj({ id: str, sku: str, name: str, unit: str, category: nul(str) }),
        warehouse: { ...nul(str), description: "null for the product's own minimum over all warehouses." },
        onHand: num,
        min: num,
        max: nul(num),
        suggested: qty("What brings it to its maximum, or back to its minimum without one."),
        level,
        unitCost: kurus(),
        lastReceived: nul(day),
      }),
    ),
  }),
  Value: obj({
    by: en("warehouse", "category", "item"),
    valuation: en("average", "fifo"),
    total: int,
    rows: arr(obj({ id: str, label: str, quantity: nul(num), value: int, items: int })),
  }),
  Slow: obj({ days: int, items: arr(obj({ item: ItemRef, onHand: num, value: kurus(), lastOut: nul(day), lastIn: nul(day) })) }),
  Expiring: obj({
    days: int,
    lots: arr(obj({ item: ItemRef, lot: LotRef, warehouse: str, location: nul(str), quantity: num, value: kurus(), expired: bool })),
  }),
  Abc: obj({
    cycle: obj({ a: int, b: int, c: int }),
    classes: obj({ a: int, b: int, c: int }),
    items: arr(
      obj({
        item: ItemRef,
        class: en("a", "b", "c"),
        outValue: kurus(),
        share: { type: "number", description: "Percent of what went out, by value." },
        onHand: num,
        lastCounted: nul(dt),
        nextCount: nul(day),
      }),
    ),
  }),
  Flow: obj({
    from: day,
    to: day,
    types: arr(obj({ type: moveType, moves: int, value: kurus() })),
    items: arr(obj({ item: ItemRef, in: num, out: num, inValue: kurus(), outValue: kurus() })),
  }),
  ImportResult: obj({
    dryRun: bool,
    added: int,
    changed: int,
    stocked: { type: "integer", description: "Rows whose quantity was received." },
    duplicates: { type: "integer", description: "Rows received before, skipped." },
    skipped: int,
    problems: arr(obj({ line: int, error: str })),
  }),
  ImportList: obj({ imports: arr(obj({ id: str, filename: nul(str), by: str, at: dt, added: int, changed: int, stocked: int, skipped: int })) }),
};

const decide = (what: "count" | "adjustment", action: "approve" | "reject" | "return", schema: string) =>
  op("user", {
    operationId: `${action}${what === "count" ? "Count" : "Adjustment"}`,
    tags: ["Approvals"],
    summary:
      action === "approve"
        ? `Approve the ${what}${what === "count" ? ": its differences become movements" : ": it becomes a movement"}`
        : action === "return"
          ? "Send the count back to count again"
          : "Reject the adjustment",
    description: "Editors and the approvers in the file. Nobody approves their own." + (action === "approve" ? "" : " A comment says why."),
    parameters: id(what),
    requestBody: action === "approve" ? optJson(obj({ comment: str }, [])) : json(obj({ comment: str })),
    responses: { "200": ok(ref(schema)), "404": problem, "409": problem, "422": problem },
  });

const paths: Record<string, S> = {
  "/api/v1/version": { get: pub({ operationId: "version", tags: ["Product"], summary: "Product and version", responses: { "200": ok(ref("Version")) } }) },
  "/api/v1/products": {
    get: op("user", { operationId: "products", tags: ["Product"], summary: "The install's other products", responses: { "200": ok(ref("ProductList")) } }),
  },
  "/api/v1/me": {
    get: op("user", {
      operationId: "me",
      tags: ["Product"],
      summary: "The caller, the warehouses, units and reasons in the file",
      responses: { "200": ok(ref("Me")) },
    }),
  },
  "/api/v1/summary": {
    get: op("user", { operationId: "summary", tags: ["Product"], summary: "What is low, waits and expires", responses: { "200": ok(ref("Summary")) } }),
  },
  "/api/v1/settings": {
    get: op("viewer", { operationId: "settings", tags: ["Product"], summary: "inventory.yaml as applied", responses: { "200": ok(ref("Settings")) } }),
  },
  "/api/v1/integrations": {
    get: op("viewer", { operationId: "integrations", tags: ["Product"], summary: "Invoices and Purchasing", responses: { "200": ok(ref("Integrations")) } }),
  },

  "/api/v1/items": {
    get: op("user", {
      operationId: "items",
      tags: ["Products"],
      summary: "Products with their stock by warehouse",
      parameters: [
        query("q", "Part of the SKU, name, barcode or category."),
        query("category", "A category."),
        query("group", "A product's variants: their group."),
        query("warehouse", "With level, the level in this warehouse."),
        query("level", "ok, low or out."),
        query("status", "active (default), archived or all."),
      ],
      responses: { "200": ok(obj({ items: arr(ref("Item")) })), "422": problem },
    }),
    post: op("editor", {
      operationId: "addItem",
      tags: ["Products"],
      summary: "Add a product",
      description: "A SKU is one product, or one variant of a product with its group and attributes. A GTIN barcode's check digit is checked.",
      requestBody: json(ref("ItemInput")),
      responses: { "201": ok(ref("Item"), "Added."), "409": problem, "422": problem },
    }),
  },
  "/api/v1/items/{id}": {
    get: op("user", {
      operationId: "item",
      tags: ["Products"],
      summary: "A product: its stock by place and lot, lots, last movements and variants",
      parameters: id("product's id, SKU or barcode"),
      responses: { "200": ok(ref("ItemDetail")), "404": problem },
    }),
    patch: op("editor", {
      operationId: "changeItem",
      tags: ["Products"],
      summary: "Change a product",
      description: "The SKU, unit and tracking of a product that has moved do not change. packs and reorder replace the lists.",
      parameters: id("product's id, SKU or barcode"),
      requestBody: json(ref("ItemInput")),
      responses: { "200": ok(ref("Item")), "404": problem, "409": problem, "422": problem },
    }),
    delete: op("editor", {
      operationId: "deleteItem",
      tags: ["Products"],
      summary: "Delete a product that never moved",
      description: "A product with movements stays in the ledger: archive it with active: false.",
      parameters: id("product's id, SKU or barcode"),
      responses: { "204": noContent("Deleted."), "404": problem, "409": problem },
    }),
  },
  "/api/v1/lookup": {
    get: op("user", {
      operationId: "lookup",
      tags: ["Products"],
      summary: "What a scanned code is",
      description: "A product's SKU or barcode, a pack's barcode, a lot or serial number, or a location as warehouse/location.",
      parameters: [query("code", "What was scanned or typed.")],
      responses: { "200": ok(ref("Lookup")), "404": problem, "422": problem },
    }),
  },

  "/api/v1/moves": {
    get: op("user", {
      operationId: "moves",
      tags: ["Movements"],
      summary: "The ledger, newest first",
      parameters: [
        query("item", "A product's id, SKU or barcode."),
        query("warehouse", "In or out of this warehouse."),
        query("type", "One type, or several with commas."),
        query("from", "The first day, YYYY-MM-DD.", day),
        query("to", "The last day, YYYY-MM-DD.", day),
        query("batch", "Movements made together."),
        query("before", "Older than this seq, for the next page.", int),
        query("limit", "Up to 500; 100 by default.", int),
      ],
      responses: { "200": ok(ref("MoveList")), "404": problem, "422": problem },
    }),
    post: op("user", {
      operationId: "move",
      tags: ["Movements"],
      summary: "Receive, issue, transfer or adjust",
      description:
        "Stock changes only by a movement. An issue names one of the file's issue reasons, or a reference. Goods leave from the lots that expire first unless lot or serials say which. An adjustment worth more than the file's adjustments_over waits for approval: the answer has the adjustment and no movements. Stock does not go below zero unless the file allows it.",
      requestBody: json(ref("MoveInput")),
      responses: { "201": ok(ref("MoveResult"), "Written, or waiting for approval."), "404": problem, "409": problem, "422": problem },
    }),
  },
  "/api/v1/moves/{id}": {
    get: op("user", {
      operationId: "getMove",
      tags: ["Movements"],
      summary: "A movement",
      parameters: id("movement"),
      responses: { "200": ok(ref("Move")), "404": problem },
    }),
  },
  "/api/v1/moves/{id}/reverse": {
    post: op("editor", {
      operationId: "reverseMove",
      tags: ["Movements"],
      summary: "Undo a movement with one that reverses it",
      description: "Both stay in the ledger. A sale from Invoices is undone there, by a credit note or cancelling the invoice.",
      parameters: id("movement"),
      requestBody: json(obj({ reason: str })),
      responses: { "201": ok(ref("Move"), "Reversed."), "404": problem, "409": problem, "422": problem },
    }),
  },

  "/api/v1/adjustments": {
    get: op("user", {
      operationId: "adjustments",
      tags: ["Approvals"],
      summary: "Adjustments, those waiting for approval by default",
      parameters: [query("state", "pending (default), approved, rejected, applied or all.")],
      responses: { "200": ok(obj({ adjustments: arr(ref("Adjustment")) })), "422": problem },
    }),
  },
  "/api/v1/adjustments/{id}/approve": { post: decide("adjustment", "approve", "Adjustment") },
  "/api/v1/adjustments/{id}/reject": { post: decide("adjustment", "reject", "Adjustment") },
  "/api/v1/counts": {
    get: op("user", {
      operationId: "counts",
      tags: ["Counts"],
      summary: "Counts, newest first",
      parameters: [query("state", "open, submitted, approved or cancelled.")],
      responses: { "200": ok(obj({ counts: arr(ref("Count")) })), "422": problem },
    }),
    post: op("user", {
      operationId: "startCount",
      tags: ["Counts"],
      summary: "Start a count",
      description:
        "full: every product with stock in the warehouse, or the location. cycle: the products due by their ABC class and the file's counts.cycle. partial: the items named, or a category.",
      requestBody: json(obj({ warehouse: str, location: str, kind: en("full", "cycle", "partial"), items: arr(str), category: str, note: str }, [])),
      responses: { "201": ok(ref("CountDetail"), "Started."), "404": problem, "422": problem },
    }),
  },
  "/api/v1/counts/{id}": {
    get: op("user", {
      operationId: "count",
      tags: ["Counts"],
      summary: "A count and its lines",
      parameters: id("count's id or number"),
      responses: { "200": ok(ref("CountDetail")), "404": problem },
    }),
    delete: op("user", {
      operationId: "cancelCount",
      tags: ["Counts"],
      summary: "Cancel a count before it is approved",
      description: "Who started it, or an editor.",
      parameters: id("count's id or number"),
      responses: { "204": noContent("Cancelled."), "404": problem, "409": problem },
    }),
  },
  "/api/v1/counts/{id}/lines": {
    put: op("user", {
      operationId: "countLine",
      tags: ["Counts"],
      summary: "What was found of a product in a place",
      description:
        "counted is what was found, in the product's unit or a pack's; add: true adds it to what was counted there, as each scan does. A product or lot the count did not list is added. null clears the line.",
      parameters: id("count's id or number"),
      requestBody: json(obj({ item: str, location: str, lot: str, expires: day, counted: nul(num), unit: str, add: bool }, ["item", "counted"])),
      responses: { "200": ok(ref("CountDetail")), "404": problem, "409": problem, "422": problem },
    }),
  },
  "/api/v1/counts/{id}/submit": {
    post: op("user", {
      operationId: "submitCount",
      tags: ["Counts"],
      summary: "Send the count for approval",
      parameters: id("count's id or number"),
      responses: { "200": ok(ref("CountDetail")), "404": problem, "409": problem, "422": problem },
    }),
  },
  "/api/v1/counts/{id}/approve": { post: decide("count", "approve", "CountDetail") },
  "/api/v1/counts/{id}/return": { post: decide("count", "return", "CountDetail") },

  "/api/v1/reports/value": {
    get: op("viewer", {
      operationId: "valueReport",
      tags: ["Reports"],
      summary: "The stock's value by warehouse, category or product",
      parameters: [query("by", "warehouse (default), category or item."), query("warehouse", "Only this warehouse.")],
      responses: { "200": ok(ref("Value")), "422": problem },
    }),
  },
  "/api/v1/reports/slow": {
    get: op("viewer", {
      operationId: "slowReport",
      tags: ["Reports"],
      summary: "Stock with nothing sold or issued for a while",
      parameters: [query("days", "The file's reorder.slow_after by default.", int)],
      responses: { "200": ok(ref("Slow")), "422": problem },
    }),
  },
  "/api/v1/reports/expiring": {
    get: op("user", {
      operationId: "expiringReport",
      tags: ["Reports"],
      summary: "Lots in stock that expire soon, or have",
      parameters: [query("days", "The file's expiry.warn_before by default.", int)],
      responses: { "200": ok(ref("Expiring")), "422": problem },
    }),
  },
  "/api/v1/reports/abc": {
    get: op("viewer", {
      operationId: "abcReport",
      tags: ["Reports"],
      summary: "ABC classes by what went out in the last year, and the next count",
      responses: { "200": ok(ref("Abc")) },
    }),
  },
  "/api/v1/reports/flow": {
    get: op("viewer", {
      operationId: "flowReport",
      tags: ["Reports"],
      summary: "What came in and went out of each product",
      parameters: [query("from", "The first of this month by default.", day), query("to", "Today by default.", day)],
      responses: { "200": ok(ref("Flow")), "422": problem },
    }),
  },
  "/api/v1/exports/stock": {
    get: op("viewer", {
      operationId: "exportStock",
      tags: ["Reports"],
      summary: "The stock as CSV",
      description: "Separated and with decimals as the file's exports say, UTF-8 with a byte order mark.",
      responses: { "200": csv },
    }),
  },
  "/api/v1/exports/moves": {
    get: op("viewer", {
      operationId: "exportMoves",
      tags: ["Reports"],
      summary: "The movements as CSV",
      parameters: [query("from", "The first of this month by default.", day), query("to", "Today by default.", day)],
      responses: { "200": csv, "422": problem },
    }),
  },
  "/api/v1/imports": {
    post: op("editor", {
      operationId: "importCsv",
      tags: ["Reports"],
      summary: "Import products and opening stock from CSV",
      description:
        "Columns are found by their headers in English, Turkish or German: sku, name, unit, category, barcode, cost, min, max, tracking, warehouse, location, quantity, lot, expires. A new SKU adds a product; a known one changes the fields given. A quantity is received into the warehouse; a row received before is skipped.",
      requestBody: json(obj({ csv: str, filename: str, dryRun: bool }, ["csv"])),
      responses: { "200": ok(ref("ImportResult")), "400": problem, "409": problem, "413": problem, "422": problem },
    }),
    get: op("viewer", { operationId: "imports", tags: ["Reports"], summary: "The last imports", responses: { "200": ok(ref("ImportList")) } }),
  },

  "/api/v1/receipts": {
    post: op("user", {
      operationId: "receive",
      tags: ["Contracts"],
      summary: "For Purchasing: goods that arrived for an order",
      description:
        "Once by external_id: sending the same again answers 200 with the first receipt and existing: true. Each line's unitCost values the stock and becomes the product's cost.",
      requestBody: json(ref("ReceiptInput")),
      responses: {
        "201": ok(ref("ReceiptResult"), "Received."),
        "200": ok(ref("ReceiptResult"), "Received before."),
        "404": problem,
        "409": problem,
        "422": problem,
      },
    }),
  },
  "/api/v1/receipts/{id}": {
    get: op("user", {
      operationId: "receipt",
      tags: ["Contracts"],
      summary: "A receipt and its movements",
      parameters: id("receipt"),
      responses: { "200": ok(ref("Receipt")), "404": problem },
    }),
  },
  "/api/v1/stock": {
    get: op("user", {
      operationId: "stock",
      tags: ["Contracts"],
      summary: "For Purchasing and others: stock by product, warehouse, location and lot",
      parameters: [query("sku", "One product's SKU, id or barcode."), query("warehouse", "One warehouse.")],
      responses: { "200": ok(ref("Stock")), "404": problem, "422": problem },
    }),
  },
  "/api/v1/reorder": {
    get: op("user", {
      operationId: "reorder",
      tags: ["Contracts"],
      summary: "For Purchasing: what is under its minimum, and how much to order",
      parameters: [query("warehouse", "Only this warehouse's own minimums.")],
      responses: { "200": ok(ref("Reorder")), "422": problem },
    }),
  },

  "/healthz": { get: pub({ operationId: "healthz", tags: ["Product"], summary: "Alive", responses: { "200": ok(ref("Status")) } }) },
  "/readyz": {
    get: pub({ operationId: "readyz", tags: ["Product"], summary: "Ready", responses: { "200": ok(ref("Status")), "503": ok(ref("Status"), "Not ready.") } }),
  },
  "/metrics": {
    get: pub({
      operationId: "metrics",
      tags: ["Product"],
      summary: "Prometheus metrics",
      responses: { "200": { description: "Metrics.", content: { "text/plain": { schema: str } } } },
    }),
  },
};

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
const doc = {
  openapi: "3.1.0",
  info: {
    title: "OpenAsy Inventory",
    version,
    description:
      "Stock by product, warehouse, location and lot, changed only by movements in an append-only ledger: receipts, issues, transfers, adjustments, counts, and sales and returns from Invoices. Quantities are numbers of the product's unit; money is whole kuruş. Every member sees the stock, scans, receives, issues, moves and counts; viewers also see values and reports; editors keep the products and approve counts and adjustments, as do the approvers inventory.yaml names; admins also manage members and tokens.",
    license: { name: "AGPL-3.0-only", identifier: "AGPL-3.0-only" },
  },
  servers: [{ url: "/" }],
  security: SECURE,
  paths,
  components: {
    securitySchemes: {
      session: { type: "apiKey", in: "cookie", name: "openasy_session" },
      apiToken: { type: "http", scheme: "bearer", description: "An API token made under Settings, API tokens." },
      adminToken: { type: "http", scheme: "bearer", description: "Tests only." },
    },
    responses: { Problem: { description: "A problem (RFC 9457).", content: { "application/problem+json": { schema: ref("Problem") } } } },
    schemas,
  },
};

export const OPENAPI = doc;
const text = JSON.stringify(doc, null, 2) + "\n";
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop()!)) {
  writeFileSync(new URL("../openapi.json", import.meta.url), text);
  console.log("openapi.json written");
}
export const OPENAPI_TEXT = text;
