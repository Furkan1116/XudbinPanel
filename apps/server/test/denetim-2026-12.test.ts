import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Duplex } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createGunzip, gunzipSync, gzipSync } from "node:zlib";
import type Docker from "dockerode";
import { createApp } from "../src/app.js";
import { SESSION_COOKIE } from "../src/auth/middleware.js";
import { hashPassword } from "../src/auth/password.js";
import { createSession } from "../src/auth/session.js";
import { config } from "../src/config.js";
import { db } from "../src/db.js";
import { assertBackupReadable } from "../src/lib/backup-crypto.js";
import { AUTH_BODY_MAX } from "../src/lib/body-limits.js";
import { childEnv } from "../src/lib/child-env.js";
import { rateLimitKey } from "../src/lib/cidr.js";
import { encrypt } from "../src/lib/crypto.js";
import { updateSettings } from "../src/lib/settings.js";
import { buildCaddyConfig } from "../src/services/caddy.js";
import { composeConfigIssues, composeHostAccessIssues, isReservedImage } from "../src/services/compose-policy.js";
import { staleTags } from "../src/services/deploy.js";
import { execExitCode, execIn, removeContainer, type ServerRow } from "../src/services/docker.js";
import { createPanelBackup, decryptArchive, PANEL_BACKUP_DIR, unpackTar } from "../src/services/panel-backup.js";

/** 2026-12-28 denetiminde bulunan sorunların regresyon testleri. */
const tag = () => Math.random().toString(36).slice(2, 8);
const env = (ip = "198.51.100.40") => ({ incoming: { socket: { remoteAddress: ip } } });
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "xb-denetim-")));

function login(role: "admin" | "member", passwordHash = "x") {
  const id = Number(db.prepare("INSERT INTO users (email, name, password_hash, role, created_at) VALUES (?, 'T', ?, ?, ?)").run(`d-${tag()}@t.test`, passwordHash, role, Date.now()).lastInsertRowid);
  return { id, headers: { cookie: `${SESSION_COOKIE}=${createSession(id, {}).token}`, "content-type": "application/json" } };
}

/** Uzunluk bildirmeyen (chunked) gövde; okunan bayt sayılır. */
function endlessBody(totalMb: number) {
  const sent = { mb: 0 };
  const stream = new ReadableStream<Uint8Array>({
    pull(ctrl) {
      if (sent.mb >= totalMb) return ctrl.close();
      sent.mb++;
      ctrl.enqueue(new Uint8Array(1024 * 1024).fill(97));
    },
  });
  return { sent, stream };
}

test("istek gövdesi: oturumsuz uçlar büyük gövdeyi belleğe almadan reddeder", async () => {
  const app = createApp();
  const json = { "content-type": "application/json" };
  const big = await app.request("/api/auth/login", { method: "POST", headers: { ...json, "content-length": String(AUTH_BODY_MAX + 1) }, body: "x".repeat(AUTH_BODY_MAX + 1) }, env());
  assert.equal(big.status, 413);

  const chunked = endlessBody(200);
  const res = await app.request("/api/auth/login", { method: "POST", headers: { ...json, "transfer-encoding": "chunked" }, body: chunked.stream, duplex: "half" } as RequestInit, env());
  assert.equal(res.status, 413);
  assert.ok(chunked.sent.mb < 5, `${chunked.sent.mb} MB okundu`);

  // GitHub App kurulu değilken webhook gövdesi sınıra kadar bile işlenmez.
  const hook = endlessBody(200);
  const hookRes = await app.request("/api/webhooks/github", { method: "POST", headers: { "transfer-encoding": "chunked" }, body: hook.stream, duplex: "half" } as RequestInit, env());
  assert.ok([401, 413].includes(hookRes.status));
  assert.ok(hook.sent.mb <= 30, `${hook.sent.mb} MB okundu`);
});

