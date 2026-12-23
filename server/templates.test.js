import test from "node:test";
import assert from "node:assert/strict";
import {
  BOOKING_CONFIRMATION_BODY,
  BOOKING_CONFIRMATION_TEMPLATE,
  BOOKING_TWO_HOUR_BODY,
  BOOKING_TWO_HOUR_TEMPLATE,
  confirmationTemplateVariables,
  dueTemplateName,
  dueTemplateVariables,
  fillTemplate,
  manualDueTemplateName,
  reminderSkipMessage,
  twoHourReminderAt,
} from "./templates.js";

test("due reminder steps use the exact Meta template names", () => {
  assert.equal(dueTemplateName(7), "service_due_7_day");
  assert.equal(dueTemplateName(3), "service_due_3_days");
  assert.equal(dueTemplateName(1), "service_due_1_day");
  assert.equal(dueTemplateName(0), "service_due_today");
  assert.equal(dueTemplateName(2), "");
  assert.equal(dueTemplateName(8), "");
  assert.equal(dueTemplateName(-1), "");
  assert.equal(manualDueTemplateName(-4), "service_due_today");
  assert.equal(manualDueTemplateName(0), "service_due_today");
  assert.match(reminderSkipMessage("no-matching-step", 6), /No reminder was sent/);
});

test("due template variables keep name, vehicle, due date, then booking link", () => {
  const variables = dueTemplateVariables({
    customer: { name: "Anita Sharma", model: "Nexon", registration: "MH12AB1001", chassis: "MAT1" },
    dueDate: "2026-12-28",
    bookingUrl: "https://example.test/book/abc",
  });
  assert.deepEqual(variables, ["Anita", "Nexon · MH12AB1001", "2026-12-28", "https://example.test/book/abc"]);
});

test("proposed booking templates do not start or end with a variable", () => {
  for (const body of [BOOKING_CONFIRMATION_BODY, BOOKING_TWO_HOUR_BODY]) {
    assert.equal(body.startsWith("{{"), false);
    assert.equal(body.endsWith("}}"), false);
    assert.match(body, /Akar Tata, Jaipur, Rajasthan$/);
  }
  assert.equal(BOOKING_CONFIRMATION_TEMPLATE, "booking_confirmed_jaipur");
  assert.notEqual(BOOKING_CONFIRMATION_TEMPLATE, "booking_confirmed");
  assert.equal(BOOKING_TWO_HOUR_TEMPLATE, "service_booking_2_hour");
  assert.equal(
    BOOKING_CONFIRMATION_BODY,
    "Hello {{1}}, your {{2}} service is booked for {{3}} at {{4}}. We will see you at the workshop. Akar Tata, Jaipur, Rajasthan"
  );
  assert.equal(BOOKING_CONFIRMATION_BODY.includes("Pune"), false);
});

test("booking confirmation variables keep first name, vehicle, date, then time", () => {
  const variables = confirmationTemplateVariables({
    customer: { name: "Anita Sharma", model: "Nexon", registration: "MH12AB1001", chassis: "MAT1" },
    date: "2026-12-23",
    time: "09:30",
  });
  assert.deepEqual(variables, ["Anita", "Nexon · MH12AB1001", "2026-12-23", "09:30"]);
  assert.equal(
    fillTemplate(BOOKING_CONFIRMATION_BODY, variables),
    "Hello Anita, your Nexon · MH12AB1001 service is booked for 2026-12-23 at 09:30. We will see you at the workshop. Akar Tata, Jaipur, Rajasthan"
  );
});

test("two-hour reminder is two hours before the selected slot", () => {
  const reminderAt = twoHourReminderAt("2026-12-22", "09:30");
  const slot = new Date("2026-12-22T09:30:00");
  assert.equal(reminderAt.getTime(), slot.getTime() - 2 * 60 * 60 * 1000);
  assert.equal(reminderAt.getHours(), 7);
  assert.equal(reminderAt.getMinutes(), 30);
});
