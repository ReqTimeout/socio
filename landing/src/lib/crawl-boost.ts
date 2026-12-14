import manifest from "../../../seo/indexed-urls.json";

/**
 * Jembatan crawl dari halaman yang SUDAH terindeks.
 *
 * Halaman hanya memasang blok "Panduan terkait" bila URL-nya ada di manifest
 * indexed (GSC PASS). Tautan dipilih dari priority (belum terindeks) dengan
 * skor tumpang tindih judul/deskripsi, jadi pembaca tetap mendapat tautan
 * relevan — bukan link farm.
 */

type BridgeManifest = {
  indexed?: string[];
  priority?: string[];
  bridgeCap?: number;
};

const data = manifest as unknown as BridgeManifest;
const INDEXED = new Set<string>(data.indexed ?? []);
const PRIORITY: string[] = data.priority ?? [];
const LINK_CAP = Number(data.bridgeCap) || 5;

const STOP = new Set([
  "yang",
  "dan",
  "dari",
  "untuk",
  "dengan",
  "pada",
  "adalah",
  "panduan",
  "cara",
  "harga",
  "berapa",
  "terbaik",
  "murah",
  "lengkap",
  "indonesia",
  "socio",
  "panel",
]);

function tokens(s: string): Set<string> {
  return new Set(
    (s.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((w) => !STOP.has(w)),
  );
}

function labelOf(href: string): string {
  const last = href.split("/").filter(Boolean).pop() ?? href;
  return last.replace(/-/g, " ");
}

export interface CrawlBoostLink {
  href: string;
  label: string;
}

export function crawlBoostLinks(
  currentPath: string,
  title: string,
  description: string,
  isEn: boolean,
  excludeHref = "",
): CrawlBoostLink[] {
  if (!INDEXED.has(currentPath)) return [];
  const words = tokens(`${title} ${description}`);
  if (!words.size) return [];

  const hub =
    currentPath === "/" ||
    currentPath === "/layanan/" ||
    currentPath === "/en/layanan/";
  const scored = PRIORITY.filter((p) => p.startsWith("/en/") === isEn)
    .filter((p) => p !== currentPath && p !== excludeHref)
    .map((href) => {
      const parts = href
        .replace(/^\/(en\/)?/, "")
        .replace(/\/$/, "")
        .split(/[-/]/);
      const score = parts.reduce((n, part) => n + (words.has(part) ? 3 : 0), 0);
      return { href, score };
    })
    .filter((x) => x.score >= 3)
    .sort((a, b) => b.score - a.score || a.href.localeCompare(b.href))
    .slice(0, LINK_CAP);

  // Hub tanpa kecocokan token (home/layanan) tetap memberi jalur ke halaman
  // uang teratas — ini blok navigasi relevan, bukan link farm.
  const pick = scored.length
    ? scored
    : hub
      ? PRIORITY.filter(
          (p) => p.startsWith("/en/") === isEn && p !== currentPath,
        )
          .slice(0, LINK_CAP)
          .map((href) => ({ href, score: 0 }))
      : [];

  return pick.map((x) => ({ href: x.href, label: labelOf(x.href) }));
}
