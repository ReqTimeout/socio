# Audit Form Order — Perbaikan F1-F14 (14 Des 2026)

Sumber temuan: `socio.my/_audit/2026-12-14-order-form-audit.md` (read-only).
Target perbaikan: form web `/pesan`, endpoint `/pesan/services`, API publik
`/api/v1` (`add` + `bulk_add`), dan tampilan admin order.

## Ringkasan perubahan

Helper baru `packages/core/src/order-input.ts` menjadi satu sumber kebenaran
untuk normalisasi/validasi input dan qty tertagih. Helper dipakai web, API,
dan preview client supaya tidak ada lagi paritas yang berbeda.

- `normalizeComments` — CRLF → LF, trim tiap baris, buang baris kosong.
- `countCommentLines` — jumlah baris setelah normalisasi.
- `normalizeOrderUsername` / `parseUsernameList` — buang prefix `@`, dukung
  satu per baris atau pisah koma.
- `validateOrderLink` — wajib `http(s)`, maks 500 char, tanpa spasi.
- `validateOrderUsername` — charset `[A-Za-z0-9._-]`, maks 100 char.
- `validateOrderComments` — wajib isi, maks 200.000 char / 10.000 baris.
- `billableQuantityFor` — qty per tipe:
  - `Package` / `Custom Comments Package` → 1 pack (rate katalog per-pack).
  - `Custom Comments` → jumlah baris komen.
  - `Mentions Custom List` → jumlah username.
  - `Subscriptions` → `max` per post.
  - lainnya → `quantity` stepper.

## Mapping temuan

| ID  | Severity | Status | Perbaikan                                                                                                                            |
| --- | -------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| F1  | P0       | Fixed  | Custom Comments divalidasi min/max di web + API memakai qty baris; client memakai qty efektif.                                       |
| F2  | P0       | Fixed  | Tipe tanpa quantity tidak lagi ditagih nilai stepper; `billableQuantityFor` per tipe.                                                |
| F3  | P0       | Fixed  | Custom Comments Package ditagih 1 pack, bukan `lineCount × pack`.                                                                    |
| F4  | P1       | Fixed  | Web menolak provider tanpa key/decrypt gagal (`rejected: true`) dan refund, paritas API; tidak ada lagi `providerOrderId="0"` palsu. |
| F5  | P1       | Fixed  | Validasi link/username/komentar dipindah ke server web + API.                                                                        |
| F6  | P1       | Fixed  | Username tipe yang membutuhkan disimpan di `orders.username_input`; admin order detail menampilkan “Username / sumber”.              |
| F7  | P1       | Fixed  | Request token `servicesReqSeq` mencegah respons kategori lama menimpa kategori baru.                                                 |
| F8  | P1       | Fixed  | Normalisasi CRLF/trim/baris kosong konsisten di client, web, API.                                                                    |
| F9  | P1       | Fixed  | `qtyOutOfRange`, step indicator, dan submit memakai qty efektif; stepper hanya tampil saat `hasQuantity`.                            |
| F10 | P1       | Fixed  | Web `deductBalance` fail-closed (0) saat bentuk respons DB tidak dikenali.                                                           |
| F11 | P2       | Fixed  | `SmmturkService.type` ditambahkan.                                                                                                   |
| F12 | P2       | Fixed  | `/pesan/services?kinds=1` menghormati `categoryId`/`cat`.                                                                            |
| F13 | P3       | No-op  | Toast di `socio.id` sudah benar.                                                                                                     |
| F14 | P3       | Skip   | Snapshot counting stale, dampak presentasi saja.                                                                                     |

## Keputusan

- Validasi link server hanya mensyaratkan `http(s)` + panjang + tanpa spasi,
  bukan whitelist platform. Whitelist tetap di client sebagai peringatan agar
  API untuk platform lain tidak pecah.
- Komentar dinormalisasi lebih dulu, lalu divalidasi dan dihitung. Dengan
  begitu server, client, dan provider menerima isi yang sama.
- Username tunggal disimpan di kolom terpisah `orders.username_input` (bukan
  `manualNotes`), karena `data`/`user` sudah dipakai link target dan
  `manualNotes` khusus catatan admin. Paritas dengan socio.my.
- Hard cap komentar 200.000 karakter / 10.000 baris bersifat defensif; data
  produksi untuk distribusi `min/max` tidak tersedia saat implementasi (DB
  lokal mati), jadi batas dibuat longgar namun tetap membatasi payload.

## Verifikasi

- `pnpm --filter app check` — 0 error (53 warning lama).
- `pnpm --filter app build` — sukses.
- `pnpm --filter @socio/core test` — seluruh suite lulus; `order-input` 14/14.
- ESLint file yang diubah — 0 error (warning lama).
- `app/tsconfig.json` mendapat `allowImportingTsExtensions` karena helper core
  memakai import `.ts` agar bisa dijalankan langsung oleh Node test runner.

## Deploy

- Commit: `febf601` (`fix(order): audit form — validasi input & qty per tipe (F1-F12)`).
- Deploy Coolify: `cf6fv1hrbudt8lkg5mrasolz` — **finished**.
- Live: `app.socio.id` root 303, `/api/v1` 200; container
  `nqsjafrei6k8dkup1pxkcuwf-20261214T060104` memuat chunk `order-input`.
- Token deploy sementara sudah dihapus (sisa 0).
- Susulan 3: commit `f87e94c`, deploy `kivvxf4fvy6y6m1ezcixwmff` —
  **finished**; container `...20261214T071951`; kolom `orders.username_input`
  terverifikasi `TEXT NULL` lewat query production.

## Susulan 3 — Username input di admin (2026-12-14)

- `orders.username_input` (TEXT NULL) ditambah di schema + `ensureAdminSchema()`
  idempoten + `scripts/db/migration-pre-deploy.sql`.
- Web `/pesan` dan API `/api/v1`: `usernameInput = spec.needsUsername ? username
: null`; `user/data` = link bila tipe butuh link, jika tidak username
  (Subscriptions). Username tidak lagi ditulis ke `manualNotes`.
- Admin order detail: baris **“Username / sumber”** dari `usernameInput`, dan
  baris **“Catatan”** tetap untuk `manualNotes`.
- Verifikasi: `app check` 0 error, `app build` OK, core tests lulus. Tiada test
  order.

## Belum dilakukan

- Uji manual end-to-end di browser (mobile 360×640) untuk semua tipe layanan.
- Uji order nyata sengaja TIDAK dilakukan (instruksi owner: ini uang).
- Verifikasi distribusi `min/max` Custom Comments langsung dari DB produksi.
- Residual risk lama: crash tepat setelah provider sukses sebelum
  `settleOrderProviderId` masih bisa memicu auto-refund cron setelah 30 menit.
