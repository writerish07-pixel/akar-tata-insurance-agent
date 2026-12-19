import { readFileSync } from "node:fs";
import { basename, extname } from "node:path";

function contentTypeFor(filename) {
  const name = String(filename || "").toLowerCase();
  if (name.endsWith(".xlsx")) return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  return "text/csv";
}

export function assertUploadFile(filename) {
  const ext = extname(String(filename || "")).toLowerCase();
  if (ext !== ".csv" && ext !== ".xlsx") {
    throw new Error("Choose a CSV or Excel .xlsx file from Next Service Type Report.");
  }
}

export async function testUploadKey({ railwayUrl, uploadKey }) {
  if (!railwayUrl) throw new Error("Enter the Railway app URL.");
  if (!uploadKey) throw new Error("Paste the upload key created by the admin.");
  let response;
  try {
    response = await fetch(`${railwayUrl.replace(/\/$/, "")}/api/connector/status`, {
      headers: { Authorization: `Bearer ${uploadKey}` },
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    const timedOut = error && (error.name === "TimeoutError" || error.name === "AbortError");
    throw new Error(
      timedOut
        ? "The service desk did not respond. Check the Railway app URL."
        : `Could not reach the service desk (${error.message || "network error"}).`
    );
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Upload key check failed (${response.status}).`);
  return data;
}

export async function uploadReportFile({ railwayUrl, uploadKey, filePath, filename }) {
  if (!railwayUrl) throw new Error("Enter the Railway app URL.");
  if (!uploadKey) throw new Error("Paste the upload key created by the admin.");
  const name = filename || basename(filePath);
  assertUploadFile(name);
  const body = readFileSync(filePath);
  const response = await fetch(`${railwayUrl.replace(/\/$/, "")}/api/connector/upload`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${uploadKey}`,
      "Content-Type": contentTypeFor(name),
      "X-Filename": name,
    },
    body,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Upload failed (${response.status}).`);
  return data;
}

export async function uploadReportBuffer({ railwayUrl, uploadKey, buffer, filename }) {
  if (!railwayUrl) throw new Error("Enter the Railway app URL.");
  if (!uploadKey) throw new Error("Paste the upload key created by the admin.");
  assertUploadFile(filename);
  const response = await fetch(`${railwayUrl.replace(/\/$/, "")}/api/connector/upload`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${uploadKey}`,
      "Content-Type": contentTypeFor(filename),
      "X-Filename": filename,
    },
    body: buffer,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Upload failed (${response.status}).`);
  return data;
}
