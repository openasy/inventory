# inventory

[![CI](https://github.com/openasy/inventory/actions/workflows/ci.yml/badge.svg)](https://github.com/openasy/inventory/actions/workflows/ci.yml)
[![Node.js 26 LTS](https://img.shields.io/badge/node-26%20LTS-339933?logo=nodedotjs&logoColor=white)](./.nvmrc)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue)](./LICENSE)

The [OpenAsy](https://github.com/openasy) Inventory product: what is in stock, where, and what it is worth, for a
warehouse of any size. Goods come in, go out and move with a reason; a phone's camera or a barcode scanner finds the
product; counts are blind and approved by someone else; and what falls under its minimum is on the list to order.
Sales come from Invoices and deliveries from Purchasing by themselves.

```
inventory.yaml ──▶ inventory ◀── your own tools: POST /api/v1/receipts, GET /api/v1/stock, GET /api/v1/reorder
                       ├──▶ Invoices: GET /api/v1/stock-movements, /api/v1/catalog (sales, returns, products)
                       └──▶ Purchasing: GET /api/v1/received?kind=stock (deliveries)
```

Its pages follow the Inventory screens in the [ui](https://github.com/openasy/ui) Storybook: the stock and each
product, movements, scanning, counts, what waits for approval, the reorder list, reports, labels, and import and
export. The image also serves the API and its reference at `/api/docs/`.

## Products and places

A product has a stock code (SKU), a unit, barcodes, a minimum and a maximum, and **packs**: a box of 12 is received,
sold and scanned as a box and kept as 12 pieces. Variants (size, colour) are products in a group. A product is tracked
by quantity, by **lot** with an expiry date if it has one, or by **serial number**. Once it has moved, its SKU, unit
and tracking stay, and it is archived rather than deleted.

Stock is kept by warehouse, location (shelf or bin) and lot. Warehouses and locations are in the file.

## The ledger

**Stock changes only through a movement**: a receipt, an issue with a reason, a transfer, an adjustment, a count, or a
sale and return from Invoices. Movements are never edited or deleted; a mistake is put right with a movement that
reverses it, once. A movement by hand does not take stock below zero unless `negative_stock` allows it; when no lot is
named, the one that expires first is taken.

Quantities are kept in thousandths of the unit and money in whole kuruş. The stock is valued at the **weighted average
cost** or **FIFO** (`valuation`).

## Adjustments and counts

An adjustment worth more than `approvals.adjustments_over` waits for an approver: an editor, or a member the file
names. Smaller ones apply at once.

A **count** covers a warehouse, or part of it by category or location. It is blind: counters do not see what the stock
says (`counts.blind`). Once sent, its differences wait for an approver, who applies them or sends the count back.
**Nobody approves their own adjustment or count.** Products are due for counting by their class: A for those that make
up 80% of what goes out in a year by value, B the next 15%, C the rest (`counts.cycle`).

## Scanning and labels

The Scan page finds a product, a pack, a lot, a serial number or a location from the phone's camera, a USB or Bluetooth
scanner, or by typing, and offers what to do with it. **Browsers open the camera only over HTTPS**, so serve Inventory
behind TLS. Labels with a QR code and a barcode are printed from the browser, for products and locations.

## Reports, import and export

The stock's value by warehouse, category or product; stock that has not moved for `reorder.slow_after`; lots that
expire within `expiry.warn_before`; the ABC classes; and what came in and went out in a period. The reorder list has
the products under their minimum, with what brings them to their maximum.

The stock and the movements export as CSV. Products and opening stock are imported from a spreadsheet's CSV with
headers in English, Turkish or German; a quantity is received as opening stock once, however often the file is read.

## Who sees what

Roles are the members' roles under Members (ADR 0003). Everyone in the warehouse is a member with the **user** role:
they see quantities, scan, receive, issue, transfer and count, without seeing what the stock is worth. **Viewers** also
see values, reports and the settings. **Editors** keep the products, reverse movements and approve. **Admins** also
manage members and tokens.

## What Inventory reads, and what other tools call

**Invoices.** With `invoices` in the file and an Invoices token of the viewer role, Inventory reads
`GET /api/v1/stock-movements` in order: goods on issued invoices leave the warehouse, credit notes and cancelled
invoices bring them back. A sale is recorded even when the stock goes below zero, and what arrives later covers it.
With `catalog: true`, Invoices' products marked as stock are added here.

**Purchasing.** With `purchasing` and a Purchasing token of the viewer role, it reads `GET /api/v1/received?kind=stock`:
each line received comes into the file's warehouse and location once, at the price paid. An order in another currency is
valued at the product's cost.

**A line that cannot be applied waits** on the Integrations page with the reason: no stock code, a product or a unit not
known here, a missing serial number, or a lot whose expiry Purchasing does not know. Put it right and it is applied.

**Your own tools** send a delivery with `POST /api/v1/receipts`, once by its `external_id`, and read `GET /api/v1/stock`
and `GET /api/v1/reorder`, with an Inventory token of the user role.

The answers are checked against Invoices' and Purchasing's `openapi.json`; the parts Inventory calls are copied in
`server/siblings.json` (by `node scripts/siblings.ts`), and the fakes the tests run against answer with them.

## The settings file

Everything but products, stock and counts is in [config/inventory.yaml](./config/inventory.yaml), read at start and
again within a minute of a change, applied whole or not at all; a file with a mistake leaves the last good version in
place. `GET /api/v1/settings` shows it as applied.

| Key | Default | |
| --- | --- | --- |
| `time_zone` | `Europe/Istanbul` | What today is |
| `units` | the common ones | `<UN/ECE code>: { name, decimals }`, such as `KGM: { name: kg, decimals: 3 }` |
| `warehouses` | `main` | `<id>: { name, locations }`; the first is used when none is named |
| `valuation` | `average` | or `fifo` |
| `negative_stock` | `false` | Whether a movement by hand may go below zero |
| `reasons` | a few to start with | `{ adjustment: [...], issue: [...] }` |
| `approvals` | every adjustment waits | `{ adjustments_over, approvers }`: TRY, `0` for every one, `none` for none |
| `counts` | blind, 30, 90 and 180 days | `{ blind, cycle: { a, b, c } }` |
| `reorder`, `expiry` | `90d`, `30d` | `{ slow_after }`, `{ warn_before }` |
| `exports` | `;` and `,` | `{ separator, decimal }` for the CSV |
| `invoices` | | `{ url, token, every, warehouse, catalog }`; `token` names a variable |
| `purchasing` | | `{ url, token, every, warehouse, location }` |

## Run

```bash
openssl rand -hex 32 > openasy-kek
$EDITOR config/inventory.yaml
docker compose up -d
docker compose logs inventory | grep 'no owner yet'
```

Open the link from the log once to create the owner account; there is no default password (ADR 0013). Owners and
admins who sign in with a password then add an authenticator app before anything else (ADR 0002). Everyone else is
invited as a member with the user role, or comes in through your identity provider.

| Variable | Default | |
| --- | --- | --- |
| `PORT` | `8080` | HTTP port |
| `INVENTORY_PUBLIC_URL` | `http://localhost:8080` | The address people open, with `https://` behind your TLS proxy |
| `INVENTORY_CONFIG` | `/config/inventory.yaml` | The settings file |
| the variables the file names | | Invoices' and Purchasing's tokens |
| `OPENASY_PRODUCTS` | | The install's other OpenAsy products, for the product switcher |
| `OPENASY_BACKUP_DIR` | `backups/` next to the database | Where the encrypted copies of the database go, one a day and one before each upgrade. Better on another disk; [how to restore one](https://github.com/openasy/auth#backups) |
| `OPENASY_BACKUP_KEEP` | `7,4,12` | How many daily, weekly and monthly copies to keep, or `off` |
| `OPENASY_ACCESS` | | The access file every product reads for roles, as in [@openasy/auth](https://github.com/openasy/auth) (ADR 0074) |
| `INVENTORY_SECRETS_KEY_FILE` | `/run/secrets/openasy-kek` | 32-byte key-encryption key: sign-in secrets |
| `INVENTORY_DB` | `/data/inventory.db` | SQLite file (WAL), on the `/data` volume |
| `INVENTORY_METRICS_PORT` | | Serve `/metrics` on this port only (ADR 0026) |
| `INVENTORY_HEADLESS` | `false` | `true` serves no pages; the API stays |
| `INVENTORY_PASSWORD_SIGN_IN`, `OPENASY_OIDC_*` | | Sign-in, as in every OpenAsy product; `OPENASY_OIDC_DEFAULT_ROLE=user` lets everyone in your provider in |

The container runs as non-root with a read-only root filesystem, no capabilities and `no-new-privileges`. Metrics
include products by stock level, the stock's value, counts by state, adjustments waiting, lines not applied yet, and
each link's last result. Sign-ins and changes are written to the log as audit events (ADR 0013).

## Develop

```bash
npm install
npm test           # the settings file, the ledger and its valuation, lots and serials, adjustments and counts, reports,
                   # CSV, Invoices and Purchasing against fakes, and every response against openapi.json
npm run openapi    # writes openapi.json after an API change; a test fails while it is out of date
npm run dev        # the pages, with the API on :8080
npm start          # the API on :8080, with INVENTORY_CONFIG=config/inventory.yaml INVENTORY_DB=./data/inventory.db
docker build -t inventory:dev . && e2e/run.sh   # the image with a stub Invoices and Purchasing
```

Invoices is tested against a fake only, which answers with the schemas Invoices publishes.

## Licence

AGPL-3.0 (ADR 0008).
