import test from "node:test";
import assert from "node:assert/strict";
import { SAMPLE_XLSX_HEADERS, SAMPLE_XLSX_ROWS, sampleXlsxBuffer, vehiclesFromXlsx } from "./excel.js";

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
