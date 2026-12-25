// Counts: started for a warehouse or a location, in full, by cycle or for a category; counted on the phone line by line
// or by scanning; sent for approval; and approved by someone else, which turns the differences into movements. The
// approvals page also holds the adjustments that wait.
import {
  Button,
  Callout,
  DataTable,
  Dialog,
  EmptyState,
  KpiCard,
  KpiGrid,
  navigate,
  PageHeader,
  Panel,
  SegmentedControl,
  SelectField,
  StatusBadge,
  TextField,
  useLocalePreference,
  type Column,
  type Tone,
} from "@openasy/ui";
import { useAuth } from "@openasy/auth/react";
import { ArrowLeft, Check, ClipboardList, Inbox, Plus, ScanLine, Send, Trash2, Undo2, X } from "lucide-react";
import { useState } from "react";
import type { Ctx } from "./App.tsx";
import type { Adjustment, Count, CountDetail, CountLine, CountState, Item } from "./api.ts";
import { del, message, money, Notice, num, parseQty, post, put, qty, useLoad, warehouseName, when, Where, type Note } from "./common.tsx";
import { useT, type T } from "./i18n.ts";

export const COUNT_TONE: Record<CountState, Tone> = { open: "info", submitted: "warning", approved: "success", cancelled: "neutral" };

export function CountBadge({ state, t }: { state: CountState; t: T }) {
  return <StatusBadge tone={COUNT_TONE[state]}>{t(`countState.${state}`)}</StatusBadge>;
}

const placeOf = (ctx: Ctx, c: Count) => [warehouseName(ctx.me, c.warehouse), c.location].filter(Boolean).join(" · ");

function NewCountDialog({ ctx, onClose, onStarted }: { ctx: Ctx; onClose: () => void; onStarted: (c: CountDetail) => void }) {
  const t = useT();
  const [kind, setKind] = useState<"full" | "cycle" | "partial">("full");
  const [wh, setWh] = useState(ctx.me.warehouses[0]?.id ?? "");
  const [loc, setLoc] = useState("");
  const [category, setCategory] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [items] = useLoad<{ items: Item[] }>(ctx.call, kind === "partial" ? "/api/v1/items" : null);
  const categories = [...new Set((items?.items ?? []).map((i) => i.category).filter((c): c is string => !!c))].sort();
  const start = async () => {
    try {
      onStarted(
        await ctx.call<CountDetail>(
          "/api/v1/counts",
          post({
            warehouse: wh,
            kind,
            ...(loc && kind === "full" && { location: loc }),
            ...(kind === "partial" && { category }),
            ...(note.trim() && { note: note.trim() }),
          }),
        ),
      );
    } catch (err) {
      setError(message(err));
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t("counts.new")}
      onSubmit={(e) => {
        e.preventDefault();
        void start();
      }}
      footer={
        <>
          <Button type="button" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={kind === "partial" && !category}>
            {t("counts.start")}
          </Button>
        </>
      }
    >
      {error && <Notice tone="danger">{error}</Notice>}
      <SegmentedControl
        label={t("counts.kind")}
        value={kind}
        onChange={setKind}
        className="mb-2"
        options={(["full", "cycle", "partial"] as const).map((k) => ({ value: k, label: t(`countKind.${k}`) }))}
      />
      <p className="iv-gap m-0 text-xs text-fg-muted">{t(`countKind.${kind}Detail`)}</p>
      <div className="grid gap-2.5">
        <SelectField
          label={t("stock.warehouse")}
          value={wh}
          onChange={(e) => (setWh(e.target.value), setLoc(""))}
          options={ctx.me.warehouses.map((w) => ({ value: w.id, label: w.name }))}
        />
        {kind === "full" && (
          <SelectField
            label={t("item.location")}
            value={loc}
            onChange={(e) => setLoc(e.target.value)}
            options={[
              { value: "", label: t("counts.wholeWarehouse") },
              ...(ctx.me.warehouses.find((w) => w.id === wh)?.locations ?? []).map((l) => ({ value: l, label: l })),
            ]}
          />
        )}
        {kind === "partial" && (
          <SelectField
            label={t("item.category")}
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            options={[{ value: "", label: t("counts.chooseCategory") }, ...categories.map((c) => ({ value: c, label: c }))]}
          />
        )}
        <TextField label={t("moves.note")} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
      </div>
    </Dialog>
  );
}

