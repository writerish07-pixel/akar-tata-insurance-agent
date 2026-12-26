// Everything staff do with one customer: the side panel and its dialogs.
import {
  $, actions, addDays, api, busy, callWhen, capital, date, dialog, due, html, mobile, nearDate, patch, plate, post, put, sendStatus,
  slot, stampDate, stampTime, telLink, templateLabel, time, toast, todayIso,
} from "../ui.js";

function askAgain() {
  return new Promise((resolve) => {
    const box = dialog("Send another reminder?", html`<p>This customer already got a reminder today.</p>`, { submit: "Send again", onSubmit: () => resolve(true) });
    box.addEventListener("close", () => resolve(false));
  });
}

export async function remind(id) {
  let { result } = await post(`/api/customers/${id}/remind`);
  if (result.reason === "sent-today") {
    if (!(await askAgain())) return;
    ({ result } = await post(`/api/customers/${id}/remind`, { again: true }));
  }
  if (!result.ok) throw new Error(result.error || "The reminder was not sent.");
  toast(result.mode === "local" ? "Reminder saved here. WhatsApp is not connected, so it was not sent." : "Reminder sent.");
}

export async function confirmBooking(id) {
  const result = await post(`/api/customers/${id}/confirm-booking`);
  const local = result.mode === "local";
  if (result.again && !result.ok) toast(`The WhatsApp was not sent. ${result.error}`, true);
  else if (result.again) toast(local ? "WhatsApp is not connected, so no message was sent." : "Confirmation WhatsApp sent.");
  else if (!result.ok) toast(`Booking confirmed, but the WhatsApp was not sent. ${result.error}`, true);
  else if (result.alreadySent) toast("Booking confirmed. The customer already had the WhatsApp.");
  else toast(local ? "Booking confirmed. WhatsApp is not connected, so no message was sent." : "Booking confirmed and WhatsApp sent.");
}

const staffChoice = (staff, role, label) => {
  const list = staff.filter((person) => person.role === role);
  if (!list.length) return "";
  return html`<label class="field">${label} <select name="${role}Id" required><option value="">Choose</option>${list.map((person) => html`<option value="${person.id}">${person.name}</option>`)}</select></label>`;
};
export const attendedBy = (staff) => html`${staffChoice(staff, "advisor", "Service advisor")}${staffChoice(staff, "mechanic", "Mechanic")}`;

export const recentText = (recent) => `Back after ${recent.days === 1 ? "1 day" : `${recent.days} days`}. Last visit ${date(recent.date, { short: true })}${recent.advisor || recent.mechanic ? `, ${[recent.advisor, recent.mechanic].filter(Boolean).join(" and ")}` : ""}`;

export async function markArrival(id, arrival) {
  if (arrival !== "arrived") return saveArrival(id, { arrival });
  const { staff } = await api("/api/workshop-staff");
  if (!staff.length) return saveArrival(id, { arrival });
  // Resolves on closing too, so the button that opened this can be pressed again.
  return new Promise((resolve) => {
    const box = dialog("Who attended this car?", html`<p>Both names are needed. They are used for the customer's rating and the dashboard.</p>${attendedBy(staff)}`, {
      submit: "Mark as arrived",
      onSubmit: (values) => saveArrival(id, { arrival, ...values }),
    });
    box.addEventListener("close", () => resolve());
  });
}

async function saveArrival(id, body) {
  const { arrival } = body;
  const { reminder } = await post(`/api/customers/${id}/arrival`, body);
  if (arrival !== "not_arrived") return toast(arrival === "arrived" ? "Marked as arrived." : "Changed back to waiting.");
  if (!reminder.sent) return toast(`Marked as did not come. No new WhatsApp was sent. ${reminder.error}`, true);
  toast(reminder.mode === "local" ? "Marked as did not come. WhatsApp is not connected, so no reminder was sent." : "Marked as did not come. A new reminder was sent.");
}

