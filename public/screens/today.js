import { $, actions, ago, api, busy, callState, date, debounce, due, html, mobile, nearDate, plate, plural, put, slot, stampDate, telLink, templateLabel, time, todayIso } from "../ui.js";
import { bindBulkPicks, bulkDeleteBar, confirmBulkDelete, confirmSendAll, keepPicks, pickBox } from "./bulk.js";
import { confirmBooking, customerPanel, editDialog, markArrival, panelHint, problemDialog } from "./customer.js";

const QUEUES = [
  ["all", "Everything"],
  ["reply", "Waiting for a reply"],
  ["confirm", "Bookings to confirm"],
  ["arriving", "Arriving today"],
  ["call", "Overdue, call now"],
  ["failed", "Messages that failed"],
];

function reason(row, queue) {
  const show = queue !== "all" && row.queues.includes(queue) ? queue : row.queues[0];
  if (show === "reply") return { why: `“${row.lastInbound.body}”`, sub: `Waiting ${ago(row.lastInbound.at)}`, act: "reply", label: "Reply", main: true };
  if (show === "confirm") {
    const called = [callState(row.booking), row.booking.assignedName].filter(Boolean).join(", ");
    return { why: `Booked ${slot(row.booking)}`, sub: called, act: "confirm", label: "Confirm booking", main: true };
  }
  if (show === "arriving") {
    if (row.booking.date < todayIso()) return { why: "Did they come?", sub: `Booked ${slot(row.booking)}`, act: "open", label: "Mark visit", tone: "urgent" };
    return { why: `Due in at ${time(row.booking.time)}`, sub: row.booking.transport === "pickup" ? "Collect from home" : "Not here yet", act: "arrived", label: "Mark arrived", main: true };
  }
  if (show === "call") {
    if (row.booking?.callbackOpen) {
      return { why: row.booking.callbackDue ? "Call back now" : "Call back every 15 minutes", sub: [callState(row.booking), row.booking.assignedName].filter(Boolean).join(", "), act: "call", label: "Call", tone: "urgent" };
    }
    const last = row.unmarkedVisit && !row.callbackDue ? `Booked ${slot(row.unmarkedVisit)}` : row.lastCall ? `${row.lastCall.label}, ${stampDate(row.lastCall.at, { short: true })}` : row.lastDueSentAt ? `Last reminder ${stampDate(row.lastDueSentAt, { short: true })}` : "No reminder sent yet";
    const why = row.callbackDue ? `Asked for a call today${row.lastCall?.callbackTime ? ` at ${time(row.lastCall.callbackTime)}` : ""}` : row.noShow ? `Did not come ${nearDate(row.noShow.date)}` : row.unmarkedVisit ? "Did they come?" : due(row);
    return { why: row.callbackDue && row.lastCall?.result === "no_answer" ? "Try calling again" : why, sub: last, act: "call", label: "Call", tone: "urgent" };
  }
  if (show === "failed") return { why: `${row.sendProblem.templateName ? templateLabel(row.sendProblem.templateName) : "Reply"} not delivered`, sub: row.sendProblem.error, act: "problem", label: "See problem", tone: "urgent" };
  return { why: row.booking ? `Booked ${slot(row.booking)}` : due(row), sub: row.booking ? [callState(row.booking), row.booking.assignedName].filter(Boolean).join(", ") : row.dueDate ? date(row.dueDate) : "", act: "open", label: "Open" };
}

function rowView(row, queue, chosen, picks) {
  const { why, sub, act, label, main, tone = "" } = reason(row, queue);
  const button = act === "call"
    ? html`<a class="sec wide" href="${telLink(row.mobile)}" data-do="call" data-id="${row.id}">Call</a>`
    : html`<button type="button" class="${main ? "pri" : "sec"} wide" data-do="${act}" data-id="${row.id}">${label}</button>`;
  return html`<li class="${row.id === chosen ? "on" : ""}">
    <div>${picks ? pickBox(row.id) : ""}</div>
    <div class="who"><button type="button" class="name" data-do="open" data-id="${row.id}">${row.name}</button><br><span class="small soft">${mobile(row.mobile) || "No number"}</span></div>
    <div class="vehicle">${row.model} ${plate(row)}</div>
    <div class="why"><span class="strong ${tone}">${why}</span><span class="small soft">${sub}</span></div>
    <div>${button}</div>
  </li>`;
}

