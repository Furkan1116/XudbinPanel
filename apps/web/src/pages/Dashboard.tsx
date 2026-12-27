import { useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { Link } from "react-router";
import { ServerMeters } from "@/components/ServerMeters";
import { SiteList, sortSites } from "@/components/SiteList";
import { Empty, PageHeader, PageLoading, Section, StatusBadge } from "@/components/ui";
import { useAuthStatus } from "@/lib/auth";
import { api, type Deployment, type MonitoredApp, type ServerOverview } from "@/lib/api";
import { duration, timeAgo } from "@/lib/format";
import { t } from "@/lib/i18n";

type RecentDeployment = Deployment & { appId: number; appName: string };
type SecuritySummary = { byKind: { kind: string; n: number }[]; blockedCount: number };

/** Genel bakışta en fazla bu kadar site; gerisi İzleme sayfasında. */
const MAX_SITES = 8;

export function DashboardPage() {
  // Sunucu ayrıntıları ve güvenlik özeti yalnız yöneticiye açık; üye yalnız kendi sitelerini ve deploy'larını görür.
  const admin = useAuthStatus().data?.user?.role === "admin";
  const sites = useQuery({ queryKey: ["overview", "monitoring"], queryFn: () => api.get<{ apps: MonitoredApp[] }>("/overview/monitoring"), refetchInterval: 30_000 });
  const servers = useQuery({ queryKey: ["servers", "overview"], queryFn: () => api.get<{ servers: ServerOverview[] }>("/servers/overview"), refetchInterval: 5000, enabled: admin });
  const deployments = useQuery({ queryKey: ["deployments", "recent"], queryFn: () => api.get<{ deployments: RecentDeployment[] }>("/deployments"), refetchInterval: 5000 });

  if (!sites.data || (admin && !servers.data)) return <PageLoading />;
  const apps = sortSites(sites.data.apps);
  const down = apps.filter((a) => a.down).length;
  const monitored = apps.filter((a) => a.monitored).length;
  const recent = deployments.data?.deployments.slice(0, 6) ?? [];

  return (
    <>
      <PageHeader
        title={t("Genel bakış")}
        description={
          down ? (
            <span className="font-medium text-danger">{t("{n} site şu an erişilemiyor", { n: down })}</span>
          ) : monitored ? (
            t("İzlenen {n} sitenin hepsi çalışıyor.", { n: monitored })
          ) : undefined
        }
      />

      <Section title={t("Siteler")} className="!mt-0" actions={apps.length > MAX_SITES && <Link to="/monitoring" className="text-[14px] text-muted hover:text-fg">{t("Tümü ({n})", { n: apps.length })}</Link>}>
        {apps.length ? (
          <SiteList apps={apps.slice(0, MAX_SITES)} />
        ) : (
          <Empty action={<Link to="/projects" className="btn-primary">{t("Projelere git")}</Link>}>{t("Henüz site yok. Bir proje oluşturup ilk uygulamanı ekle; adresi, son 24 saati ve son deploy'u burada görünür.")}</Empty>
        )}
      </Section>

      {admin && <Servers servers={servers.data?.servers ?? []} />}

      {(recent.length > 0 || admin) && (
        <div className={`mt-9 grid grid-cols-1 gap-9 ${admin ? "lg:grid-cols-[minmax(0,1fr)_18rem]" : ""}`}>
          <Section title={t("Son deploylar")} className="!mt-0" actions={recent.length > 0 && <Link to="/deployments" className="text-[14px] text-muted hover:text-fg">{t("Tümü")}</Link>}>
            {recent.length ? <RecentDeployments rows={recent} /> : <p className="text-[14px] text-muted">{t("Henüz deploy yok.")}</p>}
          </Section>
          {admin && <Attacks />}
        </div>
      )}
    </>
  );
}

function Servers({ servers }: { servers: ServerOverview[] }) {
  return (
    <Section title={t("Sunucular")} actions={<Link to="/servers" className="text-[14px] text-muted hover:text-fg">{t("Tümü")}</Link>}>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {servers.map((s) => (
          <Link key={s.id} to={`/servers/${s.id}`} className="panel block px-4 py-4 transition-colors hover:border-line-strong sm:px-5">
            <div className="mb-4 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="truncate font-medium">{s.name}</div>
                <div className="truncate text-[13px] text-muted">{s.kind === "local" ? t("Panelin çalıştığı sunucu") : `${s.username}@${s.host}`}</div>
              </div>
              <StatusBadge status={s.status} />
            </div>
            {s.stats ? (
              <ServerMeters stats={s.stats} />
            ) : (
              <p className="text-[13px] text-muted">{s.status !== "ready" && s.kind === "ssh" ? t("Kurulum tamamlanınca kaynak kullanımı görünecek.") : (s.statsError ?? t("Bilgi alınamadı"))}</p>
            )}
          </Link>
        ))}
      </div>
    </Section>
  );
}

function RecentDeployments({ rows }: { rows: RecentDeployment[] }) {
  return (
    <div className="panel divide-y divide-line overflow-hidden">
      {rows.map((d) => (
        <Link key={d.id} to={`/apps/${d.appId}?tab=deployments&d=${d.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-surface-2/50 sm:px-5">
          <div className="min-w-0 flex-1">
            <div className="truncate text-[14px] font-medium">{d.appName}</div>
            <div className="truncate text-[13px] text-muted">{d.title || (d.trigger === "webhook" ? t("Git push") : t("Elle başlatıldı"))}</div>
          </div>
          <div className="shrink-0 text-right">
            <StatusBadge status={d.status} />
            <div className="text-[12px] text-muted">{timeAgo(d.startedAt)}, {duration(d.startedAt, d.finishedAt)}</div>
          </div>
          <ChevronRight className="size-4 shrink-0 text-faint" />
        </Link>
      ))}
    </div>
  );
}

/** Son 24 saatte engellenen istekler ve banlı IP'ler. */
function Attacks() {
  const { data } = useQuery({ queryKey: ["security", "summary", 24], queryFn: () => api.get<SecuritySummary>("/security/summary?hours=24"), refetchInterval: 30_000 });
  const attacks = data?.byKind.reduce((sum, k) => sum + k.n, 0) ?? 0;
  return (
    <Section title={t("Son 24 saat")} className="!mt-0">
      <Link to="/security" className="panel block px-5 py-4 hover:border-line-strong">
        <div className="text-[32px] leading-none font-medium tracking-[-0.02em] tabular-nums">{attacks}</div>
        <div className="mt-1.5 text-[14px] text-muted">{t("engellenen istek")}</div>
      </Link>
      <Link to="/security?tab=blocked" className="mt-2 flex items-center justify-between rounded-md px-1 py-1 text-[13px] text-muted hover:text-fg">
        <span>{t("{n} IP şu an banlı", { n: data?.blockedCount ?? 0 })}</span>
        <span>{t("Banlı IP'leri gör")} →</span>
      </Link>
    </Section>
  );
}
