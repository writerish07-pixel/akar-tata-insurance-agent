import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATE_FILTER, PORTAL_URL, REPORT_PATH, browserProfileDir, downloadsDir } from "./paths.js";

const REPORT_STEPS = ["PCBU Service", "Service Marketing", "Next Service Type Report"];

function portalDate(iso) {
  const match = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return iso;
  return `${match[3]}/${match[2]}/${match[1]}`;
}

function looksBlocked(text) {
  return /attention required|sorry, you have been blocked|checking your browser before accessing|cf-error-details/i.test(
    String(text || "")
  );
}

function looksLikeLogin(pageText, hasPassword) {
  return hasPassword || (/sign in|log in|login/i.test(pageText) && /password|user id|username/i.test(pageText));
}

async function loadPlaywright() {
  try {
    return await import("playwright");
  } catch {
    return null;
  }
}

export async function playwrightAvailable() {
  return Boolean(await loadPlaywright());
}

async function launchContext() {
  const playwright = await loadPlaywright();
  if (!playwright) {
    throw new Error(
      "Assisted download needs Playwright. Run npm install in the connector folder, or download the CSV or Excel file yourself and upload it here."
    );
  }
  mkdirSync(browserProfileDir(), { recursive: true });
  mkdirSync(downloadsDir(), { recursive: true });
  const headless = process.env.CONNECTOR_HEADLESS === "1";
  const channel = process.env.CONNECTOR_BROWSER_CHANNEL || (process.platform === "win32" ? "msedge" : undefined);
  const options = {
    headless,
    acceptDownloads: true,
    viewport: { width: 1280, height: 900 },
  };
  if (channel) options.channel = channel;
  try {
    return await playwright.chromium.launchPersistentContext(browserProfileDir(), options);
  } catch (error) {
    if (channel) {
      return playwright.chromium.launchPersistentContext(browserProfileDir(), {
        headless,
        acceptDownloads: true,
        viewport: { width: 1280, height: 900 },
      });
    }
    throw error;
  }
}

async function pageSnapshot(page) {
  const text = await page.locator("body").innerText().catch(() => "");
  const hasPassword = (await page.locator('input[type="password"]').count()) > 0;
  return { text, hasPassword, url: page.url() };
}

