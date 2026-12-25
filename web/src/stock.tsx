// The stock: products by warehouse with what is low, one product's stock by place and lot with its last movements, and
// the dialog that adds or changes a product. Editors keep the products; everyone sees the stock, viewers its value.
import {
  Badge,
  Button,
  Callout,
  Checkbox,
  DataTable,
  Dialog,
  EmptyState,
  FacetFilter,
  FilterBar,
  KpiCard,
  KpiGrid,
  navigate,
  PageHeader,
  Panel,
  SearchInput,
  SegmentedControl,
  SelectField,
  StatusBadge,
  TextField,
  useLocalePreference,
  type Column,
} from "@openasy/ui";
import { useAuth } from "@openasy/auth/react";
import { Archive, ArrowLeft, ArrowLeftRight, Boxes, FileUp, Pencil, Plus, Tag } from "lucide-react";
import { useState } from "react";
import type { Ctx } from "./App.tsx";
import type { Item, ItemDetail, Level, Tracking } from "./api.ts";
import {
  day,
  LevelBadge,
  message,
  money,
  MOVE_TONE,
  Notice,
  num,
  parseMoney,
  parseQty,
  patch,
  place,
  post,
  qty,
  unitName,
  useLoad,
  warehouseName,
  when,
  type Note,
} from "./common.tsx";
import { useT } from "./i18n.ts";
import { MoveDialog } from "./moves.tsx";

type Form = {
  sku: string;
  name: string;
  category: string;
  unit: string;
  barcode: string;
  tracking: Tracking;
  expires: boolean;
  cost: string;
  min: string;
  max: string;
  group: string;
  attributes: string;
  packUnit: string;
  packFactor: string;
  packBarcode: string;
  description: string;
};

const formOf = (i: Item | null, unit: string, locale: string): Form => ({
  sku: i?.sku ?? "",
  name: i?.name ?? "",
  category: i?.category ?? "",
  unit: i?.unit ?? unit,
  barcode: i?.barcode ?? "",
  tracking: i?.tracking ?? "none",
  expires: i?.expires ?? false,
  cost: i?.cost ? new Intl.NumberFormat(locale, { maximumFractionDigits: 2, useGrouping: false }).format(i.cost / 100) : "",
  min: i?.min !== null && i?.min !== undefined ? String(i.min) : "",
  max: i?.max !== null && i?.max !== undefined ? String(i.max) : "",
  group: i?.group ?? "",
  attributes: Object.entries(i?.attributes ?? {})
    .map(([k, v]) => `${k}: ${v}`)
    .join(", "),
  packUnit: i?.packs[0]?.unit ?? "",
  packFactor: i?.packs[0] ? String(i.packs[0].factor) : "",
  packBarcode: i?.packs[0]?.barcode ?? "",
  description: i?.description ?? "",
});

