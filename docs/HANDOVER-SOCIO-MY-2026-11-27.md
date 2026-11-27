# Handover socio.my → socio.id — semua update yang harus diimplementasikan

**Tanggal:** 27 Nov 2026 (UTC)
**Source repo:** `/Volumes/miniex/Users/maabook/web-project/socio.my/repo`
**Source HEAD:** `dc6daccd`
**Target repo:** `/Volumes/miniex/Users/maabook/web-project/socio.id`
**Target branch saat handover:** `deploy/refill-only`
**Status untuk agent socio.id:** **BELUM DITERAPKAN**. Dokumen ini adalah backlog wajib, bukan klaim bahwa socio.id sudah memiliki fitur tersebut.

## 1. Tujuan

Semua fitur, perbaikan engine, desain, automation, dan operasional yang dikerjakan di socio.my pada 26–27 Nov 2026 harus dipelajari dan diimplementasikan ulang di socio.id oleh agent coding socio.id nanti.

Jangan menyalin data mentah antara repo. Port **pola, komponen, guard, test, dan workflow**; sesuaikan dengan domain, locale, currency, kota, database, dan deployment socio.id.

## 2. Aturan adaptasi wajib

| Aspek | socio.my | socio.id |
|---|---|---|
| Domain | `socio.my`, `app.socio.my` | `socio.id`, `app.socio.id` |
| Locale utama | `ms` | gunakan konvensi locale socio.id (`id` bila schema memang memakai `id`) |
| Locale kedua | `en` | `en` |
| Currency | `RM` / MYR | `IDR` |
| Geo | 8 kota Malaysia + negeri | kota/provinsi Indonesia |
| GSC property | `sc-domain:socio.my` | `sc-domain:socio.id` |
| Pages project | `socio-my` | `socio-id` |
| Coolify app | `socio-my-app` | app socio.id sesuai runbook; jangan sentuh UUID socio.my |
| SEO runner | `socio-my-seo-runner` | runner socio.id sesuai runbook; jangan campur volume/state |
| IndexNow key | key socio.my | key socio.id |
| Queue/cache/state | data socio.my | jangan copy; regenerate dari source socio.id |

Larangan keras:
- Jangan mengubah app `.my` dari repo `.id`.
- Jangan mengubah app `.id` dari repo `.my`.
- Jangan copy API token, service account, password, cookie, atau secret.
- Jangan copy `queue.json`, cache Suggest, `state.json`, atau `index-inspect-state.json` mentah.
- Jangan naikkan guard ukuran file tanpa validasi struktur.
- Jangan anggap cache kosong sebagai respons sah jika status HTTP/network tidak diketahui.

## 3. Backlog fitur wajib

### P0 — Editorial design city + money page

**Status socio.my:** selesai, live.
**Commit:** `57ff9bff`, `5e0ac9ef`, `22636b4a`, `dc6daccd`
**Deployment:** Cloudflare Pages `208bbe53` untuk source `22636b4a`.

**Yang dibuat:**
- `landing/src/components/ContextArt.astro`
  - Inline SVG, 0 request gambar.
  - 8 varian kota: Kuala Lumpur, Petaling Jaya, Shah Alam, Johor Bahru, George Town, Kota Kinabalu, Kuching, Ipoh.
  - Motif money: Instagram, TikTok, YouTube, Telegram, Facebook, X/Twitter, Spotify, Shopee, Twitch, generic fallback.
- `landing/src/components/ContextBackdrop.astro`
  - Watermark kontekstual untuk section 2.
  - Opacity rendah, fade ke kertas, `pointer-events-none`, `aria-hidden`.
- `landing/src/components/CityHub.astro`
  - Editorial hero untuk semua kota.
  - H1 keyword tetap kuat, chip konteks lokal, CTA, langkah Rancang/Order/Ukur.
- `landing/src/layouts/BeliPage.astro`
  - Editorial hero untuk semua money page.
  - Art platform, kad harga live, reseller/minimum order.
  - Banner duplikat disembunyikan.

**Tugas agent socio.id:**
1. Pelajari komponen sumber di repo socio.my.
2. Ganti scene kota Malaysia dengan kota/provinsi Indonesia yang relevan.
3. Pertahankan platform motif, token warna, mobile-first layout, dan reduced-motion.
4. Terapkan ke hub kota dan BeliPage socio.id.
5. Jangan ubah H1, meta, schema, harga live, CTA, internal links, atau bahasa tanpa kebutuhan.