export async function bookDialog(id, name, { viaCall = false, moving = false, day = "", clock = "", onDone } = {}) {
  const slots = await api(`/api/slots?customer=${id}`);
  if (!slots.days.length) {
    toast("No booking days are open. An admin can change them in Settings.", true);
    return;
  }
  const first = slots.days.includes(day) ? day : slots.days[0];
  const start = clock && clock >= slots.from && clock <= slots.until ? clock : "";
  dialog(
    `${moving ? "Move" : "Book"} ${name}`,
    html`<fieldset class="pick"><legend>Day</legend>
        ${slots.days.map((iso) => {
          const [weekday, ...rest] = date(iso, { weekday: true, short: true }).split(/,? /);
          return html`<label><small>${weekday}</small>${rest.slice(0, 2).join(" ")}<input type="radio" name="date" value="${iso}" required ${iso === first ? html`checked` : ""}></label>`;
        })}
      </fieldset>
      <label class="field">Time <input name="time" type="time" min="${slots.from}" max="${slots.until}" step="60" value="${start}" required><small>Any time from 9:30 am to 5:00 pm. Up to ${slots.capacity} cars each hour${slots.dayCapacity ? ` and ${slots.dayCapacity} in one day` : ""}.</small></label>
      ${slots.pickupOffered ? html`<label class="check"><input type="checkbox" name="transport" value="pickup"> Collect the car from home</label>` : ""}
      <p class="help">The booking is confirmed at once and the customer gets the confirmation WhatsApp.</p>`,
    {
      submit: moving ? "Move booking" : "Book",
      onSubmit: async (values) => {
        const result = await post(`/api/customers/${id}/book`, { ...values, viaCall });
        toast(
          result.confirmationSent ? `Booked for ${slot(values)}.` : `Booked for ${slot(values)}. The WhatsApp was not sent. ${result.confirmationError}`,
          !result.confirmationSent
        );
        onDone?.();
      },
    }
  );
}

export function editDialog(customer, { onDone, focus = "" } = {}) {
  dialog(
    customer ? `Edit ${customer.name}` : "Add customer",
    html`<div class="fields">
      <label class="field">Name <input name="name" required maxlength="80" value="${customer?.name}"></label>
      <label class="field">Mobile <input name="mobile" type="tel" inputmode="numeric" required minlength="10" maxlength="15" value="${customer?.mobile}"></label>
      <label class="field">Car model <input name="model" required maxlength="40" value="${customer?.model}"></label>
      <label class="field">Number plate <input name="registration" maxlength="20" value="${customer?.registration}"></label>
      ${customer ? "" : html`<label class="field">Chassis <input name="chassis" maxlength="40"><small>Needed if there is no number plate</small></label>`}
      <label class="field">Next service due <input name="dueDate" type="date" ${customer ? "" : html`required`} value="${customer?.dueDate}"></label>
      <label class="field">Last service <input name="lastService" type="date" max="${todayIso()}" value="${customer?.lastService}"></label>
    </div>`,
    {
      submit: "Save customer",
      onOpen: (form) => focus && form.elements[focus].select(),
      onSubmit: async (values) => {
        // Send the due date only when it was changed, so a date worked out from the last service stays automatic.
        if (customer && values.dueDate === customer.dueDate) delete values.dueDate;
        const saved = customer ? await patch(`/api/customers/${customer.id}`, values) : await post("/api/customers", values);
        toast(`Saved ${saved.customer.name}.`);
        onDone?.(saved.customer);
      },
    }
  );
}

const CALL_BUTTONS = [
  ["booked", "Booked"],
  ["callback", "Call back later"],
  ["no_answer", "No answer"],
  ["serviced_elsewhere", "Serviced elsewhere"],
  ["wrong_number", "Wrong number"],
  ["stop", "Do not message"],
];

