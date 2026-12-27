import { t } from "./i18n";
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public data: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...init?.headers },
    credentials: "same-origin",
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body.error ?? t("İstek başarısız ({status})", { status: res.status }), body);
  return body as T;
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, data: unknown = {}) => request<T>(path, { method: "POST", body: JSON.stringify(data) }),
  put: <T>(path: string, data: unknown = {}) => request<T>(path, { method: "PUT", body: JSON.stringify(data) }),
  patch: <T>(path: string, data: unknown = {}) => request<T>(path, { method: "PATCH", body: JSON.stringify(data) }),
  del: <T>(path: string) => request<T>(path, { method: "DELETE", body: "{}" }),
};

export type User = { id: number; email: string; name: string; role: "admin" | "member"; mustChangePassword: boolean };
export type AuthStatus = { setupRequired: boolean; user: User | null; sso: { label: string } | null };

export type ServerStats = {
  cpu: { usage: number; cores: number; load: number[]; model: string };
  memory: { total: number; used: number };
  disk: { total: number; used: number } | null;
  uptime: number;
  platform: string;
  hostname: string;
  history?: { t: number; cpu: number; mem: number }[];
};

export type DockerInfo =
  | { available: true; version: string; containers: { total: number; running: number }; images: number }
  | { available: false; error: string };

export type Server = {
  id: number;
  name: string;
  kind: "local" | "ssh";
  host: string | null;
  port: number;
  username: string;
  publicIp: string | null;
  httpsMode: "auto" | "internal" | "off";
  acmeEmail: string | null;
  status: "pending" | "setting_up" | "ready" | "error";
  statusDetail: string | null;
  setupRunning: boolean;
  sshKey: { id: number; name: string; publicKey: string } | null;
  hostKeyFingerprint: string | null;
  appsDomain: string | null;
  tunnelEnabled: boolean;
  apps: number;
  databases: number;
  createdAt: number;
};

export type ServerOverview = Server & { stats: ServerStats | null; statsError: string | null; docker: DockerInfo };

export type Container = {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  createdAt: number;
  ports: string[];
  managed: boolean;
};

export type ProjectAppSummary = Pick<App, "id" | "name" | "status" | "framework" | "sourceType"> & { down: boolean };
export type Project = { id: number; name: string; description: string; createdAt: number; apps: number; databases: number; running: number; appList: ProjectAppSummary[] };

/** /overview/monitoring satırı: sitenin durumu, son 24 saati ve son deploy'u. */
export type MonitoredApp = {
  id: number;
  name: string;
  status: string;
  framework: string;
  sourceType: App["sourceType"];
  projectName: string;
  url: string | null;
  lastDeploy: { id: number; status: string; startedAt: number } | null;
  monitored: boolean;
  down: boolean;
  downSince: number | null;
  downReason: string | null;
  up24h: number | null;
  up7d: number | null;
  lastMs: number | null;
  avgMs: number | null;
  bars: (number | null)[];
};

/** redirectTo: bu alan adı uygulamayı servis etmez, aynı uygulamanın başka bir alan adına kalıcı yönlendirir. */
export type Domain = { id: number; host: string; https: boolean; generated: boolean; url: string; redirectTo: number | null; redirectHost: string | null };

/** Uygulamanın asıl adresi: yönlendirmeyen alan adlarından önce kendi alan adları, sonra otomatik adresler (sunucudaki seçimle aynı). */
export function primaryDomain(domains: Domain[]): Domain | undefined {
  const serving = domains.filter((d) => d.redirectTo === null);
  return serving.find((d) => !d.generated) ?? serving[0];
}

export type AppSecurity = {
  waf: boolean;
  rateLimit: number | null;
  headers: boolean;
  allowIps: string[];
  denyIps: string[];
  basicAuth: { username: string } | null;
};

export type App = {
  id: number;
  projectId: number;
  server: { id: number; name: string; status: string };
  name: string;
  slug: string;
  sourceType: "git" | "image" | "compose" | "upload";
  framework: string;
  buildOptions: Record<string, string | boolean>;
  gitUrl: string | null;
  gitBranch: string;
  hasGitToken: boolean;
  buildType: "auto" | "dockerfile" | "static";
  dockerfilePath: string;
  buildContext: string;
  image: string | null;
  composeFile: string | null;
  composeService: string | null;
  port: number;
  command: string | null;
  volumes: { name: string; path: string }[];
  autoDeploy: boolean;
  hostAccess: boolean;
  webhookSecret: string | null;
  /** Sunucu sırları (webhook adresi/sırrı) bu kullanıcıdan gizlediyse true. */
  secretsHidden?: boolean;
  webhookSigned: boolean;
  cpuLimit: number | null;
  memoryLimit: number | null;
  httpCheck: boolean;
  uptimeEnabled: boolean;
  kind: "web" | "worker";
  replicas: number;
  previewsEnabled: boolean;
  buildServerId: number | null;
  extraServerIds: number[];
  remoteReplicas: { serverId: number; container: string }[];
  parentAppId: number | null;
  previewPr: number | null;
  previews: { id: number; name: string; pr: number; branch: string; status: string; url: string | null }[];
  scan: {
    status: "running" | "success" | "failed" | null;
    at: number | null;
    summary:
      | { critical: number; high: number; fixable: number; top: { id: string; pkg: string; installed: string; fixed: string | null; severity: string; title: string }[] }
      | { error: string }
      | null;
  };
  healthPath: string | null;
  /** Yayın kontrolü modu: block (kritikte dur), warn (yalnız uyar), off. */
  preflightMode: PreflightMode;
  status: "idle" | "deploying" | "running" | "stopped" | "failed";
  container: string | null;
  currentImage: string | null;
  internalHost: string;
  webhookPath: string;
  /** Panelin alan adı (https://...); boşsa tarayıcıdaki adres kullanılır. */
  webhookBase: string;
  lastWebhook: { at: number; event: string; ok: boolean; result: string } | null;
  domains: Domain[];
  security: AppSecurity;
  createdAt: number;
};

