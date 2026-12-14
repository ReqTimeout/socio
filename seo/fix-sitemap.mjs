#!/usr/bin/env node
/**
 * B10: lastmod JUJUR untuk sitemap — rewrite <lastmod> di dist/sitemap-*.xml
 * dari frontmatter MDX (updated ?? pubDate) untuk /blog/<slug>/,
 * /en/blog/<slug>/ dan dari prices.json syncedAt untuk money pages. Selain itu
 * = build date (default @astrojs/sitemap, dibiarkan).
 *
 * ID/EN: artikel yang punya pasangan terjemahan (translationKey/translationOf
 * atau slug legacy -en) mendapat <xhtml:link rel="alternate"> resiprokal +
 * x-default ke versi ID. Arsip /blog/ dan /en/blog/ juga saling menunjuk.
 *
 * Dipanggil post-build:  pnpm --filter landing build
 * (script build landing = `astro build && node ../seo/fix-sitemap.mjs`).
 * Idempotent. Exit 1 kalau dist/sitemap tidak ditemukan (build gate).
 */

import {
  readFileSync,
  writeFileSync,
  readdirSync,
  existsSync,
  unlinkSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  isPublishedSource,
  listArticleEntries,
  readArticle,
} from "./paths.mjs";
import {
  blogArchiveHreflang,
  blogHreflang,
} from "../landing/src/lib/blog-hreflang.mjs";
import {
  SPLIT_SOURCE,
  SPLIT_NAMES,
  isSitemapChild,
  isIndexable,
  splitUrlset,
  buildIndexXml,
  orderIndexFiles,
} from "./lib/sitemap-split.mjs";

const SEO_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(SEO_DIR);
const DIST = join(ROOT, "landing", "dist");
const XHTML_NS = "http://www.w3.org/1999/xhtml";

