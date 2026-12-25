// What to order, the reports (value, slow stock, lots that expire, ABC classes, in and out) and import and export.
import {
  BarList,
  Button,
  Callout,
  DataTable,
  EmptyState,
  FilterBar,
  KpiCard,
  KpiGrid,
  PageHeader,
  Panel,
  SegmentedControl,
  StatusBadge,
  Tabs,
  TextField,
  useLocalePreference,
} from "@openasy/ui";
import { useAuth } from "@openasy/auth/react";
import { FileDown, FileUp, ShoppingCart } from "lucide-react";
import { useState } from "react";
import type { Ctx } from "./App.tsx";
import type { AbcReport, ExpiringReport, FlowReport, ImportResult, ImportRow, ReorderLine, SlowReport, ValueReport } from "./api.ts";
import {
  Code,
  day,
  downloadCsv,
  FileButton,
  LevelBadge,
  message,
  money,
  MOVE_TONE,
  Notice,
  num,
  post,
  qty,
  today,
  useLoad,
  warehouseName,
  when,
  type Note,
} from "./common.tsx";
import { useT } from "./i18n.ts";

export function ReorderPage(ctx: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const { can } = useAuth();
  const [wh, setWh] = useState("all");
  const [data] = useLoad<{ items: ReorderLine[] }>(ctx.call, `/api/v1/reorder${wh === "all" ? "" : `?warehouse=${wh}`}`);
  if (data === undefined) return <PageHeader title={t("reorder.title")} description={t("loading")} />;
  if (data === null) return <PageHeader title={t("reorder.title")} description={t("loadFailed")} />;
  const viewer = can("viewer");
  const total = data.items.reduce((n, r) => n + (r.unitCost ?? 0) * r.suggested, 0);
  const download = () =>
    downloadCsv(`reorder-${today()}.csv`, [
      ["sku", "name", "warehouse", "on_hand", "min", "max", "suggested", "unit"],
      ...data.items.map((r) => [r.item.sku, r.item.name, r.warehouse ?? "", r.onHand, r.min, r.max, r.suggested, r.item.unit]),
    ]);
  return (
    <>
      <PageHeader
        title={t("reorder.title")}
        description={t("reorder.description")}
        actions={
          data.items.length > 0 && (
            <Button icon={<FileDown />} onClick={download}>
              {t("reorder.download")}
            </Button>
          )
        }
      />
      <div className="mb-2.5">
        <SegmentedControl
          label={t("stock.warehouse")}
          value={wh}
          onChange={setWh}
          options={[{ value: "all", label: t("reorder.overall") }, ...ctx.me.warehouses.map((w) => ({ value: w.id, label: w.name }))]}
        />
      </div>
      {data.items.length === 0 ? (
        <EmptyState icon={<ShoppingCart />} title={t("reorder.none")}>
          {t("reorder.noneDetail")}
        </EmptyState>
      ) : (
        <>
          <KpiGrid minWidth={170} className="mb-2.5">
            <KpiCard label={t("reorder.lines")} value={String(data.items.length)} />
            <KpiCard label={t("reorder.out")} value={String(data.items.filter((r) => r.level === "out").length)} tone="danger" />
            {viewer && (
              <KpiCard label={t("reorder.estimate")} value={money(Math.round(total), locale)} delta={{ label: t("reorder.atCost"), intent: "neutral" }} />
            )}
          </KpiGrid>
          <Panel flush>
            <DataTable
              label={t("reorder.title")}
              columns={[
                {
                  id: "item",
                  header: t("stock.product"),
                  width: "30%",
                  sortValue: (r) => r.item.name,
                  cell: (r) => (
                    <span className="flex min-w-0 flex-col">
                      <a href={`/items/${r.item.id}`} className="truncate font-medium text-fg hover:underline">
                        {r.item.name}
                      </a>
                      <span className="font-mono text-2xs text-fg-muted">{r.item.sku}</span>
                    </span>
                  ),
                },
                { id: "wh", header: t("stock.warehouse"), cell: (r) => (r.warehouse ? warehouseName(ctx.me, r.warehouse) : t("reorder.all")) },
                { id: "onHand", header: t("stock.onHand"), align: "right", mono: true, cell: (r) => num(r.onHand, locale) },
                { id: "min", header: t("item.min"), align: "right", mono: true, cell: (r) => num(r.min, locale) },
                { id: "max", header: t("item.max"), align: "right", mono: true, cell: (r) => (r.max === null ? "–" : num(r.max, locale)) },
                {
                  id: "suggested",
                  header: t("reorder.suggested"),
                  align: "right",
                  mono: true,
                  sortValue: (r) => r.suggested,
                  cell: (r) => qty(ctx.me, r.suggested, r.item.unit, locale),
                },
                { id: "level", header: t("stock.level"), cell: (r) => <LevelBadge level={r.level} t={t} /> },
                ...(viewer
                  ? [
                      {
                        id: "cost",
                        header: t("reorder.orderValue"),
                        align: "right" as const,
                        mono: true,
                        cell: (r: ReorderLine) => money(Math.round((r.unitCost ?? 0) * r.suggested), locale),
                      },
                    ]
                  : []),
                { id: "last", header: t("reorder.lastReceived"), cell: (r) => (r.lastReceived ? day(r.lastReceived, locale) : "–") },
              ]}
              rows={data.items}
              getRowId={(r) => `${r.item.id}:${r.warehouse}`}
              minWidth={viewer ? 980 : 860}
            />
          </Panel>
          <p className="mb-0 mt-2 text-xs text-fg-muted">{t("reorder.purchasing")}</p>
        </>
      )}
    </>
  );
}

