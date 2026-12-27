import { Activity, ArchiveRestore, CalendarClock, ChartLine, Database, FolderKanban, GitBranch, KeyRound, LayoutGrid, LayoutTemplate, LogOut, Menu, Rocket, Search, Server, Settings, ShieldCheck, X } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, NavLink, useLocation } from "react-router";
import { api } from "@/lib/api";
import { useAuthStatus, useLogout } from "@/lib/auth";
import { CommandPalette, SEARCH_KEYS, useSearchShortcut } from "./CommandPalette";
import { Logo } from "./Logo";
import { LangSwitch } from "./LangSwitch";
import { ThemeSwitch } from "./ThemeSwitch";
import { t } from "@/lib/i18n";

type NavItem = { to: string; label: string; icon: typeof LayoutGrid; end?: boolean; admin?: boolean };

// Gruplar: günlük kullanılan kaynaklar, işletme (izleme/yedek/güvenlik), altyapı. Ayarlar en altta.
const NAV: { title?: string; items: NavItem[] }[] = [
  {
    items: [
      { to: "/", label: t("Genel bakış"), icon: LayoutGrid, end: true },
      { to: "/projects", label: t("Projeler"), icon: FolderKanban },
    ],
  },
  {
    title: t("Kaynaklar"),
    items: [
      { to: "/deployments", label: t("Dağıtımlar"), icon: Rocket },
      { to: "/databases", label: t("Veritabanları"), icon: Database },
      { to: "/templates", label: t("Şablonlar"), icon: LayoutTemplate },
    ],
  },
  {
    title: t("İşletme"),
    items: [
      { to: "/monitoring", label: t("İzleme"), icon: Activity },
      { to: "/analytics", label: t("Analitik"), icon: ChartLine },
      { to: "/backups", label: t("Yedekler"), icon: ArchiveRestore },
      { to: "/schedules", label: t("Zamanlanmış görevler"), icon: CalendarClock },
      { to: "/security", label: t("Güvenlik"), icon: ShieldCheck, admin: true },
    ],
  },
  {
    title: t("Altyapı"),
    items: [
      { to: "/servers", label: t("Sunucular"), icon: Server, admin: true },
      { to: "/git", label: t("Git kaynakları"), icon: GitBranch, admin: true },
      { to: "/ssh-keys", label: t("SSH anahtarları"), icon: KeyRound, admin: true },
    ],
  },
];
const SETTINGS: NavItem = { to: "/settings", label: t("Ayarlar"), icon: Settings };
/** Telefonda alt çubukta duran sayfalar; gerisi "Menü"de. */
const MOBILE_TABS = ["/", "/projects", "/deployments", "/monitoring"];

/** Kullanıcının rolüne göre görebildiği menü grupları. */
function useNav(admin: boolean) {
  return useMemo(() => NAV.map((g) => ({ ...g, items: g.items.filter((i) => !i.admin || admin) })).filter((g) => g.items.length), [admin]);
}

const linkClass = ({ isActive }: { isActive: boolean }) =>
  `relative flex shrink-0 items-center gap-2.5 rounded-md px-3 py-1.5 text-[14px] transition-colors ${
    isActive
      ? "bg-surface-2 font-medium text-fg before:absolute before:inset-y-1.5 before:-left-3 before:w-[3px] before:rounded-full before:bg-accent"
      : "text-muted hover:bg-surface-2 hover:text-fg"
  }`;

function Item({ item, badge }: { item: NavItem; badge?: ReactNode }) {
  return (
    <NavLink to={item.to} end={item.end} className={linkClass}>
      <item.icon className="size-4" strokeWidth={1.8} />
      <span className="flex-1">{item.label}</span>
      {badge}
    </NavLink>
  );
}

/** Süren deploy sayısı: menüde rozet, telefonun alt çubuğunda yalnız nokta. */
function RunningBadge({ dot }: { dot?: boolean }) {
  const { data } = useQuery({
    queryKey: ["overview", "deployments", "running-count"],
    queryFn: () => api.get<{ deployments: unknown[] }>("/overview/deployments?status=running&limit=20"),
    refetchInterval: 10_000,
  });
  const n = data?.deployments.length ?? 0;
  if (!n) return null;
  if (dot) return <span className="absolute -top-0.5 -right-1 size-2 animate-pulse rounded-full bg-warn" title={t("{n} deploy sürüyor", { n })} />;
  return (
    <span className="ml-1 inline-flex min-w-5 items-center justify-center gap-1 rounded-full bg-warn/15 px-1.5 text-[12px] font-medium text-warn" title={t("{n} deploy sürüyor", { n })}>
      <span className="size-1.5 animate-pulse rounded-full bg-current" />
      {n}
    </span>
  );
}