export function mount(root, { arg, user, onCounts }) {
  const state = { queue: QUEUES.some(([key]) => key === arg) ? arg : "all", q: "", page: 1, rows: [] };
  put(
    root,
    html`<div class="head">
        <div><h1 id="today-title">Today</h1><p>${date(todayIso(), { weekday: true })}. Most urgent first.</p></div>
        <div class="row"><label><span class="sr">Search all customers</span><input class="search" type="search" placeholder="Name, mobile or number plate"></label>
        <button type="button" class="sec" data-do="remind-all">Send reminder to all customers</button>
        <button type="button" class="pri" data-do="add">Add customer</button></div>
      </div>
      <div class="queues" role="group" aria-label="Work lists"></div>
      <div data-team></div>
      <div data-bulk></div>
      <div class="split"><section aria-label="Work list" aria-live="polite"><p class="loading">Loading…</p></section><aside class="panel idle" aria-label="Chosen customer">${panelHint}</aside></div>`
  );
  const list = $("section", root);
  const panel = customerPanel($("aside", root), { admin: user.role === "admin", onChange: refresh, onClose: mark });

  function mark() {
    list.querySelectorAll("li").forEach((li) => li.classList.toggle("on", Number($("[data-id]", li)?.dataset.id) === panel.id));
  }

  async function refresh() {
    const asked = `${state.queue}|${state.q}|${state.page}`;
    const data = await api(`/api/today?queue=${state.queue}&page=${state.page}&q=${encodeURIComponent(state.q)}`);
    if (asked !== `${state.queue}|${state.q}|${state.page}`) return;
    state.rows = data.rows;
    onCounts(data.counts);
    $("#today-title", root).textContent = data.counts.all ? `${plural(data.counts.all, "customer needs", "customers need")} you today` : "All done for today";
    put(
      $(".queues", root),
      QUEUES.map(([key, label]) => html`<button type="button" data-do="queue" data-queue="${key}" aria-pressed="${String(!state.q && state.queue === key)}"><strong>${data.counts[key]}</strong><span>${label}</span></button>`)
    );
    put(
      $("[data-team]", root),
      data.teamFailed.length
        ? html`<div class="memo" style="margin:18px 0"><strong>The team did not get the WhatsApp about ${plural(data.teamFailed.length, "booking")}. Tell them yourself.</strong><div class="row" style="gap:0 20px">${data.teamFailed.slice(0, 5).map((row) => html`<span><button type="button" class="link" data-do="open" data-id="${row.id}">${row.name}</button>, ${slot(row)}</span>`)}</div></div>`
        : ""
    );
    const empty = !data.customers
      ? html`<p class="empty">There are no customers yet. <a href="#customers">Upload your customer list</a> to begin.</p>`
      : state.q
        ? html`<p class="empty">Nobody matches “${state.q}”.</p>`
        : html`<p class="empty">Nothing waiting here.</p>`;
    const restorePicks = keepPicks(root);
    put($("[data-bulk]", root), data.rows.length && user.role === "admin" ? bulkDeleteBar(0) : "");
    put(
      list,
      html`${state.q ? html`<p class="soft">${plural(data.total, "customer")} found</p>` : ""}
        ${data.rows.length ? html`<ul class="work">${data.rows.map((row) => rowView(row, state.queue, panel.id, user.role === "admin"))}</ul>` : empty}
        ${data.total > data.rows.length ? html`<p style="margin-top:14px"><button type="button" class="sec" data-do="more">Show more (${data.total - data.rows.length} left)</button></p>` : ""}`
    );
    restorePicks();
  }

  const find = (button) => state.rows.find((row) => row.id === Number(button.dataset.id));
  const open = (button) => {
    const id = Number(button.dataset.id);
    panel.open(id);
    mark();
  };
  const quick = (work) => (button) => busy(button, async () => {
    await work(Number(button.dataset.id));
    await refresh();
    panel.refresh();
  });
  const reload = () => refresh().catch(() => {});

  actions(root, {
    open,
    queue: (button) => {
      state.queue = button.dataset.queue;
      state.q = "";
      state.page = 1;
      $(".search", root).value = "";
      busy(null, async () => {
        await refresh();
        $(`[data-queue="${state.queue}"]`, root)?.focus();
      });
    },
    more: () => {
      state.page += 1;
      busy(null, refresh);
    },
    add: () => editDialog(null, { onDone: reload }),
    "remind-all": () => confirmSendAll({ onDone: reload }),
    "bulk-delete": () => confirmBulkDelete(root, { onDone: reload }),
    reply: (button) => (location.hash = `#chats/${button.dataset.id}`),
    confirm: quick(confirmBooking),
    arrived: quick((id) => markArrival(id, "arrived")),
    // The phone app opens by itself. The panel is ready for the result when staff come back.
    call: open,
    problem: (button) => problemDialog(find(button), reload),
  });
  bindBulkPicks(root);
  $(".search", root).addEventListener("input", debounce((event) => {
    state.q = event.target.value.trim();
    state.page = 1;
    busy(null, refresh);
  }));

  return { refresh: async () => {
    await refresh();
    await panel.refresh();
  }, ready: refresh() };
}
