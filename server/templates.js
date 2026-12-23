export const DUE_TEMPLATE_BY_DAYS = {
  7: "service_due_7_day",
  3: "service_due_3_days",
  1: "service_due_1_day",
  0: "service_due_today",
};

export const BOOKING_CONFIRMATION_TEMPLATE = "booking_confirmed_jaipur";
export const BOOKING_TWO_HOUR_TEMPLATE = "service_booking_2_hour";

export const BOOKING_CONFIRMATION_BODY =
  "Hello {{1}}, your {{2}} service is booked for {{3}} at {{4}}. We will see you at the workshop. Akar Tata, Jaipur, Rajasthan";

export const BOOKING_TWO_HOUR_BODY =
  "Hello {{1}}, your {{2}} service is today at {{3}}. Please arrive a few minutes early. Akar Tata, Jaipur, Rajasthan";

export function dueTemplateName(daysUntilDue) {
  if (daysUntilDue == null) return "";
  return DUE_TEMPLATE_BY_DAYS[daysUntilDue] || "";
}

// The day after a step. Used when the app was off, or sending failed, on the exact day.
export function missedTemplateName(daysUntilDue) {
  return daysUntilDue == null ? "" : dueTemplateName(daysUntilDue + 1);
}

// dueSoon and overdue are optional approved template names saved in Settings.
export function manualDueTemplateName(daysUntilDue, { dueSoon = "", overdue = "" } = {}) {
  if (daysUntilDue == null) return "";
  if (daysUntilDue < 0) return overdue || "service_due_today";
  return dueTemplateName(daysUntilDue) || dueSoon;
}

export function reminderSkipMessage(reason, daysUntilDue) {
  if (reason === "booked") return "Follow-up stopped after booking. No reminder was sent.";
  if (reason === "already-sent") return "This due template was already sent for this service date.";
  if (reason === "opted-out") return "This customer asked not to get WhatsApp messages. Call them instead.";
  if (reason === "wrong-number") return "This number was marked wrong. Correct it before sending.";
  if (reason === "sample") return "This is a sample customer. No real WhatsApp was sent.";
  if (reason === "sent-today") return "This customer already got a reminder today.";
  if (reason === "sending") return "A reminder to this customer is already being sent.";
  if (reason === "recently-sent") return "This customer got a reminder in the last 3 days.";
  if (reason === "retry-later") return "The last try failed. The app will try again later.";
  if (reason === "no-mobile") return "This customer has no mobile number.";
  if (reason === "no-matching-step") {
    if (daysUntilDue == null) return "No reminder was sent. This customer has no due date.";
    return `No reminder was sent. Due-service templates go out 7 days, 3 days, 1 day, and on the due date. This customer is ${daysUntilDue} day${daysUntilDue === 1 ? "" : "s"} from due.`;
  }
  return "No reminder was sent.";
}

export function firstName(name) {
  return String(name || "there").trim().split(/\s+/)[0] || "there";
}

export function vehicleLabel(customer) {
  return [customer.model, customer.registration || customer.chassis].filter(Boolean).join(" · ");
}

// Submitted due templates start "Hello {{1}}, your {{2}}".
// The current reminder path already uses name, then vehicle, then due date, then booking link.
export function dueTemplateVariables({ customer, dueDate, bookingUrl }) {
  return [firstName(customer.name), vehicleLabel(customer), dueDate || "soon", bookingUrl || ""];
}

export function confirmationTemplateVariables({ customer, date, time }) {
  return [firstName(customer.name), vehicleLabel(customer), date, time];
}

export function twoHourTemplateVariables({ customer, time }) {
  return [firstName(customer.name), vehicleLabel(customer), time];
}

export function fillTemplate(body, variables) {
  return String(body || "").replace(/\{\{(\d+)\}\}/g, (_, index) => {
    const value = variables[Number(index) - 1];
    return value == null ? "" : String(value);
  });
}

// Slots are India time, whatever timezone the server runs in.
export function slotDateTime(slotDate, slotTime) {
  return new Date(`${slotDate}T${slotTime}:00+05:30`);
}

export function twoHourReminderAt(slotDate, slotTime) {
  const slot = slotDateTime(slotDate, slotTime);
  if (Number.isNaN(slot.getTime())) return null;
  return new Date(slot.getTime() - 2 * 60 * 60 * 1000);
}

export function reminderClock(now = new Date()) {
  const override = process.env.FOLLOWUP_NOW_ISO;
  if (override) {
    const parsed = new Date(override);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return now;
}
