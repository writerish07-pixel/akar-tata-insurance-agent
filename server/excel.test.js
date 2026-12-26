import { crc32 } from "node:zlib";
import test from "node:test";
import assert from "node:assert/strict";
import { SAMPLE_XLSX_HEADERS, SAMPLE_XLSX_ROWS, sampleXlsxBuffer, vehiclesFromXlsx } from "./excel.js";

function zipStore(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  files.forEach(({ name, data }) => {
    const nameBuf = Buffer.from(name, "utf8");
    const payload = Buffer.from(data, "utf8");
    const crc = crc32(payload) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(payload.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const localFull = Buffer.concat([local, nameBuf, payload]);
    locals.push(localFull);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(payload.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([central, nameBuf]));
    offset += localFull.length;
  });
  const centralDir = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralDir, eocd]);
}

function insightsStyleXlsx() {
  const shared = [
    "Chassis No",
    "Registration No",
    "Customer Name",
    "Mobile No",
    "Model",
    "Warranty End Date",
    "Last Service Date",
    "Extended Warranty End Date",
    "Next Service Date",
    "MAT6EMPTYCELL0001",
    "KAVITA EXAMPLE",
    "9653996286",
    "Tiago (P) XTO",
    "MAT6EMPTYCELL0002",
    "RJ45CY5218",
    "AMARJEET EXAMPLE",
    "9001116845",
    "16-AUG-28",
  ];
  const sst = shared.map((value) => `<si><t>${value}</t></si>`).join("");
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c><c r="E1" t="s"><v>4</v></c><c r="F1" t="s"><v>5</v></c><c r="G1" t="s"><v>6</v></c><c r="H1" t="s"><v>7</v></c><c r="I1" t="s"><v>8</v></c></row>
<row r="2"><c r="A2" t="s"><v>9</v></c><c r="B2" s="1"/><c r="C2" t="s"><v>10</v></c><c r="D2" t="s"><v>11</v></c><c r="E2" t="s"><v>12</v></c><c r="F2" s="1"/><c r="G2" s="2"><v>45938</v></c><c r="H2" s="1"/><c r="I2" s="2"><v>46120</v></c></row>
<row r="3"><c r="A3" t="s"><v>13</v></c><c r="B3" t="s"><v>14</v></c><c r="C3" t="s"><v>15</v></c><c r="D3" t="s"><v>16</v></c><c r="E3" t="s"><v>12</v></c><c r="F3" s="1"/><c r="G3" s="2"><v>46122</v></c><c r="H3" t="s"><v>17</v></c><c r="I3" s="2"><v>46305</v></c></row>
</sheetData></worksheet>`;
  return zipStore([
    { name: "[Content_Types].xml", data: "<Types></Types>" },
    { name: "xl/workbook.xml", data: "<workbook></workbook>" },
    { name: "xl/sharedStrings.xml", data: `<sst>${sst}</sst>` },
    { name: "xl/worksheets/sheet1.xml", data: sheet },
  ]);
}

test("sample Excel uses importer columns and fake example rows", async () => {
  const buffer = sampleXlsxBuffer();
  assert.equal(buffer[0], 0x50);
  assert.equal(buffer[1], 0x4b);
  const { vehicles, skipped } = await vehiclesFromXlsx(buffer);
  assert.equal(skipped, 0);
  assert.equal(vehicles.length, SAMPLE_XLSX_ROWS.length);
  assert.deepEqual(
    vehicles.map((row) => row.chassis),
    SAMPLE_XLSX_ROWS.map((row) => row[0])
  );
  assert.equal(vehicles[0].name, "Sample Customer One");
  assert.equal(vehicles[0].nextService, "2026-12-28");
  assert.ok(SAMPLE_XLSX_HEADERS.includes("Chassis No"));
  assert.ok(SAMPLE_XLSX_HEADERS.includes("Next Service Date"));
  SAMPLE_XLSX_ROWS.forEach((row) => {
    assert.match(row[0], /^MAT6XLSXSAMPLE/);
    assert.match(row[2], /^Sample Customer /);
  });
});

test("Insights Excel keeps names and Excel serial service dates across empty cells", async () => {
  const { vehicles, skipped } = await vehiclesFromXlsx(insightsStyleXlsx());
  assert.equal(skipped, 0);
  assert.equal(vehicles.length, 2);
  assert.equal(vehicles[0].chassis, "MAT6EMPTYCELL0001");
  assert.equal(vehicles[0].registration, "");
  assert.equal(vehicles[0].name, "KAVITA EXAMPLE");
  assert.equal(vehicles[0].mobile, "9653996286");
  assert.equal(vehicles[0].model, "Tiago (P) XTO");
  assert.equal(vehicles[0].warrantyEnd, "");
  assert.equal(vehicles[0].lastService, "2025-10-08");
  assert.equal(vehicles[0].extendedEnd, "");
  assert.equal(vehicles[0].nextService, "2026-04-08");
  assert.equal(vehicles[1].name, "AMARJEET EXAMPLE");
  assert.equal(vehicles[1].lastService, "2026-04-10");
  assert.equal(vehicles[1].extendedEnd, "2028-08-16");
  assert.equal(vehicles[1].nextService, "2026-10-10");
});
