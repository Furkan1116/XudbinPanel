import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config } from "./config.js";

fs.mkdirSync(config.dataDir, { recursive: true });

export const db = new DatabaseSync(path.join(config.dataDir, "xudbin.db"));
db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");

/**
 * Sıralı migration listesi. Yeni bir şema değişikliği gerektiğinde sona ekle,
 * mevcut olanları asla değiştirme. Hangisinin uygulandığını PRAGMA user_version tutar.
 */
export const migrations: string[] = [
  `
  CREATE TABLE users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name          TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at    INTEGER NOT NULL
  );
  CREATE TABLE sessions (
    id          TEXT PRIMARY KEY,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at  INTEGER NOT NULL,
    created_at  INTEGER NOT NULL,
    ip          TEXT,
    user_agent  TEXT
  );
  CREATE INDEX sessions_user_id ON sessions(user_id);
  `,
  `
  CREATE TABLE settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE ssh_keys (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    name         TEXT NOT NULL,
    public_key   TEXT NOT NULL,
    private_key  TEXT NOT NULL,           -- şifreli
    created_at   INTEGER NOT NULL
  );
  CREATE TABLE servers (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    name         TEXT NOT NULL,
    kind         TEXT NOT NULL CHECK (kind IN ('local', 'ssh')),
    host         TEXT,
    port         INTEGER NOT NULL DEFAULT 22,
    username     TEXT NOT NULL DEFAULT 'root',
    ssh_key_id   INTEGER REFERENCES ssh_keys(id) ON DELETE SET NULL,
    public_ip    TEXT,
    https_mode   TEXT NOT NULL DEFAULT 'auto' CHECK (https_mode IN ('auto', 'internal', 'off')),
    acme_email   TEXT,
    status       TEXT NOT NULL DEFAULT 'pending',   -- pending | setting_up | ready | error
    status_detail TEXT,
    setup_log    TEXT NOT NULL DEFAULT '',
    log_offset   INTEGER NOT NULL DEFAULT 0,        -- Caddy erişim logunda okunan son bayt
    created_at   INTEGER NOT NULL
  );
  CREATE TABLE projects (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    created_at  INTEGER NOT NULL
  );
  CREATE TABLE apps (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id      INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    server_id       INTEGER NOT NULL REFERENCES servers(id),
    name            TEXT NOT NULL,
    slug            TEXT NOT NULL UNIQUE,
    source_type     TEXT NOT NULL CHECK (source_type IN ('git', 'image', 'compose')),
    git_url         TEXT,
    git_branch      TEXT NOT NULL DEFAULT 'main',
    git_token       TEXT,                    -- şifreli
    build_type      TEXT NOT NULL DEFAULT 'auto' CHECK (build_type IN ('auto', 'dockerfile', 'static')),
    dockerfile_path TEXT NOT NULL DEFAULT 'Dockerfile',
    build_context   TEXT NOT NULL DEFAULT '.',
    image           TEXT,
    compose_file    TEXT,
    compose_service TEXT,                    -- domain yönlendirilecek compose servisi
    port            INTEGER NOT NULL DEFAULT 3000,
    command         TEXT,
    env             TEXT,                    -- şifreli, KEY=VALUE satırları
    volumes         TEXT NOT NULL DEFAULT '[]',   -- [{name, path}]
    security        TEXT NOT NULL DEFAULT '{}',   -- {waf, rateLimit, basicAuth, allowIps, denyIps}
    webhook_token   TEXT NOT NULL,
    auto_deploy     INTEGER NOT NULL DEFAULT 1,
    status          TEXT NOT NULL DEFAULT 'idle', -- idle | deploying | running | stopped | failed
    container       TEXT,                    -- çalışan konteynerin adı
    current_image   TEXT,
    created_at      INTEGER NOT NULL
  );
  CREATE TABLE domains (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    app_id     INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    host       TEXT NOT NULL UNIQUE COLLATE NOCASE,
    https      INTEGER NOT NULL DEFAULT 1,
    generated  INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE deployments (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    app_id      INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    status      TEXT NOT NULL DEFAULT 'queued', -- queued | running | success | failed | cancelled
    trigger     TEXT NOT NULL,                  -- manual | webhook | rollback
    title       TEXT NOT NULL DEFAULT '',
    commit_sha  TEXT,
    image       TEXT,
    log         TEXT NOT NULL DEFAULT '',
    started_at  INTEGER NOT NULL,
    finished_at INTEGER
  );
  CREATE INDEX deployments_app ON deployments(app_id, id DESC);
  CREATE TABLE databases (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id         INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    server_id          INTEGER NOT NULL REFERENCES servers(id),
    name               TEXT NOT NULL,
    slug               TEXT NOT NULL UNIQUE,
    engine             TEXT NOT NULL CHECK (engine IN ('postgres', 'mysql', 'mariadb', 'mongo', 'redis')),
    version            TEXT NOT NULL,
    db_name            TEXT NOT NULL,
    db_user            TEXT NOT NULL,
    db_password        TEXT NOT NULL,          -- şifreli
    external_port      INTEGER,
    status             TEXT NOT NULL DEFAULT 'idle',
    backup_interval_h  INTEGER NOT NULL DEFAULT 0,  -- 0: otomatik yedek kapalı
    backup_keep        INTEGER NOT NULL DEFAULT 7,
    last_backup_at     INTEGER,
    created_at         INTEGER NOT NULL
  );
  CREATE TABLE backups (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    database_id INTEGER NOT NULL REFERENCES databases(id) ON DELETE CASCADE,
    file        TEXT NOT NULL,
    size        INTEGER NOT NULL DEFAULT 0,
    status      TEXT NOT NULL,               -- running | success | failed
    error       TEXT,
    created_at  INTEGER NOT NULL
  );
  CREATE TABLE notifications (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL,
    kind       TEXT NOT NULL CHECK (kind IN ('discord', 'telegram', 'slack', 'webhook')),
    config     TEXT NOT NULL,                -- şifreli JSON
    events     TEXT NOT NULL,                -- JSON dizi
    enabled    INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE blocked_ips (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    ip         TEXT NOT NULL UNIQUE,
    reason     TEXT NOT NULL,
    auto       INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE security_events (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    server_id  INTEGER REFERENCES servers(id) ON DELETE CASCADE,
    host       TEXT,
    ip         TEXT NOT NULL,
    kind       TEXT NOT NULL,                -- waf | ratelimit | blocked | auth | panel_login
    method     TEXT,
    path       TEXT,
    status     INTEGER,
    user_agent TEXT,
    country    TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX security_events_time ON security_events(created_at DESC);
  CREATE INDEX security_events_ip ON security_events(ip, created_at);
  ALTER TABLE users ADD COLUMN totp_secret TEXT;
  `,
  `
  ALTER TABLE apps ADD COLUMN framework TEXT NOT NULL DEFAULT 'auto';
  ALTER TABLE apps ADD COLUMN build_options TEXT NOT NULL DEFAULT '{}';
  UPDATE apps SET framework = 'dockerfile' WHERE build_type = 'dockerfile';
  UPDATE apps SET framework = 'static' WHERE build_type = 'static';
  `,
  // Kaynak türü kısıtlaması kaldırılır (yeni türler, ör. "upload", uygulama kodunda doğrulanır).
  // SQLite CHECK kısıtını değiştiremediği için tablo yeniden kurulur; yabancı anahtarlar bu sırada kapalı.
  `-- foreign_keys_off
  CREATE TABLE apps_new (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id      INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    server_id       INTEGER NOT NULL REFERENCES servers(id),
    name            TEXT NOT NULL,
    slug            TEXT NOT NULL UNIQUE,
    source_type     TEXT NOT NULL,
    git_url         TEXT,
    git_branch      TEXT NOT NULL DEFAULT 'main',
    git_token       TEXT,
    build_type      TEXT NOT NULL DEFAULT 'auto',
    dockerfile_path TEXT NOT NULL DEFAULT 'Dockerfile',
    build_context   TEXT NOT NULL DEFAULT '.',
    image           TEXT,
    compose_file    TEXT,
    compose_service TEXT,
    port            INTEGER NOT NULL DEFAULT 3000,
    command         TEXT,
    env             TEXT,
    volumes         TEXT NOT NULL DEFAULT '[]',
    security        TEXT NOT NULL DEFAULT '{}',
    webhook_token   TEXT NOT NULL,
    auto_deploy     INTEGER NOT NULL DEFAULT 1,
    status          TEXT NOT NULL DEFAULT 'idle',
    container       TEXT,
    current_image   TEXT,
    created_at      INTEGER NOT NULL,
    framework       TEXT NOT NULL DEFAULT 'auto',
    build_options   TEXT NOT NULL DEFAULT '{}'
  );
  INSERT INTO apps_new SELECT id, project_id, server_id, name, slug, source_type, git_url, git_branch, git_token, build_type,
    dockerfile_path, build_context, image, compose_file, compose_service, port, command, env, volumes, security,
    webhook_token, auto_deploy, status, container, current_image, created_at, framework, build_options FROM apps;
  DROP TABLE apps;
  ALTER TABLE apps_new RENAME TO apps;
  `,
  `
  ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'admin';
  ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0;
  `,
  // Compose'ta sunucuya erişim (privileged, sunucu klasörü bağlama...) yalnız yöneticinin verdiği bir izin.
  // Mevcut compose uygulamaları bozulmasın diye izinli başlar.
  `
  ALTER TABLE apps ADD COLUMN host_access INTEGER NOT NULL DEFAULT 0;
  UPDATE apps SET host_access = 1 WHERE source_type = 'compose';
  `,
  // Webhook imzası (GitHub/Gitea HMAC, GitLab token) ve konteyner kaynak sınırları.
  // Mevcut webhook'lar bozulmasın diye imza yalnız yeni uygulamalarda zorunlu başlar.
  `
  ALTER TABLE apps ADD COLUMN webhook_secret TEXT;
  ALTER TABLE apps ADD COLUMN webhook_signed INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE apps ADD COLUMN cpu_limit REAL;
  ALTER TABLE apps ADD COLUMN memory_limit INTEGER;
  UPDATE apps SET webhook_secret = lower(hex(randomblob(24)));
  `,
  // Deploy Doktoru: deploy sonrası HTTP kontrolü ve başarısız deploy'ların teşhisi.
  `
  ALTER TABLE apps ADD COLUMN http_check INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE apps ADD COLUMN health_path TEXT;
  ALTER TABLE deployments ADD COLUMN diagnosis TEXT;
  `,
  // Uzak yedek ve geri yükleme testi.
  `
  ALTER TABLE backups ADD COLUMN remote_key TEXT;
  ALTER TABLE backups ADD COLUMN remote_error TEXT;
  ALTER TABLE backups ADD COLUMN verify_status TEXT;
  ALTER TABLE backups ADD COLUMN verify_note TEXT;
  ALTER TABLE backups ADD COLUMN verified_at INTEGER;
  ALTER TABLE databases ADD COLUMN last_verify_at INTEGER;
  CREATE TABLE panel_backups (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    file        TEXT NOT NULL,
    size        INTEGER NOT NULL DEFAULT 0,
    status      TEXT NOT NULL,
    error       TEXT,
    remote_key  TEXT,
    remote_error TEXT,
    created_at  INTEGER NOT NULL
  );
  `,
  // İmaj güvenlik taraması (Trivy).
  `
  ALTER TABLE apps ADD COLUMN scan_status TEXT;
  ALTER TABLE apps ADD COLUMN scan_summary TEXT;
  ALTER TABLE apps ADD COLUMN scanned_at INTEGER;
  `,
  // SSH sunucu anahtarı (ilk bağlantıda kaydedilir, sonra doğrulanır) ve 2FA kodlarının tekrar kullanılmaması.
  `
  ALTER TABLE servers ADD COLUMN host_key TEXT;
  ALTER TABLE users ADD COLUMN totp_last_counter INTEGER;
  `,
  // Trafik analitiği ve erişilebilirlik (uptime) izleme.
  `
  CREATE TABLE analytics_hourly (
    app_id     INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    hour       INTEGER NOT NULL,          -- epoch saat (UTC)
    requests   INTEGER NOT NULL DEFAULT 0,
    pageviews  INTEGER NOT NULL DEFAULT 0,
    visitors   INTEGER NOT NULL DEFAULT 0,
    bytes      INTEGER NOT NULL DEFAULT 0,
    errors_4xx INTEGER NOT NULL DEFAULT 0,
    errors_5xx INTEGER NOT NULL DEFAULT 0,
    bot_hits   INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (app_id, hour)
  );
  CREATE TABLE analytics_dims (
    app_id    INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    day       TEXT NOT NULL,              -- YYYY-MM-DD (panelin saat diliminde)
    dim       TEXT NOT NULL,
    value     TEXT NOT NULL,
    pageviews INTEGER NOT NULL DEFAULT 0,
    visitors  INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (app_id, day, dim, value)
  );
  CREATE TABLE analytics_visitors (
    app_id    INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    day       TEXT NOT NULL,
    vhash     TEXT NOT NULL,
    first_ts  INTEGER NOT NULL,
    last_ts   INTEGER NOT NULL,
    pageviews INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (app_id, day, vhash)
  );
  CREATE TABLE analytics_daily (
    app_id      INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    day         TEXT NOT NULL,
    visitors    INTEGER NOT NULL,
    pageviews   INTEGER NOT NULL,
    bounces     INTEGER NOT NULL,
    duration_ms INTEGER NOT NULL,
    PRIMARY KEY (app_id, day)
  );
  CREATE TABLE uptime_checks (
    id     INTEGER PRIMARY KEY AUTOINCREMENT,
    app_id INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    at     INTEGER NOT NULL,
    ok     INTEGER NOT NULL,
    status INTEGER,
    ms     INTEGER,
    error  TEXT
  );
  CREATE INDEX uptime_checks_app_at ON uptime_checks (app_id, at);
  CREATE TABLE uptime_incidents (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    app_id     INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    started_at INTEGER NOT NULL,
    ended_at   INTEGER,
    reason     TEXT
  );
  ALTER TABLE apps ADD COLUMN uptime_enabled INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE servers ADD COLUMN log_inode TEXT;
  `,
  // Proje yetkileri, işlem kaydı, API anahtarları.
  `
  CREATE TABLE project_members (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role       TEXT NOT NULL DEFAULT 'developer',
    created_at INTEGER NOT NULL,
    PRIMARY KEY (project_id, user_id)
  );
  -- Mevcut üyeler şimdiye kadar her şeyi görüyordu; davranış değişmesin diye tüm projelere eklenir.
  INSERT INTO project_members (project_id, user_id, role, created_at)
    SELECT p.id, u.id, 'developer', CAST(strftime('%s','now') AS INTEGER) * 1000 FROM projects p CROSS JOIN users u WHERE u.role = 'member';
  CREATE TABLE audit_log (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER,
    user_email TEXT,
    action     TEXT NOT NULL,
    method     TEXT,
    path       TEXT,
    status     INTEGER,
    ip         TEXT,
    via        TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX audit_log_created ON audit_log (created_at);
  CREATE TABLE api_tokens (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name         TEXT NOT NULL,
    token_hash   TEXT NOT NULL UNIQUE,
    prefix       TEXT NOT NULL,
    read_only    INTEGER NOT NULL DEFAULT 0,
    last_used_at INTEGER,
    expires_at   INTEGER,
    created_at   INTEGER NOT NULL
  );
  `,
  // Uygulama türü (web / arka plan işçisi), kopya sayısı, zamanlanmış görevler.
  `
  ALTER TABLE apps ADD COLUMN kind TEXT NOT NULL DEFAULT 'web';
  ALTER TABLE apps ADD COLUMN replicas INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE apps ADD COLUMN replica_containers TEXT NOT NULL DEFAULT '[]';
  CREATE TABLE cron_jobs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    app_id      INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    schedule    TEXT NOT NULL,
    command     TEXT NOT NULL,
    enabled     INTEGER NOT NULL DEFAULT 1,
    timeout_min INTEGER NOT NULL DEFAULT 60,
    last_run_at INTEGER,
    created_at  INTEGER NOT NULL
  );
  CREATE TABLE cron_runs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id      INTEGER NOT NULL REFERENCES cron_jobs(id) ON DELETE CASCADE,
    started_at  INTEGER NOT NULL,
    finished_at INTEGER,
    status      TEXT NOT NULL,
    exit_code   INTEGER,
    output      TEXT,
    trigger     TEXT NOT NULL DEFAULT 'schedule'
  );
  `,
  // PR önizlemeleri.
  `
  ALTER TABLE apps ADD COLUMN previews_enabled INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE apps ADD COLUMN parent_app_id INTEGER REFERENCES apps(id) ON DELETE CASCADE;
  ALTER TABLE apps ADD COLUMN preview_pr INTEGER;
  `,
  // Kalıcı klasör (volume) yedekleri.
  `
  ALTER TABLE apps ADD COLUMN volume_backup_interval_h INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE apps ADD COLUMN volume_backup_keep INTEGER NOT NULL DEFAULT 7;
  ALTER TABLE apps ADD COLUMN last_volume_backup_at INTEGER;
  CREATE TABLE volume_backups (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    app_id       INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    volume       TEXT NOT NULL,
    file         TEXT NOT NULL,
    size         INTEGER NOT NULL DEFAULT 0,
    status       TEXT NOT NULL,
    error        TEXT,
    remote_key   TEXT,
    remote_error TEXT,
    trigger      TEXT NOT NULL DEFAULT 'manual',
    created_at   INTEGER NOT NULL
  );
  `,
  // Sunucuya özel wildcard alan adı (otomatik adresler için) ve Cloudflare Tunnel.
  `
  ALTER TABLE servers ADD COLUMN apps_domain TEXT;
  ALTER TABLE servers ADD COLUMN tunnel_token TEXT;
  `,
  // Ayrı derleme sunucusu.
  `
  ALTER TABLE apps ADD COLUMN build_server_id INTEGER REFERENCES servers(id) ON DELETE SET NULL;
  `,
  // Çok sunuculu yük dağıtımı: ek sunuculardaki kopyalar ve sunucular arası TLS için iç CA.
  `
  ALTER TABLE apps ADD COLUMN extra_server_ids TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE apps ADD COLUMN remote_replicas TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE apps ADD COLUMN relay_secret TEXT;
  ALTER TABLE servers ADD COLUMN relay_ca TEXT;
  `,
  // GitHub App token'ının hangi repo adresi için verildiği (bağımsız inceleme O3). Boşsa uygulama yalnız
  // kendi git token'ını kullanır. Mevcut uygulamalar deploy'dan kopmasın diye bugünkü adresleriyle başlar.
  `
  ALTER TABLE apps ADD COLUMN git_app_url TEXT;
  UPDATE apps SET git_app_url = git_url WHERE git_url IS NOT NULL;
  `,
  // PR önizlemeleri için ayrı ortam değişkenleri (üretim sırları önizlemeye kopyalanmaz, bağımsız inceleme O10).
  `
  ALTER TABLE apps ADD COLUMN preview_env TEXT;
  `,
  // Son gelen webhook (zaman, olay, sonuç): teslimin ulaşıp ulaşmadığı uygulama sayfasında görünsün.
  `
  ALTER TABLE apps ADD COLUMN last_webhook TEXT;
  `,
  // Özel imaj kayıt depoları için yönetici girişleri (şifre/token şifreli; API'den dönmez).
  `
  CREATE TABLE registry_credentials (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    host        TEXT NOT NULL UNIQUE,      -- normalize edilmiş: docker.io, ghcr.io, registry.gitlab.com, ornek.com:5000
    username    TEXT NOT NULL,
    secret      TEXT NOT NULL,             -- şifreli
    created_at  INTEGER NOT NULL,
    verified_at INTEGER
  );
  `,
  // Alan adı yönlendirmesi (www → çıplak alan adı gibi): hedef aynı uygulamanın yönlendirmeyen bir alan adı.
  // Hedefi olan alan adının silinmesini API engeller; SET NULL yalnız uygulama silinirken devreye girer.
  `
  ALTER TABLE domains ADD COLUMN redirect_to INTEGER REFERENCES domains(id) ON DELETE SET NULL;
  `,
  // Proje düzeyinde ortak ortam değişkenleri (şifreli); projedeki her uygulamaya verilir, uygulamanın kendi değeri önceliklidir.
  `
  ALTER TABLE projects ADD COLUMN env TEXT;
  `,
  // Yayın kontrolü (derlemeden önce dosya kontrolü). Yeni uygulamalar kritik bulguda durur (block); var olan
  // uygulamalar panel güncellenince canlı sitelerin yayını bir anda durmasın diye "yalnız uyar" (warn) ile başlar.
  // Raporlar gizli değer içermez: yalnız dosya yolu, satır ve anahtar adı.
  `
  ALTER TABLE apps ADD COLUMN preflight_mode TEXT NOT NULL DEFAULT 'block';
  UPDATE apps SET preflight_mode = 'warn';
  ALTER TABLE apps ADD COLUMN preflight_report TEXT;
  ALTER TABLE deployments ADD COLUMN preflight TEXT;
  ALTER TABLE deployments ADD COLUMN preflight_skip INTEGER NOT NULL DEFAULT 0;
  `,
  // Sık yenilenen sayfaların sorguları yalnız dizinden okunur (2026-12-28 ölçümü): izleme oranları tabloya, haftalık
  // dağıtım sayımı da her satırın 500 KB'a varan logunun arkasındaki sütuna gidiyordu.
  `
  CREATE INDEX deployments_started ON deployments(started_at, app_id, status);
  CREATE INDEX uptime_checks_app_at_ok ON uptime_checks(app_id, at, ok, ms);
  DROP INDEX uptime_checks_app_at;
  `,
  // Güvenlik olaylarının türe göre süzülüp sayfalanması.
  `
  CREATE INDEX security_events_kind ON security_events(kind, id);
  `,
];

