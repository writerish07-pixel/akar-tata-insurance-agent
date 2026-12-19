import { createServer } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { downloadNextServiceReport, playwrightAvailable } from "./insights-browser.js";
import { testUploadKey, uploadReportFile } from "./upload.js";

function html(body) {
  return `<!DOCTYPE html><html><body>${body}</body></html>`;
}

function startMockPortal() {
  const received = { from: "", to: "", ok: "" };
  const server = createServer((req, res) => {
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
            <a href="/export.csv">Download CSV</a>
            <table>
              <tr><th>Chassis No</th><th>Customer Name</th><th>Mobile No</th><th>Model</th><th>Next Service Date</th></tr>
              <tr><td>MAT600000N1A00999</td><td>Test Customer</td><td>9876500999</td><td>Nexon</td><td>2026-12-20</td></tr>
            </table>
          `)
        );
      });
      return;
    }
    if (url.pathname === "/export.csv") {
      res.writeHead(200, {
        "Content-Type": "text/csv",
        "Content-Disposition": "attachment; filename=next-service-type-report.csv",
      });
      res.end("Chassis No,Customer Name,Mobile No,Model,Next Service Date\nMAT600000N1A00999,Test Customer,9876500999,Nexon,2026-12-20\n");
      return;
    }
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("missing");
  });
  return { server, received };
}

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

test("connector uploads a chosen CSV with the admin upload key", async () => {
  const received = { auth: "", filename: "", body: "" };
  const server = createServer((req, res) => {
    if (req.url === "/api/connector/status") {
      received.auth = String(req.headers.authorization || "");
      if (received.auth !== "Bearer ocu_testkey") {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Admin session or a valid upload key is required" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, userId: "desk-admin" }));
      return;
    }
    if (req.method === "POST" && req.url === "/api/connector/upload") {
      received.auth = String(req.headers.authorization || "");
      received.filename = String(req.headers["x-filename"] || "");
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        received.body = Buffer.concat(chunks).toString("utf8");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ imported: 1, skipped: 0, source: "csv" }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const port = await listen(server);
  const dir = mkdtempSync(join(tmpdir(), "connector-upload-"));
  const filePath = join(dir, "next-service.csv");
  writeFileSync(filePath, "Chassis No,Next Service Date\nMAT1,2026-12-20\n");
  try {
    const status = await testUploadKey({
      railwayUrl: `http://127.0.0.1:${port}`,
      uploadKey: "ocu_testkey",
    });
    assert.equal(status.userId, "desk-admin");
    const uploaded = await uploadReportFile({
      railwayUrl: `http://127.0.0.1:${port}`,
      uploadKey: "ocu_testkey",
      filePath,
      filename: "next-service.csv",
    });
    assert.equal(uploaded.imported, 1);
    assert.equal(received.filename, "next-service.csv");
    assert.match(received.body, /MAT1/);
    await assert.rejects(
      () =>
        uploadReportFile({
          railwayUrl: `http://127.0.0.1:${port}`,
          uploadKey: "ocu_testkey",
          filePath: join(dir, "notes.txt"),
          filename: "notes.txt",
        }),
      /CSV or Excel/
    );
    await assert.rejects(
      () =>
        testUploadKey({
          railwayUrl: `http://127.0.0.1:${port}`,
          uploadKey: "",
        }),
      /Paste the upload key/
    );
  } finally {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test("assisted download fills Next Service Date Between on a local mock report", async (t) => {
  if (!(await playwrightAvailable())) {
    t.skip("Playwright is not installed");
    return;
  }
  const { server, received } = startMockPortal();
  const port = await listen(server);
  const dataDir = mkdtempSync(join(tmpdir(), "connector-browser-"));
  process.env.CONNECTOR_DATA_DIR = dataDir;
  process.env.CONNECTOR_HEADLESS = "1";
  process.env.CONNECTOR_PORTAL_URL = `http://127.0.0.1:${port}/analytics/saw.dll?PortalGo`;
  try {
    const file = await downloadNextServiceReport({ fromDate: "2026-12-01", toDate: "2026-12-31" });
    assert.equal(received.from, "01/12/2026");
    assert.equal(received.to, "31/12/2026");
    assert.equal(received.ok, "OK");
    const csv = readFileSync(file.path, "utf8");
    assert.match(csv, /MAT600000N1A00999/);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});