/** Adding or changing a product: its SKU, unit, barcode, how it is tracked, its cost, minimum and a pack it comes in. */
export function ItemDialog({
  ctx,
  item,
  open,
  onClose,
  onSaved,
}: {
  ctx: Ctx;
  item: Item | null;
  open: boolean;
  onClose: () => void;
  onSaved: (i: Item) => void;
}) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [f, setF] = useState<Form>(() => formOf(item, ctx.me.units[0]?.code ?? "C62", locale));
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof Form) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const moved = !!item;
  const save = async () => {
    const cost = f.cost.trim() ? parseMoney(f.cost) : 0;
    if (cost === null) return setError(t("item.badCost"));
    const min = f.min.trim() ? parseQty(f.min) : null;
    const max = f.max.trim() ? parseQty(f.max) : null;
    if ((f.min.trim() && min === null) || (f.max.trim() && max === null)) return setError(t("item.badQty"));
    const attributes: Record<string, string> = {};
    for (const part of f.attributes
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean)) {
      const [k, ...v] = part.split(":");
      if (!k?.trim() || !v.join(":").trim()) return setError(t("item.badAttributes"));
      attributes[k.trim()] = v.join(":").trim();
    }
    const factor = f.packUnit ? parseQty(f.packFactor) : null;
    if (f.packUnit && !factor) return setError(t("item.badPack"));
    const body = {
      ...(!item && { sku: f.sku.trim() }),
      name: f.name.trim(),
      category: f.category.trim() || null,
      ...(!item && { unit: f.unit, tracking: f.tracking }),
      barcode: f.barcode.trim() || null,
      expires: f.tracking !== "none" && f.expires,
      cost,
      min,
      max,
      group: f.group.trim() || null,
      attributes: Object.keys(attributes).length ? attributes : null,
      packs: f.packUnit ? [{ unit: f.packUnit, factor, barcode: f.packBarcode.trim() || null }] : [],
      description: f.description.trim() || null,
    };
    try {
      onSaved(await ctx.call<Item>(item ? `/api/v1/items/${item.id}` : "/api/v1/items", item ? patch(body) : post(body)));
    } catch (err) {
      setError(message(err));
    }
  };
  const units = ctx.me.units.map((u) => ({ value: u.code, label: `${u.name} (${u.code})` }));
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={item ? t("item.edit", { name: item.name }) : t("item.new")}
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
          <Button type="submit" variant="primary" disabled={!f.name.trim() || !f.sku.trim()}>
            {t("common.save")}
          </Button>
        </>
      }
    >
      {error && <Notice tone="danger">{error}</Notice>}
      <div className="iv-form2 grid gap-2.5">
        <TextField
          label={t("item.sku")}
          hint={item ? t("item.skuFixed") : t("item.skuHint")}
          mono
          value={f.sku}
          onChange={set("sku")}
          disabled={!!item}
          required
          maxLength={64}
        />
        <TextField label={t("item.name")} value={f.name} onChange={set("name")} required maxLength={200} />
        <TextField label={t("item.category")} value={f.category} onChange={set("category")} maxLength={80} />
        <TextField label={t("item.barcode")} hint={t("item.barcodeHint")} mono value={f.barcode} onChange={set("barcode")} maxLength={64} />
        <SelectField label={t("item.unit")} value={f.unit} onChange={set("unit")} options={units} disabled={moved} />
        <SelectField
          label={t("item.tracking")}
          value={f.tracking}
          onChange={set("tracking")}
          disabled={moved}
          options={(["none", "lot", "serial"] as const).map((v) => ({ value: v, label: t(`tracking.${v}`) }))}
        />
        {f.tracking !== "none" && (
          <div className="iv-span2">
            <Checkbox
              label={t("item.expires")}
              description={t("item.expiresDetail")}
              checked={f.expires}
              onChange={(e) => setF({ ...f, expires: e.target.checked })}
            />
          </div>
        )}
        <TextField label={t("item.cost")} hint={t("item.costHint")} value={f.cost} onChange={set("cost")} inputMode="decimal" />
        <div className="grid grid-cols-2 gap-2.5">
          <TextField label={t("item.min")} hint={t("item.minHint")} value={f.min} onChange={set("min")} inputMode="decimal" />
          <TextField label={t("item.max")} value={f.max} onChange={set("max")} inputMode="decimal" />
        </div>
        <TextField label={t("item.group")} hint={t("item.groupHint")} value={f.group} onChange={set("group")} maxLength={200} />
        <TextField label={t("item.attributes")} hint={t("item.attributesHint")} value={f.attributes} onChange={set("attributes")} />
        <SelectField
          label={t("item.pack")}
          value={f.packUnit}
          onChange={set("packUnit")}
          options={[{ value: "", label: t("item.noPack") }, ...units.filter((u) => u.value !== f.unit)]}
        />
        {f.packUnit && (
          <div className="grid grid-cols-2 gap-2.5">
            <TextField
              label={t("item.packFactor", { unit: unitName(ctx.me, f.unit) })}
              value={f.packFactor}
              onChange={set("packFactor")}
              inputMode="decimal"
              required
            />
            <TextField label={t("item.packBarcode")} mono value={f.packBarcode} onChange={set("packBarcode")} />
          </div>
        )}
        <div className="iv-span2">
          <TextField label={t("item.description")} value={f.description} onChange={set("description")} maxLength={2000} />
        </div>
      </div>
    </Dialog>
  );
}