type Tab = "value" | "slow" | "expiring" | "abc" | "flow";

function ValueTab(ctx: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [by, setBy] = useState<"warehouse" | "category" | "item">("warehouse");
  const [r] = useLoad<ValueReport>(ctx.call, `/api/v1/reports/value?by=${by}`);
  return (
    <>
      <div className="mb-2.5">
        <SegmentedControl
          label={t("reports.by")}
          value={by}
          onChange={setBy}
          options={(["warehouse", "category", "item"] as const).map((v) => ({ value: v, label: t(`reports.byValue.${v}`) }))}
        />
      </div>
      {r && (
        <div className="iv-side grid gap-2.5">
          <Panel title={t("reports.valueBy", { by: t(`reports.byValue.${by}`) })}>
            <BarList
              label={t("reports.valueBy", { by: t(`reports.byValue.${by}`) })}
              items={r.rows.slice(0, 20).map((x) => ({ id: x.id || "none", label: x.label || t("reports.noCategory"), value: x.value }))}
              format={(v) => money(v, locale)}
            />
          </Panel>
          <KpiGrid minWidth={150}>
            <KpiCard label={t("reports.total")} value={money(r.total, locale)} delta={{ label: t(`valuation.${r.valuation}`), intent: "neutral" }} />
            <KpiCard label={t("stock.products")} value={String(r.rows.reduce((n, x) => n + x.items, 0))} />
          </KpiGrid>
        </div>
      )}
    </>
  );
}

function SlowTab(ctx: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [r] = useLoad<SlowReport>(ctx.call, "/api/v1/reports/slow");
  if (!r) return null;
  return (
    <Panel title={t("reports.slowTitle", { days: r.days })} flush>
      <DataTable
        label={t("reports.slow")}
        columns={[
          { id: "item", header: t("stock.product"), cell: (x) => `${x.item.name} · ${x.item.sku}` },
          { id: "onHand", header: t("stock.onHand"), align: "right", mono: true, cell: (x) => qty(ctx.me, x.onHand, x.item.unit, locale) },
          { id: "value", header: t("stock.value"), align: "right", mono: true, sortValue: (x) => x.value ?? 0, cell: (x) => money(x.value ?? 0, locale) },
          { id: "out", header: t("reports.lastOut"), cell: (x) => (x.lastOut ? day(x.lastOut, locale) : t("reports.never")) },
          { id: "in", header: t("reorder.lastReceived"), cell: (x) => (x.lastIn ? day(x.lastIn, locale) : "–") },
        ]}
        rows={r.items}
        getRowId={(x) => x.item.id}
        minWidth={720}
        empty={t("reports.noSlow")}
      />
    </Panel>
  );
}

function ExpiringTab(ctx: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [r] = useLoad<ExpiringReport>(ctx.call, "/api/v1/reports/expiring");
  if (!r) return null;
  return (
    <Panel title={t("reports.expiringTitle", { days: r.days })} flush>
      <DataTable
        label={t("reports.expiring")}
        columns={[
          { id: "item", header: t("stock.product"), cell: (x) => `${x.item.name} · ${x.item.sku}` },
          { id: "lot", header: t("item.lot"), mono: true, cell: (x) => x.lot.code },
          {
            id: "exp",
            header: t("item.expiry"),
            cell: (x) => (
              <span className="flex items-center gap-1.5">
                {x.lot.expires ? day(x.lot.expires, locale) : "–"}
                {x.expired && <StatusBadge tone="danger">{t("reports.expired")}</StatusBadge>}
              </span>
            ),
          },
          { id: "where", header: t("moves.where"), cell: (x) => [warehouseName(ctx.me, x.warehouse), x.location].filter(Boolean).join(" · ") },
          { id: "qty", header: t("moves.quantity"), align: "right", mono: true, cell: (x) => qty(ctx.me, x.quantity, x.item.unit, locale) },
          { id: "value", header: t("stock.value"), align: "right", mono: true, cell: (x) => (x.value === null ? "–" : money(x.value, locale)) },
        ]}
        rows={r.lots}
        getRowId={(x) => `${x.lot.id}:${x.warehouse}:${x.location}`}
        minWidth={760}
        empty={t("reports.noExpiring")}
      />
    </Panel>
  );
}