async function clickStep(page, step) {
  const link = page.getByRole("link", { name: new RegExp(step.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") }).first();
  if (await link.count()) {
    await link.click({ timeout: 15000 });
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    return true;
  }
  const text = page.getByText(step, { exact: false }).first();
  if (await text.count()) {
    await text.click({ timeout: 15000 });
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    return true;
  }
  return false;
}

async function fillDateRange(page, fromDate, toDate) {
  const fromValue = portalDate(fromDate);
  const toValue = portalDate(toDate);
  const labeled = page.getByText(DATE_FILTER, { exact: false });
  const dateInputs = page.locator(
    'input[type="date"], input[type="text"], input:not([type]), input[type="search"]'
  );
  const count = await dateInputs.count();
  const candidates = [];
  for (let i = 0; i < count; i += 1) {
    const input = dateInputs.nth(i);
    const type = ((await input.getAttribute("type")) || "text").toLowerCase();
    if (["hidden", "submit", "button", "checkbox", "radio", "password"].includes(type)) continue;
    const meta = [
      await input.getAttribute("name"),
      await input.getAttribute("id"),
      await input.getAttribute("placeholder"),
      await input.getAttribute("aria-label"),
      await input.getAttribute("title"),
    ]
      .join(" ")
      .toLowerCase();
    candidates.push({ input, type, meta });
  }

  const dateLike = candidates.filter(
    (item) => item.type === "date" || /date|from|to|start|end|between/.test(item.meta) || item.meta === ""
  );
  const pool = dateLike.length >= 2 ? dateLike : candidates;
  if (pool.length < 2) {
    if (await labeled.count()) {
      throw new Error(`Found ${DATE_FILTER}, but could not find both date boxes.`);
    }
    throw new Error(`Could not find the ${DATE_FILTER} boxes on ${REPORT_PATH}.`);
  }

  const from = pool.find((item) => /from|start|begin/.test(item.meta)) || pool[0];
  const to = pool.find((item) => item !== from && /to|end|until/.test(item.meta)) || pool.find((item) => item !== from);
  await from.input.fill(from.type === "date" ? fromDate : fromValue);
  await to.input.fill(to.type === "date" ? toDate : toValue);

  const ok = page.getByRole("button", { name: /^(ok|apply|go|search)$/i }).first();
  if (await ok.count()) {
    await ok.click();
  } else {
    const submit = page.locator('input[type="submit"], button[type="submit"]').first();
    if (await submit.count()) await submit.click();
    else await to.input.press("Enter");
  }
  await page.waitForLoadState("domcontentloaded").catch(() => {});
  await page.waitForTimeout(1200);
}

async function saveDownload(download) {
  mkdirSync(downloadsDir(), { recursive: true });
  const suggested = download.suggestedFilename() || "next-service-type-report.csv";
  const target = join(downloadsDir(), suggested.replace(/[^\w.\-]+/g, "_"));
  await download.saveAs(target);
  return { path: target, filename: suggested };
}

async function exportReport(page) {
  const downloadWait = page.waitForEvent("download", { timeout: 8000 }).catch(() => null);
  const exportControl = page
    .getByRole("link", { name: /csv|excel|xlsx|export|download/i })
    .or(page.getByRole("button", { name: /csv|excel|xlsx|export|download/i }))
    .first();
  if (await exportControl.count()) {
    await exportControl.click();
    const download = await downloadWait;
    if (download) return saveDownload(download);
  }

  const table = page.locator("table").first();
  if (await table.count()) {
    const rows = await table.locator("tr").evaluateAll((nodes) =>
      nodes.map((row) =>
        [...row.querySelectorAll("th,td")].map((cell) => `"${String(cell.innerText || "").replace(/"/g, '""')}"`).join(",")
      )
    );
    if (rows.length >= 2) {
      mkdirSync(downloadsDir(), { recursive: true });
      const filename = "next-service-type-report.csv";
      const path = join(downloadsDir(), filename);
      writeFileSync(path, `${rows.join("\n")}\n`);
      return { path, filename };
    }
  }
  return null;
}

export async function openInsightsBrowser({ portalUrl = PORTAL_URL } = {}) {
  const context = await launchContext();
  const page = context.pages()[0] || (await context.newPage());
  await page.goto(portalUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
  const snap = await pageSnapshot(page);
  if (looksBlocked(snap.text)) {
    await context.close();
    throw new Error(
      "Insights showed a block page in the connector browser. Open Insights in your usual office browser, download the CSV or Excel file, then upload it here. This connector does not bypass Cloudflare."
    );
  }
  return {
    context,
    page,
    loginRequired: looksLikeLogin(snap.text, snap.hasPassword),
    url: snap.url,
  };
}

export async function downloadNextServiceReport({ fromDate, toDate, portalUrl = process.env.CONNECTOR_PORTAL_URL || PORTAL_URL } = {}) {
  if (!fromDate || !toDate) throw new Error("Choose Next Service Date from and to.");
  if (fromDate > toDate) throw new Error("The from-date must be on or before the to-date.");

  const session = await openInsightsBrowser({ portalUrl });
  const { context, page } = session;
  try {
    let snap = await pageSnapshot(page);
    if (session.loginRequired) {
      const signedIn = page.locator('input[type="password"]');
      try {
        await signedIn.waitFor({ state: "hidden", timeout: 10 * 60 * 1000 });
      } catch {
        throw new Error(
          "Sign in to Insights in the connector browser window, then click Download report again. Or download the CSV or Excel file yourself and upload it here."
        );
      }
      snap = await pageSnapshot(page);
    }
    if (looksBlocked(snap.text)) {
      throw new Error(
        "Insights showed a block page. Open Insights in your usual office browser, download the report, and upload it here."
      );
    }

    for (const step of REPORT_STEPS) {
      const clicked = await clickStep(page, step);
      if (!clicked && step === "Next Service Type Report") {
        throw new Error(`Could not open ${REPORT_PATH}. Download the report yourself, then upload the file here.`);
      }
    }

    snap = await pageSnapshot(page);
    if (!new RegExp(DATE_FILTER, "i").test(snap.text) && !/next service type report/i.test(snap.text)) {
      throw new Error(`Opened Insights, but ${REPORT_PATH} was not found. Download the file yourself and upload it here.`);
    }

    await fillDateRange(page, fromDate, toDate);
    const file = await exportReport(page);
    if (!file) {
      throw new Error(
        "The report opened, but no CSV or Excel download was found. Export the file in the browser, then choose it below and upload."
      );
    }
    return file;
  } finally {
    await context.close().catch(() => {});
  }
}