function frontmatterField(source, name) {
  const fm = source.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fm) return undefined;
  const m = fm[1].match(new RegExp(`^${name}:\\s*(.+)$`, "m"));
  return m ? m[1].trim().replace(/^["']|["']$/g, "") : undefined;
}

function frontmatterDates(slug) {
  const article = readArticle(slug);
  if (!article || !isPublishedSource(article.source)) return null;
  const src = article.source;
  const m = src.match(/^---\n([\s\S]*?)\n---/);
  if (!m) return null;
  const pub = m[1].match(/^pubDate:\s*(\d{4}-\d{2}-\d{2})/m)?.[1] ?? null;
  const upd = m[1].match(/^updated:\s*(\d{4}-\d{2}-\d{2})/m)?.[1] ?? null;
  return upd ?? pub;
}

function moneyLastmod() {
  try {
    const prices = JSON.parse(
      readFileSync(join(ROOT, "landing", "src", "data", "prices.json"), "utf8"),
    );
    const d = String(prices.syncedAt ?? "").slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
  } catch {
    return null;
  }
}

function publishedEntries() {
  const entries = [];
  for (const item of listArticleEntries()) {
    if (item.location !== "blog") continue;
    let source;
    try {
      source = readFileSync(item.path, "utf8");
    } catch {
      continue;
    }
    if (!isPublishedSource(source)) continue;
    entries.push({
      id: item.slug,
      data: {
        lang: frontmatterField(source, "lang") === "en" ? "en" : "id",
        draft: false,
        translationKey: frontmatterField(source, "translationKey"),
        translationOf: frontmatterField(source, "translationOf"),
      },
    });
  }
  return entries;
}

const entries = publishedEntries();
const entryById = new Map(entries.map((entry) => [entry.id, entry]));

function alternatesFor(pathname, locSet) {
  const article = pathname.match(/^\/(?:en\/)?blog\/([^/]+)\/?$/);
  if (article && article[1] !== "page") {
    const entry = entryById.get(article[1]);
    return entry ? blogHreflang(entry, entries) : [];
  }
  const archive = pathname.match(/^\/(?:en\/)?blog(?:\/page\/(\d+))?\/?$/);
  if (archive) {
    const page = Number(archive[1] ?? 1);
    const idPath = page > 1 ? `/blog/page/${page}` : "/blog";
    const enPath = page > 1 ? `/en/blog/page/${page}` : "/en/blog";
    return locSet.has(idPath) && locSet.has(enPath)
      ? blogArchiveHreflang(page)
      : [];
  }
  const city = pathname.match(/^\/(?:en\/)?kota\/([^/]+)\/?$/);
  if (city) {
    const idPath = `/kota/${city[1]}`;
    const enPath = `/en/kota/${city[1]}`;
    if (!locSet.has(idPath) || !locSet.has(enPath)) return [];
    const id = `https://socio.id${idPath}`;
    return [
      { hreflang: "id", href: id },
      { hreflang: "en", href: `https://socio.id${enPath}` },
      { hreflang: "x-default", href: id },
    ];
  }
  const industry = pathname.match(/^\/(?:en\/)?industri(?:\/([^/]+))?\/?$/);
  if (industry) {
    const suffix = industry[1] ? `/${industry[1]}` : "";
    const idPath = `/industri${suffix}`;
    const enPath = `/en/industri${suffix}`;
    if (!locSet.has(idPath) || !locSet.has(enPath)) return [];
    const id = `https://socio.id${idPath}`;
    return [
      { hreflang: "id", href: id },
      { hreflang: "en", href: `https://socio.id${enPath}` },
      { hreflang: "x-default", href: id },
    ];
  }
  return [];
}

function lastmodFor(pathname) {
  const blog = pathname.match(/^\/(?:en\/)?blog\/([^/]+)\/?$/);
  if (blog && blog[1] !== "page") {
    // /blog/ — halaman arsip: biarkan build date (selalu berubah saat publish)
    return frontmatterDates(blog[1]);
  }
  if (
    pathname.startsWith("/beli-") ||
    pathname.startsWith("/smm-panel-") ||
    pathname === "/layanan" ||
    pathname === "/layanan/" ||
    pathname === "/reseller" ||
    pathname === "/reseller/"
  ) {
    return moneyLastmod();
  }
  return null; // biarkan default build
}

const files = existsSync(DIST) ? readdirSync(DIST).filter(isSitemapChild) : [];
if (files.length === 0) {
  console.error(
    "fix-sitemap: dist/sitemap-*.xml tidak ditemukan — build gagal?",
  );
  process.exit(1);
}

const locSet = new Set();
for (const f of files) {
  const xml = readFileSync(join(DIST, f), "utf8");
  for (const m of xml.matchAll(/<loc>(https:\/\/socio\.id([^<]*))<\/loc>/g)) {
    locSet.add(m[2].replace(/\/$/, "") || "/");
  }
}

let changed = 0;
for (const f of files) {
  const p = join(DIST, f);
  let xml = readFileSync(p, "utf8");
  if (!xml.includes("xmlns:xhtml=")) {
    xml = xml.replace(/<urlset\b/, `<urlset xmlns:xhtml="${XHTML_NS}"`);
  }
  // @astrojs/sitemap default TIDAK menulis <lastmod> — sisipkan yang jujur
  // untuk artikel blog + money pages; URL lain dibiarkan tanpa lastmod.
  // Elemen anak lain (mis. <image:image> dari serializer banner J4) ikut
  // dipertahankan apa adanya, hanya <lastmod>/<xhtml:link> lama yang diganti.
  const out = xml.replace(
    /<url>\s*<loc>(https:\/\/socio\.id([^<]*))<\/loc>([\s\S]*?)<\/url>/g,
    (full, loc, pathname, rest) => {
      const cleanPath = pathname.replace(/\/$/, "") || "/";
      const honest = lastmodFor(cleanPath);
      const alternates = alternatesFor(cleanPath, locSet);
      const keep = rest
        .replace(/<lastmod>[^<]*<\/lastmod>/g, "")
        .replace(/<xhtml:link\b[^>]*\/?>(?:<\/xhtml:link>)?/g, "")
        .trim();
      const altXml = alternates
        .map(
          (alternate) =>
            `<xhtml:link rel="alternate" hreflang="${alternate.hreflang}" href="${alternate.href}"/>`,
        )
        .join("");
      const lastmodXml = honest ? `<lastmod>${honest}</lastmod>` : "";
      if (full === `<url><loc>${loc}</loc>${lastmodXml}${altXml}${keep}</url>`)
        return full;
      changed++;
      return `<url><loc>${loc}</loc>${lastmodXml}${altXml}${keep}</url>`;
    },
  );
  if (out !== xml) writeFileSync(p, out);
}
console.log(`fix-sitemap: ${changed} URL diperbarui (${files.join(", ")})`);

// ── Pecah sitemap mengikuti jenis halaman ─────────────────────────────────
// Semua invariant lastmod/image/hreflang sudah ditulis di atas; blok <url>
// dipindahkan byte-for-byte ke anak. Fail-closed: kalau partisi tidak utuh,
// build gagal dan sitemap-0.xml dibiarkan sebagai satu-satunya peta.
{
  const srcPath = join(DIST, SPLIT_SOURCE);
  const haveChildren = SPLIT_NAMES.filter((f) => existsSync(join(DIST, f)));
  if (existsSync(srcPath)) {
    let split;
    try {
      split = splitUrlset(readFileSync(srcPath, "utf8"));
    } catch (e) {
      console.error(`fix-sitemap: PECAHAN GAGAL — ${e.message}`);
      process.exit(1);
    }
    for (const c of split.children) writeFileSync(join(DIST, c.file), c.xml);
    console.log(
      `fix-sitemap: ${SPLIT_SOURCE} dipecah → ` +
        split.children.map((c) => `${c.kind} ${c.count}`).join(" · ") +
        ` · jumlah ${split.stats.total}/${split.stats.blocks}`,
    );
  } else if (haveChildren.length) {
    // Larian semula tanpa astro build: anak sudah ada, jangan pecah dua kali.
    console.log(
      `fix-sitemap: ${SPLIT_SOURCE} tiada — anak sedia ada (${haveChildren.length})`,
    );
  }
}

/** Origin sitemap dari <loc> pertama — jangan hardcode host. */
function detectOrigin(names) {
  for (const f of names) {
    const p = join(DIST, f);
    if (!existsSync(p)) continue;
    const m = readFileSync(p, "utf8").match(/<loc>(https?:\/\/[^<]+)<\/loc>/);
    if (!m) continue;
    try {
      return new URL(m[1]).origin;
    } catch {
      /* fail berikutnya */
    }
  }
  return null;
}

// ── Index sitemap: money-first, news terakhir ─────────────────────────────
{
  const idxPath = join(DIST, "sitemap-index.xml");
  const present = readdirSync(DIST).filter(isIndexable);
  const splitDone = SPLIT_NAMES.some((f) => present.includes(f));
  const listed = present.filter((f) => !(splitDone && f === SPLIT_SOURCE));
  const entries = orderIndexFiles(listed);
  const base = detectOrigin(entries);
  let indexSafe = false;
  if (!base) {
    console.error(
      "fix-sitemap: AMARAN — origin sitemap tidak terdeteksi; index tidak ditulis",
    );
  } else if (existsSync(idxPath)) {
    writeFileSync(
      idxPath,
      buildIndexXml({
        files: entries,
        base,
        buildDate: new Date().toISOString().slice(0, 10),
      }),
    );
    indexSafe = true;
    console.log(`fix-sitemap: index ditulis ulang → ${entries.join(", ")}`);
  }
  if (splitDone && indexSafe && existsSync(join(DIST, SPLIT_SOURCE))) {
    unlinkSync(join(DIST, SPLIT_SOURCE));
    console.log(
      `fix-sitemap: ${SPLIT_SOURCE} dihapus — digantikan ${SPLIT_NAMES.length} anak`,
    );
  }
}
