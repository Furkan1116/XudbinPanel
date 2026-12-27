import { isIPv4, isIPv6 } from "node:net";
import tarStream from "tar-stream";
import { incomingRelays, outgoingRelays } from "./remote-replicas.js";
import { config } from "../config.js";
import { db } from "../db.js";
import { getSettings } from "../lib/settings.js";
import { PANEL_ALLOW_EXEMPT_PREFIX } from "../lib/panel-access.js";
import {
  buildImage,
  containerState,
  pullImage,
  withTimeout,
  dockerFor,
  ensureNetwork,
  execIn,
  imageExists,
  putFile,
  type ServerRow,
} from "./docker.js";

export const CADDY_CONTAINER = "xudbin-caddy";
export const ACCESS_LOG = "/data/logs/access.log";
/** Caddy'nin kestiği isteklerin işareti; otomatik ban ve güvenlik olayları bunu okur. */
const BLOCK_HEADER = "X-Xudbin-Block";
/** Caddy'nin konteyner içinde panel için IP üzerinden dinlediği port; sunucudaki karşılığı config.panelIpPort. */
const PANEL_IP_LISTEN = 8443;
/** Caddy konteynerinin hangi IP portuyla oluşturulduğu; değişince konteyner yeniden oluşturulur. */
const IP_PORT_LABEL = "xudbin.panel-ip-port";

/**
 * Panelin IP ile açıldığı adres (CloudPanel gibi https://<ip>:8443). Yalnız panelin çalıştığı sunucuda,
 * HTTPS açıksa ve ayarlardan kapatılmadıysa. Sertifika Caddy'nin iç CA'sından: tarayıcı ilk girişte uyarı verir.
 */
export function panelIpHost(server: ServerRow | undefined): string | null {
  if (!server || server.kind !== "local" || server.https_mode === "off") return null;
  if (!config.panelIpPort || !getSettings().panelIpAccess) return null;
  const ip = server.public_ip?.trim() ?? "";
  return isIPv4(ip) || isIPv6(ip) ? ip : null;
}

export function panelIpUrl(server: ServerRow | undefined): string | null {
  const ip = panelIpHost(server);
  return ip ? `https://${isIPv6(ip) ? `[${ip}]` : ip}:${config.panelIpPort}` : null;
}

function caddyPortBindings(server: ServerRow): Record<string, { HostPort: string }[]> {
  const bindings: Record<string, { HostPort: string }[]> = {
    "80/tcp": [{ HostPort: "80" }],
    "443/tcp": [{ HostPort: "443" }],
    "443/udp": [{ HostPort: "443" }],
  };
  if (server.kind === "local" && config.panelIpPort) bindings[`${PANEL_IP_LISTEN}/tcp`] = [{ HostPort: String(config.panelIpPort) }];
  return bindings;
}

const CADDY_DOCKERFILE = `
FROM caddy:2.11-builder AS builder
RUN xcaddy build \\
    --with github.com/corazawaf/coraza-caddy/v2 \\
    --with github.com/mholt/caddy-ratelimit
FROM caddy:2.11-alpine
COPY --from=builder /usr/bin/caddy /usr/bin/caddy
RUN mkdir -p /data/logs
`;

export type AppSecurity = {
  waf: boolean;
  rateLimit: number | null; // IP başına dakikada istek
  basicAuth: { username: string; hash: string } | null;
  allowIps: string[];
  denyIps: string[];
  headers: boolean;
};

export const DEFAULT_SECURITY: AppSecurity = {
  waf: true,
  rateLimit: 600,
  basicAuth: null,
  allowIps: [],
  denyIps: [],
  headers: true,
};

export function parseSecurity(raw: string | null): AppSecurity {
  try {
    return { ...DEFAULT_SECURITY, ...(raw ? JSON.parse(raw) : {}) };
  } catch {
    return DEFAULT_SECURITY;
  }
}

