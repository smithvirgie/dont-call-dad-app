# Founding Member checkout

The site on GitHub Pages cannot ask Stripe if a payment happened. The phone unlocks from its own storage. This file is what to deploy so a copied success link stops counting as a purchase.

Nothing here changes the two live Payment Links. Leave them on `?checkout=success` until the verifier is up. Buyers who pay through the app today still unlock.

## What the app does right now

Both live links send people to `https://smithvirgie.github.io/dont-call-dad-app/?checkout=success`:

- Dad's Club, $4.99 a month: https://buy.stripe.com/4gM9AUg6WeBvcDH9r8gbm00 (`plink_1UiKhxJ6lJGfGxX5a04ZfYHw`, price `price_1UiKHyJ6lJGfGxX53lPiKjAb`)
- Founding Member, $49 once: https://buy.stripe.com/8x23cw2g6eBv1Z3eLsgbm02 (`plink_1UmHsPJ6lJGfGxX57hJ4KAVw`, price `price_1UmHsHJ6lJGfGxX5dgnECYvY`)

The paywall now offers both. Founding Member is the filled button. The copy tells the buyer to check out on the phone or computer they will use. The unlock is stored only on that device (`localStorage` key `dont-call-dad.v1`).

A shared `?checkout=success` link no longer unlocks a phone that did not start checkout. It still unlocks when either of these is true:

- That phone tapped Founding Member or Dad's Club in the last 24 hours, or
- The browser says the page was opened from `checkout.stripe.com` or another `stripe.com` host.

That keeps today's Payment Links working, including a buyer who opens the Stripe link directly and is sent back by Stripe. It does not stop someone who taps the button and then types `?checkout=success` without paying, during that 24 hours. It also cannot stop someone who edits `localStorage` on their own phone. Closing that requires the verifier below, and then setting `legacySuccess` to `"off"`.

## Deploy the verifier

The function is `functions/verify-checkout.mjs`. Cloudflare Workers can run it. Any host that can serve a `fetch` handler can run the same file. GitHub Pages cannot.

From this repo, with [Wrangler](https://developers.cloudflare.com/workers/wrangler/) logged in:

```bash
npx wrangler secret put STRIPE_SECRET_KEY
npx wrangler secret put STRIPE_WEBHOOK_SECRET
npx wrangler deploy
```

`wrangler.toml` is the worker config. The deploy prints an `https://....workers.dev` URL.

### Secrets

`STRIPE_SECRET_KEY` is a restricted key, prefix `rk_`, not a full secret key. In the Stripe Dashboard, create a restricted key with **Checkout Sessions: Read** only. Do not put this key in the repo, in `assets/checkout-config.js`, or in any file the browser downloads.

`STRIPE_WEBHOOK_SECRET` is the `whsec_` signing secret from the webhook endpoint below. The browser never sees it.

A local check, still without writing the key into a file:

```bash
STRIPE_SECRET_KEY=rk_live_... node functions/dev-server.mjs
```

Then open `http://127.0.0.1:8787/health`. It should return `{"ok":true,"service":"dont-call-dad-verify"}`.

## Point the site at it

In `assets/checkout-config.js`, set `verifyUrl` to the worker origin with no path and no trailing slash:

```js
verifyUrl: "https://dont-call-dad-verify.<account>.workers.dev",
```

Commit and push that one file, or edit it on `main` after this change is merged. GitHub Pages serves the file directly. Leave `legacySuccess` as `"stripe-or-intent"` until a test purchase works.

Confirm `https://<worker>/health` returns ok before changing Stripe. If `verifyUrl` is set and the worker is down, a return that only has `session_id` will not unlock, and the home page tells the buyer to refresh.

## Change the two Payment Links

Do this only after `/health` works and `verifyUrl` is live. Edit both Don't Call Dad links. Do not edit the Pawtrait or website links on the same Stripe account.

Dashboard: Payment Links → the link → After payment → Don't show a confirmation page → Redirect to:

```text
https://smithvirgie.github.io/dont-call-dad-app/?session_id={CHECKOUT_SESSION_ID}
```

Type `{CHECKOUT_SESSION_ID}` exactly like that. Stripe replaces it. Do it for:

- Founding Member (`plink_1UmHsPJ6lJGfGxX57hJ4KAVw`)
- Dad's Club (`plink_1UiKhxJ6lJGfGxX5a04ZfYHw`)

Buy one test on the phone you will use, or use a 100% off coupon only if you also change the amount check in `assessSession` (a discounted total is rejected on purpose). A full-price card payment should land on home with **You're unlocked**.

Then set `legacySuccess` to `"off"` in `assets/checkout-config.js` and publish that file. After that, `?checkout=success` does nothing.

## Webhook

Stripe should tell your server about the payment, not only the buyer's browser. In the Dashboard, add an endpoint:

```text
https://<worker>/webhook
```

Events:

- `checkout.session.completed`
- `checkout.session.async_payment_succeeded`
- `checkout.session.async_payment_failed`

Put the signing secret in `STRIPE_WEBHOOK_SECRET` and deploy again if the secret changed.

The phone still unlocks from the success page, because that is the only place this app can write its unlock. The webhook checks the signature and, if you attach a KV namespace named `PAID_SESSIONS` in `wrangler.toml`, stores the paid session id. The unlock request itself reads the Checkout Session from Stripe. A card payment does not need the webhook to have arrived first. An unpaid bank debit stays locked until `payment_status` is `paid`; the success URL is kept so a refresh can finish the unlock.

If you replace either Payment Link, add the new `plink_` id to `PAYMENT_LINKS` in `functions/verify-checkout.mjs`, or keep the same Price id (those already match). A session for the $15 portrait or the $99 website on this same Stripe account does not unlock the app.

## What stays limited

- Canceling Dad's Club in Stripe does not lock the phone again. There is no account, only this device.
- A person who forwards a real `?session_id=cs_...` URL can unlock a second browser with that receipt. The id is not guessable. A bare `?checkout=success` link is.
- Someone who can open the browser's storage settings can set `premium` themselves. The verifier does not stop that.
- If the buyer pays and never gets back to the site, the phone stays locked until they open the success page on it. Check out on the device they will use.
