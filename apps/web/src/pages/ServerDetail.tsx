import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { LogViewer } from "@/components/LogViewer";
import { ResourceChart } from "@/components/ResourceChart";
import { ServerMeters } from "@/components/ServerMeters";
import { Pagination, usePaged } from "@/components/Pagination";
import { Button, ConfirmDialog, CopyField, Dialog, Field, Notice, PageHeader, PageLoading, Section, StatusBadge, Tabs, useAction } from "@/components/ui";
import { api, type Container, type DockerInfo, type Server, type ServerStats } from "@/lib/api";
import { formatBytes, formatUptime } from "@/lib/format";
import { t } from "@/lib/i18n";

type Tab = "overview" | "setup" | "containers" | "settings";

export function ServerDetailPage() {
  const id = Number(useParams().id);
  const [params, setParams] = useSearchParams();
  const tab = (params.get("tab") as Tab) || (params.get("new") ? "setup" : "overview");
  const setTab = (t: Tab) => setParams({ tab: t }, { replace: true });
  const { data } = useQuery({ queryKey: ["server", id], queryFn: () => api.get<{ server: Server; setupLog: string }>(`/servers/${id}`), refetchInterval: (q) => (q.state.data?.server.setupRunning ? 2000 : 10_000) });
  if (!data) return <PageLoading />;
  const s = data.server;

  return (
    <>
      <PageHeader
        back={{ to: "/servers", label: t("Sunucular") }}
        title={s.name}
        description={
          <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
            <StatusBadge status={s.status} />
            <span>{s.kind === "local" ? t("Panelin çalıştığı sunucu") : `${s.username}@${s.host}:${s.port}`}</span>
            {s.publicIp && <span>IP {s.publicIp}</span>}
          </span>
        }
      />
      {s.status === "error" && s.statusDetail && (
        <div className="mb-6">
          <Notice tone="danger" title={t("Kurulum tamamlanamadı")}>{s.statusDetail}</Notice>
        </div>
      )}
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "overview", label: t("Durum") },
          { id: "setup", label: t("Kurulum") },
          { id: "containers", label: t("Konteynerler") },
          { id: "settings", label: t("Ayarlar") },
        ]}
      />
      {tab === "overview" && <Overview server={s} />}
      {tab === "setup" && <Setup server={s} />}
      {tab === "containers" && <Containers server={s} />}
      {tab === "settings" && <Settings server={s} />}
    </>
  );
}

function Overview({ server }: { server: Server }) {
  const { data, error } = useQuery({
    queryKey: ["server", server.id, "stats"],
    queryFn: () => api.get<{ stats: (ServerStats & { history?: ServerStats["history"] }) | null; statsError: string | null; docker: DockerInfo }>(`/servers/${server.id}/stats`),
    refetchInterval: 4000,
    enabled: server.status === "ready" || server.kind === "local",
  });
  const [history, setHistory] = useState<{ t: number; cpu: number; mem: number }[]>([]);
  // Uzak sunucuların geçmişi tarayıcıda biriktirilir (yerel sunucu geçmişi sunucudan gelir).
  useEffect(() => {
    const st = data?.stats;
    if (!st || st.history) return;
    const mem = (st.memory.used / st.memory.total) * 100;
    setHistory((h) => [...h.slice(-59), { t: Date.now(), cpu: st.cpu.usage, mem: Math.round(mem * 10) / 10 }]);
  }, [data]);

  if (server.status !== "ready" && server.kind !== "local")
    return <Notice tone="info" title={t("Sunucu henüz hazır değil")}>{t("Kurulum sekmesinden SSH anahtarını ekleyip kurulumu başlat.")}</Notice>;
  if (error) return <Notice tone="danger" title={t("Sunucuya ulaşılamadı")}>{error.message}</Notice>;
  if (!data) return <PageLoading />;
  if (!data.stats) return <Notice tone="danger" title={t("Sunucu bilgileri okunamadı")}>{data.statsError}</Notice>;

  const st = data.stats;
  return (
    <>
      <section className="panel">
        <div className="border-b border-line px-5 py-4">
          <ServerMeters stats={st} />
        </div>
        <div className="px-5 pt-4 pb-5">
          <ResourceChart history={st.history ?? history} />
        </div>
      </section>
      <dl className="mt-6 grid grid-cols-1 gap-x-8 gap-y-3 text-[14px] sm:grid-cols-2">
        <Info label={t("İşletim sistemi")} value={st.platform} />
        <Info label={t("Çalışma süresi")} value={formatUptime(st.uptime)} />
        <Info label={t("İşlemci")} value={[st.cpu.model && st.cpu.model !== "Bilinmiyor" ? st.cpu.model : null, t("{n} çekirdek", { n: st.cpu.cores })].filter(Boolean).join(", ")} />
        <Info label={t("Yük ortalaması")} value={st.cpu.load.map((n) => n.toFixed(2)).join("  ")} />
        <Info label={t("Docker")} value={data.docker.available ? t("{v}, {r}/{n} konteyner çalışıyor", { v: data.docker.version, r: data.docker.containers.running, n: data.docker.containers.total }) : t("Ulaşılamıyor: {e}", { e: data.docker.error })} />
      </dl>
      {server.kind === "ssh" && <Hardening server={server} />}
    </>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4 border-b border-line pb-3">
      <dt className="shrink-0 text-muted">{label}</dt>
      <dd className="min-w-0 text-right break-words">{value}</dd>
    </div>
  );
}

