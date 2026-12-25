import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OPENAPI_TEXT } from "../scripts/openapi.ts";
import { CALLS, extract, read } from "../scripts/siblings.ts";
import { catalogItem, soldLine } from "./fakes.ts";
import type { Actor } from "./store.ts";
import { ADMIN_TOKEN, ALI, DENIZ, FATMA, HAKAN, LINKED, seedItems, startApp, tokenOf, type TestApp } from "./test-app.ts";

// Contract tests (ADR 0024): every response the API sends must match openapi.json, and every operation is called.

type Spec = {
  info: { version: string };
  paths: Record<string, Record<string, { responses: Record<string, { $ref?: string; content?: Record<string, { schema: object }> }> }>>;
  components: { responses: Record<string, { content: Record<string, { schema: object }> }> };
};

const spec = JSON.parse(readFileSync(new URL("../openapi.json", import.meta.url), "utf8")) as Spec;
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

const ajv = new Ajv2020({ strict: false, validateFormats: false });
ajv.addSchema(spec, "openapi");

const docsDir = mkdtempSync(join(tmpdir(), "inventory-docs-"));
writeFileSync(join(docsDir, "index.html"), "<!doctype html><title>API</title>");

let app: TestApp;
let base: string;
const covered = new Set<string>();

beforeAll(async () => {
  app = await startApp({ version, openapi: spec, docsDir, settings: LINKED });
  base = app.base;
  app.fakes.state.catalog = [catalogItem("MUG-01", "Mug")];
  app.fakes.state.movements = [soldLine(1, "MUG-01", -2), soldLine(2, "NOPE", -1)];
  await app.x.tick();
});
afterAll(() => app.close());

async function call(method: string, path: string, init: RequestInit = {}, concrete = path) {
  const res = await fetch(base + concrete, { ...init, method, redirect: "manual" });
  const operation = spec.paths[path]?.[method.toLowerCase()];
  expect(operation, `${method} ${path} is not in openapi.json`).toBeDefined();
  covered.add(`${method} ${path}`);
  const declared = operation!.responses[String(res.status)];
  expect(declared, `${method} ${concrete} answered ${res.status}, which openapi.json does not list`).toBeDefined();
  const shared = declared!.$ref?.split("/").pop();
  const response = shared ? spec.components.responses[shared]! : declared!;
  const at = shared
    ? `openapi#/components/responses/${shared}`
    : `openapi#/paths/${path.replaceAll("/", "~1").replaceAll("{", "%7B").replaceAll("}", "%7D")}/${method.toLowerCase()}/responses/${res.status}`;
  if (!response.content) {
    await res.arrayBuffer();
    expect(res.headers.get("content-length") ?? "0", `${method} ${path} ${res.status} should have no body`).toBe("0");
    return { res, body: undefined as any };
  }
  const type = res.headers.get("content-type")!.split(";")[0]!;
  expect(response.content?.[type], `${method} ${path} ${res.status} sent ${type}, which openapi.json does not list`).toBeDefined();
  const body = type.endsWith("json") ? await res.json() : await res.text();
  const validate = ajv.getSchema(`${at}/content/${type.replace("/", "~1")}/schema`)!;
  expect(validate(body), `${method} ${concrete}: ${JSON.stringify(validate.errors)}`).toBe(true);
  return { res, body: body as any };
}

const as = (who: Actor | "admin", b?: unknown) => ({
  headers: { authorization: `Bearer ${who === "admin" ? ADMIN_TOKEN : tokenOf(who)}`, "content-type": "application/json" },
  ...(b !== undefined && { body: typeof b === "string" ? b : JSON.stringify(b) }),
});
const anon = (b?: unknown) => ({ headers: { "content-type": "application/json" }, ...(b !== undefined && { body: JSON.stringify(b) }) });

describe("openapi.json", () => {
  it("is what scripts/openapi.ts writes, with the version of this release", () => {
    expect(readFileSync(new URL("../openapi.json", import.meta.url), "utf8")).toBe(OPENAPI_TEXT);
    expect(spec.info.version).toBe(version);
  });

  it("is served with the running version and the sign-in routes", async () => {
    const served = (await (await fetch(`${base}/api/openapi.json`)).json()) as Spec;
    expect(served.info.version).toBe(version);
    expect(Object.keys(served.paths).filter((p) => !p.startsWith("/api/v1/auth/"))).toEqual(Object.keys(spec.paths));
    expect(served.paths["/api/v1/auth/login"]).toBeDefined();
  });

  it("serves the API reference at /api/docs/", async () => {
    expect((await fetch(`${base}/api/docs`, { redirect: "manual" })).headers.get("location")).toBe("/api/docs/");
    expect((await fetch(`${base}/api/docs/`)).headers.get("content-type")).toContain("text/html");
  });
});