**Acceptance:**
- Mobile 360/390px: overflow X 0, CLS 0, console error 0.
- Satu H1 per halaman.
- Schema JSON-LD tetap ada.
- EN tidak bocor bahasa Indonesia/MS; locale utama tidak bocor Inggris.
- Build landing sukses.

---

### P0 — Suggest API failure-safe + cache provenance

**Status socio.my:** selesai.
**Commit:** `1c209c62`, `bd9d4d31`, `3d760dc4`, `e2a7b015`, `167d56c1`, `5e072bfe`.

**Masalah yang diperbaiki:**
- Sebelumnya HTTP/network/JSON/shape error disimpan sebagai array kosong.
- Wave2 membuang kandidat valid ketika demand gagal.
- S2b Google/Bing men-cache kegagalan.
- Cache legacy mengandung false-empty.

**Source files:**
- `seo/lib/suggest.mjs`
  - `suggestResult()` → status `ok`, `http`, `network`, `json`, `shape`.
  - `suggest()` wrapper kompatibel.
  - `suggestBingResult()` + wrapper `suggestBing()`.
  - `cacheSuggestResult()` hanya menulis jika `result.ok`.
  - `suggestDemandSignal()` → `unknown` untuk gagal, `zero` untuk sukses kosong.
- `seo/money-suggest-expand.mjs`
  - Cache hanya sukses, guard IP, `--help`.
- `seo/wave2-bootstrap.mjs`
  - Hanya `zero` terukur yang dibuang; `unknown` dipertahankan.
- `seo/s2b-expand.mjs`
  - Google/Bing failure-safe, demand `unknown`, bobot 0, count `?`.
- `seo/money-suggest-revalidation.json`
- `seo/money-suggest-revalidation-result.json`
- `seo/s2b-suggest-revalidation.json`
- `seo/s2b-suggest-revalidation-result.json`

**Hasil audit socio.my:**
- 14.540 query cache; 12.158 kosong sebelum repair.
- 226 kandidat direvalidasi ≤3 q/s.
- 66 key kosong lama menjadi berisi; 160 dikonfirmasi kosong sah.
- S2b: 42 kandidat ambigu, semuanya kosong sah setelah revalidasi.

**Tugas agent socio.id:**
1. Port kontrak status eksplisit, bukan `string[]` saja.
2. Tambah test untuk HTTP error, network error, JSON invalid, shape invalid, empty sah, cache tidak menulis kegagalan.
3. Audit cache legacy socio.id melalui Git history; jangan `--refresh` massal.
4. Buat manifest revalidasi kecil berdasarkan run log, bukan tebak semua key kosong.
5. Pace ≤3 q/s, serial, guard `ok=0 + http>=3`, hard halt 403/429.

---

### P0 — Generator WIP, keyword boost, FAQ, dan 16 GEO MS+EN

**Status socio.my:** selesai sebagai draft; 32 artikel tetap `draft:true`.
**Commit:** `c3028b86`, `099f30f3`.

**Source files:**
- `seo/generate.mjs`
- `seo/prompts.ts`
- `seo/from-template.mjs`
- `seo/lib/keyword-boost.mjs`
- `seo/lib/keyword-boost.test.mjs`
- `seo/lib/part-prompt.test.mjs`
- `seo/lib/faq-assembly.test.mjs`
- `seo/lib/contract.test.mjs`
- `seo/queue.json`
- `seo/keywords.geo.json`
- 32 MDX GEO (16 MS + 16 EN).

**Perbaikan:**
- `boostKeyword()` benar-benar mencapai 3 hit verbatim, idempoten, MS/EN.
- `buildPartPrompt()` membawa peraturan keyword ke kedua bahagian body.
- `assembleMdx()` tidak menambah `## FAQ` body; tepat 5 FAQ frontmatter.
- `from-template.mjs` tidak menduplikasi FAQ body.
- Queue dibina semula dari HEAD untuk menghindari 45 regresi published.
- 16 pasangan GEO canonical + EN, translation timbal balik, related same-locale.
- 15 draft template gagal diarkibkan, bukan diterbitkan.

**Tugas agent socio.id:**
1. Port perbaikan generator dan test.
2. Pilih 16 topik GEO Indonesia yang setara; jangan copy keyword Malaysia.
3. Buat pasangan ID+EN dengan translation, 850–1400 kata, 4 H2, 5 FAQ frontmatter, 2–3 related published.
4. Jalankan `qc.mjs`, `check-article`, `lang-gate`, `qc-uniqueness`.
5. Jangan publish konten yang belum lulus QC.

