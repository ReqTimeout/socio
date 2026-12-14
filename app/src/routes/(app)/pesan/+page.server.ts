import { db } from "@socio/db";
import {
  services,
  categories,
  savedLinks,
  orders,
  users,
  balanceLogs,
  provider,
} from "@socio/db/schema";
import { eq, desc, asc, sql, and } from "drizzle-orm";
import { fail, redirect } from "@sveltejs/kit";
import {
  computePrice,
  baseForLevel,
  effectivePer1k,
  qtyDivisorFor,
  modalAmountFor,
  type UserLevel,
} from "@socio/core/pricing";
import {
  PLATFORMS,
  detectPlatform,
  detectKind,
  orderFieldSpec,
  type PlatformId,
} from "@socio/core/catalog";
import {
  billableQuantityFor,
  normalizeComments,
  normalizeOrderUsername,
  validateOrderComments,
  validateOrderLink,
  validateOrderUsername,
  validateUsernameList,
} from "@socio/core/order-input";
import { serviceIsOrderable } from "@socio/core/order-guard";
import { smmturkAddFor } from "@socio/core/smmturk";
import {
  newOrderOid,
  refundOrderIntent,
  markProviderAmbiguous,
  settleOrderProviderId,
  isExplicitProviderRejection,
} from "$lib/server/order-intent";
import { decryptSecret } from "$lib/server/crypto";
import { getPricingRules } from "$lib/server/pricing";
import { isProviderAllowedForCategory } from "$lib/server/active-provider";
import { validateCoupon, consumeCoupon, releaseCoupon } from "$lib/server/coupons";
import { getServicePopularity } from "$lib/server/service-popularity";
import { asciiSafe, whitelabel } from "$lib/format";
import type { PageServerLoad, Actions } from "./$types";

