// Mint a 90-day gift pass. Does not call Stripe.
//
//   node scripts/mint-gift-code.mjs
//   GIFT_SIGNING_KEY_FILE=./gift-signing-key.json node scripts/mint-gift-code.mjs
//   node scripts/mint-gift-code.mjs --init --out ./gift-signing-key.json
//
// The file holds the Ed25519 private key. Keep it out of git. Codes only
// redeem in the app when the public key matches assets/gift.js.

import { readFileSync, writeFileSync, chmodSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { bytesToB64url, GIFT_PUBLIC_KEY, GIFT_DAYS } from "../assets/gift.js";

const defaultKeyFile = "/cursor/stores/user/dont-call-dad-gift-signing-key.json";

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function b64ToBytes(b64) {
  return new Uint8Array(Buffer.from(b64, "base64"));
}

async function writeNewKey(path) {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  const doc = {
    kty: "OKP",
    crv: "Ed25519",
    pkcs8: Buffer.from(pkcs8).toString("base64"),
    publicKey: bytesToB64url(raw),
    note: "Don't Call Dad gift signing key. Do not commit this file.",
  };
  writeFileSync(path, JSON.stringify(doc, null, 2) + "\n", { mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    // some filesystems ignore the mode
  }
  console.log(`Wrote ${path}`);
  console.log(`Public key: ${doc.publicKey}`);
  console.log("Put that public key in GIFT_PUBLIC_KEY in assets/gift.js, then redeploy.");
  console.log("Codes signed by the previous key stop working.");
}

async function loadPrivate(path) {
  const doc = JSON.parse(readFileSync(path, "utf8"));
  if (doc.publicKey !== GIFT_PUBLIC_KEY) {
    throw new Error(
      `Key file public key does not match assets/gift.js.\nFile: ${doc.publicKey}\nApp:  ${GIFT_PUBLIC_KEY}`,
    );
  }
  return crypto.subtle.importKey("pkcs8", b64ToBytes(doc.pkcs8), { name: "Ed25519" }, false, ["sign"]);
}

async function mint(path) {
  const privateKey = await loadPrivate(path);
  const id = bytesToB64url(randomBytes(16));
  const payload = JSON.stringify({ v: 1, id, d: GIFT_DAYS });
  const payloadBytes = new TextEncoder().encode(payload);
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, privateKey, payloadBytes));
  const code = `v1.${bytesToB64url(payloadBytes)}.${bytesToB64url(signature)}`;
  const url = `https://smithvirgie.github.io/dont-call-dad-app/?gift=${code}`;
  console.log(code);
  console.log(url);
}

const out = arg("--out");
if (process.argv.includes("--init")) {
  await writeNewKey(out || defaultKeyFile);
} else {
  await mint(process.env.GIFT_SIGNING_KEY_FILE || arg("--key") || defaultKeyFile);
}
