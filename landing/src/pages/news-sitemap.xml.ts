import { getCollection } from "astro:content";
import { SITE_URL } from "../lib/i18n";

// Google News sitemap — artikel yang terbit ≤48 jam dari waktu BUILD.
//
// Google News/Discover memberi bobot pada freshness; sitemap biasa tidak
// membedakan "baru" vs "lama". Build landing berjalan setiap publish, jadi
// build time ≈ slot publish — artikel 2 hari terakhir selalu tercakup.
//
// Batas resmi: ≤1.000 URL per news sitemap. Format:
// http://www.google.com/schemas/sitemap-news/0.9 (namespace `news:`).
const WINDOW_MS = 48 * 3600 * 1000;
const MAX_URLS = 1000;

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export async function GET() {
  const now = Date.now();
  const posts = (await getCollection("blog", ({ data }) => !data.draft))
    .filter((p) => now - p.data.pubDate.valueOf() <= WINDOW_MS)
    .sort((a, b) => b.data.pubDate.valueOf() - a.data.pubDate.valueOf())
    .slice(0, MAX_URLS);

  const urls = posts.map((p) => {
    const loc =
      p.data.lang === "en"
        ? `${SITE_URL}/en/blog/${p.id}/`
        : `${SITE_URL}/blog/${p.id}/`;
    const lang = p.data.lang === "en" ? "en" : "id";
    return [
      "  <url>",
      `    <loc>${loc}</loc>`,
      "    <news:news>",
      "      <news:publication>",
      `        <news:name>${esc("Socio.id")}</news:name>`,
      `        <news:language>${lang}</news:language>`,
      "      </news:publication>",
      `      <news:publication_date>${p.data.pubDate.toISOString()}</news:publication_date>`,
      `      <news:title>${esc(p.data.title)}</news:title>`,
      "    </news:news>",
      "  </url>",
    ].join("\n");
  });

  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">',
    ...(urls.length ? [urls.join("\n")] : []),
    "</urlset>",
    "",
  ].join("\n");

  return new Response(xml, {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      // News sitemap dibaca crawler — cache pendek supaya selalu segar.
      "Cache-Control": "public, max-age=1800",
    },
  });
}
