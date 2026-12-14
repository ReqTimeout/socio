import { db } from "@socio/db";
import { orders, users, services } from "@socio/db/schema";
import { sql, eq, ne, and, desc } from "drizzle-orm";
import { redirect, fail } from "@sveltejs/kit";
import { logAudit, assertAdmin, assertAdminRate, assertAdminCan } from "$lib/server/admin";
import { notifyOrderUpdate } from "$lib/server/notification";
import { modalAmountFor } from "@socio/core/pricing";
import { isLiveAtProvider } from "@socio/core/order-status";
import { requestOrderCancel } from "$lib/server/order-cancel";
import { ledgerRefundProofs, refundStateOf, charged } from "$lib/server/refund";
import type { PageServerLoad, Actions } from "./$types";

const UPDATABLE_FROM = ["Pending", "Processing", "In progress"];
// F11/F12 — "Canceled" SENGAJA tidak ditambah ke sini. Override status mentah
// akan melangkahi provider dan mengulangi kebocoran modal (customer refund,
// provider masih menagih). Jalan yang benar ialah action `cancel` di bawah,
// yang mengirim permintaan ke provider dan menunggu konfirmasi.
const UPDATABLE_TO = ["Success", "Error", "Partial", "Processing", "Pending"];
const EDITABLE_STATUS = ["Pending", "Processing", "In progress", "Error", "Partial"];
const REFUNDABLE_STATUS = ["Pending", "Processing", "In progress", "Error", "Partial", "Canceled"];

