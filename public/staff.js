// Opened from the WhatsApp sent to the workshop team. No sign-in: the link is the key.
import { $, actions, api, busy, capital, html, mobile, post, put, slot, telLink, toast } from "./ui.js";

const parts = location.pathname.split("/").filter(Boolean);
const kind = parts[1] === "arrival" ? "arrival" : "contact";
const token = parts[2] || "";
const root = $("main");
const CONTACT = { contacted: "Called", not_contacted: "Could not reach" };
const ARRIVAL = { arrived: "Arrived", not_arrived: "Did not come", waiting: "Not here yet" };

function draw(page) {
  const { customer, booking, confirmation = {} } = page;
  const closed = page.closed || booking.arrival !== "waiting";
  const button = (act, value, label, main) => html`<button type="button" class="${main ? "pri" : "sec"} wide" data-do="${act}" data-value="${value}">${label}</button>`;
  put(
    root,
    html`<header><strong>${page.dealership}</strong><h1>${kind === "arrival" ? "Has the customer come?" : "Call the customer"}</h1></header>
      <div><section><h2>${customer.name}</h2><p>${customer.vehicle}</p><p class="strong" style="font-size:20px;margin-top:8px">${capital(slot(booking))}</p></section>
        ${customer.mobile || closed ? customer.mobile && html`<a class="${kind === "contact" && !closed && booking.contactStatus !== "contacted" ? "pri" : "sec"} wide" href="${telLink(customer.mobile)}">Call ${mobile(customer.mobile)}</a>` : html`<p>No mobile number is saved.</p>`}
        <dl class="facts"><dt>Booking</dt><dd>${{ confirmed: "Confirmed", booked: "Not confirmed yet", completed: "Visit finished", cancelled: "Cancelled", moved: "Moved to another time", lapsed: "Never marked" }[booking.status] || booking.status}</dd><dt>Call</dt><dd>${CONTACT[booking.contactStatus] || "Not marked yet"}</dd><dt>Visit</dt><dd>${ARRIVAL[booking.arrival]}</dd></dl>
        ${closed ? html`<p class="memo">This booking is closed. Nothing more to mark here.</p>` : kind === "arrival"
          ? html`<div style="display:grid;gap:10px">${button("arrival", "arrived", "Arrived", true)}${button("arrival", "not_arrived", "Did not come")}</div>`
          : html`<div style="display:grid;gap:10px"><h3>After the call</h3><div class="two">${button("contact", "contacted", "I called them")}${button("contact", "not_contacted", "Could not reach")}</div></div>`}
        ${kind === "contact" && confirmation.sent ? html`<p class="strong">The confirmation WhatsApp was sent.</p>` : ""}
        ${kind === "contact" && !confirmation.sent && confirmation.canSend ? html`<button type="button" class="pri wide" data-do="confirmation">Send confirmation WhatsApp</button>` : ""}</div>`
  );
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
  arrival: save("", (button) => ({ arrival: button.dataset.value })),
  confirmation: save("/confirmation", () => ({})),
});

api(`/api/staff/${kind}/${token}`).then(draw).catch((error) => put($("main > div"), html`<p class="error">${error.message}</p>`));
