import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, ExternalLink, Plus, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { CronJobs } from "@/components/CronJobs";
import { DeployDoctor } from "@/components/DeployDoctor";
import { DropZone, uploadZip } from "@/components/DropZone";
import { ImageScan } from "@/components/ImageScan";
import { type PageInfo, Pagination } from "@/components/Pagination";
import { DeploymentPreflight, PreflightCard } from "@/components/Preflight";
import { UptimeCard } from "@/components/UptimeCard";
import { VolumeBackups } from "@/components/VolumeBackups";
import { FrameworkLogo } from "@/components/FrameworkLogo";
import { EnvSuggestions, FrameworkFields, FrameworkPicker, FrameworkSteps, frameworkById, useFrameworks } from "@/components/FrameworkSetup";
import { LogSearch } from "@/components/LogSearch";
import { LogViewer } from "@/components/LogViewer";
import { TerminalTab } from "@/components/TerminalTab";
import { Button, ConfirmDialog, CopyField, Field, Notice, PageHeader, PageLoading, Section, StatusBadge, Tabs, Toggle, useAction } from "@/components/ui";
import { api, primaryDomain, type App, type DetectResult, type Deployment, type Domain, type Server } from "@/lib/api";
import { useAuthStatus } from "@/lib/auth";
import { dateTime, duration, formatBytes, timeAgo } from "@/lib/format";
import { t } from "@/lib/i18n";

type Tab = "overview" | "deployments" | "logs" | "terminal" | "env" | "domains" | "cron" | "security" | "settings";
type AppData = { app: App; env: string; previewEnv?: string; secretsHidden?: boolean; deployments: Deployment[] };

export function AppDetailPage() {
  const id = Number(useParams().id);
  const [params, setParams] = useSearchParams();
  const tab = (params.get("tab") as Tab) || "overview";
  const setTab = (t: Tab) => setParams({ tab: t }, { replace: true });
  const { data } = useQuery({
    queryKey: ["app", id],
    queryFn: () => api.get<AppData>(`/apps/${id}`),
    refetchInterval: (q) => (q.state.data?.app.status === "deploying" || q.state.data?.app.scan.status === "running" ? 2000 : 8000),
  });
  const deploy = useAction(() => api.post<{ deploymentId: number }>(`/apps/${id}/deploy`), {
    invalidate: [["app", id]],
    onSuccess: (r) => setParams({ tab: "deployments", d: String(r.deploymentId) }, { replace: true }),
  });
  if (!data) return <PageLoading />;
  const { app } = data;
  const primary = primaryDomain(app.domains);

  return (
    <>
      <PageHeader
        back={{ to: `/projects/${app.projectId}`, label: t("Proje") }}
        title={app.name}
        description={
          <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
            <StatusBadge status={app.status} />
            <span>{app.server.name}</span>
            {primary && app.status === "running" && (
              <a href={primary.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-fg hover:underline">
                {primary.host}
                <ExternalLink className="size-3.5" />
              </a>
            )}
          </span>
        }
        actions={
          <>
            {app.container && <AppPower app={app} />}
            <Button variant="primary" className="max-sm:order-first" onClick={() => deploy.mutate()} loading={deploy.isPending} disabled={app.server.status !== "ready"}>
              {app.container ? t("Yeniden deploy et") : t("Deploy et")}
            </Button>
          </>
        }
      />
      {app.server.status !== "ready" && (
        <div className="mb-6">
          <Notice tone="warn" title={t("\"{name}\" sunucusu hazır değil", { name: app.server.name })}>{t("Deploy yapabilmek için önce sunucu kurulumunu tamamla.")}</Notice>
        </div>
      )}
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "overview", label: t("Genel") },
          { id: "deployments", label: t("Deploylar") },
          { id: "logs", label: t("Loglar") },
          // Terminal konteynerdeki tüm sırları okuyabilir; izleyiciye gösterilmez.
          ...(data.secretsHidden ? [] : [{ id: "terminal" as const, label: t("Terminal") }]),
          { id: "env", label: t("Ortam değişkenleri") },
          { id: "domains", label: t("Domainler") },
          { id: "cron", label: t("Zamanlanmış görevler") },
          { id: "security", label: t("Güvenlik") },
          { id: "settings", label: t("Ayarlar") },
        ]}
      />
      {tab === "overview" && <Overview data={data} onDeploy={() => deploy.mutate()} />}
      {tab === "deployments" && <Deployments data={data} />}
      {tab === "logs" && (
        <div className="space-y-6">
          <LogViewer url={`/api/apps/${id}/logs/stream`} emptyText={t("Log bekleniyor...")} />
          <LogSearch appId={id} />
        </div>
      )}
      {tab === "terminal" && !data.secretsHidden && <TerminalTab appId={id} hostAccess={app.hostAccess} />}
      {tab === "env" && <Env data={data} />}
      {tab === "domains" && <Domains app={app} />}
      {tab === "cron" && <CronJobs app={app} />}
      {tab === "security" && <Security app={app} />}
      {tab === "settings" && <Settings app={app} />}
    </>
  );
}

function AppPower({ app }: { app: App }) {
  const act = useAction((a: "start" | "stop" | "restart") => api.post(`/apps/${app.id}/${a}`), {
    success: t("İşlem tamamlandı"),
    invalidate: [["app", app.id]],
  });
  if (app.status === "stopped") return <Button onClick={() => act.mutate("start")} loading={act.isPending}>{t("Başlat")}</Button>;
  return (
    <>
      <Button variant="ghost" className="max-sm:px-2.5" onClick={() => act.mutate("restart")} loading={act.isPending && act.variables === "restart"}>{t("Yeniden başlat")}</Button>
      <Button variant="ghost" className="max-sm:px-2.5" onClick={() => act.mutate("stop")} loading={act.isPending && act.variables === "stop"}>{t("Durdur")}</Button>
    </>
  );
}

// ---------------------------------------------------------------------------

