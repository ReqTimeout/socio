import { db } from "@socio/db";
import { orders, services, provider } from "@socio/db/schema";
import { eq, desc, and, inArray } from "drizzle-orm";
import { smmturkStatusFor } from "@socio/core/smmturk";
import { decryptSecret } from "$lib/server/crypto";
import type { PageServerLoad } from "./$types";

/**
 * Halaman langganan (Subscriptions) — BACA SAJA.
 *
 * Order bertipe `Subscriptions` tidak punya `remains`/`start_count`. Provider
 * membalas `action=status` dengan bentuk berbeda — `{status, expiry, posts,
 * old_posts, orders, old_orders}` — dan `mapProviderStatus()` tidak mengenali
 * `"Active"`, jadi cron status-polling tidak menulis status: order tetap
 * `Pending` selamanya dan terlihat seperti "tidak ada di provider". Halaman ini
 * menampilkan bentuk sebenarnya dari provider.
 *
 * Halaman ini TIDAK menulis ke DB dan TIDAK mengubah status order — hanya
 * membaca. Perbaikan status/polling adalah pekerjaan terpisah.
 */

// Batas langganan yang di-poll live ke provider per muat halaman.
const LIVE_CAP = 100;

type SubState = "ok" | "notsent" | "nokey" | "missing" | "error";

type SubLive = {
  state: SubState;
  message: string | null;
  providerStatus: string | null;
  expiry: string | null;
  posts: number | null;
  oldPosts: number | null;
  childOrders: string[];
  oldChildOrders: string[];
};

function emptyLive(state: SubState, message: string | null = null): SubLive {
  return {
    state,
    message,
    providerStatus: null,
    expiry: null,
    posts: null,
    oldPosts: null,
    childOrders: [],
    oldChildOrders: [],
  };
}

function toNum(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** `orders` / `old_orders` = array ID order turunan; buang kosong & "0". */
function toIds(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => String(x ?? "").trim()).filter((s) => s !== "" && s !== "0");
}

export const load: PageServerLoad = async ({ locals }) => {
  const userId = Number(locals.user!.id);

  const base = await db
    .select({
      id: orders.id,
      oid: orders.oid,
      serviceName: orders.serviceName,
      data: orders.data,
      quantity: orders.quantity,
      status: orders.status,
      price: orders.price,
      createdAt: orders.createdAt,
      updatedAt: orders.updatedAt,
      providerId: orders.providerId,
      providerOrderId: orders.providerOrderId,
    })
    .from(orders)
    .innerJoin(services, eq(services.id, orders.serviceId))
    .where(and(eq(orders.userId, userId), eq(services.type, "Subscriptions")))
    .orderBy(desc(orders.createdAt))
    .limit(300);

  // Default: order yang belum pernah dikirim ke provider.
  const live = new Map<number, SubLive>();
  for (const o of base) {
    const poid = String(o.providerOrderId ?? "").trim();
    live.set(Number(o.id), poid && poid !== "0" ? emptyLive("missing") : emptyLive("notsent"));
  }

  const trackable = base
    .filter((o) => {
      const poid = String(o.providerOrderId ?? "").trim();
      return poid !== "" && poid !== "0";
    })
    .slice(0, LIVE_CAP);

  if (trackable.length > 0) {
    // Endpoint + key per provider milik order (bukan hardcode SMMturk).
    const pids = [...new Set(trackable.map((o) => Number(o.providerId)))];
    const provRows = await db
      .select({ id: provider.id, apiUrlOrder: provider.apiUrlOrder, apiKey: provider.apiKey })
      .from(provider)
      .where(inArray(provider.id, pids));
    const provMap = new Map(provRows.map((p) => [Number(p.id), p]));

    const byProvider = new Map<number, typeof trackable>();
    for (const o of trackable) {
      const list = byProvider.get(Number(o.providerId)) ?? [];
      list.push(o);
      byProvider.set(Number(o.providerId), list);
    }

    for (const [pid, list] of byProvider) {
      const p = provMap.get(pid);
      const key = p?.apiKey ? decryptSecret(p.apiKey) : "";
      if (!key) {
        for (const o of list) live.set(Number(o.id), emptyLive("nokey"));
        continue;
      }
      const endpoint = p?.apiUrlOrder || "https://smmturk.org/api/v2";
      try {
        const res = await smmturkStatusFor(
          endpoint,
          key,
          list.map((o) => String(o.providerOrderId)),
        );
        for (const o of list) {
          const id = Number(o.id);
          const r = res[String(o.providerOrderId)];
          // Provider bisa mengembalikan string error untuk ID tidak valid
          // (bukan objek) — bedakan dari "tidak ada key".
          if (r === undefined || r === null) {
            live.set(id, emptyLive("missing"));
            continue;
          }
          if (typeof r === "string") {
            live.set(id, emptyLive("error", r));
            continue;
          }
          const rec = r as Record<string, unknown>;
          live.set(id, {
            state: "ok",
            message: null,
            providerStatus:
              rec.status === undefined || rec.status === null ? null : String(rec.status),
            expiry: rec.expiry === undefined || rec.expiry === null ? null : String(rec.expiry),
            posts: toNum(rec.posts),
            oldPosts: toNum(rec.old_posts),
            childOrders: toIds(rec.orders),
            oldChildOrders: toIds(rec.old_orders),
          });
        }
      } catch (e) {
        console.warn(`[langganan] status provider ${pid} gagal:`, e);
        for (const o of list) live.set(Number(o.id), emptyLive("error"));
      }
    }
  }

  const rows = base.map((o) => ({
    ...o,
    sub: live.get(Number(o.id)) ?? emptyLive("missing"),
  }));

  return {
    rows,
    lastUpdate: new Date().toISOString(),
  };
};
