import { t } from "@/lib/i18n";

export const uptimePct = (r: number | null) => (r === null ? "–" : `%${(r * 100).toFixed(r === 1 ? 0 : 2)}`);

/** Son 24 saatin erişilebilirliği, saat saat (sunucudan gelen 24 dilim). */
export function UptimeBars({ bars, className = "" }: { bars: (number | null)[]; className?: string }) {
  return (
    <div className={`flex min-w-0 items-stretch gap-[2px] ${className}`} role="img" aria-label={t("Son 24 saat")}>
      {bars.map((b, i) => (
        <span
          key={i}
          title={b === null ? t("Veri yok") : uptimePct(b)}
          className={`flex-1 rounded-[2px] ${b === null ? "bg-surface-2" : b >= 0.999 ? "bg-ok/70" : b >= 0.9 ? "bg-warn/80" : "bg-danger/80"}`}
        />
      ))}
    </div>
  );
}