test("istek gövdesi: normal giriş ve büyük ortam değişkeni listesi etkilenmez", async () => {
  const app = createApp();
  const bad = await app.request("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "yok@t.test", password: "yanlis-sifre" }) }, env("198.51.100.41"));
  assert.equal(bad.status, 401);
  const admin = login("admin");
  const pid = Number(db.prepare("INSERT INTO projects (name, description, created_at) VALUES ('d', '', ?)").run(Date.now()).lastInsertRowid);
  const ok = await app.request(`/api/projects/${pid}/env`, { method: "PUT", headers: admin.headers, body: JSON.stringify({ env: "A=" + "x".repeat(190_000) }) }, env());
  assert.equal(ok.status, 200);
  const tooBig = await app.request(`/api/projects/${pid}/env`, { method: "PUT", headers: { ...admin.headers, "content-length": "3000000" }, body: JSON.stringify({ env: "x".repeat(3_000_000) }) }, env());
  assert.equal(tooBig.status, 413);
});

test("compose: konteyner açılış komutunda privileged, ayrılmış adlar ve yerel imajlar izin ister", () => {
  const base = tmp();
  const P = "xb-uygulama-ab12";
  const bad: Record<string, object> = {
    "post_start privileged": { web: { image: "nginx", post_start: [{ command: ["id"], privileged: true }] } },
    "pre_stop privileged": { web: { image: "nginx", pre_stop: [{ command: ["id"], privileged: true }] } },
    "panelin adı": { xudbin: { image: "nginx" } },
    "başka uygulamanın konteyner adı": { "xb-magaza-k3f9-57": { image: "nginx" } },
    "takma ad": { web: { image: "nginx", networks: { default: { aliases: ["xb-magaza-k3f9-57"] } } } },
    hostname: { web: { image: "nginx", hostname: "xudbin" } },
    "başka projenin imajı": { web: { image: "docker.io/xudbin/magaza-k3f9:57" } },
    "Caddy imajının üzerine yazma": { web: { image: "xudbin/caddy:1", build: { context: base } } },
    "panel imajının üzerine yazma": { web: { image: "ghcr.io/furkan1116/xudbin:latest", build: { context: base } } },
    "build.tags": { web: { build: { context: base, tags: ["xudbin/caddy:1"] } } },
    "cache_to panel diski": { web: { build: { context: base, cache_to: ["type=local,dest=/data/x"] } } },
    "cache_from panel diski": { web: { build: { context: base, cache_from: ["type=local,src=/data"] } } },
  };
  for (const [name, services] of Object.entries(bad)) {
    assert.ok(composeConfigIssues({ services }, base, P).length, `config: ${name}`);
    if (!JSON.stringify(services).includes(base)) assert.ok(composeHostAccessIssues({ services } as never).length, `statik: ${name}`);
  }
  // Ham YAML'da değişkenle gizlenen ad da geçmez.
  assert.ok(composeHostAccessIssues({ services: { web: { image: "${X:-xudbin/caddy}:1" } } } as never).length);
});

test("compose: sıradan dosyalar yine izin istemez", () => {
  const base = tmp();
  const services = {
    web: { image: "ghcr.io/ornek/site:1", build: { context: base, cache_from: ["type=registry,ref=ghcr.io/ornek/site:cache", "ghcr.io/ornek/site:1"], tags: ["ghcr.io/ornek/site:yeni"] }, hostname: "web", post_start: [{ command: ["sh", "-c", "true"], user: "root" }], networks: { default: { aliases: ["site"] } } },
    db: { image: "postgres:17", networks: { default: null } },
  };
  assert.deepEqual(composeConfigIssues({ services }, base, "xb-a"), []);
  assert.deepEqual(composeHostAccessIssues({ services: { web: { image: "nginx:${ETIKET:-1.27}" } } } as never), []);
  assert.equal(isReservedImage("ghcr.io/ornek/xudbin-eklenti:1"), false);
});

test("yerel panel imajı bir uygulamanın imajı olarak seçilemez", async () => {
  const app = createApp();
  const admin = login("admin");
  const now = Date.now();
  const pid = Number(db.prepare("INSERT INTO projects (name, description, created_at) VALUES ('d', '', ?)").run(now).lastInsertRowid);
  const sid = Number(db.prepare("INSERT INTO servers (name, kind, status, created_at) VALUES ('d', 'ssh', 'pending', ?)").run(now).lastInsertRowid);
  const create = (image: string) => app.request("/api/apps", { method: "POST", headers: admin.headers, body: JSON.stringify({ projectId: pid, serverId: sid, name: "imaj", sourceType: "image", image }) }, env());
  assert.equal((await create("xudbin/magaza-k3f9:57")).status, 400);
  assert.equal((await create("nginx:1.27")).status, 201);
});

type FakeExec = { exitCodes: (number | null)[] };
/** execIn için sahte Docker: girdiyi yutar, girdi bitince akışı kapatır. */
function fakeDocker(opts: FakeExec, chunks: Buffer[] = []) {
  const stream = new Duplex({
    read() {},
    write: (_c, _e, cb) => cb(),
    final(cb) {
      this.push(null);
      cb();
    },
  });
  const exec = { start: async () => stream, inspect: async () => ({ ExitCode: opts.exitCodes.length > 1 ? opts.exitCodes.shift() : opts.exitCodes[0] }) };
  const modem = {
    demuxStream(s: Duplex, out: NodeJS.WritableStream) {
      s.resume(); // gerçek demuxStream gibi akışı tüketir; yoksa "end" gelmez
      for (const c of chunks) out.write(c as never);
    },
  };
  return { getContainer: () => ({ exec: async () => exec }), modem } as unknown as Docker;
}

test("bozuk .gz döküm panel sürecini kapatmaz, hata olarak döner", async () => {
  const gz = gzipSync(randomBytes(100_000));
  const gunzip = createGunzip();
  gunzip.end(gz.subarray(0, 60_000));
  await assert.rejects(execIn(fakeDocker({ exitCodes: [0] }), "x", ["sh"], { stdin: gunzip, timeoutMs: 5000 }), /Girdi okunamadı/);
});

test("komut çıktısı: parçaya bölünen Türkçe harf bozulmaz, çıkış kodu beklenir", async () => {
  const text = Buffer.from("şifre ğüİ");
  const r = await execIn(fakeDocker({ exitCodes: [null, null, 3] }, [text.subarray(0, 1), text.subarray(1, 9), text.subarray(9)]), "x", ["sh"], { stdin: "", timeoutMs: 5000 });
  assert.equal(r.stdout, "şifre ğüİ");
  assert.equal(r.exitCode, 3);
  // Kod hiç gelmezse (bağlantı koptu) başarı sayılmaz.
  await assert.rejects(execExitCode({ inspect: async () => ({ ExitCode: null }) }, 3, 1), /sonucu alınamadı/);
});

test("volume geri yükleme: bozuk yedek, veri silinmeden önce yakalanır", async () => {
  const dir = tmp();
  const good = path.join(dir, "iyi.tar.gz");
  const bad = path.join(dir, "bozuk.tar.gz");
  const gz = gzipSync(randomBytes(50_000));
  fs.writeFileSync(good, gz);
  fs.writeFileSync(bad, gz.subarray(0, 20_000));
  await assertBackupReadable(good);
  await assert.rejects(assertBackupReadable(bad));
});

test("git ve compose panelin ortam değişkenlerini görmez", () => {
  const e = childEnv({ DOCKER_HOST: "unix:///x" }, { PATH: "/bin", HOME: "/root", HTTPS_PROXY: "http://p", DATA_DIR: "/data", ACME_EMAIL: "a@b.c", XUDBIN_DOMAIN: "p.test", NODE_ENV: "production" });
  assert.deepEqual(e, { PATH: "/bin", HOME: "/root", HTTPS_PROXY: "http://p", DOCKER_HOST: "unix:///x" });
});

test("giriş sınırı: aynı IPv6 /64 tek anahtar sayılır, IPv4 değişmez", () => {
  assert.equal(rateLimitKey("2001:db8:1:2::1"), rateLimitKey("2001:db8:1:2:ffff:ffff:ffff:ffff"));
  assert.notEqual(rateLimitKey("2001:db8:1:2::1"), rateLimitKey("2001:db8:1:3::1"));
  assert.equal(rateLimitKey("203.0.113.9"), "203.0.113.9");
  assert.equal(rateLimitKey("::ffff:203.0.113.9"), "203.0.113.9");
  assert.equal(rateLimitKey("unknown"), "unknown");
});

test("açık oturumla mevcut şifre sınırsız denenemez", async () => {
  const app = createApp();
  const u = login("member", await hashPassword("dogru-sifre-123"));
  const change = (current: string) => app.request("/api/settings/account/password", { method: "PUT", headers: u.headers, body: JSON.stringify({ current, next: "yeni-sifre-12345" }) }, env());
  for (let i = 0; i < 10; i++) assert.equal((await change(`yanlis-${i}`)).status, 403);
  assert.equal((await change("dogru-sifre-123")).status, 429);
});

test("üye, panelin izin listesini ve sunucu IP'sini göremez", async () => {
  updateSettings({ panelAllowIps: ["198.51.100.0/24"] });
  try {
    const app = createApp();
    const read = async (role: "admin" | "member") => (await (await app.request("/api/settings", { headers: login(role).headers }, env())).json()) as { panelAllowIps: string[]; localServerIp: string | null };
    assert.deepEqual((await read("admin")).panelAllowIps, ["198.51.100.0/24"]);
    const member = await read("member");
    assert.deepEqual(member.panelAllowIps, []);
    assert.equal(member.localServerIp, null);
  } finally {
    updateSettings({ panelAllowIps: [] });
  }
});

test("uygulama kendi yanıtına engel işareti koyamaz (ziyaretçi banlatma)", () => {
  const now = Date.now();
  const sid = Number(db.prepare("INSERT INTO servers (name, kind, status, https_mode, created_at) VALUES ('d', 'ssh', 'pending', 'off', ?)").run(now).lastInsertRowid);
  const pid = Number(db.prepare("INSERT INTO projects (name, description, created_at) VALUES ('d', '', ?)").run(now).lastInsertRowid);
  const s = tag();
  const aid = Number(db.prepare("INSERT INTO apps (project_id, server_id, name, slug, source_type, container, port, status, webhook_token, created_at) VALUES (?, ?, 'a', ?, 'image', 'c1', 80, 'running', ?, ?)").run(pid, sid, `a-${s}`, `w-${s}`, now).lastInsertRowid);
  db.prepare("INSERT INTO domains (app_id, host, https, created_at) VALUES (?, ?, 0, ?)").run(aid, `${s}.test`, now);
  const cfg = JSON.stringify(buildCaddyConfig(db.prepare("SELECT * FROM servers WHERE id = ?").get(sid) as ServerRow));
  assert.match(cfg, /"handler":"reverse_proxy","upstreams":\[\{"dial":"c1:80"\}\],"headers":\{"response":\{"delete":\["X-Xudbin-Block"\]\}\}/);
});

test("panel yedeği: akış halinde yazılan arşiv eski biçimle açılır ve veritabanı sağlamdır", async () => {
  const pass = "yedek-sifresi-123";
  updateSettings({ panelBackupPassphrase: encrypt(pass) });
  const id = await createPanelBackup();
  const { file, status } = db.prepare("SELECT file, status FROM panel_backups WHERE id = ?").get(id) as { file: string; status: string };
  assert.equal(status, "success");
  const full = path.join(PANEL_BACKUP_DIR, file);
  assert.equal(fs.statSync(full).mode & 0o777, 0o600);
  const files = await unpackTar(gunzipSync(decryptArchive(fs.readFileSync(full), pass)));
  assert.deepEqual(Object.keys(files).sort(), ["manifest.json", "secret.key", "xudbin.db"]);
  assert.deepEqual(files["secret.key"], fs.readFileSync(path.join(config.dataDir, "secret.key")));
  const copy = path.join(tmp(), "xudbin.db");
  fs.writeFileSync(copy, files["xudbin.db"]!);
  const restored = new DatabaseSync(copy);
  assert.equal((restored.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check, "ok");
  assert.equal((restored.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n, (db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n);
  restored.close();
  assert.throws(() => decryptArchive(fs.readFileSync(full), "yanlis-sifre"));
  assert.deepEqual(fs.readdirSync(PANEL_BACKUP_DIR).filter((f) => f.startsWith(".")), []);
});

test("sık sorgular yalnız dizinden okunur", () => {
  const plan = (sql: string, ...p: number[]) => (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...p) as { detail: string }[]).map((r) => r.detail).join("\n");
  assert.match(plan("SELECT SUM(ok) FROM uptime_checks WHERE app_id = ? AND at > ?", 1, 1), /COVERING INDEX uptime_checks_app_at_ok/);
  assert.match(plan("SELECT d.status, COUNT(*) FROM deployments d WHERE d.started_at > ? GROUP BY d.status", 1), /COVERING INDEX deployments_started/);
});

test("docker compose config ile uçtan uca: riskli ayarlar yorumlanmış hâlde de yakalanır", { skip: spawnSync(process.env.DOCKER_BIN || "docker", ["compose", "version"], { stdio: "ignore" }).status !== 0 }, async () => {
  const { composeConfig } = await import("../src/services/compose-policy.js");
  const dir = tmp();
  const file = path.join(dir, "docker-compose.yml");
  fs.writeFileSync(file, 'services:\n  web:\n    image: "${AD:-xudbin}/caddy:1"\n    environment: [DATA_DIR]\n    post_start:\n      - command: ["id"]\n        privileged: true\n');
  process.env.DATA_DIR ??= "/data";
  const resolved = await composeConfig(process.env.DOCKER_BIN || "docker", ["compose", "-p", "xb-a", "-f", file], { cwd: dir, env: {} });
  const issues = composeConfigIssues(resolved, dir, "xb-a").join("\n");
  assert.match(issues, /post_start privileged/);
  assert.match(issues, /yerel imajlarını/);
  assert.equal((resolved as { services: { web: { environment: Record<string, string | null> } } }).services.web.environment.DATA_DIR, null);
});

test("geçici konteyner isimsiz volume'larıyla silinir, uygulamanınki korunur", async () => {
  const calls: { v?: boolean }[] = [];
  const docker = { getContainer: () => ({ stop: async () => {}, remove: async (o: { v?: boolean }) => void calls.push(o) }) } as unknown as Docker;
  await removeContainer(docker, "xb-verify-x", { temporary: true });
  await removeContainer(docker, "xb-uygulama-1");
  assert.deepEqual(calls.map((c) => c.v), [true, false]);
});

test("eski imajlar: aynı imajdaki eski etiket de silinir, tutulan etiket kalır", () => {
  const images = [{ RepoTags: ["xudbin/a:9"] }, { RepoTags: ["xudbin/a:7", "xudbin/a:8"] }, { RepoTags: ["xudbin/a:3", "xudbin/a:4"] }, { RepoTags: null }, { RepoTags: ["<none>:<none>"] }];
  assert.deepEqual(staleTags(images, ["xudbin/a:9", "xudbin/a:8"]), ["xudbin/a:7", "xudbin/a:3", "xudbin/a:4"]);
});

test("Caddy günlüğü: WAF motorunun iç uyarıları yazılmaz, erişim logu değişmez", () => {
  const now = Date.now();
  const sid = Number(db.prepare("INSERT INTO servers (name, kind, status, https_mode, created_at) VALUES ('d', 'ssh', 'pending', 'off', ?)").run(now).lastInsertRowid);
  const { logs } = buildCaddyConfig(db.prepare("SELECT * FROM servers WHERE id = ?").get(sid) as ServerRow).logging;
  assert.deepEqual(logs.waf, { level: "ERROR", include: ["http.handlers.waf"] });
  assert.ok(logs.default.exclude.includes("http.handlers.waf"));
  assert.deepEqual(logs.access.include, ["http.log.access.access"]);
});
