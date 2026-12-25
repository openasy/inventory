// Integrations (Invoices and Purchasing, and what other tools call) and the read-only settings file.
import { Callout, DataTable, PageHeader, Panel, StatusBadge, useLocalePreference } from "@openasy/ui";
import type { Ctx } from "./App.tsx";
import type { Integrations, LinkState, Settings } from "./api.ts";
import { Code, day, money, useLoad, warehouseName, when } from "./common.tsx";
import { FileSettingsPage } from "./FileSettings.tsx";
import { useT } from "./i18n.ts";

const stateOf = (l: LinkState | undefined) => (!l?.configured ? "off" : l.errorAt && (!l.okAt || l.errorAt > l.okAt) ? "failing" : l.okAt ? "ok" : "waiting");
const TONE = { ok: "success", failing: "danger", waiting: "warning", off: "neutral" } as const;

export function IntegrationsPage(ctx: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [links] = useLoad<Integrations>(ctx.call, "/api/v1/integrations");
  if (links === undefined) return <PageHeader title={t("integrations.title")} description={t("loading")} />;
  const origin = window.location.origin;
  const first = ctx.me.warehouses[0]?.id ?? "main";
  const inv = links?.invoices;
  const pur = links?.purchasing;
  const products = [
    {
      name: "Invoices",
      detail: t("integrations.invoices"),
      link: inv,
      count: inv && t("integrations.sales", { count: inv.sales, warehouse: warehouseName(ctx.me, inv.warehouse) }),
      setup: `invoices:
  url: http://invoices:8080
  token: INVENTORY_INVOICES_TOKEN   # an Invoices token with the viewer role
  warehouse: ${first}                     # where sales leave from
  catalog: true                     # add its products marked as stock`,
    },
    {
      name: "Purchasing",
      detail: t("integrations.purchasing"),
      link: pur,
      count: pur && (pur.last ? t("integrations.receipts", { count: pur.receipts, when: when(pur.last, locale) }) : t("integrations.noReceipts")),
      setup: `purchasing:
  url: http://purchasing:8080
  token: INVENTORY_PURCHASING_TOKEN # a Purchasing token with the viewer role
  warehouse: ${first}                     # where deliveries arrive`,
    },
  ];
  const unmatched = [...(inv?.unmatched ?? []).map((u) => ({ ...u, from: "Invoices" })), ...(pur?.unmatched ?? []).map((u) => ({ ...u, from: "Purchasing" }))];
  return (
    <>
      <PageHeader title={t("integrations.title")} description={t("integrations.description")} />
      <div className="iv-halves grid gap-2.5">
        {products.map(({ name, detail, link, count, setup }) => {
          const state = stateOf(link);
          return (
            <Panel
              key={name}
              title={name}
              description={detail}
              aria-label={name}
              actions={<StatusBadge tone={TONE[state]}>{t(`integrations.state.${state}`)}</StatusBadge>}
            >
              {link?.configured ? (
                <div className="flex flex-col gap-1 text-xs text-fg-muted">
                  <span className="font-mono text-fg">{link.url}</span>
                  <span>{count}</span>
                  {link.okAt && <span>{t("integrations.okAt", { when: when(link.okAt, locale) })}</span>}
                  {state === "failing" && link.error && <span className="text-danger-text">{link.error}</span>}
                </div>
              ) : (
                <Code label={name}>{setup}</Code>
              )}
            </Panel>
          );
        })}
        <Panel title={t("integrations.other")} description={t("integrations.otherDetail")} aria-label={t("integrations.other")}>
          <Code label={t("integrations.other")}>{`POST ${origin}/api/v1/receipts
GET  ${origin}/api/v1/reorder
GET  ${origin}/api/v1/stock?sku=CBL-USB-C
Authorization: Bearer <an Inventory token with the user role or higher>`}</Code>
          <a href="/api/docs/" className="mt-2 block text-xs">
            {t("integrations.reference")}
          </a>
        </Panel>
      </div>
      {unmatched.length > 0 && (
        <Panel title={t("integrations.unmatched")} description={t("integrations.unmatchedDetail")} flush className="mt-2.5">
          <DataTable
            label={t("integrations.unmatched")}
            columns={[
              { id: "date", header: t("moves.date"), cell: (u) => day(u.date, locale) },
              { id: "from", header: t("integrations.from"), cell: (u) => u.from },
              { id: "ref", header: t("moves.reference"), mono: true, cell: (u) => u.reference ?? "–" },
              { id: "code", header: t("item.sku"), mono: true, cell: (u) => u.code ?? "–" },
              { id: "qty", header: t("moves.quantity"), align: "right", mono: true, cell: (u) => `${u.quantity} ${u.unit}` },
              { id: "why", header: t("integrations.why"), cell: (u) => u.reason },
            ]}
            rows={unmatched}
            getRowId={(u) => u.id}
            minWidth={760}
          />
        </Panel>
      )}
    </>
  );
}

