// 90-day gift passes for Don't Call Dad.
//
// A pass is v1.<payload>.<signature>. The payload is JSON {v, id, d:90}.
// The signature is Ed25519 over those exact payload bytes. The public key
// below is the only key the site trusts. The private key is not in this
// repo; scripts/mint-gift-code.mjs signs with it.
//
// This stops a bare ?gift=1 (or ?checkout=success) from unlocking the club.
// It does not stop someone who already has a valid pass from opening it on
// a second phone. GitHub Pages cannot burn a code globally. Same-phone
// replay does not start another 90 days. See the PR for the tradeoff.

export const GIFT_DAYS = 90;
export const GIFT_TERM_MS = GIFT_DAYS * 24 * 60 * 60 * 1000;
export const GIFT_PUBLIC_KEY = "huZf_QROx8lxGEvk2DN_WibER4ZyRESx87ABcyymK5s";

const BAD_CODE =
  "That code doesn't check out. Open the redemption link on this phone, or paste the whole code.";

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

let publicKeyPromise;

export function bytesToB64url(bytes) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function b64urlToBytes(text) {
  if (typeof text !== "string" || !/^[A-Za-z0-9_-]+$/.test(text)) {
    throw new Error("bad base64url");
  }
  const pad = text.length % 4 === 0 ? "" : "=".repeat(4 - (text.length % 4));
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/") + pad;
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function normalizeGiftInput(input) {
  if (typeof input !== "string") return "";
  const trimmed = input.trim();
  if (!trimmed) return "";
  const fromQuery = (query) => {
    const params = new URLSearchParams(query);
    const code = params.get("gift") || params.get("code");
    return code ? code.trim() : "";
  };
  try {
    const url = new URL(trimmed);
    const code = fromQuery(url.search);
    if (code) return code;
  } catch {
    // not a URL
  }
  const q = trimmed.indexOf("?");
  if (q >= 0) {
    const code = fromQuery(trimmed.slice(q + 1));
    if (code) return code;
  }
  return trimmed.replace(/\s+/g, "");
}

function importPublicKey(publicKeyB64url = GIFT_PUBLIC_KEY) {
  if (publicKeyB64url === GIFT_PUBLIC_KEY && publicKeyPromise) return publicKeyPromise;
  const raw = b64urlToBytes(publicKeyB64url);
  if (raw.length !== 32) throw new Error("gift public key must be 32 bytes");
  const promise = crypto.subtle.importKey("raw", raw, { name: "Ed25519" }, true, ["verify"]);
  if (publicKeyB64url === GIFT_PUBLIC_KEY) publicKeyPromise = promise;
  return promise;
}

export async function verifyGiftCodeWithKey(input, publicKeyB64url) {
  const code = normalizeGiftInput(input);
  const parts = code.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return { ok: false, error: BAD_CODE };
  let payloadBytes;
  let signature;
  try {
    payloadBytes = b64urlToBytes(parts[1]);
    signature = b64urlToBytes(parts[2]);
  } catch {
    return { ok: false, error: BAD_CODE };
  }
  let key;
  try {
    key = await importPublicKey(publicKeyB64url);
  } catch {
    return { ok: false, error: BAD_CODE };
  }
  const valid = await crypto.subtle.verify({ name: "Ed25519" }, key, signature, payloadBytes);
  if (!valid) return { ok: false, error: BAD_CODE };
  let payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(payloadBytes));
  } catch {
    return { ok: false, error: BAD_CODE };
  }
  if (
    !payload ||
    payload.v !== 1 ||
    payload.d !== GIFT_DAYS ||
    typeof payload.id !== "string" ||
    !/^[A-Za-z0-9_-]{8,64}$/.test(payload.id)
  ) {
    return { ok: false, error: BAD_CODE };
  }
  return { ok: true, payload: { v: 1, id: payload.id, d: GIFT_DAYS } };
}

export function verifyGiftCode(input) {
  return verifyGiftCodeWithKey(input, GIFT_PUBLIC_KEY);
}