function callDialog(customer, result, onDone) {
  const note = html`<label class="field">Note <textarea name="note" rows="2" maxlength="500"></textarea></label>`;
  const forms = {
    callback: ["Call back later", html`<label class="field">Call again on <input type="date" name="callbackOn" required min="${todayIso()}" value="${addDays(todayIso(), 2)}"></label><label class="field">Time <input type="time" name="callbackTime"><small>Needed for a call later today. Leave empty for any time.</small></label>${note}`, "Save"],
    serviced_elsewhere: ["Serviced elsewhere", html`<label class="field">When was it serviced? <input type="date" name="servicedOn" required max="${todayIso()}" value="${todayIso()}"></label><p class="help">The next service is counted from this date.</p>${note}`, "Save"],
    wrong_number: ["Wrong number", html`<p>No WhatsApp will go to ${mobile(customer.mobile)} until someone corrects it.</p>${note}`, "Mark as wrong"],
    stop: ["Do not message", html`<p>${customer.name} will get no more reminders or booking messages on WhatsApp. You can turn them back on here at any time.</p>${note}`, "Stop messages"],
  };
  const [title, content, submit] = forms[result];
  dialog(title, content, {
    submit,
    onSubmit: async (values) => {
      await post(`/api/customers/${customer.id}/call`, { result, ...values });
      toast("Call result saved.");
      onDone();
    },
  });
}

function when(event) {
  return stampDate(event.at, { short: true });
}

function eventText(event) {
  if (event.kind === "message") {
    return html`${templateLabel(event.templateName)}. <span class="${event.status === "failed" ? "urgent" : "soft"}">${sendStatus(event.status)}</span>`;
  }
  if (event.kind === "booking") {
    const [day, clock] = event.slot.split(" ");
    return html`${event.text} ${date(day, { short: true })}, ${time(clock)}${event.note ? html`<br><span class="soft">${event.note}</span>` : ""}`;
  }
  const text = event.text.replace(/\d{4}-\d\d-\d\d/, (iso) => date(iso)).replace(/ at (\d\d:\d\d)$/, (_, clock) => ` at ${time(clock)}`);
  return html`${text}. <span class="soft">${event.by}</span>${event.note ? html`<br><q>${event.note}</q>` : ""}`;
}

export function bookingBox(row, { mine = false } = {}) {
  const booking = row.booking;
  if (!booking) {
    if (row.unmarkedVisit) {
      return html`<div class="slot-box"><strong class="urgent">Did they come?</strong><br>${capital(slot(row.unmarkedVisit))} was never marked, so it was closed and reminders are on again.
        <div class="row"><button type="button" class="sec" data-do="arrived">They came</button><button type="button" class="sec" data-do="missed">Did not come</button></div></div>`;
    }
    if (!row.noShow) return "";
    return html`<div class="slot-box"><strong class="urgent">Did not come</strong><br>${capital(slot(row.noShow))}</div>`;
  }
  const arrived = booking.arrival === "arrived";
  const past = booking.date < todayIso();
  const started = booking.date <= todayIso();
  const state = arrived ? "Arrived" : booking.status === "confirmed" ? "Confirmed" : "Booked, not confirmed yet";
  const canMessage = row.mobile && !row.optedOut && !row.mobileBad;
  const unsent = booking.status === "confirmed" && !arrived && !past && !row.bookingConfirmation?.sent;
  const calledAt = callWhen(booking);
  const facts = [
    unsent && (canMessage ? "The confirmation WhatsApp has not reached the customer" : "No confirmation WhatsApp, because messages are stopped"),
    booking.advisorName && `Service advisor ${booking.advisorName}`,
    booking.mechanicName && `Mechanic ${booking.mechanicName}`,
    booking.transport === "pickup" && "Collect the car from home",
    !mine && booking.assignedName && `Given to ${booking.assignedName}${booking.assignedMobile ? `, ${mobile(booking.assignedMobile)}` : ""}`,
    booking.contactStatus === "contacted" && `The team has called the customer${calledAt ? `, ${calledAt}` : ""}`,
    booking.contactStatus === "not_contacted" && `The team could not reach the customer${calledAt ? `, ${calledAt}` : ""}`,
    booking.callbackOpen && (booking.callbackDue ? "Call back now, every 15 minutes until the booked time" : "Callback open: call again every 15 minutes until the call connects and the booking is confirmed"),
    !booking.contactStatus && "The team has not marked a call yet",
    row.bookingConfirmation?.sent && "Confirmation WhatsApp sent",
    row.twoHourReminder?.sent && "2-hour reminder sent",
    !arrived && !row.twoHourReminder?.sent && row.twoHourReminder?.scheduledAt && !past && canMessage && `2-hour reminder at ${stampTime(row.twoHourReminder.scheduledAt)}`,
  ].filter(Boolean);
  const canConfirm = !arrived && booking.status !== "confirmed" && !past;
  return html`<div class="slot-box">
    <strong>${capital(slot(booking))}</strong><br>${state}
    ${facts.map((fact) => html`<br><span class="small soft">${fact}</span>`)}
    <div class="row">
      ${canConfirm ? html`<button type="button" class="pri" data-do="confirm">${mine ? "They will come, confirm" : "Confirm booking"}</button>` : ""}
      ${unsent && canMessage ? html`<button type="button" class="pri" data-do="confirm">Send confirmation WhatsApp</button>` : ""}
      ${!arrived && started ? html`<button type="button" class="${booking.status === "confirmed" || past ? "pri" : "sec"}" data-do="arrived">Arrived</button>` : ""}
      ${!arrived && started ? html`<button type="button" class="sec" data-do="missed">Did not come</button>` : ""}
      ${arrived ? html`<button type="button" class="sec" data-do="unarrive">Undo arrived</button>` : ""}
      ${!arrived ? html`<button type="button" class="sec" data-do="move">Move</button><button type="button" class="sec warn" data-do="cancel">Cancel booking</button>` : ""}
    </div>
  </div>`;
}