/** Caddy imajı, ortak ağ ve Caddy konteyneri sunucuda yoksa oluşturur. */
export async function ensureCaddy(server: ServerRow, log: (line: string) => void = () => {}) {
  const docker = dockerFor(server);
  await ensureNetwork(docker);

  if (!(await imageExists(docker, config.caddyImage)) && config.caddyPrebuilt) {
    try {
      log(`Hazır Caddy imajı deneniyor: ${config.caddyPrebuilt}`);
      await withTimeout(pullImage(docker, config.caddyPrebuilt, () => {}), 180_000, "zaman aşımı");
      const [repo, tag] = config.caddyImage.split(":") as [string, string];
      await docker.getImage(config.caddyPrebuilt).tag({ repo, tag });
      log("Hazır Caddy imajı kullanılıyor.");
    } catch {
      log("Hazır imaj alınamadı.");
    }
  }
  if (!(await imageExists(docker, config.caddyImage)) && server.kind === "ssh") {
    await copyCaddyImageFromLocal(server, log).catch((err) => log(`İmaj kopyalanamadı (${(err as Error).message}), derlenecek.`));
  }
  if (!(await imageExists(docker, config.caddyImage))) {
    log("Caddy imajı derleniyor (WAF ve hız sınırı modülleriyle). İlk seferde birkaç dakika sürer...");
    const pack = tarStream.pack();
    pack.entry({ name: "Dockerfile" }, CADDY_DOCKERFILE);
    pack.finalize();
    // Go'nun "go: downloading ..." satırları yüzlerce olur; kurulum çıktısını boğmasın.
    await buildImage(docker, pack, { tag: config.caddyImage }, (l) => {
      if (!l.startsWith("go: ")) log(l);
    });
  }

  const wantIpPort = server.kind === "local" ? String(config.panelIpPort) : "0";
  const create = async (bindings: Record<string, { HostPort: string }[]>, ipPortLabel = wantIpPort) => {
    await docker.createContainer({
      name: CADDY_CONTAINER,
      Image: config.caddyImage,
      Cmd: ["caddy", "run", "--config", "/etc/caddy/caddy.json"],
      Labels: { "xudbin.managed": "true", "xudbin.role": "proxy", [IP_PORT_LABEL]: ipPortLabel },
      ExposedPorts: Object.fromEntries(Object.keys(bindings).map((k) => [k, {}])),
      HostConfig: {
        PortBindings: bindings,
        Binds: ["xudbin-caddy-data:/data", "xudbin-caddy-config:/config"],
        RestartPolicy: { Name: "unless-stopped" },
        NetworkMode: config.network,
        ExtraHosts: ["host.docker.internal:host-gateway"],
        // Sınırsız bırakılınca altı haftada 1,5 GB olmuştu.
        LogConfig: { Type: "json-file", Config: { "max-size": "10m", "max-file": "3" } },
      },
    });
    await putFile(docker, CADDY_CONTAINER, "/etc/caddy", "caddy.json", JSON.stringify(buildCaddyConfig(server), null, 2));
  };

  let state = await containerState(docker, CADDY_CONTAINER);
  // Panelin IP portu sonradan eklendi (1.3.2) ya da .env'de değişti: port bağlantısı ancak konteyner yeniden
  // oluşturulunca değişir. Sertifikalar xudbin-caddy-data biriminde kalır; siteler birkaç saniye kesilir.
  if (state.exists && server.kind === "local") {
    if (state.info?.Config.Labels?.[IP_PORT_LABEL] !== wantIpPort) {
      log(config.panelIpPort ? `Caddy konteyneri panelin IP portu (${config.panelIpPort}) için yeniden oluşturuluyor...` : "Caddy konteyneri IP portu kapatılarak yeniden oluşturuluyor...");
      await docker.getContainer(CADDY_CONTAINER).remove({ force: true });
      state = { ...state, exists: false, running: false };
    }
  }
  if (!state.exists) {
    log("Caddy konteyneri oluşturuluyor...");
    await create(caddyPortBindings(server));
  }
  if (!state.running) {
    log("Caddy başlatılıyor...");
    try {
      await docker.getContainer(CADDY_CONTAINER).start();
    } catch (err) {
      // IP portu sunucuda başka bir serviste (ör. CloudPanel 8443) ise siteler kapalı kalmasın: o port olmadan aç.
      if (server.kind !== "local" || !config.panelIpPort || state.exists) throw err;
      log(`Uyarı: ${config.panelIpPort} portu kullanılamadı (${(err as Error).message}); panel yalnız alan adıyla açılacak. Portu boşaltınca: xudbin restart`);
      await docker.getContainer(CADDY_CONTAINER).remove({ force: true });
      const { [`${PANEL_IP_LISTEN}/tcp`]: _ip, ...rest } = caddyPortBindings(server);
      // Etiket "0": panel bir sonraki açılışta portu yeniden dener.
      await create(rest, "0");
      await docker.getContainer(CADDY_CONTAINER).start();
    }
  }
}

