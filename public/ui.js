// Shared helpers for every screen.

class Safe {
  constructor(text) {
    this.text = text;
  }
  toString() {
    return this.text;
  }
}

function escapeText(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

function part(value) {
  if (value == null || value === false || value === true) return "";
  if (value instanceof Safe) return value.text;
  if (Array.isArray(value)) return value.map(part).join("");
  return escapeText(value);
}

// Everything put into html`...` is escaped unless it is itself html`...`.
export function html(strings, ...values) {
  return new Safe(strings.reduce((out, text, i) => out + part(values[i - 1]) + text));
}

export function put(element, content) {
  element.innerHTML = part(content);
}

export const $ = (selector, root = document) => root.querySelector(selector);

export class ApiError extends Error {
  constructor(message, status, data) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

export async function api(path, { method = "GET", body, headers = {}, raw } = {}) {
  let response;
  try {
    response = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? headers : { "Content-Type": "application/json", ...headers },
      body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("No connection. Check the internet and try again.", 0, {});
  }
  const data = await response.json().catch(() => ({}));
  if (response.status === 401 && !path.startsWith("/api/login")) {
    location.href = "/login";
    throw new ApiError("Please sign in again.", 401, data);
  }
  if (!response.ok) throw new ApiError(data.error || "That did not work. Try again.", response.status, data);
  return data;
}

export const post = (path, body = {}) => api(path, { method: "POST", body });
export const patch = (path, body = {}) => api(path, { method: "PATCH", body });

export function toast(text, bad = false) {
  const box = $("#toast");
  box.textContent = text;
  box.classList.toggle("bad", bad);
  box.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (box.hidden = true), Math.max(3000, String(text).length * 70));
}

// Runs one action from a button: no double taps, and a failure is always shown.
export async function busy(button, work) {
  if (button && button.disabled) return undefined;
  if (button) button.disabled = true;
  try {
    return await work();
  } catch (error) {
    toast(error.message, true);
    return undefined;
  } finally {
    if (button) button.disabled = false;
  }
}

// Calls handlers[name](button, event) for the nearest [data-do="name"].
export function actions(root, handlers) {
  root.addEventListener("click", (event) => {
    const target = event.target.closest("[data-do]");
    // The innermost root wins: a panel button must not also run the page's action of the same name.
    if (event.claimed || !target || !root.contains(target) || !handlers[target.dataset.do]) return;
    event.claimed = true;
    if (target.tagName !== "A") event.preventDefault();
    handlers[target.dataset.do](target, event);
  });
}

// A form in a dialog. onSubmit may throw: the message shows in the dialog and nothing typed is lost.
export function dialog(title, content, { submit = "Save", danger = false, onSubmit, onOpen } = {}) {
  const box = document.createElement("dialog");
  put(
    box,
    html`<form novalidate>
      <h2 id="dialog-title">${title}</h2>
      ${content}
      <p class="error" role="alert" hidden></p>
      <div class="row">
        <button type="button" class="sec" data-close>${onSubmit ? "Cancel" : "Close"}</button>
        ${onSubmit ? html`<button type="submit" class="${danger ? "sec warn" : "pri"}">${submit}</button>` : ""}
      </div>
    </form>`
  );
  box.setAttribute("aria-labelledby", "dialog-title");
  document.body.append(box);
  const form = $("form", box);
  const error = $(".error", box);
  box.addEventListener("close", () => box.remove());
  $("[data-close]", box).addEventListener("click", () => box.close());
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    const button = $('[type="submit"]', form);
    if (button.disabled) return;
    button.disabled = true;
    error.hidden = true;
    try {
      const keepOpen = await onSubmit(Object.fromEntries(new FormData(form)), form);
      if (keepOpen !== false) box.close();
    } catch (problem) {
      error.textContent = problem.message;
      error.hidden = false;
    } finally {
      button.disabled = false;
    }
  });
  box.showModal();
  if (onOpen) onOpen(form, box);
  return box;
}

// Dates. The workshop runs on India time whatever the device is set to.
const ZONE = "Asia/Kolkata";
const asDay = (iso) => new Date(`${iso}T00:00:00Z`);

export function todayIso(at = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: ZONE }).format(at);
}

export function daysFromToday(iso) {
  return Math.round((asDay(iso) - asDay(todayIso())) / 86400000);
}