function panelView({ customer, history, note, noteBy, noteAt, recent }, { admin, chat }) {
  const stopped = customer.optedOut || customer.mobileBad;
  return html`
    <button type="button" class="sec close" data-do="close">Back to list</button>
    <h2 tabindex="-1">${customer.name}</h2>
    <p style="margin:4px 0 2px">${customer.model} ${plate(customer)}</p>
    ${customer.mobile ? html`<p>${mobile(customer.mobile)}</p>` : ""}
    <p class="${customer.daysUntilDue < 0 && !customer.booking ? "urgent strong" : "soft"}">${due(customer)}${customer.dueDate ? `, ${date(customer.dueDate)}` : ""}</p>
    ${customer.source === "sample" ? html`<p class="small soft">Sample customer, not a real person</p>` : ""}
    <div class="two" style="margin-top:12px">
      ${customer.mobile ? html`<a class="sec" href="${telLink(customer.mobile)}">Call</a>` : html`<button type="button" class="sec" data-do="edit">Add number</button>`}
      ${chat ? "" : html`<a class="sec" href="#chats/${customer.id}">Open chat</a>`}
      ${!customer.booking && !stopped ? html`<button type="button" class="sec" data-do="remind">Send reminder</button>` : ""}
      ${!customer.booking ? html`<button type="button" class="pri" data-do="book">Book a time</button>` : ""}
    </div>
    ${customer.mobileBad ? html`<div class="slot-box"><strong class="urgent">Wrong number</strong><br>No messages go to this number.<div class="row"><button type="button" class="sec" data-do="number">Correct number</button><button type="button" class="sec" data-do="numberok">It is right</button></div></div>` : ""}
    ${customer.optedOut ? html`<div class="slot-box"><strong class="urgent">Asked for no messages</strong><br>Reminders are off. You can still call.<div class="row"><button type="button" class="sec" data-do="resume">Turn reminders on</button></div></div>` : ""}
    ${recent ? html`<p class="memo" style="margin-top:12px"><strong class="urgent">${recentText(recent)}.</strong> Ask if it is the same problem.</p>` : ""}
    ${bookingBox(customer)}
    ${customer.snoozeUntil > todayIso() && !customer.optedOut ? html`<p class="small" style="margin-top:12px">Back on the call list ${nearDate(customer.snoozeUntil)}.</p>` : ""}
    ${customer.booking ? "" : html`<h3>What happened on the call?</h3>
      <div class="chips">${CALL_BUTTONS.map(([key, label]) => html`<button type="button" class="chip" data-do="call" data-result="${key}">${label}</button>`)}</div>`}
    <h3>Team note</h3>
    ${note ? html`<p class="memo">${note}</p><p class="small soft">${noteBy}, ${stampDate(noteAt)}</p>` : ""}
    <button type="button" class="link" data-do="note">${note ? "Change note" : "Add a note"}</button>
    <h3>Car</h3>
    <dl class="facts">
      <dt>Last service</dt><dd>${date(customer.lastService) || "Not known"}</dd>
      <dt>Warranty ends</dt><dd>${date(customer.warrantyEnd) || "Not known"}</dd>
      ${customer.extendedEnd ? html`<dt>Extended warranty</dt><dd>${date(customer.extendedEnd)}</dd>` : ""}
      <dt>Chassis</dt><dd>${customer.chassis}</dd>
    </dl>
    <div class="row"><button type="button" class="link" data-do="edit">Edit details</button>${admin ? html`<a class="link" href="#messages/${customer.id}">See the reminder text</a>` : ""}<button type="button" class="link" data-do="delete">Delete customer</button></div>
    <h3>History</h3>
    ${history.length ? html`<ol class="history">${history.map((event) => html`<li><span>${when(event)}</span><span>${eventText(event)}</span></li>`)}</ol>` : html`<p class="small soft">Nothing yet.</p>`}`;
}