export const load: PageServerLoad = async ({ locals, url }) => {
  if (!locals.user) throw redirect(303, "/login");
  if (locals.user.level !== "Admin") throw redirect(303, "/"); // A-02
  const status = String(url.searchParams.get("status") ?? "");
  const q = String(url.searchParams.get("q") ?? "");
  // hideAdmin=1 → sembunyikan order internal (akun level Admin). Default 0 = tampil semua
  // agar admin bisa kontrol penuh termasuk order test sendiri.
  const hideAdmin = url.searchParams.get("hideAdmin") === "1";
  const rawP = Number(url.searchParams.get("p") ?? 1);
  const page = Number.isFinite(rawP) && rawP >= 1 && rawP <= 1000 ? rawP : 1; // A-15
  const limit = 25;
  const offset = (page - 1) * limit;

  // exclude order milik user level Admin (samakan logika lama: user_id != admin)
  const notAdmin = sql`(${users.level} IS NULL OR ${users.level} <> 'Admin')`;

  const conds = hideAdmin ? [notAdmin] : [];
  if (status) conds.push(eq(orders.status, status as never));
  if (q)
    conds.push(
      sql`(${orders.id} = ${Number(q) || 0} OR ${users.username} LIKE ${"%" + q + "%"} OR ${orders.serviceName} LIKE ${"%" + q + "%"} OR ${orders.status} LIKE ${"%" + q + "%"})`,
    );
  const where = and(...conds);

  const [rows, totalRow, statRow] = await Promise.all([
    db
      .select({
        id: orders.id,
        userId: orders.userId,
        username: users.username,
        userLevel: users.level,
        serviceName: orders.serviceName,
        link: orders.data,
        quantity: orders.quantity,
        price: orders.price,
        profit: orders.profit,
        // MODAL per-1k dari katalog SMMturk (services.price_api = rate provider
        // IDR/1k pasca rebase Sep-2026). ModalTotal = modal × qty / divisor,
        // divisor mengikuti semantik rate `services.type` (Package = per-pack).
        // Dipakai admin utk sanity-check: hargaJual - modalTotal harus ≈ profit
        // dan jual:modal ratio ≈ (1 + markupPctLevel/100).
        modalPer1k: services.priceApi,
        serviceType: services.type,
        status: orders.status,
        startCount: orders.startCount,
        remains: orders.remains,
        providerId: orders.providerId,
        providerOrderId: orders.providerOrderId,
        isApi: orders.isApi,
        isRefund: orders.isRefund,
        // Bukti refund = ledger saldo (balance_logs type 'ref'), BUKAN flag
        // is_refund saja (flag bisa bohong dua arah; ledger uang tidak).
        // F1: di-fold setelah query via ledgerRefundProofs — tanpa REGEXP per
        // baris. Lihat lib/server/refund.ts.
        komen: orders.komen,
        usernameInput: orders.usernameInput,
        manualNotes: orders.manualNotes,
        apiOrderLog: orders.apiOrderLog,
        apiStatusLog: orders.apiStatusLog,
        createdAt: orders.createdAt,
        updatedAt: orders.updatedAt,
      })
      .from(orders)
      .leftJoin(users, eq(orders.userId, users.id))
      // orders.service_id menyimpan services.id (internal PK row), bukan
      // services.provider_service_id (external SMMturk id). Cek pesan/+page
      // .server.ts L311 & api/v1/+server.ts L264 insert `serviceId: svc.id`.
      .leftJoin(services, eq(services.id, orders.serviceId))
      .where(where)
      .orderBy(desc(orders.id))
      .limit(limit)
      .offset(offset),
    db
      .select({ total: sql<number>`count(*)` })
      .from(orders)
      .leftJoin(users, eq(orders.userId, users.id))
      .where(where),
    db
      .select({
        successCount: sql<number>`COALESCE(SUM(CASE WHEN ${orders.status} = 'Success' THEN 1 ELSE 0 END),0)`,
        successTotal: sql<number>`COALESCE(SUM(CASE WHEN ${orders.status} = 'Success' THEN ${orders.price} ELSE 0 END),0)`,
        pendingCount: sql<number>`COALESCE(SUM(CASE WHEN ${orders.status} = 'Pending' THEN 1 ELSE 0 END),0)`,
        pendingTotal: sql<number>`COALESCE(SUM(CASE WHEN ${orders.status} = 'Pending' THEN ${orders.price} ELSE 0 END),0)`,
        // F12 — 'Canceling' = masih hidup di provider, jadi tergolong in-flight.
        // Tanpanya empat kartu KPI tidak mencakup semua status dan jumlahnya tidak
        // relate dengan total. Band cancelWatch di bawah = subset.
        processingCount: sql<number>`COALESCE(SUM(CASE WHEN ${orders.status} IN ('Processing','In progress','Refilling','Canceling') THEN 1 ELSE 0 END),0)`,
        processingTotal: sql<number>`COALESCE(SUM(CASE WHEN ${orders.status} IN ('Processing','In progress','Refilling','Canceling') THEN ${orders.price} ELSE 0 END),0)`,
        errorCount: sql<number>`COALESCE(SUM(CASE WHEN ${orders.status} IN ('Canceled','Error','Partial') THEN 1 ELSE 0 END),0)`,
        errorTotal: sql<number>`COALESCE(SUM(CASE WHEN ${orders.status} IN ('Canceled','Error','Partial') THEN ${orders.price} ELSE 0 END),0)`,
        // Refund stats: pakai flag is_refund (indexed, O(1) per baris) untuk
        // AGGREGATE — correlated REGEXP subquery (ledgerRefundExists) di sini
        // bikin query macet 30+ menit karena scan balance_logs × 38k orders.
        // Per-row ledger check tetap ledger-first di 25 baris paginated —
        // di-fold via ledgerRefundProofs (F1, tanpa REGEXP).
        refundedCount: sql<number>`COALESCE(SUM(CASE WHEN ${orders.isRefund} = 1 THEN 1 ELSE 0 END),0)`,
        refundedTotal: sql<number>`COALESCE(SUM(CASE WHEN ${orders.isRefund} = 1 THEN ${orders.price} ELSE 0 END),0)`,
        // WAJIB 0. Kalau >0: ada order batal/gagal yang saldonya belum kembali
        // → cron auto-refund (*/15 menit) macet atau order di-escape manual.
        refundPending: sql<number>`COALESCE(SUM(CASE WHEN ${orders.status} IN ('Canceled','Error','Partial') AND ${orders.isRefund} = 0 THEN 1 ELSE 0 END),0)`,
        // F12 — cancel sudah dikirim ke provider tetapi belum dikonfirmasi. Uang
        // customer BELUM kembali dan modal owner masih di provider. Kalau angka
        // ini kekal >0 lama, provider tidak memproses cancel → tagih provider.
        cancelPendingCount: sql<number>`COALESCE(SUM(CASE WHEN ${orders.status} = 'Canceling' THEN 1 ELSE 0 END),0)`,
        cancelPendingTotal: sql<number>`COALESCE(SUM(CASE WHEN ${orders.status} = 'Canceling' THEN ${orders.price} ELSE 0 END),0)`,
      })
      .from(orders)
      .leftJoin(users, eq(orders.userId, users.id))
      .where(ne(users.level, "Admin")),
  ]);

  const total = Number(totalRow[0]?.total ?? 0);
  const s = statRow[0];

  // F1 — bukti refund ledger: satu query ber-index user_id + fold pure,
  // pengganti subquery REGEXP per baris yang bikin list ~7 detik.
  const proofs = await ledgerRefundProofs(rows);

  // Kaya-row utk admin: hitung total modal + margin riil per order.
  //   modalTotal = services.price_api × qty dengan pembagi mengikuti semantik
  //   rate `services.type` (per-1000 tipe biasa, per-pack utk Package) — sama
  //   seperti jalur checkout (lihat pricing.ts `modalAmountFor`).
  //   jual:modal ratio = price / modalTotal — harus ≈ (1 + markup%/100) kalau
  //   pricing rules tidak berubah sejak order dibuat.
  const ordersView = rows.map((o) => {
    const p = proofs.get(Number(o.id)) ?? { refundedLedger: 0, refundedAt: null };
    const modal = Number((o as any).modalPer1k ?? 0);
    const qty = Number(o.quantity) || 0;
    const modalTotal = modalAmountFor((o as any).serviceType, modal, qty);
    const paid = Number(o.price) || 0;
    const refunded = p.refundedLedger;
    const profitActual = Number(o.profit) || 0;
    const profitExpected = paid - modalTotal;
    const ratio = modalTotal > 0 ? paid / modalTotal : 0;
    return {
      ...o,
      refundedLedger: p.refundedLedger,
      refundedAt: p.refundedAt,
      modalTotal,
      profitActual,
      profitExpected,
      ratioPct: Math.round((ratio - 1) * 1000) / 10,
      profitMismatch: Math.abs(profitActual - profitExpected) > 1,
      // Refund untuk label UI: state + nominal ledger + harga awal sesungguhnya.
      refunded,
      refundState: refundStateOf({
        status: o.status,
        isRefund: o.isRefund,
        refundedLedger: refunded,
      }),
      charged: charged(paid, refunded),
      // F12/H5 — order masih hidup di provider? UI pakai ini untuk menampilkan
      // checkbox override `ackProvider` + band peringatan sebelum refund manual.
      liveAtProvider: isLiveAtProvider(o.status),
    };
  });

  return {
    orders: ordersView,
    status,
    q,
    hideAdmin,
    page,
    total,
    pages: Math.ceil(total / limit),
    stats: {
      success: { count: Number(s.successCount), total: Number(s.successTotal) },
      pending: { count: Number(s.pendingCount), total: Number(s.pendingTotal) },
      processing: { count: Number(s.processingCount), total: Number(s.processingTotal) },
      error: { count: Number(s.errorCount), total: Number(s.errorTotal) },
      refunded: { count: Number(s.refundedCount), total: Number(s.refundedTotal) },
      refundPending: Number(s.refundPending),
      cancelPending: {
        count: Number(s.cancelPendingCount),
        total: Number(s.cancelPendingTotal),
      },
    },
  };
};