export function StockPage(ctx: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const { can } = useAuth();
  const [wh, setWh] = useState("all");
  const [level, setLevel] = useState<"all" | Level>("all");
  const [categories, setCategories] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [adding, setAdding] = useState(false);
  const [data, reload] = useLoad<{ items: Item[] }>(ctx.call, "/api/v1/items");
  if (data === undefined) return <PageHeader title={t("stock.title")} description={t("loading")} />;
  if (data === null) return <PageHeader title={t("stock.title")} description={t("loadFailed")} />;
  const viewer = can("viewer");
  const s = search.trim().toLocaleLowerCase(locale);
  const onHandOf = (i: Item) => (wh === "all" ? i.onHand : (i.warehouses.find((w) => w.warehouse === wh)?.onHand ?? 0));
  const levelOf = (i: Item) => (wh === "all" ? i.level : (i.warehouses.find((w) => w.warehouse === wh)?.level ?? "out"));
  const rows = data.items.filter(
    (i) =>
      (!s || `${i.sku} ${i.name} ${i.barcode ?? ""}`.toLocaleLowerCase(locale).includes(s)) &&
      (!categories.length || categories.includes(i.category ?? "")) &&
      (level === "all" || levelOf(i) === level),
  );
  const cats = [...new Set(data.items.map((i) => i.category ?? ""))].filter(Boolean).sort();
  const cols: Column<Item>[] = [
    {
      id: "name",
      header: t("stock.product"),
      sortValue: (i) => i.name,
      width: "34%",
      cell: (i) => (
        <span className="flex min-w-0 flex-col">
          <button type="button" onClick={() => navigate(`/items/${i.id}`)} className="truncate text-start font-medium text-fg hover:underline">
            {i.name}
          </button>
          <span className="font-mono text-2xs text-fg-muted">{i.sku}</span>
        </span>
      ),
    },
    { id: "category", header: t("item.category"), sortValue: (i) => i.category ?? "", cell: (i) => i.category ?? <span className="text-fg-muted">–</span> },
    {
      id: "onHand",
      header: t("stock.onHand"),
      align: "right",
      mono: true,
      sortValue: onHandOf,
      cell: (i) => qty(ctx.me, onHandOf(i), i.unit, locale),
    },
    { id: "min", header: t("item.min"), align: "right", mono: true, cell: (i) => (i.min !== null ? num(i.min, locale) : "–") },
    { id: "level", header: t("stock.level"), sortValue: (i) => ["out", "low", "ok"].indexOf(levelOf(i)), cell: (i) => <LevelBadge level={levelOf(i)} t={t} /> },
    ...(viewer
      ? [
          {
            id: "value",
            header: t("stock.value"),
            align: "right" as const,
            mono: true,
            sortValue: (i: Item) => i.value ?? 0,
            cell: (i: Item) => money(i.value ?? 0, locale),
          },
        ]
      : []),
  ];
  const low = data.items.filter((i) => i.level === "low").length;
  const out = data.items.filter((i) => i.level === "out" && i.min !== null).length;
  return (
    <>
      <PageHeader
        title={t("stock.title")}
        description={t("stock.description")}
        actions={
          can("editor") && (
            <Button variant="primary" icon={<Plus />} onClick={() => setAdding(true)}>
              {t("item.new")}
            </Button>
          )
        }
      />
      {data.items.length > 0 && (
        <KpiGrid minWidth={170} className="mb-2.5">
          <KpiCard label={t("stock.products")} value={String(data.items.length)} />
          {viewer && (
            <KpiCard
              label={t("stock.value")}
              value={money(ctx.summary?.value ?? 0, locale)}
              delta={{ label: t(`valuation.${ctx.me.valuation}`), intent: "neutral" }}
            />
          )}
          <KpiCard label={t("stock.low")} value={String(low)} tone={low ? "warning" : undefined} />
          <KpiCard label={t("stock.out")} value={String(out)} tone={out ? "danger" : undefined} />
          <KpiCard label={t("stock.expiring")} value={String(ctx.summary?.expiring ?? 0)} tone={ctx.summary?.expiring ? "warning" : undefined} />
        </KpiGrid>
      )}
      {data.items.length === 0 ? (
        <EmptyState
          icon={<Boxes />}
          title={t("stock.none")}
          action={
            can("editor") && (
              <span className="flex gap-1.5">
                <Button icon={<FileUp />} onClick={() => navigate("/transfer")}>
                  {t("stock.import")}
                </Button>
                <Button variant="primary" icon={<Plus />} onClick={() => setAdding(true)}>
                  {t("item.new")}
                </Button>
              </span>
            )
          }
        >
          {t("stock.noneDetail")}
        </EmptyState>
      ) : (
        <>
          <div className="mb-2.5">
            <FilterBar onClear={categories.length || level !== "all" || s ? () => (setCategories([]), setLevel("all"), setSearch("")) : undefined}>
              <SearchInput label={t("stock.search")} placeholder={t("stock.search")} value={search} onChange={(e) => setSearch(e.target.value)} />
              <SegmentedControl
                label={t("stock.warehouse")}
                value={wh}
                onChange={setWh}
                options={[{ value: "all", label: t("stock.all") }, ...ctx.me.warehouses.map((w) => ({ value: w.id, label: w.name }))]}
              />
              <SegmentedControl
                label={t("stock.level")}
                value={level}
                onChange={setLevel}
                options={[
                  { value: "all", label: t("stock.all") },
                  { value: "low", label: t("level.low") },
                  { value: "out", label: t("level.out") },
                ]}
              />
              {cats.length > 0 && (
                <FacetFilter
                  label={t("item.category")}
                  options={cats.map((c) => ({ value: c, count: data.items.filter((i) => i.category === c).length }))}
                  selected={categories}
                  onChange={setCategories}
                />
              )}
            </FilterBar>
          </div>
          <Panel flush>
            <DataTable
              label={t("stock.title")}
              columns={cols}
              rows={rows}
              getRowId={(i) => i.id}
              minWidth={viewer ? 860 : 700}
              defaultSort={{ id: "level", direction: "asc" }}
              empty={t("stock.noMatch")}
            />
          </Panel>
        </>
      )}
      {adding && (
        <ItemDialog
          ctx={ctx}
          item={null}
          open
          onClose={() => setAdding(false)}
          onSaved={(i) => {
            setAdding(false);
            reload();
            ctx.onChanged();
            navigate(`/items/${i.id}`);
          }}
        />
      )}
    </>
  );
}

