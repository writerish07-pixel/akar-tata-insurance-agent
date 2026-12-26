// Monthly scorecard: every CRE, service advisor and mechanic, beside the month before.
import { $, actions, api, busy, html, put } from "../ui.js";
import { spell } from "./spell.js";

const monthName = (month) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
const stars = (value) => (value == null ? "None" : value);
const share = (part, whole) => (whole ? html`${part} <span class="soft">of ${whole}</span>` : "0");

export function mount(root) {
  let month = "";
  let shown = "";
  put(
    root,
    html`<div class="head"><div><h1>Scorecard</h1><p>One month at a time. The smaller figure is the month before.</p></div><div class="row no-print"><label><span class="sr">Month</span><select data-month style="min-width:190px"></select></label><button type="button" class="sec" data-do="print">Print</button></div></div><div data-body><p class="loading">Loading…</p></div>`
  );

  async function refresh() {
    const asked = month;
    const data = await api(`/api/scorecard?month=${asked}`);
    if (asked !== month || JSON.stringify(data) === shown) return;
    shown = JSON.stringify(data);
    const { now, before } = data;
    put($("[data-month]", root), data.months.map((item) => html`<option value="${item}" ${item === data.month ? html`selected` : ""}>${monthName(item)}</option>`));
    const old = (list, row) => before[list].find((item) => (row.id ? item.id === row.id : item.name === row.name));
    const cell = (list, row, show, urgent) => {
      const last = old(list, row);
      return html`<td class="num ${urgent ? "urgent strong" : ""}">${show(row)}${last ? html`<br><span class="small soft" style="font-weight:400">${show(last)}</span>` : ""}</td>`;
    };
    const table = (list, first, columns) =>
      now[list].length
        ? html`<div class="scroll"><table><thead><tr><th>${first}</th>${columns.map(([label]) => html`<th class="num">${label}</th>`)}</tr></thead><tbody>${now[list].map((row) => html`<tr><th scope="row">${row.name}</th>${columns.map(([, show, urgent]) => cell(list, row, show, urgent?.(row)))}</tr>`)}</tbody></table></div>`
        : html`<p class="soft">Nothing recorded in ${monthName(data.month)}.</p>`;
    const shop = [
      ["Cars", (row) => row.cars],
      ["Ratings", (row) => row.rated],
      ["Average", (row) => stars(row.average)],
      ["Unhappy", (row) => row.unhappy, (row) => row.unhappy],
      ["Came back", (row) => row.cameBack, (row) => row.cameBack],
    ];
    put(
      $("[data-body]", root),
      html`<p class="strong" style="margin-top:20px">${monthName(data.month)}${data.running ? " so far" : ""}, compared with ${monthName(before.month)}</p>
      <div class="queues" style="margin-top:12px">${[["Cars that came", (row) => row.cars], ["Ratings", (row) => row.rated], ["Average rating of 5", (row) => stars(row.average)], ["Cars that came back", (row) => row.cameBack]].map(([label, show]) => html`<div><strong>${show(now)}</strong><span>${label}</span><span class="soft">${show(before)} in the month before</span></div>`)}</div>
      <section class="section"><h2>CREs</h2>${table("cres", "CRE", [
        ["Bookings given", (row) => row.given],
        ["Reached", (row) => share(row.connected, row.given)],
        ["Confirmed", (row) => share(row.confirmed, row.given)],
        ["Came", (row) => share(row.arrived, row.arrived + row.noShow)],
        ["Time to call", (row) => spell(row.avgCallTatMs)],
        ["Calls given", (row) => row.leads],
        ["Booked after", (row) => share(row.leadsBooked, row.leads)],
        ["Rating", (row) => stars(row.average)],
      ])}</section>
      <section class="section"><h2>Service advisors</h2>${table("advisors", "Advisor", shop)}</section>
      <section class="section"><h2>Mechanics</h2>${table("mechanics", "Mechanic", shop)}</section>
      <p class="help section">No smaller figure means nothing was recorded for that person in the month before. Unhappy means a rating of 3 or less. Came back means a car returned within 30 days, counted for the people who worked on the earlier visit, in the month it returned. Judge an average with only a few ratings with care.</p>`
    );
  }
  actions(root, { print: () => print() });
  $("[data-month]", root).addEventListener("change", (event) => {
    month = event.target.value;
    busy(null, refresh);
  });
  return { refresh, ready: refresh() };
}
