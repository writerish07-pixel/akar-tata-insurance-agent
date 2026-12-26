// What a CRE sees: only the customers given to them.
import { $, actions, api, busy, capital, date, debounce, due, html, mobile, nearDate, passed, plate, plural, put, slot, stampDate, stampTime, telLink, time, todayIso } from "../ui.js";
import { customerPanel, markArrival, recentText } from "./customer.js";
import { spell } from "./spell.js";

const quote = (text) => (text ? `“${text}”` : "");

// The reason on the left of the Call button. The server decides which one applies.
function reason(row) {
  const { task } = row;
  if (!task) return { why: row.booking ? `Booked ${slot(row.booking)}` : due(row), sub: row.booking ? visitState(row.booking) : row.lastCall ? `${row.lastCall.label}, ${stampDate(row.lastCall.at, { short: true })}` : "" };
  const booked = row.booking ? `Booked ${slot(row.booking)}` : due(row);
  switch (task.kind) {
    case "callback":
      return task.again ? { why: "Call again", sub: `Could not reach them last time. ${booked}`, urgent: true } : { why: "Call back now", sub: task.clock ? `Asked you to ring at ${time(task.clock)}` : "Asked for a call today", urgent: true };
    case "later":
      return { why: `Call at ${task.at ? stampTime(task.at) : time(task.clock)}`, sub: task.at ? `Could not reach them. ${booked}` : "They asked for this time" };
    case "unhappy":
      return { why: `Rated ${task.rating} of 5`, sub: quote(task.text) || "No comment. Ask what went wrong", urgent: true };
    case "lead":
      return { why: "New customer from the desk", sub: quote(task.text) || capital(task.reason.replace(/\d{4}-\d\d-\d\d/, (iso) => date(iso))) || due(row), urgent: true };
    case "confirm":
      return { why: "New booking, confirm it", sub: capital(slot(row.booking)) };
    case "reply":
      return { why: "Wrote on WhatsApp", sub: quote(task.text) };
    case "noshow":
      return { why: "Did not come", sub: capital(slot(row.noShow)), urgent: true };
    default:
      return { why: row.unmarkedVisit ? "Did they come?" : due(row), sub: row.unmarkedVisit ? `Booked ${slot(row.unmarkedVisit)}` : row.lastCall ? `Last call ${stampDate(row.lastCall.at, { short: true })}` : "Not called yet" };
  }
}

const visitState = (booking) => (booking.arrival === "arrived" ? "Arrived" : booking.status === "confirmed" ? "Confirmed" : "Not confirmed yet");

const callRow = (row) => {
  const { why, sub, urgent } = reason(row);
  return html`<li>
    <div><button type="button" class="name" data-do="open" data-id="${row.id}">${row.name}</button><br>${row.model} ${plate(row)}</div>
    <div class="why"><span class="strong ${urgent ? "urgent" : ""}">${why}</span><span class="small soft">${sub}</span></div>
    ${row.task?.kind === "reply" ? html`<a class="pri" href="#chats/${row.id}" aria-label="Reply to ${row.name}">Reply</a>` : row.mobile && !row.mobileBad ? html`<a class="pri" href="${telLink(row.mobile)}" data-do="call" data-id="${row.id}" aria-label="Call ${row.name}">Call</a>` : html`<button type="button" class="sec" data-do="open" data-id="${row.id}">Open</button>`}
  </li>`;
};

function arrivalRow(row, { day = false } = {}) {
  const { booking } = row;
  const waiting = booking.arrival !== "arrived";
  const late = waiting && passed(booking);
  const people = [booking.advisorName && `Advisor ${booking.advisorName}`, booking.mechanicName && `mechanic ${booking.mechanicName}`].filter(Boolean).join(", ");
  return html`<li>
    <strong>${day || booking.date === todayIso() ? "" : html`${date(booking.date, { short: true })}<br>`}${time(booking.time)}</strong>
    <div><button type="button" class="name" data-do="open" data-id="${row.id}">${row.name}</button>, ${row.model}${people ? html`<br><span class="small soft">${people}</span>` : ""}${late ? html`<br><span class="small urgent">Booked time has passed</span>` : ""}${row.recent ? html`<br><span class="small urgent">${recentText(row.recent)}</span>` : ""}</div>
    ${waiting && booking.date <= todayIso() ? html`<button type="button" class="${late ? "pri" : "sec"}" data-do="arrived" data-id="${row.id}" aria-label="${row.name} has arrived">Arrived</button>` : html`<span class="soft">${visitState(booking)}</span>`}
  </li>`;
}

