import { $, actions, addDays, api, busy, callState, callWhen, date, debounce, dialog, html, mobile, passed, plate, plural, put, time, todayIso } from "../ui.js";
import { bookDialog, confirmBooking, customerPanel, markArrival, recentText } from "./customer.js";

const FILTERS = {
  all: ["All", () => true],
  booked: ["To confirm", (row) => !row.closed && row.status === "booked" && row.arrival === "waiting"],
  confirmed: ["Confirmed", (row) => !row.closed && row.status === "confirmed" && row.arrival === "waiting"],
  arrived: ["Arrived", (row) => row.arrival === "arrived"],
  missed: ["Did not come", (row) => row.arrival === "not_arrived"],
};

function stateText(row) {
  if (row.arrival === "arrived") return "Arrived";
  if (row.arrival === "not_arrived") return "Did not come";
  if (row.status === "confirmed") {
    const called = callWhen(row);
    return called ? `Confirmed. Team called, ${called}` : row.contactStatus === "contacted" ? "Confirmed. Team called" : "Confirmed";
  }
  return callState(row);
}

function carView(row, today, chosen) {
  const waiting = !row.closed && row.arrival === "waiting";
  const kind = row.arrival !== "waiting" ? "arrived" : row.status === "confirmed" ? "confirmed" : "";
  return html`<article class="car ${kind} ${row.customerId === chosen ? "on" : ""}">
    <button type="button" class="name" data-do="open" data-id="${row.customerId}">${row.name}</button>
    <div>${row.model} ${plate(row)}</div>
    <div class="${row.arrival === "not_arrived" || (waiting && row.status === "booked") ? "urgent" : "soft"}">${stateText(row)}${row.assignedName ? `. ${row.assignedName}` : ""}${row.transport === "pickup" ? ". Collect from home" : ""}</div>
    ${row.recent && row.arrival !== "not_arrived" ? html`<div class="small urgent">${recentText(row.recent)}</div>` : ""}
    ${waiting && row.date <= today ? html`<button type="button" class="pri" data-do="arrived" data-id="${row.customerId}">Arrived</button>` : ""}
    ${waiting && row.date > today && row.status === "booked" ? html`<button type="button" class="pri" data-do="confirm" data-id="${row.customerId}">Confirm</button>` : ""}
  </article>`;
}

// Book from the board: first who, then the usual day and time choice.
function whoDialog(day, clock, onDone) {
  let rows = [];
  const box = dialog("Who is it for?", html`<label class="field">Find customer <input type="search" name="q" placeholder="Name, mobile or number plate" autocomplete="off"></label><ul class="log" aria-live="polite"></ul>`);
  const list = $("ul", box);
  $("input", box).addEventListener("input", debounce(async (event) => {
    const q = event.target.value.trim();
    if (q.length < 2) return put(list, "");
    const data = await busy(null, () => api(`/api/customers?q=${encodeURIComponent(q)}`));
    rows = data ? data.rows.slice(0, 8) : [];
    put(list, rows.length ? rows.map((row) => html`<li><span><strong>${row.name}</strong><br>${mobile(row.mobile)} ${plate(row)}</span>${row.booking ? html`<span class="soft">Already booked</span>` : html`<button type="button" class="sec" data-do="pick" data-id="${row.id}">Choose</button>`}</li>`) : html`<li>Nobody matches.</li>`);
  }));
  actions(box, {
    pick: (button) => {
      const row = rows.find((item) => item.id === Number(button.dataset.id));
      box.close();
      busy(null, () => bookDialog(row.id, row.name, { day, clock, onDone }));
    },
  });
}