// The same customer, as a CRE sees them: call first, then say what happened.
function minePanelView({ customer, history, note, noteBy, noteAt, lead, rating, messages, recent }) {
  const { booking } = customer;
  const waiting = booking && booking.arrival !== "arrived";
  const canCall = customer.mobile && !customer.mobileBad;
  const said = messages.map((row) => html`<br><q>${row.body}</q>`);
  return html`
    <button type="button" class="sec" data-do="close">Close</button>
    <h2 tabindex="-1" style="margin-top:10px">${customer.name}</h2>
    <p style="margin:4px 0 12px">${customer.model} ${plate(customer)}</p>
    ${lead ? html`<p class="memo" style="white-space:normal"><strong>Given to you${lead.by ? ` by ${lead.by}` : ""}, ${stampDate(lead.at, { short: true })}, ${stampTime(lead.at)}</strong>${messages.length ? html`<br>The customer wrote:${said}` : ""}</p>` : messages.length ? html`<p class="memo" style="white-space:normal"><strong>Last messages from the customer</strong>${said}</p>` : ""}
    ${rating?.unhappy ? html`<p class="memo" style="margin-top:8px"><strong class="urgent">Rated the last visit ${rating.rating} of 5</strong>${rating.comment ? html` ${rating.comment}` : ""}</p>` : ""}
    ${canCall ? html`<a class="pri wide" style="margin-top:12px;min-height:52px" href="${telLink(customer.mobile)}">Call ${mobile(customer.mobile)}</a>` : html`<p class="urgent strong" style="margin-top:12px">${customer.mobileBad ? "This number is marked as wrong. Tell the desk if you have the right one." : "No number is saved. Ask the desk."}</p>`}
    <a class="sec wide" style="margin-top:8px" href="#chats/${customer.id}">Open WhatsApp chat</a>
    ${customer.optedOut ? html`<p class="small urgent" style="margin-top:8px">Asked for no WhatsApp messages. You can still call.</p>` : ""}
    ${recent ? html`<p class="memo" style="margin-top:12px"><strong class="urgent">${recentText(recent)}.</strong> Ask if it is the same problem.</p>` : ""}
    ${bookingBox(customer, { mine: true })}
    <h3>What happened on the call?</h3>
    ${booking ? "" : html`<button type="button" class="pri wide" data-do="call" data-result="booked">Book a time</button>`}
    <div class="two" style="margin-top:8px">
      ${waiting && booking.status === "booked" ? "" : html`<button type="button" class="sec wide" data-do="call" data-result="talked">Spoke to them</button>`}
      <button type="button" class="sec wide" data-do="call" data-result="no_answer">No answer</button>
      ${waiting ? "" : html`<button type="button" class="sec wide" data-do="call" data-result="callback">Call later</button><button type="button" class="sec wide" data-do="call" data-result="serviced_elsewhere">Serviced elsewhere</button>`}
      <button type="button" class="sec wide" data-do="call" data-result="wrong_number">Wrong number</button>
      ${customer.optedOut ? "" : html`<button type="button" class="sec wide" data-do="call" data-result="stop">Do not message</button>`}
    </div>
    ${!booking && canCall && !customer.optedOut ? html`<button type="button" class="sec wide" style="margin-top:8px" data-do="remind">Send booking link on WhatsApp</button>` : ""}
    <h3>Note for the team</h3>
    ${note ? html`<p class="memo">${note}</p><p class="small soft">${noteBy}, ${stampDate(noteAt)}</p>` : ""}
    <button type="button" class="link" data-do="note">${note ? "Change note" : "Add a note"}</button>
    <h3>Car</h3>
    <dl class="facts"><dt>Service</dt><dd>${due(customer)}</dd><dt>Last service</dt><dd>${date(customer.lastService) || "Not known"}</dd>${rating ? html`<dt>Last rating</dt><dd>${rating.rating} of 5</dd>` : ""}</dl>
    <h3>History</h3>
    ${history.length ? html`<ol class="history">${history.map((event) => html`<li><span>${when(event)}</span><span>${eventText(event)}</span></li>`)}</ol>` : html`<p class="small soft">Nothing yet.</p>`}`;
}

