import assert from "node:assert/strict";
import { test } from "node:test";
import { createApp } from "../src/app.js";
import { SESSION_COOKIE } from "../src/auth/middleware.js";
import { createSession } from "../src/auth/session.js";
import { db } from "../src/db.js";
import { type Command, fold, rankCommands } from "../../web/src/lib/search.js";

/** Genel bakış ve proje kartlarının verisi, hızlı aramanın sıralaması. */
const tag = () => Math.random().toString(36).slice(2, 8);
const env = { incoming: { socket: { remoteAddress: "198.51.100.60" } } };

function seedProject() {
  const now = Date.now();
  const s = tag();
  const sid = Number(db.prepare("INSERT INTO servers (name, kind, status, created_at) VALUES ('g', 'ssh', 'pending', ?)").run(now).lastInsertRowid);
  const pid = Number(db.prepare("INSERT INTO projects (name, description, created_at) VALUES (?, '', ?)").run(`g-${s}`, now).lastInsertRowid);
  const app = (name: string, status: string, parent: number | null = null) =>
    Number(db.prepare("INSERT INTO apps (project_id, server_id, name, slug, source_type, framework, port, status, webhook_token, parent_app_id, created_at) VALUES (?, ?, ?, ?, 'git', 'django', 80, ?, ?, ?, ?)").run(pid, sid, name, `${name}-${s}`, status, `${name}-${s}`, parent, now).lastInsertRowid);
  return { pid, app };
}

function client(role: "admin" | "member", projectId?: number) {
  const id = Number(db.prepare("INSERT INTO users (email, name, password_hash, role, created_at) VALUES (?, 'G', 'x', ?, ?)").run(`g-${tag()}@t.test`, role, Date.now()).lastInsertRowid);
  if (projectId) db.prepare("INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, 'viewer', ?)").run(projectId, id, Date.now());
  const headers = { cookie: `${SESSION_COOKIE}=${createSession(id, {}).token}` };
  const app = createApp();
  return async <T>(path: string) => (await (await app.request(`/api${path}`, { headers }, env)).json()) as T;
}

type Projects = { projects: { id: number; appList: { id: number; name: string; status: string; down: boolean }[] }[] };
type Monitoring = { apps: { id: number; framework: string; lastDeploy: { status: string } | null }[] };

test("proje kartı: uygulamaların durumu gelir, önizleme ve başka projeler gelmez", async () => {
  const mine = seedProject();
  const other = seedProject();
  const web = mine.app("site", "running");
  mine.app("site-pr1", "running", web);
  const broken = mine.app("api", "failed");
  other.app("gizli", "running");
  const { projects } = await client("member", mine.pid)<Projects>("/projects");
  assert.deepEqual(projects.map((p) => p.id), [mine.pid]);
  assert.deepEqual(projects[0]!.appList.map((a) => [a.id, a.status, a.down]), [[web, "running", false], [broken, "failed", false]]);
});

test("genel bakış: her sitenin son deploy'u gelir, hiç deploy yoksa null", async () => {
  const { pid, app } = seedProject();
  const a = app("eski", "running");
  const b = app("yeni", "idle");
  for (const status of ["success", "failed"]) db.prepare("INSERT INTO deployments (app_id, status, trigger, started_at) VALUES (?, ?, 'manual', ?)").run(a, status, Date.now());
  const { apps } = await client("member", pid)<Monitoring>("/overview/monitoring");
  assert.equal(apps.find((x) => x.id === a)!.lastDeploy!.status, "failed");
  assert.equal(apps.find((x) => x.id === b)!.lastDeploy, null);
  assert.equal(apps[0]!.framework, "django");
});

const cmd = (id: string, group: string, label: string, extra: Partial<Command> = {}): Command => ({ id, group, label, icon: null, words: [], run: () => {}, ...extra });
const COMMANDS = [
  cmd("app-1", "Uygulamalar", "kurumsal-site", { hint: "www.ornek.com" }),
  cmd("app-1-logs", "İşlemler", "Loglar", { hint: "kurumsal-site", actionOf: "app-1" }),
  cmd("app-1-deploy", "İşlemler", "Yeniden deploy et", { hint: "kurumsal-site", actionOf: "app-1", confirm: true }),
  cmd("app-2", "Uygulamalar", "kurumsal-api"),
  cmd("app-2-deploy", "İşlemler", "Yeniden deploy et", { hint: "kurumsal-api", actionOf: "app-2", confirm: true }),
  cmd("page-/security", "Sayfalar", "Güvenlik"),
  cmd("page-/", "Sayfalar", "Genel bakış"),
];
const ids = (q: string) => rankCommands(COMMANDS, q).map((c) => c.id);

test("hızlı arama: Türkçe harf ve büyük harf farkı aranırken önemsizdir", () => {
  assert.equal(fold("GÜVENLİK Işık"), "guvenlik isik");
  assert.deepEqual(ids("GUVENLIK"), ["page-/security"]);
  assert.deepEqual(ids("güvenlik"), ["page-/security"]);
});

test("hızlı arama: uygulama işlemleri yalnız açıkça arandığında çıkar", () => {
  assert.deepEqual(ids("kurumsal"), ["app-1", "app-2"]);
  assert.deepEqual(ids("kurumsal-site"), ["app-1", "app-1-logs", "app-1-deploy"]);
  assert.deepEqual(ids("deploy api"), ["app-2-deploy"]);
  assert.deepEqual(ids("ornek.com"), ["app-1"]);
  assert.deepEqual(ids("yok-boyle-bir-sey"), []);
  assert.ok(!ids("").some((id) => id.endsWith("-deploy")));
});