/** Migration'ları sırayla uygular (`upTo` verilirse yalnız o sürüme kadar; testler için). */
export function applyMigrations(database: DatabaseSync, upTo = migrations.length) {
  const version = () => (database.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
  for (let v = version(); v < upTo; v++) {
    const sql = migrations[v]!;
    // Tablo yeniden kuran migration'lar için (PRAGMA işlem içinde değiştirilemez).
    const fkOff = sql.trimStart().startsWith("-- foreign_keys_off");
    if (fkOff) database.exec("PRAGMA foreign_keys = OFF");
    // Yazma kilidi alınıp sürüm yeniden okunur: aynı anda açılan başka bir süreç (ör. panel ve xudbin komutu)
    // bu migration'ı az önce uyguladıysa atlanır.
    database.exec("BEGIN IMMEDIATE");
    try {
      if (version() > v) {
        database.exec("COMMIT");
        v = version() - 1;
        continue;
      }
      database.exec(sql);
      if (fkOff) {
        const broken = database.prepare("PRAGMA foreign_key_check").all();
        if (broken.length) throw new Error(`Migration ${v + 1} yabancı anahtarları bozdu`);
      }
      database.exec(`PRAGMA user_version = ${v + 1}`);
      database.exec("COMMIT");
    } catch (err) {
      database.exec("ROLLBACK");
      throw err;
    } finally {
      if (fkOff) database.exec("PRAGMA foreign_keys = ON");
    }
  }
}

applyMigrations(db);
