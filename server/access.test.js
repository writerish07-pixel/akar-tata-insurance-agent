import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import { freePort } from "./free-port.js";

const root = fileURLToPath(new URL("..", import.meta.url));

function waitFor(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHealth(base, tries = 40) {
  for (let i = 0; i < tries; i += 1) {
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) return;
    } catch {
      // Server is still starting.
    }
    await waitFor(100);
  }
  throw new Error("Service desk did not start");
}

async function json(base, path, { method = "GET", token, body } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body == null ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

test("CRM staff cannot open admin settings and admin can use the CRM screens", async () => {
  const dbDir = mkdtempSync(join(tmpdir(), "access-test-"));
  const port = await freePort();
  const child = spawn(process.execPath, ["--experimental-sqlite", "server/index.js"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_PATH: join(dbDir, "test.sqlite"),
      ADMIN_USER_ID: "desk-admin",
      ADMIN_PASSWORD: "local-test-pass",
      JWT_SECRET: "access-test-secret",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const base = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(base);

    const adminLogin = await json(base, "/api/login", {
      method: "POST",
      body: { userId: "desk-admin", password: "local-test-pass" },
    });
    const adminToken = adminLogin.data.token;

    await json(base, "/api/users", {
      method: "POST",
      token: adminToken,
      body: { userId: "crm-staff", password: "staff-pass" },
    });
    const staffLogin = await json(base, "/api/login", {
      method: "POST",
      body: { userId: "crm-staff", password: "staff-pass" },
    });
    const staffToken = staffLogin.data.token;

    const staffDashboard = await json(base, "/api/dashboard", { token: staffToken });
    assert.equal(staffDashboard.response.status, 403);
    const staffReports = await json(base, "/api/reports", { token: staffToken });
    assert.equal(staffReports.response.status, 403);
    const staffCreStats = await json(base, "/api/cre-stats?days=7", { token: staffToken });
    assert.equal(staffCreStats.response.status, 200);
    assert.ok(Array.isArray(staffCreStats.data.cre));
    assert.ok(Array.isArray(staffCreStats.data.creLeads));
    const adminCreStats = await json(base, "/api/cre-stats?days=7", { token: adminToken });
    assert.equal(adminCreStats.response.status, 200);

    const staffSettings = await json(base, "/api/settings", {
      method: "PATCH",
      token: staffToken,
      body: { dealership: "Should not save" },
    });
    assert.equal(staffSettings.response.status, 403);

    const staffUsers = await json(base, "/api/users", { token: staffToken });
    assert.equal(staffUsers.response.status, 403);

    const staffTeamList = await json(base, "/api/team-numbers", { token: staffToken });
    assert.equal(staffTeamList.response.status, 403);
    const staffTeamSave = await json(base, "/api/team-numbers", {
      method: "POST",
      token: staffToken,
      body: { name: "Should not save", mobile: "9000000199" },
    });
    assert.equal(staffTeamSave.response.status, 403);

    const staffImport = await json(base, "/api/import/sample", { method: "POST", token: staffToken });
    assert.equal(staffImport.response.status, 403);

    const staffSample = await fetch(`${base}/api/import/sample.xlsx`, {
      headers: { Authorization: `Bearer ${staffToken}` },
    });
    assert.equal(staffSample.status, 200);
    assert.match(String(staffSample.headers.get("content-disposition") || ""), /insights-sample\.xlsx/);

    const staffCampaign = await json(base, "/api/campaigns", {
      method: "POST",
      token: staffToken,
      body: { name: "Staff campaign", audience: "due" },
    });
    assert.equal(staffCampaign.response.status, 200);

    const staffCreate = await json(base, "/api/users", {
      method: "POST",
      token: staffToken,
      body: { userId: "blocked-user", password: "staff-pass", role: "admin" },
    });
    assert.equal(staffCreate.response.status, 403);

    const staffCrm = await json(base, "/api/crm", { token: staffToken });
    assert.equal(staffCrm.response.status, 200);
    assert.equal(staffCrm.data.user.role, "user");
    assert.equal(staffCrm.data.settings, undefined);
    assert.ok(Array.isArray(staffCrm.data.bookings));
    assert.ok(Array.isArray(staffCrm.data.customers));

    const staffThreads = await json(base, "/api/threads", { token: staffToken });
    assert.equal(staffThreads.response.status, 200);

    const adminCrm = await json(base, "/api/crm", { token: adminToken });
    assert.equal(adminCrm.response.status, 200);
    assert.ok(Array.isArray(adminCrm.data.dueCustomers));

    const adminThreads = await json(base, "/api/threads", { token: adminToken });
    assert.equal(adminThreads.response.status, 200);

    const adminDashboard = await json(base, "/api/dashboard", { token: adminToken });
    assert.equal(adminDashboard.response.status, 200);
    assert.ok(adminDashboard.data.settings);
  } finally {
    child.kill("SIGTERM");
  }
});

test("admin can create roles, protect the last admin, and import the sample Excel", async () => {
  const dbDir = mkdtempSync(join(tmpdir(), "roles-test-"));
  const port = await freePort();
  const child = spawn(process.execPath, ["--experimental-sqlite", "server/index.js"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_PATH: join(dbDir, "test.sqlite"),
      ADMIN_USER_ID: "desk-admin",
      ADMIN_PASSWORD: "local-test-pass",
      JWT_SECRET: "roles-test-secret",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const base = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(base);

    const adminLogin = await json(base, "/api/login", {
      method: "POST",
      body: { userId: "desk-admin", password: "local-test-pass" },
    });
    const adminToken = adminLogin.data.token;
    const listed = await json(base, "/api/users", { token: adminToken });
    const bootstrapAdmin = listed.data.users.find((row) => row.userId === "desk-admin");
    assert.equal(bootstrapAdmin.role, "admin");

    const createdAdmin = await json(base, "/api/users", {
      method: "POST",
      token: adminToken,
      body: { userId: "desk-admin-2", password: "admin-pass", role: "admin" },
    });
    assert.equal(createdAdmin.response.status, 200);
    assert.equal(createdAdmin.data.user.role, "admin");

    const createdStaff = await json(base, "/api/users", {
      method: "POST",
      token: adminToken,
      body: { userId: "crm-staff-2", password: "staff-pass", role: "user" },
    });
    assert.equal(createdStaff.response.status, 200);
    assert.equal(createdStaff.data.user.role, "user");

    const secondAdminLogin = await json(base, "/api/login", {
      method: "POST",
      body: { userId: "desk-admin-2", password: "admin-pass" },
    });
    assert.equal(secondAdminLogin.response.status, 200);
    assert.equal(secondAdminLogin.data.user.role, "admin");
    const secondAdminToken = secondAdminLogin.data.token;
    const secondDashboard = await json(base, "/api/dashboard", { token: secondAdminToken });
    assert.equal(secondDashboard.response.status, 200);
    const secondUsers = await json(base, "/api/users", { token: secondAdminToken });
    assert.equal(secondUsers.response.status, 200);

    const staffLogin = await json(base, "/api/login", {
      method: "POST",
      body: { userId: "crm-staff-2", password: "staff-pass" },
    });
    const staffToken = staffLogin.data.token;
    const staffCrm = await json(base, "/api/crm", { token: staffToken });
    assert.equal(staffCrm.response.status, 200);
    const staffRoleChange = await json(base, `/api/users/${createdAdmin.data.user.id}`, {
      method: "PATCH",
      token: staffToken,
      body: { role: "user" },
    });
    assert.equal(staffRoleChange.response.status, 403);

    const demoteBootstrap = await json(base, `/api/users/${bootstrapAdmin.id}`, {
      method: "PATCH",
      token: adminToken,
      body: { role: "user" },
    });
    assert.equal(demoteBootstrap.response.status, 200);
    assert.equal(demoteBootstrap.data.user.role, "user");

    const lastAdminDisable = await json(base, `/api/users/${createdAdmin.data.user.id}`, {
      method: "PATCH",
      token: secondAdminToken,
      body: { active: false },
    });
    assert.equal(lastAdminDisable.response.status, 400);

    const lastAdminDemote = await json(base, `/api/users/${createdAdmin.data.user.id}`, {
      method: "PATCH",
      token: secondAdminToken,
      body: { role: "user" },
    });
    assert.equal(lastAdminDemote.response.status, 400);

    const lastAdminDelete = await json(base, `/api/users/${createdAdmin.data.user.id}`, {
      method: "DELETE",
      token: secondAdminToken,
    });
    assert.equal(lastAdminDelete.response.status, 400);

    const sampleResponse = await fetch(`${base}/api/import/sample.xlsx`, {
      headers: { Authorization: `Bearer ${secondAdminToken}` },
    });
    assert.equal(sampleResponse.status, 200);
    assert.match(String(sampleResponse.headers.get("content-disposition") || ""), /insights-sample\.xlsx/);
    const sampleBuffer = Buffer.from(await sampleResponse.arrayBuffer());
    const uploaded = await fetch(`${base}/api/import/file`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secondAdminToken}`,
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "X-Filename": "insights-sample.xlsx",
      },
      body: sampleBuffer,
    });
    const uploadedData = await uploaded.json();
    assert.equal(uploaded.status, 200);
    assert.equal(uploadedData.source, "xlsx");
    assert.equal(uploadedData.imported, 3);

    const afterExcel = await json(base, "/api/dashboard?filter=all", { token: secondAdminToken });
    assert.equal(
      afterExcel.data.customers.some((row) => row.chassis === "MAT6XLSXSAMPLE0001" && row.name === "Sample Customer One"),
      true
    );

    const csvBody = "Chassis No,Registration No,Customer Name,Mobile No,Model,Warranty End Date,Last Service Date\nMAT6CSVCHECK0001,MH12ZZ0001,Csv Check Customer,9000000099,Nexon,2027-01-01,2026-06-01\n";
    const csvUpload = await fetch(`${base}/api/import/file`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secondAdminToken}`,
        "Content-Type": "text/csv",
        "X-Filename": "check.csv",
      },
      body: csvBody,
    });
    const csvData = await csvUpload.json();
    assert.equal(csvUpload.status, 200);
    assert.equal(csvData.source, "csv");
    assert.equal(csvData.imported, 1);
  } finally {
    child.kill("SIGTERM");
  }
});

