import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  GIFT_DAYS,
  GIFT_PUBLIC_KEY,
  GIFT_TERM_MS,
  applyGiftRedemption,
  b64urlToBytes,
  bytesToB64url,
  clubNotice,
  isClubOpen,
  normalizeGiftInput,
  normalizeSaved,
  verifyGiftCode,
  verifyGiftCodeWithKey,
} from "../assets/gift.js";

const NOW = Date.parse("2026-12-13T19:00:00.000Z");

async function signPass(privateKey, payload) {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, privateKey, bytes));
  return `v1.${bytesToB64url(bytes)}.${bytesToB64url(signature)}`;
}

async function ephemeralPair() {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return { privateKey: pair.privateKey, publicKey: bytesToB64url(raw) };
}

test("public key is a raw 32-byte Ed25519 key", () => {
  assert.equal(b64urlToBytes(GIFT_PUBLIC_KEY).length, 32);
  assert.equal(GIFT_DAYS, 90);
});

test("normalizeSaved keeps the forever flag and ignores a junk expiry", () => {
  const saved = normalizeSaved({
    totalSavings: 40,
    history: [{ repairId: "running-toilet" }],
    premium: true,
    voiceOn: false,
    proRequests: [{ id: "pro-1" }],
    premiumUntil: "not-a-date",
    giftRedemptions: { short: { premiumUntil: "x", redeemedAt: "y" } },
  });
  assert.equal(saved.premium, true);
  assert.equal(saved.premiumUntil, null);
  assert.equal(saved.voiceOn, false);
  assert.equal(saved.totalSavings, 40);
  assert.equal(saved.history.length, 1);
  assert.equal(saved.proRequests.length, 1);
  assert.deepEqual(saved.giftRedemptions, {});
  assert.equal(isClubOpen(saved, NOW + 365 * GIFT_TERM_MS), true);
  assert.equal(clubNotice(saved, NOW).kind, "forever");
  assert.equal(clubNotice(saved, NOW).history, "Club guides are unlocked here.");
});

test("a signed pass unlocks for 90 days and does not set the forever flag", async () => {
  const { privateKey, publicKey } = await ephemeralPair();
  const code = await signPass(privateKey, { v: 1, id: "pass-one-aaaa", d: 90 });
  const verified = await verifyGiftCodeWithKey(code, publicKey);
  assert.equal(verified.ok, true);
  const applied = applyGiftRedemption(normalizeSaved(null), verified.payload, NOW);
  assert.equal(applied.status, "redeemed");
  assert.equal(applied.changed, true);
  assert.equal(applied.saved.premium, false);
  assert.equal(Date.parse(applied.saved.premiumUntil) - NOW, GIFT_TERM_MS);
  assert.equal(isClubOpen(applied.saved, NOW + GIFT_TERM_MS - 1), true);
  assert.equal(isClubOpen(applied.saved, NOW + GIFT_TERM_MS), false);
  assert.equal(clubNotice(applied.saved, NOW).kind, "gift");
  assert.match(clubNotice(applied.saved, NOW).history, /Gift access is on until/);
});

test("the same pass cannot restart or extend the 90 days", async () => {
  const { privateKey, publicKey } = await ephemeralPair();
  const code = await signPass(privateKey, { v: 1, id: "pass-replay-aa", d: 90 });
  const verified = await verifyGiftCodeWithKey(code, publicKey);
  const first = applyGiftRedemption(null, verified.payload, NOW);
  const later = applyGiftRedemption(first.saved, verified.payload, NOW + 10 * 24 * 60 * 60 * 1000);
  assert.equal(later.status, "already");
  assert.equal(later.changed, false);
  assert.equal(later.saved.premiumUntil, first.saved.premiumUntil);
  const after = applyGiftRedemption(first.saved, verified.payload, NOW + 91 * 24 * 60 * 60 * 1000);
  assert.equal(after.status, "used");
  assert.equal(after.changed, false);
  assert.equal(after.saved.premiumUntil, first.saved.premiumUntil);
  assert.equal(isClubOpen(after.saved, NOW + 91 * 24 * 60 * 60 * 1000), false);
  assert.equal(clubNotice(after.saved, NOW + 91 * 24 * 60 * 60 * 1000).kind, "expired");
});

test("a second pass stacks 90 days on whatever time is left", async () => {
  const { privateKey, publicKey } = await ephemeralPair();
  const firstCode = await signPass(privateKey, { v: 1, id: "pass-stack-one", d: 90 });
  const secondCode = await signPass(privateKey, { v: 1, id: "pass-stack-two", d: 90 });
  const first = applyGiftRedemption(null, (await verifyGiftCodeWithKey(firstCode, publicKey)).payload, NOW);
  const midway = NOW + 40 * 24 * 60 * 60 * 1000;
  const second = applyGiftRedemption(
    first.saved,
    (await verifyGiftCodeWithKey(secondCode, publicKey)).payload,
    midway,
  );
  assert.equal(second.status, "redeemed");
  assert.equal(Date.parse(second.saved.premiumUntil) - Date.parse(first.saved.premiumUntil), GIFT_TERM_MS);
  assert.equal(second.saved.premium, false);
});

