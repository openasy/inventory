// What the pages share: data loading with the session, formatting quantities, money and days, the level a product's
// stock is at, and the names of warehouses, units and movement types.
import { useAuth } from "@openasy/auth/react";
import { StatusBadge, type Tone } from "@openasy/ui";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, ApiError, MfaSetupRequired, Unauthorized, type Level, type Me, type MoveType, type Place } from "./api.ts";
import type { T } from "./i18n.ts";
import { viewerLocale } from "./i18n.ts";

/** Data loading with the session; when it ends, the sign-in screen comes back. */
export function useApi() {
  const { expired, refresh } = useAuth();
  return useCallback(
    async <R,>(path: string, init?: RequestInit): Promise<R> => {
      try {
        return await api<R>(path, init);
      } catch (err) {
        if (err instanceof Unauthorized) expired();
        if (err instanceof MfaSetupRequired) void refresh();
        throw err;
      }
    },
    [expired, refresh],
  );
}
export type Call = ReturnType<typeof useApi>;

/** Loads a path when it changes; `reload` loads it again. undefined while loading, null when it failed. */
export function useLoad<R>(call: Call, path: string | null) {
  const [data, setData] = useState<R | null>();
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!path) return;
    let live = true;
    void call<R>(path).then(
      (d) => live && setData(d),
      () => live && setData(null),
    );
    return () => {
      live = false;
    };
  }, [call, path, n]);
  return [data, () => setN((x) => x + 1), setData] as const;
}

export const post = (body?: unknown): RequestInit => ({ method: "POST", ...(body !== undefined && { body: JSON.stringify(body) }) });
export const patch = (body: unknown): RequestInit => ({ method: "PATCH", body: JSON.stringify(body) });
export const put = (body: unknown): RequestInit => ({ method: "PUT", body: JSON.stringify(body) });
export const del: RequestInit = { method: "DELETE" };

export const message = (err: unknown) => (err instanceof ApiError || err instanceof Error ? err.message : String(err));

/** A status line after something was done, read out by screen readers. */
export function Notice({ children, tone = "success" }: { children: ReactNode; tone?: "success" | "danger" }) {
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={`mb-2.5 rounded-md px-3 py-2 text-sm text-fg ${tone === "danger" ? "bg-danger-soft" : "bg-success-soft"}`}
    >
      {children}
    </div>
  );
}

export type Note = { text: string; tone?: "danger" } | null;

export function Code({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <pre aria-label={label} className="iv-code m-0 overflow-x-auto rounded-md bg-canvas px-2.5 py-2 font-mono text-2xs leading-relaxed text-fg">
      {children}
    </pre>
  );
}

// ---------------------------------------------------------------- formatting

export const num = (n: number, locale: string = viewerLocale(), digits = 3) => new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(n);

/** A unit's name as the file gives it, or its code. */
export const unitName = (me: Me, code: string) => me.units.find((u) => u.code === code)?.name ?? code;

/** A quantity with its unit: "30 piece", "12,5 kg". */
export const qty = (me: Me, n: number, unit: string, locale: string = viewerLocale()) => `${num(n, locale)} ${unitName(me, unit)}`;

/** 450050 kuruş is "4,500.50 TL" in English and "4.500,50 TL" in Turkish. */
export const money = (kurus: number, locale: string = viewerLocale()) =>
  `${new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(kurus / 100)} TL`;

/** An amount as typed in TRY: "1500", "1.500,50" or "1,500.50"; null when it is not one. */
export function parseMoney(raw: string): number | null {
  let s = raw.replace(/\s|TL|TRY|₺/gi, "");
  if (!s) return null;
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  const dec = lastComma > lastDot ? (/,\d{1,2}$/.test(s) ? "," : null) : lastDot > lastComma ? (/\.\d{1,2}$/.test(s) ? "." : null) : null;
  s = dec === "," ? s.replace(/\./g, "").replace(",", ".") : dec === "." ? s.replace(/,/g, "") : s.replace(/[.,]/g, "");
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const [w, f = ""] = s.split(".");
  return Number(w) * 100 + Number(f.padEnd(2, "0"));
}

/** A quantity as typed: "12", "12,5" or "12.5", or with a minus; null when it is not one. */
export function parseQty(raw: string): number | null {
  const s = raw.trim().replace(/\s/g, "").replace(",", ".");
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  return Number(s);
}

export const day = (d: string, locale: string = viewerLocale()) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
export const when = (iso: string, locale: string = viewerLocale()) =>
  new Date(iso).toLocaleString(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export const warehouseName = (me: Me, id: string | null) => (id ? (me.warehouses.find((w) => w.id === id)?.name ?? id) : "");
/** A place as people say it: "Istanbul · A-01". */
export const place = (me: Me, p: Place | null) => (p ? [warehouseName(me, p.warehouse), p.location].filter(Boolean).join(" · ") : "");

/** Where a movement went from and to; a location's name such as A-01 stays on one line. */
export function Where({ me, from, to = null }: { me: Me; from: Place | null; to?: Place | null }) {
  const name = (p: Place | null) => <span className="whitespace-nowrap">{place(me, p)}</span>;
  return from && to ? (
    <>
      {name(from)} → {name(to)}
    </>
  ) : (
    name(from ?? to)
  );
}

/** Today as YYYY-MM-DD in the browser's zone. */
export function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// ---------------------------------------------------------------- states

export const LEVEL_TONE: Record<Level, Tone> = { ok: "success", low: "warning", out: "danger" };

export function LevelBadge({ level, t }: { level: Level; t: T }) {
  return <StatusBadge tone={LEVEL_TONE[level]}>{t(`level.${level}`)}</StatusBadge>;
}

export const MOVE_TONE: Record<MoveType, Tone> = {
  receipt: "success",
  issue: "info",
  transfer: "neutral",
  adjustment: "warning",
  count: "warning",
  sale: "info",
  return: "success",
};

/** A file input styled as a button. */
export function FileButton({ label, accept, onFile, icon }: { label: string; accept: string; onFile: (f: File) => void; icon: ReactNode }) {
  return (
    <label className="iv-file inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-line-strong bg-surface px-2.5 text-sm font-medium text-fg hover:bg-subtle">
      <span aria-hidden className="iv-icon">
        {icon}
      </span>
      {label}
      <input
        type="file"
        accept={accept}
        aria-label={label}
        className="sr-only"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onFile(f);
          e.target.value = "";
        }}
      />
    </label>
  );
}

/** Rows as a CSV the browser downloads: for the reorder list, which is already on the page. */
export function downloadCsv(filename: string, rows: Array<Array<string | number | null>>) {
  const cell = (c: string | number | null) => {
    const s = c === null ? "" : String(c);
    return /[;"\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  const text = "﻿" + rows.map((r) => r.map(cell).join(";")).join("\r\n") + "\r\n";
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
