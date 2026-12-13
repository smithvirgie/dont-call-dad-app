// Browser checks for the founding-member paywall. Not part of the GitHub Pages site.
import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";

const base = process.env.APP_URL || "http://127.0.0.1:8765/dont-call-dad-app/";
const shots = "/opt/cursor/artifacts";
const failures = [];

function check(name, ok, detail = "") {
  if (!ok) failures.push(`${name}${detail ? `: ${detail}` : ""}`);
  console.log(`${ok ? "ok" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

async function boxInView(page, locator, label) {
  const box = await locator.boundingBox();
  const view = page.viewportSize();
  if (!box || !view) {
    check(`${label} has a box`, false, "missing");
    return;
  }
  const inside = box.y >= 0 && box.y + box.height <= view.height + 1 && box.x >= 0 && box.x + box.width <= view.width + 1;
  check(`${label} is fully on screen`, inside, `y=${Math.round(box.y)} h=${Math.round(box.height)} view=${view.height}`);
  const hit = await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    if (!el) return "";
    const link = el.closest("a,button");
    return (link && (link.textContent || "")).replace(/\s+/g, " ").trim();
  }, { x: box.x + box.width / 2, y: box.y + Math.min(box.height / 2, box.height - 2) });
  check(`${label} is the element under the pointer`, hit.includes(label.includes("Founding") ? "Founding" : "Dad's Club"), `hit=${hit}`);
}

async function finishWalkthrough(page, name) {
  for (let step = 0; step < 30; step++) {
    const show = page.getByRole("button", { name: "Show the step" });
    if ((await show.count()) > 0 && (await show.first().isVisible())) {
      const boxes = page.locator("input[type=checkbox]");
      const count = await boxes.count();
      for (let i = 0; i < count; i++) await boxes.nth(i).check();
      await show.first().click();
      continue;
    }
    const did = page.getByRole("button", { name: "I did it" });
    if ((await did.count()) > 0 && (await did.first().isVisible())) {
      const box = await did.first().boundingBox();
      const view = page.viewportSize();
      check(`${name} finish button is on screen`, !!box && box.y + box.height <= view.height + 1);
      await did.first().click();
      await page.getByText("Done", { exact: true }).waitFor();
      check(`${name} reaches the done screen`, page.url().includes("/done"));
      return;
    }
    const next = page.getByRole("button", { name: "Next", exact: true });
    if ((await next.count()) > 0 && (await next.first().isVisible())) {
      await next.first().click();
      continue;
    }
    check(`${name} walkthrough can advance`, false, page.url());
    return;
  }
  check(`${name} finishes within 30 steps`, false);
}

async function paywall(page, file) {
  await page.goto(`${base}paywall?repair=dryer-no-heat&next=${encodeURIComponent("/repair/dryer-no-heat")}`, {
    waitUntil: "networkidle",
  });
  await page.getByRole("heading", { name: "$49 once" }).waitFor();
  const founding = page.getByRole("link", { name: "Founding Member · $49" });
  const monthly = page.getByRole("link", { name: "Dad's Club · $4.99/month" });
  check("founding link is visible", await founding.isVisible());
  check("monthly link is visible", await monthly.isVisible());
  check(
    "founding href",
    (await founding.getAttribute("href")) === "https://buy.stripe.com/8x23cw2g6eBv1Z3eLsgbm02",
  );
  check(
    "monthly href",
    (await monthly.getAttribute("href")) === "https://buy.stripe.com/4gM9AUg6WeBvcDH9r8gbm00",
  );
  const foundingClass = await founding.getAttribute("class");
  const monthlyClass = await monthly.getAttribute("class");
  check("founding button is the filled accent", foundingClass.includes("bg-accent"));
  check("monthly button is the quieter style", monthlyClass.includes("bg-card") && !monthlyClass.includes("bg-accent"));
  await page.getByText("first 100 Founding Members").waitFor();
  await page.getByText("Check out on the phone or computer you'll use the app on.").waitFor();
  await page.getByText("You were opening Dryer not heating.").waitFor();
  await boxInView(page, founding, "Founding button");
  await boxInView(page, monthly, "Dad's Club button");
  await page.screenshot({ path: `${shots}/${file}` });
}

await mkdir(shots, { recursive: true });
const browser = await chromium.launch({ headless: true });

async function withPage(viewport, fn) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await fn(page);
  check(`no page errors at ${viewport.width}x${viewport.height}`, errors.length === 0, errors.join(" | "));
  await context.close();
}

await withPage({ width: 1280, height: 800 }, async (page) => {
  await paywall(page, "paywall-desktop.png");
});

await withPage({ width: 390, height: 844 }, async (page) => {
  await paywall(page, "paywall-iphone-13.png");
});

await withPage({ width: 375, height: 667 }, async (page) => {
  await paywall(page, "paywall-iphone-se.png");
});

await withPage({ width: 390, height: 844 }, async (page) => {
  await page.goto(`${base}repair/running-toilet`, { waitUntil: "networkidle" });
  const body = await page.locator("body").innerText();
  check("placeholder affiliate sentence is gone", !body.includes("placeholder affiliate"));
  check("amazon helper sentence is gone", !body.includes("Amazon buttons are search links"));
  const search = page.getByRole("link", { name: "Search" }).first();
  const href = await search.getAttribute("href");
  check("amazon search link still works", href.startsWith("https://www.amazon.com/s?") && href.includes("tag=dontcalldad-20"));
  await page.screenshot({ path: `${shots}/tools-list.png` });
});

await withPage({ width: 390, height: 844 }, async (page) => {
  await page.goto(`${base}?checkout=success`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "This phone is still locked" }).waitFor();
  const saved = await page.evaluate(() => localStorage.getItem("dont-call-dad.v1"));
  check("shared success URL does not set premium", !saved || !JSON.parse(saved).premium);
  await page.screenshot({ path: `${shots}/shared-url-stays-locked.png` });
});

await withPage({ width: 390, height: 844 }, async (page) => {
  await page.goto(`${base}paywall`, { waitUntil: "networkidle" });
  await page.evaluate(() => {
    document.querySelectorAll('a[href*="buy.stripe.com"]').forEach((link) => {
      link.addEventListener("click", (event) => event.preventDefault(), true);
    });
  });
  await page.getByRole("link", { name: "Founding Member · $49" }).click();
  const intent = await page.evaluate(() => localStorage.getItem("dont-call-dad.checkoutIntent"));
  check("buy button records a checkout intent", Number(intent) > 0);
  await page.goto(`${base}?checkout=success`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "You're unlocked" }).waitFor();
  const saved = JSON.parse(await page.evaluate(() => localStorage.getItem("dont-call-dad.v1")));
  check("in-app return sets premium", saved.premium === true);
  check("in-app return records a plan", saved.plan === "legacy");
  check("success flag is removed from the address", !page.url().includes("checkout=success"));
  check("confirmation query is set", page.url().includes("unlocked=1"));
  await page.getByText("You're unlocked. Every walkthrough on this phone is open.").waitFor();
  await page.screenshot({ path: `${shots}/youre-unlocked.png` });
});

await withPage({ width: 390, height: 844 }, async (page) => {
  await page.goto(`${base}?checkout=success`, {
    waitUntil: "networkidle",
    referer: "https://checkout.stripe.com/",
  });
  await page.getByRole("heading", { name: "You're unlocked" }).waitFor();
  const saved = JSON.parse(await page.evaluate(() => localStorage.getItem("dont-call-dad.v1")));
  check("Stripe referrer return unlocks", saved.premium === true);
});

await withPage({ width: 1280, height: 800 }, async (page) => {
  await page.route("**/checkout-config.js", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: 'export const checkoutConfig = { verifyUrl: "https://verify.example", legacySuccess: "off" };',
    }),
  );
  await page.route("https://verify.example/verify", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "access-control-allow-origin": "*" },
      body: JSON.stringify({ ok: true, plan: "lifetime" }),
    }),
  );
  await page.goto(`${base}?session_id=cs_test_abcdefghij`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "You're unlocked" }).waitFor();
  await page.getByText("Founding Member is on this phone.").waitFor();
  const saved = JSON.parse(await page.evaluate(() => localStorage.getItem("dont-call-dad.v1")));
  check("verified session sets lifetime", saved.premium === true && saved.plan === "lifetime");
  await page.screenshot({ path: `${shots}/verified-lifetime.png` });
});

await withPage({ width: 1280, height: 800 }, async (page) => {
  await page.route("**/checkout-config.js", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: 'export const checkoutConfig = { verifyUrl: "https://verify.example", legacySuccess: "off" };',
    }),
  );
  await page.route("https://verify.example/verify", (route) =>
    route.fulfill({
      status: 402,
      contentType: "application/json",
      headers: { "access-control-allow-origin": "*" },
      body: JSON.stringify({ ok: false, error: "rejected" }),
    }),
  );
  await page.goto(`${base}?session_id=cs_test_abcdefghij`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "This phone is still locked" }).waitFor();
  const saved = await page.evaluate(() => localStorage.getItem("dont-call-dad.v1"));
  check("rejected session does not unlock", !saved || !JSON.parse(saved).premium);
});

await withPage({ width: 390, height: 844 }, async (page) => {
  await page.goto(`${base}repair/running-toilet`, { waitUntil: "networkidle" });
  await page.getByRole("link", { name: "Start this fix" }).click();
  await finishWalkthrough(page, "running toilet");
  await page.screenshot({ path: `${shots}/free-toilet-done.png` });
  await page.goto(`${base}repair/clogged-sink`, { waitUntil: "networkidle" });
  await page.getByRole("link", { name: "Start this fix" }).click();
  await finishWalkthrough(page, "clogged sink");
  await page.goto(`${base}repair/jammed-disposal`, { waitUntil: "networkidle" });
  await page.getByRole("link", { name: "Start this fix" }).click();
  await finishWalkthrough(page, "jammed disposal");
});

await withPage({ width: 390, height: 844 }, async (page) => {
  await page.goto(`${base}repair/dryer-no-heat`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "The steps are in the club." }).waitFor();
  await page.getByRole("link", { name: "See Founding Member · $49" }).waitFor();
  check("paid guide stays locked", true);
  await page.evaluate(() => {
    localStorage.setItem(
      "dont-call-dad.v1",
      JSON.stringify({
        totalSavings: 0,
        history: [],
        premium: true,
        plan: "lifetime",
        voiceOn: true,
        proRequests: [],
      }),
    );
  });
  await page.goto(`${base}repair/dryer-no-heat`, { waitUntil: "networkidle" });
  await page.getByRole("link", { name: "Start this fix" }).click();
  await page.getByRole("button", { name: "Next" }).waitFor();
  check("paid guide opens after unlock", true);
  await page.goto(`${base}repair/running-toilet`, { waitUntil: "networkidle" });
  await page.getByRole("link", { name: "Start this fix" }).click();
  await page.getByRole("button", { name: "Next" }).or(page.getByRole("button", { name: "Show the step" })).first().waitFor();
  check("free guide still opens when unlocked", true);
});

await browser.close();
if (failures.length) {
  console.error(`\n${failures.length} failed`);
  for (const failure of failures) console.error(` - ${failure}`);
  process.exit(1);
}
console.log("\nall browser checks passed");
