import { randomInt } from "node:crypto";
import { db } from "@socio/db";
import { orders, users, balanceLogs } from "@socio/db/schema";
import { and, eq, sql } from "drizzle-orm";
import { asciiSafe } from "$lib/format";

/**
 * Order intent: row lokal ditulis SEBELUM provider dipanggil.
 *
 * Insiden 14 Des 2026: `/pesan` mengirim order ke SMMturk lebih dulu, lalu
 * insert `orders` gagal karena kolom `komen` masih utf8mb3 (komentar beremoji).
 * Akibatnya user melihat "gagal" + saldo di-refund, tetapi order tetap hidup
 * dan ditagih di provider. Baris intent menutup celah itu: kalau insert lokal
 * gagal, provider belum pernah dipanggil.
 */

export const PROVIDER_ORDER_ID_MARK = "PROVIDER_ORDER_ID:";
export const PROVIDER_AMBIGUOUS_MARK = "PROVIDER_AMBIGUOUS:";

/**
 * Bedakan penolakan eksplisit provider dari kegagalan ambigu.
 * - "Provider error: ..." = API menjawab error → order PASTI tidak dibuat.
 * - "{...}" = API menjawab JSON tanpa `order` → order tidak dibuat.
 * - timeout/abort/fetch failed/non-JSON/network = AMBIGU (order mungkin ada).
 */
export function isExplicitProviderRejection(message: string): boolean {
  const m = String(message ?? "").trim();
  return m.startsWith("Provider error") || m.startsWith("{");
}

/** OID unik — Date.now() saja bisa tabrakan pada double-submit/parallel. */
export function newOrderOid(): string {
  return `SOC-${Date.now()}${randomInt(0, 1_000_000).toString().padStart(6, "0")}`;
}

/**
 * Tandai order intent gagal di provider yang MENOLAK secara eksplisit, lalu
 * kembalikan saldo + catat ledger refund. Idempotent via `is_refund=0` CAS.
 * Kalau transaksi gagal, status diubah ke Error agar cron auto-refund membayar.
 */
export async function refundOrderIntent(params: {
  oid: string;
  userId: number;
  amount: number;
  reason: string;
}): Promise<boolean> {
  const { oid, userId, amount, reason } = params;
  let credited = false;
  try {
    await db.transaction(async (tx) => {
      const [claim]: any = await tx
        .update(orders)
        .set({
          status: "Error" as any,
          isRefund: 1,
          price: 0,
          nextPollAt: null,
          updatedAt: new Date(),
        })
        .where(and(eq(orders.oid, oid), eq(orders.isRefund, 0)));
      const affected = Number((Array.isArray(claim) ? claim[0] : claim)?.affectedRows ?? 0);
      if (affected === 0) return;
      if (amount > 0) {
        await tx
          .update(users)
          .set({ balance: sql`${users.balance} + ${amount}` })
          .where(eq(users.id, userId));
        await tx.insert(balanceLogs).values({
          userId,
          type: "ref",
          amount,
          note: asciiSafe(reason),
          createdAt: new Date(),
        });
      }
      credited = affected > 0;
    });
  } catch (e) {
    console.error("[order-intent] refund gagal, serahkan ke cron auto-refund:", e);
    await db
      .update(orders)
      .set({ status: "Error" as any, nextPollAt: null, updatedAt: new Date() })
      .where(and(eq(orders.oid, oid), eq(orders.isRefund, 0)))
      .catch(() => {});
  }
  return credited;
}

/**
 * Provider tidak terjangkau/timeout/non-JSON → TIDAK pasti gagal (order bisa
 * sudah dibuat). Jangan refund; tandai ambigu agar cron tidak auto-Error dan
 * admin bisa rekonsiliasi manual.
 */
export async function markProviderAmbiguous(oid: string, error: string): Promise<void> {
  await db
    .update(orders)
    .set({
      apiOrderLog: asciiSafe(`${PROVIDER_AMBIGUOUS_MARK} ${error}`).slice(0, 4000),
      nextPollAt: new Date(Date.now() + 30 * 60_000),
      updatedAt: new Date(),
    })
    .where(eq(orders.oid, oid));
}

/**
 * Simpan provider order id setelah provider menerima order. Retry singkat;
 * kalau tetap gagal, tulis id ke api_order_log supaya cron bisa memulihkannya
 * (bukan auto-Error/refund order yang nyatanya hidup di provider).
 */
export async function settleOrderProviderId(
  oid: string,
  providerOrderId: string,
): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await db
        .update(orders)
        .set({
          providerOrderId,
          nextPollAt: new Date(Date.now() + 60_000),
          updatedAt: new Date(),
        })
        .where(eq(orders.oid, oid));
      return true;
    } catch (e) {
      if (attempt < 2) await new Promise((r) => setTimeout(r, 200 * (attempt + 1)));
      else {
        console.error("[order-intent] simpan providerOrderId gagal:", providerOrderId, e);
      }
    }
  }
  try {
    await db
      .update(orders)
      .set({
        apiOrderLog: asciiSafe(`${PROVIDER_ORDER_ID_MARK}${providerOrderId}`),
        nextPollAt: new Date(Date.now() + 5 * 60_000),
        updatedAt: new Date(),
      })
      .where(eq(orders.oid, oid));
  } catch (e) {
    console.error("[order-intent] fallback providerOrderId juga gagal:", providerOrderId, e);
  }
  return false;
}