export function CountsPage(ctx: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [state, setState] = useState<"active" | "all">("active");
  const [starting, setStarting] = useState(false);
  const [data] = useLoad<{ counts: Count[] }>(ctx.call, "/api/v1/counts");
  if (data === undefined) return <PageHeader title={t("counts.title")} description={t("loading")} />;
  if (data === null) return <PageHeader title={t("counts.title")} description={t("loadFailed")} />;
  const rows = data.counts.filter((c) => state === "all" || c.state === "open" || c.state === "submitted");
  const cols: Column<Count>[] = [
    {
      id: "number",
      header: t("counts.count"),
      cell: (c) => (
        <a href={`/counts/${c.id}`} className="font-medium text-fg hover:underline">
          {t("counts.name", { number: c.number, place: placeOf(ctx, c) })}
        </a>
      ),
    },
    { id: "kind", header: t("counts.kind"), cell: (c) => t(`countKind.${c.kind}`) },
    { id: "state", header: t("counts.state"), cell: (c) => <CountBadge state={c.state} t={t} /> },
    { id: "progress", header: t("counts.progress"), align: "right", mono: true, cell: (c) => t("counts.ofLines", { counted: c.counted, lines: c.lines }) },
    { id: "diff", header: t("counts.differences"), align: "right", mono: true, cell: (c) => (c.differences === null ? "–" : String(c.differences)) },
    { id: "by", header: t("counts.startedBy"), cell: (c) => `${c.by} · ${when(c.at, locale)}` },
  ];
  return (
    <>
      <PageHeader
        title={t("counts.title")}
        description={t("counts.description")}
        actions={
          <Button variant="primary" icon={<Plus />} onClick={() => setStarting(true)}>
            {t("counts.new")}
          </Button>
        }
      />
      {data.counts.length === 0 ? (
        <EmptyState icon={<ClipboardList />} title={t("counts.none")}>
          {t("counts.noneDetail")}
        </EmptyState>
      ) : (
        <>
          <div className="mb-2.5">
            <SegmentedControl
              label={t("counts.state")}
              value={state}
              onChange={setState}
              options={[
                { value: "active", label: t("counts.active") },
                { value: "all", label: t("stock.all") },
              ]}
            />
          </div>
          <Panel flush>
            <DataTable label={t("counts.title")} columns={cols} rows={rows} getRowId={(c) => c.id} minWidth={760} empty={t("counts.noActive")} />
          </Panel>
        </>
      )}
      {starting && (
        <NewCountDialog
          ctx={ctx}
          onClose={() => setStarting(false)}
          onStarted={(c) => {
            setStarting(false);
            ctx.onChanged();
            navigate(`/counts/${c.id}`);
          }}
        />
      )}
    </>
  );
}

/** A count line's field: what was found, saved when the field is left or Enter is pressed. */
function CountedField({ line, label, onSave }: { line: CountLine; label: string; onSave: (n: number | null) => void }) {
  const [text, setText] = useState(line.counted === null ? "" : String(line.counted));
  const save = () => {
    const n = text.trim() ? parseQty(text) : null;
    if (text.trim() && (n === null || n < 0)) return;
    if (n !== line.counted) onSave(n);
  };
  return (
    <input
      aria-label={label}
      inputMode="decimal"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), save())}
      className="iv-qty h-7 rounded border border-line bg-surface px-1.5 text-end font-mono text-xs text-fg"
    />
  );
}

