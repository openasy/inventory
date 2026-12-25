import {
  AppShell,
  BrandProvider,
  Button,
  Callout,
  EmptyState,
  navigate,
  PageHeader,
  PRODUCT_IDS,
  toLocale,
  usePath,
  useLocalePreference,
  useThemePreference,
  type ProductId,
} from "@openasy/ui";
import {
  AccountSettings,
  AuditLog,
  AuthGate,
  BackupsSettings,
  MembersSettings,
  SignInSettings,
  TokensSettings,
  useAccountMenu,
  useAuth,
  useInstallBrand,
} from "@openasy/auth/react";
import colophon from "virtual:openasy-colophon";
import {
  ArrowLeftRight,
  Boxes,
  ChartColumn,
  ClipboardList,
  DatabaseBackup,
  FileUp,
  Inbox,
  KeyRound,
  LogIn,
  LogOut,
  Package,
  Plug,
  ScanLine,
  ScrollText,
  Settings as SettingsIcon,
  ShoppingCart,
  Tag,
  UserRound,
  Users,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Item, Me, ProductLink, Settings, Summary } from "./api.ts";
import { useApi, type Call } from "./common.tsx";
import { ApprovalsPage, CountPage, CountsPage } from "./counts.tsx";
import { useT, setViewerLocale } from "./i18n.ts";
import { LabelsPage } from "./labels.tsx";
import { MovesPage } from "./moves.tsx";
import { IntegrationsPage, SettingsFilePage } from "./pages.tsx";
import { ReorderPage, ReportsPage, TransferPage } from "./reports.tsx";
import { ScanPage } from "./scan.tsx";
import { ItemPage, StockPage } from "./stock.tsx";

const PAGES = [
  "stock",
  "moves",
  "scan",
  "counts",
  "approvals",
  "reorder",
  "reports",
  "labels",
  "transfer",
  "integrations",
  "settings",
  "account",
  "members",
  "signin",
  "tokens",
  "audit-log",
  "backups",
] as const;
type Page = (typeof PAGES)[number];
type Route = { page: Page } | { page: "item"; id: string } | { page: "count"; id: string };
/** The first path segments that are pages of this UI, for followLinks. */
export const PATHS = [...PAGES, "items"];
/** Pages for viewers and above. */
const VIEWERS: readonly Page[] = ["reports", "transfer", "integrations", "settings"];