export function mount(root, { user }) {
  const state = { from: todayIso(), filter: "all" };
  put(
    root,
    html`<div class="head"><div><h1>Bookings</h1><p id="week-range"></p></div>
        <div class="row"><button type="button" class="sec" data-do="week" data-step="-7">Earlier week</button><button type="button" class="sec" data-do="week" data-step="0">This week</button><button type="button" class="sec" data-do="week" data-step="7">Later week</button></div></div>
      <div class="chips" style="margin-top:16px" role="group" aria-label="Show"></div>
      <div class="split" style="margin-top:0"><section aria-label="Week board"><p class="loading">Loading…</p></section><aside class="panel idle" aria-label="Chosen customer"></aside></div>`
  );
  const split = $(".split", root);
  // The board needs the width, so the panel only takes space once a customer is chosen.
  const width = () => (split.style.gridTemplateColumns = panel.id ? "" : "minmax(0, 1fr)");
  const panel = customerPanel($("aside", root), { admin: user.role === "admin", onChange: refresh, onClose: () => refresh() });

  async function refresh() {
    const wanted = state.from;
    const week = await api(`/api/bookings?from=${wanted}`);
    if (wanted !== state.from) return;
    $("aside", root).hidden = !panel.id;
    width();
    const all = week.days.flatMap((day) => day.bookings);
    put($(".chips", root), Object.entries(FILTERS).map(([key, [label, test]]) => html`<button type="button" class="chip" data-do="filter" data-filter="${key}" aria-pressed="${String(state.filter === key)}">${label} ${all.filter(test).length}</button>`));
    $("#week-range", root).textContent = `${date(week.from)} to ${date(week.to)}. Up to ${plural(week.capacity, "car")} each hour${week.dayCapacity ? `, ${week.dayCapacity} in one day` : ""}.`;
    const show = FILTERS[state.filter][1];
    // A booking keeps its place on the board even if that time was later removed in Settings.
    const times = [...new Set([...week.times, ...all.map((row) => row.time)])].sort();
    const days = week.days.filter((day) => !day.closed || day.bookings.length);
    put(
      $("section", root),
      html`<div class="week" style="--days:${days.length};--times:${times.length}">${days.map((day) => {
        const isToday = day.date === week.today;
        return html`<div class="day ${isToday ? "today" : ""} ${day.closed ? "closed" : ""} ${day.date < week.today && state.from === todayIso() && !day.bookings.some((row) => !row.closed) ? "past" : ""}">
          <header><strong>${date(day.date, { weekday: true, short: true })}</strong>${day.closed ? "Closed" : isToday ? "Today" : plural(day.bookings.length, "car")}${!day.closed && day.date >= week.today && state.filter === "all" ? html` <button type="button" class="link small" data-do="add" data-day="${day.date}" data-clock="" aria-label="Book ${date(day.date)}">Book</button>` : ""}</header>
          ${times.map((clock) => {
            const rows = day.bookings.filter((row) => row.time === clock);
            const left = day.left[clock];
            const past = passed({ date: day.date, time: clock });
            const note = day.closed || past || left == null ? "" : left ? `${left} free this hour` : "Full";
            return html`<div class="cell"><p><strong>${time(clock)}</strong><span>${note}</span></p>
              ${rows.filter(show).map((row) => carView(row, week.today, panel.id))}
              ${note && left && state.filter === "all" ? html`<button type="button" class="link small" style="align-self:start" data-do="add" data-day="${day.date}" data-clock="${clock}" aria-label="Book ${date(day.date)} at ${time(clock)}">Book</button>` : ""}</div>`;
          })}
        </div>`;
      })}</div>`
    );
  }

  const quick = (work) => (button) => busy(button, async () => {
    await work(Number(button.dataset.id));
    await refresh();
    panel.refresh();
  });
  actions(root, {
    week: (button) => {
      state.from = Number(button.dataset.step) ? addDays(state.from, Number(button.dataset.step)) : todayIso();
      busy(button, refresh);
    },
    filter: (button) => {
      state.filter = button.dataset.filter;
      busy(null, async () => {
        await refresh();
        $(`[data-filter="${state.filter}"]`, root).focus();
      });
    },
    open: (button) => {
      panel.open(button.dataset.id);
      $("aside", root).hidden = false;
      busy(null, refresh);
    },
    confirm: quick(confirmBooking),
    arrived: quick((id) => markArrival(id, "arrived")),
    add: (button) => whoDialog(button.dataset.day, button.dataset.clock, () => refresh().catch(() => {})),
  });
  return { refresh, ready: refresh() };
}