/**
 * Panelin sunucusunda Caddy imajı varsa ve hedef sunucu aynı işlemci mimarisindeyse,
 * imajı derlemek yerine Docker API üzerinden aktarır (dakikalar yerine saniyeler).
 */
async function copyCaddyImageFromLocal(server: ServerRow, log: (line: string) => void) {
  const local = db.prepare("SELECT * FROM servers WHERE kind = 'local'").get() as ServerRow | undefined;
  if (!local) return;
  const src = dockerFor(local);
  if (!(await imageExists(src, config.caddyImage))) return;
  const dst = dockerFor(server);
  const [img, info] = await Promise.all([src.getImage(config.caddyImage).inspect(), dst.info()]);
  const norm = (a: string) => ({ x86_64: "amd64", aarch64: "arm64" })[a] ?? a;
  if (norm(img.Architecture) !== norm(info.Architecture as string)) {
    log(`Panel sunucusu ${norm(img.Architecture)}, bu sunucu ${norm(info.Architecture as string)}; Caddy imajı burada derlenecek.`);
    return;
  }
  log("Caddy imajı panel sunucusundan aktarılıyor...");
  const stream = await src.getImage(config.caddyImage).get();
  const res = await dst.loadImage(stream);
  await new Promise<void>((resolve, reject) => dst.modem.followProgress(res, (err) => (err ? reject(err) : resolve())));
  log("Caddy imajı aktarıldı.");
}

const pending = new Map<number, Promise<void>>();

/** Sunucunun Caddy yapılandırmasını yeniden üretip uygular. Aynı sunucu için çağrılar sıraya girer. */
/** Caddy'nin bu alan adı için sertifikası hazır mı (Let's Encrypt / ZeroSSL / iç CA). */
export async function certificateReady(server: ServerRow, host: string) {
  if (!/^[a-z0-9.-]+$/i.test(host)) return false;
  const res = await execIn(dockerFor(server), CADDY_CONTAINER, ["sh", "-c", `ls /data/caddy/certificates/*/${host}/${host}.crt >/dev/null 2>&1`], { timeoutMs: 10_000 }).catch(() => ({ exitCode: 1 }));
  return res.exitCode === 0;
}

export function applyCaddyConfig(server: ServerRow): Promise<void> {
  const prev = pending.get(server.id) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(() => doApply(server));
  pending.set(server.id, next);
  return next;
}

/** Caddy'nin yönetim adresi (localhost:2019) henüz dinlemiyor mu: konteyner yeni başlatıldığında birkaç saniye sürer. */
export function adminNotReady(output: string) {
  return /connect: connection refused|connection reset by peer/.test(output);
}

/**
 * Yeni başlatılan Caddy'ye ayar göndermek: yönetim adresi açılana kadar kısa aralıklarla yeniden denenir (en çok ~30 sn).
 * Eskiden ilk kurulumda Caddy açılmadan ayar gönderiliyor, "connection refused" ile kurulum hata durumunda kalıyor,
 * panel 502 veriyordu (2026-11-27, temiz kurulum denemesi).
 */
async function reloadWhenReady(docker: ReturnType<typeof dockerFor>, attempts = 15, delayMs = 2_000) {
  for (let i = 1; ; i++) {
    const res = await execIn(docker, CADDY_CONTAINER, ["caddy", "reload", "--config", "/etc/caddy/caddy.json", "--force"], {
      timeoutMs: 30_000,
    });
    if (res.exitCode === 0 || i >= attempts || !adminNotReady(`${res.stderr}\n${res.stdout}`)) return res;
    await new Promise((r) => setTimeout(r, delayMs));
  }
}

