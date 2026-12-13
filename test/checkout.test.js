import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  FOUNDING_LINK,
  INTENT_TTL_MS,
  MONTHLY_LINK,
  checkoutConfig,
  clearCheckoutIntent,
  decideUnlock,
  nextSearch,
  parseReturn,
  readCheckoutIntent,
  rememberCheckoutIntent,
  stripeReferrer,
  verifySession,
} from "../assets/checkout.js";
import {
  PAYMENT_LINKS,
  PRICE_IDS,
  assessSession,
  handleRequest,
  verifyStripeSignature,
} from "../functions/verify-checkout.mjs";

const NOW = Date.parse("2026-12-13T21:00:00.000Z");
const FOUNDING_LINK_ID = "plink_1UmHsPJ6lJGfGxX57hJ4KAVw";
const MONTHLY_LINK_ID = "plink_1UiKhxJ6lJGfGxX5a04ZfYHw";
const FOUNDING_PRICE = "price_1UmHsHJ6lJGfGxX5dgnECYvY";
const MONTHLY_PRICE = "price_1UiKHyJ6lJGfGxX53lPiKjAb";

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
  };
}

function session(overrides) {
  return {
    id: "cs_test_abcdefghij",
    object: "checkout.session",
    status: "complete",
    payment_status: "paid",
    currency: "usd",
    mode: "payment",
    amount_subtotal: 4900,
    amount_total: 4900,
    payment_link: FOUNDING_LINK_ID,
    ...overrides,
  };
}

test("live payment links are the ones in the app", () => {
  assert.equal(FOUNDING_LINK, "https://buy.stripe.com/8x23cw2g6eBv1Z3eLsgbm02");
  assert.equal(MONTHLY_LINK, "https://buy.stripe.com/4gM9AUg6WeBvcDH9r8gbm00");
  assert.equal(PAYMENT_LINKS[FOUNDING_LINK_ID], "lifetime");
  assert.equal(PAYMENT_LINKS[MONTHLY_LINK_ID], "monthly");
  assert.equal(PRICE_IDS[FOUNDING_PRICE], "lifetime");
  assert.equal(PRICE_IDS[MONTHLY_PRICE], "monthly");
  assert.equal(checkoutConfig.verifyUrl, "");
  assert.equal(checkoutConfig.legacySuccess, "stripe-or-intent");
});

test("a shared ?checkout=success link does not unlock", () => {
  const decision = decideUnlock({
    search: "?checkout=success",
    config: checkoutConfig,
    intentAt: null,
    referrer: "",
    now: NOW,
  });
  assert.equal(decision.action, "deny");
  assert.equal(decision.reason, "unproven-return");
});

test("a buy button on this phone unlocks the current Stripe return", () => {
  const storage = memoryStorage();
  rememberCheckoutIntent(storage, NOW - 60_000);
  const decision = decideUnlock({
    search: "checkout=success",
    config: checkoutConfig,
    intentAt: readCheckoutIntent(storage, NOW),
    referrer: "",
    now: NOW,
  });
  assert.equal(decision.action, "unlock");
  assert.equal(decision.plan, "legacy");
  assert.equal(decision.reason, "legacy");
});

test("a stale buy click does not keep the success link alive", () => {
  const storage = memoryStorage();
  rememberCheckoutIntent(storage, NOW - INTENT_TTL_MS - 1);
  assert.equal(readCheckoutIntent(storage, NOW), null);
  const decision = decideUnlock({
    search: "?checkout=success",
    config: checkoutConfig,
    intentAt: readCheckoutIntent(storage, NOW),
    referrer: "https://messages.example/",
    now: NOW,
  });
  assert.equal(decision.action, "deny");
});