export function Layout({ children }: { children: ReactNode }) {
  const { data } = useAuthStatus();
  const logout = useLogout();
  const user = data?.user;
  const nav = useNav(user?.role === "admin");
  const pages = useMemo(() => [...nav.flatMap((g) => g.items), SETTINGS], [nav]);
  const [searching, setSearching] = useState(false);
  const openSearch = useCallback(() => setSearching(true), []);
  const closeSearch = useCallback(() => setSearching(false), []);
  useSearchShortcut(openSearch);

  return (
    <div className="flex min-h-dvh flex-col md:flex-row">
      <header className="sticky top-0 z-20 flex h-14 items-center justify-between border-b border-line bg-bg px-4 md:hidden">
        <Logo />
        <button onClick={openSearch} className="-mr-2 grid size-11 place-items-center rounded-md text-muted hover:text-fg" aria-label={t("Hızlı arama")}>
          <Search className="size-5" strokeWidth={1.8} />
        </button>
      </header>

      <aside className="hidden shrink-0 flex-col border-r border-line md:sticky md:top-0 md:flex md:h-dvh md:w-56">
        <div className="px-5 pt-6 pb-4">
          <Logo />
        </div>
        <div className="px-3 pb-3">
          <button onClick={openSearch} className="flex h-8 w-full items-center gap-2.5 rounded-md border border-line px-2.5 text-[13px] text-muted transition-colors hover:border-line-strong hover:text-fg">
            <Search className="size-3.5" />
            <span className="flex-1 text-left">{t("Ara")}</span>
            <kbd className="font-sans text-[12px] text-faint">{SEARCH_KEYS}</kbd>
          </button>
        </div>
        <nav aria-label={t("Ana menü")} className="flex flex-1 flex-col gap-0.5 overflow-y-auto px-3 pb-3">
          {nav.map((group, gi) => (
            <div key={gi} className="contents">
              {group.title && <div className="px-3 pt-4 pb-1 text-[12px] font-medium text-muted">{group.title}</div>}
              {group.items.map((item) => (
                <Item key={item.to} item={item} badge={item.to === "/deployments" ? <RunningBadge /> : undefined} />
              ))}
            </div>
          ))}
          <div className="mt-auto pt-3">
            <Item item={SETTINGS} />
          </div>
        </nav>
        {user?.role === "admin" && <UpdateBadge />}
        {user && (
          <div className="space-y-3 border-t border-line px-5 py-4">
            <div className="flex items-center gap-2">
              <ThemeSwitch />
              <LangSwitch />
            </div>
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <div className="truncate text-[14px] font-medium">{user.name}</div>
                <div className="truncate text-[13px] text-muted">{user.email}</div>
              </div>
              <button className="btn-ghost -mr-2 p-2" onClick={() => logout.mutate()} aria-label={t("Çıkış yap")} title={t("Çıkış yap")}>
                <LogOut className="size-4" />
              </button>
            </div>
          </div>
        )}
      </aside>

      <main className="min-w-0 flex-1 px-4 pt-6 pb-[calc(5.5rem+env(safe-area-inset-bottom))] md:px-10 md:py-9">
        <div className="mx-auto max-w-5xl">{children}</div>
      </main>

      <MobileBar nav={nav} onLogout={() => logout.mutate()} user={user ?? undefined} />
      <CommandPalette open={searching} onClose={closeSearch} pages={pages} />
    </div>
  );
}

type NavGroups = ReturnType<typeof useNav>;