async function doApply(server: ServerRow) {
  const docker = dockerFor(server);
  const state = await containerState(docker, CADDY_CONTAINER);
  if (!state.exists) throw new Error("Bu sunucuda Caddy kurulu değil. Önce sunucu kurulumunu çalıştır.");
  const json = JSON.stringify(buildCaddyConfig(server), null, 2);
  // Geçersiz bir yapılandırma diskte kalırsa Caddy yeniden başlayınca hiç açılmaz; reload başarısızsa eskisi geri yazılır.
  const previous = state.running ? (await execIn(docker, CADDY_CONTAINER, ["cat", "/etc/caddy/caddy.json"], { timeoutMs: 10_000 }).catch(() => null)) : null;
  await putFile(docker, CADDY_CONTAINER, "/etc/caddy", "caddy.json", json);
  if (!state.running) {
    await docker.getContainer(CADDY_CONTAINER).start();
    return;
  }
  const res = await reloadWhenReady(docker);
  if (res.exitCode !== 0) {
    if (previous && previous.exitCode === 0 && previous.stdout.trim()) await putFile(docker, CADDY_CONTAINER, "/etc/caddy", "caddy.json", previous.stdout).catch(() => {});
    const msg = (res.stderr || res.stdout).split("\n").filter(Boolean).pop() ?? "bilinmeyen hata";
    throw new Error(`Caddy yapılandırması uygulanamadı: ${msg}`);
  }
}

// ---------------------------------------------------------------------------
// Yapılandırma üretimi
// ---------------------------------------------------------------------------

type Route = Record<string, unknown>;

type DomainRow = {
  host: string;
  https: number;
  app_id: number;
  app_slug: string;
  source_type: string;
  container: string | null;
  compose_service: string | null;
  port: number;
  security: string;
  status: string;
  kind: string;
  replica_containers: string;
  /** Yönlendirme hedefi (aynı uygulamanın yönlendirmeyen bir alan adı); yoksa null. */
  redirect_host: string | null;
  redirect_https: number | null;
};

/**
 * Next.js server action istisnası. Action'lar POST + Next-Action başlığıyla gelir; argümanlı action gövdesi
 * text/plain (CRS 920420 izinli türlerde değil) ya da `1_$ACTION_ID_...` alan adlı multipart (922130) olur.
 * Yalnız bu iki kural, yalnız Next-Action başlığı hex bir action kimliği taşıyan POST isteklerinde kaldırılır;
 * gövdenin geri kalan denetimi (SQLi, XSS...) sürer. CRS kurallarından önce yüklenmeli.
 */
const NEXT_ACTION_EXCEPTION = [
  'SecRule REQUEST_METHOD "@streq POST" "id:1000100,phase:1,pass,nolog,chain"',
  '  SecRule REQUEST_HEADERS:Next-Action "@rx ^[0-9a-fA-F]{8,64}$" "ctl:ruleRemoveById=920420,ctl:ruleRemoveById=922130"',
].join("\n");

const WAF_DIRECTIVES = [
  "Include @coraza.conf-recommended",
  "Include @crs-setup.conf.example",
  NEXT_ACTION_EXCEPTION,
  "Include @owasp_crs/*.conf",
  "SecRuleEngine On",
  "SecRequestBodyAccess On",
  "SecResponseBodyAccess Off",
  "SecAuditEngine Off",
].join("\n");

/** Caddy'nin çözdüğü gerçek istemci IP'si (güvenilir vekil yoksa doğrudan bağlanan adres). */
const CLIENT_IP = "{http.vars.client_ip}";
/** Panel ile Caddy arasında gerçek istemci IP'sini taşıyan başlık; lib/client-ip.ts aynı adı okur. */
export const CLIENT_IP_HEADER = "X-Xudbin-Client-Ip";

/**
 * Panel rotasının WAF'ı. Uygulamalarla aynı Coraza + OWASP CRS, paranoya düzeyi 1.
 * Panel API'si JSON gövde, uzun Compose dosyası ve ortam değişkeni taşır; CRS bunlara yanlış pozitif verir,
 * bu yüzden /api/ isteklerinde gövde denetimi kapalıdır (URL, sorgu, başlık ve çerezler yine denetlenir).
 * "detect" modunda kural eşleşir ama istek kesilmez; "block" modunda kesilir.
 */
export function panelWafDirectives(mode: "detect" | "block"): string {
  return [
    "Include @coraza.conf-recommended",
    "Include @crs-setup.conf.example",
    'SecAction "id:100001,phase:1,pass,nolog,setvar:tx.blocking_paranoia_level=1,setvar:tx.detection_paranoia_level=1"',
    'SecRule REQUEST_URI "@beginsWith /api/" "id:100002,phase:1,pass,nolog,ctl:requestBodyAccess=Off"',
    "Include @owasp_crs/*.conf",
    mode === "block" ? "SecRuleEngine On" : "SecRuleEngine DetectionOnly",
    "SecRequestBodyAccess On",
    "SecResponseBodyAccess Off",
    "SecAuditEngine Off",
  ].join("\n");
}