export function SettingsFilePage({ settings, me }: Ctx & { settings: Settings }) {
  const t = useT();
  const [locale] = useLocalePreference();
  const f = settings.file;
  const c = settings.config;
  const applied = f?.appliedAt ? when(f.appliedAt, locale) : t("settings.notYet");
  return (
    <FileSettingsPage
      file="inventory.yaml"
      applied={applied}
      yaml={settings.yaml || t("settings.noFile")}
      problems={
        <>
          {f?.error && (
            <Callout tone="danger" title={t("file.notApplied")} className="mb-2.5">
              {f.error}
            </Callout>
          )}
          {!!f?.warnings.length && (
            <Callout tone="warning" title={t("settings.warnings")} className="mb-2.5">
              <ul className="iv-list">
                {f.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </Callout>
          )}
        </>
      }
      groups={
        c
          ? [
              {
                title: t("settings.warehouses"),
                items: c.warehouses.map((w) => ({
                  label: w.name,
                  value: w.locations.length ? w.locations.join(", ") : t("settings.noLocations"),
                  path: `warehouses.${w.id}`,
                })),
              },
              {
                title: t("settings.stock"),
                items: [
                  { label: t("settings.units"), value: c.units.map((u) => `${u.name} (${u.code})`).join(", "), path: "units" },
                  { label: t("settings.valuation"), value: t(`valuation.${c.valuation}`), path: "valuation" },
                  { label: t("settings.negative"), value: c.negativeStock ? t("settings.allowed") : t("settings.refused"), path: "negative_stock" },
                  { label: t("settings.issueReasons"), value: c.reasons.issue.join(", "), path: "reasons.issue" },
                  { label: t("settings.adjustmentReasons"), value: c.reasons.adjustment.join(", "), path: "reasons.adjustment" },
                ],
              },
              {
                title: t("settings.approvals"),
                description: t("settings.approvalsDetail"),
                items: [
                  {
                    label: t("settings.adjustmentsOver"),
                    value:
                      c.approvals.adjustmentsOver === null
                        ? t("settings.never")
                        : c.approvals.adjustmentsOver === 0
                          ? t("settings.every")
                          : t("settings.over", { amount: money(c.approvals.adjustmentsOver, locale) }),
                    path: "approvals.adjustments_over",
                  },
                  {
                    label: t("settings.approvers"),
                    value: c.approvals.approvers.length ? t("settings.editorsAnd", { list: c.approvals.approvers.join(", ") }) : t("settings.editors"),
                    path: "approvals.approvers",
                  },
                  { label: t("settings.blind"), value: c.counts.blind ? t("settings.yes") : t("settings.no"), path: "counts.blind" },
                  { label: t("settings.cycle"), value: t("settings.cycleValue", c.counts.cycle), path: "counts.cycle" },
                ],
              },
              {
                title: t("settings.reports"),
                items: [
                  { label: t("settings.slow"), value: t("settings.days", { count: c.slowAfterDays }), path: "reorder.slow_after" },
                  { label: t("settings.expiry"), value: t("settings.days", { count: c.expiryWarnDays }), path: "expiry.warn_before" },
                  {
                    label: "Invoices",
                    value: c.invoices
                      ? t("settings.invoicesOn", { minutes: c.invoices.everyMinutes, warehouse: warehouseName(me, c.invoices.warehouse) })
                      : t("settings.off"),
                    path: "invoices",
                  },
                  {
                    label: "Purchasing",
                    value: c.purchasing
                      ? t("settings.purchasingOn", {
                          minutes: c.purchasing.everyMinutes,
                          warehouse: [warehouseName(me, c.purchasing.warehouse), c.purchasing.location].filter(Boolean).join(", "),
                        })
                      : t("settings.off"),
                    path: "purchasing",
                  },
                ],
              },
            ]
          : []
      }
    />
  );
}