/** Telefonda ekranın altında sabit duran ana sayfalar ve geri kalan her şeyi açan "Menü". */
function MobileBar({ nav, user, onLogout }: { nav: NavGroups; user?: { name: string; email: string }; onLogout: () => void }) {
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => setOpen(false), [pathname]);
  const items = nav.flatMap((g) => g.items);
  const tabs = MOBILE_TABS.map((to) => items.find((i) => i.to === to)).filter((i): i is NavItem => Boolean(i));
  // Uygulama ve proje sayfalarında hiçbiri seçili görünmez; menüdeki bir sayfadaysa "Menü" seçilidir.
  const elsewhere = [...items, SETTINGS].some((i) => !MOBILE_TABS.includes(i.to) && pathname.startsWith(i.to));
  const cell = (active: boolean) => `flex h-14 flex-col items-center justify-center gap-1 text-[11px] ${active ? "font-medium text-fg" : "text-muted"}`;
  return (
    <>
      <nav aria-label={t("Ana menü")} className="fixed inset-x-0 bottom-0 z-20 grid grid-cols-5 border-t border-line bg-bg pb-[env(safe-area-inset-bottom)] md:hidden">
        {tabs.map((item) => (
          <NavLink key={item.to} to={item.to} end={item.end} className={({ isActive }) => cell(isActive)}>
            {({ isActive }) => (
              <>
                <span className={`relative ${isActive ? "text-accent" : ""}`}>
                  <item.icon className="size-5" strokeWidth={1.8} />
                  {item.to === "/deployments" && <RunningBadge dot />}
                </span>
                {item.label}
              </>
            )}
          </NavLink>
        ))}
        <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" className={cell(elsewhere)}>
          <Menu className={`size-5 ${elsewhere ? "text-accent" : ""}`} strokeWidth={1.8} />
          {t("Menü")}
        </button>
      </nav>
      <MobileMenu open={open} onClose={() => setOpen(false)} nav={nav} user={user} onLogout={onLogout} />
    </>
  );
}

function MobileMenu({ open, onClose, nav, user, onLogout }: { open: boolean; onClose: () => void; nav: NavGroups; user?: { name: string; email: string }; onLogout: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  const link = ({ isActive }: { isActive: boolean }) => `flex min-h-11 items-center gap-3 rounded-md px-3 text-[15px] ${isActive ? "bg-surface-2 font-medium" : "text-fg"}`;
  const groups = nav.map((g) => ({ ...g, items: g.items.filter((i) => !MOBILE_TABS.includes(i.to)) })).filter((g) => g.items.length);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
      aria-label={t("Menü")}
      className="mx-0 mt-auto mb-0 max-h-[88dvh] w-full max-w-none rounded-t-[14px] border-t border-line bg-surface p-0 text-fg backdrop:bg-black/50 md:hidden"
    >
      {open && (
        <div className="px-3 pt-3 pb-[calc(1rem+env(safe-area-inset-bottom))]">
          <div className="flex items-center justify-between gap-3 px-3">
            <div className="min-w-0">
              <div className="truncate text-[15px] font-medium">{user?.name}</div>
              <div className="truncate text-[13px] text-muted">{user?.email}</div>
            </div>
            <button onClick={onClose} className="-mr-2 grid size-11 shrink-0 place-items-center rounded-md text-muted" aria-label={t("Kapat")}>
              <X className="size-5" />
            </button>
          </div>
          <nav aria-label={t("Menü")} className="mt-2 border-t border-line pt-1">
            {groups.map((g, i) => (
              <div key={i}>
                {g.title && <div className="px-3 pt-3 pb-1 text-[13px] font-medium text-muted">{g.title}</div>}
                <div className="grid grid-cols-2 gap-1">
                  {g.items.map((item) => (
                    <NavLink key={item.to} to={item.to} className={link}>
                      <item.icon className="size-[18px] shrink-0 text-muted" strokeWidth={1.8} />
                      <span className="min-w-0 leading-tight">{item.label}</span>
                    </NavLink>
                  ))}
                </div>
              </div>
            ))}
            <div className="mt-3 grid grid-cols-2 gap-1 border-t border-line pt-3">
              <NavLink to={SETTINGS.to} className={link}>
                <SETTINGS.icon className="size-[18px] shrink-0 text-muted" strokeWidth={1.8} />
                {SETTINGS.label}
              </NavLink>
              <button onClick={onLogout} className={link({ isActive: false })}>
                <LogOut className="size-[18px] shrink-0 text-muted" strokeWidth={1.8} />
                {t("Çıkış yap")}
              </button>
            </div>
          </nav>
          <div className="mt-3 flex items-center gap-2 px-3">
            <ThemeSwitch />
            <LangSwitch />
          </div>
        </div>
      )}
    </dialog>
  );
}

/** Yeni Xudbin sürümü varsa yöneticiye kenar çubuğunda küçük bir bağlantı. */
function UpdateBadge() {
  const { data } = useQuery({ queryKey: ["update"], queryFn: () => api.get<{ updateAvailable: boolean; latest: string | null }>("/settings/update"), staleTime: 3_600_000 });
  if (!data?.updateAvailable) return null;
  return (
    <Link to="/settings?tab=panel" className="mx-3 mb-3 hidden items-center gap-2 rounded-md border border-line-strong px-3 py-2 text-[13px] text-fg hover:bg-surface-2 md:flex">
      <span className="size-1.5 rounded-full bg-accent" />
      {t("Xudbin {v} yayında", { v: data.latest ?? "" })}
    </Link>
  );
}