function parseRoute(path: string): Route {
  const [page, a] = path
    .replace(/^\//, "")
    .split("/")
    .map((s) => decodeURIComponent(s));
  if (page === "items" && a) return { page: "item", id: a };
  if (page === "counts" && a) return { page: "count", id: a };
  if ((PAGES as readonly string[]).includes(page ?? "")) return { page: page as Page };
  return { page: "stock" };
}

export interface Ctx {
  call: Call;
  me: Me;
  summary: Summary | undefined;
  /** The settings file as applied: for viewers and above only. */
  settings: Settings | null;
  /** Counts in the menu or the stock may have changed. */
  onChanged: () => void;
}

/** Account, Members, Sign-in and API tokens: the screens come from @openasy/auth. */
function AuthSettingsPage({ page }: { page: "account" | "members" | "signin" | "tokens" | "audit-log" | "backups" }) {
  const t = useT();
  const { signOut, can } = useAuth();
  if (page !== "account" && !can("admin")) return <EmptyState title={t("auth.adminsOnly")}>{t("auth.askAnAdmin")}</EmptyState>;
  return (
    <>
      <PageHeader
        title={t(`auth.${page}`)}
        description={t(`auth.${page}Detail`)}
        actions={
          page === "account" && (
            <Button icon={<LogOut />} onClick={() => void signOut()}>
              {t("auth.signOut")}
            </Button>
          )
        }
      />
      {page === "account" ? (
        <AccountSettings />
      ) : page === "members" ? (
        <MembersSettings />
      ) : page === "signin" ? (
        <SignInSettings />
      ) : page === "tokens" ? (
        <TokensSettings />
      ) : page === "audit-log" ? (
        <AuditLog />
      ) : (
        <BackupsSettings />
      )}
    </>
  );
}

function Product() {
  const msg = useT();
  const [theme, setTheme] = useThemePreference();
  const [, setLocale] = useLocalePreference();
  const { me: auth, can } = useAuth();
  const account = useAccountMenu();
  const route = parseRoute(usePath());
  const [me, setMe] = useState<Me>();
  const [summary, setSummary] = useState<Summary>();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [products, setProducts] = useState<Array<ProductLink & { id: ProductId }>>([]);
  const [failed, setFailed] = useState(false);
  const call = useApi();
  const viewer = can("viewer");

  useEffect(() => {
    void call<{ products: ProductLink[] }>("/api/v1/products").then(
      (r) =>
        setProducts(r.products.filter((p): p is ProductLink & { id: ProductId } => p.id !== "inventory" && (PRODUCT_IDS as readonly string[]).includes(p.id))),
      () => {},
    );
  }, [call]);

  const reload = useCallback(() => {
    void call<Me>("/api/v1/me").then(
      (m) => (setMe(m), setFailed(false)),
      () => setFailed(true),
    );
    void call<Summary>("/api/v1/summary").then(setSummary, () => {});
    if (viewer) void call<Settings>("/api/v1/settings").then(setSettings, () => {});
  }, [call, viewer]);
  useEffect(() => {
    reload();
    const timer = setInterval(reload, 60_000);
    return () => clearInterval(timer);
  }, [reload]);

  // The search window (Cmd+K) finds products by name, SKU or barcode.
  const onSearch = useMemo(
    () => async (q: string) => {
      const r = await call<{ items: Item[] }>(`/api/v1/items?q=${encodeURIComponent(q)}`);
      return r.items.slice(0, 8).map((i) => ({ id: i.id, label: i.name, detail: i.sku, kind: msg("search.product"), icon: Package, href: `/items/${i.id}` }));
    },
    [call, msg],
  );

  const nav = [
    { id: "stock", label: msg("nav.stock"), icon: Boxes },
    { id: "moves", label: msg("nav.moves"), icon: ArrowLeftRight },
    { id: "scan", label: msg("nav.scan"), icon: ScanLine },
    { id: "counts", label: msg("nav.counts"), icon: ClipboardList, count: summary?.openCounts || undefined },
    ...(me?.canApprove ? [{ id: "approvals", label: msg("nav.approvals"), icon: Inbox, count: summary?.toApprove || undefined }] : []),
    { id: "reorder", label: msg("nav.reorder"), icon: ShoppingCart, count: summary?.reorder || undefined },
    ...(viewer ? [{ id: "reports", label: msg("nav.reports"), icon: ChartColumn }] : []),
    { id: "labels", label: msg("nav.labels"), icon: Tag },
    ...(viewer ? [{ id: "transfer", label: msg("nav.transfer"), icon: FileUp }] : []),
  ];
  const footerNav = [
    ...(viewer
      ? [
          { id: "integrations", label: msg("nav.integrations"), icon: Plug },
          { id: "settings", label: msg("nav.settings"), icon: SettingsIcon },
        ]
      : []),
    ...(can("admin")
      ? [
          { id: "members", label: msg("nav.members"), icon: Users },
          { id: "signin", label: msg("nav.signIn"), icon: LogIn },
          { id: "tokens", label: msg("nav.apiTokens"), icon: KeyRound },
          { id: "audit-log", label: msg("nav.auditLog"), icon: ScrollText },
          { id: "backups", label: msg("nav.backups"), icon: DatabaseBackup },
        ]
      : []),
    { id: "account", label: msg("nav.account"), icon: UserRound },
  ];
  const active = route.page === "item" ? "stock" : route.page === "count" ? "counts" : route.page;
  const roleName = msg(`roles.${(["owner", "admin", "editor", "viewer", "user"].includes(auth.user.role) ? auth.user.role : "user") as "user"}`);
  const ctx = me && { call, me, summary, settings, onChanged: reload };
  const viewersOnly = (VIEWERS as readonly string[]).includes(route.page) && !viewer;
  const page = (() => {
    if (
      route.page === "account" ||
      route.page === "members" ||
      route.page === "signin" ||
      route.page === "tokens" ||
      route.page === "audit-log" ||
      route.page === "backups"
    )
      return <AuthSettingsPage page={route.page} />;
    if (viewersOnly) return <EmptyState title={msg("auth.viewersOnly")}>{msg("auth.viewersOnlyDetail")}</EmptyState>;
    if (!ctx)
      return failed ? (
        <EmptyState icon={<Boxes />} title={msg("loadFailed")} action={<Button onClick={reload}>{msg("common.retry")}</Button>} />
      ) : (
        <PageHeader title={msg("loading")} />
      );
    switch (route.page) {
      case "item":
        return <ItemPage key={route.id} {...ctx} id={route.id} />;
      case "count":
        return <CountPage key={route.id} {...ctx} id={route.id} />;
      case "moves":
        return <MovesPage {...ctx} />;
      case "scan":
        return <ScanPage {...ctx} />;
      case "counts":
        return <CountsPage {...ctx} />;
      case "approvals":
        return <ApprovalsPage {...ctx} />;
      case "reorder":
        return <ReorderPage {...ctx} />;
      case "reports":
        return <ReportsPage {...ctx} />;
      case "labels":
        return <LabelsPage {...ctx} />;
      case "transfer":
        return <TransferPage {...ctx} />;
      case "integrations":
        return <IntegrationsPage {...ctx} />;
      case "settings":
        return ctx.settings ? <SettingsFilePage {...ctx} settings={ctx.settings} /> : <PageHeader title={msg("loading")} />;
      default:
        return <StockPage {...ctx} />;
    }
  })();

  return (
    <AppShell
      product="inventory"
      onSearch={onSearch}
      about={colophon}
      nav={nav}
      activeNav={active}
      onNavigate={(id) => navigate(`/${id}`)}
      connectedProducts={products.map((p) => p.id)}
      onSwitchProduct={(id) => {
        const to = products.find((p) => p.id === id);
        if (to) window.location.assign(to.url);
      }}
      footerNav={account.settings(footerNav)}
      user={{ name: auth.user.name, role: roleName, ...account.user }}
      theme={theme}
      onThemeChange={setTheme}
      onLanguageChange={(code) => setLocale(toLocale(code))}
    >
      {settings?.file?.error && route.page !== "settings" && (
        <Callout tone="danger" title={msg("file.notApplied")} className="mb-2.5">
          {settings.file.error}
        </Callout>
      )}
      {(summary?.unmatched ?? 0) > 0 && viewer && route.page === "stock" && (
        <Callout tone="warning" title={msg("integrations.unmatchedCallout", { count: summary!.unmatched })} className="mb-2.5" />
      )}
      {page}
    </AppShell>
  );
}

export function App() {
  const installBrand = useInstallBrand();
  const [theme] = useThemePreference();
  const [locale] = useLocalePreference();
  setViewerLocale(locale);
  return (
    // The install's brand from config/brand.env (ADR 0053); OpenAsy's own look where it sets none.
    <BrandProvider theme={theme} locale={locale} brand={{ name: "OpenAsy", organization: undefined, ...installBrand }} className="min-h-screen">
      <AuthGate product="OpenAsy Inventory">
        <Product />
      </AuthGate>
    </BrandProvider>
  );
}
