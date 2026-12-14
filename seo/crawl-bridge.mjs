#!/usr/bin/env node
/**
 * seo/crawl-bridge.mjs — manifest jembatan crawl untuk landing socio.id.
 *
 * Halaman yang SUDAH terindeks (GSC PASS) menjadi sumber tautan internal ke
 * halaman yang BELUM terindeks. Ini bukan jaminan indeks; hanya jalur crawl
 * tambahan dari halaman yang Google sudah kenal.
 *
 * Sumber:
 *   - status indeks: seo/state.json → gsc.inspections (verdict PASS)
 *   - daftar URL: landing/dist/sitemap-*.xml (hasil build sebelumnya)
 *
 * Output: seo/indexed-urls.json (dibaca landing/src/lib/crawl-boost.ts saat
 * build). Aman dijalankan berulang; manifest ditulis ulang.
 *
 * Guna:
 *   node seo/crawl-bridge.mjs
 */
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const STATE = process.env.SEO_STATE_PATH || join(ROOT, "seo", "state.json");
const DIST = join(ROOT, "landing", "dist");
const OUT = join(ROOT, "seo", "indexed-urls.json");
const SITE = "https://socio.id";
const BRIDGE_CAP = 5;

function norm(p) {
  const s = String(p || "").trim();
  if (!s) return "/";
  return s === "/" ? "/" : `${s.replace(/\/+$/, "")}/`;
}

function state() {
  try {
    return JSON.parse(readFileSync(STATE, "utf8")) || {};
  } catch {
    return {};
  }
}

function indexedPaths() {
  const st = state();
  const out = new Set();
  for (const [url, rec] of Object.entries(st.gsc?.inspections ?? {})) {
    if (!rec || typeof rec !== "object") continue;
    if (rec.verdict !== "PASS") continue;
    try {
      out.add(norm(new URL(url).pathname));
    } catch {
      /* skip URL rusak */
    }
  }
  return out;
}

function sitemapPaths() {
  if (!existsSync(DIST)) return [];
  const files = readdirSync(DIST).filter((f) =>
    /^(sitemap-.+\.xml|news-sitemap\.xml)$/.test(f),
  );
  const out = new Set();
  for (const f of files) {
    const xml = readFileSync(join(DIST, f), "utf8");
    for (const m of xml.matchAll(/<loc>(https?:\/\/[^<]+)<\/loc>/g)) {
      try {
        out.add(norm(new URL(m[1]).pathname));
      } catch {
        /* skip */
      }
    }
  }
  return [...out].filter((p) => p.startsWith("/") && !p.startsWith("/api/"));
}

function isMoney(p) {
  return /^\/(?:en\/)?(?:beli-|buy-|jasa-|smm-panel|layanan|reseller)/.test(p);
}

function isBlog(p) {
  return /^\/(?:en\/)?blog\/[^/]+\/$/.test(p);
}

const indexed = indexedPaths();
const all = sitemapPaths();
const pending = all
  .filter((p) => !indexed.has(p))
  .filter((p) => p !== "/" && p !== "/privacy/" && p !== "/tos/")
  .sort((a, b) => {
    const ma = isMoney(a) ? 0 : isBlog(a) ? 1 : 2;
    const mb = isMoney(b) ? 0 : isBlog(b) ? 1 : 2;
    return ma - mb || a.localeCompare(b);
  });

const manifest = {
  generatedAt: new Date().toISOString().slice(0, 10),
  source: "GSC inspections + sitemap build",
  bridgeCap: BRIDGE_CAP,
  stats: {
    inspected: Object.keys(state().gsc?.inspections ?? {}).length,
    indexed: indexed.size,
    sitemap: all.length,
    pending: pending.length,
  },
  indexed: [...indexed].sort(),
  priority: pending,
};

writeFileSync(OUT, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(
  `crawl-bridge: indexed ${manifest.stats.indexed} · pending ${manifest.stats.pending} → ${OUT}`,
);