export const load: PageServerLoad = async ({ url, locals }) => {
  const serviceId = Number(url.searchParams.get("service") ?? 0);
  const prefillLink = url.searchParams.get("link") ?? "";
  const prefillQty = Number(url.searchParams.get("qty") ?? 0);
  const level = ((locals.user!.level as UserLevel) ?? "Member") as UserLevel;

  // Platform + hitungan layanan AKTIF — dihitung live dari nama layanan
  // (status=1) sehingga yang dinonaktifkan hilang otomatis dari chip.
  // Nama kategori mentah TIDAK PERNAH dikirim ke client lagi (anti-sampah).
  const activeNames = await db
    .select({ serviceName: services.serviceName, categoryId: services.categoryId })
    .from(services)
    .where(eq(services.status, 1));
  const counts = new Map<PlatformId, number>();
  const catPlatforms = new Map<number, Set<PlatformId>>();
  const catKinds = new Map<number, Set<string>>();
  for (const r of activeNames) {
    const p = detectPlatform(r.serviceName);
    const k = detectKind(r.serviceName);
    counts.set(p, (counts.get(p) ?? 0) + 1);
    if (!catPlatforms.has(r.categoryId)) catPlatforms.set(r.categoryId, new Set());
    catPlatforms.get(r.categoryId)!.add(p);
    if (!catKinds.has(r.categoryId)) catKinds.set(r.categoryId, new Set());
    catKinds.get(r.categoryId)!.add(k);
  }
  const platforms = PLATFORMS.filter((p) => (counts.get(p.id) ?? 0) > 0)
    .map((p) => ({ ...p, count: counts.get(p.id) ?? 0 }))
    .sort((a, b) => b.count - a.count);

  // Daftar kategori PROVIDER — tetap jadi PRIMARY source of truth.
  // Whitelabel diterapkan server-side (SMMTURK/[Provider]/Own/Exclusive dll)
  // supaya client tidak pernah melihat brand hulu. Hanya kategori yang punya
  // layanan aktif (JOIN exclude mati).
  // Sort = layanan PALING BARU DI-UPDATE dulu (port B3 socio.my 30 Okt).
  // Owner .my: khawatir user mengorder kategori yang "sudah lama tidak
  // di-update". `services.updated_at` diisi service-sync HANYA saat provider
  // benar-benar mengubah layanan (harga/nama/min-max/aktif) — bukan tiap
  // sync — jadi sinyal kesegaran yang andal. GREATEST(created_at,
  // updated_at) supaya kategori berisi layanan baru TETAP naik, dan kategori
  // tertinggal turun ke bawah. Tiebreak alfabetis; COALESCE ke epoch agar
  // baris tanpa timestamp jatuh ke bawah (NULLS handling eksplisit).
  const catRows = await db
    .select({
      id: categories.id,
      name: categories.name,
      svcCount: sql<number>`COUNT(${services.id})`,
      latestAt: sql<
        string | null
      >`MAX(GREATEST(COALESCE(${services.createdAt}, '1970-01-01'), COALESCE(${services.updatedAt}, '1970-01-01')))`,
    })
    .from(categories)
    .leftJoin(services, sql`${services.categoryId} = ${categories.id} AND ${services.status} = 1`)
    .groupBy(categories.id, categories.name)
    .having(sql`COUNT(${services.id}) > 0`)
    .orderBy(
      sql`COALESCE(MAX(GREATEST(COALESCE(${services.createdAt}, '1970-01-01'), COALESCE(${services.updatedAt}, '1970-01-01'))), '1970-01-01') DESC`,
      asc(categories.name),
    );
  const cats = catRows.map((c) => ({
    id: c.id,
    name: whitelabel(c.name),
    count: Number(c.svcCount) || 0,
    latestAt: c.latestAt ? new Date(c.latestAt).toISOString() : null,
    platforms: Array.from(catPlatforms.get(c.id) ?? []),
    kinds: Array.from(catKinds.get(c.id) ?? []),
  }));

  // Bentuk AMAN untuk client: TIDAK ada harga base/modal (price, price_api,
  // price_reseller) maupun providerId — hanya harga efektif per-1000 level user.
  // Platform/jenis ikut dihitung server supaya deep-link langsung buka bucket benar.
  let service: null | {
    id: number;
    serviceName: string;
    type: string;
    min: number;
    max: number;
    isRefill: number;
    note: string;
    waktu: string;
    categoryId: number;
    pricePer1k: number;
    platform: PlatformId;
    kind: string;
  } = null;

  if (serviceId) {
    const [s] = await db
      .select({
        id: services.id,
        serviceName: services.serviceName,
        type: services.type,
        price: services.price,
        priceApi: services.priceApi,
        priceReseller: services.priceReseller,
        min: services.min,
        max: services.max,
        isRefill: services.isRefill,
        note: services.note,
        waktu: services.waktu,
        categoryId: services.categoryId,
      })
      .from(services)
      .where(and(eq(services.id, serviceId), eq(services.status, 1)))
      .limit(1);
    if (s) {
      const modal = Number(s.priceApi ?? 0);
      const base = baseForLevel(
        { price: Number(s.price), priceApi: modal, priceReseller: Number(s.priceReseller) },
        level,
      );
      const rule = (await getPricingRules())[level];
      service = {
        id: s.id,
        serviceName: s.serviceName,
        type: s.type,
        min: s.min,
        max: s.max,
        isRefill: s.isRefill,
        note: s.note,
        waktu: s.waktu,
        categoryId: s.categoryId,
        // Rate jual: per-1000 utk type biasa, PER-PACK utk Package/Custom Comments
        // Package. Client menerapkan pembagi yang sama (`qtyDivisorFor(type)`)
        // supaya preview selalu identik dgn tagihan server.
        pricePer1k: effectivePer1k(base, level, rule, modal),
        platform: detectPlatform(s.serviceName),
        kind: detectKind(s.serviceName),
      };
    }
  }

  const saved = await db
    .select({
      id: savedLinks.id,
      label: savedLinks.label,
      link: savedLinks.link,
      serviceId: savedLinks.serviceId,
    })
    .from(savedLinks)
    .where(eq(savedLinks.userId, Number(locals.user!.id)))
    .orderBy(desc(savedLinks.createdAt))
    .limit(10);

  return {
    service,
    // Deep-link ke layanan yang sudah di-disable admin (status=0) ATAU dihapus dari
    // katalog: `service` jadi null (query di-gate status=1) → flag ini menyalakan
    // banner penjelas di client, bukan form kosong misterius. Guard uang sebenarnya
    // tetap di action `default` (cek `s.status !== 1` sebelum potong saldo).
    serviceUnavailable: serviceId > 0 && !service,
    // Daftar platform bersih + jumlah layanan aktif (live count, anti-sampah).
    platforms,
    // Daftar kategori dari PROVIDER (1132 aktif, sudah whitelabel). PRIMARY —
    // dropdown /pesan. Filter tambahan (platform/kind icon) ada di client.
    cats,
    saved,
    balance: locals.user!.balance ?? 0,
    level,
    prefill: { link: prefillLink, qty: prefillQty },
    // Rekomendasi "Paling laris" (port B4 socio.my) — order SUKSES semua user
    // (jendela 24j/7h/30h), dicocokkan client-side dengan chip JENIS yang
    // dipilih. KOSONG = band tak dirender (data belum cukup; jangan tampil
    // kotak kosong).
    popular: await getServicePopularity(level),
    // Catatan: harga base/modal & persentase markup TIDAK dikirim ke client.
    // Harga efektif per-1000 sudah dihitung server per level (lihat `service`
    // dan endpoint /pesan/services). Anti-kebocoran margin.
  };
};

