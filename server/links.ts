// The other products Inventory calls, each behind a small interface so the tests can point it at a fake. Requests are
// written to those products' openapi.json (the parts Inventory calls are copied in siblings.json, which the fakes check
// them with):
//
// - Invoices: goods that left with an issued invoice and came back with a credit note or a cancelled invoice, in order,
//   from GET /api/v1/stock-movements?after=<seq>; and, with `catalog: true`, its products marked as stock from
//   GET /api/v1/catalog, added here by their code.
//
// - Purchasing: goods received against its orders whose category goes to Inventory, in order, from
//   GET /api/v1/received?kind=stock&after=<seq>. Purchasing (or another tool) may also send a delivery with
//   POST /api/v1/receipts here, and reads what to order from GET /api/v1/reorder and the stock from GET /api/v1/stock
//   (see app.ts and the README).
import { isDay } from "./store.ts";

export class LinkError extends Error {
  /** true when sending the same again gives the same answer: a refused body or token. */
  readonly permanent: boolean;
  readonly status: number | null;
  constructor(message: string, status: number | null = null, permanent = false) {
    super(message);
    this.status = status;
    this.permanent = permanent;
  }
}

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown, max = 200): string | null =>
  (typeof v === "string" || typeof v === "number") && String(v).trim() ? String(v).trim().slice(0, max) : null;

async function request(f: typeof fetch, url: string, token: string | undefined, product: string): Promise<unknown> {
  if (!token) throw new LinkError(`The ${product} token is not set.`, null, true);
  let res: Response;
  try {
    res = await f(url, {
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
      redirect: "error",
    });
  } catch (err) {
    throw new LinkError(`${product} could not be reached: ${(err as Error).message}`);
  }
  const answer = await res.json().catch(() => null);
  if (!res.ok) {
    const detail = str(obj(answer)?.detail, 300);
    const permanent = res.status === 401 || res.status === 403 || res.status === 422 || res.status === 400;
    throw new LinkError(`${product} answered ${res.status}${detail ? `: ${detail}` : ""}`, res.status, permanent);
  }
  return answer;
}

// ------------------------------------------------------------------ Invoices

export interface SoldLine {
  /** Invoices' order of its stock movements; ask again from the last one read. */
  seq: number;
  invoice: string;
  /** The invoice's number, kept as the movement's reference. */
  number: string;
  /** The product's code in Invoices' catalog: the SKU here. */
  code: string;
  /** Below 0 left the stock; above 0 came back. */
  quantity: number;
  /** The UN/ECE unit code of the invoice's line. */
  unit: string;
  date: string;
}

export interface CatalogProduct {
  code: string;
  name: string;
  unit: string;
}

export interface InvoicesLink {
  stockMovements(after: number, limit: number): Promise<{ lines: SoldLine[]; next: number }>;
  /** Invoices' active products marked as stock. */
  catalog(): Promise<CatalogProduct[]>;
}

export function invoicesLink(o: { url: string; token: string | undefined; fetch?: typeof fetch }): InvoicesLink {
  const f = o.fetch ?? fetch;
  return {
    async stockMovements(after, limit) {
      const body = obj(
        await request(f, `${o.url}/api/v1/stock-movements?${new URLSearchParams({ after: String(after), limit: String(limit) })}`, o.token, "Invoices"),
      );
      if (!Array.isArray(body?.movements) || typeof body.next !== "number") throw new LinkError("Invoices' answer has no movements list.");
      const lines: SoldLine[] = [];
      for (const v of body.movements) {
        const m = obj(v);
        const code = str(m?.code, 64);
        if (!m || typeof m.seq !== "number" || !code || typeof m.quantity !== "number" || !m.quantity || !isDay(m.date)) continue;
        lines.push({
          seq: m.seq,
          invoice: str(m.invoice, 64) ?? "",
          number: str(m.number, 64) ?? "",
          code,
          quantity: m.quantity,
          unit: str(m.unit, 8) ?? "C62",
          date: m.date,
        });
      }
      return { lines, next: body.next };
    },
    async catalog() {
      const body = obj(await request(f, `${o.url}/api/v1/catalog`, o.token, "Invoices"));
      if (!Array.isArray(body?.items)) throw new LinkError("Invoices' answer has no items list.");
      const out: CatalogProduct[] = [];
      for (const v of body.items) {
        const i = obj(v);
        const code = str(i?.code, 64);
        const name = str(i?.name, 200);
        if (i && code && name && i.stock === true && i.active !== false) out.push({ code, name, unit: str(i.unit, 8) ?? "C62" });
      }
      return out;
    },
  };
}

// ------------------------------------------------------------------ Purchasing

export interface ReceivedLine {
  /** Purchasing's order of what it received; ask again from the last one read. */
  seq: number;
  /** Purchasing's receipt number, such as GRN-2026-0004. */
  receipt: string;
  receivedOn: string;
  order: string;
  currency: string;
  supplier: string;
  /** The SKU the order line names; null when it names none. */
  sku: string | null;
  description: string;
  /** The order line's unit as written there: pcs, kg, box. */
  unit: string;
  /** Minor units of the order's currency for one unit, without KDV. */
  unitPrice: number;
  /** Thousandths of the unit: 1500 is 1.5. */
  quantity: number;
  serials: string[];
}

export interface PurchasingLink {
  received(after: number, limit: number): Promise<{ lines: ReceivedLine[]; next: number }>;
}

export function purchasingLink(o: { url: string; token: string | undefined; fetch?: typeof fetch }): PurchasingLink {
  const f = o.fetch ?? fetch;
  return {
    async received(after, limit) {
      const query = new URLSearchParams({ after: String(after), kind: "stock", limit: String(limit) });
      const body = obj(await request(f, `${o.url}/api/v1/received?${query}`, o.token, "Purchasing"));
      if (!Array.isArray(body?.items) || typeof body.next !== "number") throw new LinkError("Purchasing's answer has no items list.");
      const lines: ReceivedLine[] = [];
      for (const v of body.items) {
        const x = obj(v);
        const line = obj(x?.line);
        if (!x || !line || typeof x.seq !== "number" || typeof x.quantity !== "number" || x.quantity <= 0 || !isDay(x.receivedOn)) continue;
        if (x.kind !== "stock") continue;
        lines.push({
          seq: x.seq,
          receipt: str(x.receipt, 64) ?? "",
          receivedOn: x.receivedOn,
          order: str(obj(x.order)?.number, 64) ?? "",
          currency: str(obj(x.order)?.currency, 3) ?? "TRY",
          supplier: str(obj(x.supplier)?.name, 200) ?? "",
          sku: str(line.sku, 64),
          description: str(line.description, 200) ?? "",
          unit: str(line.unit, 16) ?? "pcs",
          unitPrice: typeof line.unitPrice === "number" ? Math.max(0, Math.round(line.unitPrice)) : 0,
          quantity: Math.round(x.quantity),
          serials: Array.isArray(x.serials) ? x.serials.map((s) => str(s, 64)).filter((s): s is string => !!s) : [],
        });
      }
      return { lines, next: body.next };
    },
  };
}