---

### P0 — Queue reconciliation dan publish guard

**Status socio.my:** selesai.
**Commit:** `5b235578`, `1ed66611`.

**Perbaikan:**
- `runner/publish-repo.mjs`
  - Default file limit 300 KB.
  - `seo/queue.json` boleh hingga 8 MB hanya jika JSON sah dan mempunyai array `items`.
  - Secret scan tetap aktif.
- `seo/heal-queue.mjs` dipakai untuk 86 kontradiksi published vs file `draft:true`.
- 59 published orphan diaudit: semuanya HTTP 301 dan tidak ada di sitemap → `dropped`.
- 450 item geo/intent tanpa locale diisi `ms`.

**Queue akhir socio.my:**
- Total 6.937.
- Published 1.661.
- Draft 4.232.
- Pending 905.
- Dropped 139.
- Locale MS 3.835 / EN 3.102 / missing 0.
- `heal-queue --check` = 0.

**Tugas agent socio.id:**
1. Audit queue socio.id terhadap file MDX live.
2. Jangan run write-mode `heal-queue` global tanpa backup dan diff review.
3. Bedakan backlog pending/draft tanpa file dari published orphan.
4. Published orphan hanya drop bila HTTP/sitemap membuktikan bukan halaman live.
5. Terapkan scoped size guard, bukan menaikkan semua limit.

---

### P1 — Indexing, GSC, IndexNow, reporting, alerting

**Status socio.my:** selesai/otomatis.
**Commit/source journals:** `06bb8400`, `42de41bf`, `2026-11-27-seo-unified-report.md`, `2026-11-27-seo-pipeline-alerting.md`, `2026-11-27-geo-citation-daily-runner.md`.

**Fitur:**
- `seo/inspect-index.mjs` — URL Inspection GSC dari sitemap live.
- `seo/gsc-inspect.mjs` — inspect pool state + money/rotation.
- `seo/indexnow.mjs` — validasi URL, dedupe, dry-run.
- `seo/run-all-report.mjs` — unified report.
- `seo/index-lag-report.mjs` — klasifikasi penyebab belum indexed.
- `runner/health-check.mjs` — health-check per jam.
- Pipeline alerting: status run persisten, notifikasi, dedupe, retry.
- GEO citation check harian.

**Snapshot GSC socio.my 27 Nov:**
- Korpus 2.945.
- Terukur 2.837.
- Indexed 643.
- Not indexed 1.409.
- Not discovered 785.
- Unknown 108.
- Blocked 0.
- Index rate terukur 22,66%.

**Tugas agent socio.id:**
1. Port worker dan schedule ke runner `.id`.
2. Ganti property GSC ke `sc-domain:socio.id`.
3. Jangan overlap manual inspect dengan cron harian; kuota habis akan menghasilkan 429.
4. Simpan checkpoint state agar run panjang tidak hilang.
5. Jangan mengklaim URL indexed hanya karena sitemap/IndexNow; harus ada verdict GSC.
6. Alert hanya pada failure nyata; gap indexing adalah kondisi normal, bukan crash.

---

### P1 — Konten industri, hub, dan city hub

**Status socio.my:** selesai/live.
**Source journals:** `2026-11-27-seo-keywords-industri.md`, `2026-11-27-city-hub-content-enrichment.md`, `2026-11-27-industry-money-indexing-audit.md`.

**Fitur:**
- 300 artikel industri MS+EN.
- 20 hub industri MS+EN.
- 16 hub kota MS+EN.
- Money page per produk, bukan doorway per kota/industri.
- Internal linking blog ↔ hub ↔ money.
- Sitemap dan IndexNow untuk URL baru.

**Tugas agent socio.id:**
1. Gunakan struktur hub yang sama, tetapi isi industrie/kota Indonesia.
2. Jangan bikin money page per kota/industri; itu doorway.
3. Artikel harus punya niat informasi dan pautan ke money page kanonik.
4. Jaga pasangan ID+EN, translation, related same-locale.
5. Ukur indexing dan kualiti, bukan hanya jumlah artikel.

---

### P1 — Deployment dan operasional

**Status socio.my:** live.
**Commit:** `dc6daccd`.
**Pages deployment:** `208bbe53-06db-452a-95e0-77ea37aad967`.

