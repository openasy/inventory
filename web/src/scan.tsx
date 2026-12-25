// Scanning: a barcode, a QR label, a lot or serial number or a location, read by the phone's camera where the browser
// has the BarcodeDetector API (Chrome on Android, Edge), typed, or sent by a USB or Bluetooth scanner, which types the
// code and Enter. What is found opens with its stock and the movements to make; with a count chosen, each scan counts
// one more of it in the location scanned last.
import { Badge, Button, Callout, EmptyState, PageHeader, Panel, SelectField, TextField, useLocalePreference } from "@openasy/ui";
import { Camera, CameraOff, MapPin, PackageSearch, ScanLine } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Ctx } from "./App.tsx";
import { ApiError, type Count, type CountDetail, type Item, type Lookup } from "./api.ts";
import { day, message, Notice, num, put, qty, useLoad, warehouseName, type Note } from "./common.tsx";
import { useT } from "./i18n.ts";
import { MoveDialog, type Kind } from "./moves.tsx";

interface Detector {
  detect(source: HTMLVideoElement): Promise<Array<{ rawValue: string }>>;
}
type DetectorClass = new (o: { formats: string[] }) => Detector;
const FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "qr_code", "data_matrix", "itf"];

/** The browser's barcode reader, or null when it has none. */
export const detectorClass = (): DetectorClass | null => (globalThis as { BarcodeDetector?: DetectorClass }).BarcodeDetector ?? null;

