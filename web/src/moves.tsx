// Movements: the ledger with every change and its reason, the dialog that receives, issues, moves or adjusts, and the
// reversal that puts a mistake right. Nothing in the ledger is edited.
import {
  Button,
  DataTable,
  Dialog,
  EmptyState,
  FilterBar,
  IconButton,
  PageHeader,
  Panel,
  SegmentedControl,
  SelectField,
  StatusBadge,
  TextField,
  useLocalePreference,
  type Column,
} from "@openasy/ui";
import { useAuth } from "@openasy/auth/react";
import { ArrowLeftRight, FileDown, Plus, Undo2 } from "lucide-react";
import { useEffect, useState } from "react";
import type { Ctx } from "./App.tsx";
import type { Item, Move, MoveResult, MoveType } from "./api.ts";
import { day, message, money, MOVE_TONE, Notice, num, parseMoney, parseQty, place, post, qty, unitName, useLoad, warehouseName, type Note } from "./common.tsx";
import { useT } from "./i18n.ts";

export type Kind = "receipt" | "issue" | "transfer" | "adjustment";

/** Receiving, issuing, moving or adjusting one product. */
export function MoveDialog({
  ctx,
  item: given,
  kind = "receipt",
  scanned = false,
  open,
  onClose,
  onDone,
}: {
  ctx: Ctx;
  item?: Item | null;
  kind?: Kind;
  scanned?: boolean;
  open: boolean;
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const t = useT();
  const [locale] = useLocalePreference();
  const me = ctx.me;
  const [type, setType] = useState<Kind>(kind);
  const [sku, setSku] = useState(given?.sku ?? "");
  const [f, setF] = useState({
    warehouse: me.warehouses[0]?.id ?? "",
    location: "",
    quantity: "",
    unit: "",
    lot: "",
    expires: "",
    serials: "",
    toWarehouse: me.warehouses[1]?.id ?? me.warehouses[0]?.id ?? "",
    toLocation: "",
    cost: "",
    reason: "",
    reference: "",
    partner: "",
    note: "",
  });
  const [error, setError] = useState<string | null>(null);
  const [items] = useLoad<{ items: Item[] }>(ctx.call, open && !given ? "/api/v1/items" : null);
  const item = given ?? items?.items.find((i) => i.sku === sku.trim() || i.barcode === sku.trim()) ?? null;
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const locations = (wh: string) => [
    { value: "", label: t("moves.noLocation") },
    ...(me.warehouses.find((w) => w.id === wh)?.locations ?? []).map((l) => ({ value: l, label: l })),
  ];
  const warehouses = me.warehouses.map((w) => ({ value: w.id, label: w.name }));
  const reasons = type === "issue" ? me.reasons.issue : type === "adjustment" ? me.reasons.adjustment : [];
  useEffect(() => setF((x) => ({ ...x, reason: "" })), [type]);
  const save = async () => {
    const n = parseQty(f.quantity);
    if (n === null || (type !== "adjustment" && n <= 0) || n === 0) return setError(t("moves.badQuantity"));
    const cost = f.cost.trim() ? parseMoney(f.cost) : null;
    if (f.cost.trim() && cost === null) return setError(t("item.badCost"));
    const serials = f.serials
      .split(/[\s,;]+/)
      .map((x) => x.trim())
      .filter(Boolean);
    const body = {
      type,
      item: item?.id ?? sku.trim(),
      quantity: n,
      ...(f.unit && { unit: f.unit }),
      warehouse: f.warehouse,
      ...(f.location && { location: f.location }),
      ...(item?.tracking === "serial" && serials.length ? { serials } : f.lot.trim() ? { lot: f.lot.trim() } : {}),
      ...(type === "receipt" && f.expires && { expires: f.expires }),
      ...(type === "transfer" && { to: { warehouse: f.toWarehouse, ...(f.toLocation && { location: f.toLocation }) } }),
      ...(type === "receipt" && cost !== null && { unitCost: cost }),
      ...(f.reason && { reason: f.reason }),
      ...(f.reference.trim() && { reference: f.reference.trim() }),
      ...(type === "receipt" && f.partner.trim() && { partner: f.partner.trim() }),
      ...(f.note.trim() && { note: f.note.trim() }),
      ...(scanned && { scanned: true }),
    };
    try {
      const r = await ctx.call<MoveResult>("/api/v1/moves", post(body));
      const name = item?.name ?? sku;
      const amount = item ? qty(me, Math.abs(n), f.unit || item.unit, locale) : num(Math.abs(n), locale);
      onDone(
        r.adjustment?.state === "pending"
          ? t("moves.pending", { name })
          : t(`moves.done.${type}`, { quantity: amount, name, place: place(me, r.moves[0]?.to ?? r.moves[0]?.from ?? null) }),
      );
    } catch (err) {
      setError(message(err));
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={given ? t("moves.titleFor", { name: given.name }) : t("moves.new")}
      size="lg"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      footer={
        <>
          <Button type="button" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={!sku.trim() || !f.quantity.trim() || (reasons.length > 0 && !f.reason && !(type === "issue" && f.reference.trim()))}
          >
            {t(`moves.save.${type}`)}
          </Button>
        </>
      }
    >
      {error && <Notice tone="danger">{error}</Notice>}
      <SegmentedControl
        label={t("moves.type")}
        value={type}
        onChange={setType}
        className="mb-2.5"
        options={(["receipt", "issue", "transfer", "adjustment"] as const).map((k) => ({ value: k, label: t(`kind.${k}`) }))}
      />
      <div className="iv-form2 grid gap-2.5">
        {!given && (
          <div className="iv-span2">
            <TextField
              label={t("moves.product")}
              hint={t("moves.productHint")}
              mono
              value={sku}
              onChange={(e) => setSku(e.target.value)}
              list="iv-items"
              required
            />
            <datalist id="iv-items">
              {items?.items.map((i) => (
                <option key={i.id} value={i.sku}>
                  {i.name}
                </option>
              ))}
            </datalist>
            {item && <p className="mb-0 mt-1 text-xs text-fg-muted">{`${item.name} · ${qty(me, item.onHand, item.unit, locale)}`}</p>}
          </div>
        )}
        <SelectField
          label={type === "receipt" ? t("moves.intoWarehouse") : t("moves.fromWarehouse")}
          value={f.warehouse}
          onChange={set("warehouse")}
          options={warehouses}
        />
        <SelectField label={t("item.location")} value={f.location} onChange={set("location")} options={locations(f.warehouse)} />
        {type === "transfer" && (
          <>
            <SelectField label={t("moves.toWarehouse")} value={f.toWarehouse} onChange={set("toWarehouse")} options={warehouses} />
            <SelectField label={t("moves.toLocation")} value={f.toLocation} onChange={set("toLocation")} options={locations(f.toWarehouse)} />
          </>
        )}
        <div className="grid grid-cols-2 gap-2.5">
          <TextField
            label={t("moves.quantity")}
            hint={type === "adjustment" ? t("moves.adjustHint") : undefined}
            value={f.quantity}
            onChange={set("quantity")}
            inputMode="decimal"
            required
          />
          <SelectField
            label={t("item.unit")}
            value={f.unit}
            onChange={set("unit")}
            options={
              item
                ? [
                    { value: "", label: unitName(me, item.unit) },
                    ...item.packs.map((p) => ({ value: p.unit, label: `${unitName(me, p.unit)} (${num(p.factor, locale)})` })),
                  ]
                : [{ value: "", label: "–" }]
            }
          />
        </div>
        {reasons.length > 0 && (
          <SelectField
            label={t("moves.reason")}
            value={f.reason}
            onChange={set("reason")}
            options={[{ value: "", label: t("moves.chooseReason") }, ...reasons.map((r) => ({ value: r, label: r }))]}
          />
        )}
        {item?.tracking === "lot" && (
          <TextField
            label={t("item.lot")}
            hint={type === "receipt" ? undefined : t("moves.lotHint")}
            mono
            value={f.lot}
            onChange={set("lot")}
            required={type === "receipt"}
          />
        )}
        {item?.tracking === "lot" && item.expires && type === "receipt" && (
          <TextField label={t("item.expiry")} type="date" value={f.expires} onChange={set("expires")} required />
        )}
        {item?.tracking === "serial" && (
          <div className="iv-span2">
            <TextField
              label={t("moves.serials")}
              hint={type === "receipt" ? t("moves.serialsHint") : t("moves.lotHint")}
              mono
              value={f.serials}
              onChange={set("serials")}
              required={type === "receipt"}
            />
          </div>
        )}
        {type === "receipt" && (
          <>
            <TextField label={t("moves.unitCost")} hint={t("moves.unitCostHint")} value={f.cost} onChange={set("cost")} inputMode="decimal" />
            <TextField label={t("moves.supplier")} value={f.partner} onChange={set("partner")} maxLength={200} />
          </>
        )}
        <TextField
          label={t("moves.reference")}
          hint={t(type === "receipt" ? "moves.referenceReceipt" : "moves.referenceHint")}
          value={f.reference}
          onChange={set("reference")}
          maxLength={120}
        />
        <TextField label={t("moves.note")} value={f.note} onChange={set("note")} maxLength={500} />
      </div>
    </Dialog>
  );
}

const FILTERS: Record<string, MoveType[] | null> = {
  all: null,
  in: ["receipt", "return"],
  out: ["issue", "sale"],
  transfer: ["transfer"],
  corrections: ["adjustment", "count"],
};

export function MovesPage(ctx: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const { can } = useAuth();
  const [filter, setFilter] = useState("all");
  const [wh, setWh] = useState("all");
  const [pages, setPages] = useState<Move[]>([]);
  const [adding, setAdding] = useState(false);
  const [reversing, setReversing] = useState<Move | null>(null);
  const [why, setWhy] = useState("");
  const [note, setNote] = useState<Note>(null);
  const params = new URLSearchParams();
  if (FILTERS[filter]) params.set("type", FILTERS[filter]!.join(","));
  if (wh !== "all") params.set("warehouse", wh);
  const [data, reload] = useLoad<{ moves: Move[]; more: boolean }>(ctx.call, `/api/v1/moves?${params}`);
  useEffect(() => setPages([]), [filter, wh]);
  if (data === undefined) return <PageHeader title={t("moves.title")} description={t("loading")} />;
  if (data === null) return <PageHeader title={t("moves.title")} description={t("loadFailed")} />;
  const viewer = can("viewer");
  const rows = [...data.moves, ...pages];
  const more = async () => {
    const last = rows.at(-1);
    if (!last) return;
    const p = new URLSearchParams(params);
    p.set("before", String(last.seq));
    const next = await ctx.call<{ moves: Move[]; more: boolean }>(`/api/v1/moves?${p}`);
    setPages((x) => [...x, ...next.moves]);
  };
  const reverse = async () => {
    if (!reversing) return;
    try {
      await ctx.call(`/api/v1/moves/${reversing.id}/reverse`, post({ reason: why.trim() }));
      setNote({ text: t("moves.reversed", { name: reversing.item.name }) });
      setReversing(null);
      setWhy("");
      setPages([]);
      reload();
      ctx.onChanged();
    } catch (err) {
      setNote({ text: message(err), tone: "danger" });
      setReversing(null);
    }
  };
  const sign = (m: Move) => (m.to && !m.from ? "+" : m.from && !m.to ? "−" : "");
  const cols: Column<Move>[] = [
    { id: "date", header: t("moves.date"), width: "8rem", cell: (m) => day(m.date, locale) },
    {
      id: "type",
      header: t("moves.type"),
      cell: (m) => (
        <span className="flex flex-wrap gap-1">
          <StatusBadge tone={MOVE_TONE[m.type]}>{t(`type.${m.type}`)}</StatusBadge>
          {m.reverses && <StatusBadge tone="neutral">{t("moves.reversal")}</StatusBadge>}
        </span>
      ),
    },
    {
      id: "item",
      header: t("moves.product"),
      width: "26%",
      cell: (m) => (
        <span className="flex min-w-0 flex-col">
          <a href={`/items/${m.item.id}`} className="truncate font-medium text-fg hover:underline">
            {m.item.name}
          </a>
          <span className="font-mono text-2xs text-fg-muted">{[m.item.sku, m.lot?.code].filter(Boolean).join(" · ")}</span>
        </span>
      ),
    },
    {
      id: "where",
      header: t("moves.where"),
      cell: (m) => (m.from && m.to ? `${place(ctx.me, m.from)} → ${place(ctx.me, m.to)}` : place(ctx.me, m.from ?? m.to)),
    },
    { id: "qty", header: t("moves.quantity"), align: "right", mono: true, cell: (m) => `${sign(m)}${qty(ctx.me, m.quantity, m.item.unit, locale)}` },
    ...(viewer ? [{ id: "value", header: t("stock.value"), align: "right" as const, mono: true, cell: (m: Move) => money(m.value ?? 0, locale) }] : []),
    {
      id: "why",
      header: t("moves.reason"),
      cell: (m) => (
        <span className="flex min-w-0 flex-col text-xs">
          <span className="truncate">{m.reason ?? m.reference ?? "–"}</span>
          {(m.partner || (m.reason && m.reference)) && (
            <span className="truncate text-fg-muted">{[m.reason && m.reference, m.partner].filter(Boolean).join(" · ")}</span>
          )}
        </span>
      ),
    },
    { id: "by", header: t("moves.by"), cell: (m) => (m.source === "invoices" ? "Invoices" : m.by) },
    ...(can("editor")
      ? [
          {
            id: "actions",
            header: "",
            align: "right" as const,
            cell: (m: Move) =>
              !m.reverses && !m.reversedBy && m.source !== "invoices" ? (
                <IconButton label={t("moves.reverse", { name: m.item.name })} size="sm" variant="ghost" onClick={() => setReversing(m)}>
                  <Undo2 />
                </IconButton>
              ) : m.reversedBy ? (
                <span className="text-2xs text-fg-muted">{t("moves.reversedBadge")}</span>
              ) : null,
          },
        ]
      : []),
  ];
  return (
    <>
      <PageHeader
        title={t("moves.title")}
        description={t("moves.description")}
        actions={
          <span className="flex flex-wrap gap-1.5">
            {viewer && (
              <Button icon={<FileDown />} onClick={() => window.location.assign("/api/v1/exports/moves")}>
                {t("moves.export")}
              </Button>
            )}
            <Button variant="primary" icon={<Plus />} onClick={() => setAdding(true)}>
              {t("moves.new")}
            </Button>
          </span>
        }
      />
      {note && <Notice tone={note.tone}>{note.text}</Notice>}
      <div className="mb-2.5">
        <FilterBar>
          <div className="iv-scroll">
            <SegmentedControl
              label={t("moves.type")}
              value={filter}
              onChange={setFilter}
              options={Object.keys(FILTERS).map((k) => ({ value: k, label: t(`moves.filter.${k as "all"}`) }))}
            />
          </div>
          <SegmentedControl
            label={t("stock.warehouse")}
            value={wh}
            onChange={setWh}
            options={[{ value: "all", label: t("stock.all") }, ...ctx.me.warehouses.map((w) => ({ value: w.id, label: w.name }))]}
          />
        </FilterBar>
      </div>
      {rows.length === 0 && filter === "all" && wh === "all" ? (
        <EmptyState icon={<ArrowLeftRight />} title={t("moves.none")}>
          {t("moves.noneDetail")}
        </EmptyState>
      ) : (
        <Panel flush footer={data.more || pages.length ? <Button onClick={() => void more()}>{t("moves.more")}</Button> : undefined}>
          <DataTable label={t("moves.title")} columns={cols} rows={rows} getRowId={(m) => m.id} minWidth={viewer ? 1040 : 920} empty={t("moves.noMatch")} />
        </Panel>
      )}
      {adding && (
        <MoveDialog
          ctx={ctx}
          open
          onClose={() => setAdding(false)}
          onDone={(text) => {
            setAdding(false);
            setNote({ text });
            setPages([]);
            reload();
            ctx.onChanged();
          }}
        />
      )}
      {reversing && (
        <Dialog
          open
          onOpenChange={(o) => !o && setReversing(null)}
          title={t("moves.reverse", { name: reversing.item.name })}
          description={t("moves.reverseDetail", {
            quantity: qty(ctx.me, reversing.quantity, reversing.item.unit, locale),
            date: day(reversing.date, locale),
            where: warehouseName(ctx.me, (reversing.to ?? reversing.from)!.warehouse),
          })}
          onSubmit={(e) => {
            e.preventDefault();
            void reverse();
          }}
          footer={
            <>
              <Button type="button" onClick={() => setReversing(null)}>
                {t("common.cancel")}
              </Button>
              <Button type="submit" variant="primary" disabled={!why.trim()}>
                {t("moves.reverseIt")}
              </Button>
            </>
          }
        >
          <TextField label={t("moves.why")} value={why} onChange={(e) => setWhy(e.target.value)} required maxLength={200} />
        </Dialog>
      )}
    </>
  );
}
