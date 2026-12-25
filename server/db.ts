import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { backupBeforeUpgrade } from "@openasy/auth";

// Forward-only migrations (ADR 0010): append new entries, never edit or remove old ones.
// Quantities are kept in whole thousandths of the product's unit and money in kuruş, so sums never round.
const MIGRATIONS = [
  `-- A product as it is stocked: one SKU. Variants of one product share its group and differ by their attributes.
   -- tracking is none, lot (batches with an expiry) or serial (each unit its own number). cost is the kuruş a unit
   -- costs when a receipt names none: the last cost paid, or as set.
   CREATE TABLE items (
     id TEXT PRIMARY KEY,
     sku TEXT NOT NULL UNIQUE,
     name TEXT NOT NULL,
     category TEXT,
     unit TEXT NOT NULL,
     barcode TEXT UNIQUE,
     description TEXT,
     tracking TEXT NOT NULL CHECK (tracking IN ('none', 'lot', 'serial')),
     expires INTEGER NOT NULL DEFAULT 0,
     group_name TEXT,
     attributes TEXT,
     cost INTEGER NOT NULL DEFAULT 0,
     min_qty INTEGER,
     max_qty INTEGER,
     source TEXT NOT NULL CHECK (source IN ('manual', 'import', 'invoices')),
     active INTEGER NOT NULL DEFAULT 1,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   CREATE INDEX items_group ON items (group_name);
   -- Other units a product comes in: a box of 12. factor is the thousandths of the product's unit in one.
   CREATE TABLE packs (
     item_id TEXT NOT NULL REFERENCES items (id) ON DELETE CASCADE,
     unit TEXT NOT NULL,
     factor INTEGER NOT NULL CHECK (factor > 0),
     barcode TEXT UNIQUE,
     PRIMARY KEY (item_id, unit)
   );
   -- A product's minimum and maximum in one warehouse, over its own.
   CREATE TABLE reorder (
     item_id TEXT NOT NULL REFERENCES items (id) ON DELETE CASCADE,
     warehouse TEXT NOT NULL,
     min_qty INTEGER,
     max_qty INTEGER,
     PRIMARY KEY (item_id, warehouse)
   );
   -- Batches and serial numbers.
   CREATE TABLE lots (
     id TEXT PRIMARY KEY,
     item_id TEXT NOT NULL REFERENCES items (id),
     code TEXT NOT NULL,
     expires TEXT,
     created_at TEXT NOT NULL,
     UNIQUE (item_id, code)
   );
   -- What is where now: the sum of the movements, kept with them in one transaction. '' is no location, no lot.
   CREATE TABLE stock (
     item_id TEXT NOT NULL REFERENCES items (id),
     warehouse TEXT NOT NULL,
     location TEXT NOT NULL DEFAULT '',
     lot_id TEXT NOT NULL DEFAULT '',
     qty INTEGER NOT NULL,
     PRIMARY KEY (item_id, warehouse, location, lot_id)
   );
   CREATE INDEX stock_warehouse ON stock (warehouse, item_id);
   -- A product's quantity and value in all warehouses together, by the valuation in the file.
   CREATE TABLE valuation (item_id TEXT PRIMARY KEY REFERENCES items (id), qty INTEGER NOT NULL, value INTEGER NOT NULL);
   -- What came in at which cost and is still there, oldest first, for FIFO.
   CREATE TABLE layers (
     id INTEGER PRIMARY KEY,
     item_id TEXT NOT NULL REFERENCES items (id),
     qty INTEGER NOT NULL,
     unit_cost INTEGER NOT NULL,
     at TEXT NOT NULL
   );
   CREATE INDEX layers_item ON layers (item_id, id);
   -- The ledger: every change to the stock, in order, never changed or deleted. A mistake is put right by a movement
   -- that reverses it. from_* is where it left, to_* where it went: a receipt has no from, an issue no to.
   -- value is the kuruş the goods are worth as they move.
   CREATE TABLE moves (
     seq INTEGER PRIMARY KEY,
     id TEXT NOT NULL UNIQUE,
     batch TEXT NOT NULL,
     type TEXT NOT NULL CHECK (type IN ('receipt', 'issue', 'transfer', 'adjustment', 'count', 'sale', 'return')),
     item_id TEXT NOT NULL REFERENCES items (id),
     lot_id TEXT,
     from_wh TEXT,
     from_loc TEXT,
     to_wh TEXT,
     to_loc TEXT,
     qty INTEGER NOT NULL CHECK (qty > 0),
     value INTEGER NOT NULL,
     reason TEXT,
     reference TEXT,
     partner TEXT,
     note TEXT,
     source TEXT NOT NULL CHECK (source IN ('manual', 'scan', 'purchasing', 'invoices', 'import', 'count', 'approval')),
     external_id TEXT,
     reverses INTEGER REFERENCES moves (seq),
     by_name TEXT NOT NULL,
     by_email TEXT,
     date TEXT NOT NULL,
     at TEXT NOT NULL
   );
   CREATE INDEX moves_item ON moves (item_id, seq);
   CREATE INDEX moves_batch ON moves (batch);
   CREATE INDEX moves_date ON moves (date);
   CREATE INDEX moves_external ON moves (external_id) WHERE external_id IS NOT NULL;
   CREATE UNIQUE INDEX moves_reversed ON moves (reverses) WHERE reverses IS NOT NULL;
   -- Receipts Purchasing (or a person) sent, by their external_id, so the same delivery is taken once.
   CREATE TABLE receipts (
     id TEXT PRIMARY KEY,
     external_id TEXT UNIQUE,
     warehouse TEXT NOT NULL,
     reference TEXT,
     supplier TEXT,
     date TEXT NOT NULL,
     source TEXT NOT NULL,
     by_name TEXT NOT NULL,
     at TEXT NOT NULL
   );
   -- Adjustments by hand: applied at once, or waiting for a manager when they are worth more than the file allows.
   CREATE TABLE adjustments (
     id TEXT PRIMARY KEY,
     item_id TEXT NOT NULL REFERENCES items (id),
     warehouse TEXT NOT NULL,
     location TEXT NOT NULL DEFAULT '',
     lot_id TEXT NOT NULL DEFAULT '',
     qty INTEGER NOT NULL CHECK (qty <> 0),
     value INTEGER NOT NULL,
     reason TEXT NOT NULL,
     note TEXT,
     state TEXT NOT NULL CHECK (state IN ('pending', 'approved', 'rejected', 'applied')),
     by_name TEXT NOT NULL,
     by_email TEXT,
     at TEXT NOT NULL,
     decided_by TEXT,
     decided_at TEXT,
     comment TEXT,
     batch TEXT
   );
   CREATE INDEX adjustments_state ON adjustments (state, at);
   -- Counts: a warehouse (or one location) counted in full, by cycle, or a few products. open while counting, then
   -- submitted, then approved (the differences become movements) or sent back to count again; cancelled before that.
   CREATE TABLE counts (
     id TEXT PRIMARY KEY,
     number INTEGER NOT NULL UNIQUE,
     warehouse TEXT NOT NULL,
     location TEXT,
     kind TEXT NOT NULL CHECK (kind IN ('full', 'cycle', 'partial')),
     state TEXT NOT NULL CHECK (state IN ('open', 'submitted', 'approved', 'cancelled')),
     blind INTEGER NOT NULL,
     note TEXT,
     by_name TEXT NOT NULL,
     by_email TEXT,
     at TEXT NOT NULL,
     submitted_by TEXT,
     submitted_email TEXT,
     submitted_at TEXT,
     decided_by TEXT,
     decided_at TEXT,
     comment TEXT,
     batch TEXT
   );
   -- What a count holds: expected is the stock when the line was counted (or the count began), counted what was found.
   CREATE TABLE count_lines (
     count_id TEXT NOT NULL REFERENCES counts (id) ON DELETE CASCADE,
     item_id TEXT NOT NULL REFERENCES items (id),
     location TEXT NOT NULL DEFAULT '',
     lot_id TEXT NOT NULL DEFAULT '',
     expected INTEGER NOT NULL,
     counted INTEGER,
     by_name TEXT,
     at TEXT,
     PRIMARY KEY (count_id, item_id, location, lot_id)
   );
   -- When each product was last counted in each warehouse, for the cycle.
   CREATE TABLE counted (item_id TEXT NOT NULL, warehouse TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (item_id, warehouse));
   CREATE TABLE imports (
     id TEXT PRIMARY KEY,
     filename TEXT,
     by_name TEXT NOT NULL,
     at TEXT NOT NULL,
     added INTEGER NOT NULL,
     changed INTEGER NOT NULL,
     stocked INTEGER NOT NULL,
     skipped INTEGER NOT NULL
   );
   -- Lines from Invoices or Purchasing that could not be applied yet (an unknown SKU or unit), tried again until they
   -- are. data is the line as the other product sent it.
   CREATE TABLE unmatched (
     external_id TEXT PRIMARY KEY,
     source TEXT NOT NULL CHECK (source IN ('invoices', 'purchasing')),
     code TEXT,
     quantity REAL NOT NULL,
     unit TEXT NOT NULL,
     reference TEXT,
     date TEXT NOT NULL,
     reason TEXT NOT NULL,
     data TEXT NOT NULL,
     at TEXT NOT NULL
   );
   -- Small values the product keeps: where it is in Invoices' and Purchasing's feeds, the valuation last applied.
   CREATE TABLE state (key TEXT PRIMARY KEY, value TEXT NOT NULL);`,
];

/** Opens the product's single SQLite file in WAL mode (ADR 0011) and migrates it forward. */
export function openDb(path: string): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
  const row = db.prepare("SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations").get() as { v: number };
  if (row.v > 0 && row.v < MIGRATIONS.length) backupBeforeUpgrade(db);
  for (let v = row.v; v < MIGRATIONS.length; v++) {
    db.exec("BEGIN");
    try {
      db.exec(MIGRATIONS[v]!);
      db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(v + 1, new Date().toISOString());
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
  return db;
}