/** The camera, reading codes into `onCode` until it is stopped; the same code is read again only after two seconds. */
function CameraPanel({ onCode }: { onCode: (code: string) => void }) {
  const t = useT();
  const video = useRef<HTMLVideoElement>(null);
  const [on, setOn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const Detector = detectorClass();
  useEffect(() => {
    if (!on || !Detector) return;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;
    let last = { code: "", at: 0 };
    const detector = new Detector({ formats: FORMATS });
    void navigator.mediaDevices
      .getUserMedia({ video: { facingMode: "environment" }, audio: false })
      .then(async (s) => {
        stream = s;
        if (!video.current) return;
        video.current.srcObject = s;
        await video.current.play();
        timer = setInterval(() => {
          if (!video.current || video.current.readyState < 2) return;
          void detector.detect(video.current).then((found) => {
            const code = found[0]?.rawValue?.trim();
            if (!code || (code === last.code && Date.now() - last.at < 2000)) return;
            last = { code, at: Date.now() };
            onCode(code);
          });
        }, 300);
      })
      .catch((err: Error) => {
        setError(err.name === "NotAllowedError" ? t("scan.denied") : err.message);
        setOn(false);
      });
    return () => {
      clearInterval(timer);
      stream?.getTracks().forEach((x) => x.stop());
    };
  }, [on, Detector, onCode, t]);
  if (!Detector)
    return (
      <Callout tone="info" title={t("scan.noCamera")}>
        {t("scan.noCameraDetail")}
      </Callout>
    );
  return (
    <Panel
      title={t("scan.camera")}
      actions={
        <Button size="sm" icon={on ? <CameraOff /> : <Camera />} onClick={() => (setError(null), setOn(!on))}>
          {on ? t("scan.stop") : t("scan.start")}
        </Button>
      }
    >
      {error && <Notice tone="danger">{error}</Notice>}
      {on ? (
        <video ref={video} className="iv-camera" muted playsInline aria-label={t("scan.camera")} />
      ) : (
        <p className="m-0 text-xs text-fg-muted">{t("scan.cameraDetail")}</p>
      )}
    </Panel>
  );
}

export function ScanPage(ctx: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [code, setCode] = useState("");
  const [found, setFound] = useState<Lookup | null>(null);
  const [note, setNote] = useState<Note>(null);
  const [moving, setMoving] = useState<Kind | null>(null);
  const [counting, setCounting] = useState("");
  const [at, setAt] = useState<{ warehouse: string; location: string } | null>(null);
  const [recent, setRecent] = useState<Array<{ code: string; text: string }>>([]);
  const [counts] = useLoad<{ counts: Count[] }>(ctx.call, "/api/v1/counts?state=open");
  const count = counts?.counts.find((c) => c.id === counting) ?? null;

  const find = useCallback(
    async (raw: string) => {
      const c = raw.trim();
      if (!c) return;
      setCode("");
      try {
        const l = await ctx.call<Lookup>(`/api/v1/lookup?code=${encodeURIComponent(c)}`);
        if (l.kind === "location" && l.location) {
          setAt({ warehouse: l.location.warehouse, location: l.location.location });
          setFound(l);
          setNote({ text: t("scan.atLocation", { place: `${warehouseName(ctx.me, l.location.warehouse)} · ${l.location.location}` }) });
          return;
        }
        if (count && l.item) {
          const location = count.location ?? (at?.warehouse === count.warehouse ? at.location : undefined);
          const d = await ctx.call<CountDetail>(
            `/api/v1/counts/${count.id}/lines`,
            put({
              item: l.item.id,
              ...(location && { location }),
              ...(l.lot && { lot: l.lot.code }),
              counted: 1,
              ...(l.pack && { unit: l.pack.unit }),
              add: true,
            }),
          );
          const line = d.items.find((x) => x.item.id === l.item!.id && (x.location ?? undefined) === location && (!l.lot || x.lot?.id === l.lot.id));
          const text = t("scan.counted", { name: l.item.name, total: line?.counted !== null && line ? qty(ctx.me, line.counted!, l.item.unit, locale) : "" });
          setNote({ text });
          setRecent((r) => [{ code: c, text }, ...r].slice(0, 8));
          setFound(l);
          return;
        }
        setFound(l);
        setNote(null);
        setRecent((r) => [{ code: c, text: l.item?.name ?? c }, ...r].slice(0, 8));
      } catch (err) {
        setFound(null);
        setNote({ text: err instanceof ApiError && err.status === 404 ? t("scan.unknown", { code: c }) : message(err), tone: "danger" });
      }
    },
    [ctx, count, at, t, locale],
  );

  const item = found?.item ?? null;
  return (
    <>
      <PageHeader title={t("scan.title")} description={t("scan.description")} />
      {note && <Notice tone={note.tone}>{note.text}</Notice>}
      <div className="iv-side grid gap-2.5">
        <div className="flex min-w-0 flex-col gap-2.5">
          <Panel title={t("scan.code")}>
            <form
              className="flex items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void find(code);
              }}
            >
              <div className="min-w-0 flex-1">
                <TextField
                  label={t("scan.code")}
                  hint={t("scan.codeHint")}
                  mono
                  value={code}
                  onChange={(e) => setCode(e.target.value)}

                  autoComplete="off"
                />
              </div>
              <Button type="submit" variant="primary" icon={<ScanLine />} disabled={!code.trim()}>
                {t("scan.find")}
              </Button>
            </form>
            {(counts?.counts.length ?? 0) > 0 && (
              <div className="mt-2.5">
                <SelectField
                  label={t("scan.countInto")}
                  value={counting}
                  onChange={(e) => setCounting(e.target.value)}
                  options={[
                    { value: "", label: t("scan.notCounting") },
                    ...counts!.counts.map((c) => ({
                      value: c.id,
                      label: t("counts.name", { number: c.number, place: [warehouseName(ctx.me, c.warehouse), c.location].filter(Boolean).join(" · ") }),
                    })),
                  ]}
                />
              </div>
            )}
            {at && (
              <p className="mb-0 mt-2 flex items-center gap-1 text-xs text-fg-muted">
                <MapPin aria-hidden className="size-3" />
                {t("scan.locationNow", { place: `${warehouseName(ctx.me, at.warehouse)} · ${at.location}` })}
              </p>
            )}
          </Panel>
          {item ? (
            <Panel
              title={item.name}
              description={[
                item.sku,
                found?.pack && t("scan.pack", { unit: found.pack.unit, factor: num(found.pack.factor, locale) }),
                found?.lot && `${found.lot.code}${found.lot.expires ? ` · ${day(found.lot.expires, locale)}` : ""}`,
              ]
                .filter(Boolean)
                .join(" · ")}
              aria-label={item.name}
              actions={
                <a href={`/items/${item.id}`} className="text-xs">
                  {t("scan.open")}
                </a>
              }
            >
              <ul className="iv-list mb-2.5 flex flex-col gap-1 text-xs" aria-label={t("item.byWarehouse")}>
                {item.warehouses.map((w) => (
                  <li key={w.warehouse} className="flex justify-between gap-2">
                    <span>{warehouseName(ctx.me, w.warehouse)}</span>
                    <span className="font-mono">{qty(ctx.me, w.onHand, item.unit, locale)}</span>
                  </li>
                ))}
              </ul>
              {!count && item.active && (
                <div className="flex flex-wrap gap-1.5">
                  {(["receipt", "issue", "transfer", "adjustment"] as const).map((k) => (
                    <Button key={k} size="sm" variant={k === "receipt" ? "primary" : "secondary"} onClick={() => setMoving(k)}>
                      {t(`kind.${k}`)}
                    </Button>
                  ))}
                </div>
              )}
            </Panel>
          ) : found?.location ? (
            <Panel title={`${warehouseName(ctx.me, found.location.warehouse)} · ${found.location.location}`}>
              {found.location.stock.length ? (
                <ul className="iv-list flex flex-col gap-1 text-xs" aria-label={t("scan.here")}>
                  {found.location.stock.map((s) => (
                    <li key={`${s.item.id}:${s.lot?.id}`} className="flex justify-between gap-2">
                      <span>{[s.item.name, s.lot?.code].filter(Boolean).join(" · ")}</span>
                      <span className="font-mono">{qty(ctx.me, s.quantity, s.item.unit, locale)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="m-0 text-xs text-fg-muted">{t("scan.emptyLocation")}</p>
              )}
            </Panel>
          ) : (
            <EmptyState icon={<PackageSearch />} title={t("scan.nothingYet")}>
              {t("scan.nothingYetDetail")}
            </EmptyState>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-2.5">
          <CameraPanel onCode={(c) => void find(c)} />
          {recent.length > 0 && (
            <Panel title={t("scan.recent")}>
              <ul className="iv-list flex flex-col gap-1 text-xs" aria-label={t("scan.recent")}>
                {recent.map((r, n) => (
                  <li key={`${r.code}:${n}`} className="flex justify-between gap-2">
                    <span className="truncate">{r.text}</span>
                    <Badge tone="neutral" mono>
                      {r.code}
                    </Badge>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>
      </div>
      {moving && item && (
        <MoveDialog
          ctx={ctx}
          item={item as Item}
          kind={moving}
          scanned
          open
          onClose={() => setMoving(null)}
          onDone={(text) => {
            setMoving(null);
            setNote({ text });
            void find(item.sku);
            ctx.onChanged();
          }}
        />
      )}
    </>
  );
}