export function CountPage(ctx: Ctx & { id: string }) {
  const t = useT();
  const [locale] = useLocalePreference();
  const { can } = useAuth();
  const [c, reload, setC] = useLoad<CountDetail>(ctx.call, `/api/v1/counts/${encodeURIComponent(ctx.id)}`);
  const [note, setNote] = useState<Note>(null);
  const [code, setCode] = useState("");
  const [returning, setReturning] = useState(false);
  const [comment, setComment] = useState("");
  const back = (
    <Button variant="ghost" icon={<ArrowLeft />} onClick={() => navigate("/counts")}>
      {t("common.back")}
    </Button>
  );
  if (c === undefined) return <PageHeader title={t("loading")} actions={back} />;
  if (c === null) return <PageHeader title={t("counts.notFound")} actions={back} />;
  const open = c.state === "open";
  const act = async (fn: () => Promise<CountDetail | void>, done: string) => {
    try {
      const r = await fn();
      if (r) setC(r);
      else reload();
      setNote({ text: done });
      ctx.onChanged();
    } catch (err) {
      setNote({ text: message(err), tone: "danger" });
    }
  };
  const setLine = (l: CountLine, counted: number | null) =>
    void act(
      () =>
        ctx.call<CountDetail>(
          `/api/v1/counts/${c.id}/lines`,
          put({ item: l.item.id, ...(l.location && { location: l.location }), ...(l.lot && { lot: l.lot.code }), counted }),
        ),
      t("counts.saved", { name: l.item.name }),
    );
  const scan = async () => {
    const value = code.trim();
    if (!value) return;
    setCode("");
    await act(() => ctx.call<CountDetail>(`/api/v1/counts/${c.id}/lines`, put({ item: value, counted: 1, add: true })), t("counts.added", { code: value }));
  };
  // While counting, the field comes right after the product and its location, so a phone shows them without scrolling.
  // Those who may see what the stock says while counting have it to the right, and the location under the product.
  const blind = open && c.items.every((l) => l.expected === null && l.difference === null && l.value === null);
  const counted: Column<CountLine> = {
    id: "counted",
    header: t("counts.counted"),
    width: open && !blind ? "17%" : undefined,
    align: "right",
    cell: (l) =>
      open ? (
        <CountedField
          key={`${l.counted}`}
          line={l}
          label={t("counts.countedOf", { name: l.item.name, place: l.location ?? "" })}
          onSave={(n) => setLine(l, n)}
        />
      ) : (
        <span className="font-mono">{l.counted === null ? "–" : num(l.counted, locale)}</span>
      ),
  };
  const cols: Column<CountLine>[] = [
    {
      id: "item",
      header: t("stock.product"),
      width: blind ? "44%" : open ? "30%" : "34%",
      cell: (l) => (
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-medium text-fg">{l.item.name}</span>
          <span className="font-mono text-2xs text-fg-muted">{[l.item.sku, l.lot?.code, open && !blind && l.location].filter(Boolean).join(" · ")}</span>
        </span>
      ),
    },
    ...(open && !blind
      ? []
      : [{ id: "loc", header: t("item.location"), width: blind ? "21%" : undefined, mono: true, cell: (l: CountLine) => l.location ?? "–" }]),
    ...(open ? [counted] : []),
    ...(c.items.some((l) => l.expected !== null)
      ? [
          {
            id: "expected",
            header: t("counts.expected"),
            align: "right" as const,
            mono: true,
            cell: (l: CountLine) => (l.expected === null ? "–" : num(l.expected, locale)),
          },
        ]
      : []),
    ...(open ? [] : [counted]),
    ...(c.items.some((l) => l.difference !== null)
      ? [
          {
            id: "diff",
            header: t("counts.difference"),
            align: "right" as const,
            mono: true,
            cell: (l: CountLine) =>
              l.difference === null ? (
                "–"
              ) : (
                <span className={l.difference ? "text-danger-text" : "text-fg-muted"}>{`${l.difference > 0 ? "+" : ""}${num(l.difference, locale)}`}</span>
              ),
          },
        ]
      : []),
    ...(can("viewer") && c.items.some((l) => l.value !== null)
      ? [{ id: "value", header: t("stock.value"), align: "right" as const, mono: true, cell: (l: CountLine) => (l.value ? money(l.value, locale) : "–") }]
      : []),
  ];
  return (
    <>
      <PageHeader
        title={t("counts.name", { number: c.number, place: placeOf(ctx, c) })}
        description={[t(`countKind.${c.kind}`), t("counts.startedOn", { by: c.by, when: when(c.at, locale) }), c.note].filter(Boolean).join(" · ")}
        meta={<CountBadge state={c.state} t={t} />}
        actions={
          <span className="flex flex-wrap gap-1.5">
            {back}
            {(open || c.state === "submitted") && (
              <Button icon={<Trash2 />} onClick={() => void act(() => ctx.call(`/api/v1/counts/${c.id}`, del).then(() => undefined), t("counts.cancelled"))}>
                {t("counts.cancel")}
              </Button>
            )}
            {open && (
              <Button
                variant="primary"
                icon={<Send />}
                disabled={!c.counted}
                onClick={() => void act(() => ctx.call<CountDetail>(`/api/v1/counts/${c.id}/submit`, post()), t("counts.sent"))}
              >
                {t("counts.submit")}
              </Button>
            )}
            {c.canDecide && (
              <>
                <Button icon={<Undo2 />} onClick={() => setReturning(true)}>
                  {t("counts.return")}
                </Button>
                <Button
                  variant="primary"
                  icon={<Check />}
                  onClick={() => void act(() => ctx.call<CountDetail>(`/api/v1/counts/${c.id}/approve`, post({})), t("counts.approved"))}
                >
                  {t("counts.approve")}
                </Button>
              </>
            )}
          </span>
        }
      />
      {note && <Notice tone={note.tone}>{note.text}</Notice>}
      {open && c.comment && (
        <Callout tone="warning" title={t("counts.returnedBy", { name: c.decidedBy ?? "" })} className="mb-2.5">
          {c.comment}
        </Callout>
      )}
      {open && c.blind && !c.items.some((l) => l.expected !== null) && <Callout tone="info" title={t("counts.blind")} className="mb-2.5" />}
      {c.state === "submitted" && !c.canDecide && <Callout tone="info" title={t("counts.waiting")} className="mb-2.5" />}
      <KpiGrid minWidth={160} className="mb-2.5">
        <KpiCard label={t("counts.lines")} value={String(c.lines)} />
        <KpiCard label={t("counts.counted")} value={String(c.counted)} />
        <KpiCard label={t("counts.differences")} value={c.differences === null ? "–" : String(c.differences)} tone={c.differences ? "warning" : undefined} />
        {can("viewer") && <KpiCard label={t("counts.differenceValue")} value={c.value === null ? "–" : money(c.value, locale)} />}
      </KpiGrid>
      {open && (
        <Panel className="mb-2.5">
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void scan();
            }}
          >
            <div className="min-w-0 flex-1">
              <TextField label={t("counts.scan")} mono value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" />
            </div>
            <Button type="submit" icon={<ScanLine />} disabled={!code.trim()}>
              {t("counts.add")}
            </Button>
          </form>
          <p className="mb-0 mt-1 text-xs text-fg-muted">{t("counts.scanHint")}</p>
        </Panel>
      )}
      <Panel flush>
        <DataTable
          label={t("counts.lines")}
          columns={cols}
          rows={c.items}
          getRowId={(l) => `${l.item.id}:${l.location}:${l.lot?.id}`}
          minWidth={blind ? 340 : 720}
          empty={t("counts.noLines")}
        />
      </Panel>
      {returning && (
        <Dialog
          open
          onOpenChange={(o) => !o && setReturning(false)}
          title={t("counts.returnTitle", { number: c.number })}
          onSubmit={(e) => {
            e.preventDefault();
            setReturning(false);
            void act(() => ctx.call<CountDetail>(`/api/v1/counts/${c.id}/return`, post({ comment: comment.trim() })), t("counts.returned"));
          }}
          footer={
            <>
              <Button type="button" onClick={() => setReturning(false)}>
                {t("common.cancel")}
              </Button>
              <Button type="submit" variant="primary" disabled={!comment.trim()}>
                {t("counts.return")}
              </Button>
            </>
          }
        >
          <TextField label={t("counts.whatAgain")} value={comment} onChange={(e) => setComment(e.target.value)} required maxLength={500} />
        </Dialog>
      )}
    </>
  );
}