test("a return from Stripe Checkout unlocks before the verifier is deployed", () => {
  assert.equal(stripeReferrer("https://checkout.stripe.com/c/pay/cs_test_x"), true);
  assert.equal(stripeReferrer("https://buy.stripe.com/something"), true);
  assert.equal(stripeReferrer("https://example.com/"), false);
  assert.equal(stripeReferrer(""), false);
  const decision = decideUnlock({
    search: "?checkout=success",
    config: checkoutConfig,
    intentAt: null,
    referrer: "https://checkout.stripe.com/",
    now: NOW,
  });
  assert.equal(decision.action, "unlock");
  assert.equal(decision.plan, "legacy");
});

test("legacy success can be turned off after Payment Links send a session id", () => {
  const config = { ...checkoutConfig, legacySuccess: "off", verifyUrl: "https://verify.example" };
  const legacy = decideUnlock({
    search: "?checkout=success",
    config,
    intentAt: NOW,
    referrer: "https://checkout.stripe.com/",
    now: NOW,
  });
  assert.equal(legacy.action, "deny");
  const needsVerify = decideUnlock({
    search: "?session_id=cs_test_abcdefghij",
    config,
    now: NOW,
  });
  assert.equal(needsVerify.action, "verify");
  assert.equal(needsVerify.sessionId, "cs_test_abcdefghij");
});

test("a session id is not proof until the verifier says it was paid", () => {
  const unverified = decideUnlock({
    search: "?session_id=cs_live_abcdefghij",
    config: checkoutConfig,
    intentAt: NOW,
    referrer: "https://checkout.stripe.com/",
    now: NOW,
  });
  assert.equal(unverified.action, "deny");
  assert.equal(unverified.reason, "verifier-not-configured");

  const config = { ...checkoutConfig, verifyUrl: "https://verify.example" };
  const paid = decideUnlock({
    search: "?session_id=cs_live_abcdefghij",
    config,
    now: NOW,
    verifyResult: { ok: true, plan: "lifetime" },
  });
  assert.equal(paid.action, "unlock");
  assert.equal(paid.plan, "lifetime");

  const rejected = decideUnlock({
    search: "?session_id=cs_live_abcdefghij",
    config,
    now: NOW,
    verifyResult: { ok: false, error: "rejected" },
  });
  assert.equal(rejected.action, "deny");

  const pending = decideUnlock({
    search: "?session_id=cs_live_abcdefghij",
    config,
    now: NOW,
    verifyResult: { ok: false, error: "unpaid" },
  });
  assert.equal(pending.action, "retry");
});

test("a junk session id does not fall through to the legacy unlock", () => {
  const decision = decideUnlock({
    search: "?session_id=success&checkout=success",
    config: { ...checkoutConfig, legacySuccess: "open" },
    now: NOW,
  });
  assert.equal(decision.action, "deny");
  assert.equal(decision.reason, "bad-session");
  assert.equal(parseReturn("?checkout=success").legacy, true);
  assert.equal(parseReturn("").sessionId, null);
});

test("success navigation strips the proof and failure keeps a session id for retry", () => {
  const unlocked = nextSearch("?checkout=success&session_id=cs_test_abcdefghij", "unlocked");
  assert.equal(unlocked.get("unlocked"), "1");
  assert.equal(unlocked.get("checkout"), null);
  assert.equal(unlocked.get("session_id"), null);
  const retry = nextSearch("?session_id=cs_test_abcdefghij", "retry");
  assert.equal(retry.get("unlock"), "retry");
  assert.equal(retry.get("session_id"), "cs_test_abcdefghij");
  const failed = nextSearch("?checkout=success", "failed");
  assert.equal(failed.get("unlock"), "failed");
  assert.equal(failed.get("checkout"), null);
});

test("the buy click is cleared after a successful return", () => {
  const storage = memoryStorage();
  rememberCheckoutIntent(storage, NOW);
  assert.equal(readCheckoutIntent(storage, NOW), NOW);
  clearCheckoutIntent(storage);
  assert.equal(readCheckoutIntent(storage, NOW), null);
});

