// The UI is an ordinary client of the public API (ADR 0014, 0018). Types follow openapi.json. Quantities are numbers of
// the product's unit and money whole kuruş, as the API gives them; the pages never add up money themselves.

export interface ProductLink {
  id: string;
  url: string;
}

export type Level = "ok" | "low" | "out";
export type Tracking = "none" | "lot" | "serial";
export type MoveType = "receipt" | "issue" | "transfer" | "adjustment" | "count" | "sale" | "return";

export interface Warehouse {
  id: string;
  name: string;
  locations: string[];
}
export interface Unit {
  code: string;
  name: string;
  decimals: number;
}

export interface Me {
  member: { id: string; name: string; email: string | null; role: string };
  canApprove: boolean;
  warehouses: Warehouse[];
  units: Unit[];
  reasons: { adjustment: string[]; issue: string[] };
  valuation: "average" | "fifo";
  negativeStock: boolean;
  blindCounts: boolean;
  adjustmentsOver: number | null;
  today: string;
}

export interface Summary {
  products: number;
  low: number;
  out: number;
  reorder: number;
  toApprove: number;
  openCounts: number;
  expiring: number;
  unmatched: number;
  value: number | null;
}

export interface ItemRef {
  id: string;
  sku: string;
  name: string;
  unit: string;
}
export interface LotRef {
  id: string;
  code: string;
  expires: string | null;
}
export interface Place {
  warehouse: string;
  location: string | null;
}

