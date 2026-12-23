import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { addDaysIso, todayIso } from "./csv.js";
import { twoHourReminderAt } from "./templates.js";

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

function csvFor(rows) {
  const header =
    "Chassis No,Registration No,Customer Name,Mobile No,Model,Warranty End Date,Last Service Date,Next Service Date";
  return [header, ...rows].join("\n");
}

test("due templates match Meta names, booking stops later reminders, and the 2-hour follow-up is scheduled", async () => {
  const dbDir = mkdtempSync(join(tmpdir(), "followup-test-"));
  const port = await freePort();
  const child = spawn(process.execPath, ["--experimental-sqlite", "server/index.js"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_PATH: join(dbDir, "test.sqlite"),
      ADMIN_USER_ID: "desk-admin",
      ADMIN_PASSWORD: "local-test-pass",
      JWT_SECRET: "followup-test-secret",
      BOTSPACE_API_KEY: "",
      BOTSPACE_CHANNEL_ID: "",
      WHATSAPP_TOKEN: "",
      WHATSAPP_PHONE_NUMBER_ID: "",
      FOLLOWUP_TICK_MS: "600000",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const base = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(base);
    const login = await json(base, "/api/login", {
      method: "POST",
      body: { userId: "desk-admin", password: "local-test-pass" },
    });
    assert.equal(login.response.status, 200);
    const adminToken = login.data.token;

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

    const today = todayIso();
    const csv = csvFor([
      `MATDUE7,MH12DU0007,Seven Day,9876500107,Nexon,2028-01-01,2026-01-01,${addDaysIso(today, 7)}`,
      `MATDUE3,MH12DU0003,Three Day,9876500103,Punch,2028-01-01,2026-01-01,${addDaysIso(today, 3)}`,
      `MATDUE1,MH12DU0001,One Day,9876500101,Tiago,2028-01-01,2026-01-01,${addDaysIso(today, 1)}`,
      `MATDUE0,MH12DU0000,Due Today,9876500100,Altroz,2028-01-01,2026-01-01,${today}`,
    ]);
    const imported = await fetch(`${base}/api/import/csv`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "text/csv",
      },
      body: csv,
    });
    assert.equal(imported.status, 200);

    const dashboard = await json(base, "/api/dashboard?filter=all", { token: adminToken });
    const byChassis = Object.fromEntries(dashboard.data.customers.map((row) => [row.chassis, row]));
    const expected = {
      MATDUE7: "service_due_7_day",
      MATDUE3: "service_due_3_days",
      MATDUE1: "service_due_1_day",
      MATDUE0: "service_due_today",
    };

    for (const [chassis, templateName] of Object.entries(expected)) {
      const customer = byChassis[chassis];
      assert.ok(customer, chassis);
      const preview = await json(base, `/api/customers/${customer.id}/preview`, { token: adminToken });
      assert.equal(preview.data.templateName, templateName);
      const reminded = await json(base, `/api/customers/${customer.id}/remind`, {
        method: "POST",
        token: adminToken,
      });
      assert.equal(reminded.response.status, 200);
      assert.equal(reminded.data.result.templateName, templateName);
      assert.equal(reminded.data.result.status, "recorded");
      const thread = await json(base, `/api/threads/${customer.id}`, { token: staffToken });
      assert.equal(thread.data.messages.at(-1).templateName, templateName);
    }

    const bookedCustomer = byChassis.MATDUE7;
    const preview = await json(base, `/api/customers/${bookedCustomer.id}/preview`, { token: adminToken });
    const slots = await json(base, `/api/book/${preview.data.token}`);
    const date = slots.data.slots.days[0];
    const time = slots.data.slots.times[0];
    const booked = await json(base, `/api/book/${preview.data.token}`, {
      method: "POST",
      body: { date, time },
    });
    assert.equal(booked.response.status, 200);
    assert.equal(booked.data.confirmation.sent, false);
    assert.equal(booked.data.confirmation.templateName, "booking_confirmed_jaipur");
    const expectedReminderAt = twoHourReminderAt(date, time).toISOString();
    assert.equal(booked.data.followUpReminderAt, expectedReminderAt);

    const afterBook = await json(base, `/api/threads/${bookedCustomer.id}`, { token: staffToken });
    assert.equal(afterBook.data.messages.some((message) => message.templateName === "booking_confirmed_jaipur"), false);
    assert.equal(afterBook.data.messages.some((message) => message.templateName === "service_booking_confirmed"), false);
    assert.equal(afterBook.data.customer.booking.followUpReminderAt, expectedReminderAt);

    const laterDue = await json(base, `/api/customers/${bookedCustomer.id}/remind`, {
      method: "POST",
      token: adminToken,
    });
    assert.equal(laterDue.data.result.skipped, true);
    assert.equal(laterDue.data.result.reason, "booked");

    const dueTodayBeforeFollowUp = await json(base, `/api/threads/${byChassis.MATDUE0.id}`, { token: staffToken });
    const dueTodayCount = dueTodayBeforeFollowUp.data.messages.filter(
      (message) => message.templateName === "service_due_today"
    ).length;

    await json(base, "/api/dev/run-followups", {
      method: "POST",
      token: adminToken,
      body: { now: expectedReminderAt },
    });

    const afterFollowUp = await json(base, `/api/threads/${bookedCustomer.id}`, { token: staffToken });
    const dueAfterBook = afterFollowUp.data.messages.filter((message) =>
      ["service_due_7_day", "service_due_3_days", "service_due_1_day", "service_due_today"].includes(message.templateName)
    );
    assert.equal(dueAfterBook.length, 1);
    assert.equal(dueAfterBook[0].templateName, "service_due_7_day");
    const twoHour = afterFollowUp.data.messages.find((message) => message.templateName === "service_booking_2_hour");
    assert.ok(twoHour, "2-hour reminder should be recorded");
    assert.match(twoHour.body, new RegExp(time));
    assert.equal(afterFollowUp.data.customer.booking.followUpSentAt !== "", true);

    const dueTodayAfter = await json(base, `/api/threads/${byChassis.MATDUE0.id}`, { token: staffToken });
    assert.equal(
      dueTodayAfter.data.messages.filter((message) => message.templateName === "service_due_today").length,
      dueTodayCount
    );

    const followDb = new DatabaseSync(join(dbDir, "test.sqlite"));
    const contactToken = followDb.prepare("SELECT contact_token FROM bookings WHERE customer_id = ? ORDER BY id DESC LIMIT 1").get(bookedCustomer.id).contact_token;
    followDb.close();
    const called = await json(base, `/api/staff/contact/${contactToken}`, {
      method: "POST",
      body: { mark: "contacted" },
    });
    assert.equal(called.response.status, 200);
    const confirmed = await json(base, `/api/customers/${bookedCustomer.id}/confirm-booking`, {
      method: "POST",
      token: staffToken,
    });
    assert.equal(confirmed.response.status, 200);
    assert.equal(confirmed.data.booking.status, "confirmed");
    assert.equal(confirmed.data.templateName, "booking_confirmed_jaipur");
    const afterConfirm = await json(base, `/api/threads/${bookedCustomer.id}`, { token: staffToken });
    assert.equal(afterConfirm.data.messages.filter((message) => message.templateName === "booking_confirmed_jaipur").length, 1);
    const arrived = await json(base, `/api/customers/${bookedCustomer.id}/arrival`, {
      method: "POST",
      token: staffToken,
      body: { arrival: "arrived" },
    });
    assert.equal(arrived.response.status, 200);
    assert.equal(arrived.data.booking.arrival, "arrived");
  } finally {
    child.kill("SIGTERM");
  }
});