test("verifySession trusts only a lifetime or monthly ok body", async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return new Response(JSON.stringify({ ok: true, plan: "lifetime" }), { status: 200 });
  };
  const result = await verifySession("https://verify.example/", "cs_test_abcdefghij", fetchImpl);
  assert.equal(result.ok, true);
  assert.equal(result.plan, "lifetime");
  assert.equal(calls[0].url, "https://verify.example/verify");
  assert.equal(JSON.parse(calls[0].options.body).session_id, "cs_test_abcdefghij");

  const down = await verifySession("https://verify.example", "cs_test_abcdefghij", async () => {
    throw new Error("offline");
  });
  assert.equal(down.error, "network");

  const other = await verifySession("https://verify.example", "cs_test_abcdefghij", async () => {
    return new Response(JSON.stringify({ ok: true, plan: "pawtrait" }), { status: 200 });
  });
  assert.equal(other.ok, false);
});

test("founding and club sessions pass, other products and unpaid sessions do not", () => {
  assert.deepEqual(assessSession(session()), { ok: true, plan: "lifetime" });
  assert.deepEqual(
    assessSession(
      session({
        mode: "subscription",
        amount_subtotal: 499,
        amount_total: 499,
        payment_link: MONTHLY_LINK_ID,
        line_items: { data: [{ price: { id: MONTHLY_PRICE } }] },
      }),
    ),
    { ok: true, plan: "monthly" },
  );
  assert.deepEqual(
    assessSession(
      session({
        payment_link: "plink_new_link_same_price",
        line_items: { data: [{ price: FOUNDING_PRICE }] },
      }),
    ),
    { ok: true, plan: "lifetime" },
  );
  assert.equal(assessSession(session({ payment_status: "unpaid" })).error, "unpaid");
  assert.equal(assessSession(session({ status: "open", payment_status: "unpaid" })).error, "incomplete");
  assert.equal(
    assessSession(session({ payment_link: "plink_1UmHsKJ6lJGfGxX5lAtOuY3o", amount_subtotal: 1500 })).error,
    "unexpected_price",
  );
  assert.equal(
    assessSession(session({ payment_link: "plink_1UmI0WJ6lJGfGxX5i3JL12lG", amount_subtotal: 9900 })).error,
    "unexpected_price",
  );
  assert.equal(assessSession(session({ amount_subtotal: 0 })).error, "unexpected_price");
  assert.equal(assessSession(session({ mode: "subscription" })).error, "unexpected_price");
  assert.equal(assessSession({ object: "charge" }).error, "not_a_session");
});

test("the verifier confirms a paid founding session and refuses a fake id", async () => {
  const secret = "rk_live_example_not_a_real_key";
  const seen = [];
  const fetchImpl = async (url, options) => {
    seen.push({ url, authorization: options.headers.authorization });
    assert.equal(options.headers.authorization, `Bearer ${secret}`);
    assert.equal(String(url).includes(secret), false);
    return new Response(
      JSON.stringify(
        session({
          line_items: { data: [{ price: { id: FOUNDING_PRICE } }] },
        }),
      ),
      { status: 200 },
    );
  };
  const request = new Request("https://verify.example/verify", {
    method: "POST",
    headers: { origin: "https://smithvirgie.github.io", "content-type": "application/json" },
    body: JSON.stringify({ session_id: "cs_test_abcdefghij" }),
  });
  const response = await handleRequest(request, { STRIPE_SECRET_KEY: secret }, fetchImpl);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), "https://smithvirgie.github.io");
  const body = await response.json();
  assert.deepEqual(body, { ok: true, plan: "lifetime" });
  assert.equal(JSON.stringify(body).includes(secret), false);
  assert.equal(seen.length, 1);

  const fake = await handleRequest(
    new Request("https://verify.example/verify", {
      method: "POST",
      body: JSON.stringify({ session_id: "success" }),
    }),
    { STRIPE_SECRET_KEY: secret },
    fetchImpl,
  );
  assert.equal(fake.status, 400);
  assert.equal(seen.length, 1);

  const missing = await handleRequest(
    new Request("https://verify.example/verify", {
      method: "POST",
      body: JSON.stringify({ session_id: "cs_test_abcdefghij" }),
    }),
    {},
    fetchImpl,
  );
  assert.equal(missing.status, 503);
  const missingBody = await missing.json();
  assert.equal(missingBody.error, "network");
  assert.equal(JSON.stringify(missingBody).includes("STRIPE"), false);
});

