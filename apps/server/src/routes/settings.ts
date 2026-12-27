import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { Hono, type Context } from "hono";
import { getCookie } from "hono/cookie";
import QRCode from "qrcode";
import { z } from "zod";
import { SESSION_COOKIE } from "../auth/middleware.js";
import { hashPassword, verifyPassword } from "../auth/password.js";
import { generateTotpSecret, totpUri, verifyTotp } from "../auth/totp.js";
import { db } from "../db.js";
import { decrypt, encrypt } from "../lib/crypto.js";
import { body, HttpError, idParam } from "../lib/http.js";
import { paging } from "../lib/paging.js";
import { getSettings, updateSettings } from "../lib/settings.js";
import { VERSION } from "../lib/version.js";
import { updateInfo } from "../lib/update-check.js";
import { config } from "../config.js";
import { createRateLimiter } from "../lib/rate-limit.js";
import { clientIp } from "../lib/client-ip.js";
import { invalidAllowEntries, normalizeAllowList, selfLockoutError } from "../lib/panel-access.js";
import { applyDockerFirewall, hostExec } from "../services/firewall.js";
import { createApiToken } from "../auth/api-tokens.js";
import type { AppEnv } from "../lib/types.js";
import { applyCaddyConfig } from "../services/caddy.js";
import { NOTIFY_EVENTS, sendTo } from "../services/notify.js";
import { listServers } from "../services/servers.js";
import { createPanelBackup, PANEL_BACKUP_DIR } from "../services/panel-backup.js";
import { s3Test } from "../lib/s3.js";
import { publicOrigin } from "../lib/origin.js";
import { accessibleProjectIds } from "../services/access.js";
import { appManifest, disconnectGithubApp, githubApp, githubRepoOf, listRepos, newManifestState } from "../services/github-app.js";

const pendingTotp = new Map<number, string>();
// Oturumu ele geçirmiş biri 2FA'yı kapatmak için kod/parola denemesin: kullanıcı başına 15 dakikada 5 hatalı deneme.
const totpDisableLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 5 });

// Açık kalmış ya da çalınmış bir oturumla mevcut şifre denenerek bulunamasın: kullanıcı başına 15 dakikada 10 hatalı deneme.
const passwordLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 10 });

async function requireOwnPassword(userId: number, password: string, message: string) {
  const key = String(userId);
  const wait = passwordLimiter.check(key);
  if (wait) throw new HttpError(429, `Çok fazla hatalı deneme. ${Math.ceil(wait / 60)} dakika sonra tekrar dene`);
  const row = db.prepare("SELECT password_hash FROM users WHERE id = ?").get(userId) as { password_hash: string };
  if (!password || !(await verifyPassword(password, row.password_hash))) {
    passwordLimiter.fail(key);
    throw new HttpError(403, message);
  }
  passwordLimiter.reset(key);
}

/** Kullanıcının bu istekteki oturum dışındaki tüm oturumlarını kapatır (e-posta/2FA/şifre değişince eski cihazlar düşer). */
function revokeOtherSessions(c: Context, userId: number) {
  const current = createHash("sha256").update(getCookie(c, SESSION_COOKIE) ?? "").digest("hex");
  db.prepare("DELETE FROM sessions WHERE user_id = ? AND id != ?").run(userId, current);
}
const sessionKey = (hash: string) => hash.slice(0, 16);

/** install.sh'nin yazdığı son güncelleme sonucu (yalnız durum klasörü panel konteynerine salt okunur bağlı). */
export function lastUpdateStatus(file = config.updateStatusFile): { state: string; tag: string } | null {
  try {
    const [state = "", tag = ""] = fs.readFileSync(file, "utf8").trim().split(/\s+/);
    return /^(ok|verify-failed|pull-failed)$/.test(state) ? { state, tag } : null;
  } catch {
    return null;
  }
}