export const panelHint = html`<p class="soft">Choose a customer to see their car, bookings and calls.</p>`;

// Keeps one <aside> showing the chosen customer. onChange runs after anything was saved.
export function customerPanel(root, { admin, chat = false, mine = false, onChange, onClose } = {}) {
  let id = null;
  let record = null;
  let opener = null;

  async function load({ focus = false } = {}) {
    const wanted = id;
    try {
      const data = await api(`/api/${mine ? "my/" : ""}customers/${wanted}`);
      if (id !== wanted) return;
      record = data;
      const top = root.scrollTop;
      put(root, mine ? minePanelView(data) : panelView(data, { admin, chat }));
      root.classList.remove("idle");
      if (focus) {
        root.scrollTop = 0;
        if (mine || matchMedia("(max-width: 1080px)").matches) $("h2", root).focus();
      } else root.scrollTop = top;
    } catch (error) {
      if (id !== wanted) return;
      toast(error.message, true);
      // Given to someone else, or deleted, while it was open.
      if (error.status === 404) close();
    }
  }

  const saved = async () => {
    await load();
    onChange?.();
  };
  const run = (button, work) => busy(button, async () => {
    await work();
    await saved();
  });

  function close() {
    id = null;
    root.classList.add("idle");
    put(root, mine ? "" : panelHint);
    onClose?.();
    if (opener?.isConnected) opener.focus();
  }

  actions(root, {
    close,
    remind: (button) => run(button, () => remind(id)),
    confirm: (button) => run(button, () => confirmBooking(id)),
    arrived: (button) => run(button, () => markArrival(id, "arrived")),
    unarrive: (button) => run(button, () => markArrival(id, "waiting")),
    missed: () =>
      dialog("Did not come", html`<p>This frees the booking. The app then sends ${record.customer.name} a new service reminder, and tells you if it could not.</p>`, {
        submit: "Mark as did not come",
        onSubmit: async () => {
          await markArrival(id, "not_arrived");
          await saved();
        },
      }),
    cancel: () =>
      dialog("Cancel booking", html`<p>The place becomes free. No message is sent, so tell ${record.customer.name} yourself.</p>`, {
        submit: "Cancel booking",
        danger: true,
        onSubmit: async () => {
          await post(`/api/customers/${id}/cancel-booking`);
          toast("Booking cancelled.");
          await saved();
        },
      }),
    book: (button) => busy(button, () => bookDialog(id, record.customer.name, { onDone: saved })),
    move: (button) => busy(button, () => bookDialog(id, record.customer.name, { moving: true, onDone: saved })),
    edit: () => editDialog(record.customer, { onDone: saved }),
    delete: () =>
      dialog(`Delete ${record.customer.name}`, html`<p>This removes the customer and their bookings, messages, reminders and team alerts. This cannot be undone.</p>`, {
        submit: "Delete",
        danger: true,
        onSubmit: async () => {
          await api(`/api/customers/${id}`, { method: "DELETE" });
          toast("Customer deleted.");
          close();
          onChange?.();
        },
      }),
    number: () => editDialog(record.customer, { onDone: saved, focus: "mobile" }),
    numberok: (button) => run(button, () => patch(`/api/customers/${id}`, { mobileBad: false })),
    resume: (button) => run(button, () => patch(`/api/customers/${id}`, { optedOut: false })),
    note: () =>
      dialog("Team note", html`<label class="field">Only your team sees this <textarea name="note" rows="4" maxlength="1000">${record.note}</textarea></label>`, {
        onSubmit: async (values) => {
          await patch(`/api/customers/${id}`, values);
          await saved();
        },
      }),
    call: (button) => {
      const { result } = button.dataset;
      if (result === "booked") return busy(button, () => bookDialog(id, record.customer.name, { viaCall: true, onDone: saved }));
      if (result === "no_answer") {
        return run(button, async () => {
          await post(`/api/customers/${id}/call`, { result });
          toast(record.customer.booking ? "Saved. Call again in 15 minutes." : "Saved. They are back on the call list tomorrow.");
        });
      }
      if (result === "talked") {
        return run(button, async () => {
          await post(`/api/customers/${id}/call`, { result });
          toast("Call saved.");
        });
      }
      return callDialog(record.customer, result, saved);
    },
  });
  if (!mine) root.addEventListener("keydown", (event) => event.key === "Escape" && close());
  else {
    // The drawer lies over the page, so Escape closes it wherever the focus is. A dialog closes first.
    const onKey = (event) => {
      if (!root.isConnected) document.removeEventListener("keydown", onKey);
      else if (event.key === "Escape" && id && !$("dialog[open]")) close();
    };
    document.addEventListener("keydown", onKey);
  }

  return {
    open(next) {
      opener = document.activeElement;
      id = Number(next);
      return load({ focus: true });
    },
    refresh: () => {
      const active = document.activeElement;
      const typing = active && root.contains(active) && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName);
      return id && !typing ? load() : undefined;
    },
    close,
    get id() {
      return id;
    },
  };
}

