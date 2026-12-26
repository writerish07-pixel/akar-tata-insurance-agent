// Admin dashboard: what the reminders brought in, what is broken, and who did what.
import { $, actions, api, busy, date, dialog, html, mobile, number, plural, post, put, sendStatus, stampDate, stampTime, templateLabel } from "../ui.js";
import { bindBulkPicks, bulkDeleteBar, confirmBulkDelete, confirmSendAll, keepPicks, pickBox } from "./bulk.js";

const percent = (part, whole) => (whole ? `${Math.round((part / whole) * 100)}%` : "0%");

function tat(ms) {
  if (ms == null) return "—";
  const minutes = Math.max(0, Math.round(ms / 60000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 48) return rest ? `${hours} h ${rest} min` : `${hours} h`;
  const days = Math.floor(hours / 24);
  return `${days} d ${hours % 24} h`;
}

export const givenTable = (rows) =>
  rows.length
    ? html`<h3 style="margin-top:18px">Customers given to a CRE to call</h3><div class="scroll"><table><thead><tr><th>CRE</th><th class="num">Given</th><th class="num">Spoke</th><th class="num">Could not reach</th><th class="num">Not marked</th><th class="num">Booked after</th></tr></thead><tbody>${rows.map((row) => html`<tr><th scope="row">${row.name}</th><td class="num">${row.given}</td><td class="num">${row.called}</td><td class="num">${row.notReached}</td><td class="num">${row.notMarked}</td><td class="num">${row.booked}</td></tr>`)}</tbody></table></div>`
    : "";

const attended = (row) => html`${row.advisor || "Not recorded"}<br><span class="soft">${row.mechanic || "Not recorded"}</span>`;

const peopleTable = (rows, label) =>
  rows.length
    ? html`<div class="scroll"><table><thead><tr><th>${label}</th><th class="num">Cars</th><th class="num">Rated</th><th class="num">Average</th><th class="num">Unhappy</th><th class="num">Came back</th></tr></thead><tbody>${rows.map((row) => html`<tr><th scope="row">${row.name}</th><td class="num">${row.cars}</td><td class="num">${row.rated}</td><td class="num">${row.average ?? "None yet"}</td><td class="num ${row.unhappy ? "urgent strong" : ""}">${row.unhappy}</td><td class="num ${row.cameBack ? "urgent strong" : ""}">${row.cameBack}</td></tr>`)}</tbody></table></div>`
    : html`<p class="soft">No cars in this period.</p>`;

function repeatsView(rows) {
  const counted = rows.filter((row) => !row.clearedBy);
  return html`<section class="section" id="repeats"><h2>Cars that came back within 30 days</h2>
    <p class="soft" style="margin-bottom:8px">Each one counts for the people who worked on the earlier visit. If it came for something else, take it out.</p>
    ${rows.length
      ? html`<div class="scroll"><table><thead><tr><th>Customer</th><th>Earlier visit</th><th>Came back</th><th>Worked on it earlier</th><th></th></tr></thead><tbody>${[...counted, ...rows.filter((row) => row.clearedBy)].map((row) => html`<tr><th scope="row"><a href="#chats/${row.customerId}">${row.name}</a><br><span class="small soft" style="font-weight:400">${row.model} ${row.registration}</span></th><td>${date(row.visit, { short: true })}</td><td>${date(row.back, { short: true })}<br><span class="${row.clearedBy ? "soft" : "urgent"}">after ${plural(row.days, "day")}</span></td><td>${attended(row)}</td><td>${row.clearedBy ? html`<span class="soft">Not counted, ${row.clearedBy}</span><br><button type="button" class="link" data-do="repeat" data-id="${row.id}" data-counts="1">Count it</button>` : html`<button type="button" class="sec" data-do="repeat" data-id="${row.id}">Different problem</button>`}</td></tr>`)}</tbody></table></div>`
      : html`<p class="soft">None in this period.</p>`}
  </section>`;
}

function serviceView(service) {
  return html`<section class="section" id="unhappy"><h2>Unhappy customers to call</h2>
      ${service.unhappy.length
        ? html`<div class="scroll"><table><thead><tr><th>Customer</th><th>Rating</th><th>What they said</th><th>Advisor and mechanic</th><th></th></tr></thead><tbody>${service.unhappy.map((row) => html`<tr><th scope="row"><a href="#chats/${row.customerId}">${row.name}</a><br><span class="small soft" style="font-weight:400">${row.model} ${row.registration}<br>Visit ${date(row.visit, { short: true })}</span></th><td class="urgent strong">${row.rating} of 5</td><td>${row.comment || html`<span class="soft">No comment</span>`}</td><td>${attended(row)}</td><td><button type="button" class="sec" data-do="solve" data-id="${row.id}">Mark solved</button></td></tr>`)}</tbody></table></div>`
        : html`<p class="soft">${service.on || service.rated ? "Nobody is waiting. Anyone who gives 3 or less is listed here." : html`Ratings are switched off. <a href="#settings/reminders">Switch them on</a> after WhatsApp approves the message.`}</p>`}
    </section>
    ${repeatsView(service.repeats)}
    <section class="section"><div class="row between"><h2>Service quality</h2><a href="#scorecard">Monthly scorecard</a></div>
      <div class="steps">
        <div><h3>Ratings</h3><dl class="facts"><dt>Cars that came</dt><dd>${number(service.cars)}</dd><dt>Asked for a rating</dt><dd>${number(service.asked)}</dd><dt>Gave a rating</dt><dd>${number(service.rated)}</dd><dt>Average</dt><dd>${service.average == null ? "None yet" : `${service.average} of 5`}</dd>${service.notRecorded ? html`<dt>Advisor or mechanic missing</dt><dd>${number(service.notRecorded)}</dd>` : ""}</dl></div>
        <div><h3>Service advisors</h3>${peopleTable(service.advisors, "Advisor")}</div>
        <div><h3>Mechanics</h3>${peopleTable(service.mechanics, "Mechanic")}</div>
      </div>
      ${service.latest.length ? html`<details style="margin-top:14px"><summary class="strong">All ratings in this period</summary><div class="scroll"><table><thead><tr><th>Customer</th><th class="num">Rating</th><th>What they said</th><th>Advisor and mechanic</th><th>Booking given to</th></tr></thead><tbody>${service.latest.map((row) => html`<tr><th scope="row"><a href="#chats/${row.customerId}">${row.name}</a></th><td class="num">${row.rating}</td><td>${row.comment}${row.solvedAt ? html`<br><span class="soft">Solved by ${row.solvedBy}</span>` : ""}</td><td>${attended(row)}</td><td>${row.cre}</td></tr>`)}</tbody></table></div></details>` : ""}
    </section>`;
}

function columns(series, key, label) {
  const width = 640;
  const height = 200;
  const base = height - 34;
  const top = Math.max(1, ...series.map((row) => row[key]));
  const step = width / series.length;
  const bar = Math.min(24, Math.max(2, step - 2));
  const marks = [0, Math.floor((series.length - 1) / 2), series.length - 1];
  return html`<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${label} per day, highest ${top}">
    <line x1="0" x2="${width}" y1="${base}" y2="${base}"></line><line x1="0" x2="${width}" y1="18" y2="18"></line><text x="0" y="13">${top}</text>
    ${series.map((row, i) => {
      const tall = (row[key] / top) * (base - 18);
      const x = i * step + (step - bar) / 2;
      const round = Math.min(4, bar / 2, tall);
      const shape = `M${x} ${base}V${base - tall + round}Q${x} ${base - tall} ${x + round} ${base - tall}H${x + bar - round}Q${x + bar} ${base - tall} ${x + bar} ${base - tall + round}V${base}Z`;
      return html`<g data-tip="${date(row.date, { weekday: true, short: true })}: ${plural(row[key], label.toLowerCase().replace(/s$/, ""))}"><rect class="hit" x="${i * step}" y="0" width="${step}" height="${base}"></rect>${tall ? html`<path class="bar" d="${shape}"></path>` : ""}</g>`;
    })}
    ${marks.map((i, n) => html`<text x="${n === 0 ? 0 : n === 1 ? i * step + step / 2 : width}" y="${height - 8}" text-anchor="${["start", "middle", "end"][n]}">${date(series[i].date, { short: true })}</text>`)}
  </svg>`;
}

function problems(overview) {
  const { connections, settings } = overview;
  const live = connections.whatsapp.live;
  return [
    live && !overview.webhookProtected && ["Anyone who knows the address can post fake replies to the WhatsApp webhook.", "#settings/connections", "How to protect it"],
    !overview.teamNumbers && ["No team WhatsApp number is saved, so nobody is told about new bookings.", "#settings/team", "Add a number"],
    ["advisor", "mechanic"].some((role) => !overview.workshopStaff.some((person) => person.role === role)) && ["Service advisor and mechanic names are not filled in, so cars arrive without a record of who attended them.", "#settings/team", "Add names"],
    overview.storage.warning && ["The next app update will erase all customers, bookings and logins, because the server has no permanent disk.", "#settings/uploads", "See how to fix it"],
    overview.sampleCustomers > 0 && live && [`${plural(overview.sampleCustomers, "made-up sample customer")} still in the list.`, "#settings/uploads", "Remove them"],
    /127\.0\.0\.1|localhost/.test(settings.publicBaseUrl) && ["Booking links point to this computer only, so customers cannot open them.", "#settings/workshop", "Set the web address"],
    overview.staffAlertSends.some((row) => row.status === "failed") && ["Some WhatsApps to the team failed.", "#settings/team", "See them"],
  ].filter(Boolean);
}

export function mount(root) {
  let days = 30;
  let shown = null;
  put(
    root,
    html`<div class="head"><div><h1>Dashboard</h1><p>How reminders, bookings and visits are going.</p></div><div class="row"><button type="button" class="sec" data-do="remind-all">Send reminder to all customers</button><div class="chips" role="group" aria-label="Period">${[7, 30, 90].map((count) => html`<button type="button" class="chip" data-do="days" data-days="${count}" aria-pressed="${String(count === days)}">${count} days</button>`)}</div></div></div><div data-body><p class="loading">Loading…</p></div><div id="tip" hidden></div>`
  );
  const body = $("[data-body]", root);

  async function refresh() {
    const [report, overview, customers] = await Promise.all([api(`/api/reports?days=${days}`), api("/api/overview"), api("/api/customers?status=all&page=1")]);
    if (report.days !== days) return;
    // Redrawing closes open tables, so leave the page alone when nothing changed.
    const key = JSON.stringify([report, overview, customers.rows.map((row) => row.id)]);
    if (key === shown) return;
    shown = key;
    const { now, reminders, visits } = report;
    const { bookings, counts } = overview;
    const fixes = problems(overview);
    const finished = visits.arrived + visits.noShow;
    const figures = [
      ["#today", counts.all, "Customers needing you today"],
      ["#customers/overdue", now.overdue, "Overdue for service"],
      ["#customers/due", now.due, "Due soon"],
      ["#bookings", now.booked, "Booked now"],
      ["#today/failed", counts.failed, "Messages that failed"],
      ["#customers", now.customers, "Customers in all"],
    ];
    const restorePicks = keepPicks(root);
    put(
      body,
      html`${fixes.length ? html`<section class="section fix"><h2>Needs fixing</h2><ul>${fixes.map(([text, link, label]) => html`<li><span>${text}</span><a class="strong" href="${link}">${label}</a></li>`)}</ul></section>` : ""}
      <section class="section" aria-label="Right now"><div class="queues figures" style="margin-top:0">${figures.map(([link, value, label]) => html`<a href="${link}"><strong>${number(value)}</strong><span>${label}</span></a>`)}</div></section>
      <section class="section"><h2>Last ${report.days} days</h2>
        <div class="steps">
          <div><h3>Reminders to bookings</h3><dl class="facts"><dt>Reminders sent</dt><dd>${number(reminders.sent)}</dd><dt>Customers reached</dt><dd>${number(reminders.people)}</dd><dt>Booked after a reminder</dt><dd>${number(reminders.booked)} (${percent(reminders.booked, reminders.people)})</dd><dt>Not delivered</dt><dd class="${reminders.failed ? "urgent" : ""}">${number(reminders.failed)}</dd></dl></div>
          <div><h3>Bookings to visits</h3><dl class="facts"><dt>Bookings made</dt><dd>${number(report.bookings)}</dd><dt>Came in</dt><dd>${number(visits.arrived)}${finished ? ` (${percent(visits.arrived, finished)} of those marked)` : ""}</dd><dt>Did not come</dt><dd>${number(visits.noShow)}</dd><dt>Cancelled</dt><dd>${number(visits.cancelled)}</dd><dt>Not marked yet</dt><dd>${number(visits.unmarked)}</dd></dl></div>
          <div><h3>Open bookings</h3><dl class="facts"><dt>Confirmed</dt><dd>${bookings.confirmed} of ${bookings.booked}</dd><dt>Called by the team</dt><dd>${bookings.contacted}</dd><dt>Confirmation sent</dt><dd>${bookings.confirmationsSent}</dd><dt>2-hour reminder</dt><dd>${bookings.twoHourSent} sent, ${bookings.twoHourScheduled} to go</dd><dt>Waiting to arrive</dt><dd>${bookings.waiting}</dd></dl></div>
        </div></section>
      ${serviceView(report.service)}
      <section class="section charts">
        ${[["reminders", "Reminders"], ["bookings", "Bookings"]].map(([name, label]) => html`<div class="chart"><h3>${label} each day</h3>${report.series.some((row) => row[name]) ? columns(report.series, name, label) : html`<p class="empty">None in this period.</p>`}</div>`)}
      </section>
      <details class="section"><summary class="strong">Daily numbers as a table</summary><div class="scroll"><table><thead><tr><th>Day</th><th class="num">Reminders</th><th class="num">Bookings</th></tr></thead><tbody>${[...report.series].reverse().map((row) => html`<tr><th scope="row">${date(row.date)}</th><td class="num">${row.reminders}</td><td class="num">${row.bookings}</td></tr>`)}</tbody></table></div></details>
      <section class="section"><h2>CRE performance</h2>
        <p class="soft">Call TAT is the time from the booking WhatsApp to that CRE marking the call. Confirm TAT is the time from that WhatsApp to confirmation, when those times exist.</p>
        ${report.cre.length ? html`<div class="scroll"><table><thead><tr><th>CRE</th><th class="num">Assigned</th><th class="num">Connected</th><th class="num">Could not reach</th><th class="num">Not marked</th><th class="num">Confirmed</th><th class="num">Came in</th><th class="num">Did not come</th><th class="num">Cancelled</th></tr></thead><tbody>${report.cre.map((row) => html`<tr><th scope="row">${row.name || mobile(row.mobile)}<br><span class="small soft" style="font-weight:400">${mobile(row.mobile)}</span></th><td class="num">${row.assigned}</td><td class="num">${row.connected}</td><td class="num">${row.couldNotReach}</td><td class="num">${row.notMarked}</td><td class="num">${row.confirmed}</td><td class="num">${row.arrived}</td><td class="num">${row.noShow}</td><td class="num">${row.cancelled}</td></tr>`)}</tbody></table></div>
        <h3 style="margin-top:18px">Rates and turnaround</h3>
        <div class="scroll"><table><thead><tr><th>CRE</th><th class="num">Connected</th><th class="num">Confirmed</th><th class="num">Show-up</th><th class="num">Call TAT</th><th class="num">Confirm TAT</th></tr></thead><tbody>${report.cre.map((row) => html`<tr><th scope="row">${row.name || mobile(row.mobile)}</th><td class="num">${row.connectedRate}%</td><td class="num">${row.confirmedRate}%</td><td class="num">${row.showUpRate}%</td><td class="num">${tat(row.avgCallTatMs)}</td><td class="num">${tat(row.avgConfirmTatMs)}</td></tr>`)}</tbody></table></div>` : html`<p class="soft">No bookings were given to a CRE in this period.</p>`}
        ${report.creLeads.length ? html`<h3 style="margin-top:18px">Lead turnaround</h3><div class="scroll"><table><thead><tr><th>Customer</th><th>CRE</th><th>Call</th><th>Confirmation</th><th>Visit</th><th class="num">Call TAT</th><th class="num">Confirm TAT</th></tr></thead><tbody>${report.creLeads.map((row) => html`<tr><th scope="row">${row.name}</th><td>${row.creName || mobile(row.creMobile)}</td><td>${row.contactStatus === "contacted" ? "Called" : row.contactStatus === "not_contacted" ? "Could not reach" : "Not marked"}</td><td>${row.confirmedAt ? "Confirmed" : "Not confirmed"}</td><td>${row.arrival === "arrived" ? "Came in" : row.arrival === "not_arrived" ? "Did not come" : "Waiting"}</td><td class="num">${tat(row.callTatMs)}</td><td class="num">${tat(row.confirmTatMs)}</td></tr>`)}</tbody></table></div>` : ""}
        ${givenTable(report.creGiven)}
      </section>
      <section class="section steps">
        <div><h2>Calls</h2>${report.people.length ? html`<table><thead><tr><th>Who</th><th class="num">Calls</th><th class="num">Booked</th></tr></thead><tbody>${report.people.map((row) => html`<tr><th scope="row">${row.name}</th><td class="num">${row.calls}</td><td class="num">${row.booked}</td></tr>`)}</tbody></table><dl class="facts" style="margin-top:12px">${report.calls.map((row) => html`<dt>${row.label}</dt><dd>${row.n}</dd>`)}</dl>` : html`<p class="soft">No calls saved in this period. Staff save them from Today.</p>`}</div>
        <div><h2>Messages by type</h2>${report.templates.length ? html`<div class="scroll"><table><thead><tr><th>Message</th><th class="num">Sent</th><th class="num">Read</th><th class="num">Failed</th></tr></thead><tbody>${report.templates.map((row) => html`<tr><th scope="row">${templateLabel(row.name)}</th><td class="num">${row.sent}</td><td class="num">${row.read}</td><td class="num ${row.failed ? "urgent strong" : ""}">${row.failed}</td></tr>`)}</tbody></table></div>` : html`<p class="soft">None in this period.</p>`}</div>
      </section>
      <section class="section steps">
        <div><h2>Latest to customers</h2>${log(overview.reminderSends, (row) => row.name)}</div>
        <div><h2>Latest to the team</h2>${log(overview.staffAlertSends, (row) => `${row.teamName || mobile(row.mobile)}, about ${row.name}`)}</div>
      </section>
      <section class="section" aria-label="Customers">
        <h2>Customers</h2>
        <p class="soft">Select customers to delete. The same cascade as deleting one customer is used.</p>
        ${customers.rows.length ? html`${bulkDeleteBar(0)}<div class="scroll"><table class="table-cards"><thead><tr><th></th><th>Customer</th><th>Mobile</th><th>Car</th></tr></thead><tbody>
          ${customers.rows.map((row) => html`<tr><td>${pickBox(row.id)}</td><th scope="row">${row.name}</th><td>${mobile(row.mobile) || "No number"}</td><td>${row.model || ""}</td></tr>`)}
        </tbody></table></div>${customers.pages > 1 ? html`<p class="soft" style="margin-top:10px"><a href="#customers">Open the full customer list</a> to select customers on later pages.</p>` : ""}` : html`<p class="empty">There are no customers yet.</p>`}
      </section>`
    );
    restorePicks();
  }

  function log(rows, who) {
    if (!rows.length) return html`<p class="soft">Nothing sent yet.</p>`;
    return html`<ul class="log">${rows.slice(0, 8).map((row) => html`<li><span class="strong">${who(row)}</span><span class="${row.status === "failed" ? "urgent strong" : "soft"}">${sendStatus(row.status)}</span><span class="soft">${templateLabel(row.templateName)}${row.error ? html`<br><span class="urgent">${row.error}</span>` : ""}</span><span class="soft">${stampDate(row.createdAt, { short: true })}, ${stampTime(row.createdAt)}</span></li>`)}</ul>`;
  }

  actions(root, {
    days: (button) => {
      days = Number(button.dataset.days);
      root.querySelectorAll("[data-days]").forEach((item) => item.setAttribute("aria-pressed", String(item === button)));
      busy(null, refresh);
    },
    solve: (button) =>
      dialog("Mark as solved", html`<p>Do this after someone has spoken to the customer and put it right. The rating stays in the figures.</p>`, {
        submit: "Mark solved",
        onSubmit: async () => {
          await post(`/api/feedback/${button.dataset.id}/solve`);
          await refresh();
        },
      }),
    repeat: (button) => busy(button, async () => {
      await post(`/api/repeats/${button.dataset.id}`, { counts: Boolean(button.dataset.counts) });
      await refresh();
    }),
    "remind-all": () => confirmSendAll({ onDone: () => { shown = null; refresh().catch(() => {}); } }),
    "bulk-delete": () => confirmBulkDelete(root, { onDone: () => { shown = null; refresh().catch(() => {}); } }),
  });
  bindBulkPicks(root);
  const tip = $("#tip", root);
  root.addEventListener("pointermove", (event) => {
    const target = event.target.closest?.("[data-tip]");
    tip.hidden = !target;
    if (!target) return;
    tip.textContent = target.dataset.tip;
    tip.style.left = `${Math.min(event.clientX + 12, innerWidth - tip.offsetWidth - 8)}px`;
    tip.style.top = `${event.clientY - 40}px`;
  });
  root.addEventListener("pointerleave", () => (tip.hidden = true));
  return { refresh, ready: refresh() };
}
