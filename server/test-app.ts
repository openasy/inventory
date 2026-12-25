// Starts the app on a random port for tests, with a fake of Invoices and Purchasing, and a token for each member so a test calls the
// API as that person.
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createAuth } from "@openasy/auth";
import { createApp, type AppOptions } from "./app.ts";
import { parseConfig } from "./config.ts";
import { openDb } from "./db.ts";
import { startFakes, TOKENS } from "./fakes.ts";
import { createInventory } from "./inventory.ts";
import { createReports } from "./reports.ts";
import type { Actor } from "./store.ts";

export const ADMIN_TOKEN = "test-admin-token";

/**
 * Members of the test install. Ali and Deniz work in the warehouse; Deniz is the depot's chief, whom the file names as
 * an approver; Hakan reads everything; Fatma is an editor who keeps the products; Selin is an admin.
 */
export const ALI: Actor = { id: "user-ali", name: "Ali Demir", role: "user", email: "ali@example.com" };
export const DENIZ: Actor = { id: "user-deniz", name: "Deniz Kaya", role: "user", email: "depo@example.com" };
export const HAKAN: Actor = { id: "user-hakan", name: "Hakan Yıldız", role: "viewer", email: "hakan@example.com" };
export const FATMA: Actor = { id: "user-fatma", name: "Fatma Şen", role: "editor", email: "fatma@example.com" };
export const SELIN: Actor = { id: "user-selin", name: "Selin Aydın", role: "admin", email: "selin@example.com" };
export const MEMBERS = [ALI, DENIZ, HAKAN, FATMA, SELIN];
export const tokenOf = (a: Actor) => `test-token-${a.id}`;

/** The settings file the tests start with. */
export const SETTINGS = `
time_zone: Europe/Istanbul
units:
  C62: { name: piece }
  KGM: { name: kg, decimals: 3 }
  BX: { name: box }
warehouses:
  ist: { name: Istanbul, locations: [A-01, A-02, B-01] }
  ank: { name: Ankara }
valuation: average
negative_stock: false
reasons:
  adjustment: [Damaged, Lost, Found, Correction]
  issue: [Internal use, Sample]
approvals: { adjustments_over: 1000, approvers: [depo@example.com] }
counts: { blind: true, cycle: { a: 30d, b: 90d, c: 180d } }
reorder: { slow_after: 90d }
expiry: { warn_before: 30d }
`;

/** The settings with Invoices and Purchasing linked; FAKES is the fake's address. */
export const LINKED =
  SETTINGS +
  "invoices: { url: FAKES/invoices, token: INVOICES_TOKEN, every: 5m, warehouse: ist, catalog: true }\n" +
  "purchasing: { url: FAKES/purchasing, token: PURCHASING_TOKEN, every: 5m, warehouse: ist, location: A-01 }\n";

/** A clock the test moves by hand: Monday 2 November 2026, 09:00 in Istanbul. */
export function fakeClock(start = Date.parse("2026-11-02T06:00:00Z")) {
  let t = start;
  return Object.assign(() => t, { advance: (ms: number) => void (t += ms), set: (ms: number) => void (t = ms) });
}

export async function startApp(opts: Partial<AppOptions> & { version?: string; settings?: string } = {}) {
  const fakes = await startFakes();
  const db = openDb(":memory:");
  const { settings = SETTINGS, version = "0.1.0", ...rest } = opts;
  const clock = fakeClock();
  let handler: RequestListener = (_req, res) => res.writeHead(503).end();
  const server: Server = createServer((req, res) => handler(req, res));
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  const auth = createAuth({ db, product: "inventory", productName: "OpenAsy Inventory", origin: base, users: true });
  for (const m of MEMBERS)
    db.prepare("INSERT INTO auth_users (id, email, name, role, status, created_at) VALUES (?, ?, ?, ?, 'active', ?)").run(
      m.id,
      m.email,
      m.name,
      m.role,
      new Date().toISOString(),
    );
  const x = createInventory(db, { env: { INVOICES_TOKEN: TOKENS.invoices, PURCHASING_TOKEN: TOKENS.purchasing }, clock });
  const text = settings.replaceAll("FAKES", fakes.base);
  x.setConfig(parseConfig(text), text);
  const reports = createReports(x);
  const testTokens = Object.fromEntries(MEMBERS.map((m) => [tokenOf(m), m]));
  handler = createApp({ db, inventory: x, reports, auth, adminToken: ADMIN_TOKEN, testTokens, version, ...rest });

  /** Calls the API as a member (or the admin token), with a JSON body. */
  const as = (who: Actor | "admin" | null) => async (method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (who) headers.authorization = `Bearer ${who === "admin" ? ADMIN_TOKEN : tokenOf(who)}`;
    const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const type = res.headers.get("content-type") ?? "";
    const data = type.includes("json") ? await res.json() : type.startsWith("text/") ? await res.text() : null;
    return { status: res.status, body: data as any, headers: res.headers };
  };
  const close = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fakes.close();
  };
  return { db, x, reports, auth, base, as, clock, fakes, close };
}

export type TestApp = Awaited<ReturnType<typeof startApp>>;

/**
 * Products made by Fatma: a cable sold by the piece and the box of 12 with a minimum of 20, a serum tracked by lot with
 * an expiry, and a laptop tracked by serial number.
 */
export async function seedItems(app: TestApp) {
  const fatma = app.as(FATMA);
  const cable = (
    await fatma("POST", "/api/v1/items", {
      sku: "CBL-USB-C",
      name: "USB-C cable 1 m",
      category: "Cables",
      unit: "C62",
      barcode: "8690000000012",
      cost: 4500,
      min: 20,
      max: 120,
      packs: [{ unit: "BX", factor: 12, barcode: "8690000000029" }],
    })
  ).body;
  const serum = (
    await fatma("POST", "/api/v1/items", {
      sku: "SRM-500",
      name: "Saline 500 ml",
      category: "Medical",
      unit: "C62",
      tracking: "lot",
      expires: true,
      cost: 2000,
    })
  ).body;
  const laptop = (await fatma("POST", "/api/v1/items", { sku: "LT-14", name: "Laptop 14", category: "Computers", tracking: "serial", cost: 3500000 })).body;
  return { cable, serum, laptop };
}
