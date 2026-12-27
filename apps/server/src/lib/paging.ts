import type { Context } from "hono";

/**
 * Uzun listelerin sayfalaması: `?page=2&limit=25`. Sayfa, kayıt silinip liste kısalınca son sayfaya çekilir;
 * arayüz boş sayfada kalmaz. Dönen alanlar yanıta olduğu gibi eklenir (`total`, `page`, `pageSize`).
 */
export function paging(c: Context, total: number, opts: { size?: number; max?: number; page?: number } = {}) {
  const max = opts.max ?? 200;
  const pageSize = Math.min(Math.max(Math.floor(Number(c.req.query("limit"))) || (opts.size ?? 25), 1), max);
  const last = Math.max(1, Math.ceil(total / pageSize));
  const wanted = Math.floor(Number(c.req.query("page"))) || opts.page || 1;
  const page = Math.min(Math.max(wanted, 1), last);
  return { info: { total, page, pageSize }, limit: pageSize, offset: (page - 1) * pageSize };
}