function AbcTab(ctx: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [r] = useLoad<AbcReport>(ctx.call, "/api/v1/reports/abc");
  if (!r) return null;
  return (
    <>
      <KpiGrid minWidth={170} className="mb-2.5">
        {(["a", "b", "c"] as const).map((k) => (
          <KpiCard
            key={k}
            label={t(`abc.${k}`)}
            value={String(r.classes[k])}
            delta={{ label: t("reports.countedEvery", { days: r.cycle[k] }), intent: "neutral" }}
          />
        ))}
      </KpiGrid>
      <Panel flush>
        <DataTable
          label={t("reports.abc")}
          columns={[
            { id: "item", header: t("stock.product"), cell: (x) => `${x.item.name} · ${x.item.sku}` },
            { id: "class", header: t("reports.class"), cell: (x) => x.class.toUpperCase() },
            {
              id: "out",
              header: t("reports.outValue"),
              align: "right",
              mono: true,
              sortValue: (x) => x.outValue ?? 0,
              cell: (x) => money(x.outValue ?? 0, locale),
            },
            { id: "share", header: t("reports.share"), align: "right", mono: true, cell: (x) => `${num(x.share, locale, 1)}%` },
            { id: "counted", header: t("reports.lastCounted"), cell: (x) => (x.lastCounted ? when(x.lastCounted, locale) : t("reports.never")) },
            { id: "next", header: t("reports.nextCount"), cell: (x) => (x.nextCount ? day(x.nextCount, locale) : t("reports.now")) },
          ]}
          rows={r.items}
          getRowId={(x) => x.item.id}
          minWidth={760}
        />
      </Panel>
    </>
  );
}

function FlowTab(ctx: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [from, setFrom] = useState(`${today().slice(0, 7)}-01`);
  const [to, setTo] = useState(today());
  const [r] = useLoad<FlowReport>(ctx.call, from && to && from <= to ? `/api/v1/reports/flow?from=${from}&to=${to}` : null);
  return (
    <>
      <div className="mb-2.5 flex flex-wrap gap-2.5">
        <TextField label={t("reports.from")} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <TextField label={t("reports.to")} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
      </div>
      {r && (
        <>
          <div className="mb-2.5 flex flex-wrap gap-1.5" aria-label={t("reports.byType")}>
            {r.types.map((x) => (
              <StatusBadge key={x.type} tone={MOVE_TONE[x.type]}>
                {t("reports.typeCount", { type: t(`type.${x.type}`), count: x.moves })}
              </StatusBadge>
            ))}
          </div>
          <Panel flush>
            <DataTable
              label={t("reports.flow")}
              columns={[
                { id: "item", header: t("stock.product"), cell: (x) => `${x.item.name} · ${x.item.sku}` },
                { id: "in", header: t("reports.in"), align: "right", mono: true, cell: (x) => num(x.in, locale) },
                { id: "out", header: t("reports.out"), align: "right", mono: true, cell: (x) => num(x.out, locale) },
                { id: "inValue", header: t("reports.inValue"), align: "right", mono: true, cell: (x) => money(x.inValue ?? 0, locale) },
                { id: "outValue", header: t("reports.outValue"), align: "right", mono: true, cell: (x) => money(x.outValue ?? 0, locale) },
              ]}
              rows={r.items}
              getRowId={(x) => x.item.id}
              minWidth={680}
              empty={t("reports.noFlow")}
            />
          </Panel>
        </>
      )}
    </>
  );
}

export function ReportsPage(ctx: Ctx) {
  const t = useT();
  const [tab, setTab] = useState<Tab>("value");
  return (
    <>
      <PageHeader title={t("reports.title")} description={t("reports.description")} />
      <Tabs
        label={t("reports.title")}
        value={tab}
        onChange={setTab}
        className="mb-2.5"
        items={(["value", "slow", "expiring", "abc", "flow"] as const).map((v) => ({ value: v, label: t(`reports.${v}`) }))}
      />
      {tab === "value" ? (
        <ValueTab {...ctx} />
      ) : tab === "slow" ? (
        <SlowTab {...ctx} />
      ) : tab === "expiring" ? (
        <ExpiringTab {...ctx} />
      ) : tab === "abc" ? (
        <AbcTab {...ctx} />
      ) : (
        <FlowTab {...ctx} />
      )}
    </>
  );
}