export type Deployment = {
  id: number;
  status: "queued" | "running" | "success" | "failed" | "cancelled";
  trigger: "manual" | "webhook" | "rollback";
  title: string;
  commitSha: string | null;
  image: string | null;
  startedAt: number;
  finishedAt: number | null;
  diagnosis?: Finding[] | null;
  /** Yayın kontrolünün özeti; bulgular /deployments/:id/preflight ucundan okunur. */
  preflight?: { outcome: PreflightOutcome | null; counts: PreflightCounts } | null;
};

/* Sunucudaki services/preflight/types.ts ile aynı biçim. Metinler Türkçe kaynak metin, {ad} yer tutucuları vars ile dolar. */
export type PreflightMode = "block" | "warn" | "off";
export type PreflightLevel = "critical" | "warning" | "info";
export type PreflightGroup = "secrets" | "django" | "node" | "docker" | "compose";
export type PreflightOutcome = "passed" | "warned" | "blocked" | "bypassed" | "error" | "skipped";
export type PreflightCounts = { critical: number; warning: number; info: number };
export type PreflightVars = Record<string, string | number>;
export type PreflightFinding = { id: string; group: PreflightGroup; level: PreflightLevel; title: string; detail: string; fix?: string; vars?: PreflightVars; file?: string; line?: number };
export type PreflightReport = {
  v: 1;
  at: number;
  status: "done" | "skipped" | "error";
  source: { type: "git" | "upload" | "compose" | "image"; commit?: string | null; uploadedAt?: number | null };
  counts: PreflightCounts;
  findings: PreflightFinding[];
  groups: PreflightGroup[];
  notes: { text: string; vars?: PreflightVars }[];
  scanned: { files: number; truncated: boolean; ms: number };
  error?: string;
  mode?: PreflightMode;
  outcome?: PreflightOutcome;
  deploymentId?: number;
};

export type Finding = { id: string; title: string; detail: string; fix?: { label: string; env?: Record<string, string>; buildOptions?: Record<string, string | boolean> } };

export type Database = {
  id: number;
  projectId: number;
  server: { id: number; name: string };
  name: string;
  slug: string;
  engine: "postgres" | "mysql" | "mariadb" | "mongo" | "redis";
  engineLabel: string;
  version: string;
  dbName: string;
  dbUser: string;
  password: string;
  /** Parola ve bağlantı adresindeki parola bu kullanıcıdan gizlendiyse true. */
  secretsHidden?: boolean;
  internalHost: string;
  internalPort: number;
  internalUrl: string;
  externalPort: number | null;
  externalUrl: string | null;
  status: string;
  backupIntervalH: number;
  backupKeep: number;
  lastBackupAt: number | null;
  createdAt: number;
};

export type Backup = {
  id: number;
  file: string;
  size: number;
  status: "running" | "success" | "failed";
  error: string | null;
  createdAt: number;
  remote?: number;
  remoteError?: string | null;
  verifyStatus?: "running" | "success" | "failed" | null;
  verifyNote?: string | null;
  verifiedAt?: number | null;
};

export type FieldDef = {
  key: string;
  label: string;
  hint?: string;
  placeholder?: string;
  type: "text" | "select" | "toggle";
  options?: { value: string; label: string }[];
};
export type EnvHint = { key: string; description: string; value?: string; auto?: "secret" | "laravel-key" | "domains" | "url" | "https-origins"; required?: boolean };
export type FrameworkInfo = {
  id: string;
  name: string;
  language: string;
  category: string;
  description: string;
  defaultPort: number;
  fields: FieldDef[];
  envHints: EnvHint[];
  steps: string[];
};
export type DetectResult = {
  matches: { id: string; score: number; reason: string; options: Record<string, string | boolean> }[];
  envFromCode: string[];
  envExample: { key: string; value: string }[];
  dockerfilePort?: number;
};