function blockedIpRanges(): string[] {
  const rows = db
    .prepare("SELECT ip FROM blocked_ips WHERE expires_at IS NULL OR expires_at > ?")
    .all(Date.now()) as { ip: string }[];
  return rows.map((r) => r.ip);
}

function blockRoute(ranges: string[], reason: string): Route {
  return {
    // client_ip: Cloudflare Tunnel gibi güvenilir bir vekil varsa gerçek ziyaretçi IP'si; yoksa doğrudan bağlanan adres.
    match: [{ client_ip: { ranges } }],
    handle: [
      {
        handler: "static_response",
        status_code: 403,
        headers: { "X-Xudbin-Block": [reason] },
        body: "Erişim engellendi.",
      },
    ],
    terminal: true,
  };
}

/** Uygulamanın IP engel ve izin listesi rotaları. */
function ipRoutes(sec: AppSecurity): Route[] {
  const routes: Route[] = [];
  if (sec.denyIps.length) routes.push(blockRoute(sec.denyIps, "deny"));
  if (sec.allowIps.length) {
    routes.push({
      match: [{ not: [{ client_ip: { ranges: sec.allowIps } }] }],
      handle: [{ handler: "static_response", status_code: 403, headers: { "X-Xudbin-Block": ["allowlist"] }, body: "Erişim engellendi." }],
      terminal: true,
    });
  }
  return routes;
}

/**
 * Panelin IP izin listesi: listede olmayan istemciye 403. Deploy webhook'ları (token korumalı, git sağlayıcısından gelir)
 * hariç tutulur. "not" içindeki eşleyici kümeleri VEYA ile bağlanır: ne listede ne webhook yolunda olan istek kesilir.
 */
export function panelAllowRoute(allow: string[]): Route {
  return {
    match: [{ not: [{ client_ip: { ranges: allow } }, { path: [`${PANEL_ALLOW_EXEMPT_PREFIX}*`] }] }],
    handle: [{ handler: "static_response", status_code: 403, headers: { "X-Xudbin-Block": ["panel-allowlist"] }, body: "Erişim engellendi." }],
    terminal: true,
  };
}

function securityHandlers(sec: AppSecurity, zone: string): { routes: Route[]; handlers: Route[] } {
  const routes = ipRoutes(sec);
  const handlers: Route[] = [];
  if (sec.rateLimit && sec.rateLimit > 0) {
    handlers.push({
      handler: "rate_limit",
      rate_limits: {
        [zone]: { key: CLIENT_IP, window: "1m", max_events: sec.rateLimit },
      },
    });
  }
  if (sec.headers) {
    handlers.push({
      handler: "headers",
      response: {
        set: {
          "X-Content-Type-Options": ["nosniff"],
          "X-Frame-Options": ["SAMEORIGIN"],
          "Referrer-Policy": ["strict-origin-when-cross-origin"],
        },
        delete: ["Server", "X-Powered-By"],
        deferred: true,
      },
    });
  }
  if (sec.basicAuth) {
    handlers.push({
      handler: "authentication",
      providers: {
        http_basic: {
          accounts: [{ username: sec.basicAuth.username, password: sec.basicAuth.hash }],
          hash: { algorithm: "bcrypt" },
          realm: "Xudbin",
        },
      },
    });
  }
  if (sec.waf) handlers.push({ handler: "waf", load_owasp_crs: true, directives: WAF_DIRECTIVES });
  return { routes, handlers };
}

/**
 * Coraza bir isteği kestiğinde Caddy'ye hata olarak döner; bu rota yanıtı X-Xudbin-Block: waf ile işaretler.
 * Otomatik ban yalnız bu işareti sayar (uygulamanın kendi 403'ü proxy yanıtıdır, hata rotasına girmez).
 */
const WAF_ERROR_ROUTES: Route[] = [
  {
    match: [{ expression: "{http.error.status_code} == 403" }],
    handle: [{ handler: "static_response", status_code: 403, headers: { "X-Xudbin-Block": ["waf"] }, body: "Erişim engellendi." }],
    terminal: true,
  },
];