export function problemDialog(row, onDone) {
  const problem = row.sendProblem;
  const confirmation = row.booking?.status === "confirmed" && problem.templateName === "booking_confirmed_jaipur";
  const box = dialog(
    `Message to ${row.name} failed`,
    html`<dl class="facts"><dt>Message</dt><dd>${problem.templateName ? templateLabel(problem.templateName) : "Typed reply"}</dd>
      <dt>When</dt><dd>${stampDate(problem.at)}, ${stampTime(problem.at)}</dd><dt>Number</dt><dd>${mobile(row.mobile)}</dd><dt>Reason</dt><dd>${problem.error}</dd></dl>
      <div class="chips"><a class="chip" style="display:inline-flex;align-items:center;text-decoration:none;color:inherit" href="${telLink(row.mobile)}">Call instead</a>
      <button type="button" class="chip" data-do="number">Correct number</button>
      ${row.booking && !confirmation ? "" : html`<button type="button" class="chip" data-do="again">Send again</button>`}
      <button type="button" class="chip" data-do="clear">Clear from list</button></div>`
  );
  const after = () => {
    box.close();
    onDone();
  };
  actions(box, {
    number: () => {
      box.close();
      editDialog(row, { focus: "mobile", onDone });
    },
    again: (button) => busy(button, async () => {
      await (confirmation ? confirmBooking(row.id) : remind(row.id));
      after();
    }),
    clear: (button) => busy(button, async () => {
      await post(`/api/customers/${row.id}/dismiss`);
      after();
    }),
  });
}