export const actions: Actions = {
  // ubah status order manual (hanya dari status non-final) + notif user + audit
  updateStatus: async ({ request, locals }) => {
    assertAdmin(locals);
    const _g = await assertAdminCan(locals, "orders:edit");
    if (_g) return _g;
    const _rate = await assertAdminRate("order-status", (locals as any).ip ?? "0.0.0.0", 30, 60);
    if (_rate) return _rate;
    const form = await request.formData();
    const id = Number(form.get("id"));
    const status = String(form.get("status") ?? "");
    if (!Number.isFinite(id) || id <= 0) return fail(400, { error: "ID order tidak valid." });
    if (!UPDATABLE_TO.includes(status)) return fail(400, { error: "Status tidak valid." });

    const [o] = await db
      .select({ status: orders.status, userId: orders.userId })
      .from(orders)
      .where(eq(orders.id, id))
      .limit(1);
    if (!o) return fail(404, { error: "Order tidak ditemukan." });
    if (!UPDATABLE_FROM.includes(o.status))
      return fail(400, { error: `Order status "${o.status}" tidak bisa diubah manual.` });

    await db
      .update(orders)
      .set({ status: status as never })
      .where(eq(orders.id, id));
    if (o.userId) await notifyOrderUpdate(o.userId, id, status);
    await logAudit({
      adminId: Number(locals.user.id),
      action: "update_order_status",
      entity: "order",
      entityId: id,
      detail: { from: o.status, to: status },
      ip: (locals as any).ip,
    });
    return { success: `Order #${id} → ${status}.` };
  },

  // edit detail provider (provider_order_id, start_count, remains) + audit
  editProvider: async ({ request, locals }) => {
    assertAdmin(locals);
    const _g = await assertAdminCan(locals, "orders:edit");
    if (_g) return _g;
    const _rate = await assertAdminRate("order-edit", (locals as any).ip ?? "0.0.0.0", 30, 60);
    if (_rate) return _rate;
    const form = await request.formData();
    const id = Number(form.get("id"));
    const providerOrderId = String(form.get("providerOrderId") ?? "").trim();
    const startCount = Number(form.get("startCount") ?? 0);
    const remains = Number(form.get("remains") ?? 0);
    if (!Number.isFinite(id) || id <= 0) return fail(400, { error: "Order tidak valid." });
    if (!Number.isFinite(startCount) || startCount < 0)
      return fail(400, { error: "Start count harus >= 0." });
    if (!Number.isFinite(remains) || remains < 0)
      return fail(400, { error: "Remains harus >= 0." });

    const [o] = await db
      .select({ status: orders.status })
      .from(orders)
      .where(eq(orders.id, id))
      .limit(1);
    if (!o) return fail(404, { error: "Order tidak ditemukan." });
    if (!EDITABLE_STATUS.includes(o.status))
      return fail(400, { error: `Order status "${o.status}" tidak bisa diedit.` });

    await db.update(orders).set({ providerOrderId, startCount, remains }).where(eq(orders.id, id));
    await logAudit({
      adminId: Number(locals.user.id),
      action: "edit_order_provider",
      entity: "order",
      entityId: id,
      detail: { providerOrderId, startCount, remains },
      ip: (locals as any).ip,
    });
    return { success: `Detail provider order #${id} disimpan.` };
  },

  /**
   * F12/F11 — cancel order DI PROVIDER, bukan cancel lokal. Helper bersama dengan
   * user /pesanan supaya hanya ada SATU jalur cancel. Tidak ada refund di sini:
   * cron auto-refund membayar setelah provider konfirmasi Canceled/Error/Partial.
   * Ini juga jalan keluar untuk order `In progress` yang sebelumnya terjebak.
   */
  cancel: async ({ request, locals }) => {
    assertAdmin(locals);
    const _g = await assertAdminCan(locals, "orders:edit");
    if (_g) return _g;
    const _rate = await assertAdminRate("order-cancel", (locals as any).ip ?? "0.0.0.0", 20, 60);
    if (_rate) return _rate;
    const form = await request.formData();
    const id = Number(form.get("id"));
    if (!Number.isFinite(id) || id <= 0) return fail(400, { error: "ID order tidak valid." });

    const r = await requestOrderCancel(id, {
      adminId: Number(locals.user.id),
      ip: (locals as any).ip,
    });
    if (!r.ok) {
      switch (r.reason) {
        case "not_found":
          return fail(404, { error: "Order tidak ditemukan." });
        case "not_supported":
          return fail(400, { error: "Layanan ini tidak bisa dibatalkan setelah di-order." });
        case "rejected":
          return fail(409, { error: "Provider menolak cancel — order sudah mulai diproses." });
        case "unreachable":
          return fail(503, {
            error:
              "Provider tidak terjangkau. Order TIDAK dibatalkan dan TIDAK di-refund — coba lagi sebentar.",
          });
        case "already":
          return fail(409, {
            error: "Cancel order ini sudah diminta, sedang menunggu konfirmasi provider.",
          });
        default:
          return fail(400, { error: "Order status ini tidak bisa dibatalkan." });
      }
    }
    return {
      success:
        r.state === "canceling"
          ? `Cancel order #${id} dikirim ke provider. Menunggu konfirmasi — belum ada refund.`
          : `Order #${id} dibatalkan (tak terlacak di provider). Cron auto-refund akan mengembalikan dana.`,
    };
  },

  /**
   * Refund manual per order — LANGSUNG dieksekusi ke saldo konsumen (tanpa approval kedua).
   * Tetap dijaga: assertAdmin + rate-limit + audit_log + CAS is_refund (anti refund ganda).
   */
  refund: async ({ request, locals }) => {
    assertAdmin(locals);
    const _g = await assertAdminCan(locals, "refund:approve");
    if (_g) return _g;
    const _rate = await assertAdminRate("order-refund", (locals as any).ip ?? "0.0.0.0", 10, 60);
    if (_rate) return _rate;
    const form = await request.formData();
    const id = Number(form.get("id"));
    const rawAmount = Number(form.get("amount") ?? 0);
    const reason = String(form.get("reason") ?? "").trim();

    if (!Number.isFinite(id) || id <= 0) return fail(400, { error: "ID order tidak valid." });
    if (!reason) return fail(400, { error: "Alasan refund wajib diisi." });

    const [o] = await db
      .select({
        status: orders.status,
        userId: orders.userId,
        price: orders.price,
        isRefund: orders.isRefund,
      })
      .from(orders)
      .where(eq(orders.id, id))
      .limit(1);
    if (!o) return fail(404, { error: "Order tidak ditemukan." });
    if (o.isRefund) return fail(409, { error: `Order #${id} sudah di-refund sebelumnya.` });
    if (!REFUNDABLE_STATUS.includes(o.status))
      return fail(400, { error: `Order status "${o.status}" tidak bisa di-refund.` });
    if (!o.userId) return fail(400, { error: "Order tidak punya user (API/anonim)." });

    // F12/H5 — order masih hidup di provider: refund di sini mengembalikan uang
    // customer sementara provider masih menagih modal owner. Wajib Cancel dulu,
    // kecuali admin menandai override secara sadar (checkbox ackProvider → audit).
    if (isLiveAtProvider(o.status) && String(form.get("ackProvider") ?? "") !== "1") {
      return fail(409, {
        error: `Order #${id} masih hidup di provider (${o.status}). Cancel dulu di provider — cron auto-refund membayar setelah provider konfirmasi. Untuk override sadar, centang "Saya paham provider masih menagih" lalu ulangi.`,
      });
    }

    const price = Number(o.price) || 0;
    const want = rawAmount > 0 ? rawAmount : price;
    const refundAmount = Math.min(want, price);
    if (refundAmount <= 0)
      return fail(400, { error: "Harga order 0 — tidak ada dana untuk di-refund." });

    try {
      const { requestRefund } = await import("$lib/server/refund");
      const res: any = await requestRefund({
        orderId: id,
        amount: refundAmount,
        reason,
        requestedBy: Number(locals.user.id),
        ip: (locals as any).ip,
        // Override sadar admin (checkbox di UI). Choke point executeRefund
        // merekamnya di audit_log + note ledger supaya bisa dilacak.
        ackProvider: String(form.get("ackProvider")) === "1",
      });
      const done = Number(res?.amount ?? refundAmount);
      return {
        success: `Order #${id} di-refund Rp${done.toLocaleString("id-ID")} langsung ke saldo konsumen.`,
      };
    } catch (e: any) {
      return fail(400, { error: e?.message ?? "Gagal request refund." });
    }
  },
};