// Every CRE page has the same drawer for one customer.
function frame(root, head, load) {
  put(root, html`${head}<div data-body><p class="loading">Loading…</p></div><aside class="drawer idle" aria-label="Chosen customer"></aside>`);
  const body = $("[data-body]", root);
  let shown = "";
  const refresh = async () => {
    const view = await load();
    // Redrawing would take the focus away, so only when something changed.
    if (view == null || String(view) === shown) return;
    shown = String(view);
    put(body, view);
  };
  const panel = customerPanel($("aside", root), { mine: true, onChange: () => refresh().catch(() => {}) });
  actions(root, {
    open: (button) => panel.open(button.dataset.id),
    // The phone app opens by itself. The customer is ready for the result when they come back.
    call: (button) => panel.open(button.dataset.id),
    arrived: (button) => busy(button, async () => {
      await markArrival(Number(button.dataset.id), "arrived");
      await refresh();
      panel.refresh();
    }),
  });
  return { refresh: async () => {
    await refresh();
    await panel.refresh();
  }, reload: refresh };
}

export const day = {
  mount(root, { onCounts }) {
    let filter = "all";
    const page = frame(root, html`<div class="head"><div><h1>My day</h1><p>${date(todayIso(), { weekday: true })}. Only customers given to you.</p></div></div>`, async () => {
      const data = await api("/api/my/day");
      onCounts(data.counts);
      const { counts, numbers } = data;
      $("h1", root).textContent = counts.all ? `${plural(counts.all, "customer needs", "customers need")} you today` : "No calls waiting";
      const rows = data.calls.filter((row) => filter === "all" || row.task.kind === filter);
      const tiles = [["all", counts.all, "Calls to make"], ["callback", counts.callback, "Call back now"], ["arriving", counts.arriving, "Arriving today"], ["unhappy", counts.unhappy, "Unhappy customers"]];
      return html`<div class="queues figures" role="group" aria-label="Show">${tiles.map(([key, value, label]) => (key === "arriving" ? html`<button type="button" data-do="arrivals"><strong>${value}</strong><span>${label}</span></button>` : html`<button type="button" data-do="filter" data-filter="${key}" aria-pressed="${String(filter === key)}"><strong>${value}</strong><span>${label}</span></button>`))}</div>
        <div class="my-day"><section aria-labelledby="next-title"><h2 id="next-title">${filter === "callback" ? "Call back now" : filter === "unhappy" ? "Unhappy customers" : "Do this next"}</h2>
          ${rows.length ? html`<ul class="my-calls">${rows.map(callRow)}</ul>` : html`<p class="empty">${data.customers ? "Nobody is waiting for a call here." : "No customers have been given to you yet."}</p>`}</section>
        <div><section id="arrivals" tabindex="-1"><h2>Arriving today</h2>${data.arriving.length ? html`<ul class="my-cars">${data.arriving.map((row) => arrivalRow(row))}</ul>` : html`<p class="empty">Nobody is booked for today.</p>`}</section>
        ${monthBox(numbers)}</div></div>`;
    });
    actions(root, {
      filter: (button) => {
        filter = button.dataset.filter;
        busy(null, async () => {
          await page.reload();
          $(`[data-filter="${filter}"]`, root)?.focus();
        });
      },
      arrivals: () => {
        $("#arrivals", root).scrollIntoView({ block: "start" });
        $("#arrivals", root).focus({ preventScroll: true });
      },
    });
    return { refresh: page.refresh, ready: page.reload() };
  },
};

const meter = (label, part, whole) =>
  html`<li><span>${label}</span><strong>${part} of ${whole}</strong><span class="meter" aria-hidden="true"><i style="width:${whole ? Math.min(100, Math.round((part / whole) * 100)) : 0}%"></i></span></li>`;

function monthBox({ bookings, leads, rating }) {
  return html`<section class="my-month"><h2>My last 30 days</h2><ul>
    ${meter("Customers reached", bookings.connected + leads.called, bookings.assigned + leads.given)}
    ${meter("Bookings confirmed", bookings.confirmed, bookings.assigned)}
    ${meter("Customers who came", bookings.arrived, bookings.arrived + bookings.noShow)}
    <li><span>Customer rating</span><strong>${rating.average == null ? "None yet" : `${rating.average} of 5`}</strong></li></ul></section>`;
}

