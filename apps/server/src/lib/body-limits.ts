import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";

/**
 * İstek gövdesi sınırları. Hono gövdeyi sınırsız okur: oturum açmamış biri yüzlerce MB'lık tek bir istekle panelin
 * belleğini tüketebiliyordu (2026-12-28 ölçümü: 300 MB'lık istek belleği 272 MB'tan 1,2 GB'a çıkardı).
 * Sınır hem Content-Length'e hem de akış sırasında gerçekten gelen bayta bakar.
 */
const KB = 1024;
const MB = 1024 * KB;

/** Giriş, ilk kurulum, SSO: oturumsuz uçlar. */
export const AUTH_BODY_MAX = 64 * KB;
/** Git sağlayıcılarının webhook'ları; GitHub en fazla 25 MB gönderir. */
export const WEBHOOK_BODY_MAX = 25 * MB;
/** Oturumlu JSON istekleri (en büyükleri ortam değişkenleri ve Compose dosyası). */
export const API_BODY_MAX = 2 * MB;

/** Gövdeyi diske akıtan ve kendi sınırını uygulayan yüklemeler (services/uploads.ts saveUpload). */
const UPLOAD_PATHS = [/^\/api\/uploads$/, /^\/api\/apps\/\d+\/upload$/, /^\/api\/databases\/\d+\/import\/upload$/];

const onError = (c: Context) => c.json({ error: "İstek çok büyük" }, 413);
export const authBodyLimit = bodyLimit({ maxSize: AUTH_BODY_MAX, onError });
export const webhookBodyLimit = bodyLimit({ maxSize: WEBHOOK_BODY_MAX, onError });
const jsonBodyLimit = bodyLimit({ maxSize: API_BODY_MAX, onError });

export const apiBodyLimit: typeof jsonBodyLimit = (c, next) => (UPLOAD_PATHS.some((r) => r.test(c.req.path)) ? next() : jsonBodyLimit(c, next));