describe("the other products' contracts", () => {
  // siblings.json is what the fakes check Inventory's requests with. Where the other products are checked out next to
  // this one, it must be what their openapi.json says now.
  const here = Object.keys(CALLS).every((p) => existsSync(new URL(`../../${p}/openapi.json`, import.meta.url)));
  it.skipIf(!here)("siblings.json is what the other products' openapi.json say", () => {
    const copy = JSON.parse(readFileSync(new URL("./siblings.json", import.meta.url), "utf8")) as Record<string, unknown>;
    for (const [product, calls] of Object.entries(CALLS))
      expect(copy[product], `${product}: run node scripts/siblings.ts`).toEqual(extract(read(product), calls));
  });

  it("Invoices' sales and Purchasing's receipts were read in order", () => {
    expect(app.fakes.calls("purchasing").map((c) => `${c.path}${c.query}`)).toEqual(["/api/v1/received?after=0&kind=stock&limit=500"]);
    expect(app.fakes.calls("invoices").map((c) => `${c.path}${c.query}`)).toEqual(["/api/v1/catalog", "/api/v1/stock-movements?after=0&limit=500"]);
  });
});

describe("responses match openapi.json", () => {
  const ids: Record<string, string> = {};

  it("product and health", async () => {
    await call("GET", "/api/v1/version");
    for (const p of ["/api/v1/products", "/api/v1/me", "/api/v1/summary"]) {
      await call("GET", p, as(ALI));
      await call("GET", p, {});
    }
    await call("GET", "/api/v1/summary", as(HAKAN));
    await call("GET", "/api/v1/me", as("admin"));
    for (const p of ["/api/v1/settings", "/api/v1/integrations"]) {
      await call("GET", p, as(HAKAN));
      await call("GET", p, as(ALI));
    }
    await call("GET", "/healthz");
    await call("GET", "/readyz");
    await call("GET", "/metrics");
  });

  it("products and lookups", async () => {
    const { cable, serum, laptop } = await seedItems(app);
    Object.assign(ids, { cable: cable.id, serum: serum.id, laptop: laptop.id });
    await call(
      "POST",
      "/api/v1/items",
      as(FATMA, { sku: "TS-M", name: "T-shirt M", group: "T-shirt", attributes: { size: "M" }, reorder: [{ warehouse: "ank", min: 5 }] }),
    );
    await call("POST", "/api/v1/items", as(FATMA, { sku: "TS-M", name: "Again" }));
    await call("POST", "/api/v1/items", as(FATMA, { sku: "x y", name: "Spaces" }));
    await call("POST", "/api/v1/items", as(ALI, { sku: "A", name: "A" }));
    await call("GET", "/api/v1/items", as(ALI));
    await call("GET", "/api/v1/items", as(HAKAN), "/api/v1/items?q=cable&level=out&warehouse=ist&status=all");
    await call("GET", "/api/v1/items", as(HAKAN), "/api/v1/items?status=gone");
    await call("GET", "/api/v1/items/{id}", as(ALI), "/api/v1/items/CBL-USB-C");
    await call("GET", "/api/v1/items/{id}", as(HAKAN), "/api/v1/items/TS-M");
    await call("GET", "/api/v1/items/{id}", as(ALI), "/api/v1/items/nope");
    await call(
      "PATCH",
      "/api/v1/items/{id}",
      as(FATMA, { description: "Braided", reorder: [{ warehouse: "ist", min: 10, max: 60 }] }),
      `/api/v1/items/${cable.id}`,
    );
    await call("PATCH", "/api/v1/items/{id}", as(FATMA, { min: 10, max: 5 }), `/api/v1/items/${cable.id}`);
    await call("PATCH", "/api/v1/items/{id}", as(FATMA, { name: "x" }), "/api/v1/items/nope");
    await call("GET", "/api/v1/lookup", as(ALI), "/api/v1/lookup?code=8690000000029");
    await call("GET", "/api/v1/lookup", as(ALI), "/api/v1/lookup?code=ist/A-01");
    await call("GET", "/api/v1/lookup", as(ALI), "/api/v1/lookup?code=nothing");
    await call("GET", "/api/v1/lookup", as(ALI), "/api/v1/lookup?code=");
    const gone = await call("POST", "/api/v1/items", as(FATMA, { sku: "GONE", name: "Gone" }));
    await call("DELETE", "/api/v1/items/{id}", as(FATMA), `/api/v1/items/${gone.body.id}`);
    await call("DELETE", "/api/v1/items/{id}", as(FATMA), "/api/v1/items/nope");
  });

  it("the ledger", async () => {
    const r = await call(
      "POST",
      "/api/v1/moves",
      as(ALI, { type: "receipt", item: "CBL-USB-C", quantity: 30, unitCost: 4000, warehouse: "ist", location: "A-01" }),
    );
    ids.receipt = r.body.moves[0].id;
    await call("POST", "/api/v1/moves", as(ALI, { type: "receipt", item: ids.serum!, quantity: 6, lot: "L1", expires: "2026-11-20", warehouse: "ist" }));
    await call("POST", "/api/v1/moves", as(ALI, { type: "receipt", item: ids.laptop!, quantity: 1, serials: ["S1"], scanned: true }));
    await call("POST", "/api/v1/moves", as(ALI, { type: "receipt", item: "nope", quantity: 1 }));
    await call("POST", "/api/v1/moves", as(ALI, { type: "gift", item: "CBL-USB-C", quantity: 1 }));
    await call("POST", "/api/v1/moves", as(ALI, { type: "issue", item: "CBL-USB-C", quantity: 2, reason: "Sample", warehouse: "ist" }));
    await call("POST", "/api/v1/moves", as(ALI, { type: "issue", item: "CBL-USB-C", quantity: 200, reason: "Sample", warehouse: "ist" }));
    await call("POST", "/api/v1/moves", as(ALI, { type: "transfer", item: "CBL-USB-C", quantity: 5, warehouse: "ist", to: { warehouse: "ank" } }));
    await call(
      "POST",
      "/api/v1/moves",
      as(ALI, { type: "adjustment", item: "CBL-USB-C", quantity: -1, reason: "Damaged", warehouse: "ist", location: "A-01" }),
    );
    await call("POST", "/api/v1/moves", as(ALI, { type: "adjustment", item: "CBL-USB-C", quantity: 0, reason: "Found", warehouse: "ist" }));
    const pending = await call(
      "POST",
      "/api/v1/moves",
      as(ALI, { type: "adjustment", item: "CBL-USB-C", quantity: -22, reason: "Lost", warehouse: "ist", location: "A-01" }),
    );
    ids.pending = pending.body.adjustment.id;
    const other = await call("POST", "/api/v1/moves", as(FATMA, { type: "adjustment", item: "CBL-USB-C", quantity: 30, reason: "Found", warehouse: "ist" }));
    ids.other = other.body.adjustment.id;
    await call("GET", "/api/v1/moves", as(ALI));
    await call(
      "GET",
      "/api/v1/moves",
      as(HAKAN),
      `/api/v1/moves?item=CBL-USB-C&warehouse=ist&type=receipt,issue&from=2026-11-01&to=2026-11-30&limit=2&before=99`,
    );
    await call("GET", "/api/v1/moves", as(HAKAN), "/api/v1/moves?type=gift");
    await call("GET", "/api/v1/moves", as(HAKAN), "/api/v1/moves?item=nope");
    await call("GET", "/api/v1/moves/{id}", as(ALI), `/api/v1/moves/${ids.receipt}`);
    await call("GET", "/api/v1/moves/{id}", as(ALI), "/api/v1/moves/nope");
    const extra = await call("POST", "/api/v1/moves", as(ALI, { type: "receipt", item: "CBL-USB-C", quantity: 1, warehouse: "ank" }));
    await call("POST", "/api/v1/moves/{id}/reverse", as(FATMA, { reason: "Wrong warehouse" }), `/api/v1/moves/${extra.body.moves[0].id}/reverse`);
    await call("POST", "/api/v1/moves/{id}/reverse", as(FATMA, { reason: "Again" }), `/api/v1/moves/${extra.body.moves[0].id}/reverse`);
    await call("POST", "/api/v1/moves/{id}/reverse", as(FATMA, {}), `/api/v1/moves/${extra.body.moves[0].id}/reverse`);
    await call("POST", "/api/v1/moves/{id}/reverse", as(FATMA, { reason: "x" }), "/api/v1/moves/nope/reverse");
  });

  it("approvals and counts", async () => {
    await call("GET", "/api/v1/adjustments", as(DENIZ));
    await call("GET", "/api/v1/adjustments", as(HAKAN), "/api/v1/adjustments?state=all");
    await call("GET", "/api/v1/adjustments", as(HAKAN), "/api/v1/adjustments?state=maybe");
    await call("POST", "/api/v1/adjustments/{id}/approve", as(ALI, {}), `/api/v1/adjustments/${ids.pending}/approve`);
    await call("POST", "/api/v1/adjustments/{id}/reject", as(DENIZ, {}), `/api/v1/adjustments/${ids.pending}/reject`);
    await call("POST", "/api/v1/adjustments/{id}/approve", as(DENIZ, { comment: "Seen" }), `/api/v1/adjustments/${ids.pending}/approve`);
    await call("POST", "/api/v1/adjustments/{id}/approve", as(DENIZ), `/api/v1/adjustments/${ids.pending}/approve`);
    await call("POST", "/api/v1/adjustments/{id}/reject", as(DENIZ, { comment: "No such box" }), `/api/v1/adjustments/${ids.other}/reject`);
    await call("POST", "/api/v1/adjustments/{id}/approve", as(DENIZ), "/api/v1/adjustments/nope/approve");

    const c = await call("POST", "/api/v1/counts", as(ALI, { warehouse: "ist", kind: "full", note: "Year end" }));
    ids.count = c.body.id;
    await call("POST", "/api/v1/counts", as(ALI, { warehouse: "ist", kind: "partial" }));
    await call("POST", "/api/v1/counts", as(ALI, { warehouse: "ist", kind: "partial", items: ["nope"] }));
    await call("GET", "/api/v1/counts", as(ALI));
    await call("GET", "/api/v1/counts", as(ALI), "/api/v1/counts?state=nope");
    await call("GET", "/api/v1/counts/{id}", as(DENIZ), `/api/v1/counts/${ids.count}`);
    await call("GET", "/api/v1/counts/{id}", as(ALI), "/api/v1/counts/1");
    await call("GET", "/api/v1/counts/{id}", as(ALI), "/api/v1/counts/nope");
    await call("POST", "/api/v1/counts/{id}/submit", as(ALI), `/api/v1/counts/${ids.count}/submit`);
    await call(
      "PUT",
      "/api/v1/counts/{id}/lines",
      as(ALI, { item: "CBL-USB-C", location: "A-01", counted: 1, add: true }),
      `/api/v1/counts/${ids.count}/lines`,
    );
    await call("PUT", "/api/v1/counts/{id}/lines", as(ALI, { item: "CBL-USB-C", location: "A-01", counted: -1 }), `/api/v1/counts/${ids.count}/lines`);
    await call("PUT", "/api/v1/counts/{id}/lines", as(ALI, { item: "nope", counted: 1 }), `/api/v1/counts/${ids.count}/lines`);
    await call("POST", "/api/v1/counts/{id}/submit", as(ALI), `/api/v1/counts/${ids.count}/submit`);
    await call("PUT", "/api/v1/counts/{id}/lines", as(ALI, { item: "CBL-USB-C", counted: 2 }), `/api/v1/counts/${ids.count}/lines`);
    await call("POST", "/api/v1/counts/{id}/return", as(DENIZ, {}), `/api/v1/counts/${ids.count}/return`);
    await call("POST", "/api/v1/counts/{id}/return", as(DENIZ, { comment: "Again" }), `/api/v1/counts/${ids.count}/return`);
    await call("POST", "/api/v1/counts/{id}/submit", as(ALI), `/api/v1/counts/${ids.count}/submit`);
    await call("POST", "/api/v1/counts/{id}/approve", as(ALI, {}), `/api/v1/counts/${ids.count}/approve`);
    await call("POST", "/api/v1/counts/{id}/approve", as(FATMA, { comment: "Thanks" }), `/api/v1/counts/${ids.count}/approve`);
    await call("POST", "/api/v1/counts/{id}/return", as(FATMA, { comment: "Late" }), `/api/v1/counts/${ids.count}/return`);
    const spare = await call("POST", "/api/v1/counts", as(ALI, { warehouse: "ank", kind: "partial", category: "Cables" }));
    await call("DELETE", "/api/v1/counts/{id}", as(DENIZ), `/api/v1/counts/${spare.body.id}`);
    await call("DELETE", "/api/v1/counts/{id}", as(ALI), `/api/v1/counts/${spare.body.id}`);
    await call("DELETE", "/api/v1/counts/{id}", as(ALI), `/api/v1/counts/${spare.body.id}`);
    await call("DELETE", "/api/v1/counts/{id}", as(ALI), "/api/v1/counts/nope");
  });

  it("reports, the export and the import", async () => {
    for (const by of ["warehouse", "category", "item"]) await call("GET", "/api/v1/reports/value", as(HAKAN), `/api/v1/reports/value?by=${by}`);
    await call("GET", "/api/v1/reports/value", as(HAKAN), "/api/v1/reports/value?by=colour");
    await call("GET", "/api/v1/reports/slow", as(HAKAN));
    await call("GET", "/api/v1/reports/slow", as(HAKAN), "/api/v1/reports/slow?days=0");
    await call("GET", "/api/v1/reports/expiring", as(ALI), "/api/v1/reports/expiring?days=60");
    await call("GET", "/api/v1/reports/expiring", as(ALI), "/api/v1/reports/expiring?days=x");
    await call("GET", "/api/v1/reports/abc", as(HAKAN));
    await call("GET", "/api/v1/reports/abc", as(ALI));
    await call("GET", "/api/v1/reports/flow", as(HAKAN), "/api/v1/reports/flow?from=2026-11-01&to=2026-11-30");
    await call("GET", "/api/v1/reports/flow", as(HAKAN), "/api/v1/reports/flow?from=2026-12-01&to=2026-11-30");
    await call("GET", "/api/v1/exports/stock", as(HAKAN));
    await call("GET", "/api/v1/exports/moves", as(HAKAN), "/api/v1/exports/moves?from=2026-11-01");
    await call("GET", "/api/v1/exports/moves", as(HAKAN), "/api/v1/exports/moves?from=x");
    const csv = "sku;name;quantity\nKLV-01;Klavye;3\nBAD;;1\n";
    await call("POST", "/api/v1/imports", as(FATMA, { csv, dryRun: true }));
    await call("POST", "/api/v1/imports", as(FATMA, { csv, filename: "stok.csv" }));
    await call("POST", "/api/v1/imports", as(FATMA, { csv: "sku;name\nBAD2;\n" }));
    await call("POST", "/api/v1/imports", as(FATMA, { csv: "name\nx" }));
    await call("POST", "/api/v1/imports", as(FATMA, "{"));
    await call("POST", "/api/v1/imports", as(FATMA, { csv: "x".repeat(10 * 1024 * 1024) }));
    await call("GET", "/api/v1/imports", as(HAKAN));
  });

  it("what Purchasing calls", async () => {
    const receipt = {
      external_id: "purchasing-delivery-1",
      reference: "PO-1",
      supplier: "Anadolu Kablo",
      lines: [{ sku: "CBL-USB-C", quantity: 2, unit: "BX", unitCost: 4200 }],
    };
    const r = await call("POST", "/api/v1/receipts", as(ALI, receipt));
    await call("POST", "/api/v1/receipts", as(ALI, receipt));
    await call("POST", "/api/v1/receipts", as(ALI, { lines: [] }));
    await call("POST", "/api/v1/receipts", as(ALI, { lines: [{ sku: "nope", quantity: 1 }] }));
    await call("POST", "/api/v1/receipts", as(ALI, { lines: [{ sku: "LT-14", quantity: 1, serials: ["S1"] }] }));
    await call("GET", "/api/v1/receipts/{id}", as(ALI), `/api/v1/receipts/${r.body.id}`);
    await call("GET", "/api/v1/receipts/{id}", as(ALI), "/api/v1/receipts/nope");
    await call("GET", "/api/v1/stock", as(HAKAN));
    await call("GET", "/api/v1/stock", as(ALI), "/api/v1/stock?sku=CBL-USB-C&warehouse=ist");
    await call("GET", "/api/v1/stock", as(ALI), "/api/v1/stock?sku=nope");
    await call("GET", "/api/v1/stock", as(ALI), "/api/v1/stock?warehouse=izm");
    await call("GET", "/api/v1/reorder", as(ALI));
    await call("GET", "/api/v1/reorder", as(ALI), "/api/v1/reorder?warehouse=ank");
    await call("GET", "/api/v1/reorder", as(ALI), "/api/v1/reorder?warehouse=izm");
    await call("GET", "/api/v1/reorder", anon());
  });

  it("covers every operation in openapi.json", () => {
    const all = Object.entries(spec.paths).flatMap(([path, ops]) => Object.keys(ops).map((m) => `${m.toUpperCase()} ${path}`));
    expect([...covered].sort()).toEqual(all.sort());
  });
});