function Overview({ data, onDeploy }: { data: AppData; onDeploy: () => void }) {
  const { app, deployments } = data;
  const stats = useQuery({
    queryKey: ["app", app.id, "stats"],
    queryFn: () => api.get<{ stats: { cpu: number; memory: number; memoryLimit: number } | null }>(`/apps/${app.id}/stats`),
    refetchInterval: 5000,
    enabled: app.status === "running" && app.sourceType !== "compose",
  });
  const last = deployments[0];
  const webhook = `${app.webhookBase || location.origin}${app.webhookPath}`;
  // Panel IP adresiyle (kendinden imzalı sertifika) açıldıysa ve alan adı yoksa git sağlayıcısı bu adrese teslim edemez.
  const webhookUnreachable = !app.webhookBase && /^https:\/\/(\d{1,3}\.){3}\d{1,3}(:\d+)?$/.test(location.origin);
  const source =
    app.sourceType === "git"
      ? `${app.gitUrl} (${app.gitBranch})`
      : app.sourceType === "image"
        ? app.image
        : app.sourceType === "upload"
          ? t("Yüklenen dosyalar")
          : app.gitUrl
            ? `Compose, ${app.gitUrl}`
            : t("Compose dosyası");

  if (!last && app.sourceType === "upload") return <UploadNewVersion app={app} first />;
  if (!last)
    return (
      <div className="space-y-6">
      <div className="panel px-5 py-6">
        <h2 className="font-medium">{t("İlk deploy'a hazır")}</h2>
        <p className="mt-1 max-w-xl text-[14px] leading-relaxed text-muted">
          {app.sourceType === "git"
            ? t("Repo klonlanacak; Dockerfile varsa o kullanılacak, yoksa proje türü (Node, Python, Django, Go, statik site) tanınıp Dockerfile üretilecek.")
            : app.sourceType === "image"
              ? t("İmaj çekilip çalıştırılacak.")
              : t("Compose servisleri başlatılacak.")}{" "}
          {t("Ortam değişkenleri gerekiyorsa önce onları gir.")}
        </p>
        <Button variant="primary" className="mt-4" onClick={onDeploy}>{t("Deploy et")}</Button>
      </div>
      {app.sourceType !== "image" && <PreflightCard app={app} />}
      </div>
    );

  return (
    <div className="space-y-8">
      <div className="panel divide-y divide-line">
        {app.domains.map((d) => (
          <div key={d.id} className="flex flex-col gap-x-3 gap-y-0.5 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
            <a href={d.url} target="_blank" rel="noreferrer" className="inline-flex min-w-0 items-center gap-1.5 truncate font-medium hover:underline">
              <span className="truncate">{d.url}</span>
              <ExternalLink className="size-3.5 shrink-0 text-faint" />
            </a>
            <span className="text-[13px] text-faint sm:shrink-0">
              {d.redirectHost ? t("{host} adresine yönlendirir", { host: d.redirectHost }) : d.generated ? t("Otomatik adres") : t("Alan adı")}
              {d.https ? t(", HTTPS") : ""}
            </span>
          </div>
        ))}
        {app.domains.length === 0 && <div className="px-5 py-3 text-[14px] text-muted">{t("Alan adı yok. Domainler sekmesinden ekle.")}</div>}
      </div>

      <dl className="grid grid-cols-1 gap-x-8 gap-y-3 text-[14px] sm:grid-cols-2">
        <Row label={t("Kaynak")} value={source ?? ""} mono />
        <Row label={t("Son deploy")} value={`${timeAgo(last.startedAt)}, ${last.status === "success" ? t("başarılı") : last.status === "failed" ? t("başarısız") : t("sürüyor")}`} />
        {stats.data?.stats && <Row label={t("İşlemci")} value={`%${stats.data.stats.cpu.toFixed(1)}`} />}
        {stats.data?.stats && <Row label={t("Bellek")} value={formatBytes(stats.data.stats.memory)} />}
        <Row label={t("İç adres")} value={`${app.internalHost}:${app.port}`} hint={t("Aynı sunucudaki diğer uygulamalar bu adresle ulaşır.")} mono />
      </dl>

      {app.parentAppId && (
        <Notice tone="info" title={t("Bu bir pull request önizlemesi (PR #{n})", { n: app.previewPr ?? "" })}>
          {t("PR kapanınca bu uygulama ve verileri otomatik silinir.")}{" "}
          <Link to={`/apps/${app.parentAppId}`} className="underline">{t("Ana uygulamaya git")}</Link>
        </Notice>
      )}
      {app.previews.length > 0 && (
        <Section title={t("Açık PR önizlemeleri")} className="!mt-0">
          <div className="panel divide-y divide-line">
            {app.previews.map((p) => (
              <div key={p.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                <Link to={`/apps/${p.id}`} className="min-w-0 font-medium hover:underline">
                  PR #{p.pr} <span className="font-mono text-[13px] text-muted">{p.branch}</span>
                </Link>
                <div className="flex items-center gap-3">
                  {p.url && <a href={p.url} target="_blank" rel="noreferrer" className="text-[13px] text-muted hover:text-fg">{p.url.replace(/^https?:\/\//, "")}</a>}
                  <StatusBadge status={p.status} />
                </div>
              </div>
            ))}
          </div>
        </Section>
      )}
      <UptimeCard app={app} />
      <PreflightCard app={app} />
      <DeployDoctor app={app} last={last} />
      <ImageScan app={app} />

      <VolumeBackups app={app} />

      {app.sourceType === "upload" && <UploadNewVersion app={app} />}

      {(app.sourceType === "git" || app.sourceType === "compose") && (
        <Section title={t("Otomatik deploy")} description={t("Git sağlayıcında bu adresi push webhook'u olarak ekle; her push'ta uygulama yeniden deploy edilir.")}>
          <div className="space-y-3">
            {app.secretsHidden && <Notice tone="info" title={t("Webhook adresi ve gizli anahtar yalnız yazma yetkisi olanlara gösterilir.")} />}
            {!app.secretsHidden && (
              <Field label={t("Webhook adresi")}>
                <CopyField value={webhook} secret />
              </Field>
            )}
            {!app.secretsHidden && webhookUnreachable && (
              <Notice tone="warn" title={t("Panel IP adresiyle açık ve kendinden imzalı sertifika kullanıyor; GitHub bu adrese webhook gönderemez. Ayarlar → Panel'den bir alan adı bağla, webhook adresi o alan adıyla gösterilir.")} />
            )}
            <Field label={t("Son webhook")}>
              <div className="text-[13px]">
                {app.lastWebhook ? (
                  <span className={app.lastWebhook.ok ? "" : "text-warn"}>
                    {timeAgo(app.lastWebhook.at)} · {app.lastWebhook.event} · {t(app.lastWebhook.result)}
                  </span>
                ) : (
                  <span className="text-muted">{t("Henüz webhook gelmedi. Git sağlayıcısındaki teslim kayıtlarına (Recent Deliveries) bak.")}</span>
                )}
              </div>
            </Field>
            {app.webhookSecret && !app.secretsHidden && (
              <Field label={t("Gizli anahtar (Secret)")} hint={t("GitHub, Gitea ve GitLab'de webhook'un Secret / Secret token alanına yaz. İstek bu anahtarla imzalanmadıysa deploy başlamaz.")}>
                <CopyField value={app.webhookSecret} secret />
              </Field>
            )}
            {!app.webhookSigned && <Notice tone="warn" title={t("Bu uygulamada imzasız webhook istekleri de kabul ediliyor. Secret'ı git sağlayıcına ekledikten sonra ayarlardan imzayı zorunlu yap.")} />}
          </div>
        </Section>
      )}
    </div>
  );
}

function Row({ label, value, hint, mono }: { label: string; value: string; hint?: string; mono?: boolean }) {
  return (
    <div className="flex justify-between gap-4 border-b border-line pb-3">
      <dt className="shrink-0 text-muted" title={hint}>{label}</dt>
      <dd className={`min-w-0 truncate text-right ${mono ? "font-mono text-[13px]" : ""}`} title={value}>{value}</dd>
    </div>
  );
}

// ---------------------------------------------------------------------------

function Deployments({ data }: { data: AppData }) {
  const { app } = data;
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  // Adreste yalnız deploy numarası varsa (Dağıtımlar'dan gelindiyse) sunucu o deploy'un bulunduğu sayfayı döndürür.
  const wanted = params.get("page") ? `page=${params.get("page")}` : `d=${params.get("d") ?? ""}`;
  const list = useQuery({
    queryKey: ["app", app.id, "deployments", wanted],
    queryFn: () => api.get<{ deployments: Deployment[] } & PageInfo>(`/apps/${app.id}/deployments?${wanted}`),
    placeholderData: keepPreviousData,
    refetchInterval: app.status === "deploying" ? 2000 : 8000,
  });
  const deployments = list.data?.deployments ?? [];
  const dep = deployments.find((d) => d.id === Number(params.get("d"))) ?? deployments[0];
  const selected = dep?.id;
  const rollback = useAction((depId: number) => api.post<{ deploymentId: number }>(`/apps/${app.id}/rollback/${depId}`), {
    success: t("Geri dönüş başladı"),
    invalidate: [["app", app.id]],
    onSuccess: (r) => setParams({ tab: "deployments", d: String(r.deploymentId) }, { replace: true }),
  });
  const cancel = useAction((depId: number) => api.post(`/deployments/${depId}/cancel`), { success: t("Deploy iptal edildi"), invalidate: [["app", app.id]] });

  if (!list.data) return <PageLoading />;
  if (!deployments.length) return <Notice tone="info" title={t("Henüz deploy yok")}>{t("Sağ üstteki \"Deploy et\" ile ilk sürümü yayınla.")}</Notice>;

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[17rem_minmax(0,1fr)]">
      <div data-paged className="scroll-mt-20">
        <div className="panel divide-y divide-line overflow-hidden">
          {deployments.map((d) => (
            <button
              key={d.id}
              onClick={() => setParams({ tab: "deployments", d: String(d.id), page: String(list.data.page) }, { replace: true })}
              className={`block w-full px-4 py-3 text-left transition-colors ${d.id === selected ? "bg-surface-2" : "hover:bg-surface-2/50"}`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[14px] font-medium">#{d.id}</span>
                <StatusBadge status={d.status} />
              </div>
              <div className="mt-0.5 truncate text-[13px] text-muted">{d.title || { manual: t("Elle başlatıldı"), webhook: t("Git push"), rollback: t("Geri dönüş") }[d.trigger]}</div>
              <div className="mt-0.5 text-[12px] text-faint">{dateTime(d.startedAt)}, {duration(d.startedAt, d.finishedAt)}</div>
            </button>
          ))}
        </div>
        <Pagination compact {...list.data} onPage={(page) => setParams({ tab: "deployments", page: String(page) }, { replace: true })} />
      </div>
      {dep && (
        <div className="min-w-0">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="text-[14px] text-muted">
              {dep.commitSha && <span className="mr-3 font-mono text-fg">{dep.commitSha}</span>}
              {dep.image && <span className="font-mono text-[13px]">{dep.image}</span>}
            </div>
            <div className="flex gap-2">
              {(dep.status === "queued" || dep.status === "running") && <Button size="sm" variant="ghost" onClick={() => cancel.mutate(dep.id)}>{t("İptal et")}</Button>}
              {dep.status === "success" && dep.image && dep.image !== app.currentImage && app.sourceType !== "compose" && (
                <Button size="sm" onClick={() => rollback.mutate(dep.id)} loading={rollback.isPending}>{t("Bu sürüme dön")}</Button>
              )}
            </div>
          </div>
          <DeploymentPreflight app={app} dep={dep} />
          <LogViewer url={`/api/deployments/${dep.id}/stream`} onDone={() => qc.invalidateQueries({ queryKey: ["app", app.id] })} />
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------

function Env({ data }: { data: AppData }) {
  const [env, setEnv] = useState(data.env);
  if (data.secretsHidden) {
    return <Notice tone="info" title={t("Ortam değişkenleri gizli")}>{t("Değerler yalnız yazma yetkisi olanlara (yönetici ve proje geliştiricisi) gösterilir. Salt okunur erişimde ve salt okunur API anahtarında gizlenir.")}</Notice>;
  }
  const frameworks = useFrameworks();
  const fw = frameworkById(frameworks.data?.frameworks, data.app.framework);
  const [previewEnv, setPreviewEnv] = useState(data.previewEnv ?? "");
  const showPreview = data.app.sourceType === "git" && !data.app.parentAppId && data.app.previewsEnabled;
  const save = useAction(() => api.put(`/apps/${data.app.id}/env`, { env, ...(showPreview ? { previewEnv } : {}) }), { success: t("Kaydedildi. Geçerli olması için yeniden deploy et."), invalidate: [["app", data.app.id]] });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <p className="mb-3 max-w-2xl text-[14px] text-muted">
        {t("Her satıra bir değişken:")} <code className="font-mono text-fg">{t("ANAHTAR=değer")}</code>{t(". Değerler şifrelenerek saklanır.")} {t("PORT otomatik eklenir.")}
      </p>
      <textarea
        className="input h-80 font-mono text-[13px] leading-relaxed"
        spellCheck={false}
        value={env}
        onChange={(e) => setEnv(e.target.value)}
        placeholder={"DATABASE_URL=postgresql://...\nSECRET_KEY=..."}
      />
      {fw && fw.envHints.length > 0 && (
        <div className="mt-3">
          <EnvSuggestions hints={fw.envHints} env={env} onChange={setEnv} ctx={{ hosts: servingHosts(data.app.domains), https: primaryDomain(data.app.domains)?.https ?? true }} />
        </div>
      )}
      <p className="mt-3 text-[13px] text-faint">
        <code className="font-mono">{"{{XUDBIN_URL}}"}</code>, <code className="font-mono">{"{{XUDBIN_DOMAINS}}"}</code> {t("ve")} <code className="font-mono">{"{{XUDBIN_ORIGINS}}"}</code> {t("deploy sırasında uygulamanın güncel alan adlarıyla doldurulur.")}
      </p>
      {showPreview && (
        <div className="mt-6">
          <h3 className="text-[14px] font-medium text-fg">{t("Önizleme ortam değişkenleri")}</h3>
          <p className="mb-2 mt-1 max-w-2xl text-[13px] text-muted">
            {t("Pull request önizlemeleri yukarıdaki üretim değişkenlerini almaz; yalnız burada yazdıkların verilir. Önizlemede çalışan kod depoya yazabilen herkesin kodudur, bu yüzden buraya üretim sırlarını değil test değerlerini (ör. ayrı bir test veritabanı) koy.")}
          </p>
          <textarea
            className="input h-40 font-mono text-[13px] leading-relaxed"
            spellCheck={false}
            value={previewEnv}
            onChange={(e) => setPreviewEnv(e.target.value)}
            placeholder={"DATABASE_URL=postgresql://test...\nSECRET_KEY=test-only"}
          />
        </div>
      )}
      <div className="mt-3 flex justify-end">
        <Button type="submit" variant="primary" loading={save.isPending} disabled={env === data.env && previewEnv === (data.previewEnv ?? "")}>{t("Kaydet")}</Button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------

const HOST_LIKE = /^[a-z0-9.-]+\.[a-z]{2,}$/;

type DnsResult = { host: string; ok: boolean; reason: string; message: string; addresses: string[] };

/** Uygulamayı servis eden alan adları, asıl adres önde (sunucudaki XUDBIN_DOMAINS sırasıyla aynı). */
function servingHosts(domains: Domain[]) {
  const serving = domains.filter((d) => d.redirectTo === null);
  return [...serving.filter((d) => !d.generated), ...serving.filter((d) => d.generated)].map((d) => d.host);
}

/** www.X eklenirken X varsa (ya da tersi) önerilecek yönlendirme hedefi. */
function wwwPartner(host: string, domains: Domain[]) {
  const other = host.startsWith("www.") ? host.slice(4) : `www.${host}`;
  return domains.find((d) => d.host === other && d.redirectTo === null);
}

function Domains({ app }: { app: App }) {
  const [host, setHost] = useState("");
  const [https, setHttps] = useState(true);
  const [redirectTo, setRedirectTo] = useState<number | null>(null);
  const servers = useQuery({ queryKey: ["server", app.server.id], queryFn: () => api.get<{ server: { publicIp: string | null; httpsMode: string } }>(`/servers/${app.server.id}`) });
  const dnsCheck = useQuery({ queryKey: ["app", app.id, "dns"], queryFn: () => api.get<{ results: DnsResult[] }>(`/apps/${app.id}/domains/check`), refetchInterval: 60_000 });
  const [addedDns, setAddedDns] = useState<DnsResult | null>(null);
  const add = useAction(() => api.post<{ dns: DnsResult | null }>(`/apps/${app.id}/domains`, { host, https, redirectTo }), {
    success: t("Alan adı eklendi"),
    invalidate: [["app", app.id], ["app", app.id, "dns"]],
    onSuccess: (r) => {
      setHost("");
      setRedirectTo(null);
      setAddedDns(r.dns && !r.dns.ok ? r.dns : null);
    },
  });
  const dnsOf = (h: string) => dnsCheck.data?.results.find((r) => r.host === h);
  const gen = useAction(() => api.post(`/apps/${app.id}/domains/generate`), { success: t("Yeni otomatik adres oluşturuldu"), invalidate: [["app", app.id]] });
  const del = useAction((domainId: number) => api.del(`/apps/${app.id}/domains/${domainId}`), { success: t("Alan adı kaldırıldı"), invalidate: [["app", app.id]] });
  const setRedirect = useAction((v: { domainId: number; redirectTo: number | null }) => api.put(`/apps/${app.id}/domains/${v.domainId}`, { redirectTo: v.redirectTo }), {
    success: t("Yönlendirme kaydedildi"),
    invalidate: [["app", app.id]],
  });
  const serving = app.domains.filter((d) => d.redirectTo === null);
  const partner = HOST_LIKE.test(host) ? wwwPartner(host, app.domains) : undefined;
  const ip = servers.data?.server.publicIp;
  const httpsOff = servers.data?.server.httpsMode === "off";

  return (
    <div className="space-y-8">
      <div className="panel divide-y divide-line">
        {app.domains.map((d) => {
          // Buraya yönlendiren adres varsa bu alan adı ne yönlendirilebilir ne silinebilir (zincir ve boşa düşen yönlendirme olmasın).
          const isTarget = app.domains.some((x) => x.redirectTo === d.id);
          const targets = serving.filter((x) => x.id !== d.id);
          return (
          <div key={d.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
            <div className="min-w-0 flex-1">
              <a href={d.url} target="_blank" rel="noreferrer" className="flex min-w-0 items-center gap-1.5 font-medium hover:underline">
                <span className="truncate">{d.host}</span>
                {d.redirectHost && (
                  <>
                    <ArrowRight className="size-3.5 shrink-0 text-faint" aria-label={t("yönlendirir")} />
                    <span className="truncate text-muted">{d.redirectHost}</span>
                  </>
                )}
              </a>
              <div className="text-[13px] text-faint">
                {d.redirectHost ? t("Kalıcı yönlendirme (301), yol ve sorgu korunur") : d.generated ? t("Otomatik adres") : t("Kendi alan adın")}, {d.https ? t("HTTPS otomatik") : t("yalnız HTTP")}
              </div>
              {dnsOf(d.host) && (
                <div className={`mt-0.5 text-[12px] ${dnsOf(d.host)!.ok ? "text-ok" : "text-warn"}`}>
                  {dnsOf(d.host)!.ok ? `✓ ${t("DNS bu sunucuyu gösteriyor")}` : `⚠ ${dnsOf(d.host)!.message}`}
                </div>
              )}
            </div>
            {(targets.length > 0 || d.redirectTo !== null) && (
              <select
                className="input w-auto max-w-[16rem] text-[13px]"
                aria-label={t("Şuraya yönlendir")}
                title={isTarget ? t("Başka adresler buraya yönlendiriyor; bu alan adı yönlendirilemez.") : undefined}
                disabled={isTarget || setRedirect.isPending}
                value={d.redirectTo ?? ""}
                onChange={(e) => setRedirect.mutate({ domainId: d.id, redirectTo: e.target.value ? Number(e.target.value) : null })}
              >
                <option value="">{t("Uygulamayı açar")}</option>
                {targets.map((x) => (
                  <option key={x.id} value={x.id}>{t("{host} adresine yönlendir", { host: x.host })}</option>
                ))}
              </select>
            )}
            <Button
              size="sm"
              variant="ghost"
              aria-label={t("Kaldır")}
              title={isTarget ? t("Başka adresler buraya yönlendiriyor; önce onların yönlendirmesini kaldır.") : undefined}
              disabled={isTarget}
              onClick={() => del.mutate(d.id)}
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
          );
        })}
        {app.domains.length === 0 && <div className="px-5 py-4 text-[14px] text-muted">{t("Bu uygulamanın adresi yok.")}</div>}
      </div>

      {addedDns && <Notice tone="warn" title={t("Alan adı eklendi ama DNS henüz hazır değil")}>{addedDns.message}</Notice>}

      <Section title={t("Alan adı bağla")} description={ip ? t("Alan adının DNS ayarlarında {ip} adresine bir A kaydı oluştur, sonra buraya ekle. Sertifika ilk ziyarette otomatik alınır.", { ip }) : t("Önce sunucunun dış IP adresini sunucu ayarlarından gir.")}>
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            add.mutate();
          }}
          className="panel space-y-4 p-5"
        >
          <Field label={t("Alan adı")}>
            <input
              className="input"
              required
              value={host}
              onChange={(e) => {
                setHost(e.target.value.trim().toLowerCase());
                setRedirectTo(null);
              }}
              placeholder="blog.ornek.com"
            />
          </Field>
          {partner && (
            <Toggle
              checked={redirectTo === partner.id}
              onChange={(v) => setRedirectTo(v ? partner.id : null)}
              label={t("{host} adresine yönlendir", { host: partner.host })}
              description={t("Bu alan adı uygulamayı açmak yerine ziyaretçiyi kalıcı olarak {host} adresine gönderir; yol ve sorgu korunur.", { host: partner.host })}
            />
          )}
          <Toggle checked={https && !httpsOff} disabled={httpsOff} onChange={setHttps} label={t("HTTPS")} description={httpsOff ? t("Bu sunucuda HTTPS kapalı.") : t("Let's Encrypt sertifikası otomatik alınır ve yenilenir, ücretsiz.")} />
          <div className="flex flex-wrap justify-between gap-2">
            <Button type="button" variant="ghost" onClick={() => gen.mutate()} loading={gen.isPending} disabled={!ip}>
              <Plus className="size-4" /> {t("Otomatik adres üret")}
            </Button>
            <Button type="submit" variant="primary" loading={add.isPending}>{t("Ekle")}</Button>
          </div>
        </form>
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------------------

function Security({ app }: { app: App }) {
  const s = app.security;
  const [form, setForm] = useState({
    waf: s.waf,
    rateLimitOn: s.rateLimit !== null,
    rateLimit: String(s.rateLimit ?? 600),
    headers: s.headers,
    authOn: Boolean(s.basicAuth),
    authUser: s.basicAuth?.username ?? "admin",
    authPass: "",
    allowIps: s.allowIps.join("\n"),
    denyIps: s.denyIps.join("\n"),
  });
  useEffect(() => setForm((f) => ({ ...f, authPass: "" })), [app.security]);
  const lines = (t: string) => t.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
  const save = useAction(
    () =>
      api.put(`/apps/${app.id}/security`, {
        waf: form.waf,
        rateLimit: form.rateLimitOn ? Number(form.rateLimit) || 600 : null,
        headers: form.headers,
        allowIps: lines(form.allowIps),
        denyIps: lines(form.denyIps),
        basicAuth: form.authOn ? { username: form.authUser, password: form.authPass || undefined } : null,
      }),
    { success: t("Güvenlik ayarları uygulandı"), invalidate: [["app", app.id]] },
  );

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
      className="space-y-6"
    >
      <div className="panel space-y-5 p-5">
        <Toggle
          checked={form.waf}
          onChange={(v) => setForm({ ...form, waf: v })}
          label={t("Web uygulama güvenlik duvarı (WAF)")}
          description={t("OWASP Core Rule Set ile SQL injection, XSS, dosya yolu saldırıları ve kötü niyetli tarayıcılar engellenir.")}
        />
        <div>
          <Toggle
            checked={form.rateLimitOn}
            onChange={(v) => setForm({ ...form, rateLimitOn: v })}
            label={t("Hız sınırı")}
            description={t("Aynı IP'den gelen istek sayısını sınırlar; kaba kuvvet ve küçük çaplı DoS denemelerini durdurur.")}
          />
          {form.rateLimitOn && (
            <div className="mt-3 ml-12 flex items-center gap-2 text-[14px]">
              <input className="input w-28" inputMode="numeric" value={form.rateLimit} onChange={(e) => setForm({ ...form, rateLimit: e.target.value.replace(/\D/g, "") })} />
              <span className="text-muted">{t("istek / dakika / IP")}</span>
            </div>
          )}
        </div>
        <Toggle checked={form.headers} onChange={(v) => setForm({ ...form, headers: v })} label={t("Güvenlik başlıkları")} description={t("Clickjacking ve MIME türü tahminine karşı başlıklar eklenir, sunucu bilgisi gizlenir.")} />
        <div>
          <Toggle checked={form.authOn} onChange={(v) => setForm({ ...form, authOn: v })} label={t("Şifre koruması")} description={t("Siteyi açmak için kullanıcı adı ve şifre istenir. Test ortamları için kullanışlı.")} />
          {form.authOn && (
            <div className="mt-3 ml-12 grid grid-cols-1 max-w-md gap-3 sm:grid-cols-2">
              <Field label={t("Kullanıcı adı")}>
                <input className="input" value={form.authUser} onChange={(e) => setForm({ ...form, authUser: e.target.value })} />
              </Field>
              <Field label={t("Şifre")} hint={s.basicAuth ? t("Değiştirmek istemiyorsan boş bırak.") : t("En az 8 karakter.")}>
                <input className="input" type="password" autoComplete="new-password" value={form.authPass} onChange={(e) => setForm({ ...form, authPass: e.target.value })} />
              </Field>
            </div>
          )}
        </div>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label={t("Yalnız bu IP'lere izin ver")} hint={t("Boşsa herkes erişebilir. Satır başına bir IP veya CIDR (ör. 10.0.0.0/8).")}>
          <textarea className="input h-28 font-mono text-[13px]" value={form.allowIps} onChange={(e) => setForm({ ...form, allowIps: e.target.value })} />
        </Field>
        <Field label={t("Bu IP'leri engelle")} hint={t("Tüm uygulamalar için engellemek istersen Güvenlik sayfasını kullan.")}>
          <textarea className="input h-28 font-mono text-[13px]" value={form.denyIps} onChange={(e) => setForm({ ...form, denyIps: e.target.value })} />
        </Field>
      </div>
      <div className="flex justify-end">
        <Button type="submit" variant="primary" loading={save.isPending}>{t("Kaydet ve uygula")}</Button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------

function Settings({ app }: { app: App }) {
  const navigate = useNavigate();
  const [form, setForm] = useState({
    name: app.name,
    gitUrl: app.gitUrl ?? "",
    gitBranch: app.gitBranch,
    gitToken: "",
    buildType: app.buildType,
    framework: app.framework,
    buildOptions: app.buildOptions as Record<string, string | boolean>,
    dockerfilePath: app.dockerfilePath,
    buildContext: app.buildContext,
    image: app.image ?? "",
    composeFile: app.composeFile ?? "",
    composeService: app.composeService ?? "",
    port: String(app.port),
    command: app.command ?? "",
    autoDeploy: app.autoDeploy,
    hostAccess: app.hostAccess,
    webhookSigned: app.webhookSigned,
    cpuLimit: app.cpuLimit ? String(app.cpuLimit) : "",
    memoryLimit: app.memoryLimit ? String(app.memoryLimit) : "",
    httpCheck: app.httpCheck,
    uptimeEnabled: app.uptimeEnabled,
    kind: app.kind,
    replicas: String(app.replicas),
    previewsEnabled: app.previewsEnabled,
    buildServerId: app.buildServerId ? String(app.buildServerId) : "",
    extraServerIds: app.extraServerIds,
    healthPath: app.healthPath ?? "",
    volumes: app.volumes,
  });
  const isAdmin = useAuthStatus().data?.user?.role === "admin";
  const [confirm, setConfirm] = useState(false);
  const servers = useQuery({ queryKey: ["servers"], queryFn: () => api.get<{ servers: Server[] }>("/servers") });
  const save = useAction(
    () =>
      api.patch(`/apps/${app.id}`, {
        name: form.name,
        gitUrl: form.gitUrl || null,
        gitBranch: form.gitBranch,
        ...(form.gitToken ? { gitToken: form.gitToken } : {}),
        framework: form.framework,
        buildOptions: form.buildOptions,
        dockerfilePath: form.dockerfilePath,
        buildContext: form.buildContext,
        image: form.image || null,
        composeFile: form.composeFile || null,
        composeService: form.composeService || null,
        port: Number(form.port) || app.port,
        command: form.command || null,
        autoDeploy: form.autoDeploy,
        ...(isAdmin ? { hostAccess: form.hostAccess } : {}),
        webhookSigned: form.webhookSigned,
        cpuLimit: Number(form.cpuLimit) || null,
        memoryLimit: Number(form.memoryLimit) || null,
        httpCheck: form.httpCheck,
        uptimeEnabled: form.uptimeEnabled,
        ...(app.sourceType !== "compose" ? { kind: form.kind, replicas: Number(form.replicas) || 1 } : {}),
        ...(app.sourceType === "git" && !app.parentAppId ? { previewsEnabled: form.previewsEnabled } : {}),
        ...(app.sourceType === "git" || app.sourceType === "upload" ? { buildServerId: form.buildServerId ? Number(form.buildServerId) : null } : {}),
        ...(app.sourceType !== "compose" && !app.parentAppId ? { extraServerIds: form.extraServerIds } : {}),
        healthPath: form.healthPath.trim() || null,
        volumes: form.volumes.filter((v) => v.name && v.path),
      }),
    { success: t("Ayarlar kaydedildi"), invalidate: [["app", app.id]] },
  );
  const del = useAction(() => api.del(`/apps/${app.id}`), { success: t("Uygulama silindi"), onSuccess: () => navigate(`/projects/${app.projectId}`) });
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
        className="space-y-6"
      >
        <div className="panel space-y-4 p-5">
          <Field label={t("Ad")}>
            <input className="input" value={form.name} onChange={set("name")} />
          </Field>
          {(app.sourceType === "git" || app.sourceType === "compose") && (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_10rem]">
                <Field label={t("Repo adresi")}>
                  <input className="input" value={form.gitUrl} onChange={set("gitUrl")} />
                </Field>
                <Field label={t("Dal")}>
                  <input className="input" value={form.gitBranch} onChange={set("gitBranch")} />
                </Field>
              </div>
              <Field label={t("Erişim token'ı")} hint={app.hasGitToken ? t("Kayıtlı bir token var. Değiştirmek için yenisini gir; repo adresini değiştirirsen kayıtlı token silinir.") : t("Yalnız özel repolar için.")}>
                <input className="input" type="password" autoComplete="off" value={form.gitToken} onChange={set("gitToken")} />
              </Field>
            </>
          )}
          {(app.sourceType === "git" || app.sourceType === "upload") && (
            <FrameworkSection
              app={app}
              framework={form.framework}
              opts={form.buildOptions}
              context={form.buildContext}
              onChange={(framework, buildOptions, port) => setForm({ ...form, framework, buildOptions, ...(port ? { port: String(port) } : {}) })}
              onContext={(v) => setForm({ ...form, buildContext: v })}
            />
          )}
          {app.sourceType === "image" && (
            <Field label={t("İmaj")}>
              <input className="input font-mono" value={form.image} onChange={set("image")} />
            </Field>
          )}
          {app.sourceType === "compose" && (
            <>
              {form.gitUrl ? (
                <Field label={t("Compose dosyasının yolu")}>
                  <input className="input font-mono text-[13px]" value={form.dockerfilePath} onChange={set("dockerfilePath")} />
                </Field>
              ) : (
                <Field label={t("docker-compose.yml")}>
                  <textarea className="input h-56 font-mono text-[13px]" value={form.composeFile} onChange={set("composeFile")} />
                </Field>
              )}
              <Field label={t("Alan adının yönleneceği servis")} hint={t("Compose dosyasındaki servis adı, ör. web.")}>
                <input className="input" value={form.composeService} onChange={set("composeService")} />
              </Field>
              <Toggle
                checked={form.hostAccess}
                disabled={!isAdmin}
                onChange={(v) => setForm({ ...form, hostAccess: v })}
                label={t("Sunucu erişimi")}
                description={t("privileged, cap_add, sunucu klasörü bağlama, network_mode: host gibi ayarlara izin verir. Bu ayarlar konteynere sunucuda root yetkisi verebilir; yalnız yönetici açabilir.")}
              />
            </>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[8rem_1fr]">
            <Field label={t("Port")}>
              <input className="input" inputMode="numeric" value={form.port} onChange={(e) => setForm({ ...form, port: e.target.value.replace(/\D/g, "") })} />
            </Field>
            {app.sourceType !== "compose" && (
              <Field label={t("Başlatma komutu")} hint={t("Boşsa imajın kendi komutu kullanılır.")}>
                <input className="input font-mono text-[13px]" value={form.command} onChange={set("command")} />
              </Field>
            )}
          </div>
          {app.sourceType !== "image" && <Toggle checked={form.autoDeploy} onChange={(v) => setForm({ ...form, autoDeploy: v })} label={t("Push'ta otomatik deploy")} description={t("Webhook çağrıldığında yeni sürüm otomatik yayınlanır.")} />}
          {(app.sourceType === "git" || app.sourceType === "upload") && (servers.data?.servers.filter((x) => x.status === "ready").length ?? 0) > 1 && (
            <Field label={t("Derleme sunucusu")} hint={t("Derleme başka bir sunucuda yapılır, hazır imaj bu sunucuya aktarılır; canlı uygulamalar derleme sırasında yavaşlamaz. Sunucular aynı işlemci mimarisinde olmalı.")}>
              <select className="input" value={form.buildServerId} onChange={(e) => setForm({ ...form, buildServerId: e.target.value })}>
                <option value="">{t("Uygulamanın kendi sunucusu")}</option>
                {servers.data!.servers.filter((x) => x.status === "ready" && x.id !== app.server.id).map((x) => (
                  <option key={x.id} value={x.id}>{x.name}</option>
                ))}
              </select>
            </Field>
          )}
          {app.sourceType !== "compose" && !app.parentAppId && (servers.data?.servers.filter((x) => x.status === "ready").length ?? 0) > 1 && (
            <Field
              label={t("Ek sunucular (yük dağıtımı)")}
              hint={t("Uygulama seçilen sunucularda da çalışır; ziyaretçiler bu sunucuya gelir ve istekler tüm kopyalara dağıtılır, çöken sunucu devre dışı kalır. Sunucular arası trafik şifrelidir. Kalıcı klasörlü uygulamalar dağıtılamaz; ek sunucular panelin iç veritabanlarına ulaşamaz. Sonraki deploy'da uygulanır.")}
            >
              <div className="flex flex-wrap gap-x-5 gap-y-2 pt-1">
                {servers.data!.servers.filter((x) => x.status === "ready" && x.id !== app.server.id).map((x) => (
                  <label key={x.id} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={form.extraServerIds.includes(x.id)}
                      onChange={(e) => setForm({ ...form, extraServerIds: e.target.checked ? [...form.extraServerIds, x.id] : form.extraServerIds.filter((id) => id !== x.id) })}
                    />
                    {x.name}
                    {app.remoteReplicas.some((r) => r.serverId === x.id) && <span className="text-[12px] text-ok">● {t("çalışıyor")}</span>}
                  </label>
                ))}
              </div>
            </Field>
          )}
          {app.sourceType === "git" && !app.parentAppId && (
            <Toggle
              checked={form.previewsEnabled}
              onChange={(v) => setForm({ ...form, previewsEnabled: v })}
              label={t("Pull request önizlemeleri")}
              description={t("Her PR için ayrı bir adreste önizleme açılır, yeni commit'lerde güncellenir, PR kapanınca silinir. Git sağlayıcının webhook ayarında \"Pull requests\" olaylarını da seç. Fork'tan gelen PR'lar güvenlik nedeniyle deploy edilmez. Önizlemeler üretim ortam değişkenlerini almaz; \"Ortam değişkenleri\" sekmesindeki ayrı önizleme listesi kullanılır.")}
            />
          )}
          {app.sourceType !== "image" && (
            <Toggle checked={form.webhookSigned} onChange={(v) => setForm({ ...form, webhookSigned: v })} label={t("Webhook imzası zorunlu")} description={t("Yalnız gizli anahtarla imzalanmış istekler deploy başlatır; webhook adresi sızsa bile başkası deploy tetikleyemez.")} />
          )}
          {app.sourceType !== "compose" && (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_9rem]">
                <Field label={t("Uygulama türü")} hint={t("Arka plan işçisi: web sunucusu olmayan, kuyruk/iş işleyen süreç (ör. Celery, Sidekiq, queue:work). Alan adı ve HTTP kontrolü kullanılmaz.")}>
                  <select className="input" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as App["kind"] })}>
                    <option value="web">{t("Web uygulaması")}</option>
                    <option value="worker">{t("Arka plan işçisi")}</option>
                  </select>
                </Field>
                <Field label={t("Kopya sayısı")} hint={t("1-10. Trafik kopyalara dağıtılır; bir sonraki deploy'da geçerli olur.")}>
                  <input className="input" inputMode="numeric" value={form.replicas} onChange={(e) => setForm({ ...form, replicas: e.target.value.replace(/\D/g, "").slice(0, 2) })} />
                </Field>
              </div>
              <Toggle checked={form.uptimeEnabled} onChange={(v) => setForm({ ...form, uptimeEnabled: v })} label={t("Erişilebilirlik izleme")} description={t("Site dakikada bir dışarıdan denenir; art arda iki denemede yanıt vermezse bildirim kanallarına \"site çöktü\", düzelince \"yeniden çalışıyor\" bildirimi gider.")} />
              <Toggle checked={form.httpCheck} onChange={(v) => setForm({ ...form, httpCheck: v })} label={t("Deploy'da HTTP kontrolü")} description={t("Yeni sürüme trafik geçmeden önce alan adıyla istek atılır; 400 veya 5xx dönerse eski sürüm yayında kalır ve Deploy Doktoru sebebi gösterir.")} />
              {form.httpCheck && (
                <Field label={t("Sağlık kontrolü yolu")} hint={t("Boşsa / kullanılır ve 404 de kabul edilir. Verilirse 2xx/3xx dönmeli, ör. /health.")}>
                  <input className="input font-mono text-[13px]" placeholder="/" value={form.healthPath} onChange={set("healthPath")} />
                </Field>
              )}
            </>
          )}
          {app.sourceType !== "compose" && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label={t("Bellek sınırı (MB)")} hint={t("Boşsa sınırsız. Aşılırsa uygulama yeniden başlatılır, sunucunun geri kalanı etkilenmez.")}>
                <input className="input" inputMode="numeric" placeholder="1024" value={form.memoryLimit} onChange={(e) => setForm({ ...form, memoryLimit: e.target.value.replace(/\D/g, "") })} />
              </Field>
              <Field label={t("CPU sınırı (çekirdek)")} hint={t("Boşsa sınırsız. Ör. 0.5 yarım çekirdek. Bir sonraki deploy'da geçerli olur.")}>
                <input className="input" inputMode="decimal" placeholder="1" value={form.cpuLimit} onChange={(e) => setForm({ ...form, cpuLimit: e.target.value.replace(/[^\d.]/g, "") })} />
              </Field>
            </div>
          )}
        </div>

        {app.sourceType !== "compose" && (
          <Section title={t("Kalıcı depolama")} description={t("Deploylar arasında silinmemesi gereken klasörler (yüklenen dosyalar, SQLite veritabanı...).")}>
            <div className="space-y-2">
              {form.volumes.map((v, i) => (
                <div key={i} className="flex gap-2">
                  <input className="input" placeholder={t("ad (ör. uploads)")} value={v.name} onChange={(e) => setForm({ ...form, volumes: form.volumes.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />
                  <input className="input font-mono text-[13px]" placeholder="/app/uploads" value={v.path} onChange={(e) => setForm({ ...form, volumes: form.volumes.map((x, j) => (j === i ? { ...x, path: e.target.value } : x)) })} />
                  <Button type="button" variant="ghost" aria-label={t("Kaldır")} onClick={() => setForm({ ...form, volumes: form.volumes.filter((_, j) => j !== i) })}>
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              ))}
              <Button type="button" size="sm" variant="ghost" onClick={() => setForm({ ...form, volumes: [...form.volumes, { name: "", path: "" }] })}>
                <Plus className="size-4" /> {t("Klasör ekle")}
              </Button>
            </div>
          </Section>
        )}
        <div className="flex justify-end">
          <Button type="submit" variant="primary" loading={save.isPending}>{t("Kaydet")}</Button>
        </div>
      </form>

      {app.sourceType !== "compose" && !app.parentAppId && <SourceChange app={app} />}

      {!app.secretsHidden && app.parentAppId === null && <CloneApp app={app} />}
      <Section title={t("Uygulamayı sil")} description={t("Konteynerler, imajlar ve alan adı bağlantıları silinir. Kalıcı depolama klasörleri sunucuda kalır.")}>
        <Button variant="danger" onClick={() => setConfirm(true)}>{t("Uygulamayı sil")}</Button>
      </Section>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title={t("Uygulama silinsin mi?")}
        description={t("Bu işlem geri alınamaz. Uygulama yayından kalkar.")}
        typeToConfirm={app.name}
        confirmLabel={t("Sil")}
        loading={del.isPending}
        onConfirm={() => del.mutate()}
      />
    </>
  );
}

/** Kaynak türünü değiştirir (ör. yüklenen dosyalar → git). Ortam değişkenleri, alan adları ve volume'ler kalır. */
function SourceChange({ app }: { app: App }) {
  const [, setParams] = useSearchParams();
  const kinds = (["git", "upload", "image"] as const).filter((k) => k !== app.sourceType);
  const [kind, setKind] = useState<"git" | "upload" | "image">(kinds[0]!);
  const [form, setForm] = useState({ gitUrl: "", gitBranch: "main", gitToken: "", image: "" });
  const [uploadId, setUploadId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const upload = useAction((blob: Blob) => uploadZip<{ uploadId: string }>("/uploads", blob), { onSuccess: (r) => setUploadId(r.uploadId) });
  const change = useAction(
    async () => {
      await api.put(`/apps/${app.id}/source`, {
        sourceType: kind,
        ...(kind === "git" ? { gitUrl: form.gitUrl, gitBranch: form.gitBranch || "main", ...(form.gitToken ? { gitToken: form.gitToken } : {}) } : {}),
        ...(kind === "image" ? { image: form.image } : {}),
        ...(kind === "upload" && uploadId ? { uploadId } : {}),
      });
      return api.post<{ deploymentId: number }>(`/apps/${app.id}/deploy`, {});
    },
    {
      success: t("Kaynak değişti, deploy başladı"),
      invalidate: [["app", app.id]],
      onSuccess: (r) => {
        setConfirm(false);
        setParams({ tab: "deployments", d: String(r.deploymentId) }, { replace: true });
      },
    },
  );
  const label = { git: t("Git deposu"), upload: t("Yüklenen dosyalar"), image: t("Docker imajı") };
  const ready = kind === "git" ? /^https:\/\/\S+$/.test(form.gitUrl.trim()) : kind === "image" ? Boolean(form.image.trim()) : Boolean(uploadId);
  return (
    <Section
      title={t("Kaynağı değiştir")}
      description={t("Şu an: {kind}. Ortam değişkenleri, alan adları, kalıcı klasörler ve güvenlik ayarları aynen kalır; site, yeni kaynaktan deploy başarılı olana kadar eski hâliyle çalışmaya devam eder.", { kind: label[app.sourceType as keyof typeof label] })}
    >
      <div className="panel space-y-4 p-5">
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t("Yeni kaynak")}>
          {kinds.map((k) => (
            <Button key={k} type="button" size="sm" variant={kind === k ? "primary" : "ghost"} aria-pressed={kind === k} onClick={() => setKind(k)}>
              {label[k]}
            </Button>
          ))}
        </div>
        {kind === "git" && (
          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_10rem]">
              <Field label={t("Repo adresi")}>
                <input className="input" placeholder="https://github.com/kullanici/repo" value={form.gitUrl} onChange={(e) => setForm({ ...form, gitUrl: e.target.value })} />
              </Field>
              <Field label={t("Dal")}>
                <input className="input" value={form.gitBranch} onChange={(e) => setForm({ ...form, gitBranch: e.target.value })} />
              </Field>
            </div>
            <Field label={t("Erişim token'ı")} hint={t("Yalnız özel repolar için.")}>
              <input className="input" type="password" autoComplete="off" value={form.gitToken} onChange={(e) => setForm({ ...form, gitToken: e.target.value })} />
            </Field>
          </>
        )}
        {kind === "image" && (
          <Field label={t("İmaj")}>
            <input className="input font-mono" placeholder="nginx:1.27" value={form.image} onChange={(e) => setForm({ ...form, image: e.target.value })} />
          </Field>
        )}
        {kind === "upload" &&
          (uploadId ? (
            <Notice tone="info" title={t("Dosyalar hazır. Kaynağı değiştirince bunlardan deploy edilir.")} />
          ) : (
            <DropZone busy={upload.isPending} onReady={(p) => upload.mutate(p.blob)} />
          ))}
        <div className="flex justify-end">
          <Button type="button" variant="primary" disabled={!ready} onClick={() => setConfirm(true)}>{t("Kaynağı değiştir ve deploy et")}</Button>
        </div>
      </div>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        destructive={false}
        title={t("Kaynak değiştirilsin mi?")}
        description={t("{from} → {to}. Hemen yeni bir deploy başlar; başarısız olursa site eski hâliyle çalışmaya devam eder.", { from: label[app.sourceType as keyof typeof label], to: label[kind] })}
        confirmLabel={t("Değiştir")}
        loading={change.isPending}
        onConfirm={() => change.mutate()}
      />
    </Section>
  );
}

function UploadNewVersion({ app, first }: { app: App; first?: boolean }) {
  const [, setParams] = useSearchParams();
  const up = useAction((blob: Blob) => uploadZip<{ deploymentId: number }>(`/apps/${app.id}/upload`, blob), {
    success: t("Dosyalar yüklendi, deploy başladı"),
    invalidate: [["app", app.id]],
    onSuccess: (r) => setParams({ tab: "deployments", d: String(r.deploymentId) }, { replace: true }),
  });
  return (
    <Section title={first ? t("Proje dosyalarını yükle") : t("Yeni sürüm yükle")} description={t("Klasörü veya zip'i bırakınca yüklenir ve hemen deploy edilir.")}>
      <DropZone busy={up.isPending} onReady={(p) => up.mutate(p.blob)} />
    </Section>
  );
}

/** Framework seçimi, ayarları ve repo yeniden algılama. */
function FrameworkSection(props: {
  app: App;
  framework: string;
  opts: Record<string, string | boolean>;
  context: string;
  onChange: (framework: string, opts: Record<string, string | boolean>, port?: number) => void;
  onContext: (v: string) => void;
}) {
  const frameworks = useFrameworks();
  const [picking, setPicking] = useState(false);
  const [detect, setDetect] = useState<DetectResult | null>(null);
  const fw = frameworkById(frameworks.data?.frameworks, props.framework);
  const analyze = useAction(() => api.post<DetectResult>("/frameworks/detect", { appId: props.app.id }), {
    onSuccess: (d) => {
      setDetect(d);
      setPicking(true);
    },
  });
  return (
    <div className="space-y-4 rounded-md border border-line p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          {props.framework !== "auto" && <FrameworkLogo id={props.framework} className="size-6" />}
          <div>
            <div className="text-[14px] font-medium">{fw?.name ?? props.framework}</div>
            <div className="text-[13px] text-muted">{fw?.description}</div>
          </div>
        </div>
        <div className="flex gap-2">
          {props.app.sourceType === "git" && (
            <Button type="button" size="sm" variant="ghost" onClick={() => analyze.mutate()} loading={analyze.isPending}>{t("Repoyu yeniden incele")}</Button>
          )}
          <Button type="button" size="sm" onClick={() => setPicking(!picking)}>{picking ? t("Kapat") : t("Değiştir")}</Button>
        </div>
      </div>
      {picking && (
        <FrameworkPicker
          value={props.framework}
          detected={detect?.matches}
          onChange={(id) => {
            const f = frameworkById(frameworks.data?.frameworks, id);
            const match = detect?.matches.find((m) => m.id === id);
            props.onChange(id, match?.options ?? {}, f && id !== "auto" && id !== "dockerfile" ? f.defaultPort : undefined);
            setPicking(false);
          }}
        />
      )}
      {fw && <FrameworkSteps fw={fw} />}
      {fw && fw.fields.length > 0 && <FrameworkFields fw={fw} values={props.opts} onChange={(v) => props.onChange(props.framework, v)} />}
      {props.app.sourceType === "git" && (
        <Field label={t("Proje klasörü")} hint={t("Monorepo'da derlenecek alt klasör.")}>
          <input className="input max-w-sm font-mono text-[13px]" value={props.context} onChange={(e) => props.onContext(e.target.value || ".")} />
        </Field>
      )}
    </div>
  );
}

/** Uygulamanın ayarlarını yeni bir uygulamaya kopyalar (ör. canlının yanına deneme ortamı). */
function CloneApp({ app }: { app: App }) {
  const navigate = useNavigate();
  const [name, setName] = useState(`${app.name} kopya`);
  const clone = useAction(() => api.post<{ app: App }>(`/apps/${app.id}/clone`, { name }), {
    success: t("Kopya oluşturuldu. Yayına almak için deploy et."),
    onSuccess: (r) => navigate(`/apps/${r.app.id}`),
  });
  return (
    <Section
      title={t("Uygulamayı kopyala")}
      description={t("Kaynak, derleme ayarları, ortam değişkenleri, güvenlik ayarları ve zamanlanmış görevler yeni bir uygulamaya kopyalanır. Alan adları, kalıcı klasörlerin içeriği ve webhook anahtarları kopyalanmaz; kopya sen deploy edene kadar çalışmaz.")}
    >
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          clone.mutate();
        }}
      >
        <Field label={t("Kopyanın adı")}>
          <input className="input w-64" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required />
        </Field>
        <Button type="submit" loading={clone.isPending} disabled={!name.trim()}>{t("Kopyala")}</Button>
      </form>
    </Section>
  );
}