export const customers = {
  mount(root) {
    let q = "";
    let count = 1;
    const page = frame(
      root,
      html`<div class="head"><div><h1>My customers</h1><p>Everyone the desk has given to you.</p></div><label><span class="sr">Find my customer</span><input class="search" type="search" placeholder="Name, mobile or number plate"></label></div>`,
      async () => {
        const asked = `${q}|${count}`;
        const data = await api(`/api/my/customers?q=${encodeURIComponent(q)}&page=${count}`);
        if (asked !== `${q}|${count}`) return null;
        return html`<p class="soft" style="margin-top:16px" aria-live="polite">${plural(data.total, "customer")}${q ? " found" : ""}</p>
          ${data.rows.length ? html`<ul class="my-calls">${data.rows.map(callRow)}</ul>` : html`<p class="empty">${q ? `None of your customers match “${q}”.` : "No customers have been given to you yet."}</p>`}
          ${data.total > data.rows.length ? html`<p style="margin-top:14px"><button type="button" class="sec" data-do="more">Show more (${data.total - data.rows.length} left)</button></p>` : ""}`;
      }
    );
    actions(root, { more: () => {
      count += 1;
      busy(null, page.reload);
    } });
    $(".search", root).addEventListener("input", debounce((event) => {
      q = event.target.value.trim();
      count = 1;
      busy(null, page.reload);
    }));
    return { refresh: page.refresh, ready: page.reload() };
  },
};

export const bookings = {
  mount(root) {
    const page = frame(root, html`<div class="head"><div><h1>My bookings</h1><p>Open bookings of your customers, soonest first.</p></div></div>`, async () => {
      const { rows } = await api("/api/my/bookings");
      const days = [...new Set(rows.map((row) => row.booking.date))];
      return rows.length
        ? html`${days.map((iso) => html`<section class="section"><h2>${capital(nearDate(iso))}</h2><ul class="my-cars">${rows.filter((row) => row.booking.date === iso).map((row) => arrivalRow(row, { day: true }))}</ul></section>`)}`
        : html`<p class="empty">None of your customers has an open booking.</p>`;
    });
    return { refresh: page.refresh, ready: page.reload() };
  },
};

export const numbers = {
  mount(root) {
    let days = 30;
    let shown = "";
    put(
      root,
      html`<div class="head"><div><h1>My numbers</h1><p>The admin sees the same figures.</p></div><div class="chips" role="group" aria-label="Period">${[7, 30, 90].map((n) => html`<button type="button" class="chip" data-do="days" data-days="${n}" aria-pressed="${String(n === days)}">${n} days</button>`)}</div></div><div data-body><p class="loading">Loading…</p></div>`
    );
    async function refresh() {
      const data = await api(`/api/my/numbers?days=${days}`);
      if (data.days !== days || JSON.stringify(data) === shown) return;
      shown = JSON.stringify(data);
      const { bookings: own, leads, rating } = data;
      put(
        $("[data-body]", root),
        html`<div class="steps section">
          <div><h2>Bookings given to you</h2><dl class="facts"><dt>Given</dt><dd>${own.assigned}</dd><dt>Reached on a call</dt><dd>${own.connected}</dd><dt>Could not reach</dt><dd>${own.couldNotReach}</dd><dt>Not called yet</dt><dd>${own.notMarked}</dd><dt>Confirmed</dt><dd>${own.confirmed}</dd><dt>Came</dt><dd>${own.arrived}</dd><dt>Did not come</dt><dd>${own.noShow}</dd><dt>Cancelled</dt><dd>${own.cancelled}</dd><dt>Average time until your call</dt><dd>${spell(own.avgCallTatMs)}</dd></dl></div>
          <div><h2>Customers given to you to call</h2><dl class="facts"><dt>Given</dt><dd>${leads.given}</dd><dt>Reached</dt><dd>${leads.called}</dd><dt>Could not reach</dt><dd>${leads.notReached}</dd><dt>Not called yet</dt><dd>${leads.notMarked}</dd><dt>Booked after</dt><dd>${leads.booked}</dd></dl></div>
          <div><h2>Ratings from your customers</h2><dl class="facts"><dt>Average</dt><dd>${rating.average == null ? "None yet" : `${rating.average} of 5`}</dd><dt>Ratings</dt><dd>${rating.rated}</dd><dt>Unhappy, 3 or less</dt><dd class="${rating.unhappy ? "urgent" : ""}">${rating.unhappy}</dd></dl></div>
        </div>`
      );
    }
    actions(root, { days: (button) => {
      days = Number(button.dataset.days);
      root.querySelectorAll("[data-days]").forEach((item) => item.setAttribute("aria-pressed", String(item === button)));
      busy(null, refresh);
    } });
    return { refresh, ready: refresh() };
  },
};