export interface Item {
  id: string;
  sku: string;
  name: string;
  category: string | null;
  unit: string;
  barcode: string | null;
  description: string | null;
  tracking: Tracking;
  expires: boolean;
  group: string | null;
  attributes: Record<string, string>;
  packs: Array<{ unit: string; factor: number; barcode: string | null }>;
  min: number | null;
  max: number | null;
  onHand: number;
  level: Level;
  warehouses: Array<{ warehouse: string; onHand: number; min: number | null; max: number | null; level: Level }>;
  cost: number | null;
  averageCost: number | null;
  value: number | null;
  source: "manual" | "import" | "invoices";
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Move {
  id: string;
  seq: number;
  batch: string;
  type: MoveType;
  item: ItemRef;
  lot: LotRef | null;
  from: Place | null;
  to: Place | null;
  quantity: number;
  value: number | null;
  reason: string | null;
  reference: string | null;
  partner: string | null;
  note: string | null;
  source: "manual" | "scan" | "purchasing" | "invoices" | "import" | "count" | "approval";
  reverses: string | null;
  reversedBy: string | null;
  by: string;
  date: string;
  at: string;
}

export interface ItemDetail extends Item {
  stock: Array<{ warehouse: string; location: string | null; lot: LotRef | null; quantity: number }>;
  lots: Array<{ id: string; code: string; expires: string | null; quantity: number }>;
  moves: Move[];
  class: "a" | "b" | "c";
  counted: Array<{ warehouse: string; at: string }>;
  variants: Array<ItemRef & { attributes: Record<string, string>; onHand: number }>;
}

export interface Lookup {
  kind: "item" | "pack" | "lot" | "location";
  item: ItemDetail | null;
  pack: { unit: string; factor: number } | null;
  lot: LotRef | null;
  location: { warehouse: string; location: string; stock: Array<{ item: ItemRef; lot: LotRef | null; quantity: number }> } | null;
}

export interface Adjustment {
  id: string;
  item: ItemRef;
  warehouse: string;
  location: string | null;
  lot: LotRef | null;
  quantity: number;
  value: number | null;
  reason: string;
  note: string | null;
  state: "pending" | "approved" | "rejected" | "applied";
  by: string;
  at: string;
  decidedBy: string | null;
  decidedAt: string | null;
  comment: string | null;
  batch: string | null;
  canDecide: boolean;
}

export interface MoveResult {
  batch: string | null;
  moves: Move[];
  adjustment: Adjustment | null;
}

export type CountState = "open" | "submitted" | "approved" | "cancelled";
export interface Count {
  id: string;
  number: number;
  warehouse: string;
  location: string | null;
  kind: "full" | "cycle" | "partial";
  state: CountState;
  blind: boolean;
  note: string | null;
  by: string;
  at: string;
  submittedBy: string | null;
  submittedAt: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  comment: string | null;
  lines: number;
  counted: number;
  differences: number | null;
  value: number | null;
  canDecide: boolean;
}
export interface CountLine {
  item: ItemRef & { barcode: string | null; tracking: Tracking };
  location: string | null;
  lot: LotRef | null;
  expected: number | null;
  counted: number | null;
  difference: number | null;
  value: number | null;
  by: string | null;
  at: string | null;
}
export interface CountDetail extends Count {
  items: CountLine[];
}

export interface ReorderLine {
  item: ItemRef & { category: string | null };
  warehouse: string | null;
  onHand: number;
  min: number;
  max: number | null;
  suggested: number;
  level: Level;
  unitCost: number | null;
  lastReceived: string | null;
}

export interface ValueReport {
  by: "warehouse" | "category" | "item";
  valuation: "average" | "fifo";
  total: number;
  rows: Array<{ id: string; label: string; quantity: number | null; value: number; items: number }>;
}
export interface SlowReport {
  days: number;
  items: Array<{ item: ItemRef; onHand: number; value: number | null; lastOut: string | null; lastIn: string | null }>;
}
export interface ExpiringReport {
  days: number;
  lots: Array<{ item: ItemRef; lot: LotRef; warehouse: string; location: string | null; quantity: number; value: number | null; expired: boolean }>;
}
export interface AbcReport {
  cycle: { a: number; b: number; c: number };
  classes: { a: number; b: number; c: number };
  items: Array<{
    item: ItemRef;
    class: "a" | "b" | "c";
    outValue: number | null;
    share: number;
    onHand: number;
    lastCounted: string | null;
    nextCount: string | null;
  }>;
}
export interface FlowReport {
  from: string;
  to: string;
  types: Array<{ type: MoveType; moves: number; value: number | null }>;
  items: Array<{ item: ItemRef; in: number; out: number; inValue: number | null; outValue: number | null }>;
}

export interface ImportResult {
  dryRun: boolean;
  added: number;
  changed: number;
  stocked: number;
  duplicates: number;
  skipped: number;
  problems: Array<{ line: number; error: string }>;
}
export interface ImportRow {
  id: string;
  filename: string | null;
  by: string;
  at: string;
  added: number;
  changed: number;
  stocked: number;
  skipped: number;
}

export interface LinkState {
  configured: boolean;
  okAt: string | null;
  errorAt: string | null;
  error: string | null;
}
/** A line another product gave that could not be applied yet. */
export interface Unmatched {
  id: string;
  code: string | null;
  quantity: number;
  unit: string;
  reference: string | null;
  date: string;
  reason: string;
}
export interface Integrations {
  invoices: LinkState & {
    url: string | null;
    warehouse: string | null;
    catalog: boolean | null;
    after: number;
    sales: number;
    unmatched: Unmatched[];
  };
  purchasing: LinkState & {
    url: string | null;
    warehouse: string | null;
    after: number;
    receipts: number;
    last: string | null;
    unmatched: Unmatched[];
  };
}

export interface FileState {
  path: string;
  appliedAt: string | null;
  error: string | null;
  warnings: string[];
}
export interface Settings {
  file: FileState | null;
  yaml: string;
  config: {
    timeZone: string;
    units: Unit[];
    warehouses: Warehouse[];
    valuation: "average" | "fifo";
    negativeStock: boolean;
    reasons: { adjustment: string[]; issue: string[] };
    approvals: { adjustmentsOver: number | null; approvers: string[] };
    counts: { blind: boolean; cycle: { a: number; b: number; c: number } };
    slowAfterDays: number;
    expiryWarnDays: number;
    exports: { separator: string; decimal: string };
    invoices: { url: string; everyMinutes: number; warehouse: string; catalog: boolean } | null;
    purchasing: { url: string; everyMinutes: number; warehouse: string; location: string | null } | null;
  } | null;
}

export class Unauthorized extends Error {}
export class MfaSetupRequired extends Error {}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string | null;
  constructor(status: number, message: string, code: string | null) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Calls the API with the session cookie; a problem's detail is the error's message. */
export async function api<R>(path: string, init: RequestInit = {}): Promise<R> {
  const res = await fetch(path, {
    ...init,
    credentials: "same-origin",
    headers: { accept: "application/json", ...(init.body && typeof init.body === "string" ? { "content-type": "application/json" } : {}), ...init.headers },
  });
  if (res.status === 401) throw new Unauthorized("Signed out.");
  if (res.status === 204) return undefined as R;
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    if (body?.code === "mfa-setup-required") throw new MfaSetupRequired(body.detail ?? "Add a second factor.");
    throw new ApiError(res.status, body?.detail ?? body?.title ?? `HTTP ${res.status}`, body?.code ?? null);
  }
  return body as R;
}
