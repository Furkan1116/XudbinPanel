import assert from "node:assert/strict";
import { test } from "node:test";
import { createApp } from "../src/app.js";
import { SESSION_COOKIE } from "../src/auth/middleware.js";
import { createSession } from "../src/auth/session.js";
import { db } from "../src/db.js";

/** Uzun listelerin sayfalaması: güvenlik olayları, banlı IP'ler, işlem kaydı, dağıtımlar. */
const tag = () => Math.random().toString(36).slice(2, 8);
const env = { incoming: { socket: { remoteAddress: "198.51.100.70" } } };
type Info = { total: number; page: number; pageSize: number };

function client(role: "admin" | "member", projectId?: number) {
  const id = Number(db.prepare("INSERT INTO users (email, name, password_hash, role, created_at) VALUES (?, 'S', 'x', ?, ?)").run(`s-${tag()}@t.test`, role, Date.now()).lastInsertRowid);
  if (projectId) db.prepare("INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, 'viewer', ?)").run(projectId, id, Date.now());
  const headers = { cookie: `${SESSION_COOKIE}=${createSession(id, {}).token}` };
  const app = createApp();
  return async <T>(path: string) => {
    const res = await app.request(`/api${path}`, { headers }, env);
    assert.equal(res.status, 200, path);
    return (await res.json()) as T & Info;
  };
}

function seedApp(deploys: number, status = "success") {
  const now = Date.now();
  const s = tag();
  const sid = Number(db.prepare("INSERT INTO servers (name, kind, status, created_at) VALUES ('s', 'ssh', 'pending', ?)").run(now).lastInsertRowid);
  const pid = Number(db.prepare("INSERT INTO projects (name, description, created_at) VALUES (?, '', ?)").run(`s-${s}`, now).lastInsertRowid);
  const app = Number(db.prepare("INSERT INTO apps (project_id, server_id, name, slug, source_type, port, webhook_token, created_at) VALUES (?, ?, 'a', ?, 'image', 80, ?, ?)").run(pid, sid, `a-${s}`, `w-${s}`, now).lastInsertRowid);
  const ids = Array.from({ length: deploys }, () => Number(db.prepare("INSERT INTO deployments (app_id, status, trigger, started_at) VALUES (?, ?, 'manual', ?)").run(app, status, now).lastInsertRowid));
  return { pid, app, ids: ids.reverse() };
}

test("güvenlik olayları: sayfalar örtüşmez, tür süzgeci toplamı da süzer, taşan sayfa sonuncuya çekilir", async () => {
  const kind = `test-${tag()}`;
  const add = db.prepare("INSERT INTO security_events (ip, kind, created_at) VALUES (?, ?, ?)");
  for (let i = 0; i < 60; i++) add.run(`203.0.113.${i}`, kind, Date.now());
  const get = client("admin");
  const read = (page: number) => get<{ events: { id: number }[] }>(`/security/events?kind=${kind}&limit=25&page=${page}`);
  const pages = [await read(1), await read(2), await read(3)];
  assert.deepEqual(pages.map((p) => [p.page, p.total, p.events.length]), [[1, 60, 25], [2, 60, 25], [3, 60, 10]]);
  const ids = pages.flatMap((p) => p.events.map((e) => e.id));
  assert.equal(new Set(ids).size, 60);
  assert.deepEqual(ids, [...ids].sort((a, b) => b - a));
  assert.deepEqual([(await read(99)).page, (await read(0)).page, (await read(-3)).page], [3, 1, 1]);
  const bad = await get<{ events: unknown[] }>(`/security/events?kind=${kind}&page=abc&limit=xyz`);
  assert.deepEqual([bad.page, bad.pageSize], [1, 25]);
  assert.equal((await get<{ events: unknown[] }>("/security/events?limit=99999")).pageSize, 500);
});

test("banlı IP'ler ve işlem kaydı sayfalıdır; arama toplamı da daraltır", async () => {
  const mark = `isaret-${tag()}`;
  const ban = db.prepare("INSERT INTO blocked_ips (ip, reason, auto, expires_at, created_at) VALUES (?, ?, 1, NULL, ?)");
  for (let i = 0; i < 30; i++) ban.run(`2001:db8:${tag()}::${i}`, mark, Date.now());
  const log = db.prepare("INSERT INTO audit_log (user_email, action, method, path, status, ip, via, created_at) VALUES ('t@t.test', ?, 'POST', '/x', 200, '198.51.100.1', 'panel', ?)");
  for (let i = 0; i < 27; i++) log.run(mark, Date.now());
  const get = client("admin");
  const blocked = await get<{ blocked: unknown[] }>("/security/blocked?limit=25");
  assert.equal(blocked.blocked.length, 25);
  assert.ok(blocked.total >= 30);
  const audit = await get<{ entries: { action: string }[] }>(`/settings/audit?limit=25&page=2&q=${mark}`);
  assert.deepEqual([audit.total, audit.page, audit.entries.length], [27, 2, 2]);
  db.prepare("DELETE FROM blocked_ips WHERE reason = ?").run(mark);
});

test("dağıtımlar: üye yalnız kendi projesinin toplamını görür", async () => {
  const mine = seedApp(30, "failed");
  seedApp(5, "failed");
  const get = client("member", mine.pid);
  const r = await get<{ deployments: { id: number }[] }>("/overview/deployments?status=failed&limit=25&page=2");
  assert.deepEqual([r.total, r.page], [30, 2]);
  assert.deepEqual(r.deployments.map((d) => d.id), mine.ids.slice(25));
  assert.equal((await get<{ deployments: unknown[] }>("/overview/deployments?status=success")).total, 0);
});

test("uygulamanın deploy'ları: bağlantıdaki eski deploy'un bulunduğu sayfa açılır", async () => {
  const { pid, app, ids } = seedApp(40);
  const other = seedApp(1);
  const get = client("member", pid);
  const read = (q: string) => get<{ deployments: { id: number }[] }>(`/apps/${app}/deployments?${q}`);
  const old = await read(`d=${ids[38]}`);
  assert.equal(old.page, 7);
  assert.ok(old.deployments.some((d) => d.id === ids[38]));
  assert.deepEqual((await read("")).deployments.map((d) => d.id), ids.slice(0, 6));
  assert.equal((await read(`d=${ids[38]}&page=2`)).page, 2);
  // Başka uygulamanın deploy numarası sayfa seçtirmez.
  assert.equal((await read(`d=${other.ids[0]}`)).page, 1);
});
