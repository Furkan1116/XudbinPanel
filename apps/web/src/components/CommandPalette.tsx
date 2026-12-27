import { useQuery } from "@tanstack/react-query";
import { CornerDownLeft, Database, FolderKanban, KeyRound, LogOut, Rocket, ScrollText, Search, Server as ServerIcon, Settings, SlidersHorizontal, type LucideIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { api, type App, type Project } from "@/lib/api";
import { useAuthStatus, useLogout } from "@/lib/auth";
import { t } from "@/lib/i18n";
import { type Command, rankCommands } from "@/lib/search";
import { AppIcon } from "./AppIcon";
import { useAction } from "./ui";

type ListedApp = Pick<App, "id" | "name" | "slug" | "status" | "sourceType" | "framework"> & { domains: string[] };
type ListedDb = { id: number; name: string; engine: string; projectName: string };
export type PageLink = { to: string; label: string; icon: LucideIcon };

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
export const SEARCH_KEYS = isMac ? "⌘K" : "Ctrl K";

/** ⌘K / Ctrl+K her yerde aramayı açar. Terminalde Ctrl+K kabuğun kendi kısayoludur, ona dokunulmaz. */
export function useSearchShortcut(open: () => void) {
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key.toLowerCase() !== "k" || e.altKey || e.shiftKey || !(e.metaKey || e.ctrlKey)) return;
      if (e.ctrlKey && (e.target as HTMLElement | null)?.closest?.(".xterm")) return;
      e.preventDefault();
      open();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
}

/** Hızlı arama: sayfa, uygulama, veritabanı, proje ve sunucuya gider; uygulama işlemlerini başlatır. */
export function CommandPalette({ open, onClose, pages }: { open: boolean; onClose: () => void; pages: PageLink[] }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
      aria-label={t("Hızlı arama")}
      className="mx-auto mt-[max(1rem,12vh)] mb-0 w-[calc(100vw-2rem)] max-w-xl overflow-hidden rounded-[10px] border border-line-strong bg-surface p-0 text-fg shadow-2xl backdrop:bg-black/50 max-sm:mt-4"
    >
      {open && <Palette pages={pages} onClose={onClose} />}
    </dialog>
  );
}

function Palette({ pages, onClose }: { pages: PageLink[]; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  // Canlıyı etkileyen işlem ilk Enter'da çalışmaz; aynı satırda ikinci kez onay ister.
  const [confirming, setConfirming] = useState<string | null>(null);
  const { commands, loading, failed } = useCommands(pages, onClose);
  const results = useMemo(() => rankCommands(commands, query), [commands, query]);
  const current = Math.min(active, results.length - 1);

  const move = (i: number) => {
    setActive(i);
    setConfirming(null);
    document.getElementById(`cmd-${i}`)?.scrollIntoView({ block: "nearest" });
  };
  const run = (c: Command | undefined) => {
    if (!c) return;
    if (c.confirm && confirming !== c.id) return setConfirming(c.id);
    onClose();
    c.run();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    const last = results.length - 1;
    if (e.key === "ArrowDown") move(current >= last ? 0 : current + 1);
    else if (e.key === "ArrowUp") move(current <= 0 ? last : current - 1);
    else if (e.key === "Enter") run(results[current]);
    else return;
    e.preventDefault();
  };

  return (
    <div className="flex max-h-[min(32rem,75dvh)] flex-col">
      <div className="flex items-center gap-3 border-b border-line px-4">
        <Search className="size-4 shrink-0 text-faint" />
        <input
          autoFocus
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            move(0);
          }}
          onKeyDown={onKeyDown}
          role="combobox"
          aria-expanded="true"
          aria-controls="cmd-list"
          aria-activedescendant={results.length ? `cmd-${current}` : undefined}
          aria-label={t("Hızlı arama")}
          placeholder={t("Uygulama, veritabanı ya da sayfa ara")}
          autoComplete="off"
          spellCheck={false}
          className="h-12 min-w-0 flex-1 bg-transparent text-[16px] placeholder:text-muted"
        />
        <kbd className="hidden rounded border border-line px-1.5 py-0.5 font-sans text-[12px] text-muted sm:block">Esc</kbd>
      </div>
      <div id="cmd-list" role="listbox" aria-label={t("Sonuçlar")} className="overflow-y-auto overscroll-contain p-2">
        {results.map((c, i) => (
          <Row key={c.id} id={`cmd-${i}`} command={c} active={i === current} confirming={confirming === c.id} showGroup={c.group !== results[i - 1]?.group} onHover={() => i !== current && move(i)} onRun={() => run(c)} />
        ))}
        {!results.length && (
          <p className="px-3 py-6 text-[14px] text-muted">{loading ? t("Liste yükleniyor...") : t("\"{q}\" için sonuç yok. Uygulama, alan adı ya da sayfa adıyla dene.", { q: query.trim() })}</p>
        )}
        {failed && <p className="px-3 py-2 text-[13px] text-danger">{t("Uygulama listesi alınamadı; yalnız sayfalar aranıyor.")}</p>}
      </div>
    </div>
  );
}

