// CRE figures for signed-in CRM staff. Settings, users, and the admin dashboard stay closed.
import { $, actions, api, busy, html, mobile, put } from "../ui.js";
import { givenTable } from "./dashboard.js";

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

export function mount(root) {
  let days = 30;
  let shown = null;
  put(
    root,
    html`<div class="head"><div><h1>CRE stats</h1><p>What each CRE was given, whether they called, and how the bookings finished.</p></div>
      <div class="chips" role="group" aria-label="Period">${[7, 30, 90].map((count) => html`<button type="button" class="chip" data-do="days" data-days="${count}" aria-pressed="${String(count === days)}">${count} days</button>`)}</div></div>
      <div data-body><p class="loading">Loading…</p></div>`
  );
  const body = $("[data-body]", root);

  async function refresh() {
    const report = await api(`/api/cre-stats?days=${days}`);
    if (report.days !== days) return;
    const key = JSON.stringify(report);
    if (key === shown) return;
    shown = key;
    put(
      body,
      html`<section class="section"><h2>CRE performance</h2>
        <p class="soft">Call TAT is the time from the booking WhatsApp to that CRE marking the call. Confirm TAT is the time from that WhatsApp to confirmation, when those times exist.</p>
        ${report.cre.length ? html`<div class="scroll"><table><thead><tr><th>CRE</th><th class="num">Assigned</th><th class="num">Connected</th><th class="num">Could not reach</th><th class="num">Not marked</th><th class="num">Confirmed</th><th class="num">Came in</th><th class="num">Did not come</th><th class="num">Cancelled</th></tr></thead><tbody>${report.cre.map((row) => html`<tr><th scope="row">${row.name || mobile(row.mobile)}<br><span class="small soft" style="font-weight:400">${mobile(row.mobile)}</span></th><td class="num">${row.assigned}</td><td class="num">${row.connected}</td><td class="num">${row.couldNotReach}</td><td class="num">${row.notMarked}</td><td class="num">${row.confirmed}</td><td class="num">${row.arrived}</td><td class="num">${row.noShow}</td><td class="num">${row.cancelled}</td></tr>`)}</tbody></table></div>
        <h3 style="margin-top:18px">Rates and turnaround</h3>
        <div class="scroll"><table><thead><tr><th>CRE</th><th class="num">Connected</th><th class="num">Confirmed</th><th class="num">Show-up</th><th class="num">Call TAT</th><th class="num">Confirm TAT</th></tr></thead><tbody>${report.cre.map((row) => html`<tr><th scope="row">${row.name || mobile(row.mobile)}</th><td class="num">${row.connectedRate}%</td><td class="num">${row.confirmedRate}%</td><td class="num">${row.showUpRate}%</td><td class="num">${tat(row.avgCallTatMs)}</td><td class="num">${tat(row.avgConfirmTatMs)}</td></tr>`)}</tbody></table></div>` : html`<p class="soft">No bookings were given to a CRE in this period.</p>`}
        ${report.creLeads.length ? html`<h3 style="margin-top:18px">Lead turnaround</h3><div class="scroll"><table><thead><tr><th>Customer</th><th>CRE</th><th>Call</th><th>Confirmation</th><th>Visit</th><th class="num">Call TAT</th><th class="num">Confirm TAT</th></tr></thead><tbody>${report.creLeads.map((row) => html`<tr><th scope="row">${row.name}</th><td>${row.creName || mobile(row.creMobile)}</td><td>${row.contactStatus === "contacted" ? "Called" : row.contactStatus === "not_contacted" ? "Could not reach" : "Not marked"}</td><td>${row.confirmedAt ? "Confirmed" : "Not confirmed"}</td><td>${row.arrival === "arrived" ? "Came in" : row.arrival === "not_arrived" ? "Did not come" : "Waiting"}</td><td class="num">${tat(row.callTatMs)}</td><td class="num">${tat(row.confirmTatMs)}</td></tr>`)}</tbody></table></div>` : ""}
        ${givenTable(report.creGiven)}
      </section>`
    );
  }

  actions(root, {
    days: (button) => {
      days = Number(button.dataset.days);
      shown = null;
      root.querySelectorAll("[data-days]").forEach((item) => item.setAttribute("aria-pressed", String(item === button)));
      busy(null, refresh);
    },
  });
  return { refresh, ready: refresh() };
}
