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

export function manualDueTemplateName(daysUntilDue) {
  if (daysUntilDue == null) return "";
  if (daysUntilDue < 0) return "service_due_today";
  return dueTemplateName(daysUntilDue);
}

export function reminderSkipMessage(reason, daysUntilDue) {
  if (reason === "booked") return "Follow-up stopped after booking. No reminder was sent.";
  if (reason === "already-sent") return "This due template was already sent for this service date.";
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

export function slotDateTime(slotDate, slotTime) {
  return new Date(`${slotDate}T${slotTime}:00`);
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