/**
 * Deduct saldo atomik: `UPDATE users SET balance = balance - ? WHERE id = ? AND balance >= ?`.
 * Kembalikan jumlah row terdampak (0 = saldo tidak cukup). Anti race condition
 * kalau 2 request order paralel — tidak ada read-then-write.
 */
async function deductBalance(userId: number, amount: number): Promise<number> {
  const res: any = await db
    .update(users)
    .set({ balance: sql`${users.balance} - ${amount}` })
    .where(sql`${users.id} = ${userId} AND ${users.balance} >= ${amount}`);
  const header = Array.isArray(res) ? res[0] : res;
  const affected =
    header?.affectedRows ?? (Array.isArray(header) ? header[0]?.affectedRows : undefined);
  // Fail-closed: bentuk respons tidak dikenali → anggap 0 (jangan lanjut tanpa potong saldo).
  return typeof affected === "number" ? affected : 0;
}

/** Kirim order ke provider — payload dinamis per `services.type` (B5, lihat `orderFieldSpec`). */
async function sendToProvider(
  svc: {
    providerId: number;
    providerServiceId: number;
    type: string;
    serviceName: string;
    isRefill: number;
  },
  fields: {
    link: string;
    quantity: number;
    komen: string;
    username: string;
    extra: Record<string, string>;
  },
): Promise<{ providerOrderId: string } | { error: string; rejected: boolean }> {
  if (svc.providerId === 1) return { providerOrderId: "0" }; // MANUAL

  const [p] = await db.select().from(provider).where(eq(provider.id, svc.providerId)).limit(1);
  // Provider aktif yang tidak bisa dipakai HARUS ditolak + refund (paritas API
  // v1). Versi lama menganggap "placed" dengan provider_order_id="0" → user
  // tercharge tanpa order provider.
  if (!p || p.name === "MANUAL") return { error: "Provider tidak tersedia.", rejected: true };
  if (!p.apiKey) return { error: "Provider belum dikonfigurasi.", rejected: true };

  const key = decryptSecret(p.apiKey);
  if (!key) return { error: "Kredensial provider gagal dibaca.", rejected: true };

  try {
    // B5: bangun payload berdasar spesifikasi tipe (docs SMMturk) — tiap field
    // independen: link/quantity/comments/username + param tambahan per tipe
    // (usernames/hashtag/groups/answer_number/keywords/min/max/delay).
    const spec = orderFieldSpec(svc.type, svc.serviceName);
    const params: Parameters<typeof smmturkAddFor>[2] = {
      service: String(svc.providerServiceId),
    };
    if (spec.needsLink) params.link = fields.link;
    if (spec.isComments) params.comments = fields.komen;
    else if (spec.hasQuantity) params.quantity = fields.quantity;
    if (spec.needsUsername) params.username = fields.username;
    const extra: Record<string, string> = {};
    for (const ep of spec.extra) {
      const v = fields.extra[ep];
      if (v) extra[ep] = v;
    }
    if (Object.keys(extra).length > 0) params.extra = extra;

    const result = await smmturkAddFor(p.apiUrlOrder, key, params);
    // `smmturkAddFor` menelan error jaringan/timeout menjadi `{error}`. Hanya
    // "Provider error:"/JSON tanpa `order` yang pasti ditolak; timeout/non-JSON
    // = AMBIGU (order mungkin sudah tercipta di provider).
    if (result.error)
      return { error: result.error, rejected: isExplicitProviderRejection(result.error) };
    return { providerOrderId: result.order ?? "0" };
  } catch (e: any) {
    return { error: e?.message ?? String(e), rejected: false };
  }
}