export const settingsRoutes = new Hono<AppEnv>()
  .get("/", (c) => {
    const s = getSettings();
    const local = listServers().find((x) => x.kind === "local");
    // İzin listesi ve sunucu IP'si yönetici bilgisidir; üye yalnız genel alanları görür.
    const admin = c.get("user").role === "admin";
    return c.json({
      panelDomain: s.panelDomain,
      panelHttps: s.panelHttps,
      panelWaf: s.panelWaf,
      panelIpAccess: s.panelIpAccess,
      panelAllowIps: admin ? s.panelAllowIps : [],
      // Panelin gördüğü istemci IP'si: izin listesine kendi adresini eklemek için.
      requesterIp: clientIp(c),
      // IP girişi sunucuda kullanılabilir mi (port .env'de kapalı değil, HTTPS açık, IP biliniyor) ve adresi.
      panelIpPort: config.panelIpPort,
      panelIpAvailable: Boolean(config.panelIpPort && local && local.https_mode !== "off" && local.public_ip),
      localServerIp: admin ? (local?.public_ip ?? null) : null,
      version: VERSION,
      timezone: s.timezone,
      uptimeEnabled: s.uptimeEnabled,
    });
  })

  .get("/update", async (c) => c.json({ ...(await updateInfo()), canSelfUpdate: config.isProd, lastUpdate: lastUpdateStatus() }))

  // Panelden güncelleme: install.sh --update sunucunun systemd'sinde ayrı bir iş olarak çalışır (panel yeniden
  // başlasa da devam eder). İlerleme: journalctl -u xudbin-update
  .post("/update/apply", async (c) => {
    if (c.get("user").role !== "admin") throw new HttpError(403, "Yalnız yönetici güncelleyebilir");
    if (!config.isProd) throw new HttpError(422, "Geliştirme ortamında panelden güncelleme yapılmaz");
    const local = listServers().find((x) => x.kind === "local");
    if (!local) throw new HttpError(500, "Panel sunucusu bulunamadı");
    try {
      await hostExec(
        local,
        `test -f /opt/xudbin/install.sh || { echo "Kurulum klasörü /opt/xudbin bulunamadı"; exit 3; }
systemctl reset-failed xudbin-update >/dev/null 2>&1 || true
systemd-run --unit=xudbin-update --collect --description="Xudbin güncellemesi" /bin/bash /opt/xudbin/install.sh --update`,
        60_000,
      );
    } catch (err) {
      throw new HttpError(500, `Güncelleme başlatılamadı: ${(err as Error).message}`);
    }
    return c.json({ ok: true, note: "Güncelleme başladı. Panel birkaç dakika içinde yeniden başlayacak." }, 202);
  })

  .put("/panel", async (c) => {
    const input = await body(
      c,
      z.object({
        panelDomain: z.union([z.string().trim().toLowerCase().regex(/^([a-z0-9-]+\.)+[a-z]{2,63}$/, "Geçerli bir alan adı gir"), z.literal("")]),
        panelHttps: z.boolean(),
        panelWaf: z.enum(["off", "detect", "block"]).optional(),
        panelIpAccess: z.boolean().optional(),
        timezone: z.string().max(60).refine((tz) => Intl.supportedValuesOf("timeZone").includes(tz) || tz === "UTC", "Geçersiz saat dilimi").optional(),
        uptimeEnabled: z.boolean().optional(),
      }),
    );
    updateSettings(input);
    const local = listServers().find((x) => x.kind === "local");
    if (local?.status === "ready") {
      await applyCaddyConfig(local);
      // IP girişi açılıp kapanınca port Docker güvenlik duvarında da açılır/kapanır; 15 dakikada bir yeniden de uygulanır.
      await applyDockerFirewall(local).catch((err) => console.error((err as Error).message));
    }
    return c.json({ ok: true });
  })

  // Panelin IP izin listesi. Kaydeden yönetici kendi IP'si listede değilse reddedilir (kilitlenme koruması);
  // yine de kilitlenilirse sunucuda: xudbin panel-allow clear
  .put("/panel-access", async (c) => {
    const input = await body(c, z.object({ allowIps: z.array(z.string().max(64)).max(200) }));
    const list = normalizeAllowList(input.allowIps);
    const invalid = invalidAllowEntries(list);
    if (invalid.length) throw new HttpError(422, `Geçersiz IP veya CIDR: ${invalid.join(", ")}`);
    const lockout = selfLockoutError(list, clientIp(c));
    if (lockout) throw new HttpError(422, lockout);
    const before = getSettings().panelAllowIps;
    updateSettings({ panelAllowIps: list });
    c.set("auditAction", list.length ? `Panel IP izin listesini değiştirdi: ${list.join(", ")}` : before.length ? "Panel IP izin listesini kaldırdı (herkese açık)" : "Panel IP izin listesini kaydetti (boş)");
    const local = listServers().find((x) => x.kind === "local");
    if (local?.status === "ready") {
      // Caddy uygulanamasa da panel listeyi kendi içinde uygular; yönetici sorunu görsün diye hata yine döner.
      await applyCaddyConfig(local);
    }
    return c.json({ ok: true, panelAllowIps: list });
  })

  // --- Hesap ---------------------------------------------------------------
  .get("/account", (c) => {
    const user = c.get("user");
    const row = db.prepare("SELECT totp_secret FROM users WHERE id = ?").get(user.id) as { totp_secret: string | null };
    const current = createHash("sha256").update(getCookie(c, SESSION_COOKIE) ?? "").digest("hex");
    const sessions = (
      db.prepare("SELECT id, ip, user_agent, created_at, expires_at FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY created_at DESC").all(user.id, Date.now()) as {
        id: string;
        ip: string | null;
        user_agent: string | null;
        created_at: number;
        expires_at: number;
      }[]
    ).map((s) => ({ id: sessionKey(s.id), ip: s.ip, userAgent: s.user_agent, createdAt: s.created_at, expiresAt: s.expires_at, current: s.id === current }));
    return c.json({ user, totpEnabled: Boolean(row.totp_secret), sessions });
  })

  .put("/account/profile", async (c) => {
    const user = c.get("user");
    const input = await body(c, z.object({ name: z.string().trim().min(1).max(100), email: z.email().max(254), password: z.string().max(256).optional() }));
    // E-posta giriş bilgisidir; değiştirmek için mevcut şifre istenir (açık bırakılmış bir oturumla hesap ele geçirilemesin).
    if (input.email !== user.email) await requireOwnPassword(user.id, input.password ?? "", "E-postayı değiştirmek için mevcut şifreni gir");
    try {
      db.prepare("UPDATE users SET name = ?, email = ? WHERE id = ?").run(input.name, input.email, user.id);
    } catch {
      throw new HttpError(409, "Bu e-posta başka bir hesapta kullanılıyor");
    }
    if (input.email !== user.email) revokeOtherSessions(c, user.id);
    return c.json({ ok: true });
  })

  .put("/account/password", async (c) => {
    const user = c.get("user");
    const input = await body(c, z.object({ current: z.string().min(1).max(256), next: z.string().min(10, "Yeni şifre en az 10 karakter olmalı").max(256) }));
    await requireOwnPassword(user.id, input.current, "Mevcut şifre hatalı");
    db.prepare("UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?").run(await hashPassword(input.next), user.id);
    // Diğer cihazlardaki oturumları kapat.
    revokeOtherSessions(c, user.id);
    return c.json({ ok: true });
  })

  .post("/account/totp/setup", async (c) => {
    const user = c.get("user");
    const secret = generateTotpSecret();
    pendingTotp.set(user.id, secret);
    const uri = totpUri(secret, user.email);
    return c.json({ secret, qr: await QRCode.toDataURL(uri, { margin: 1, width: 220 }) });
  })

  .post("/account/totp/enable", async (c) => {
    const user = c.get("user");
    const { code } = await body(c, z.object({ code: z.string().max(10) }));
    const secret = pendingTotp.get(user.id);
    if (!secret) throw new HttpError(409, "Önce kurulumu başlat");
    if (!verifyTotp(secret, code)) throw new HttpError(400, "Kod hatalı. Uygulamadaki güncel kodu gir.");
    db.prepare("UPDATE users SET totp_secret = ? WHERE id = ?").run(encrypt(secret), user.id);
    pendingTotp.delete(user.id);
    revokeOtherSessions(c, user.id);
    return c.json({ ok: true });
  })

  .post("/account/totp/disable", async (c) => {
    const user = c.get("user");
    // Parola da istenir: yalnız açık bir oturum (ya da çalınmış çerez) 2FA'yı kapatmaya yetmesin.
    const { code, password } = await body(c, z.object({ code: z.string().max(10), password: z.string().max(256).default("") }));
    const row = db.prepare("SELECT totp_secret, password_hash FROM users WHERE id = ?").get(user.id) as { totp_secret: string | null; password_hash: string };
    if (!row.totp_secret) return c.json({ ok: true });
    const key = String(user.id);
    const wait = totpDisableLimiter.check(key);
    if (wait) throw new HttpError(403, `Çok fazla hatalı deneme. ${Math.ceil(wait / 60)} dakika sonra tekrar dene`);
    // SSO'dan gelen hesaplarda yerel parola yoktur ('!sso'); onlar için yalnız kod istenir.
    const passwordOk = row.password_hash === "!sso" || (await verifyPassword(password, row.password_hash));
    if (!passwordOk || !verifyTotp(decrypt(row.totp_secret), code)) {
      totpDisableLimiter.fail(key);
      throw new HttpError(400, "Şifre ya da kod hatalı");
    }
    totpDisableLimiter.reset(key);
    db.prepare("UPDATE users SET totp_secret = NULL WHERE id = ?").run(user.id);
    revokeOtherSessions(c, user.id);
    return c.json({ ok: true });
  })

  .delete("/account/sessions/:key", (c) => {
    const user = c.get("user");
    const key = c.req.param("key");
    const rows = db.prepare("SELECT id FROM sessions WHERE user_id = ?").all(user.id) as { id: string }[];
    const match = rows.find((r) => sessionKey(r.id) === key);
    if (match) db.prepare("DELETE FROM sessions WHERE id = ?").run(match.id);
    return c.json({ ok: true });
  })

  // --- Bildirimler ---------------------------------------------------------
  .get("/notifications", (c) => {
    const rows = db.prepare("SELECT id, name, kind, events, enabled, created_at AS createdAt FROM notifications ORDER BY id").all() as {
      events: string;
      enabled: number;
    }[];
    return c.json({
      notifications: rows.map((r) => ({ ...r, events: JSON.parse(r.events), enabled: Boolean(r.enabled) })),
      events: NOTIFY_EVENTS,
    });
  })

  .post("/notifications", async (c) => {
    const input = await body(c, notificationSchema);
    validateChannel(input.kind, input.config);
    const res = db
      .prepare("INSERT INTO notifications (name, kind, config, events, enabled, created_at) VALUES (?, ?, ?, ?, 1, ?)")
      .run(input.name, input.kind, encrypt(JSON.stringify(input.config)), JSON.stringify(input.events), Date.now());
    return c.json({ id: Number(res.lastInsertRowid) }, 201);
  })

  .patch("/notifications/:id", async (c) => {
    const input = await body(c, z.object({ enabled: z.boolean().optional(), events: z.array(z.string()).optional() }));
    const id = idParam(c);
    if (input.enabled !== undefined) db.prepare("UPDATE notifications SET enabled = ? WHERE id = ?").run(input.enabled ? 1 : 0, id);
    if (input.events) db.prepare("UPDATE notifications SET events = ? WHERE id = ?").run(JSON.stringify(input.events), id);
    return c.json({ ok: true });
  })

  .delete("/notifications/:id", (c) => {
    db.prepare("DELETE FROM notifications WHERE id = ?").run(idParam(c));
    return c.json({ ok: true });
  })

  .post("/notifications/test", async (c) => {
    const input = await body(c, notificationSchema.pick({ kind: true, config: true }));
    validateChannel(input.kind, input.config);
    try {
      await sendTo(input.kind, input.config, "Xudbin test bildirimi", "Bu kanal Xudbin bildirimlerini alabiliyor.");
    } catch (err) {
      throw new HttpError(400, `Gönderilemedi: ${(err as Error).message}`);
    }
    return c.json({ ok: true });
  })

  // --- Tek oturum açma (OIDC) ---------------------------------------------------------------
  .get("/sso", (c) => {
    const o = getSettings().oidc;
    return c.json({ sso: o ? { ...o, clientSecret: "", hasSecret: Boolean(o.clientSecret) } : null, redirectUri: `${new URL(c.req.url).protocol}//${c.req.header("x-forwarded-host") ?? c.req.header("host")}/api/auth/oidc/callback` });
  })
  .put("/sso", async (c) => {
    const input = await body(
      c,
      z
        .object({
          issuer: z.string().trim().url("Geçerli bir adres gir (https://...)").max(300),
          clientId: z.string().trim().min(1, "Client ID gerekli").max(300),
          clientSecret: z.string().max(500).default(""),
          label: z.string().trim().max(60).default(""),
          autoCreate: z.boolean().default(false),
          allowedDomains: z.string().trim().max(500).default(""),
          linkExisting: z.boolean().default(false),
        }),
    );
    const current = getSettings().oidc;
    const secret = input.clientSecret ? encrypt(input.clientSecret) : (current?.clientSecret ?? "");
    if (!secret) throw new HttpError(400, "Client secret gerekli");
    // Sağlayıcıya ulaşılabildiğini kaydetmeden önce dene.
    const res = await fetch(`${input.issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
    if (!res?.ok) throw new HttpError(400, "Sağlayıcıya ulaşılamadı: issuer adresinin sonuna /.well-known/openid-configuration eklenince yapılandırma dönmeli");
    updateSettings({ oidc: { ...input, clientSecret: secret } });
    return c.json({ ok: true });
  })
  .delete("/sso", (c) => {
    updateSettings({ oidc: null });
    return c.json({ ok: true });
  })

  // --- GitHub App ------------------------------------------------------------------------------
  .get("/github", async (c) => {
    const g = githubApp();
    if (!g) return c.json({ app: null, installations: [] });
    const { installations } = await listRepos().catch(() => ({ installations: [] as { id: number; account: string; type: string; settingsUrl: string }[] }));
    return c.json({ app: { id: g.id, slug: g.slug, name: g.name, htmlUrl: g.htmlUrl, owner: g.owner, installUrl: `https://github.com/apps/${g.slug}/installations/new` }, installations });
  })
  // Manifest akışını başlatır: tarayıcı dönen manifest'i GitHub'a form olarak gönderir.
  .post("/github/manifest", async (c) => {
    const input = await body(c, z.object({ org: z.string().trim().regex(/^[\w-]{0,39}$/, "Geçersiz organizasyon adı").default("") }));
    const origin = publicOrigin(c);
    if (!/^https:\/\//.test(origin)) throw new HttpError(400, "GitHub'ın webhook gönderebilmesi için panele https:// ile, internetten erişilebilir bir adresle girmelisin");
    // GitHub, internetten erişilemeyen webhook adreslerini reddeder; GitHub sayfasında belirsiz bir hata yerine burada açıkla.
    const hostname = new URL(origin).hostname;
    if (hostname === "localhost" || !hostname.includes(".") || /\.(local|internal|lan|test)$/.test(hostname) || /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(hostname)) {
      throw new HttpError(400, `${hostname} internetten erişilebilir bir adres değil; GitHub webhook gönderemez. Panele genel alan adı veya sslip.io adresiyle gir.`);
    }
    // App adı tüm GitHub'da benzersiz olmalı (en çok 34 karakter); her denemede rastgele ek alır.
    const host = new URL(origin).hostname.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").slice(0, 20);
    const state = newManifestState();
    const base = input.org ? `https://github.com/organizations/${input.org}/settings/apps/new` : "https://github.com/settings/apps/new";
    return c.json({ action: `${base}?state=${state}`, manifest: JSON.stringify(appManifest(origin, `Xudbin-${host}-${randomBytes(3).toString("hex")}`.slice(0, 34))) });
  })
  .delete("/github", (c) => {
    disconnectGithubApp();
    return c.json({ ok: true });
  })
  // Uygulama oluştururken repo seçici. Üyeye yalnız App token'ının zaten verildiği (erişebildiği projelerdeki
  // onaylı) repolar listelenir; App'in gördüğü diğer özel repoların adı bile sızmasın (O3).
  .get("/github/repos", async (c) => {
    if (!githubApp()) return c.json({ connected: false, repos: [] });
    try {
      const all = await listRepos();
      if (c.get("user").role === "admin") return c.json({ connected: true, ...all });
      const rows = db.prepare(`SELECT git_app_url FROM apps WHERE git_app_url IS NOT NULL AND project_id IN (${accessibleProjectIds(c.get("user")).join(",") || "-1"})`).all() as { git_app_url: string }[];
      const ok = new Set(rows.map((r) => githubRepoOf(r.git_app_url)));
      return c.json({ connected: true, installations: [], repos: all.repos.filter((r) => ok.has(r.fullName.toLowerCase())) });
    } catch (err) {
      throw new HttpError(503, (err as Error).message);
    }
  })

  // --- API anahtarları -------------------------------------------------------------------------
  .get("/account/tokens", (c) => {
    const tokens = db
      .prepare("SELECT id, name, prefix, read_only AS readOnly, last_used_at AS lastUsedAt, expires_at AS expiresAt, created_at AS createdAt FROM api_tokens WHERE user_id = ? ORDER BY id DESC")
      .all(c.get("user").id);
    return c.json({ tokens });
  })
  .post("/account/tokens", async (c) => {
    const input = await body(c, z.object({ name: z.string().trim().min(1, "Ad gerekli").max(60), readOnly: z.boolean().default(false), expiresInDays: z.number().int().min(1).max(3650).nullable().default(null) }));
    const created = createApiToken(c.get("user").id, input.name, input);
    return c.json({ id: created.id, token: created.token }, 201);
  })
  .delete("/account/tokens/:id", (c) => {
    db.prepare("DELETE FROM api_tokens WHERE id = ? AND user_id = ?").run(idParam(c), c.get("user").id);
    return c.json({ ok: true });
  })

  // --- İşlem kaydı (yalnız yönetici) ---------------------------------------------------------
  .get("/audit", (c) => {
    const q = c.req.query("q")?.trim();
    const filter = q ? "WHERE user_email LIKE ? OR action LIKE ? OR path LIKE ? OR ip LIKE ?" : "";
    const params = q ? Array<string>(4).fill(`%${q}%`) : [];
    const { n } = db.prepare(`SELECT COUNT(*) AS n FROM audit_log ${filter}`).get(...params) as { n: number };
    const { info, limit, offset } = paging(c, n);
    const entries = db
      .prepare(`SELECT id, user_email AS email, action, method, path, status, ip, via, created_at AS createdAt FROM audit_log ${filter} ORDER BY id DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset);
    return c.json({ entries, ...info });
  })

  // --- Yedekleme: uzak depolama, panel yedeği, doğrulama sıklığı ---------------------------
  .get("/backup", (c) => {
    const s = getSettings();
    const panelBackups = db
      .prepare("SELECT id, file, size, status, error, remote_key IS NOT NULL AS remote, remote_error AS remoteError, created_at AS createdAt FROM panel_backups ORDER BY id DESC LIMIT 20")
      .all();
    return c.json({
      s3: s.backupS3 ? { ...s.backupS3, secretKey: "", hasSecret: Boolean(s.backupS3.secretKey) } : null,
      panelBackup: { enabled: Boolean(s.panelBackupPassphrase), intervalH: s.panelBackupIntervalH, keep: s.panelBackupKeep, lastAt: s.lastPanelBackupAt },
      verifyEveryH: s.verifyBackupsEveryH,
      panelBackups,
    });
  })

  .put("/backup", async (c) => {
    const input = await body(
      c,
      z.object({
        s3: s3Schema.nullable().optional(),
        passphrase: z.string().min(12, "Yedek şifresi en az 12 karakter olmalı").max(200).nullable().optional(),
        intervalH: z.number().int().min(0).max(24 * 30).optional(),
        keep: z.number().int().min(1).max(100).optional(),
        verifyEveryH: z.number().int().min(0).max(24 * 30).optional(),
      }),
    );
    const current = getSettings();
    updateSettings({
      backupS3: input.s3 === undefined ? undefined : input.s3 === null ? null : { ...input.s3, secretKey: input.s3.secretKey ? encrypt(input.s3.secretKey) : (current.backupS3?.secretKey ?? "") },
      panelBackupPassphrase: input.passphrase === undefined ? undefined : input.passphrase === null ? "" : encrypt(input.passphrase),
      panelBackupIntervalH: input.intervalH,
      panelBackupKeep: input.keep,
      verifyBackupsEveryH: input.verifyEveryH,
    });
    // updateSettings null'ı yazmaz; hedef kaldırıldıysa ayrıca sil.
    if (input.s3 === null) db.prepare("DELETE FROM settings WHERE key = 'backupS3'").run();
    return c.json({ ok: true });
  })

  .post("/backup/test", async (c) => {
    const input = await body(c, s3Schema);
    const secret = input.secretKey || (getSettings().backupS3?.secretKey ? decrypt(getSettings().backupS3!.secretKey) : "");
    if (!secret) throw new HttpError(400, "Gizli anahtar (secret key) gerekli");
    try {
      await s3Test({ ...input, secretKey: secret });
    } catch (err) {
      throw new HttpError(400, `Bağlanılamadı: ${(err as Error).message}`);
    }
    return c.json({ ok: true });
  })

  .post("/backup/panel", async (c) => {
    try {
      await createPanelBackup();
    } catch (err) {
      throw new HttpError(500, `Panel yedeği alınamadı: ${(err as Error).message}`);
    }
    return c.json({ ok: true }, 201);
  })

  .get("/backup/panel/:id/download", (c) => {
    const b = db.prepare("SELECT file FROM panel_backups WHERE id = ? AND status = 'success'").get(idParam(c)) as { file: string } | undefined;
    if (!b) throw new HttpError(404, "Yedek bulunamadı");
    const full = path.join(PANEL_BACKUP_DIR, path.basename(b.file));
    if (!fs.existsSync(full)) throw new HttpError(404, "Yedek dosyası diskte yok");
    c.header("Content-Type", "application/octet-stream");
    c.header("Content-Disposition", `attachment; filename="${b.file}"`);
    c.header("Content-Length", String(fs.statSync(full).size));
    return c.body(Readable.toWeb(fs.createReadStream(full)) as ReadableStream);
  });

const s3Schema = z.object({
  endpoint: z.string().trim().url("Geçerli bir adres gir (https://...)").max(300),
  region: z.string().trim().max(50).default("auto"),
  bucket: z.string().trim().min(3, "Bucket adı gerekli").max(100),
  accessKey: z.string().trim().min(1, "Access key gerekli").max(200),
  secretKey: z.string().max(200).default(""),
  prefix: z.string().trim().max(200).default("xudbin"),
});

const notificationSchema = z.object({
  name: z.string().trim().min(1).max(60),
  kind: z.enum(["discord", "telegram", "slack", "webhook", "email"]),
  config: z.record(z.string(), z.string().max(500)),
  events: z.array(z.enum(Object.keys(NOTIFY_EVENTS) as [string, ...string[]])).min(1, "En az bir olay seç"),
});

function validateChannel(kind: string, cfg: Record<string, string>) {
  if (kind === "email") {
    if (!cfg.host || !/^[a-z0-9.-]+$/i.test(cfg.host)) throw new HttpError(400, "SMTP sunucusu gerekli (ör. smtp.gmail.com)");
    if (!cfg.from || !/@/.test(cfg.from)) throw new HttpError(400, "Gönderen adresi gerekli");
    if (!cfg.to || !cfg.to.split(/[,\s]+/).filter(Boolean).every((a) => /^[^\s@<>]+@[^\s@<>]+$/.test(a))) throw new HttpError(400, "Alıcı e-posta adres(ler)i gerekli");
    return;
  }
  if (kind === "telegram") {
    if (!cfg.botToken || !cfg.chatId) throw new HttpError(400, "Bot token ve chat ID gerekli");
  } else if (!cfg.url || !/^https:\/\//.test(cfg.url)) throw new HttpError(400, "https:// ile başlayan bir adres gerekli");
}
