const token = location.pathname.split("/").filter(Boolean).pop();
const meta = document.getElementById("book-meta");
const dayRoot = document.getElementById("day-slots");
const timeRoot = document.getElementById("time-slots");
const confirmBtn = document.getElementById("confirm-booking");
const statusEl = document.getElementById("book-status");

let selectedDay = "";
let selectedTime = "";
let slots = { days: [], times: [], taken: [] };

function updateConfirm() {
  confirmBtn.disabled = !(selectedDay && selectedTime);
}

function formatDay(iso) {
  const date = new Date(`${iso}T00:00:00Z`);
  return date.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}

function renderSlots() {
  dayRoot.innerHTML = slots.days
    .map(
      (day) =>
        `<button type="button" data-day="${day}" class="${day === selectedDay ? "active" : ""}">${formatDay(day)}</button>`
    )
    .join("");
  timeRoot.innerHTML = slots.times
    .map((time) => {
      const taken = selectedDay && slots.taken.includes(`${selectedDay} ${time}`);
      return `<button type="button" data-time="${time}" class="${time === selectedTime ? "active" : ""}" ${taken ? "disabled" : ""}>${time}${taken ? " · booked" : ""}</button>`;
    })
    .join("");
  updateConfirm();
}

async function load() {
  const response = await fetch(`/api/book/${token}`);
  const data = await response.json();
  if (!response.ok) {
    meta.textContent = data.error || "This booking link is not valid.";
    return;
  }
  const customer = data.customer;
  meta.textContent = `${customer.name} · ${customer.model} · ${customer.registration || customer.chassis} · ${data.dealership}`;
  if (data.booking) {
    const bookingStatus = data.booking.status === "confirmed" ? "Confirmed" : "Booked";
    statusEl.textContent = `${bookingStatus} for ${data.booking.slot_date} at ${data.booking.slot_time}.`;
  }
  slots = data.slots;
  renderSlots();
}

dayRoot.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-day]");
  if (!btn) return;
  selectedDay = btn.dataset.day;
  selectedTime = "";
  renderSlots();
});

timeRoot.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-time]");
  if (!btn || btn.disabled) return;
  selectedTime = btn.dataset.time;
  renderSlots();
});

confirmBtn.addEventListener("click", async () => {
  const response = await fetch(`/api/book/${token}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ date: selectedDay, time: selectedTime }),
  });
  const data = await response.json();
  if (!response.ok) {
    statusEl.textContent = data.error || "Could not save the booking.";
    return;
  }
  statusEl.textContent = `Booked for ${data.date} at ${data.time}. The workshop will confirm this slot.`;
  confirmBtn.disabled = true;
});

load();
