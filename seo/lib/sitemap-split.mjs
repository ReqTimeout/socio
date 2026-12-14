/**
 * seo/lib/sitemap-split.mjs — pecah sitemap mengikut jenis halaman.
 *
 * Kenapa: satu `sitemap-0.xml` mencampur halaman uang, blog, dan utilitas.
 * GSC jadi tidak bisa membaca mana kelompok yang gagal; Google juga mendapat
 * satu sinyal rata untuk niat komersial yang sangat berbeda. Pecahan memberi
 * tiap kelompok indeks + lastmod sendiri.
 *
 * Modul ini PURE (tanpa FS) supaya bisa diuji. Penulisan/pemadaman fail ada di
 * `seo/fix-sitemap.mjs` (langkah terakhir `pnpm --filter landing build`).
 *
 * Invariant fail-closed:
 *   1. Partisi menyeluruh — setiap blok masuk tepat satu anak.
 *   2. Tidak ada `<loc>` duplikat.
 *   3. Tiap anak <= 50.000 `<url>`.
 *   4. Struktur `<urlset>` utuh; tidak ada bait di luar blok `<url>`.
 *   5. Setiap `<loc>` URL absolut http(s), satu origin.
 */

/** Had keras sitemaps.org. */
export const SITEMAP_LIMIT = 50_000;

/**
 * Urutan = prioritas crawl. Halaman uang dulu, blog, core terakhir sebagai
 * penampung. First-match-wins.
 */
export const SPLIT_FILES = [
  {
    file: "sitemap-money-id.xml",
    kind: "money-id",
    re: /^\/(?:beli-|jasa-|smm-panel)/,
  },
  {
    file: "sitemap-money-en.xml",
    kind: "money-en",
    re: /^\/en\/(?:beli-|buy-|jasa-|smm-panel)/,
  },
  { file: "sitemap-blog-id.xml", kind: "blog-id", re: /^\/blog\/[^/]+\/?$/ },
  {
    file: "sitemap-blog-en.xml",
    kind: "blog-en",
    re: /^\/en\/blog\/[^/]+\/?$/,
  },
  { file: "sitemap-core.xml", kind: "core", re: null },
];

/** @astrojs/sitemap menulis sitemap-0.xml; N>1 belum pernah terjadi. */
export const SPLIT_SOURCE = "sitemap-0.xml";
export const NEWS_FILE = "news-sitemap.xml";
export const SPLIT_NAMES = SPLIT_FILES.map((s) => s.file);

export function isSitemapChild(file) {
  return SPLIT_NAMES.includes(file) || /^sitemap-\d+\.xml$/.test(file);
}

export function isIndexable(file) {
  return isSitemapChild(file) || file === NEWS_FILE;
}

/** pathname → bagian. `pathname` harus mulai dengan `/`. */
export function classifyPath(pathname) {
  const p = String(pathname || "");
  for (const s of SPLIT_FILES) {
    if (!s.re || s.re.test(p)) return { file: s.file, kind: s.kind };
  }
  return { file: "sitemap-core.xml", kind: "core" };
}

