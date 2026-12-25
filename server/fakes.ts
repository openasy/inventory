// A fake of what Inventory talks to, on one local HTTP server, for the tests and the end-to-end run: Invoices and
// Purchasing. It checks the bearer token and answers in the shapes those products' own openapi.json give (the copy in
// siblings.json), checked against them. They are not the real products: what passes here is tested against this fake
// and those files only.
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";

type Doc = {
  version: string;
  operations: Record<string, { requestBody?: any; responses: Record<string, any> }>;
  components: { schemas: object; responses: Record<string, any> };
};
const siblings = JSON.parse(readFileSync(new URL("./siblings.json", import.meta.url), "utf8")) as Record<"invoices" | "purchasing", Doc>;

export const TOKENS = { invoices: "invoices-token-for-inventory", purchasing: "purchasing-token-for-inventory" };

type Product = keyof typeof siblings;
const ajv = new Ajv2020({ strict: false, validateFormats: false, allErrors: true });
for (const [p, doc] of Object.entries(siblings)) ajv.addSchema({ $id: `sibling:${p}`, components: doc.components, operations: doc.operations });

/** The schema of an operation's request body, or of one of its answers, as the product's openapi.json gives it. */
export function schemaOf(product: Product, operation: string, part: "request" | number): ValidateFunction {
  const op = siblings[product].operations[operation];
  if (!op) throw new Error(`${operation} is not in siblings.json for ${product}`);
  let schema: unknown;
  if (part === "request") schema = op.requestBody.content["application/json"].schema;
  else {
    let r = op.responses[String(part)];
    if (!r) throw new Error(`${product} ${operation} lists no ${part} answer`);
    if (r.$ref) r = siblings[product].components.responses[r.$ref.split("/").pop()];
    schema = (r.content["application/json"] ?? r.content["application/problem+json"]).schema;
  }
  const prefixed = JSON.parse(JSON.stringify(schema).replaceAll('"#/components/', `"sibling:${product}#/components/`));
  return ajv.compile(prefixed);
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req as AsyncIterable<Buffer>) chunks.push(c);
  return Buffer.concat(chunks).toString("utf8");
}

const AT = "2026-11-02T09:00:00.000Z";

/** A product as Invoices' openapi.json writes one in its catalog. */
export const catalogItem = (code: string, name: string, o: { unit?: string; stock?: boolean; active?: boolean } = {}) => ({
  id: `cat-${code}`,
  code,
  name,
  unit: o.unit ?? "C62",
  unitPrice: 100000,
  currency: "TRY",
  kdvRate: 20,
  withholding: null,
  exemption: null,
  stock: o.stock ?? true,
  active: o.active ?? true,
  createdAt: AT,
  updatedAt: AT,
});

/** A line that left with an invoice (quantity below 0) or came back (above 0), as Invoices writes one. */
export const soldLine = (seq: number, code: string, quantity: number, o: { number?: string; unit?: string; date?: string } = {}) => ({
  seq,
  invoice: `inv-${seq}`,
  number: o.number ?? `ABC2026000000${String(seq).padStart(3, "0")}`,
  product: `cat-${code}`,
  code,
  quantity,
  unit: o.unit ?? "C62",
  date: o.date ?? "2026-11-03",
  at: AT,
});

/** A line Purchasing received, as its feed gives it: quantities in thousandths, prices in minor units. */
export const receivedLine = (
  seq: number,
  sku: string | null,
  quantity: number,
  o: { unit?: string; unitPrice?: number; currency?: string; serials?: string[]; kind?: "stock" | "asset"; description?: string } = {},
) => ({
  seq,
  id: `rl-${seq}`,
  kind: o.kind ?? "stock",
  receipt: `GR-2026-${String(seq).padStart(4, "0")}`,
  receivedOn: "2026-11-02",
  receivedBy: "Ali Demir",
  order: { id: "po-31", number: "PO-2026-0031", currency: o.currency ?? "TRY" },
  supplier: { id: "s-1", name: "Anadolu Kablo", taxNumber: null },
  request: { id: "pr-41", number: "PR-2026-0041", requester: { name: "Ali Demir", email: "ali@example.com" }, department: null },
  category: { id: "office", name: "Office supplies" },
  line: { id: `ol-${seq}`, description: o.description ?? sku ?? "Something", sku, unit: o.unit ?? "pcs", unitPrice: o.unitPrice ?? 4200 },
  quantity: quantity * 1000,
  serials: o.serials ?? [],
});

export interface Call {
  product: string;
  method: string;
  path: string;
  query: string;
  json: any;
}