export function normalizeSaved(raw) {
  const n = raw && typeof raw === "object" ? raw : {};
  const giftRedemptions = {};
  if (n.giftRedemptions && typeof n.giftRedemptions === "object" && !Array.isArray(n.giftRedemptions)) {
    for (const [id, rec] of Object.entries(n.giftRedemptions)) {
      if (!rec || typeof rec !== "object") continue;
      if (typeof rec.premiumUntil !== "string" || typeof rec.redeemedAt !== "string") continue;
      if (!Number.isFinite(Date.parse(rec.premiumUntil))) continue;
      if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) continue;
      giftRedemptions[id] = { premiumUntil: rec.premiumUntil, redeemedAt: rec.redeemedAt };
    }
  }
  let premiumUntil = null;
  if (typeof n.premiumUntil === "string" && Number.isFinite(Date.parse(n.premiumUntil))) {
    premiumUntil = n.premiumUntil;
  }
  return {
    totalSavings: typeof n.totalSavings === "number" && Number.isFinite(n.totalSavings) ? n.totalSavings : 0,
    history: Array.isArray(n.history) ? n.history : [],
    premium: !!n.premium,
    voiceOn: n.voiceOn === undefined || !!n.voiceOn,
    proRequests: Array.isArray(n.proRequests) ? n.proRequests : [],
    premiumUntil,
    giftRedemptions,
  };
}

export function isClubOpen(saved, now = Date.now()) {
  const record = saved && typeof saved === "object" ? saved : {};
  if (record.premium) return true;
  if (typeof record.premiumUntil === "string") {
    const until = Date.parse(record.premiumUntil);
    if (Number.isFinite(until) && until > now) return true;
  }
  return false;
}

export function formatWhen(iso) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  return `${MONTHS[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`;
}

export function clubNotice(saved, now = Date.now()) {
  if (saved?.premium) {
    return {
      kind: "forever",
      history: "Club guides are unlocked here.",
      until: null,
      untilLabel: null,
    };
  }
  const until = typeof saved?.premiumUntil === "string" ? saved.premiumUntil : null;
  const time = until ? Date.parse(until) : NaN;
  if (Number.isFinite(time) && time > now) {
    const untilLabel = formatWhen(until);
    return {
      kind: "gift",
      history: `Gift access is on until ${untilLabel}.`,
      until,
      untilLabel,
    };
  }
  if (Number.isFinite(time)) {
    const untilLabel = formatWhen(until);
    return {
      kind: "expired",
      history: `The gift pass ended on ${untilLabel}. The three free plumbing fixes are open. The club is locked again.`,
      until,
      untilLabel,
    };
  }
  return {
    kind: "free",
    history: "The three free plumbing fixes are open. The club is still locked.",
    until: null,
    untilLabel: null,
  };
}

export function applyGiftRedemption(saved, payload, now = Date.now()) {
  const base = normalizeSaved(saved);
  if (!payload || payload.v !== 1 || payload.d !== GIFT_DAYS || typeof payload.id !== "string") {
    return { saved: base, status: "invalid", changed: false, until: base.premiumUntil };
  }
  if (base.premium) {
    return { saved: base, status: "lifetime", changed: false, until: null };
  }
  const prior = base.giftRedemptions[payload.id];
  if (prior) {
    const open = Date.parse(prior.premiumUntil) > now;
    return {
      saved: base,
      status: open ? "already" : "used",
      changed: false,
      until: base.premiumUntil,
    };
  }
  let start = now;
  if (typeof base.premiumUntil === "string") {
    const current = Date.parse(base.premiumUntil);
    if (Number.isFinite(current) && current > now) start = current;
  }
  const until = new Date(start + GIFT_TERM_MS).toISOString();
  return {
    saved: {
      ...base,
      premium: false,
      premiumUntil: until,
      giftRedemptions: {
        ...base.giftRedemptions,
        [payload.id]: { premiumUntil: until, redeemedAt: new Date(now).toISOString() },
      },
    },
    status: "redeemed",
    changed: true,
    until,
  };
}
