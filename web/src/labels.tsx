// Labels to print: products with a QR code of their SKU and a Code 128 barcode of their barcode (or SKU), and locations
// with a QR code of warehouse/location, which the scanner reads back. Drawn here as SVG, so nothing leaves the page.
import { Button, DataTable, PageHeader, Panel, SegmentedControl, SelectField, TextField } from "@openasy/ui";
import { Printer } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { encode } from "uqr";
import type { Ctx } from "./App.tsx";
import type { Item } from "./api.ts";
import { useLoad, warehouseName } from "./common.tsx";
import { useT } from "./i18n.ts";

/** Code 128's bar and space widths for each value, 0 to 106 (the last is the stop). */
export const CODE128 = (
  "212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 " +
  "221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 " +
  "231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 " +
  "314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 " +
  "111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 " +
  "114131 311141 411131 211412 211214 211232 2331112"
).split(" ");

/** The widths of a text in Code 128, code set B: the start, each character, the check value and the stop. Null for a character set B has not. */
export function code128(text: string): number[] | null {
  const values = [...text].map((c) => c.charCodeAt(0) - 32);
  if (!values.length || values.some((v) => v < 0 || v > 95)) return null;
  const check = (104 + values.reduce((n, v, i) => n + v * (i + 1), 0)) % 103;
  return [104, ...values, check, 106].flatMap((v) => CODE128[v]!.split("").map(Number));
}

function Barcode({ text }: { text: string }) {
  const widths = code128(text);
  if (!widths) return null;
  const bars: Array<{ x: number; w: number }> = [];
  let x = 10;
  for (const [i, w] of widths.entries()) {
    if (i % 2 === 0) bars.push({ x, w });
    x += w;
  }
  const total = x + 10;
  return (
    <svg viewBox={`0 0 ${total} 40`} role="img" aria-label={text} preserveAspectRatio="none">
      <rect width={total} height="40" fill="#fff" />
      {bars.map((b) => (
        <rect key={b.x} x={b.x} y="0" width={b.w} height="40" fill="#000" />
      ))}
    </svg>
  );
}

function Qr({ text }: { text: string }) {
  const q = useMemo(() => encode(text, { ecc: "M", border: 1 }), [text]);
  return (
    <svg viewBox={`0 0 ${q.size} ${q.size}`} role="img" aria-label={`QR ${text}`} shapeRendering="crispEdges">
      <rect width={q.size} height={q.size} fill="#fff" />
      {q.data.flatMap((row, y) => row.map((on, x) => (on ? <rect key={`${x}:${y}`} x={x} y={y} width="1" height="1" fill="#000" /> : null)))}
    </svg>
  );
}

interface Label {
  id: string;
  title: string;
  detail: string;
  qr: string;
  barcode: string | null;
}

export function LabelsPage(ctx: Ctx) {
  const t = useT();
  const initial = new URLSearchParams(window.location.search).get("item");
  const [kind, setKind] = useState<"items" | "locations">("items");
  const [selected, setSelected] = useState<string[]>([]);
  const [copies, setCopies] = useState("1");
  const [wh, setWh] = useState(ctx.me.warehouses[0]?.id ?? "");
  const [data] = useLoad<{ items: Item[] }>(ctx.call, "/api/v1/items");
  const items = data?.items ?? [];
  // Opened from a product's page: that product is chosen.
  useEffect(() => {
    const i = initial ? data?.items.find((x) => x.sku === initial || x.id === initial) : undefined;
    if (i) setSelected([i.id]);
  }, [data, initial]);
  const n = Math.min(100, Math.max(1, Number(copies) || 1));
  const labels: Label[] =
    kind === "items"
      ? items
          .filter((i) => selected.includes(i.id))
          .map((i) => ({ id: i.id, title: i.name, detail: i.sku, qr: i.sku, barcode: i.barcode ?? (code128(i.sku) ? i.sku : null) }))
      : (ctx.me.warehouses.find((w) => w.id === wh)?.locations ?? []).map((l) => ({
          id: l,
          title: l,
          detail: warehouseName(ctx.me, wh),
          qr: `${wh}/${l}`,
          barcode: code128(`${wh}/${l}`) ? `${wh}/${l}` : null,
        }));
  const sheet = labels.flatMap((l) => Array.from({ length: kind === "items" ? n : 1 }, (_, k) => ({ ...l, key: `${l.id}:${k}` })));
  return (
    <>
      <PageHeader
        title={t("labels.title")}
        description={t("labels.description")}
        actions={
          <Button variant="primary" icon={<Printer />} disabled={!sheet.length} onClick={() => window.print()}>
            {t("labels.print", { count: sheet.length })}
          </Button>
        }
      />
      <div className="iv-side grid gap-2.5">
        <div className="flex min-w-0 flex-col gap-2.5">
          <Panel>
            <div className="flex flex-wrap items-end gap-2.5">
              <SegmentedControl
                label={t("labels.kind")}
                value={kind}
                onChange={setKind}
                options={[
                  { value: "items", label: t("labels.items") },
                  { value: "locations", label: t("labels.locations") },
                ]}
              />
              {kind === "items" ? (
                <div className="w-28">
                  <TextField label={t("labels.copies")} value={copies} onChange={(e) => setCopies(e.target.value)} inputMode="numeric" />
                </div>
              ) : (
                <SelectField
                  label={t("stock.warehouse")}
                  value={wh}
                  onChange={(e) => setWh(e.target.value)}
                  options={ctx.me.warehouses.map((w) => ({ value: w.id, label: w.name }))}
                />
              )}
            </div>
          </Panel>
          {kind === "items" && (
            <Panel title={t("labels.choose")} flush>
              <DataTable
                label={t("labels.choose")}
                columns={[
                  { id: "name", header: t("stock.product"), sortValue: (i) => i.name, cell: (i) => i.name },
                  { id: "sku", header: t("item.sku"), mono: true, cell: (i) => i.sku },
                  { id: "barcode", header: t("item.barcode"), mono: true, cell: (i) => i.barcode ?? "–" },
                ]}
                rows={items}
                getRowId={(i) => i.id}
                selectable
                selectedIds={selected}
                onSelectionChange={setSelected}
                pageSize={25}
                minWidth={520}
                empty={t("stock.none")}
              />
            </Panel>
          )}
        </div>
        <Panel title={t("labels.preview")} description={t("labels.previewDetail")}>
          {sheet.length ? (
            <div className="iv-labels" aria-label={t("labels.preview")}>
              {sheet.map((l) => (
                <div key={l.key} className="iv-label">
                  <Qr text={l.qr} />
                  <div className="flex min-w-0 flex-col gap-1">
                    <strong className="truncate text-xs">{l.title}</strong>
                    <span className="truncate font-mono text-2xs">{l.detail}</span>
                    {l.barcode && <Barcode text={l.barcode} />}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="m-0 text-xs text-fg-muted">{t("labels.nothing")}</p>
          )}
        </Panel>
      </div>
    </>
  );
}