function Hardening({ server }: { server: Server }) {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ["server", server.id, "security"],
    queryFn: () => api.get<{ security: { firewall: boolean; fail2ban: boolean; sshBanned: number; passwordAuth: boolean; rootLogin: string } | null; error?: string }>(`/servers/${server.id}/security`),
  });
  const harden = useAction(() => api.post(`/servers/${server.id}/harden`), {
    success: t("Sıkılaştırma başladı. Çıktıyı Kurulum sekmesinde görebilirsin."),
    onSuccess: () => setTimeout(() => qc.invalidateQueries({ queryKey: ["server", server.id, "security"] }), 60_000),
  });
  const sec = data?.security;
  const rows = sec
    ? [
        { ok: sec.firewall, label: t("Güvenlik duvarı (UFW)"), text: sec.firewall ? t("Açık; yalnız SSH, 80 ve 443 izinli") : t("Kapalı; tüm portlar dışarıya açık olabilir") },
        { ok: sec.fail2ban, label: t("SSH kaba kuvvet koruması (fail2ban)"), text: sec.fail2ban ? t("Çalışıyor, şu an {n} IP banlı", { n: sec.sshBanned }) : t("Çalışmıyor") },
        { ok: !sec.passwordAuth, label: t("SSH şifreyle giriş"), text: sec.passwordAuth ? t("Açık. Yalnız anahtarla giriş daha güvenli.") : t("Kapalı, yalnız anahtarla giriş") },
      ]
    : [];
  return (
    <Section
      title={t("Sunucu güvenliği")}
      description={t("Uygulamalara gelen saldırılar Caddy'de, sunucuya gelenler güvenlik duvarı ve fail2ban ile engellenir.")}
      actions={<Button onClick={() => harden.mutate()} loading={harden.isPending}>{t("Sıkılaştır")}</Button>}
    >
      {isLoading ? (
        <div className="panel h-28 animate-pulse" />
      ) : !sec ? (
        <Notice tone="warn" title={t("Güvenlik durumu okunamadı")}>{data?.error}</Notice>
      ) : (
        <div className="panel divide-y divide-line">
          {rows.map((r) => (
            <div key={r.label} className="flex items-start gap-3 px-5 py-3.5">
              <span className={`mt-1.5 size-2 shrink-0 rounded-full ${r.ok ? "bg-ok" : "bg-warn"}`} />
              <div>
                <div className="text-[14px] font-medium">{r.label}</div>
                <div className="text-[13px] text-muted">{r.text}</div>
              </div>
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

function Setup({ server }: { server: Server }) {
  const qc = useQueryClient();
  const [test, setTest] = useState<{ ok: boolean; output: string } | null>(null);
  const testConn = useAction(() => api.post<{ ok: boolean; output: string }>(`/servers/${server.id}/test`), { onSuccess: setTest });
  const setup = useAction(() => api.post(`/servers/${server.id}/setup`), { invalidate: [["server", server.id]] });
  const installCmd = server.sshKey
    ? `mkdir -p ~/.ssh && echo '${server.sshKey.publicKey}' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys`
    : "";

  return (
    <div className="space-y-8">
      {server.kind === "ssh" && server.sshKey && (
        <ol className="space-y-6">
          <li>
            <h3 className="mb-1 font-medium">{t("1. SSH anahtarını sunucuya ekle")}</h3>
            <p className="mb-3 text-[14px] text-muted">{t("Sunucuna şu anki yöntemle bağlan ({user} kullanıcısıyla) ve bu komutu çalıştır:", { user: server.username })}</p>
            <CopyField value={installCmd} />
          </li>
          <li>
            <h3 className="mb-1 font-medium">{t("2. Bağlantıyı dene")}</h3>
            <p className="mb-3 text-[14px] text-muted">{t("Panel sunucuya bu anahtarla bağlanabiliyor mu kontrol eder.")}</p>
            <Button onClick={() => testConn.mutate()} loading={testConn.isPending}>{t("Bağlantıyı dene")}</Button>
            {test && (
              <pre className={`mt-3 rounded-md border px-4 py-3 font-mono text-[13px] whitespace-pre-wrap ${test.ok ? "border-ok/40 text-fg" : "border-danger/40 text-danger"}`}>{test.output}</pre>
            )}
          </li>
          <li>
            <h3 className="mb-1 font-medium">{t("3. Kurulumu başlat")}</h3>
            <p className="mb-3 text-[14px] text-muted">{t("Docker yoksa kurulur, ardından WAF ve hız sınırı modülleriyle Caddy hazırlanır. İlk kurulum 3-6 dakika sürebilir.")}</p>
          </li>
        </ol>
      )}
      {server.kind === "ssh" && <HostKey server={server} />}
      <div>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-medium">{t("Kurulum çıktısı")}</h3>
          <Button variant={server.status === "ready" ? "secondary" : "primary"} onClick={() => setup.mutate()} loading={setup.isPending || server.setupRunning} disabled={server.setupRunning}>
            {server.status === "ready" ? t("Kurulumu tekrar çalıştır") : t("Kurulumu başlat")}
          </Button>
        </div>
        <LogViewer url={`/api/servers/${server.id}/setup/stream`} height="h-80" emptyText={t("Kurulum henüz çalıştırılmadı.")} onDone={() => qc.invalidateQueries({ queryKey: ["server", server.id] })} />
      </div>
    </div>
  );
}

/** Panelin bu sunucu için kaydettiği SSH anahtarı; sunucu yeniden kurulduysa sıfırlanır. */
function HostKey({ server }: { server: Server }) {
  const reset = useAction(() => api.post(`/servers/${server.id}/reset-host-key`), { success: t("Sunucu anahtarı sıfırlandı; bir sonraki bağlantıda yenisi kaydedilecek."), invalidate: [["server", server.id]] });
  return (
    <div className="panel space-y-2 p-5">
      <h3 className="font-medium">{t("Sunucunun SSH anahtarı")}</h3>
      <p className="text-[14px] text-muted">
        {server.hostKeyFingerprint
          ? t("Panel bu sunucuya yalnız aşağıdaki anahtarla bağlanır; anahtar değişirse bağlantı reddedilir (araya girme saldırılarına karşı).")
          : t("Henüz kaydedilmedi; ilk bağlantıda sunucunun anahtarı kaydedilecek ve sonraki bağlantılarda doğrulanacak.")}
      </p>
      {server.hostKeyFingerprint && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <code className="font-mono text-[13px] break-all">{server.hostKeyFingerprint}</code>
          <Button size="sm" variant="ghost" onClick={() => reset.mutate()} loading={reset.isPending}>{t("Sunucu yeniden kuruldu, anahtarı sıfırla")}</Button>
        </div>
      )}
    </div>
  );
}

function Containers({ server }: { server: Server }) {
  const { data, error } = useQuery({ queryKey: ["server", server.id, "containers"], queryFn: () => api.get<{ containers: Container[] }>(`/servers/${server.id}/containers`), refetchInterval: 8000 });
  const [logsOf, setLogsOf] = useState<Container | null>(null);
  const act = useAction((v: { name: string; action: "start" | "stop" | "restart" }) => api.post(`/servers/${server.id}/containers/${encodeURIComponent(v.name)}/${v.action}`), {
    success: t("İşlem tamamlandı"),
    invalidate: [["server", server.id, "containers"]],
  });
  const { rows, pager } = usePaged(data?.containers ?? [], 15);
  if (error) return <Notice tone="danger" title={t("Konteynerler alınamadı")}>{error.message}</Notice>;
  if (!data) return <div className="panel h-40 animate-pulse" />;
  // Panelin kendisi ve Xudbin'in yönettiği konteynerler buradan başlatılıp durdurulmaz (kendi sayfaları var).
  const controllable = (c: Container) => !c.managed && !(server.kind === "local" && c.name === "xudbin");
  return (
    <>
      <DiskUsage server={server} />
      <div data-paged className="mt-6 scroll-mt-20">
        <div className="panel overflow-x-auto">
          <table className="w-full text-left text-[14px]">
            <thead className="border-b border-line text-[13px] text-muted">
              <tr>
                <th className="px-5 py-2.5 font-normal">{t("Ad")}</th>
                <th className="hidden px-5 py-2.5 font-normal md:table-cell">{t("İmaj")}</th>
                <th className="px-5 py-2.5 font-normal">{t("Durum")}</th>
                <th className="px-5 py-2.5 text-right font-normal">{t("İşlemler")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((c) => (
                <tr key={c.id}>
                  <td className="px-5 py-3">
                    <div className="font-medium">{c.name}</div>
                    <div className="text-[12px] text-faint">{c.managed ? t("Xudbin tarafından yönetiliyor") : t("Xudbin dışında oluşturulmuş")}</div>
                  </td>
                  <td className="hidden max-w-[16rem] truncate px-5 py-3 font-mono text-[13px] text-muted md:table-cell">{c.image}</td>
                  <td className="px-5 py-3">
                    <StatusBadge status={c.state} label={c.status} />
                  </td>
                  <td className="px-5 py-3">
                    <div className="flex justify-end gap-1.5">
                      <Button size="sm" variant="ghost" onClick={() => setLogsOf(c)}>{t("Loglar")}</Button>
                      {controllable(c) &&
                        (c.state === "running" ? (
                          <>
                            <Button size="sm" variant="ghost" disabled={act.isPending} onClick={() => act.mutate({ name: c.name, action: "restart" })}>{t("Yeniden başlat")}</Button>
                            <Button size="sm" variant="ghost" disabled={act.isPending} onClick={() => act.mutate({ name: c.name, action: "stop" })}>{t("Durdur")}</Button>
                          </>
                        ) : (
                          <Button size="sm" variant="ghost" disabled={act.isPending} onClick={() => act.mutate({ name: c.name, action: "start" })}>{t("Başlat")}</Button>
                        ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Pagination {...pager} />
      </div>
      <Dialog open={logsOf !== null} onClose={() => setLogsOf(null)} title={logsOf?.name ?? ""} description={t("Son 300 satır")} wide>
        {logsOf && <ContainerLogs serverId={server.id} name={logsOf.name} />}
      </Dialog>
    </>
  );
}

function ContainerLogs({ serverId, name }: { serverId: number; name: string }) {
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ["server", serverId, "container-logs", name],
    queryFn: () => api.get<{ lines: string[] }>(`/servers/${serverId}/containers/${encodeURIComponent(name)}/logs?tail=300`),
  });
  if (error) return <Notice tone="danger" title={t("Loglar okunamadı")}>{error.message}</Notice>;
  return (
    <div>
      <div className="h-[24rem] overflow-auto rounded-[10px] border border-line bg-[#141315] px-4 py-3 font-mono text-[12.5px] leading-[1.6] text-[#d9d6d8]">
        {!data ? (
          <div className="text-[#8f8a8e]">{t("Yükleniyor...")}</div>
        ) : data.lines.length === 0 ? (
          <div className="text-[#8f8a8e]">{t("Henüz çıktı yok.")}</div>
        ) : (
          data.lines.map((l, i) => (
            <div key={i} className="break-all whitespace-pre-wrap">{l}</div>
          ))
        )}
      </div>
      <div className="mt-3 flex justify-end">
        <Button size="sm" onClick={() => refetch()} loading={isFetching}>{t("Yenile")}</Button>
      </div>
    </div>
  );
}

type Disk = {
  images: { count: number; bytes: number; danglingBytes: number };
  buildCache: { bytes: number; reclaimableBytes: number };
  volumes: { count: number; bytes: number };
  containers: { count: number; bytes: number };
};

/** Docker'ın diskte kapladığı yer ve elle temizlik (derleme önbelleği + sahipsiz imajlar). */
function DiskUsage({ server }: { server: Server }) {
  const { data, error } = useQuery({ queryKey: ["server", server.id, "disk"], queryFn: () => api.get<{ disk: Disk }>(`/servers/${server.id}/disk`), staleTime: 60_000 });
  const prune = useAction(() => api.post<{ reclaimed: number }>(`/servers/${server.id}/prune`, { buildCache: true, danglingImages: true }), {
    success: (r) => t("{size} yer açıldı", { size: formatBytes(r.reclaimed) }),
    invalidate: [["server", server.id, "disk"]],
  });
  if (error) return <Notice tone="warn" title={t("Disk kullanımı okunamadı")}>{error.message}</Notice>;
  if (!data) return <div className="panel h-24 animate-pulse" />;
  const d = data.disk;
  const reclaimable = d.buildCache.reclaimableBytes + d.images.danglingBytes;
  const rows: [string, string, string][] = [
    [t("İmajlar"), formatBytes(d.images.bytes), t("{n} imaj", { n: d.images.count })],
    [t("Derleme önbelleği"), formatBytes(d.buildCache.bytes), t("{size} temizlenebilir", { size: formatBytes(d.buildCache.reclaimableBytes) })],
    [t("Kalıcı klasörler"), formatBytes(d.volumes.bytes), t("{n} volume", { n: d.volumes.count })],
    [t("Konteynerler"), formatBytes(d.containers.bytes), t("{n} konteyner", { n: d.containers.count })],
  ];
  return (
    <div className="panel px-5 py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-[15px] font-medium">{t("Docker disk kullanımı")}</div>
          <div className="mt-0.5 text-[13px] text-muted">{t("Temizlik yalnız derleme önbelleğini ve sahipsiz imajları siler; uygulamalara, geri dönüş imajlarına ve kalıcı klasörlere dokunmaz.")}</div>
        </div>
        <Button onClick={() => prune.mutate()} loading={prune.isPending} disabled={reclaimable === 0}>
          {reclaimable > 0 ? t("{size} temizle", { size: formatBytes(reclaimable) }) : t("Temizlenecek bir şey yok")}
        </Button>
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 md:grid-cols-4">
        {rows.map(([label, value, note]) => (
          <div key={label}>
            <dt className="text-[13px] text-muted">{label}</dt>
            <dd className="text-[16px] font-medium">{value}</dd>
            <dd className="text-[12px] text-faint">{note}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function Settings({ server }: { server: Server }) {
  const navigate = useNavigate();
  const [form, setForm] = useState({
    name: server.name,
    host: server.host ?? "",
    port: String(server.port),
    username: server.username,
    publicIp: server.publicIp ?? "",
    httpsMode: server.httpsMode,
    acmeEmail: server.acmeEmail ?? "",
    appsDomain: server.appsDomain ?? "",
  });
  const [confirm, setConfirm] = useState(false);
  const [domainCheck, setDomainCheck] = useState<{ ok: boolean; message: string } | null>(null);
  const check = useAction(() => api.post<{ ok: boolean; message: string }>(`/servers/${server.id}/apps-domain/check`, { domain: form.appsDomain }), { onSuccess: setDomainCheck });
  const save = useAction(
    () =>
      api.patch(`/servers/${server.id}`, {
        name: form.name,
        publicIp: form.publicIp,
        httpsMode: form.httpsMode,
        acmeEmail: form.acmeEmail,
        appsDomain: form.appsDomain,
        ...(server.kind === "ssh" ? { host: form.host, port: Number(form.port), username: form.username } : {}),
      }),
    { success: t("Sunucu ayarları kaydedildi"), invalidate: [["server", server.id], ["servers"]] },
  );
  const del = useAction(() => api.del(`/servers/${server.id}`), {
    success: t("Sunucu kaldırıldı"),
    invalidate: [["servers"]],
    onSuccess: () => navigate("/servers"),
  });

  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
        className="panel space-y-4 p-5"
      >
        <Field label={t("Ad")}>
          <input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </Field>
        {server.kind === "ssh" && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_6rem_10rem]">
            <Field label={t("Adres")}>
              <input className="input" value={form.host} onChange={(e) => setForm({ ...form, host: e.target.value })} />
            </Field>
            <Field label={t("Port")}>
              <input className="input" value={form.port} onChange={(e) => setForm({ ...form, port: e.target.value.replace(/\D/g, "") })} />
            </Field>
            <Field label={t("Kullanıcı")}>
              <input className="input" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />
            </Field>
          </div>
        )}
        <Field label={t("Dış IP adresi")} hint={t("Otomatik alan adları (uygulama.1-2-3-4.sslip.io) bu IP ile üretilir.")}>
          <input className="input" value={form.publicIp} onChange={(e) => setForm({ ...form, publicIp: e.target.value.trim() })} placeholder="203.0.113.10" />
        </Field>
        <Field label={t("HTTPS")}>
          <select className="input" value={form.httpsMode} onChange={(e) => setForm({ ...form, httpsMode: e.target.value as Server["httpsMode"] })}>
            <option value="auto">{t("Let's Encrypt ile otomatik (önerilen)")}</option>
            <option value="internal">{t("Kendi imzalı sertifika (iç ağ, test)")}</option>
            <option value="off">{t("Kapalı, yalnız HTTP")}</option>
          </select>
        </Field>
        {form.httpsMode === "auto" && (
          <Field label={t("Sertifika e-postası")} hint={t("İsteğe bağlı. Let's Encrypt sertifika sorunlarında buraya yazar.")}>
            <input className="input" type="email" value={form.acmeEmail} onChange={(e) => setForm({ ...form, acmeEmail: e.target.value })} />
          </Field>
        )}
        <Field
          label={t("Otomatik adresler için kendi alan adın (isteğe bağlı)")}
          hint={t("Örneğin apps.ornek.com verirsen yeni uygulamalar uygulama.apps.ornek.com adresini alır (sslip.io yerine). DNS'te *.apps.ornek.com için sunucunun IP'sine bir wildcard A kaydı gerekir. Mevcut adresler değişmez.")}
        >
          <div className="flex gap-2">
            <input className="input" value={form.appsDomain} onChange={(e) => (setForm({ ...form, appsDomain: e.target.value.trim().toLowerCase() }), setDomainCheck(null))} placeholder="apps.ornek.com" />
            <Button type="button" onClick={() => check.mutate()} loading={check.isPending} disabled={!form.appsDomain}>{t("Dene")}</Button>
          </div>
          {domainCheck && <p className={`mt-1.5 text-[13px] ${domainCheck.ok ? "text-ok" : "text-warn"}`}>{domainCheck.message}</p>}
        </Field>
        <div className="flex justify-end">
          <Button type="submit" variant="primary" loading={save.isPending}>{t("Kaydet")}</Button>
        </div>
      </form>

      <Tunnel server={server} />

      {server.kind === "ssh" && (
        <Section title={t("Sunucuyu kaldır")} description={t("Sunucu panelden kaldırılır; sunucudaki konteynerler ve veriler silinmez.")}>
          <Button variant="danger" onClick={() => setConfirm(true)}>{t("Sunucuyu kaldır")}</Button>
          <ConfirmDialog
            open={confirm}
            onClose={() => setConfirm(false)}
            title={t("Sunucu kaldırılsın mı?")}
            description={t("Bu sunucudaki uygulamaları ve veritabanlarını önce silmen gerekir.")}
            confirmLabel={t("Kaldır")}
            loading={del.isPending}
            onConfirm={() => del.mutate()}
          />
        </Section>
      )}
    </>
  );
}

/** Cloudflare Tunnel: port açmadan (ev sunucusu, NAT arkası) siteleri Cloudflare üzerinden yayınla. */
function Tunnel({ server }: { server: Server }) {
  const status = useQuery({
    queryKey: ["server", server.id, "tunnel"],
    queryFn: () => api.get<{ enabled: boolean; running: boolean; connected?: boolean; logs: string[] }>(`/servers/${server.id}/tunnel`),
    refetchInterval: 10_000,
  });
  const [token, setToken] = useState("");
  const save = useAction((tunnelToken: string | null) => api.patch(`/servers/${server.id}`, { tunnelToken }), {
    success: t("Tunnel ayarı kaydedildi"),
    invalidate: [["server", server.id], ["server", server.id, "tunnel"]],
    onSuccess: () => setToken(""),
  });
  const s = status.data;
  return (
    <Section
      title={t("Cloudflare Tunnel")}
      description={t("Dış IP'si olmayan ya da port açamayan sunucular için. Cloudflare Zero Trust > Networks > Tunnels'tan bir tunnel oluştur, token'ı buraya yapıştır; sonra Cloudflare'de her alan adı için \"Public hostname\" ekleyip servis olarak http://xudbin-caddy:80 yaz. HTTPS'i Cloudflare sağlar; bu sunucuda HTTPS'i \"Kapalı\" yapman önerilir.")}
    >
      <div className="panel space-y-3 p-5">
        {s?.enabled && (
          <p className={`text-[14px] ${s.connected ? "text-ok" : s.running ? "text-warn" : "text-danger"}`}>
            {s.connected ? t("Tunnel Cloudflare'e bağlı.") : s.running ? t("Tunnel çalışıyor, bağlantı bekleniyor...") : t("Tunnel çalışmıyor.")}
          </p>
        )}
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (token) save.mutate(token);
          }}
        >
          <input className="input flex-1 font-mono text-[13px]" type="password" autoComplete="off" placeholder={s?.enabled ? t("Yeni token (değiştirmek için)") : "eyJhIjoi..."} value={token} onChange={(e) => setToken(e.target.value.trim())} />
          <Button type="submit" variant="primary" disabled={!token} loading={save.isPending}>{s?.enabled ? t("Token'ı değiştir") : t("Tunnel'ı aç")}</Button>
          {s?.enabled && <Button type="button" variant="ghost" onClick={() => save.mutate(null)}>{t("Kapat")}</Button>}
        </form>
        {s?.enabled && s.logs.length > 0 && (
          <details>
            <summary className="cursor-pointer text-[13px] text-muted">{t("Son loglar")}</summary>
            <pre className="mt-2 max-h-48 overflow-auto rounded-md bg-surface-2 p-3 font-mono text-[12px] whitespace-pre-wrap">{s.logs.join("\n")}</pre>
          </details>
        )}
      </div>
    </Section>
  );
}
