/**
 * Regression test — normalisasi/validasi input order + qty tertagih per tipe.
 *
 * Bug acuan audit form order socio.my 2026-12-14:
 *   F1 comments min/max tidak divalidasi,
 *   F2 tipe tanpa quantity tetap ditagih stepper,
 *   F3 Custom Comments Package ditagih lineCount × rate pack,
 *   F8 hitungan baris komen tidak trim/CRLF.
 *
 * Murni offline — tidak menyentuh DB/provider/order.
 *
 * Run: node --experimental-strip-types packages/core/test/order-input.test.ts
 */
import assert from "node:assert/strict";

import {
  normalizeComments,
  countCommentLines,
  normalizeOrderUsername,
  parseUsernameList,
  validateOrderLink,
  validateOrderUsername,
  validateUsernameList,
  validateOrderComments,
  billableQuantityFor,
} from "../src/order-input.ts";

let pass = 0;
let fail = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    pass++;
    console.log(`  ok   ${name}`);
  } catch (e) {
    fail++;
    console.log(`  FAIL ${name}`);
    console.log(`       ${(e as Error).message.split("\n").join("\n       ")}`);
  }
}

test("normalizeComments: CRLF, trim baris, buang baris kosong/whitespace", () => {
  assert.equal(
    normalizeComments("  halo \r\n\r\n  dunia  \n   \n"),
    "halo\ndunia",
  );
  assert.equal(countCommentLines("  halo \r\n\r\n  dunia  \n   \n"), 2);
  assert.equal(countCommentLines(""), 0);
  assert.equal(countCommentLines(" \n \r\n "), 0);
});

test("normalizeOrderUsername + parseUsernameList: buang @ dan entri kosong", () => {
  assert.equal(normalizeOrderUsername("  @@budi "), "budi");
  assert.deepEqual(parseUsernameList("@budi\n ani , @cecep,,\n"), [
    "budi",
    "ani",
    "cecep",
  ]);
});

test("validateOrderLink: wajib http(s), tolak javascript/spasi/terlalu panjang", () => {
  assert.equal(validateOrderLink("https://instagram.com/p/abc"), null);
  assert.equal(validateOrderLink("http://t.me/channel"), null);
  assert.match(validateOrderLink("javascript:alert(1)") ?? "", /http/);
  assert.match(validateOrderLink("instagram.com/abc") ?? "", /https/);
  assert.match(validateOrderLink("https://x.com/a b") ?? "", /spasi/);
  assert.match(
    validateOrderLink(`https://x.com/${"a".repeat(600)}`) ?? "",
    /panjang/,
  );
});

test("validateOrderUsername: charset aman, tanpa spasi, batas panjang", () => {
  assert.equal(validateOrderUsername("@budi.santoso_1"), null);
  assert.match(validateOrderUsername("") ?? "", /wajib/);
  assert.match(validateOrderUsername("budi santoso") ?? "", /spasi/);
  assert.match(validateOrderUsername("budi<script>") ?? "", /huruf/);
  assert.match(validateOrderUsername("a".repeat(120)) ?? "", /panjang/);
});

test("validateUsernameList: menormalkan list dan menolak entri invalid", () => {
  const ok = validateUsernameList("@budi\nani");
  assert.equal(ok.error, null);
  assert.deepEqual(ok.usernames, ["budi", "ani"]);
  const bad = validateUsernameList("budi\nani santoso");
  assert.match(bad.error ?? "", /spasi/);
  assert.match(validateUsernameList("")?.error ?? "", /wajib/);
});

test("validateOrderComments: menolak kosong/whitespace dan komentar kebanyakan", () => {
  assert.equal(validateOrderComments("halo\ndunia"), null);
  assert.match(validateOrderComments("   \n  ") ?? "", /wajib/);
  assert.match(validateOrderComments("x".repeat(200_001)) ?? "", /panjang/);
  assert.match(validateOrderComments("a\n".repeat(10_001)) ?? "", /banyak/);
});

test("billableQuantityFor: Custom Comments = baris komen ternormalisasi (F1/F8)", () => {
  const result = billableQuantityFor("Custom Comments", "IG Custom Comments", {
    comments: " satu \r\n\r\n dua \n   \n tiga ",
  });
  assert.equal(result.source, "comments");
  assert.equal(result.quantity, 3);
});

test("billableQuantityFor: nama Custom Comments fallback saat type Default (F1)", () => {
  const result = billableQuantityFor("Default", "Instagram Custom Comments", {
    comments: "satu\ndua",
    quantity: 500,
  });
  assert.equal(result.source, "comments");
  assert.equal(result.quantity, 2);
});

test("billableQuantityFor: Custom Comments Package = 1 pack, bukan lineCount (F3)", () => {
  const result = billableQuantityFor("Custom Comments Package", "CC Package", {
    comments: "a\nb\nc\nd",
    quantity: 4,
  });
  assert.equal(result.source, "pack");
  assert.equal(result.quantity, 1);
});

test("billableQuantityFor: Package = 1 pack walau stepper quantity terisi (F2)", () => {
  const result = billableQuantityFor("Package", "IG Package", { quantity: 5 });
  assert.equal(result.source, "pack");
  assert.equal(result.quantity, 1);
});

test("billableQuantityFor: Mentions Custom List = jumlah username (F2)", () => {
  const result = billableQuantityFor("Mentions Custom List", "IG Mentions", {
    usernames: "@a\nb, @c",
    quantity: 999,
  });
  assert.equal(result.source, "usernames");
  assert.equal(result.quantity, 3);
});

test("billableQuantityFor: Subscriptions = max per post", () => {
  const result = billableQuantityFor(
    "Subscriptions",
    "Telegram Subscriptions",
    {
      subscriptionMax: "250",
      quantity: 1000,
    },
  );
  assert.equal(result.source, "subscription");
  assert.equal(result.quantity, 250);
});

test("billableQuantityFor: Default = stepper quantity", () => {
  const result = billableQuantityFor("Default", "IG Followers", {
    quantity: "1500",
  });
  assert.equal(result.source, "quantity");
  assert.equal(result.quantity, 1500);
});

test("billableQuantityFor: qty invalid/negatif clamp ke 0", () => {
  assert.equal(
    billableQuantityFor("Default", "IG", { quantity: "abc" }).quantity,
    0,
  );
  assert.equal(
    billableQuantityFor("Subscriptions", "TG", { subscriptionMax: -5 })
      .quantity,
    0,
  );
});

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail > 0 ? 1 : 0);