export function splitUrlset(xml) {
  const src = String(xml ?? "");

  const head = src.match(/^[\s\S]*?<urlset[^>]*>/);
  if (!head) throw new Error("splitUrlset: tag <urlset> tidak ditemukan");
  const header = head[0];

  const tailMatch = src.match(/(\s*<\/urlset>[\s\S]*)$/);
  if (!tailMatch)
    throw new Error("splitUrlset: penutup </urlset> tidak ditemukan");
  const tail = tailMatch[1];
  if (header.length + tail.length > src.length) {
    throw new Error("splitUrlset: <urlset> pembuka/penutup bertumpuk");
  }
  const body = src.slice(header.length, src.length - tail.length);

  const blockRe = /<url>[\s\S]*?<\/url>/g;
  const blocks = [...body.matchAll(blockRe)].map((m) => m[0]);
  if (!blocks.length)
    throw new Error("splitUrlset: 0 blok <url> — sitemap kosong");

  const sisa = body.replace(blockRe, "");
  if (sisa.trim() !== "") {
    throw new Error(
      `splitUrlset: ${sisa.trim().length} bait di luar <url> — struktur tak dijangka`,
    );
  }

  const buckets = new Map(SPLIT_FILES.map((s) => [s.file, []]));
  const locs = new Set();
  const paths = new Map();
  const perKind = Object.fromEntries(SPLIT_FILES.map((s) => [s.kind, 0]));
  let pathDupes = 0;
  let base = null;

  for (const b of blocks) {
    const m = b.match(/<loc>([^<]*)<\/loc>/);
    if (!m)
      throw new Error(`splitUrlset: blok tanpa <loc>: "${b.slice(0, 90)}"`);
    const loc = m[1].trim();
    let url;
    try {
      url = new URL(loc);
    } catch {
      throw new Error(`splitUrlset: <loc> bukan URL absolut: "${loc}"`);
    }
    if (!/^https?:$/.test(url.protocol)) {
      throw new Error(`splitUrlset: skema bukan http(s): "${loc}"`);
    }
    if (locs.has(loc)) throw new Error(`splitUrlset: <loc> duplikat: "${loc}"`);
    locs.add(loc);
    if (base === null) base = url.origin;
    else if (url.origin !== base) {
      throw new Error(`splitUrlset: dua origin: "${base}" vs "${url.origin}"`);
    }

    const norm = url.pathname.replace(/\/+$/, "") || "/";
    if (paths.has(norm)) {
      pathDupes += 1;
      console.error(`splitUrlset: AMARAN path duplikat: ${norm}`);
    } else {
      paths.set(norm, classifyPath(url.pathname).file);
    }

    const { file, kind } = classifyPath(url.pathname);
    perKind[kind] += 1;
    buckets.get(file).push({ block: b, path: url.pathname });
  }

  const children = [];
  let total = 0;
  for (const s of SPLIT_FILES) {
    const list = buckets.get(s.file);
    if (!list.length) continue;
    if (list.length > SITEMAP_LIMIT) {
      throw new Error(
        `splitUrlset: ${s.file} ${list.length} URL > ${SITEMAP_LIMIT}`,
      );
    }
    children.push({
      file: s.file,
      kind: s.kind,
      count: list.length,
      xml: header + list.map((x) => x.block).join("") + tail,
      paths: list.map((x) => x.path),
    });
    total += list.length;
  }

  if (total !== blocks.length) {
    throw new Error(
      `splitUrlset: ${total} != ${blocks.length} — URL akan hilang`,
    );
  }
  if (locs.size !== blocks.length) {
    throw new Error(
      `splitUrlset: ${locs.size} loc unik untuk ${blocks.length} blok`,
    );
  }
  for (const c of children) {
    const n = (c.xml.match(/<url>/g) || []).length;
    if (n !== c.count)
      throw new Error(`splitUrlset: ${c.file} ${n} != ${c.count}`);
  }

  return {
    children,
    stats: {
      blocks: blocks.length,
      uniqueLocs: locs.size,
      pathDupes,
      total,
      perKind,
    },
    header,
    base,
  };
}

export function buildIndexXml({ files, base, buildDate }) {
  const list = Array.isArray(files) ? files.filter(Boolean) : [];
  if (!list.length) throw new Error("buildIndexXml: daftar fail kosong");
  if (!base) throw new Error("buildIndexXml: base tidak diketahui");
  let origin;
  try {
    origin = new URL(base).origin;
  } catch {
    throw new Error(`buildIndexXml: base bukan URL absolut: "${base}"`);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(buildDate || ""))) {
    throw new Error(
      `buildIndexXml: buildDate bukan YYYY-MM-DD: "${buildDate}"`,
    );
  }
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    list
      .map(
        (f) =>
          `  <sitemap><loc>${origin}/${f}</loc><lastmod>${buildDate}</lastmod></sitemap>`,
      )
      .join("\n") +
    `\n</sitemapindex>\n`
  );
}

/** money → blog → core → legacy `sitemap-N.xml` → news. */
export function orderIndexFiles(present, opts = {}) {
  const newsFile = opts.newsFile || NEWS_FILE;
  const have = new Set(present);
  const out = SPLIT_NAMES.filter((f) => have.has(f));
  const legacy = [...have]
    .filter((f) => /^sitemap-\d+\.xml$/.test(f) && !out.includes(f))
    .sort();
  out.push(...legacy);
  if (have.has(newsFile)) out.push(newsFile);
  return out;
}