**Pelajaran penting:**
- Auto Pages deployment untuk `22636b4a` tercatat Active tetapi HTML produksi masih lama.
- Fallback manual `npx wrangler pages deploy landing/dist --project-name socio-my --branch main --commit-hash 22636b4a` berhasil dan diverifikasi live.
- Setelah push docs-only, deployment auto berstatus Idle; produksi tetap pada manual deploy yang benar.

**Tugas agent socio.id:**
1. Ikuti runbook deploy socio.id; jangan copy UUID/project `.my`.
2. Landing socio.id deploy manual ke Pages `socio-id`.
3. Setelah deploy, verifikasi HTML aktual, bukan hanya status dashboard.
4. Simpan deployment ID dan commit hash di jurnal.

## 4. Urutan implementasi untuk agent socio.id

1. Baca `AGENTS.md`, `REBUILD_PLAN.md §9`, dan dokumen handover ini.
2. Cek git status dan branch; jangan campur dengan WIP owner.
3. Implementasikan design system editorial city/money lebih dahulu karena risiko rendah dan dampak visual besar.
4. Port Suggest failure-safe + test.
5. Port generator keyword boost + FAQ assembly + test.
6. Audit queue socio.id dan perbaiki reconciliation secara terkawal.
7. Port GEO ID+EN pipeline dan konten.
8. Port indexing/reporting/alerting ke runner `.id`.
9. Jalankan lint/typecheck/test/build.
10. Deploy manual sesuai runbook dan verifikasi HTML live.

## 5. Checklist wajib per fitur

- [ ] Source code dibaca dan dipahami, bukan copy bulat.
- [ ] Domain/locale/currency/geo sudah disesuaikan.
- [ ] Tidak ada secret/data produksi socio.my yang masuk.
- [ ] Unit/regression test ditambah.
- [ ] `pnpm lint` / `pnpm typecheck` / `pnpm test` sesuai struktur repo.
- [ ] Build landing/app sukses.
- [ ] Mobile 360/390px overflow 0, CLS 0, console error 0.
- [ ] Schema JSON-LD dan meta tetap valid.
- [ ] Bahasa ID/EN tidak bocor.
- [ ] Queue/cache/state tidak korup.
- [ ] Jurnal `docs/` atau `updatememory/` diperbarui.
- [ ] Commit message jelas dan hanya stage file yang disengaja.
- [ ] Deploy diverifikasi melalui HTML live.

## 6. Known gaps yang jangan disembunyikan

- 32 artikel GEO socio.my masih `draft:true`; jangan dianggap sudah published.
- Index rate GSC socio.my 22,66% pada snapshot; automation tidak menjamin rank 1.
- Queue socio.my masih mempunyai backlog pending/draft tanpa file; itu bukan published orphan.
- Auto Pages deploy socio.my pernah stale; selalu verifikasi HTML aktual.
- Banyak MDX untracked lain di worktree socio.my bukan bagian dari handover ini.
- Agent socio.id harus membuat keputusan desain/geo sendiri berdasarkan pasar Indonesia; jangan menyalin klaim lokal Malaysia.

## 7. Sumber rujukan di repo socio.my

- `updatememory/2026-11-27-city-money-editorial-design.md`
- `updatememory/2026-11-27-seo-queue-baseline-repair.md`
- `updatememory/2026-11-27-seo-money-cache-legacy-audit.md`
- `updatememory/2026-11-27-seo-indexing-verification.md`
- `updatememory/2026-11-27-seo-publish-repo-queue-guard.md`
- `updatememory/2026-11-26-seo-generate-split-compat-link-repair.md`
- `updatememory/2026-11-27-seo-status-todo.md`
- `landing/src/components/ContextArt.astro`
- `landing/src/components/ContextBackdrop.astro`
- `landing/src/components/CityHub.astro`
- `landing/src/layouts/BeliPage.astro`
- `seo/lib/suggest.mjs`
- `seo/lib/keyword-boost.mjs`
- `seo/prompts.ts`
- `seo/from-template.mjs`
- `runner/publish-repo.mjs`

## 8. Catatan untuk agent socio.id

Dokumen ini adalah perintah kerja berikutnya, bukan dokumentasi pasif. Setiap item P0/P1 harus dibuka, dipelajari, diadaptasi, diuji, dijurnal, dan di-commit di repo socio.id. Jangan menandai selesai hanya karena filenya sudah disalin.
