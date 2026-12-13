// Owner settings for Don't Call Dad checkout. No secrets belong in this file.
// The browser loads it as-is from GitHub Pages. See docs/stripe-setup.md.

export const checkoutConfig = {
  // Paste the deployed verifier origin after `wrangler deploy`, with no trailing path.
  // Example: "https://dont-call-dad-verify.<account>.workers.dev"
  // Leave this empty until that URL answers GET /health. Today's Payment Links
  // still return ?checkout=success, and that path keeps working while this is empty.
  verifyUrl: "",

  // How ?checkout=success (no session id) is treated:
  // "stripe-or-intent" — unlock only if this phone tapped a buy button in the
  //   last 24 hours, or the browser says it just came from Stripe.
  // "open" — any visit to ?checkout=success unlocks. That is the old hole.
  // "off" — ignore ?checkout=success. Turn this on only after both Payment
  //   Links send ?session_id={CHECKOUT_SESSION_ID} and a test purchase unlocks.
  legacySuccess: "stripe-or-intent",
};
