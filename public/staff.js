// Opened from the WhatsApp sent to the workshop team. No sign-in: the link is the key.
import { $, actions, api, busy, capital, date, html, mobile, post, put, slot, stampDate, stampTime, telLink, toast } from "./ui.js";

const parts = location.pathname.split("/").filter(Boolean);
const kind = ["arrival", "lead"].includes(parts[1]) ? parts[1] : "contact";
const token = parts[2] || "";
const root = $("main");
const CONTACT = { contacted: "Called", not_contacted: "Could not reach" };
const ARRIVAL = { arrived: "Arrived", not_arrived: "Did not come", waiting: "Not here yet" };

function callbackText(callback, booking) {
  if (!callback?.open) return "";
  const who = callback.assignedName || booking.assignedName || "the assigned CRE";
  const next = callback.nextAt ? stampTime(callback.nextAt) : "";
  if (callback.due) return `Call the customer back now. ${who} is reminded every 15 minutes until the call connects and the booking is confirmed, stopping at the booked time.`;
  return `Call back every 15 minutes until the call connects and the booking is confirmed, stopping at the booked time.${next ? ` Next reminder at ${next}.` : ""}`;
}

const people = (staff, role, label) => {
  const list = staff.filter((person) => person.role === role);
  return list.length ? html`<label class="field">${label} <select name="${role}Id" required><option value="">Choose</option>${list.map((person) => html`<option value="${person.id}">${person.name}</option>`)}</select></label>` : "";
};

function drawLead(page) {
  const { customer, lead, messages, booking } = page;
  put(
    root,
    html`<header><strong>${page.dealership}</strong><h1>Call this customer</h1></header>
      <div><section><h2>${customer.name}</h2><p>${customer.vehicle}</p>${customer.dueDate ? html`<p>Service due ${date(customer.dueDate)}</p>` : ""}</section>
        ${page.closed ? html`<p class="memo">This customer was given to someone else. Nothing more to do here.</p>` : html`
        ${lead.reason ? html`<p class="memo">${capital(lead.reason)}</p>` : ""}
        ${customer.mobile ? html`<a class="${lead.result ? "sec" : "pri"} wide" href="${telLink(customer.mobile)}">Call ${mobile(customer.mobile)}</a>` : html`<p>No mobile number is saved.</p>`}
        ${messages.length ? html`<section><h3>Last messages from the customer</h3><ul class="log">${messages.map((row) => html`<li><span>${row.body}</span><span class="soft">${stampDate(row.at, { short: true })}, ${stampTime(row.at)}</span></li>`)}</ul></section>` : ""}
        ${page.deskNote ? html`<section><h3>Note from the desk</h3><p>${page.deskNote}</p></section>` : ""}
        ${booking ? html`<p class="strong">Booked for ${slot(booking)}</p>` : html`<a class="sec wide" href="${page.bookingUrl}">Book a time for them</a>`}
        ${lead.result ? html`<p class="strong">Saved: ${lead.result === "contacted" ? "you spoke to them" : "could not reach"}, ${stampTime(lead.resultAt)}</p>` : ""}
        <form style="display:grid;gap:10px"><h3>After the call</h3><label class="field">What did they say? <textarea name="note" rows="3" maxlength="500">${lead.note}</textarea><small>The desk sees this</small></label>
          <div class="two"><button type="button" class="sec wide" data-do="lead" data-value="contacted">I spoke to them</button><button type="button" class="sec wide" data-do="lead" data-value="not_contacted">Could not reach</button></div></form>`}</div>`
  );
}

