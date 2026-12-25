// Prometheus text exposition, written by hand: a few lines, no client library needed.
const requests = new Map<string, number>();

export function countRequest(method: string, route: string, status: number) {
  const key = `method="${method}",route="${route}",status="${status}"`;
  requests.set(key, (requests.get(key) ?? 0) + 1);
}

export interface Gauges {
  /** Active products by their stock level. */
  levels: { ok: number; low: number; out: number };
  /** The stock's value, in kuruş. */
  value: number;
  /** Counts by state. */
  counts: Record<string, number>;
  pendingAdjustments: number;
  /** Lines from Invoices and Purchasing not applied yet. */
  unmatched: number;
  /** By link: 1 when its last read worked, 0 when it failed; only the links in the file. */
  links: Record<string, number>;
  counters: { moves: Map<string, number>; decisions: Map<string, number>; syncs: Map<string, number> };
  /** 1 when the settings file on disk could not be applied and an older version is in use. */
  fileError: boolean;
}

export function renderMetrics(version: string, g: Gauges): string {
  const lines = [
    "# HELP openasy_build_info Build information.",
    "# TYPE openasy_build_info gauge",
    `openasy_build_info{product="inventory",version="${version}"} 1`,
    "# HELP openasy_http_requests_total HTTP requests handled.",
    "# TYPE openasy_http_requests_total counter",
    ...[...requests].map(([labels, n]) => `openasy_http_requests_total{${labels}} ${n}`),
    "# HELP openasy_inventory_products Active products, by their stock level.",
    "# TYPE openasy_inventory_products gauge",
    ...(["ok", "low", "out"] as const).map((l) => `openasy_inventory_products{level="${l}"} ${g.levels[l]}`),
    "# HELP openasy_inventory_value_kurus The stock's value, in kuruş.",
    "# TYPE openasy_inventory_value_kurus gauge",
    `openasy_inventory_value_kurus ${g.value}`,
    "# HELP openasy_inventory_counts Counts, by state.",
    "# TYPE openasy_inventory_counts gauge",
    ...["open", "submitted", "approved", "cancelled"].map((s) => `openasy_inventory_counts{state="${s}"} ${g.counts[s] ?? 0}`),
    "# HELP openasy_inventory_adjustments_pending Adjustments waiting for a manager.",
    "# TYPE openasy_inventory_adjustments_pending gauge",
    `openasy_inventory_adjustments_pending ${g.pendingAdjustments}`,
    "# HELP openasy_inventory_unmatched_lines Lines from Invoices and Purchasing that could not be applied yet.",
    "# TYPE openasy_inventory_unmatched_lines gauge",
    `openasy_inventory_unmatched_lines ${g.unmatched}`,
    "# HELP openasy_inventory_link_up 1 when the last read of Invoices or Purchasing worked.",
    "# TYPE openasy_inventory_link_up gauge",
    ...Object.entries(g.links).map(([k, v]) => `openasy_inventory_link_up{link="${k}"} ${v}`),
    "# HELP openasy_inventory_moves_total Movements written, by type.",
    "# TYPE openasy_inventory_moves_total counter",
    ...[...g.counters.moves].map(([k, n]) => `openasy_inventory_moves_total{type="${k}"} ${n}`),
    "# HELP openasy_inventory_decisions_total Counts and adjustments approved, rejected or sent back.",
    "# TYPE openasy_inventory_decisions_total counter",
    ...[...g.counters.decisions].map(([k, n]) => `openasy_inventory_decisions_total{result="${k}"} ${n}`),
    "# HELP openasy_inventory_syncs_total Reads of Invoices and Purchasing, by result.",
    "# TYPE openasy_inventory_syncs_total counter",
    ...[...g.counters.syncs].map(([k, n]) => {
      const [link, result] = k.split(":");
      return `openasy_inventory_syncs_total{link="${link}",result="${result}"} ${n}`;
    }),
    "# HELP openasy_inventory_config_error 1 when the settings file could not be applied and its last good version is in use.",
    "# TYPE openasy_inventory_config_error gauge",
    `openasy_inventory_config_error ${g.fileError ? 1 : 0}`,
    "# HELP process_uptime_seconds Seconds since the process started.",
    "# TYPE process_uptime_seconds gauge",
    `process_uptime_seconds ${process.uptime().toFixed(0)}`,
  ];
  return lines.join("\n") + "\n";
}