function Row({ id, command: c, active, confirming, showGroup, onHover, onRun }: { id: string; command: Command; active: boolean; confirming: boolean; showGroup: boolean; onHover: () => void; onRun: () => void }) {
  return (
    <>
      {showGroup && <div className="px-3 pt-3 pb-1 text-[12px] font-medium text-muted first:pt-1" role="presentation">{c.group}</div>}
      <div
        id={id}
        role="option"
        aria-selected={active}
        onPointerMove={onHover}
        onClick={onRun}
        className={`flex min-h-10 cursor-pointer items-center gap-3 rounded-md px-3 py-1.5 text-[14px] ${active ? "bg-surface-2" : ""}`}
      >
        <span className="grid size-5 shrink-0 place-items-center text-muted [&>svg]:size-4">{c.icon}</span>
        <span className="min-w-0 truncate font-medium">{c.label}</span>
        {c.hint && <span className="min-w-0 flex-1 truncate text-[13px] text-muted">{c.hint}</span>}
        {confirming ? (
          <span className="ml-auto shrink-0 text-[13px] font-medium text-warn">{t("Başlatmak için tekrar seç")}</span>
        ) : (
          active && <CornerDownLeft className="ml-auto size-3.5 shrink-0 text-faint" aria-hidden />
        )}
      </div>
    </>
  );
}

const glyph = (Icon: LucideIcon): ReactNode => <Icon strokeWidth={1.8} />;

/** Aranabilir bütün komutlar. Listeler yalnız arama açıkken okunur ve yarım dakika tazelenmez. */
function useCommands(pages: PageLink[], onClose: () => void) {
  const navigate = useNavigate();
  const logout = useLogout();
  const admin = useAuthStatus().data?.user?.role === "admin";
  const opts = { staleTime: 30_000 };
  const apps = useQuery({ queryKey: ["search", "apps"], queryFn: () => api.get<{ apps: ListedApp[] }>("/apps"), ...opts });
  const dbs = useQuery({ queryKey: ["overview", "databases"], queryFn: () => api.get<{ databases: ListedDb[] }>("/overview/databases"), ...opts });
  const projects = useQuery({ queryKey: ["projects"], queryFn: () => api.get<{ projects: Project[] }>("/projects"), ...opts });
  const servers = useQuery({ queryKey: ["servers", "list"], queryFn: () => api.get<{ servers: { id: number; name: string; host?: string | null }[] }>("/servers"), enabled: admin, ...opts });
  const deploy = useAction((id: number) => api.post<{ deploymentId: number }>(`/apps/${id}/deploy`).then((r) => ({ id, ...r })), {
    success: t("Deploy başladı"),
    onSuccess: (r) => navigate(`/apps/${r.id}?tab=deployments&d=${r.deploymentId}`),
  });

  const commands = useMemo(() => {
    const go = (to: string) => () => navigate(to);
    const out: Command[] = [];
    for (const a of apps.data?.apps ?? []) {
      const host = a.domains[0]?.replace(/^https?:\/\//, "") ?? "";
      out.push({ id: `app-${a.id}`, group: t("Uygulamalar"), label: a.name, hint: host, icon: <AppIcon app={a} />, words: [a.slug, ...a.domains], run: go(`/apps/${a.id}`) });
      const action = (key: string, label: string, icon: LucideIcon, run: () => void, confirm = false) =>
        out.push({ id: `app-${a.id}-${key}`, group: t("İşlemler"), label, hint: a.name, icon: glyph(icon), words: [a.name, a.slug], run, confirm, actionOf: `app-${a.id}` });
      action("logs", t("Loglar"), ScrollText, go(`/apps/${a.id}?tab=logs`));
      action("env", t("Ortam değişkenleri"), KeyRound, go(`/apps/${a.id}?tab=env`));
      action("settings", t("Ayarlar"), SlidersHorizontal, go(`/apps/${a.id}?tab=settings`));
      action("deploy", t("Yeniden deploy et"), Rocket, () => deploy.mutate(a.id), true);
    }
    for (const d of dbs.data?.databases ?? []) out.push({ id: `db-${d.id}`, group: t("Veritabanları"), label: d.name, hint: d.projectName, icon: glyph(Database), words: [d.engine], run: go(`/databases/${d.id}`) });
    for (const p of projects.data?.projects ?? []) out.push({ id: `project-${p.id}`, group: t("Projeler"), label: p.name, hint: p.description, icon: glyph(FolderKanban), words: [], run: go(`/projects/${p.id}`) });
    for (const s of servers.data?.servers ?? []) out.push({ id: `server-${s.id}`, group: t("Sunucular"), label: s.name, hint: s.host ?? "", icon: glyph(ServerIcon), words: [], run: go(`/servers/${s.id}`) });
    for (const p of pages) out.push({ id: `page-${p.to}`, group: t("Sayfalar"), label: p.label, icon: glyph(p.icon), words: [], run: go(p.to) });
    out.push({ id: "account", group: t("Sayfalar"), label: t("Hesap ayarları"), icon: glyph(Settings), words: ["2fa"], run: go("/settings?tab=account") });
    out.push({ id: "logout", group: t("Sayfalar"), label: t("Çıkış yap"), icon: glyph(LogOut), words: [], run: () => logout.mutate() });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apps.data, dbs.data, projects.data, servers.data, pages, onClose]);

  return { commands, loading: apps.isLoading || dbs.isLoading || projects.isLoading, failed: apps.isError };
}
