import { inflateRawSync } from "node:zlib";
import { vehiclesFromRows } from "./csv.js";

function decodeXml(value) {
  return String(value || "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function colIndex(cellRef) {
  const letters = String(cellRef || "").replace(/[^A-Z]/gi, "").toUpperCase();
  let index = 0;
  for (const ch of letters) index = index * 26 + (ch.charCodeAt(0) - 64);
  return index - 1;
}

function findEocd(buffer) {
  const min = Math.max(0, buffer.length - 22 - 65535);
  for (let i = buffer.length - 22; i >= min; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) return i;
  }
  return -1;
}

function unzip(buffer) {
  const eocd = findEocd(buffer);
  if (eocd < 0) throw new Error("Excel file could not be read.");
  const entries = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const files = {};
  for (let i = 0; i < entries; i += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error("Excel file could not be read.");
    const method = buffer.readUInt16LE(offset + 10);
    const compressed = buffer.readUInt32LE(offset + 20);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLen).toString("utf8");
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + localNameLen + localExtraLen;
    const payload = buffer.subarray(start, start + compressed);
    let content;
    if (method === 0) content = payload;
    else if (method === 8) content = inflateRawSync(payload);
    else throw new Error("Excel file uses an unsupported compression method.");
    files[name] = content.toString("utf8");
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

function parseSharedStrings(xml) {
  if (!xml) return [];
  return [...xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((match) =>
    decodeXml([...match[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((part) => part[1]).join(""))
  );
}

function parseSheet(xml, shared) {
  const rows = [];
  for (const rowMatch of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row = [];
    for (const cellMatch of rowMatch[1].matchAll(/<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cellMatch[1];
      const body = cellMatch[2] || "";
      const ref = (attrs.match(/\br="([^"]+)"/) || [])[1] || "";
      const type = (attrs.match(/\bt="([^"]+)"/) || [])[1] || "";
      const index = Math.max(0, colIndex(ref));
      let value = "";
      if (type === "inlineStr") {
        value = decodeXml([...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((part) => part[1]).join(""));
      } else {
        const raw = ((body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/) || [])[1] || "").trim();
        value = type === "s" ? shared[Number(raw)] || "" : decodeXml(raw);
      }
      row[index] = value;
    }
    if (row.some((cell) => String(cell || "").trim() !== "")) {
      rows.push([...row].map((cell) => String(cell || "").trim()));
    }
  }
  return rows;
}

export async function vehiclesFromXlsx(buffer) {
  const files = unzip(buffer);
  const sheetName =
    Object.keys(files).find((name) => /^xl\/worksheets\/sheet1\.xml$/i.test(name)) ||
    Object.keys(files).find((name) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name));
  if (!sheetName) throw new Error("Excel file has no worksheet.");
  const shared = parseSharedStrings(files["xl/sharedStrings.xml"] || files["xl/SharedStrings.xml"]);
  const rows = parseSheet(files[sheetName], shared);
  return vehiclesFromRows(rows, "Excel");
}

export function looksLikeXlsx(buffer, filename = "", contentType = "") {
  const name = String(filename || "").toLowerCase();
  const type = String(contentType || "").toLowerCase();
  if (name.endsWith(".xlsx") || type.includes("spreadsheetml") || type.includes("excel")) return true;
  return Buffer.isBuffer(buffer) && buffer.length >= 2 && buffer[0] === 0x50 && buffer[1] === 0x4b;
}