export function ApprovalsPage(ctx: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [counts] = useLoad<{ counts: Count[] }>(ctx.call, "/api/v1/counts?state=submitted");
  const [adjustments, reloadAdjustments] = useLoad<{ adjustments: Adjustment[] }>(ctx.call, "/api/v1/adjustments");
  const [note, setNote] = useState<Note>(null);
  const [rejecting, setRejecting] = useState<Adjustment | null>(null);
  const [comment, setComment] = useState("");
  if (counts === undefined || adjustments === undefined) return <PageHeader title={t("approvals.title")} description={t("loading")} />;
  if (counts === null || adjustments === null) return <PageHeader title={t("approvals.title")} description={t("loadFailed")} />;
  const decide = async (a: Adjustment, approve: boolean, text?: string) => {
    try {
      await ctx.call(`/api/v1/adjustments/${a.id}/${approve ? "approve" : "reject"}`, post(text ? { comment: text } : {}));
      setNote({ text: t(approve ? "approvals.adjustmentApproved" : "approvals.adjustmentRejected", { name: a.item.name }) });
      reloadAdjustments();
      ctx.onChanged();
    } catch (err) {
      setNote({ text: message(err), tone: "danger" });
    }
  };
  const waitingCounts = counts.counts;
  const waiting = adjustments.adjustments;
  return (
    <>
      <PageHeader title={t("approvals.title")} description={t("approvals.description")} />
      {note && <Notice tone={note.tone}>{note.text}</Notice>}
      {!ctx.me.canApprove && <Callout tone="info" title={t("approvals.notApprover")} className="mb-2.5" />}
      {waitingCounts.length === 0 && waiting.length === 0 ? (
        <EmptyState icon={<Inbox />} title={t("approvals.nothing")}>
          {t("approvals.nothingDetail")}
        </EmptyState>
      ) : (
        <div className="flex flex-col gap-2.5">
          <Panel title={t("approvals.counts")} flush>
            <DataTable
              label={t("approvals.counts")}
              columns={[
                {
                  id: "count",
                  header: t("counts.count"),
                  cell: (c) => (
                    <a href={`/counts/${c.id}`} className="font-medium text-fg hover:underline">
                      {t("counts.name", { number: c.number, place: placeOf(ctx, c) })}
                    </a>
                  ),
                },
                { id: "diff", header: t("counts.differences"), align: "right", mono: true, cell: (c) => String(c.differences ?? "–") },
                {
                  id: "value",
                  header: t("counts.differenceValue"),
                  align: "right",
                  mono: true,
                  cell: (c) => (c.value === null ? "–" : money(c.value, locale)),
                },
                { id: "by", header: t("approvals.sentBy"), cell: (c) => `${c.submittedBy ?? ""} · ${c.submittedAt ? when(c.submittedAt, locale) : ""}` },
                {
                  id: "go",
                  header: "",
                  align: "right",
                  cell: (c) =>
                    c.canDecide ? (
                      <Button size="sm" onClick={() => navigate(`/counts/${c.id}`)}>
                        {t("approvals.review")}
                      </Button>
                    ) : null,
                },
              ]}
              rows={waitingCounts}
              getRowId={(c) => c.id}
              minWidth={680}
              empty={t("approvals.noCounts")}
            />
          </Panel>
          <Panel title={t("approvals.adjustments")} flush>
            <DataTable
              label={t("approvals.adjustments")}
              columns={[
                {
                  id: "item",
                  header: t("stock.product"),
                  cell: (a) => (
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate font-medium text-fg">{a.item.name}</span>
                      <span className="font-mono text-2xs text-fg-muted">{[a.item.sku, a.lot?.code].filter(Boolean).join(" · ")}</span>
                    </span>
                  ),
                },
                { id: "where", header: t("moves.where"), cell: (a) => <Where me={ctx.me} from={{ warehouse: a.warehouse, location: a.location }} /> },
                {
                  id: "qty",
                  header: t("moves.quantity"),
                  align: "right",
                  mono: true,
                  cell: (a) => `${a.quantity > 0 ? "+" : ""}${qty(ctx.me, a.quantity, a.item.unit, locale)}`,
                },
                { id: "value", header: t("stock.value"), align: "right", mono: true, cell: (a) => (a.value === null ? "–" : money(a.value, locale)) },
                { id: "reason", header: t("moves.reason"), cell: (a) => [a.reason, a.note].filter(Boolean).join(" · ") },
                { id: "by", header: t("moves.by"), cell: (a) => `${a.by} · ${when(a.at, locale)}` },
                {
                  id: "actions",
                  header: "",
                  align: "right",
                  cell: (a) =>
                    a.canDecide ? (
                      <span className="flex justify-end gap-1">
                        <Button size="sm" icon={<X />} onClick={() => setRejecting(a)}>
                          {t("approvals.reject")}
                        </Button>
                        <Button size="sm" variant="primary" icon={<Check />} onClick={() => void decide(a, true)}>
                          {t("counts.approve")}
                        </Button>
                      </span>
                    ) : null,
                },
              ]}
              rows={waiting}
              getRowId={(a) => a.id}
              minWidth={900}
              empty={t("approvals.noAdjustments")}
            />
          </Panel>
        </div>
      )}
      {rejecting && (
        <Dialog
          open
          onOpenChange={(o) => !o && setRejecting(null)}
          title={t("approvals.rejectTitle", { name: rejecting.item.name })}
          onSubmit={(e) => {
            e.preventDefault();
            const a = rejecting;
            setRejecting(null);
            void decide(a, false, comment.trim()).then(() => setComment(""));
          }}
          footer={
            <>
              <Button type="button" onClick={() => setRejecting(null)}>
                {t("common.cancel")}
              </Button>
              <Button type="submit" variant="danger" disabled={!comment.trim()}>
                {t("approvals.reject")}
              </Button>
            </>
          }
        >
          <TextField label={t("approvals.why")} value={comment} onChange={(e) => setComment(e.target.value)} required maxLength={500} />
        </Dialog>
      )}
    </>
  );
}
