// Verifies a Stripe Checkout Session before Don't Call Dad unlocks a phone.
//
// Deploy this file. Do not import it from the browser. The Stripe secret stays
// in the host's secret store (STRIPE_SECRET_KEY). The browser only sends a
// Checkout Session id. See docs/stripe-setup.md.
//
// Prices and Payment Links confirmed on the live Don't Call Dad account:
// - Founding Member, $49 once: plink_1UmHsPJ6lJGfGxX57hJ4KAVw
//   price_1UmHsHJ6lJGfGxX5dgnECYvY
// - Dad's Club, $4.99/month: plink_1UiKhxJ6lJGfGxX5a04ZfYHw
//   price_1UiKHyJ6lJGfGxX53lPiKjAb
// The same Stripe account also sells other products. A paid session unlocks
// the app only when it is one of these prices.

export const PAYMENT_LINKS = {
  plink_1UmHsPJ6lJGfGxX57hJ4KAVw: "lifetime",
  plink_1UiKhxJ6lJGfGxX5a04ZfYHw: "monthly",
};

export const PRICE_IDS = {
  price_1UmHsHJ6lJGfGxX5dgnECYvY: "lifetime",
  price_1UiKHyJ6lJGfGxX53lPiKjAb: "monthly",
};

const PLAN_AMOUNT = { lifetime: 4900, monthly: 499 };
const PLAN_MODE = { lifetime: "payment", monthly: "subscription" };

const PAGES_ORIGIN = "https://smithvirgie.github.io";
const SESSION_RE = /^cs_(test|live)_[A-Za-z0-9]{8,}$/;

function linkId(session) {
  const link = session && session.payment_link;
  if (!link) return null;
  if (typeof link === "string") return link;
  return typeof link.id === "string" ? link.id : null;
}

function priceIds(session) {
  const items = session && session.line_items && Array.isArray(session.line_items.data)
    ? session.line_items.data
    : [];
  const ids = [];
  for (const item of items) {
    const price = item && item.price;
    if (typeof price === "string") ids.push(price);
    else if (price && typeof price.id === "string") ids.push(price.id);
  }
  return ids;
}

export function assessSession(session) {
  if (!session || session.object !== "checkout.session") {
    return { ok: false, error: "not_a_session" };
  }
  if (session.status !== "complete") return { ok: false, error: "incomplete" };
  if (session.payment_status !== "paid") return { ok: false, error: "unpaid" };
  if (session.currency !== "usd") return { ok: false, error: "unexpected_price" };
  if (typeof session.amount_subtotal !== "number") return { ok: false, error: "unexpected_price" };

  const fromLink = PAYMENT_LINKS[linkId(session)] || null;
  const fromPrice = priceIds(session).map((id) => PRICE_IDS[id]).find(Boolean) || null;
  if (fromLink && fromPrice && fromLink !== fromPrice) {
    return { ok: false, error: "unexpected_price" };
  }
  const plan = fromLink || fromPrice;
  if (!plan) return { ok: false, error: "unexpected_price" };
  if (session.mode !== PLAN_MODE[plan]) return { ok: false, error: "unexpected_price" };
  if (session.amount_subtotal !== PLAN_AMOUNT[plan]) return { ok: false, error: "unexpected_price" };
  return { ok: true, plan };
}

function hex(buffer) {
  const bytes = new Uint8Array(buffer);
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

function timingSafeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifyStripeSignature(rawBody, header, secret, now = Date.now()) {
  if (!rawBody || !header || !secret) return false;
  let timestamp = null;
  const signatures = [];
  for (const piece of String(header).split(",")) {
    const eq = piece.indexOf("=");
    if (eq <= 0) continue;
    const key = piece.slice(0, eq).trim();
    const value = piece.slice(eq + 1).trim();
    if (key === "t") timestamp = value;
    if (key === "v1" && value) signatures.push(value);
  }
  if (!timestamp || signatures.length === 0) return false;
  const seconds = Number(timestamp);
  if (!Number.isFinite(seconds)) return false;
  if (Math.abs(now / 1000 - seconds) > 300) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signed = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${timestamp}.${rawBody}`),
  );
  const expected = hex(signed);
  return signatures.some((signature) => timingSafeEqualHex(expected, signature));
}

function allowedOrigin(request) {
  const origin = request.headers.get("origin") || "";
  if (origin === PAGES_ORIGIN) return origin;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return origin;
  return PAGES_ORIGIN;
}

function json(body, status, request) {
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": allowedOrigin(request),
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type",
    "cache-control": "no-store",
    vary: "Origin",
  };
  return new Response(JSON.stringify(body), { status, headers });
}

function empty(status, request) {
  return new Response(null, {
    status,
    headers: {
      "access-control-allow-origin": allowedOrigin(request),
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": "content-type",
      vary: "Origin",
    },
  });
}

async function stripeGet(path, secret, fetchImpl) {
  let response;
  try {
    response = await fetchImpl(`https://api.stripe.com${path}`, {
      headers: {
        authorization: `Bearer ${secret}`,
        "stripe-version": "2026-11-18.endive",
      },
    });
  } catch {
    return { network: true };
  }
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok) {
    return { status: response.status, code: body && body.error && body.error.code };
  }
  return { session: body };
}

