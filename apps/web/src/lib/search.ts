import type { ReactNode } from "react";

export type Command = {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon: ReactNode;
  /** Etikette görünmeyen ama aranabilen sözcükler (kısa ad, alan adları, motor). */
  words: string[];
  run: () => void;
  /** Canlıyı etkileyen işlem: ikinci bir onay ister. */
  confirm?: boolean;
  /** Bir uygulamanın işlemi: yalnız o uygulama açıkça arandığında listelenir. */
  actionOf?: string;
};

const ASCII: Record<string, string> = { ı: "i", ş: "s", ğ: "g", ü: "u", ö: "o", ç: "c" };

/** Türkçe harf ve büyük/küçük farkı gözetmeden karşılaştırma: "GÜVENLİK", "guvenlik" ve "güvenlik" aynıdır. */
export const fold = (s: string) =>
  s
    .toLocaleLowerCase("tr")
    .replace(/[ışğüöç]/g, (c) => ASCII[c]!)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

const MAX = 14;

/**
 * Sorgunun her sözcüğü komutun bir yerinde geçmeli. Etiketin başında geçen önce gelir. Arama boşken uygulamalar ve
 * sayfalar; uygulama işlemleri (loglar, deploy...) tek uygulama kaldığında ya da işlemin adı da yazıldığında görünür.
 */
export function rankCommands(commands: Command[], query: string): Command[] {
  const tokens = fold(query).split(/\s+/).filter(Boolean);
  if (!tokens.length) {
    const top = commands.filter((c) => !c.actionOf);
    const firstGroup = top[0]?.group;
    const first = top.filter((c) => c.group === firstGroup).slice(0, 6);
    return [...first, ...top.filter((c) => c.id.startsWith("page-") && c.group !== firstGroup)];
  }
  const score = (c: Command) => {
    const label = fold(c.label);
    const all = fold([c.label, c.hint ?? "", ...c.words].join(" "));
    if (!tokens.every((tk) => all.includes(tk))) return 0;
    const q = tokens.join(" ");
    return label === q ? 5 : label.startsWith(q) ? 4 : label.split(/[\s\-_.]+/).some((w) => w.startsWith(tokens[0]!)) ? 3 : 2;
  };
  const scored = commands.map((c) => ({ c, s: score(c) })).filter((x) => x.s > 0);
  const withActions = new Set(commands.map((c) => c.actionOf));
  const apps = scored.filter((x) => withActions.has(x.c.id));
  const only = apps.length === 1 ? apps[0]!.c.id : null;
  const kept = scored.filter(({ c }) => !c.actionOf || c.actionOf === only || tokens.some((tk) => fold(c.label).includes(tk)));
  // Aynı grup bölünmesin: gruplar en iyi sonuçlarına göre, grup içi puana göre sıralanır.
  const best = new Map<string, number>();
  for (const { c, s } of kept) best.set(c.group, Math.max(best.get(c.group) ?? 0, s));
  const order = [...best.keys()];
  return kept
    .sort((a, b) => best.get(b.c.group)! - best.get(a.c.group)! || order.indexOf(a.c.group) - order.indexOf(b.c.group) || b.s - a.s)
    .slice(0, MAX)
    .map((x) => x.c);
}
