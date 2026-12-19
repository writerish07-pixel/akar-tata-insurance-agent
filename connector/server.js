import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { clearUploadKey, loadConfig, publicConfig, saveConfig } from "./config.js";
import { downloadNextServiceReport, playwrightAvailable } from "./insights-browser.js";
import { CONNECTOR_PORT, DEFAULT_RAILWAY_URL, PORTAL_URL, REPORT_PATH, dataDir, downloadsDir } from "./paths.js";
import { testUploadKey, uploadReportBuffer, uploadReportFile } from "./upload.js";

const root = resolve(fileURLToPath(new URL(".", import.meta.url)));
const publicDir = join(root, "public");
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
};

let lastFile = null;
let lastStatus = "Ready. Sign in to Insights yourself. This connector never asks for a Tata password.";

function send(res, status, body, headers = {}) {
  const payload = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": typeof body === "string" || Buffer.isBuffer(body) ? "text/plain; charset=utf-8" : "application/json; charset=utf-8",
    ...headers,
  });
  res.end(payload);
}

function readBodyBuffer(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 8_000_000) {
        reject(new Error("File is too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolveBody(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function parseJson(buffer) {
  const text = buffer.toString("utf8");
  return text ? JSON.parse(text) : {};
}

function openInDefaultBrowser(url) {
  if (process.platform === "win32") {
    spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" }).unref();
    return;
  }
  if (process.platform === "darwin") {
    spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    return;
  }
  spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
}

function serveStatic(res, pathname) {
  const file = resolve(publicDir, `.${pathname === "/" ? "/index.html" : pathname}`);
  if (!file.startsWith(publicDir) || !existsSync(file)) {
    send(res, 404, "Not found");
    return;
  }
  send(res, 200, readFileSync(file), { "Content-Type": MIME[extname(file)] || "application/octet-stream" });
}

async function handleLocal(req, res, url) {
  if (req.method === "GET" && url.pathname === "/local/state") {
    send(res, 200, {
      config: publicConfig(),
      portalUrl: PORTAL_URL,
      reportPath: REPORT_PATH,
      defaultRailwayUrl: DEFAULT_RAILWAY_URL,
      playwright: await playwrightAvailable(),
      lastFile: lastFile ? { filename: lastFile.filename } : null,
      status: lastStatus,
    });
    return;
  }

  if (req.method === "POST" && url.pathname === "/local/config") {
    const body = parseJson(await readBodyBuffer(req));
    const config = saveConfig(body);
    lastStatus = "Settings saved on this PC. The upload key stays in the local connector folder.";
    send(res, 200, { config, status: lastStatus });
    return;
  }

  if (req.method === "POST" && url.pathname === "/local/clear-key") {
    send(res, 200, { config: clearUploadKey(), status: "Upload key removed from this PC." });
    return;
  }

  if (req.method === "POST" && url.pathname === "/local/test-key") {
    const body = parseJson(await readBodyBuffer(req));
    if (body.railwayUrl != null || body.uploadKey != null) saveConfig(body);
    const config = loadConfig();
    lastStatus = "Checking upload key...";
    const result = await testUploadKey(config);
    lastStatus = `Upload key accepted for ${result.userId}.`;
    send(res, 200, { ok: true, userId: result.userId, status: lastStatus });
    return;
  }

  if (req.method === "POST" && url.pathname === "/local/open-insights") {
    openInDefaultBrowser(PORTAL_URL);
    lastStatus =
      "Insights opened in your usual browser. Sign in yourself, open PCBU Service > Service Marketing > Next Service Type Report, fill Next Service Date Between, and download CSV or Excel.";
    send(res, 200, { ok: true, status: lastStatus });
    return;
  }

  if (req.method === "POST" && url.pathname === "/local/download") {
    const body = parseJson(await readBodyBuffer(req));
    const config = saveConfig({ fromDate: body.fromDate, toDate: body.toDate });
    lastStatus = "Trying to download Next Service Type Report in the connector browser. Sign in there if Insights asks.";
    const file = await downloadNextServiceReport({
      fromDate: body.fromDate || config.fromDate,
      toDate: body.toDate || config.toDate,
    });
    lastFile = file;
    lastStatus = `Downloaded ${file.filename}. Upload it to the service desk.`;
    send(res, 200, { ok: true, file: { filename: file.filename }, status: lastStatus });
    return;
  }

  if (req.method === "POST" && url.pathname === "/local/choose-file") {
    const filename = String(req.headers["x-filename"] || "report.csv");
    const buffer = await readBodyBuffer(req);
    mkdirSync(downloadsDir(), { recursive: true });
    const path = join(downloadsDir(), filename.replace(/[^\w.\-]+/g, "_"));
    writeFileSync(path, buffer);
    lastFile = { path, filename };
    lastStatus = `Ready to upload ${filename}.`;
    send(res, 200, { ok: true, file: { filename }, status: lastStatus });
    return;
  }

  if (req.method === "POST" && url.pathname === "/local/upload") {
    const config = loadConfig();
    let result;
    if (lastFile && existsSync(lastFile.path)) {
      result = await uploadReportFile({
        railwayUrl: config.railwayUrl,
        uploadKey: config.uploadKey,
        filePath: lastFile.path,
        filename: lastFile.filename,
      });
    } else {
      const filename = String(req.headers["x-filename"] || "");
      const buffer = await readBodyBuffer(req);
      if (!filename || !buffer.length) throw new Error("Download the report or choose the CSV or Excel file first.");
      mkdirSync(dataDir(), { recursive: true });
      result = await uploadReportBuffer({
        railwayUrl: config.railwayUrl,
        uploadKey: config.uploadKey,
        buffer,
        filename,
      });
    }
    lastStatus = `Uploaded ${result.imported} customers to the service desk.`;
    send(res, 200, { ...result, status: lastStatus });
    return;
  }

  send(res, 404, { error: "Not found" });
}

mkdirSync(dataDir(), { recursive: true });

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://127.0.0.1:${CONNECTOR_PORT}`);
    if (url.pathname.startsWith("/local/")) {
      await handleLocal(req, res, url);
      return;
    }
    serveStatic(res, url.pathname);
  } catch (error) {
    lastStatus = error.message || "Request failed";
    send(res, 400, { error: lastStatus });
  }
});

server.listen(CONNECTOR_PORT, "127.0.0.1", () => {
  const localUrl = `http://127.0.0.1:${CONNECTOR_PORT}`;
  console.log(`Office connector listening on ${localUrl}`);
  if (process.env.CONNECTOR_OPEN !== "0") openInDefaultBrowser(localUrl);
});
