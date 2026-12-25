// Integrations (Invoices, and what Purchasing calls) and the read-only settings file.
import { Callout, DataTable, PageHeader, Panel, StatusBadge, useLocalePreference } from "@openasy/ui";
import type { Ctx } from "./App.tsx";
import type { Integrations, Settings } from "./api.ts";
import { Code, day, money, useLoad, warehouseName, when } from "./common.tsx";
import { FileSettingsPage } from "./FileSettings.tsx";
import { useT } from "./i18n.ts";

export function IntegrationsPage(ctx: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [links] = useLoad<Integrations>(ctx.call, "/api/v1/integrations");
  const origin = window.location.origin;
  if (links === undefined) return <PageHeader title={t("integrations.title")} description={t("loading")} />;
  const inv = links?.invoices;
  const state = !inv?.configured ? "off" : inv.errorAt && (!inv.okAt || inv.errorAt > inv.okAt) ? "failing" : inv.okAt ? "ok" : "waiting";
  return (
    <>
      <PageHeader title={t("integrations.title")} description={t("integrations.description")} />
      <div className="iv-halves grid gap-2.5">
        <Panel
          title="Invoices"
          description={t("integrations.invoices")}
          aria-label="Invoices"
          actions={
            <StatusBadge tone={state === "ok" ? "success" : state === "failing" ? "danger" : state === "waiting" ? "warning" : "neutral"}>
              {t(`integrations.state.${state}`)}
            </StatusBadge>
          }
        >
          {!inv?.configured ? (
            <Code label="Invoices">{`invoices:
  url: http://invoices:8080
  token: INVENTORY_INVOICES_TOKEN   # an Invoices token with the viewer role
  warehouse: ${ctx.me.warehouses[0]?.id ?? "main"}                     # where sales leave from
  catalog: true                     # add its products marked as stock`}</Code>
          ) : (
            <div className="flex flex-col gap-1 text-xs text-fg-muted">
              <span className="font-mono text-fg">{inv.url}</span>
              <span>{t("integrations.sales", { count: inv.sales, warehouse: warehouseName(ctx.me, inv.warehouse) })}</span>
              {inv.okAt && <span>{t("integrations.okAt", { when: when(inv.okAt, locale) })}</span>}
              {state === "failing" && inv.error && <span className="text-danger-text">{inv.error}</span>}
            </div>
          )}
        </Panel>
        <Panel title="Purchasing" description={t("integrations.purchasing")} aria-label="Purchasing">
          <p className="mb-2 mt-0 text-xs text-fg-muted">
            {links?.purchasing.last
              ? t("integrations.receipts", { count: links.purchasing.receipts, when: when(links.purchasing.last, locale) })
              : t("integrations.noReceipts")}
          </p>
          <Code label="Purchasing">{`POST ${origin}/api/v1/receipts
GET  ${origin}/api/v1/reorder
GET  ${origin}/api/v1/stock?sku=CBL-USB-C
Authorization: Bearer <an Inventory token with the user role or higher>`}</Code>
          <a href="/api/docs/" className="mt-2 block text-xs">
            {t("integrations.reference")}
          </a>
        </Panel>
      </div>
      {inv && inv.unmatched.length > 0 && (
        <Panel title={t("integrations.unmatched")} description={t("integrations.unmatchedDetail")} flush className="mt-2.5">
          <DataTable
            label={t("integrations.unmatched")}
            columns={[
              { id: "date", header: t("moves.date"), cell: (u) => day(u.date, locale) },
              { id: "ref", header: t("moves.reference"), mono: true, cell: (u) => u.reference ?? "–" },
              { id: "code", header: t("item.sku"), mono: true, cell: (u) => u.code },
              { id: "qty", header: t("moves.quantity"), align: "right", mono: true, cell: (u) => `${u.quantity} ${u.unit}` },
              { id: "why", header: t("integrations.why"), cell: (u) => u.reason },
            ]}
            rows={inv.unmatched}
            getRowId={(u) => u.id}
            minWidth={720}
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
                ],
              },
            ]
          : []
      }
    />
  );
}