/**
 * Yönlendiren alan adının rotası: Caddy kalıcı (301) yönlendirmeyi kendisi yapar, yol ve sorgu korunur.
 * Önce engelli IP'ler, uygulamanın engel ve izin listesi uygulanır; WAF, hız sınırı ve şifre koruması
 * yönlendirme yanıtında gereksiz (hedef adreste zaten uygulanır).
 */
export function redirectRoute(host: string, origin: string, blocked: string[], sec: AppSecurity): Route {
  return {
    match: [{ host: [host] }],
    handle: [
      {
        handler: "subroute",
        routes: [
          ...(blocked.length ? [blockRoute(blocked, "blocklist")] : []),
          ...ipRoutes(sec),
          { handle: [{ handler: "static_response", status_code: 301, headers: { Location: [`${origin}{http.request.uri}`] } }] },
        ],
      },
    ],
    terminal: true,
  };
}

function upstreamsFor(d: DomainRow): string[] {
  if (d.kind === "worker") return [];
  if (d.source_type === "compose") return d.compose_service && /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(d.compose_service) ? [`xb-${d.app_slug}-${d.compose_service}-1:${d.port}`] : [];
  if (!d.container) return [];
  const replicas = (() => {
    try {
      return JSON.parse(d.replica_containers || "[]") as string[];
    } catch {
      return [];
    }
  })();
  return [d.container, ...replicas].map((c) => `${c}:${d.port}`);
}

