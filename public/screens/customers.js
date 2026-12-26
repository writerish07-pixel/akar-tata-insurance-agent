import { $, actions, api, busy, callState, capital, date, debounce, due, html, mobile, plate, plural, put, slot, toast } from "../ui.js";
import { bindBulkPicks, bulkDeleteBar, confirmBulkDelete, keepPicks, pickBox, uploadSummary } from "./bulk.js";
import { customerPanel, editDialog, panelHint } from "./customer.js";

const STATUSES = [
  ["all", "All"],
  ["overdue", "Overdue"],
  ["due", "Due soon"],
  ["booked", "Booked"],
  ["noshow", "Did not come"],
  ["later", "Later"],
  ["nodate", "No date"],
  ["problem", "No messages"],
];

export async function uploadFile(input) {
  const file = input.files[0];
  input.value = "";
  if (!file) return null;
  const excel = /\.xlsx$/i.test(file.name);
  const result = await api("/api/import/file", {
    method: "POST",
    headers: {
      "Content-Type": excel ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "text/csv",
      "X-Filename": encodeURIComponent(file.name),
    },
    raw: await file.arrayBuffer(),
  });
  toast(uploadSummary(result, file.name), Boolean((result.rejectedMobiles || []).length));
  return result;
}

function standing(row) {
  if (row.booking) {
    const given = row.booking.assignedName ? `. ${row.booking.assignedName}` : "";
    if (row.booking.arrival === "arrived") return `Arrived${given}`;
    const booked = `Booked ${slot(row.booking)}`;
    if (row.booking.status === "confirmed") return `${booked}. Confirmed${given}`;
    return `${booked}. ${callState(row.booking)}${given}`;
  }
  if (row.noShow) return "Did not come";
  if (row.mobileBad) return "Wrong number";
  if (row.optedOut) return "Asked for no messages";
  if (row.lastCall) return row.lastCall.label;
  return row.lastDueSentAt ? "Reminder sent" : "No contact yet";
}

export function mount(root, { arg, user }) {
  const state = { status: STATUSES.some(([key]) => key === arg) ? arg : "all", q: "", page: 1 };
  put(
    root,
    html`<div class="head"><div><h1>Customers</h1><p id="customer-count"></p></div>
        <div class="row"><label><span class="sr">Search customers</span><input class="search" type="search" placeholder="Name, mobile or number plate"></label><button type="button" class="pri" data-do="add">Add customer</button></div></div>
      <div class="chips" style="margin-top:16px" role="group" aria-label="Show"></div>
      <div data-bulk></div>
      <div class="split"><section aria-label="Customer list"><p class="loading">Loading…</p></section><aside class="panel idle" aria-label="Chosen customer">${panelHint}</aside></div>
      <section class="section"><h2>Upload customer list</h2><p class="soft">Excel or CSV from the Next Service Type Report. The same chassis is updated. A new row whose mobile already belongs to another customer is rejected, and that existing customer is not overwritten. Blank cells never erase what is saved.</p>
        <div class="row" style="margin-top:12px"><button type="button" class="pri" data-do="upload">Choose file</button><input type="file" hidden accept=".csv,text/csv,.xlsx"><a class="sec" href="/api/import/sample.xlsx" download>Download sample Excel</a></div></section>`
  );
  const admin = user.role === "admin";
  const list = $("section", root);
  const panel = customerPanel($("aside", root), { admin: user.role === "admin", onChange: refresh, onClose: mark });

  function mark() {
    list.querySelectorAll("tbody tr").forEach((tr) => tr.classList.toggle("on", Number($("[data-id]", tr).dataset.id) === panel.id));
  }

  async function refresh() {
    const asked = JSON.stringify(state);
    const data = await api(`/api/customers?status=${state.status}&page=${state.page}&q=${encodeURIComponent(state.q)}`);
    if (asked !== JSON.stringify(state)) return;
    state.page = data.page;
    $("#customer-count", root).textContent = plural(data.counts.all, "customer");
    put($(".chips", root), STATUSES.map(([key, label]) => html`<button type="button" class="chip" data-do="status" data-status="${key}" aria-pressed="${String(state.status === key)}">${label} ${data.counts[key]}</button>`));
    const restorePicks = keepPicks(root);
    put($("[data-bulk]", root), data.rows.length && admin ? bulkDeleteBar(0) : "");
    put(
      list,
      data.rows.length
        ? html`<div class="scroll"><table class="table-cards"><thead><tr>${admin ? html`<th></th>` : ""}<th>Customer</th><th>Car</th><th>Next service</th><th>Now</th></tr></thead><tbody>
            ${data.rows.map((row) => html`<tr class="${row.id === panel.id ? "on" : ""}">${admin ? html`<td>${pickBox(row.id)}</td>` : ""}<th scope="row"><button type="button" class="name" data-do="open" data-id="${row.id}">${row.name}</button><br><span class="small soft" style="font-weight:400">${mobile(row.mobile) || "No number"}</span></th>
              <td>${row.model} ${plate(row)}</td><td>${date(row.dueDate) || "Not known"}<br><span class="small ${row.status === "overdue" ? "urgent strong" : "soft"}">${row.booking || !row.dueDate ? "" : capital(due(row).replace(/^Service /, ""))}</span></td><td>${standing(row)}</td></tr>`)}
            </tbody></table></div>
            ${data.pages > 1 ? html`<div class="row" style="margin-top:14px"><button type="button" class="sec" data-do="page" data-step="-1" ${data.page === 1 ? html`disabled` : ""}>Previous</button><span>Page ${data.page} of ${data.pages}</span><button type="button" class="sec" data-do="page" data-step="1" ${data.page === data.pages ? html`disabled` : ""}>Next</button></div>` : ""}`
        : html`<p class="empty">${data.counts.all ? "Nobody matches." : "There are no customers yet. Upload your list below, or add one by hand."}</p>`
    );
    restorePicks();
  }

  const change = (values, focus) => {
    Object.assign(state, { page: 1 }, values);
    busy(null, async () => {
      await refresh();
      if (focus) $(focus, root)?.focus();
    });
  };
  const file = $('input[type="file"]', root);
  actions(root, {
    open: (button) => {
      panel.open(button.dataset.id);
      mark();
    },
    status: (button) => change({ status: button.dataset.status }, `[data-status="${button.dataset.status}"]`),
    page: (button) => {
      change({ page: state.page + Number(button.dataset.step) });
      root.scrollIntoView();
    },
    add: () => editDialog(null, { onDone: (customer) => {
      panel.open(customer.id);
      refresh().catch(() => {});
    } }),
    upload: () => file.click(),
    "bulk-delete": () => confirmBulkDelete(root, { onDone: () => refresh().catch(() => {}) }),
  });
  bindBulkPicks(root);
  file.addEventListener("change", () => busy($('[data-do="upload"]', root), async () => {
    if (await uploadFile(file)) await refresh();
  }));
  $(".search", root).addEventListener("input", debounce((event) => change({ q: event.target.value.trim() })));
  if (Number(arg)) panel.open(arg);
  return { refresh: async () => {
    await refresh();
    await panel.refresh();
  }, ready: refresh() };
}
