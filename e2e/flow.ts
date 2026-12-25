// The steps of e2e/run.sh that use the API: the owner signs in with a second factor, as in a browser, and invites Ece,
// who works in the warehouse. The mug comes from Invoices' catalog with the five it sold; the adapters Purchasing received
// come in once the product is added; Ece receives a delivery, twice with the same id, counts the warehouse and sends the count; she cannot approve it, the owner
// does, and the stock and the reorder list follow.
import { createHmac } from "node:crypto";

const [setupLink] = process.argv.slice(2) as [string];
const base = new URL(setupLink).origin;
const PASSWORD = "correct horse battery";
let failed = false;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failed = true;
};

/** A browser: a cookie jar, the product's own origin. */
function browser() {
  const cookies = new Map<string, string>();
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, {
      method,
      headers: {
        origin: base,
        "user-agent": "Mozilla/5.0 (X11; Linux) Firefox/140.0",
        cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
        ...(body !== undefined && { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      cookies.set(pair!.slice(0, pair!.indexOf("=")), pair!.slice(pair!.indexOf("=") + 1));
    }
    const type = res.headers.get("content-type") ?? "";
    return { status: res.status, body: (type.includes("json") ? await res.json() : await res.text()) as any };
  };
  return { call };
}

const totp = (secret: string) => {
  const a = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of secret.replace(/=+$/, "")) bits += a.indexOf(ch).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const h = createHmac("sha1", key).update(msg).digest();
  return String((h.readUInt32BE(h[19]! & 15) & 0x7fffffff) % 1e6).padStart(6, "0");
};
const addTotp = async (b: ReturnType<typeof browser>) => {
  const { body } = await b.call("POST", "/api/v1/auth/me/totp", {});
  await b.call("POST", "/api/v1/auth/me/totp/confirm", { code: totp(body.secret) });
};

const owner = browser();
await owner.call("POST", "/api/v1/auth/setup", {
  token: new URL(setupLink).searchParams.get("setup"),
  name: "Olivia Owner",
  email: "owner@example.com",
  password: PASSWORD,
});
await addTotp(owner);
const invited = await owner.call("POST", "/api/v1/auth/members", { email: "ece@example.com", name: "Ece Engineer", role: "user" });
const ece = browser();
await ece.call("POST", `/api/v1/auth/links/${new URL(invited.body.link).searchParams.get("link")}`, { password: PASSWORD });
await addTotp(ece);
check((await ece.call("GET", "/api/v1/me")).status === 200, "Ece signs in");

// Invoices is read when Inventory starts; wait for it.
let mug: any = null;
for (let i = 0; i < 30 && !mug; i++) {
  const r = await owner.call("GET", "/api/v1/items/MUG-01");
  if (r.status === 200) mug = r.body;
  else await new Promise((r) => setTimeout(r, 1000));
}
check(mug?.source === "invoices" && mug?.onHand === -5, "Invoices' stock product is added, with the five it sold");
check((await owner.call("GET", "/api/v1/items/SVC-INSTALL")).status === 404, "a service is not stock");

const waiting = (await owner.call("GET", "/api/v1/integrations")).body.purchasing;
check(waiting.unmatched[0]?.code === "ADP-65W", "what Purchasing received waits for its product");
await owner.call("POST", "/api/v1/items", { sku: "ADP-65W", name: "Adapter 65 W" });
let adapter: any = null;
for (let i = 0; i < 75 && !adapter?.onHand; i++) {
  adapter = (await owner.call("GET", "/api/v1/items/ADP-65W")).body;
  if (!adapter.onHand) await new Promise((r) => setTimeout(r, 1000));
}
check(adapter.onHand === 30 && adapter.stock[0].location === "A-01", "and comes in on the next read, into the file's location");

const cable = await owner.call("POST", "/api/v1/items", { sku: "CBL-USB-C", name: "USB-C cable", unit: "C62", min: 20, max: 120, cost: 4500 });
check(cable.status === 201, "the owner adds a product with a minimum");
check((await ece.call("POST", "/api/v1/items", { sku: "X", name: "X" })).status === 403, "Ece cannot add products");
const reorder = (await ece.call("GET", "/api/v1/reorder")).body.items;
check(
  reorder.some((r: any) => r.item.sku === "CBL-USB-C" && r.suggested === 120),
  "the cable is on the reorder list",
);

const delivery = {
  external_id: "delivery-1",
  warehouse: "ist",
  reference: "PO-2026-0001",
  supplier: "Anadolu Kablo",
  lines: [
    { sku: "CBL-USB-C", quantity: 100, unitCost: 4200, location: "A-01" },
    { sku: "MUG-01", quantity: 12, unitCost: 9000, location: "A-02" },
  ],
};
const first = await ece.call("POST", "/api/v1/receipts", delivery);
const again = await ece.call("POST", "/api/v1/receipts", delivery);
check(first.status === 201 && again.status === 200 && again.body.existing && again.body.id === first.body.id, "a delivery is received once by its id");
check(first.body.value === null, "a member does not see what it is worth");
check((await ece.call("GET", "/api/v1/reorder")).body.items.length === 0, "nothing is under its minimum after it");

const count = await ece.call("POST", "/api/v1/counts", { warehouse: "ist", kind: "full" });
check(count.status === 201 && count.body.blind && count.body.items.every((l: any) => l.expected === null), "Ece starts a blind count");
await ece.call("PUT", `/api/v1/counts/${count.body.id}/lines`, { item: "CBL-USB-C", location: "A-01", counted: 100 });
await ece.call("PUT", `/api/v1/counts/${count.body.id}/lines`, { item: "ADP-65W", location: "A-01", counted: 30 });
await ece.call("PUT", `/api/v1/counts/${count.body.id}/lines`, { item: "MUG-01", location: "A-02", counted: 6 });
const sent = await ece.call("POST", `/api/v1/counts/${count.body.id}/submit`);
check(sent.body.state === "submitted", "and sends it");
check((await ece.call("POST", `/api/v1/counts/${count.body.id}/approve`, {})).status === 403, "Ece cannot approve her own count");
const approved = await owner.call("POST", `/api/v1/counts/${count.body.id}/approve`, {});
check(approved.body.state === "approved" && approved.body.differences === 1, "the owner approves it with one difference");
const mugNow = (await owner.call("GET", "/api/v1/items/MUG-01")).body;
check(mugNow.onHand === 6, "the mug's stock is what was counted");
const types = (await owner.call("GET", "/api/v1/moves?item=MUG-01")).body.moves.map((m: any) => m.type);
check(
  JSON.stringify(types) === JSON.stringify(["count", "transfer", "receipt", "sale"]),
  "and its ledger has the sale, the receipt, what it covered of the sale and the count",
);
const csv = await owner.call("GET", "/api/v1/exports/stock");
check(typeof csv.body === "string" && csv.body.includes("CBL-USB-C"), "the stock exports as CSV");

process.exit(failed ? 1 : 0);
