// Browser-side checkout return handling. This file never sees a Stripe secret.
// Payment proof is a Checkout Session id checked by functions/verify-checkout.mjs.

import { checkoutConfig } from "./checkout-config.js";

export { checkoutConfig };

export const FOUNDING_LINK = "https://buy.stripe.com/8x23cw2g6eBv1Z3eLsgbm02";
export const MONTHLY_LINK = "https://buy.stripe.com/4gM9AUg6WeBvcDH9r8gbm00";

export const INTENT_KEY = "dont-call-dad.checkoutIntent";
export const INTENT_TTL_MS = 24 * 60 * 60 * 1000;

const SESSION_RE = /^cs_(test|live)_[A-Za-z0-9]{8,}$/;

function browserStorage(storage) {
  if (storage) return storage;
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    return null;
  }
}

export function rememberCheckoutIntent(storage, now = Date.now()) {
  const target = browserStorage(storage);
  if (!target) return;
  try {
    target.setItem(INTENT_KEY, String(now));
  } catch {
    // Private mode can refuse storage. The Stripe referrer can still unlock.
  }
}

export function readCheckoutIntent(storage, now = Date.now()) {
  const target = browserStorage(storage);
  if (!target) return null;
  try {
    const at = Number(target.getItem(INTENT_KEY));
    if (!Number.isFinite(at)) return null;
    if (at > now + 60_000) return null;
    if (now - at > INTENT_TTL_MS) return null;
    return at;
  } catch {
    return null;
  }
}

export function clearCheckoutIntent(storage) {
  const target = browserStorage(storage);
  if (!target) return;
  try {
    target.removeItem(INTENT_KEY);
  } catch {
    // ignore
  }
}

export function stripeReferrer(referrer) {
  if (!referrer) return false;
  try {
    const host = new URL(referrer).hostname.toLowerCase();
    return host === "stripe.com" || host.endsWith(".stripe.com");
  } catch {
    return false;
  }
}

export function parseReturn(search) {
  const raw = typeof search === "string" ? search : "";
  const params = new URLSearchParams(raw.startsWith("?") ? raw.slice(1) : raw);
  const sessionParam = params.get("session_id");
  const sessionId = sessionParam && SESSION_RE.test(sessionParam) ? sessionParam : null;
  return {
    legacy: params.get("checkout") === "success",
    sessionId,
    invalidSession: Boolean(sessionParam) && !sessionId,
  };
}

export function legacyAllowed(config, intentAt, referrer, now) {
  const mode = config && config.legacySuccess;
  if (mode === "off") return false;
  if (mode === "open") return true;
  if (intentAt != null && now - intentAt <= INTENT_TTL_MS && intentAt <= now + 60_000) return true;
  return stripeReferrer(referrer);
}

export function decideUnlock({
  search,
  config,
  intentAt = null,
  referrer = "",
  now = Date.now(),
  verifyResult,
}) {
  const parsed = parseReturn(search);
  if (parsed.invalidSession) {
    return { action: "deny", plan: null, reason: "bad-session", sessionId: null };
  }
  if (parsed.sessionId) {
    const verifyUrl = config && config.verifyUrl ? String(config.verifyUrl).trim() : "";
    if (!verifyUrl) {
      if (parsed.legacy && legacyAllowed(config, intentAt, referrer, now)) {
        return { action: "unlock", plan: "legacy", reason: "legacy", sessionId: parsed.sessionId };
      }
      return {
        action: "deny",
        plan: null,
        reason: "verifier-not-configured",
        sessionId: parsed.sessionId,
      };
    }
    if (verifyResult == null) {
      return { action: "verify", plan: null, reason: "need-verify", sessionId: parsed.sessionId };
    }
    if (
      verifyResult.error === "network" ||
      verifyResult.error === "unpaid" ||
      verifyResult.error === "incomplete"
    ) {
      return { action: "retry", plan: null, reason: verifyResult.error, sessionId: parsed.sessionId };
    }
    if (verifyResult.ok === true && (verifyResult.plan === "lifetime" || verifyResult.plan === "monthly")) {
      return { action: "unlock", plan: verifyResult.plan, reason: "verified", sessionId: parsed.sessionId };
    }
    return {
      action: "deny",
      plan: null,
      reason: verifyResult.error || "rejected",
      sessionId: parsed.sessionId,
    };
  }
  if (parsed.legacy) {
    if (legacyAllowed(config, intentAt, referrer, now)) {
      return { action: "unlock", plan: "legacy", reason: "legacy", sessionId: null };
    }
    return { action: "deny", plan: null, reason: "unproven-return", sessionId: null };
  }
  return { action: "ignore", plan: null, reason: "none", sessionId: null };
}

export function nextSearch(search, kind) {
  const params = new URLSearchParams(
    typeof search === "string" && search.startsWith("?") ? search.slice(1) : search || "",
  );
  params.delete("unlocked");
  params.delete("unlock");
  if (kind === "unlocked") {
    params.delete("checkout");
    params.delete("session_id");
    params.set("unlocked", "1");
  } else if (kind === "failed") {
    params.delete("checkout");
    params.delete("session_id");
    params.set("unlock", "failed");
  } else if (kind === "retry") {
    params.set("unlock", "retry");
  } else {
    throw new Error(`unknown search kind: ${kind}`);
  }
  return params;
}

export async function verifySession(verifyUrl, sessionId, fetchImpl = globalThis.fetch) {
  if (!verifyUrl) return { ok: false, error: "not_configured" };
  let response;
  try {
    response = await fetchImpl(`${String(verifyUrl).replace(/\/$/, "")}/verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ session_id: sessionId }),
    });
  } catch {
    return { ok: false, error: "network" };
  }
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (response.status === 404 || response.status >= 500) {
    return { ok: false, error: "network" };
  }
  if (body && body.ok === true && (body.plan === "lifetime" || body.plan === "monthly")) {
    return { ok: true, plan: body.plan };
  }
  const error = body && typeof body.error === "string" ? body.error : "rejected";
  if (error === "unpaid" || error === "incomplete" || error === "network") {
    return { ok: false, error };
  }
  return { ok: false, error: "rejected" };
}