async function retrieveSession(sessionId, secret, fetchImpl) {
  const expanded = await stripeGet(
    `/v1/checkout/sessions/${encodeURIComponent(sessionId)}?expand[]=line_items`,
    secret,
    fetchImpl,
  );
  if (expanded.session || expanded.network) return expanded;
  if (expanded.status === 400) {
    return stripeGet(`/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, secret, fetchImpl);
  }
  return expanded;
}

function routePath(url) {
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (path === "/verify" || path.endsWith("/verify")) return "verify";
  if (path === "/webhook" || path.endsWith("/webhook")) return "webhook";
  if (path === "/" || path.endsWith("/health")) return "health";
  return "other";
}

export async function handleRequest(request, env = {}, fetchImpl = globalThis.fetch) {
  const url = new URL(request.url);
  const route = routePath(url);
  if (request.method === "OPTIONS" && (route === "verify" || route === "health")) {
    return empty(204, request);
  }
  if (request.method === "GET" && route === "health") {
    return json({ ok: true, service: "dont-call-dad-verify" }, 200, request);
  }
  if (request.method === "POST" && route === "verify") {
    return verifyRoute(request, env, fetchImpl);
  }
  if (request.method === "POST" && route === "webhook") {
    return webhookRoute(request, env);
  }
  return json({ ok: false, error: "not_found" }, 404, request);
}

async function verifyRoute(request, env, fetchImpl) {
  const secret = env && env.STRIPE_SECRET_KEY;
  if (!secret) return json({ ok: false, error: "network" }, 503, request);
  let payload;
  try {
    payload = await request.json();
  } catch {
    return json({ ok: false, error: "rejected" }, 400, request);
  }
  const sessionId = payload && payload.session_id;
  if (typeof sessionId !== "string" || !SESSION_RE.test(sessionId)) {
    return json({ ok: false, error: "rejected" }, 400, request);
  }
  const retrieved = await retrieveSession(sessionId, secret, fetchImpl);
  if (retrieved.network || retrieved.status >= 500 || retrieved.status === 401 || retrieved.status === 403) {
    return json({ ok: false, error: "network" }, 503, request);
  }
  if (!retrieved.session) return json({ ok: false, error: "rejected" }, 402, request);
  const assessment = assessSession(retrieved.session);
  if (!assessment.ok && (assessment.error === "unpaid" || assessment.error === "incomplete")) {
    return json({ ok: false, error: assessment.error }, 409, request);
  }
  if (!assessment.ok) return json({ ok: false, error: "rejected" }, 402, request);
  return json({ ok: true, plan: assessment.plan }, 200, request);
}

async function webhookRoute(request, env) {
  const secret = env && env.STRIPE_WEBHOOK_SECRET;
  const raw = await request.text();
  const header = request.headers.get("stripe-signature");
  const valid = await verifyStripeSignature(raw, header, secret);
  if (!valid) return json({ ok: false, error: "rejected" }, 400, request);
  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    return json({ ok: false, error: "rejected" }, 400, request);
  }
  const type = event && event.type;
  const session = event && event.data && event.data.object;
  const interesting =
    type === "checkout.session.completed" ||
    type === "checkout.session.async_payment_succeeded" ||
    type === "checkout.session.async_payment_failed";
  if (interesting && session && env.PAID_SESSIONS && typeof env.PAID_SESSIONS.put === "function") {
    const assessment = assessSession(session);
    if (assessment.ok) {
      await env.PAID_SESSIONS.put(
        `session:${session.id}`,
        JSON.stringify({ plan: assessment.plan, type, at: new Date().toISOString() }),
      );
    }
  }
  return json({ ok: true }, 200, request);
}

export default {
  async fetch(request, env) {
    return handleRequest(request, env, globalThis.fetch);
  },
};