test("a gift cannot turn a lifetime or subscription unlock into a timer", async () => {
  const { privateKey, publicKey } = await ephemeralPair();
  const code = await signPass(privateKey, { v: 1, id: "pass-lifetime1", d: 90 });
  const verified = await verifyGiftCodeWithKey(code, publicKey);
  const forever = normalizeSaved({ premium: true, premiumUntil: "2020-01-01T00:00:00.000Z" });
  const applied = applyGiftRedemption(forever, verified.payload, NOW);
  assert.equal(applied.status, "lifetime");
  assert.equal(applied.changed, false);
  assert.equal(applied.saved.premium, true);
  assert.equal(applied.saved.premiumUntil, "2020-01-01T00:00:00.000Z");
  assert.equal(Object.keys(applied.saved.giftRedemptions).length, 0);
  assert.equal(clubNotice(applied.saved, NOW).kind, "forever");
  assert.equal(isClubOpen(applied.saved, NOW + 10 * GIFT_TERM_MS), true);
  const subscribedAfterGift = {
    ...applyGiftRedemption(null, verified.payload, NOW).saved,
    premium: true,
  };
  const afterTheGiftDate = Date.parse(subscribedAfterGift.premiumUntil) + 1000;
  assert.equal(isClubOpen(subscribedAfterGift, afterTheGiftDate), true);
  assert.equal(clubNotice(subscribedAfterGift, afterTheGiftDate).kind, "forever");
});

test("bare flags and tampered passes fail verification", async () => {
  const { privateKey, publicKey } = await ephemeralPair();
  const other = await ephemeralPair();
  const code = await signPass(privateKey, { v: 1, id: "pass-tamper-aa", d: 90 });
  for (const sample of ["1", "true", "success", "?checkout=success", "?gift=1", "v1.e30.AA", ""]) {
    const result = await verifyGiftCodeWithKey(sample, publicKey);
    assert.equal(result.ok, false, sample);
  }
  const wrongKey = await verifyGiftCodeWithKey(code, other.publicKey);
  assert.equal(wrongKey.ok, false);
  const [version, payload, signature] = code.split(".");
  const flipped = `${version}.${payload}.${signature[0] === "A" ? "B" : "A"}${signature.slice(1)}`;
  assert.equal((await verifyGiftCodeWithKey(flipped, publicKey)).ok, false);
  const payloadChars = payload.split("");
  payloadChars[0] = payloadChars[0] === "A" ? "B" : "A";
  assert.equal((await verifyGiftCodeWithKey(`${version}.${payloadChars.join("")}.${signature}`, publicKey)).ok, false);
  const body = JSON.parse(new TextDecoder().decode(b64urlToBytes(payload)));
  body.d = 3650;
  const resigned = await signPass(privateKey, body);
  assert.equal((await verifyGiftCodeWithKey(resigned, publicKey)).ok, false);
  const foreverFlag = await signPass(privateKey, { v: 1, id: "pass-forever1", d: 90, premium: true });
  const extra = await verifyGiftCodeWithKey(foreverFlag, publicKey);
  assert.equal(extra.ok, true);
  const applied = applyGiftRedemption(null, extra.payload, NOW);
  assert.equal(applied.saved.premium, false);
});

test("a pasted success URL yields the pass, not the whole URL", () => {
  const code = "v1.abc.def";
  const url = `https://smithvirgie.github.io/dont-call-dad-app/?gift=${code}&checkout=success`;
  assert.equal(normalizeGiftInput(url), code);
  assert.equal(normalizeGiftInput(`  ${code.slice(0, 4)} ${code.slice(4)}  `), code);
});

test("checkout=success still unlocks forever and the monthly link is unchanged", () => {
  const bundle = readFileSync(new URL("../assets/index-kww3FcIJ.js", import.meta.url), "utf8");
  assert.match(bundle, /https:\/\/buy\.stripe\.com\/4gM9AUg6WeBvcDH9r8gbm00/);
  assert.match(bundle, /unlock:\(\)=>e\(\{\.\.\.t,premium:!0\}\)/);
  assert.doesNotMatch(bundle, /unlock:\(\)=>e\(\{[^}]*premiumUntil/);
  assert.match(bundle, /get\(`checkout`\)===`success`/);
});

test("the shipped key accepts a pass it signed", async () => {
  const keyPath = process.env.GIFT_SIGNING_KEY_FILE || "/cursor/stores/user/dont-call-dad-gift-signing-key.json";
  let doc;
  try {
    doc = JSON.parse(readFileSync(keyPath, "utf8"));
  } catch {
    return;
  }
  assert.equal(doc.publicKey, GIFT_PUBLIC_KEY);
  const privateKey = await crypto.subtle.importKey(
    "pkcs8",
    new Uint8Array(Buffer.from(doc.pkcs8, "base64")),
    { name: "Ed25519" },
    false,
    ["sign"],
  );
  const code = await signPass(privateKey, { v: 1, id: "shipped-key-test", d: 90 });
  const verified = await verifyGiftCode(code);
  assert.equal(verified.ok, true);
  assert.equal(verified.payload.d, 90);
});