test("CRM staff can upload Excel and download the sample for the workshop list", async () => {
  const dbDir = mkdtempSync(join(tmpdir(), "crm-upload-test-"));
  const port = await freePort();
  const child = spawn(process.execPath, ["--experimental-sqlite", "server/index.js"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_PATH: join(dbDir, "test.sqlite"),
      ADMIN_USER_ID: "desk-admin",
      ADMIN_PASSWORD: "local-test-pass",
      JWT_SECRET: "crm-upload-test-secret",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const base = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(base);

    const adminLogin = await json(base, "/api/login", {
      method: "POST",
      body: { userId: "desk-admin", password: "local-test-pass" },
    });
    const adminToken = adminLogin.data.token;

    await json(base, "/api/users", {
      method: "POST",
      token: adminToken,
      body: { userId: "crm-staff", password: "staff-pass", role: "user" },
    });
    const staffLogin = await json(base, "/api/login", {
      method: "POST",
      body: { userId: "crm-staff", password: "staff-pass" },
    });
    const staffToken = staffLogin.data.token;

    const sampleResponse = await fetch(`${base}/api/import/sample.xlsx`, {
      headers: { Authorization: `Bearer ${staffToken}` },
    });
    assert.equal(sampleResponse.status, 200);
    const sampleBuffer = Buffer.from(await sampleResponse.arrayBuffer());
    const uploaded = await fetch(`${base}/api/import/file`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${staffToken}`,
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "X-Filename": "insights-sample.xlsx",
      },
      body: sampleBuffer,
    });
    const uploadedData = await uploaded.json();
    assert.equal(uploaded.status, 200);
    assert.equal(uploadedData.source, "xlsx");
    assert.equal(uploadedData.imported, 3);

    const staffCrm = await json(base, "/api/crm", { token: staffToken });
    assert.equal(staffCrm.response.status, 200);
    assert.equal(
      staffCrm.data.customers.some((row) => row.chassis === "MAT6XLSXSAMPLE0001" && row.name === "Sample Customer One"),
      true
    );

    const adminDashboard = await json(base, "/api/dashboard?filter=all", { token: adminToken });
    assert.equal(
      adminDashboard.data.customers.some((row) => row.chassis === "MAT6XLSXSAMPLE0001" && row.name === "Sample Customer One"),
      true
    );

    const failed = await fetch(`${base}/api/import/file`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${staffToken}`,
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "X-Filename": "broken.xlsx",
      },
      body: "not-an-excel-file",
    });
    const failedData = await failed.json();
    assert.equal(failed.status, 400);
    assert.match(String(failedData.error || ""), /Excel file could not be read|headers were not recognised|needs a header row/i);

    const staffSettings = await json(base, "/api/settings", {
      method: "PATCH",
      token: staffToken,
      body: { dealership: "Should not save" },
    });
    assert.equal(staffSettings.response.status, 403);

    const staffSampleLoad = await json(base, "/api/import/sample", { method: "POST", token: staffToken });
    assert.equal(staffSampleLoad.response.status, 403);
  } finally {
    child.kill("SIGTERM");
  }
});