function draw(page) {
  if (kind === "lead") return drawLead(page);
  const { customer, booking, confirmation = {}, callback = {} } = page;
  const closed = page.closed || booking.arrival !== "waiting";
  const button = (act, value, label, main) => html`<button type="button" class="${main ? "pri" : "sec"} wide" data-do="${act}" data-value="${value}">${label}</button>`;
  const confirmOn = Boolean(confirmation.canConfirm);
  const sendOn = Boolean(confirmation.canSend);
  put(
    root,
    html`<header><strong>${page.dealership}</strong><h1>${kind === "arrival" ? "Has the customer come?" : "Call the customer"}</h1></header>
      <div><section><h2>${customer.name}</h2><p>${customer.vehicle}</p><p class="strong" style="font-size:20px;margin-top:8px">${capital(slot(booking))}</p></section>
        ${customer.mobile || closed ? customer.mobile && html`<a class="${kind === "contact" && !closed && booking.contactStatus !== "contacted" ? "pri" : "sec"} wide" href="${telLink(customer.mobile)}">Call ${mobile(customer.mobile)}</a>` : html`<p>No mobile number is saved.</p>`}
        <dl class="facts"><dt>Booking</dt><dd>${{ confirmed: "Confirmed", booked: "Not confirmed yet", completed: "Visit finished", cancelled: "Cancelled", moved: "Moved to another time", lapsed: "Never marked" }[booking.status] || booking.status}</dd><dt>Call</dt><dd>${CONTACT[booking.contactStatus] || "Not marked yet"}</dd><dt>Visit</dt><dd>${ARRIVAL[booking.arrival]}</dd>${booking.advisorName ? html`<dt>Service advisor</dt><dd>${booking.advisorName}</dd>` : ""}${booking.mechanicName ? html`<dt>Mechanic</dt><dd>${booking.mechanicName}</dd>` : ""}${callback.open ? html`<dt>Callback</dt><dd>${callback.due ? "Call back now" : "Waiting for the next callback"}</dd>` : ""}</dl>
        ${kind === "contact" && callback.open ? html`<p class="memo">${callbackText(callback, booking)}</p>` : ""}
        ${closed ? html`<p class="memo">This booking is closed. Nothing more to mark here.</p>` : kind === "arrival"
          ? html`<form style="display:grid;gap:14px">${people(page.staff, "advisor", "Service advisor")}${people(page.staff, "mechanic", "Mechanic")}${button("arrival", "arrived", "Arrived", true)}${button("arrival", "not_arrived", "Did not come")}</form>`
          : html`<div style="display:grid;gap:10px"><h3>After the call</h3><div class="two">${button("contact", "contacted", "I called them")}${button("contact", "not_contacted", "Could not reach")}</div></div>`}
        ${kind === "contact" && !closed && booking.status !== "confirmed" ? html`<button type="button" class="pri wide" data-do="confirm" ${confirmOn ? "" : html`disabled`}>Confirm booking</button>` : ""}
        ${kind === "contact" && !closed && booking.status !== "confirmed" && !confirmOn ? html`<p class="small soft">Confirm booking becomes active after you mark I called them.</p>` : ""}
        ${kind === "contact" && confirmation.sent ? html`<p class="strong">The confirmation WhatsApp was sent.</p>` : ""}
        ${kind === "contact" && !closed && !confirmation.sent ? html`<button type="button" class="pri wide" data-do="confirmation" ${sendOn ? "" : html`disabled`}>Send confirmation WhatsApp</button>` : ""}
        ${kind === "contact" && !closed && !confirmation.sent && !sendOn ? html`<p class="small soft">${booking.status === "confirmed" ? "Send confirmation WhatsApp becomes active after you mark I called them." : "Send confirmation WhatsApp becomes active after Confirm booking."}</p>` : ""}</div>`
  );
}

async function refresh() {
  try {
    draw(await api(`/api/staff/${kind}/${token}`));
  } catch (error) {
    put($("main > div"), html`<p class="error">${error.message}</p>`);
  }
}

const save = (path, body) => (button) => busy(button, async () => {
  try {
    draw(await post(`/api/staff/${kind}/${token}${path}`, body(button)));
    toast("Saved.");
  } catch (error) {
    if (error.data?.page) draw(error.data.page);
    throw error;
  }
});

actions(root, {
  contact: save("", (button) => ({ mark: button.dataset.value })),
  arrival: (button) => {
    const form = button.form;
    // Both names are needed only when the car is really here.
    if (button.dataset.value === "arrived" && !form.reportValidity()) return;
    save("", () => ({ arrival: button.dataset.value, ...Object.fromEntries(new FormData(form)) }))(button);
  },
  lead: save("", (button) => ({ mark: button.dataset.value, note: button.form.note.value })),
  confirm: save("/confirm", () => ({})),
  confirmation: save("/confirmation", () => ({})),
});

root.addEventListener("submit", (event) => event.preventDefault());
refresh();
if (kind === "contact") setInterval(refresh, 5000);