test("webhook signatures are checked and the secret is not echoed", async () => {
  const secret = "whsec_test_secret";
  const payload = JSON.stringify({
    type: "checkout.session.completed",
    data: { object: session() },
  });
  const timestamp = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${payload}`));
  const signature = [...new Uint8Array(mac)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const header = `t=${timestamp},v1=${signature}`;
  assert.equal(await verifyStripeSignature(payload, header, secret), true);
  assert.equal(await verifyStripeSignature(payload, header, secret, Date.now() + 10 * 60 * 1000), false);
  assert.equal(await verifyStripeSignature(payload, `t=${timestamp},v1=00`, secret, NOW), false);

  const stored = [];
  const response = await handleRequest(
    new Request("https://verify.example/webhook", {
      method: "POST",
      headers: { "stripe-signature": header },
      body: payload,
    }),
    {
      STRIPE_WEBHOOK_SECRET: secret,
      PAID_SESSIONS: { put: async (key, value) => stored.push([key, value]) },
    },
  );
  assert.equal(response.status, 200);
  assert.equal(stored.length, 1);
  assert.match(stored[0][0], /^session:cs_test_/);
  assert.equal(JSON.parse(stored[0][1]).plan, "lifetime");

  const bad = await handleRequest(
    new Request("https://verify.example/webhook", {
      method: "POST",
      headers: { "stripe-signature": `t=${timestamp},v1=deadbeef` },
      body: payload,
    }),
    { STRIPE_WEBHOOK_SECRET: secret },
  );
  assert.equal(bad.status, 400);
});

test("health check does not require a secret", async () => {
  const response = await handleRequest(new Request("https://verify.example/health"));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, service: "dont-call-dad-verify" });
});

test("the shipped site offers both prices, hides the placeholder, and does not embed a secret", () => {
  const bundle = readFileSync(new URL("../assets/index-kww3FcIJ.js", import.meta.url), "utf8");
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const client = readFileSync(new URL("../assets/checkout.js", import.meta.url), "utf8");
  const config = readFileSync(new URL("../assets/checkout-config.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../assets/paywall.css", import.meta.url), "utf8");
  assert.match(bundle, /dcdFoundingLink/);
  assert.match(bundle, /dcdMonthlyLink/);
  assert.match(bundle, /Founding Member · \$49/);
  assert.match(bundle, /Dad's Club · \$4\.99\/month/);
  assert.match(bundle, /first 100 Founding Members/);
  assert.match(bundle, /phone or computer you'll use the app on/);
  assert.match(bundle, /You're unlocked/);
  assert.match(bundle, /paywall-screen/);
  assert.match(bundle, /dcdDecideUnlock/);
  assert.doesNotMatch(bundle, /Amazon buttons are search links/);
  assert.match(bundle, /dontcalldad-20/);
  assert.match(bundle, /running-toilet`,title:`Running toilet`,category:`plumbing`,item:`toilet`,premium:!1/);
  assert.match(bundle, /clogged-sink`,title:`Clogged sink drain`[\s\S]{0,80}premium:!1/);
  assert.match(bundle, /jammed-disposal`[\s\S]{0,120}premium:!1/);
  assert.match(html, /checkout\.js\?v=founding-1767|index-kww3FcIJ\.js\?v=founding-1767/);
  assert.match(html, /paywall\.css/);
  assert.match(css, /\.paywall-buy/);
  for (const source of [bundle, html, client, config, css]) {
    assert.doesNotMatch(source, /[sr]k_(live|test)_/);
    assert.doesNotMatch(source, /whsec_/);
  }
});