export function ItemPage(ctx: Ctx & { id: string }) {
  const t = useT();
  const [locale] = useLocalePreference();
  const { can } = useAuth();
  const [i, reload] = useLoad<ItemDetail>(ctx.call, `/api/v1/items/${encodeURIComponent(ctx.id)}`);
  const [editing, setEditing] = useState(false);
  const [moving, setMoving] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const back = (
    <Button variant="ghost" icon={<ArrowLeft />} onClick={() => navigate("/stock")}>
      {t("common.back")}
    </Button>
  );
  if (i === undefined) return <PageHeader title={t("loading")} actions={back} />;
  if (i === null) return <PageHeader title={t("item.notFound")} actions={back} />;
  const viewer = can("viewer");
  const editor = can("editor");
  const archive = async () => {
    try {
      await ctx.call(`/api/v1/items/${i.id}`, patch({ active: !i.active }));
      setNote({ text: i.active ? t("item.archived", { name: i.name }) : t("item.restored", { name: i.name }) });
      reload();
      ctx.onChanged();
    } catch (err) {
      setNote({ text: message(err), tone: "danger" });
    }
  };
  return (
    <>
      <PageHeader
        title={i.name}
        description={[i.sku, i.category, i.group && t("item.variantOf", { group: i.group })].filter(Boolean).join(" · ")}
        meta={
          <span className="flex flex-wrap gap-1">
            <LevelBadge level={i.level} t={t} />
            {i.tracking !== "none" && <Badge tone="info">{t(`tracking.${i.tracking}`)}</Badge>}
            {!i.active && <Badge tone="neutral">{t("item.archivedBadge")}</Badge>}
          </span>
        }
        actions={
          <span className="flex flex-wrap gap-1.5">
            {back}
            <Button icon={<Tag />} onClick={() => navigate(`/labels?item=${encodeURIComponent(i.sku)}`)}>
              {t("item.label")}
            </Button>
            {editor && (
              <>
                <Button icon={<Archive />} onClick={() => void archive()}>
                  {i.active ? t("item.archive") : t("item.restore")}
                </Button>
                <Button icon={<Pencil />} onClick={() => setEditing(true)}>
                  {t("item.change")}
                </Button>
              </>
            )}
            {i.active && (
              <Button variant="primary" icon={<ArrowLeftRight />} onClick={() => setMoving(true)}>
                {t("moves.new")}
              </Button>
            )}
          </span>
        }
      />
      {note && <Notice tone={note.tone}>{note.text}</Notice>}
      {i.level === "low" && i.min !== null && (
        <Callout tone="warning" title={t("item.underMin", { min: qty(ctx.me, i.min, i.unit, locale) })} className="mb-2.5">
          {t("item.underMinDetail")}
        </Callout>
      )}
      <KpiGrid minWidth={170} className="mb-2.5">
        <KpiCard label={t("stock.onHand")} value={num(i.onHand, locale)} unit={unitName(ctx.me, i.unit)} />
        {viewer && <KpiCard label={t("stock.value")} value={money(i.value ?? 0, locale)} />}
        {viewer && (
          <KpiCard
            label={t("item.averageCost")}
            value={money(i.averageCost ?? 0, locale)}
            delta={{ label: t(`valuation.${ctx.me.valuation}`), intent: "neutral" }}
          />
        )}
        <KpiCard
          label={t("item.minMax")}
          value={i.min !== null ? `${num(i.min, locale)}${i.max !== null ? ` – ${num(i.max, locale)}` : ""}` : "–"}
          delta={{ label: t(`abc.${i.class}`), intent: "neutral" }}
        />
      </KpiGrid>
      <div className="iv-side grid gap-2.5">
        <div className="flex min-w-0 flex-col gap-2.5">
          <Panel title={t("item.byPlace")} flush>
            <DataTable
              label={t("item.byPlace")}
              columns={[
                { id: "wh", header: t("stock.warehouse"), cell: (s) => warehouseName(ctx.me, s.warehouse) },
                { id: "loc", header: t("item.location"), mono: true, cell: (s) => s.location ?? "–" },
                ...(i.tracking !== "none"
                  ? [
                      {
                        id: "lot",
                        header: t(i.tracking === "serial" ? "item.serial" : "item.lot"),
                        mono: true,
                        cell: (s: ItemDetail["stock"][number]) => s.lot?.code ?? "–",
                      },
                      { id: "exp", header: t("item.expiry"), cell: (s: ItemDetail["stock"][number]) => (s.lot?.expires ? day(s.lot.expires, locale) : "–") },
                    ]
                  : []),
                { id: "qty", header: t("moves.quantity"), align: "right", mono: true, cell: (s) => num(s.quantity, locale) },
              ]}
              rows={i.stock}
              getRowId={(s) => `${s.warehouse}:${s.location}:${s.lot?.id}`}
              empty={t("item.noStock")}
            />
          </Panel>
          <Panel title={t("item.lastMoves")} flush>
            <DataTable
              label={t("item.lastMoves")}
              columns={[
                { id: "date", header: t("moves.date"), cell: (m) => day(m.date, locale) },
                { id: "type", header: t("moves.type"), cell: (m) => <StatusBadge tone={MOVE_TONE[m.type]}>{t(`type.${m.type}`)}</StatusBadge> },
                {
                  id: "where",
                  header: t("moves.where"),
                  cell: (m) => (m.from && m.to ? `${place(ctx.me, m.from)} → ${place(ctx.me, m.to)}` : place(ctx.me, m.from ?? m.to)),
                },
                {
                  id: "qty",
                  header: t("moves.quantity"),
                  align: "right",
                  mono: true,
                  cell: (m) => `${m.to && !m.from ? "+" : m.from && !m.to ? "−" : ""}${num(m.quantity, locale)}`,
                },
                { id: "why", header: t("moves.reason"), cell: (m) => m.reference ?? m.reason ?? "–" },
                { id: "by", header: t("moves.by"), cell: (m) => m.by },
              ]}
              rows={i.moves}
              getRowId={(m) => m.id}
              empty={t("item.noMoves")}
              minWidth={640}
            />
          </Panel>
        </div>
        <div className="flex min-w-0 flex-col gap-2.5">
          <Panel title={t("item.byWarehouse")}>
            <ul className="iv-list flex flex-col gap-1.5 text-xs" aria-label={t("item.byWarehouse")}>
              {i.warehouses.map((w) => (
                <li key={w.warehouse} className="flex items-center justify-between gap-2">
                  <span className="text-fg">{warehouseName(ctx.me, w.warehouse)}</span>
                  <span className="flex items-center gap-2 font-mono">
                    {num(w.onHand, locale)}
                    {w.min !== null && <span className="text-fg-muted">{t("item.whMin", { min: num(w.min, locale) })}</span>}
                  </span>
                </li>
              ))}
            </ul>
          </Panel>
          <Panel title={t("item.details")}>
            <dl className="iv-settings-list grid gap-x-3 gap-y-1.5 text-xs">
              <dt className="text-fg-muted">{t("item.barcode")}</dt>
              <dd className="m-0 font-mono">{i.barcode ?? "–"}</dd>
              <dt className="text-fg-muted">{t("item.unit")}</dt>
              <dd className="m-0">{`${unitName(ctx.me, i.unit)} (${i.unit})`}</dd>
              {i.packs.map((p) => (
                <div key={p.unit} className="contents">
                  <dt className="text-fg-muted">{unitName(ctx.me, p.unit)}</dt>
                  <dd className="m-0">
                    {qty(ctx.me, p.factor, i.unit, locale)}
                    {p.barcode && <span className="block font-mono text-2xs text-fg-muted">{p.barcode}</span>}
                  </dd>
                </div>
              ))}
              {viewer && (
                <>
                  <dt className="text-fg-muted">{t("item.cost")}</dt>
                  <dd className="m-0">{money(i.cost ?? 0, locale)}</dd>
                </>
              )}
              {Object.entries(i.attributes).map(([k, v]) => (
                <div key={k} className="contents">
                  <dt className="text-fg-muted">{k}</dt>
                  <dd className="m-0">{v}</dd>
                </div>
              ))}
              {i.counted.map((c) => (
                <div key={c.warehouse} className="contents">
                  <dt className="text-fg-muted">{t("item.countedIn", { warehouse: warehouseName(ctx.me, c.warehouse) })}</dt>
                  <dd className="m-0">{when(c.at, locale)}</dd>
                </div>
              ))}
            </dl>
            {i.description && <p className="mb-0 mt-2 text-xs text-fg-muted">{i.description}</p>}
          </Panel>
          {i.variants.length > 0 && (
            <Panel title={t("item.variants")}>
              <ul className="iv-list flex flex-col gap-1.5 text-xs" aria-label={t("item.variants")}>
                {i.variants.map((v) => (
                  <li key={v.id} className="flex items-center justify-between gap-2">
                    <button type="button" className="truncate text-start text-fg hover:underline" onClick={() => navigate(`/items/${v.id}`)}>
                      {Object.values(v.attributes).join(" · ") || v.name}
                    </button>
                    <span className="font-mono">{num(v.onHand, locale)}</span>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>
      </div>
      {editing && (
        <ItemDialog
          ctx={ctx}
          item={i}
          open
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            setNote({ text: t("item.saved") });
            reload();
            ctx.onChanged();
          }}
        />
      )}
      {moving && (
        <MoveDialog
          ctx={ctx}
          item={i}
          open
          onClose={() => setMoving(false)}
          onDone={(text) => {
            setMoving(false);
            setNote({ text });
            reload();
            ctx.onChanged();
          }}
        />
      )}
    </>
  );
}