export async function startFakes({ port = 0, host = "127.0.0.1" }: { port?: number; host?: string } = {}) {
  const state = {
    calls: [] as Call[],
    /** The next answers of a product, by status, before its usual one: [503] makes the next call fail once. */
    fail: { invoices: [] as number[], purchasing: [] as number[] },
    movements: [] as Array<ReturnType<typeof soldLine>>,
    catalog: [] as Array<ReturnType<typeof catalogItem>>,
    received: [] as Array<ReturnType<typeof receivedLine>>,
  };

  const validators = {
    movements: schemaOf("invoices", "GET /api/v1/stock-movements", 200),
    catalog: schemaOf("invoices", "GET /api/v1/catalog", 200),
    received: schemaOf("purchasing", "GET /api/v1/received", 200),
  };

  const send = (res: ServerResponse, status: number, data: unknown, check?: ValidateFunction) => {
    if (check && !check(data)) throw new Error(`the fake's own answer does not match openapi.json: ${JSON.stringify(check.errors)}`);
    const text = JSON.stringify(data);
    res
      .writeHead(status, { "content-type": status >= 400 ? "application/problem+json" : "application/json", "content-length": Buffer.byteLength(text) })
      .end(text);
  };
  const problem = (res: ServerResponse, status: number, code: string, detail: string) =>
    send(res, status, { type: `https://openasy.github.io/problems/${code}`, title: code, status, code, detail });

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const [, product, ...rest] = url.pathname.split("/");
    const path = `/${rest.join("/")}`;
    const raw = await readBody(req);
    let json: any = null;
    try {
      json = raw ? JSON.parse(raw) : null;
    } catch {
      json = null;
    }
    // For the end-to-end run, where the fake is in a container of its own: add what Invoices issued or Purchasing received.
    if (product === "_state" && req.method === "POST") {
      if (Array.isArray(json?.movements)) state.movements.push(...json.movements);
      if (Array.isArray(json?.catalog)) state.catalog.push(...json.catalog);
      if (Array.isArray(json?.received)) state.received.push(...json.received);
      return send(res, 200, { movements: state.movements.length, catalog: state.catalog.length });
    }
    state.calls.push({ product: product!, method: req.method!, path, query: url.search, json });
    if (!(product! in TOKENS)) return problem(res, 404, "not-found", `${product} is not faked.`);
    if (req.headers.authorization !== `Bearer ${TOKENS[product as Product]}`) return problem(res, 401, "invalid-token", "Wrong token.");
    const failing = state.fail[product as Product];
    if (failing.length) return problem(res, failing.shift()!, "unavailable", "The fake was told to fail.");
    const key = `${req.method} ${product}${path}`;
    try {
      switch (key) {
        case "GET invoices/api/v1/stock-movements": {
          const after = Number(url.searchParams.get("after") ?? 0);
          const limit = Number(url.searchParams.get("limit") ?? 500);
          if (!Number.isInteger(after) || !Number.isInteger(limit) || limit < 1 || limit > 1000)
            return problem(res, 422, "invalid-body", "after and limit are whole numbers.");
          const movements = state.movements.filter((m) => m.seq > after).slice(0, limit);
          return send(res, 200, { movements, next: movements.at(-1)?.seq ?? after }, validators.movements);
        }
        case "GET purchasing/api/v1/received": {
          const after = Number(url.searchParams.get("after") ?? 0);
          const limit = Number(url.searchParams.get("limit") ?? 100);
          const kind = url.searchParams.get("kind") ?? "all";
          if (!Number.isInteger(after) || !Number.isInteger(limit) || limit < 1 || limit > 500 || !["stock", "asset", "all"].includes(kind))
            return problem(res, 422, "invalid-body", "after, kind or limit is wrong.");
          const items = state.received.filter((r) => r.seq > after && (kind === "all" || r.kind === kind)).slice(0, limit);
          return send(res, 200, { items, next: items.at(-1)?.seq ?? after }, validators.received);
        }
        case "GET invoices/api/v1/catalog":
          return send(res, 200, { items: state.catalog.filter((c) => c.active) }, validators.catalog);
      }
    } catch (err) {
      return problem(res, 500, "internal-error", String(err));
    }
    problem(res, 404, "not-found", `${key} is not faked.`);
  });
  await new Promise<void>((resolve) => server.listen(port, host, resolve));
  const base = `http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${(server.address() as AddressInfo).port}`;
  return {
    base,
    state,
    calls: (product: string) => state.calls.filter((c) => c.product === product),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
export type Fakes = Awaited<ReturnType<typeof startFakes>>;
