/**
 * Order input helpers — normalisasi & validasi input form order.
 *
 * Satu sumber kebenaran untuk web `/pesan`, API `/api/v1` (add/bulk_add), dan
 * preview client. Semua fungsi murni (tanpa DB/provider) supaya aman diimport
 * ke bundle browser.
 */

import { orderFieldSpec } from "./catalog.ts";
import { isFixedPackageType } from "./pricing.ts";

export const ORDER_LINK_MAX_CHARS = 500;
export const ORDER_USERNAME_MAX_CHARS = 100;
export const ORDER_COMMENTS_MAX_CHARS = 200_000;
export const ORDER_COMMENTS_MAX_LINES = 10_000;

/** Normalisasi daftar komen: CRLF → LF, trim tiap baris, buang baris kosong. */
export function normalizeComments(raw: string | null | undefined): string {
  return String(raw ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");
}

/** Jumlah komen setelah normalisasi (baris whitespace tidak dihitung). */
export function countCommentLines(raw: string | null | undefined): number {
  const normalized = normalizeComments(raw);
  return normalized ? normalized.split("\n").length : 0;
}

/** Username tanpa prefix `@` di awal. */
export function normalizeOrderUsername(raw: string | null | undefined): string {
  return String(raw ?? "")
    .trim()
    .replace(/^@+/, "");
}

/**
 * Daftar username (Mentions Custom List): satu per baris atau dipisah koma.
 * `@` di awal tiap entri dibuang; entri kosong diabaikan.
 */
export function parseUsernameList(raw: string | null | undefined): string[] {
  return String(raw ?? "")
    .split(/[\n,]+/)
    .map((item) => normalizeOrderUsername(item))
    .filter(Boolean);
}

/** Validasi link target. Return pesan error atau `null` jika valid. */
export function validateOrderLink(
  raw: string | null | undefined,
): string | null {
  const link = String(raw ?? "").trim();
  if (!link) return "Link wajib diisi.";
  if (link.length > ORDER_LINK_MAX_CHARS)
    return `Link terlalu panjang (maks ${ORDER_LINK_MAX_CHARS} karakter).`;
  if (/\s/.test(link)) return "Link tidak boleh mengandung spasi.";
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return "Link tidak valid — sertakan https://";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    return "Link harus diawali http:// atau https://.";
  if (!url.hostname) return "Link tidak valid — host kosong.";
  return null;
}

/** Validasi username tunggal (Comment Likes / Mentions User Followers / Subscriptions). */
export function validateOrderUsername(
  raw: string | null | undefined,
): string | null {
  const username = normalizeOrderUsername(raw);
  if (!username) return "Username wajib diisi.";
  if (username.length > ORDER_USERNAME_MAX_CHARS)
    return `Username terlalu panjang (maks ${ORDER_USERNAME_MAX_CHARS} karakter).`;
  if (/\s/.test(username)) return "Username tidak boleh mengandung spasi.";
  if (!/^[A-Za-z0-9._-]+$/.test(username))
    return "Username hanya boleh berisi huruf, angka, titik, garis bawah, atau strip.";
  return null;
}

/** Validasi daftar username; return { error, usernames } dengan data ternormalisasi. */
export function validateUsernameList(raw: string | null | undefined): {
  error: string | null;
  usernames: string[];
} {
  const usernames = parseUsernameList(raw);
  if (usernames.length === 0)
    return { error: "Daftar username wajib diisi.", usernames };
  for (const username of usernames) {
    const error = validateOrderUsername(username);
    if (error) return { error, usernames };
  }
  return { error: null, usernames };
}

export function validateOrderComments(
  raw: string | null | undefined,
): string | null {
  const comments = normalizeComments(raw);
  if (!comments) return "Komentar wajib diisi.";
  if (comments.length > ORDER_COMMENTS_MAX_CHARS)
    return `Komentar terlalu panjang (maks ${ORDER_COMMENTS_MAX_CHARS} karakter).`;
  if (countCommentLines(comments) > ORDER_COMMENTS_MAX_LINES)
    return `Komentar terlalu banyak (maks ${ORDER_COMMENTS_MAX_LINES} baris).`;
  return null;
}

export type BillableSource =
  "pack" | "comments" | "usernames" | "subscription" | "quantity";

export type BillableQuantity = {
  quantity: number;
  source: BillableSource;
};

/**
 * Qty yang dikirim/ditagih per tipe layanan — paritas web, API, dan client.
 *
 * - Package / Custom Comments Package → 1 pack (provider hanya menerima
 *   link/comments tanpa quantity; rate katalog = per-pack).
 * - Custom Comments → jumlah baris komen (setelah normalisasi).
 * - Mentions Custom List → jumlah username (provider menentukan qty dari list).
 * - Subscriptions → `max` per post.
 * - Sisanya → stepper quantity.
 */
export function billableQuantityFor(
  type: string,
  serviceName: string,
  input: {
    quantity?: number | string;
    comments?: string;
    usernames?: string;
    subscriptionMax?: number | string;
  },
): BillableQuantity {
  if (isFixedPackageType(type)) return { quantity: 1, source: "pack" };

  const spec = orderFieldSpec(type, serviceName);
  if (spec.isComments)
    return { quantity: countCommentLines(input.comments), source: "comments" };
  if (spec.params.includes("usernames"))
    return {
      quantity: parseUsernameList(input.usernames).length,
      source: "usernames",
    };
  if ((type || "").trim() === "Subscriptions")
    return {
      quantity: Math.max(0, Math.floor(Number(input.subscriptionMax) || 0)),
      source: "subscription",
    };
  return {
    quantity: Math.max(0, Math.floor(Number(input.quantity) || 0)),
    source: "quantity",
  };
}
