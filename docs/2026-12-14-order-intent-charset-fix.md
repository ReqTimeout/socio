# 2026-12-14 — Order yatim: charset `orders` + intent sebelum provider

## Ringkasan
Order terkirim ke SMMturk lebih dulu, lalu insert `orders` lokal gagal karena kolom
`komen`/`data`/`user` masih `utf8mb3` (komentar beremoji 4-byte). Catch me-refund user,
tetapi order tetap hidup dan ditagih provider. Total 14 percobaan gagal:

- user `972618` — 10 order
- user `972573` — 4 order

## Kerugian (keputusan owner: catat sebagai modal loss, tanpa klaim provider)

7 order provider berstatus **Completed** dan sudah tercharge, sementara user sudah
di-refund:

| User | Provider order | Biaya |
|---|---|---|
| 972573 | 268462931 | $0.0541296 |
| 972618 | 271990446 | $0.0338 |
| 972618 | 271990482 | $0.0338 |
| 972618 | 271990497 | $0.0338 |
| 972618 | 271996294 | $0.0338 |
| 972618 | 271996326 | $0.0338 |
| 972618 | 271996480 | $0.045828 |

Tujuh sisanya berstatus **Canceled** dengan charge $0 → tidak ada kerugian:

- 972573: 268462481, 268462534, 268462695
- 972618: 271990105, 271990239, 271996505, 271996513

## Perbaikan

- **DB produksi (14 Des)**: backfill 26.028 baris `date='0000-00-00'` dari
  `DATE(created_at)` (fallback `1970-01-01`) dengan `sql_mode=''`, lalu
  `ALTER TABLE orders CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
  (8,7 detik). `user`/`data`/`komen` menjadi `MEDIUMTEXT utf8mb4`; verifikasi roundtrip
  emoji dalam transaksi + rollback.
- **`ensureOrdersUtf8mb4`**: guard `information_schema`, `MODIFY` hanya kolom teks yang
  ada dan masih non-utf8mb4 (tidak menyentuh `date`).
- **Intent-first**: `/pesan` dan `/api/v1 add|bulk_add` menulis order + ledger SEBELUM
  provider. Insert gagal = refund aman; provider belum pernah dipanggil.
- **Klasifikasi respons provider**: penolakan eksplisit (`Provider error:` / JSON tanpa
  `order`) → refund. Timeout/non-JSON/jaringan → **ambigu**: tidak refund, marker
  `PROVIDER_AMBIGUOUS`, API membalas `{order, status:"Pending"}` agar klien tidak retry.
- **Recovery**: `settleOrderProviderId` retry 3×, fallback marker `PROVIDER_ORDER_ID:`;
  cron `status-polling` memulihkan marker tersebut dan tidak auto-Error order ambigu
  (alert admin sekali).
- **SMMturk**: timeout request 30 detik.
- Deploy produksi: commit `5dd88a5` (+ `0a8fe9f`), Coolify deployment
  `4skjbpavtwlf0z6jgv65hu1p` **finished**, container `20261214T050739`, app `/` → 303,
  `/api/v1` → 200, cron berjalan tanpa error.
