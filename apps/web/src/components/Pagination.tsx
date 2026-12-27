import { ChevronLeft, ChevronRight } from "lucide-react";
import { useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { locale, t } from "@/lib/i18n";

/** Sunucunun sayfalı yanıtlarındaki ortak alanlar. */
export type PageInfo = { total: number; page: number; pageSize: number };

/** Gösterilecek sayfa numaraları: ilk, son ve bulunulanın iki yanı; aradaki boşluk null. */
export function pageNumbers(page: number, last: number): (number | null)[] {
  const wanted = [...new Set([1, page - 1, page, page + 1, last])].filter((n) => n >= 1 && n <= last).sort((a, b) => a - b);
  return wanted.flatMap((n, i) => {
    const prev = wanted[i - 1] ?? n - 1;
    // Tek sayfalık boşluğa "…" yerine sayfanın kendisi yazılır.
    return n - prev === 2 ? [n - 1, n] : n - prev > 2 ? [null, n] : [n];
  });
}

/**
 * Liste altındaki sayfa geçişi; tek sayfalık listede hiç görünmez. Sayfa değişince listenin başına dönülür:
 * liste `data-paged` taşıyan bir kutunun içinde olmalı.
 */
export function Pagination({ page, pageSize, total, onPage, compact }: PageInfo & { onPage: (page: number) => void; compact?: boolean }) {
  const ref = useRef<HTMLElement>(null);
  const last = Math.max(1, Math.ceil(total / pageSize));
  if (last <= 1) return null;
  const n = new Intl.NumberFormat(locale());
  const go = (next: number) => {
    onPage(next);
    const list = ref.current?.closest("[data-paged]");
    if (list && list.getBoundingClientRect().top < 0) list.scrollIntoView({ block: "start" });
  };
  const box = "grid h-9 min-w-9 place-items-center rounded-md px-2 text-[13px] tabular-nums transition-colors";
  const arrow = `${box} text-muted hover:bg-surface-2 hover:text-fg disabled:pointer-events-none disabled:opacity-35`;
  return (
    <nav ref={ref} aria-label={t("Sayfalama")} className="mt-3 flex items-center justify-between gap-3">
      <span className={`text-[13px] text-muted tabular-nums ${compact ? "sr-only" : ""}`}>
        {n.format((page - 1) * pageSize + 1)}–{n.format(Math.min(page * pageSize, total))} / {n.format(total)}
      </span>
      <div className={`flex items-center gap-0.5 ${compact ? "w-full justify-between" : ""}`}>
        <button type="button" className={arrow} disabled={page <= 1} onClick={() => go(page - 1)} aria-label={t("Önceki sayfa")}>
          <ChevronLeft className="size-4" />
        </button>
        {!compact &&
          pageNumbers(page, last).map((p, i) =>
            p === null ? (
              <span key={`bosluk-${i}`} className="hidden w-6 text-center text-[13px] text-faint sm:block">…</span>
            ) : (
              <button
                key={p}
                type="button"
                onClick={() => go(p)}
                aria-label={t("Sayfa {n}", { n: p })}
                aria-current={p === page ? "page" : undefined}
                className={`${box} max-sm:hidden ${p === page ? "bg-surface-2 font-medium text-fg" : "text-muted hover:bg-surface-2 hover:text-fg"}`}
              >
                {n.format(p)}
              </button>
            ),
          )}
        <span className={`px-2 text-[13px] text-muted tabular-nums ${compact ? "" : "sm:hidden"}`}>
          {n.format(page)} / {n.format(last)}
        </span>
        <button type="button" className={arrow} disabled={page >= last} onClick={() => go(page + 1)} aria-label={t("Sonraki sayfa")}>
          <ChevronRight className="size-4" />
        </button>
      </div>
    </nav>
  );
}

/** Adreste tutulan süzgeç ve sayfa: ayrıntıya girip geri dönünce aynı yerde kalınır. Süzgeç değişince ilk sayfaya dönülür. */
export function useListParams() {
  const [params, setParams] = useSearchParams();
  const set = (patch: Record<string, string | number | null>) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        for (const [k, v] of Object.entries(patch)) v === null || v === "" || (k === "page" && Number(v) <= 1) ? next.delete(k) : next.set(k, String(v));
        return next;
      },
      { replace: true },
    );
  return {
    page: Math.max(1, Math.floor(Number(params.get("page"))) || 1),
    setPage: (page: number) => set({ page }),
    get: (key: string) => params.get(key) ?? "",
    setFilter: (key: string, value: string) => set({ [key]: value, page: null }),
  };
}

/** Tümü birden gelen kısa listeleri tarayıcıda böler. */
export function usePaged<T>(items: T[], pageSize = 10) {
  const [wanted, setPage] = useState(1);
  const page = Math.min(wanted, Math.max(1, Math.ceil(items.length / pageSize)));
  return { rows: items.slice((page - 1) * pageSize, page * pageSize), pager: { page, pageSize, total: items.length, onPage: setPage } };
}
