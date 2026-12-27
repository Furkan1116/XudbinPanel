import { Link } from "react-router";
import type { MonitoredApp } from "@/lib/api";
import { formatUptime, timeAgo } from "@/lib/format";
import { t } from "@/lib/i18n";
import { AppIcon } from "./AppIcon";
import { UptimeBars, uptimePct } from "./UptimeBars";
import { StatusBadge } from "./ui";

/** Sorunlu siteler üstte: erişilemeyen, sonra yayında olmayan ya da son deploy'u başarısız olan. */
const rank = (a: MonitoredApp) => (a.down ? 0 : a.status === "failed" ? 1 : a.lastDeploy?.status === "failed" ? 2 : a.status === "running" ? 3 : 4);
export const sortSites = (apps: MonitoredApp[]) => [...apps].sort((a, b) => rank(a) - rank(b));

/** Genel bakıştaki site listesi: durum, son 24 saat ve son deploy tek satırda. */
export function SiteList({ apps }: { apps: MonitoredApp[] }) {
  return (
    <div className="panel divide-y divide-line overflow-hidden">
      {apps.map((a) => (
        <Link
          key={a.id}
          to={`/apps/${a.id}`}
          className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2.5 px-4 py-3 hover:bg-surface-2/50 sm:px-5 lg:grid-cols-[minmax(0,1fr)_11rem_8.5rem_11rem]"
        >
          <div className="flex min-w-0 items-center gap-3">
            <AppIcon app={a} className="size-5" />
            <div className="min-w-0">
              <div className="truncate text-[14px] font-medium">{a.name}</div>
              {a.down && <div className="truncate text-[13px] text-danger lg:hidden">{downDetail(a)}</div>}
              <div className={`truncate text-[13px] text-muted ${a.down ? "max-lg:hidden" : ""}`}>{a.url?.replace(/^https?:\/\//, "") ?? a.projectName}</div>
            </div>
          </div>
          <div className={`col-span-2 flex items-center gap-3 max-lg:order-last lg:col-span-1 ${a.monitored ? "" : "max-lg:hidden"}`}>
            {a.monitored ? (
              <>
                <UptimeBars bars={a.bars} className="h-5 flex-1" />
                <span className="w-14 shrink-0 text-right text-[13px] text-muted tabular-nums">{uptimePct(a.up24h)}</span>
              </>
            ) : (
              <span className="text-[13px] text-faint">{t("İzlenmiyor")}</span>
            )}
          </div>
          <LastDeploy app={a} className="hidden text-[13px] lg:block" />
          <SiteStatus app={a} />
        </Link>
      ))}
    </div>
  );
}

function LastDeploy({ app, className }: { app: MonitoredApp; className: string }) {
  const d = app.lastDeploy;
  if (!d) return <span className={`${className} text-faint`}>{t("Deploy yok")}</span>;
  return (
    <span className={`${className} text-muted`}>
      <span className={`block ${d.status === "failed" ? "text-danger" : ""}`}>{d.status === "failed" ? t("Deploy başarısız") : t("Son deploy")}</span>
      <span className="block text-[12px]">{timeAgo(d.startedAt)}</span>
    </span>
  );
}

/** "502 Bad Gateway · 3 saat" */
const downDetail = (a: MonitoredApp) => [a.downReason, a.downSince && formatUptime((Date.now() - a.downSince) / 1000)].filter(Boolean).join(" · ");

function SiteStatus({ app }: { app: MonitoredApp }) {
  return (
    <div className="flex min-w-0 flex-col items-end">
      {app.down ? <StatusBadge status="failed" label={t("Erişilemiyor")} /> : <StatusBadge status={app.status} />}
      {app.down && <span className="hidden max-w-full truncate text-[12px] text-muted lg:block" title={downDetail(app)}>{downDetail(app)}</span>}
    </div>
  );
}