export function buildCaddyConfig(server: ServerRow) {
  // Cloudflare Tunnel açıkken istekler cloudflared konteynerinden gelir; ziyaretçinin gerçek IP'si başlıktan alınır.
  const clientIp = server.tunnel_token
    ? { trusted_proxies: { source: "static", ranges: ["172.16.0.0/12", "10.0.0.0/8", "192.168.0.0/16"] }, client_ip_headers: ["Cf-Connecting-Ip", "X-Forwarded-For"] }
    : {};
  const settings = getSettings();
  const blocked = blockedIpRanges();
  const domains = db
    .prepare(
      `SELECT d.host, d.https, a.id AS app_id, a.slug AS app_slug, a.source_type, a.container, a.compose_service,
              a.port, a.security, a.status, a.kind, a.replica_containers,
              t.host AS redirect_host, t.https AS redirect_https
       FROM domains d JOIN apps a ON a.id = d.app_id
       -- Hedef yalnız aynı uygulamanın yönlendirmeyen alan adı olabilir (API de denetler; burada ikinci kez).
       LEFT JOIN domains t ON t.id = d.redirect_to AND t.app_id = d.app_id AND t.redirect_to IS NULL
       WHERE a.server_id = ? ORDER BY d.id`,
    )
    .all(server.id) as DomainRow[];

  // HTTPS'li alan adları :443 sunucusunda, yalnız HTTP olanlar :80 sunucusunda servis edilir.
  // :80'de ayrı bir sunucu olunca Caddy HTTPS'li alan adları için HTTP→HTTPS yönlendirmesini kendisi ekler.
  const httpsRoutes: Route[] = [];
  const httpRoutes: Route[] = [];
  const httpOnlyHosts: string[] = [];
  const httpsHosts: string[] = [];

  // Panel: yalnızca panelin çalıştığı (yerel) sunucuda.
  const httpsOff = server.https_mode === "off";
  const add = (host: string, wantsHttps: boolean, route: Route) => {
    if (wantsHttps && !httpsOff) {
      httpsHosts.push(host);
      httpsRoutes.push(route);
    } else {
      httpOnlyHosts.push(host);
      httpRoutes.push(route);
    }
  };

  // Alan adı ve IP girişi aynı korumalardan geçer: engelli IP'ler, panel IP izin listesi, hız sınırı, WAF.
  const panelHandle = [
    {
      handler: "subroute",
      routes: [
        ...(blocked.length ? [blockRoute(blocked, "blocklist")] : []),
        ...(settings.panelAllowIps.length ? [panelAllowRoute(settings.panelAllowIps)] : []),
        {
          handle: [
            {
              handler: "rate_limit",
              rate_limits: { panel: { key: CLIENT_IP, window: "1m", max_events: 600 } },
            },
            ...(settings.panelWaf === "off" ? [] : [{ handler: "waf", load_owasp_crs: true, directives: panelWafDirectives(settings.panelWaf) }]),
            {
              handler: "reverse_proxy",
              upstreams: [{ dial: config.panelUpstream }],
              // Panel gerçek ziyaretçi IP'sini yalnız bu başlıktan okur; set istemcinin gönderdiği değeri ezer.
              headers: { request: { set: { [CLIENT_IP_HEADER]: [CLIENT_IP] } } },
            },
          ],
        },
      ],
    },
  ];
  if (server.kind === "local" && settings.panelDomain) {
    add(settings.panelDomain, settings.panelHttps, { match: [{ host: [settings.panelDomain] }], handle: panelHandle, terminal: true });
  }
  // https://<ip>:8443 — tarayıcılar IP için SNI göndermez; sertifika default_sni ile seçilir.
  const panelIp = panelIpHost(server);

  // Çok sunuculu dağıtım: bu sunucu ana sunucuysa uzak kopyalara aktarma, ek sunucuysa gelen aktarma rotaları.
  const relayOut = outgoingRelays(server);
  const relayIn = httpsOff ? { routes: [], hosts: [] } : incomingRelays(server);

  for (const d of domains) {
    if (d.redirect_host) {
      const sec = parseSecurity(d.security);
      const scheme = d.redirect_https && !httpsOff ? "https" : "http";
      add(d.host, Boolean(d.https), redirectRoute(d.host, `${scheme}://${d.redirect_host}`, blocked, sec));
      continue;
    }
    const relay = d.kind === "worker" ? undefined : relayOut.get(d.app_id);
    const upstreams = relay ? relay.upstreams.map((u) => u.dial) : upstreamsFor(d);
    const sec = parseSecurity(d.security);
    const { routes: secRoutes, handlers } = securityHandlers(sec, `app_${d.app_id}`);
    const final: Route =
      upstreams.length && d.status !== "stopped"
        ? {
            handle: [
              ...handlers,
              {
                handler: "reverse_proxy",
                upstreams: upstreams.map((dial) => ({ dial })),
                // Engel işaretini yalnız Caddy koyar: uygulama kendi yanıtına yazıp ziyaretçilerini tüm sunucuda banlatamasın.
                headers: { ...(relay?.headers as object | undefined), response: { delete: [BLOCK_HEADER] } },
                // Birden çok kopyada: sırayla dağıt, hata veren kopyayı 30 sn devre dışı bırak, isteği diğerine yeniden dene.
                ...(relay
                  ? {
                      // Çok sunuculu: hedefler sunucular (ağırlık = kopya sayısı), bağlantı şifreli; ulaşılamayan sunucu atlanır.
                      transport: relay.transport,
                      load_balancing: { selection_policy: { policy: "weighted_round_robin", weights: relay.upstreams.map((u) => u.weight) }, retries: 2 },
                      health_checks: { passive: { fail_duration: "30s", max_fails: 1, unhealthy_status: [502, 503, 504] } },
                    }
                  : upstreams.length > 1
                    ? { load_balancing: { selection_policy: { policy: "round_robin" }, retries: 2 }, health_checks: { passive: { fail_duration: "30s", max_fails: 3, unhealthy_status: [502, 503, 504] } } }
                    : {}),
              },
            ],
          }
        : {
            handle: [
              {
                handler: "static_response",
                status_code: 503,
                headers: { "Content-Type": ["text/html; charset=utf-8"] },
                body: placeholderPage("Uygulama şu an çalışmıyor", "Bu adres Xudbin'de bir uygulamaya bağlı, ama uygulama henüz yayında değil veya durduruldu."),
              },
            ],
          };
    add(d.host, Boolean(d.https), {
      match: [{ host: [d.host] }],
      handle: [
        {
          handler: "subroute",
          routes: [...(blocked.length ? [blockRoute(blocked, "blocklist")] : []), ...secRoutes, final],
        },
      ],
      terminal: true,
    });
  }

  // Hiçbir uygulamaya bağlı olmayan adresler.
  const fallback: Route = {
    handle: [
      {
        handler: "static_response",
        status_code: 404,
        headers: { "Content-Type": ["text/html; charset=utf-8"] },
        body: placeholderPage("Bu adres bir uygulamaya bağlı değil", "Sunucu Xudbin ile yönetiliyor, ama bu alan adı için tanımlı bir uygulama yok."),
      },
    ],
  };

  const tlsPolicies =
    server.https_mode === "internal"
      ? [{ issuers: [{ module: "internal" }] }]
      : server.https_mode === "auto"
        ? [
            {
              issuers: [
                {
                  module: "acme",
                  ...(server.acme_email ? { email: server.acme_email } : {}),
                  // İsteğe bağlı farklı ACME sunucusu (ör. Let's Encrypt staging) ve onun kök sertifikası.
                  ...(config.acmeCa ? { ca: config.acmeCa } : {}),
                  ...(config.acmeCaRoot ? { trusted_roots_pem_files: [config.acmeCaRoot] } : {}),
                },
              ],
            },
          ]
        : undefined;

  const internalHosts = [...relayIn.hosts, ...(panelIp && !httpsOff ? [panelIp] : [])];

  return {
    admin: { listen: "localhost:2019" },
    logging: {
      logs: {
        default: { exclude: ["http.log.access.access", "http.handlers.waf"] },
        // WAF motoru her istekte "key not found in collection" gibi iç uyarılar yazar (günlüğün ~%80'i). Engellenen
        // istekler erişim logundan okunur; burada yalnız kural ihlalleri ve hatalar kalır.
        waf: { level: "ERROR", include: ["http.handlers.waf"] },
        access: {
          writer: { output: "file", filename: ACCESS_LOG, roll_size_mb: 20, roll_keep: 3 },
          encoder: { format: "json" },
          include: ["http.log.access.access"],
        },
      },
    },
    apps: {
      http: {
        servers: httpsOff
          ? {
              http: { listen: [":80"], routes: [...httpRoutes, fallback], logs: { default_logger_name: "access" }, errors: { routes: WAF_ERROR_ROUTES }, automatic_https: { disable: true }, ...clientIp },
            }
          : {
              https: {
                listen: [":443"],
                routes: [...relayIn.routes, ...httpsRoutes, fallback],
                logs: { default_logger_name: "access" },
                errors: { routes: WAF_ERROR_ROUTES },
                automatic_https: { skip: httpOnlyHosts },
                ...clientIp,
              },
              http: { listen: [":80"], routes: [...httpRoutes, fallback], logs: { default_logger_name: "access" }, errors: { routes: WAF_ERROR_ROUTES }, ...clientIp },
              ...(panelIp
                ? {
                    panel_ip: {
                      listen: [`:${PANEL_IP_LISTEN}`],
                      // Yalnız TCP portu açılır; HTTP/3 (UDP) duyurulmasın.
                      protocols: ["h1", "h2"],
                      routes: [{ handle: panelHandle, terminal: true }],
                      logs: { default_logger_name: "access" },
                      errors: { routes: WAF_ERROR_ROUTES },
                      tls_connection_policies: [{ default_sni: panelIp }],
                      automatic_https: { disable: true },
                      ...clientIp,
                    },
                  }
                : {}),
            },
      },
      ...(!httpsOff && (internalHosts.length || (tlsPolicies && httpsHosts.length))
        ? {
            tls: {
              // Sunucular arası aktarma adresleri ve panelin IP adresi: Caddy'nin iç CA'sından sertifika
              // (ana sunucu bu CA'ya güvenir; tarayıcı güvenmez, IP girişinde uyarı verir).
              ...(internalHosts.length ? { certificates: { automate: internalHosts } } : {}),
              automation: {
                policies: [
                  ...(internalHosts.length ? [{ subjects: internalHosts, issuers: [{ module: "internal" }] }] : []),
                  ...(tlsPolicies && httpsHosts.length ? tlsPolicies : []),
                ],
              },
            },
          }
        : {}),
    },
  };
}

function placeholderPage(title: string, text: string) {
  return `<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.6 system-ui,sans-serif;background:#f7f7f6;color:#1c1a1b}
@media(prefers-color-scheme:dark){body{background:#1b1a1c;color:#edebec}}main{max-width:32rem;padding:2rem}h1{font-size:1.4rem;margin:0 0 .5rem}p{margin:0;opacity:.7}</style></head>
<body><main><h1>${title}</h1><p>${text}</p></main></body></html>`;
}