export function addDays(iso, days) {
  return new Date(asDay(iso).getTime() + days * 86400000).toISOString().slice(0, 10);
}

export function date(iso, { weekday = false, short = false } = {}) {
  if (!iso) return "";
  const sameYear = iso.slice(0, 4) === todayIso().slice(0, 4);
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    weekday: weekday ? (short ? "short" : "long") : undefined,
    day: "numeric",
    month: short ? "short" : "long",
    year: sameYear ? undefined : "numeric",
  }).format(asDay(iso));
}

export function nearDate(iso) {
  const days = daysFromToday(iso);
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days === -1) return "yesterday";
  return date(iso, { weekday: Math.abs(days) < 7, short: true });
}

export function time(clock) {
  if (!clock) return "";
  const [hour, minute] = clock.split(":").map(Number);
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "am" : "pm"}`;
}

// Has this slot's start already gone by in India?
export const passed = (booking) => new Date(`${booking.date}T${booking.time}:00+05:30`) <= new Date();

export function slot(booking) {
  return `${nearDate(booking.date)}, ${time(booking.time)}`;
}

export function stampDate(at, options) {
  return date(todayIso(new Date(at)), options);
}

export function stampTime(at) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: ZONE, hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(at));
}

export function ago(at) {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(at)) / 60000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return plural(minutes, "minute");
  if (minutes < 60 * 24) return plural(Math.round(minutes / 60), "hour");
  return plural(Math.round(minutes / 1440), "day");
}

export function plural(count, word, many = `${word}s`) {
  return `${Number(count).toLocaleString("en-IN")} ${count === 1 ? word : many}`;
}

export const number = (value) => Number(value || 0).toLocaleString("en-IN");

export function capital(text) {
  return text ? text[0].toUpperCase() + text.slice(1) : "";
}

export function due(row) {
  const days = row.daysUntilDue;
  if (days == null) return "No service date";
  if (days < 0) return `Service ${plural(-days, "day")} late`;
  if (days === 0) return "Service due today";
  return `Service due in ${plural(days, "day")}`;
}

export function mobile(value) {
  const digits = String(value || "").replace(/\D/g, "").slice(-10);
  return digits.length === 10 ? `${digits.slice(0, 5)} ${digits.slice(5)}` : value || "";
}

export const telLink = (value) => `tel:+91${String(value || "").replace(/\D/g, "").slice(-10)}`;

export const plate = (row) => {
  const text = row.registration || row.chassis;
  return text ? html`<span class="plate">${text}</span>` : "";
};

const TEMPLATES = {
  service_due_7_day: "Due in 7 days",
  service_due_3_days: "Due in 3 days",
  service_due_1_day: "Due tomorrow",
  service_due_today: "Due today or overdue",
  booking_confirmed_jaipur: "Booking confirmed",
  service_booking_2_hour: "2 hours before the slot",
  service_booking_confirmed: "New booking, to the team",
  staff_booking_today: "Arriving today, to the team",
  staff_booking_showup: "Did they come, to the team",
  staff_lead_assigned: "Customer to call, to the CRE",
  service_feedback: "Rating request",
};
export const templateLabel = (name) => TEMPLATES[name] || name;

export function callWhen(booking) {
  return booking?.contactedAt ? `${stampDate(booking.contactedAt, { short: true })}, ${stampTime(booking.contactedAt)}` : "";
}

export function callState(booking) {
  if (!booking) return "";
  const when = callWhen(booking);
  const suffix = when ? `, ${when}` : "";
  if (booking.callbackOpen && booking.contactStatus === "not_contacted") {
    return booking.callbackDue ? `Call back now${suffix}` : `Could not reach, call back every 15 minutes${suffix}`;
  }
  if (booking.callbackOpen) return `Call back until the booking is confirmed${suffix}`;
  if (booking.contactStatus === "contacted") return `Team has called${suffix}`;
  if (booking.contactStatus === "not_contacted") return `Team could not reach them${suffix}`;
  return "Not called yet";
}

const SEND_STATUS = { recorded: "Saved, not sent", accepted: "Sent", sent: "Sent", delivered: "Delivered", read: "Read", failed: "Not delivered", skipped: "Skipped", received: "", web: "On the booking page" };
export const sendStatus = (status) => SEND_STATUS[status] ?? capital(status);

export function debounce(work, wait = 250) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => work(...args), wait);
  };
}
