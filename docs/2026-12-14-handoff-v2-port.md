# Handoff v2 — Port socio.my → socio.id (14 Des 2026)

Sumber: `socio.my/_handoff/2026-12-14-socio-id-port-from-socio-my.md` @ `17840086`.
Audit ulang `socio.id` dilakukan pada HEAD `f87e94c` (di atas `febf601`); working
tree masih WIP ±1.600 file dan **tidak** direset.

## Status per item

| Item                        | Status                   | Catatan                                                              |
| --------------------------- | ------------------------ | -------------------------------------------------------------------- |
| Order F1–F12                | **DONE sebelumnya**      | `packages/core/src/order-input.ts`; tidak di-port ulang              |
| F6 `username_input` + admin | **DONE**                 | sudah live `f87e94c`; admin “Username / sumber”                      |
| §2 Fix 413 upload bukti     | **DONE**                 | `BODY_SIZE_LIMIT=10M` + `compress-image.ts` + `use:enhance` kompres  |
| §3 Google Ads conversion    | **KODE SIAP, ENV-GATED** | butuh `PUBLIC_GADS_AW_ID` + `PUBLIC_GADS_CONVERSION_LABEL` milik .id |
| §4 `/langganan`             | **DONE**                 | read-only, status provider live, nav sidebar + akun mobile           |
| §5.1 Sitemap split + news   | **DONE**                 | money/blog/core + `news-sitemap.xml`; filter + priority              |
| §5.2 Robots Content-Signal  | **DONE**                 | `Content-Signal` + sitemap index/news + allowlist AI tetap           |
| §5.3 Crawl bridge           | **DONE (hub/money)**     | manifest GSC + komponen di `/`, `/layanan`, money page               |

## Keputusan & batasan

- **Tidak ada test order uang nyata.** Tidak ada konversi Ads palsu.
- **Google Ads belum aktif** karena akun Google Ads yang terhubung hanya
  `Beriklan Ads`, `Beriklan Agency`, `Menantu Resort` — bukan akun socio.id.
  Jangan salin AW ID/label .my. Isi env di atas setelah owner membuat conversion
  action `socio.id - Registration Reseller` (SIGNUP, ONE_PER_CLICK, 30 hari).
- Consent Ads: default granted bila belum ada pilihan; `socio_consent=essential`
  = denied. Landing memakai linker `socio.id` ↔ `app.socio.id` + teruskan
  `?gclid` ke link app. App mem-fire conversion hanya saat
  `/login?registered=reseller`, dengan guard sessionStorage.
- Sitemap split: `sitemap-money-id.xml`, `sitemap-money-en.xml` (bila ada),
  `sitemap-blog-id.xml`, `sitemap-blog-en.xml` (bila ada), `sitemap-core.xml`,
  lalu `news-sitemap.xml` di indeks. `sitemap-0.xml` dihapus hanya setelah
  indeks baru ditulis dan semua invariant partisi lulus.
- `landing/src/pages/blog/[slug].astro` dan `ArticlePage.astro` masih WIP
  (untracked) — **tidak disentuh**; crawl bridge dipasang di hub money/halaman
  uang. Integrasi blog menyusul saat WIP itu stabil.
- Manifest crawl bridge dibuat dari `seo/state.json` lokal (2 indexed, 1503
  pending). Refresh dari state GSC produksi sebelum mengukur coverage.

## Verifikasi

- `pnpm --filter app check` — 0 error.
- `pnpm --filter app build` — sukses.
- `pnpm --filter @socio/core test` — seluruh suite lulus.
- `pnpm --filter landing check` — 0 error (30 hint lama).
- `pnpm --filter landing build` — sukses; 1.502 URL dipecah; index berisi
  money/blog/core/news; `news-sitemap.xml` 200 (kosong bila tiada artikel 48 jam).
- Sitemap idempoten: run kedua `seo/fix-sitemap.mjs` tidak mengubah bait.
- **Tiada test order / upload bukti produksi** (butuh akun & deposit nyata).

## Deploy app

- Commit `7353505`; Coolify `yvyawoeuzk6uogqnurr91hg7` — **finished**.
- Container `nqsjafrei6k8dkup1pxkcuwf-20261214T082213`; `BODY_SIZE_LIMIT=10M`
  terverifikasi; chunk `/langganan` + `gads` ada di build.
- Live: `/` 303, `/api/v1` 200, `/langganan` 303 (redirect login), `/saldo/top-up` 303. Tidak ada test order.

## Deploy landing (Cloudflare Pages)

- Build `pnpm --filter landing build` — sukses; 1.619 halaman; sitemap dipecah
  money 44 / blog 1.394 / core 64 + news; `sitemap-0.xml` dihapus setelah indeks
  aman.
- Deploy direct upload: Pages production `6b54911e-b61c-4e09-a483-3f247be72472`
  (`https://6b54911e.socio-id.pages.dev`) — **production**; 1.924 file terunggah.
- Live `https://socio.id`: `/` 200, `robots.txt` 200 (`Content-Signal` +
  sitemap index/news), `sitemap-index.xml` 200 (money → blog → core → news),
  `news-sitemap.xml` 200, crawl boost “Panduan terkait” muncul di homepage.
- `/layanan` & money page 308 → trailing slash → 200.

## Sisa / blocker

1. Isi `PUBLIC_GADS_AW_ID`, `PUBLIC_GADS_CONVERSION_LABEL`,
   `PUBLIC_GADS_CONVERSION_VALUE` milik socio.id → baru tag/conversion hidup.
2. Refresh `seo/indexed-urls.json` dari GSC produksi (`SEO_STATE_PATH=... node
seo/crawl-bridge.mjs`) sebelum mengukur crawl bridge.
3. Integrasi crawl bridge ke blog setelah WIP `ArticlePage.astro` di-commit.
4. Uji upload bukti 3MB (bukan order) setelah deploy dengan akun uji.
