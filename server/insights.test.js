import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

const dbDir = mkdtempSync(join(tmpdir(), "insights-test-"));
process.env.DATABASE_PATH = join(dbDir, "test.sqlite");

const { saveInsightsToken, saveDateRange, fetchInsightsVehicles, validateDateRange } = await import("./insights.js");

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

function html(body) {
  return `<!DOCTYPE html><html><body>${body}</body></html>`;
}

function startPortal({ blocked = false } = {}) {
  const received = { auth: "", from: "", to: "", ok: "" };
  const server = createServer((req, res) => {
    received.auth = String(req.headers.authorization || "");
    if (blocked) {
      res.writeHead(403, { "Content-Type": "text/html", Server: "cloudflare" });
      res.end("<html><title>Attention Required! | Cloudflare</title><body>Sorry, you have been blocked</body></html>");
      return;
    }
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/analytics/saw.dll" && url.searchParams.get("PortalGo") != null) {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(html(`<h1>Insights</h1><a href="/analytics/saw.dll?Dashboard&Page=PCBU">PCBU Service</a>`));
      return;
    }
    if (url.searchParams.get("Page") === "PCBU") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(html(`<a href="/analytics/saw.dll?Dashboard&Page=Marketing">Service Marketing</a>`));
      return;
    }
    if (url.searchParams.get("Page") === "Marketing") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(html(`<a href="/report">Next Service Type Report</a>`));
      return;
    }
    if (url.pathname === "/report" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(
        html(`
          <h1>Next Service Type Report</h1>
          <form method="post" action="/report">
            <label>Next Service Date Between</label>
            <input type="text" name="fromDate" placeholder="DD/MM/YYYY" />
            <input type="text" name="toDate" placeholder="DD/MM/YYYY" />
            <button type="submit" name="OK" value="OK">OK</button>
          </form>
        `)
      );
      return;
    }
    if (url.pathname === "/report" && req.method === "POST") {
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        const body = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
        received.from = body.get("fromDate") || "";
        received.to = body.get("toDate") || "";
        received.ok = body.get("OK") || "";
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(
          html(`
            <h1>Next Service Type Report</h1>
            <table>
              <tr><th>Chassis No</th><th>Customer Name</th><th>Mobile No</th><th>Model</th><th>Next Service Date</th></tr>
              <tr><td>MAT600000N1A00999</td><td>Test Customer</td><td>9876500999</td><td>Nexon</td><td>2026-12-20</td></tr>
            </table>
          `)
        );
      });
      return;
    }
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("missing");
  });
  return { server, received };
}

test("validates the Next Service Date range", () => {
  assert.equal(validateDateRange("", "2026-12-31").ok, false);
  assert.equal(validateDateRange("2026-12-31", "2026-12-01").ok, false);
  assert.deepEqual(validateDateRange("2026-12-01", "2026-12-31"), {
    ok: true,
    fromDate: "2026-12-01",
    toDate: "2026-12-31",
  });
});

test("fills Next Service Date Between on the mock report", async () => {
  const { server, received } = startPortal();
  const port = await listen(server);
  process.env.TATA_INSIGHTS_PORTAL_URL = `http://127.0.0.1:${port}/analytics/saw.dll?PortalGo`;
  saveInsightsToken("test-jwt-token");
  saveDateRange("2026-12-01", "2026-12-31");
  try {
    const result = await fetchInsightsVehicles({ fromDate: "2026-12-01", toDate: "2026-12-31" });
    assert.equal(result.ok, true);
    assert.equal(result.vehicles.length, 1);
    assert.equal(result.vehicles[0].chassis, "MAT600000N1A00999");
    assert.equal(result.vehicles[0].nextService, "2026-12-20");
    assert.equal(received.auth, "Bearer test-jwt-token");
    assert.equal(received.from, "01/12/2026");
    assert.equal(received.to, "31/12/2026");
    assert.equal(received.ok, "OK");
  } finally {
    await close(server);
  }
});

test("returns a clear failure when the portal is blocked", async () => {
  const { server } = startPortal({ blocked: true });
  const port = await listen(server);
  process.env.TATA_INSIGHTS_PORTAL_URL = `http://127.0.0.1:${port}/analytics/saw.dll?PortalGo`;
  saveInsightsToken("test-jwt-token");
  try {
    const result = await fetchInsightsVehicles({ fromDate: "2026-12-01", toDate: "2026-12-31" });
    assert.equal(result.ok, false);
    assert.equal(result.fallback, true);
    assert.match(result.message, /could not be reached|Upload a CSV or Excel/i);
    assert.equal(result.vehicles.length, 0);
  } finally {
    await close(server);
  }
});