const TEMPLATE = `sku;name;unit;category;barcode;cost;min;max;warehouse;location;quantity;lot;expires
CBL-USB-C;USB-C cable 1 m;C62;Cables;8690000000012;45,00;20;120;ist;A-01;30;;
SRM-500;Saline 500 ml;C62;Medical;;20,00;50;;ist;B-01;24;L2611;2027-06-30`;

export function TransferPage(ctx: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const { can } = useAuth();
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [check, setCheck] = useState<ImportResult | null>(null);
  const [note, setNote] = useState<Note>(null);
  const [from, setFrom] = useState(`${today().slice(0, 7)}-01`);
  const [to, setTo] = useState(today());
  const [imports, reload] = useLoad<{ imports: ImportRow[] }>(ctx.call, "/api/v1/imports");
  const run = async (dryRun: boolean) => {
    if (!file) return;
    try {
      const r = await ctx.call<ImportResult>("/api/v1/imports", post({ csv: file.text, filename: file.name, dryRun }));
      if (dryRun) setCheck(r);
      else {
        setNote({ text: t("transfer.imported", { added: r.added, changed: r.changed, stocked: r.stocked, duplicates: r.duplicates, skipped: r.skipped }) });
        setFile(null);
        setCheck(null);
        reload();
        ctx.onChanged();
      }
    } catch (err) {
      setNote({ text: message(err), tone: "danger" });
    }
  };
  return (
    <>
      <PageHeader title={t("transfer.title")} description={t("transfer.description")} />
      {note && <Notice tone={note.tone}>{note.text}</Notice>}
      <div className="iv-halves grid gap-2.5">
        <Panel title={t("transfer.export")} description={t("transfer.exportDetail")} aria-label={t("transfer.export")}>
          <div className="flex flex-col gap-2.5">
            <Button icon={<FileDown />} onClick={() => window.location.assign("/api/v1/exports/stock")}>
              {t("transfer.stock")}
            </Button>
            <FilterBar>
              <TextField label={t("reports.from")} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
              <TextField label={t("reports.to")} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
            </FilterBar>
            <Button icon={<FileDown />} onClick={() => window.location.assign(`/api/v1/exports/moves?from=${from}&to=${to}`)}>
              {t("transfer.moves")}
            </Button>
          </div>
        </Panel>
        <Panel title={t("transfer.import")} description={t("transfer.importDetail")} aria-label={t("transfer.import")}>
          {!can("editor") ? (
            <Callout tone="info" title={t("transfer.editorsOnly")} />
          ) : (
            <>
              <div className="mb-2.5 flex flex-wrap items-center gap-2">
                <FileButton
                  label={file?.name ?? t("transfer.choose")}
                  accept=".csv,text/csv"
                  icon={<FileUp />}
                  onFile={(f) => void f.text().then((text) => (setFile({ name: f.name, text }), setCheck(null)))}
                />
                <Button disabled={!file} onClick={() => void run(true)}>
                  {t("transfer.check")}
                </Button>
                <Button variant="primary" disabled={!check} onClick={() => void run(false)}>
                  {t("transfer.importIt")}
                </Button>
              </div>
              {check && (
                <div aria-label={t("transfer.preview")} className="mb-2.5 text-xs">
                  <p className="iv-gap m-0 text-fg">
                    {t("transfer.wouldDo", {
                      added: check.added,
                      changed: check.changed,
                      stocked: check.stocked,
                      duplicates: check.duplicates,
                      skipped: check.skipped,
                    })}
                  </p>
                  <ul className="iv-list flex flex-col gap-0.5 text-danger-text">
                    {check.problems.map((p) => (
                      <li key={p.line}>{t("transfer.line", { line: p.line, error: p.error })}</li>
                    ))}
                  </ul>
                </div>
              )}
              <Code label={t("transfer.template")}>{TEMPLATE}</Code>
            </>
          )}
        </Panel>
      </div>
      {imports && imports.imports.length > 0 && (
        <Panel title={t("transfer.last")} flush className="mt-2.5">
          <DataTable
            label={t("transfer.last")}
            columns={[
              { id: "at", header: t("moves.date"), cell: (r) => when(r.at, locale) },
              { id: "file", header: t("transfer.file"), cell: (r) => r.filename ?? "–" },
              { id: "by", header: t("moves.by"), cell: (r) => r.by },
              { id: "what", header: t("transfer.result"), cell: (r) => t("transfer.summary", { added: r.added, stocked: r.stocked, skipped: r.skipped }) },
            ]}
            rows={imports.imports}
            getRowId={(r) => r.id}
            minWidth={600}
          />
        </Panel>
      )}
    </>
  );
}