export const actions: Actions = {
  default: async ({ request, locals }) => {
    const form = await request.formData();
    const serviceId = Number(form.get("serviceId"));
    const link = String(form.get("link") ?? "").trim();
    const quantity = Number(form.get("quantity")) || 0;
    const komen = normalizeComments(String(form.get("komen") ?? ""));
    const username = String(form.get("username") ?? "").trim();
    const saveLink = form.get("saveLink") === "on";
    // B5: param tambahan per tipe (docs SMMturk): usernames/hashtag/groups/
    // answer_number/keywords + min/max/delay (Subscriptions).
    const extra: Record<string, string> = {
      usernames: String(form.get("usernames") ?? "").trim(),
      hashtag: String(form.get("hashtag") ?? "").trim(),
      groups: String(form.get("groups") ?? "").trim(),
      answer_number: String(form.get("answer_number") ?? "").trim(),
      keywords: String(form.get("keywords") ?? "").trim(),
      min: String(form.get("min") ?? "").trim(),
      max: String(form.get("max") ?? "").trim(),
      delay: String(form.get("delay") ?? "").trim(),
    };

    if (!serviceId) {
      return fail(400, { error: "Layanan belum dipilih." });
    }

    const [s] = await db.select().from(services).where(eq(services.id, serviceId)).limit(1);
    if (!s) return fail(400, { error: "Layanan tidak ditemukan." });
    // Gate layanan nonaktif (status!=1): admin manual-off / kategori mati / provider
    // mati menulis status=0. Tanpa cek ini, order tetap lolos ke layanan mati (parity
    // API v1 yang sudah filter status=1). Saldo BELUM dipotong di titik ini → aman.
    if (!serviceIsOrderable(s))
      return fail(400, { error: "Layanan ini sudah tidak tersedia. Pilih layanan lain." });

    // Gate multi-provider: provider yang melayani kategori ini harus provider
    // aktif global atau provider target routing. Tanpa cek ini, order bisa masuk
    // ke provider yang tak lagi melayani kategori tsb (mis. setelah admin pindah
    // routing TikTok) → order nyangkut di provider yang tak ditagih.
    if (!(await isProviderAllowedForCategory(Number(s.providerId), Number(s.categoryId)))) {
      return fail(400, {
        error: "Layanan ini sedang tidak dilayani. Pilih layanan lain ya.",
      });
    }

    // B5: validasi dinamis per tipe — spec menentukan field mana yang wajib,
    // bukan lagi cabang hardcoded link/komen.
    const spec = orderFieldSpec(s.type, s.serviceName);
    const isCustomComments = spec.isComments;

    // Link wajib kecuali tipe tanpa link (Subscriptions → username+min+max+delay).
    if (spec.needsLink) {
      const linkError = validateOrderLink(link);
      if (linkError) return fail(400, { error: linkError });
    }
    if (isCustomComments) {
      const commentsError = validateOrderComments(komen);
      if (commentsError) return fail(400, { error: commentsError });
    }
    if (spec.needsUsername) {
      const usernameError = validateOrderUsername(username);
      if (usernameError) return fail(400, { error: usernameError });
    }
    const EXTRA_LABELS: Record<string, string> = {
      keywords: "kata kunci",
      usernames: "daftar username",
      hashtag: "hashtag",
      groups: "ID grup",
      answer_number: "nomor jawaban polling",
      min: "min per post",
      max: "max per post",
      delay: "delay antar post",
    };
    for (const p of spec.extra) {
      if (!extra[p]) {
        return fail(400, { error: `${EXTRA_LABELS[p] ?? p} wajib diisi untuk layanan ini.` });
      }
    }
    if (spec.params.includes("usernames")) {
      const list = validateUsernameList(extra.usernames);
      if (list.error) return fail(400, { error: list.error });
      extra.usernames = list.usernames.join("\n");
    }

    // Qty tertagih per tipe (single source of truth, paritas API + client):
    // Package/Custom Comments Package → 1 pack; Custom Comments → baris komen;
    // Mentions Custom List → jumlah username; Subscriptions → max per post;
    // sisanya → stepper. Provider tidak menerima quantity untuk tipe no-quantity.
    const finalQty = billableQuantityFor(s.type, s.serviceName, {
      quantity,
      comments: komen,
      usernames: extra.usernames,
      subscriptionMax: extra.max,
    }).quantity;

    if (!finalQty || finalQty < s.min) {
      return fail(400, { error: `Jumlah minimal ${s.min}.` });
    }
    if (finalQty > s.max) {
      return fail(400, { error: `Jumlah maksimal ${s.max}.` });
    }

    const userId = Number(locals.user!.id);
    const level = (locals.user!.level as UserLevel) ?? "Member";

    // Gate aktivasi reseller (G2): order diblokir sampai reseller_activated=1
    // (biaya pendaftaran lunas + admin confirm). Login/dashboard tetap boleh.
    if (level === "Reseller") {
      const [ru] = await db
        .select({ resellerActivated: users.resellerActivated })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      if (!ru || ru.resellerActivated !== 1) {
        return fail(403, {
          error: "Akun reseller belum aktif. Selesaikan pembayaran aktivasi dulu — cek dashboard.",
        });
      }
    }

    // Harga dari rules DB + base per level (port lib/pricing.php)
    const rules = await getPricingRules();
    const rule = rules[level];
    const basePer1k = baseForLevel(
      {
        price: Number(s.price),
        priceApi: Number(s.priceApi),
        priceReseller: Number(s.priceReseller),
      },
      level,
    );
    // `s.type` WAJIB ikut dikirim: layanan Package punya rate per-pack, bukan
    // per-1000 (lihat pricing.ts `isFixedPackageType`) — tanpa ini Package
    // ditagih 1/1000 harga sebenarnya.
    const finalPrice = computePrice(basePer1k, finalQty, level, rule, Number(s.priceApi), s.type);
    if (!Number.isFinite(finalPrice) || finalPrice <= 0) {
      return fail(400, { error: "Harga layanan tidak valid." });
    }

    // Kupon: validasi ulang secara authoritative (live preview hanyalah preview).
    const couponCodeRaw = String(form.get("coupon") ?? "")
      .trim()
      .toUpperCase();
    let discount = 0;
    let couponId: number | undefined;
    let applyCode: string | null = null;
    if (couponCodeRaw) {
      const chk = await validateCoupon(couponCodeRaw, finalPrice);
      if (!chk.valid) return fail(400, { error: chk.message });
      discount = chk.discount;
      couponId = chk.couponId;
      applyCode = chk.couponId ? couponCodeRaw : null;
    }
    const payable = Math.max(finalPrice - discount, 0);

    // Pre-check saldo provider (cached hourly di provider.balance_provider)
    // supaya tidak deduct user lalu gagal di provider.
    // Katalog menyimpan modal murni (price_api = rate provider IDR/1k), jadi
    // estimasi modal USD = price_api / kurs efektif.
    if (s.providerId !== 1) {
      try {
        const [pv] = await db.select().from(provider).where(eq(provider.id, s.providerId)).limit(1);
        const modalIdr = Math.max(Number(s.priceApi), 0);
        const { getUsdToIdr } = await import("$lib/server/fx");
        const usdRate = await getUsdToIdr();
        // Provider menagih dengan semantik rate yang sama dgn katalog: per-1000
        // utk type biasa, per-pack utk Package → pakai pembagi dari `qtyDivisorFor`.
        const needUsd = (modalIdr / usdRate) * (finalQty / qtyDivisorFor(s.type));
        const haveUsd = pv ? Number((pv as any).balanceProvider ?? 0) : 0;
        if (pv && modalIdr > 0 && haveUsd > 0 && needUsd > haveUsd) {
          return fail(400, {
            error: `Stok provider tidak cukup untuk ${finalQty.toLocaleString("id-ID")} (butuh ~$${needUsd.toFixed(2)}). Kecilkan jumlah atau coba lagi nanti.`,
          });
        }
      } catch {
        // Pre-check best-effort — jangan blokir order kalau cek gagal.
      }
    }

    // Deduct saldo SECARA ATOMIK sebelum kontak provider — anti double-spend.
    const affected = await deductBalance(userId, payable);
    if (affected === 0) {
      return fail(400, { error: "Saldo tidak cukup. Silakan top up terlebih dahulu." });
    }

    // Klaim kuota kupon atomik setelah saldo terpotong (anti race kuota).
    if (couponId !== undefined) {
      const claimed = await consumeCoupon(couponId);
      if (!claimed) {
        await db
          .update(users)
          .set({ balance: sql`${users.balance} + ${payable}` })
          .where(eq(users.id, userId));
        return fail(400, { error: "Kuota kupon baru saja habis. Coba kupon lain." });
      }
    }

    // ⚠️ URUTAN PENTING (insiden 14 Des 2026): tulis order intent + ledger
    // SEBELUM provider dipanggil. Versi lama memanggil provider dulu lalu
    // insert DB; kalau insert gagal (komen emoji vs utf8mb3), user di-refund
    // tetapi order tetap hidup & ditagih di provider (modal owner bocor).
    const oid = newOrderOid();
    try {
      await db.transaction(async (tx) => {
        await tx.insert(orders).values({
          userId,
          oid,
          sid: String(s.providerServiceId),
          providerOrderId: "0",
          user: link || (username ? `@${username.replace(/^@/, "")}` : ""),
          serviceName: s.serviceName,
          serviceId: s.id,
          data: link || (username ? `@${username.replace(/^@/, "")}` : ""),
          komen: isCustomComments ? komen : "",
          quantity: finalQty,
          remains: finalQty,
          startCount: 0,
          price: payable,
          // Profit riil = dibayar (pasca-kupon) − modal provider untuk qty ini.
          // Katalog menyimpan modal murni di price_api (lihat service-sync), dan
          // `modalAmountFor` menyesuaikan semantik rate per type (per-1000 / per-pack).
          profit: Math.round(payable - modalAmountFor(s.type, Number(s.priceApi), finalQty)),
          status: "Pending",
          date: new Date().toISOString().slice(0, 10),
          time: new Date().toISOString().slice(11, 19),
          createdAt: new Date(),
          updatedAt: new Date(),
          providerId: s.providerId,
          isApi: 0,
          isRefund: 0,
          couponCode: applyCode,
          discount,
          // Tipe yang butuh link + username: simpan username agar admin/CS bisa
          // audit (tidak cukup jika hanya link di `data`/`user`).
          manualNotes:
            spec.needsLink && spec.needsUsername
              ? `Username: @${normalizeOrderUsername(username)}`
              : null,
          // Beri waktu 30 menit sebelum cron menyentuh order tanpa provider ID.
          nextPollAt: new Date(Date.now() + 30 * 60_000),
        });
        // Saldo sudah dideduct atomik di awal. NOTE di-sanitize ke ASCII:
        // balance_logs.note = utf8mb3 di TiDB, nama layanan ber-emoji bisa
        // menggagalkan insert ledger.
        await tx.insert(balanceLogs).values({
          userId,
          type: "order",
          amount: -payable,
          note: asciiSafe(
            applyCode
              ? `Pesan ${s.serviceName} (${oid}) — kupon ${applyCode}`
              : `Pesan ${s.serviceName} (${oid})`,
          ),
          createdAt: new Date(),
        });
      });
    } catch (e: any) {
      // Gagal SEBELUM provider → aman refund penuh + lepas kupon.
      try {
        await db
          .update(users)
          .set({ balance: sql`${users.balance} + ${payable}` })
          .where(eq(users.id, userId));
      } catch {
        /* refund best-effort */
      }
      if (couponId !== undefined) {
        try {
          await releaseCoupon(couponId);
        } catch {
          /* release best-effort */
        }
      }
      console.error(
        "[order] intent insert failed BEFORE provider (refunded):",
        String(e?.message ?? e),
      );
      return fail(500, {
        error: "Gagal menyimpan order. Saldo dikembalikan — coba lagi.",
      });
    }

    // Kirim ke provider SETELAH order lokal tersimpan.
    let sent: Awaited<ReturnType<typeof sendToProvider>>;
    try {
      sent = await sendToProvider(
        {
          providerId: s.providerId,
          providerServiceId: s.providerServiceId,
          type: s.type,
          serviceName: s.serviceName,
          isRefill: s.isRefill,
        },
        { link, quantity: finalQty, komen, username, extra },
      );
    } catch (e: any) {
      // Throw di sini hanya dari langkah SEBELUM request provider (DB/decrypt).
      await refundOrderIntent({
        oid,
        userId,
        amount: payable,
        reason: `Refund otomatis - gagal menyiapkan order ${oid}`,
      });
      if (couponId !== undefined) {
        try {
          await releaseCoupon(couponId);
        } catch {
          /* release best-effort */
        }
      }
      console.error("[order] prepare provider failed (refunded):", String(e?.message ?? e));
      return fail(502, {
        error: "Gagal memproses order. Saldo dikembalikan — coba lagi.",
      });
    }

    if ("error" in sent) {
      if (sent.rejected) {
        // Provider menjawab "error" → order PASTI tidak dibuat → refund.
        await refundOrderIntent({
          oid,
          userId,
          amount: payable,
          reason: `Refund otomatis - order ${oid} ditolak provider`,
        });
        if (couponId !== undefined) {
          try {
            await releaseCoupon(couponId);
          } catch {
            /* release best-effort */
          }
        }
        return fail(502, {
          error: `Gagal mengirim order ke provider: ${sent.error}. Saldo dikembalikan.`,
        });
      }
      // Timeout/non-JSON/jaringan: provider MUNGKIN sudah membuat order.
      // Jangan refund dan jangan biarkan cron auto-Error; tandai ambigu.
      await markProviderAmbiguous(oid, sent.error);
      console.error("[order] provider AMBIGU (tidak refund):", sent.error);
      return fail(502, {
        error:
          "Order sedang diverifikasi provider. Jangan ulangi pesanan ini — cek halaman Pesanan beberapa menit lagi.",
      });
    }

    await settleOrderProviderId(oid, sent.providerOrderId);

    // Simpan link favorit best-effort — jangan gagalkan order yang sudah jalan.
    if (saveLink) {
      try {
        await db
          .insert(savedLinks)
          .values({ userId, label: s.serviceName.slice(0, 100), link, serviceId: s.id });
      } catch (e) {
        console.error("[order] saveLink gagal (order tetap jalan):", e);
      }
    }

    throw redirect(303, "/pesanan");
  },
};
