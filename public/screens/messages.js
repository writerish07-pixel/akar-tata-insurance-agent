import { $, actions, api, busy, debounce, html, mobile, plate, post, put, stampDate, stampTime, templateLabel, toast } from "../ui.js";
import { remind } from "./customer.js";

export function mount(root, { arg }) {
  let id = arg ? Number(arg) : null;
  put(
    root,
    html`<div class="head"><div><h1>Customer messages</h1><p>See exactly what a customer gets, and which templates WhatsApp has approved.</p></div></div>
      <section class="section steps"><div><h2>Reminder preview</h2>
        <label class="field">Customer <input type="search" data-find placeholder="Name, mobile or number plate" autocomplete="off"></label><ul class="log" data-found aria-live="polite"></ul></div>
        <div data-preview><p class="empty">Find a customer to see their message.</p></div></section>
      <section class="section" data-templates><p class="loading">Loading…</p></section>`
  );
  const preview = $("[data-preview]", root);

  async function show() {
    if (!id) return;
    const data = await api(`/api/customers/${id}/preview`);
    put(
      preview,
      html`<h2>To ${data.customer.name}</h2><p class="soft">${mobile(data.customer.mobile)} ${plate(data.customer)}</p>
        <div class="bubble-preview" style="margin:12px 0"><p class="small soft">${data.whatsappName}</p><div class="bubble out">${data.body}<a class="cta" href="${data.bookingUrl}" target="_blank" rel="noreferrer">Open the booking page</a></div></div>
        ${data.reminderSkipMessage ? html`<p class="memo">${data.reminderSkipMessage}</p>` : html`<p class="small soft">Template: ${templateLabel(data.templateName)} (${data.templateName})</p>`}
        <p class="help">WhatsApp uses the approved template wording, so the real text can differ a little.</p>
        <div class="row" style="margin-top:12px"><button type="button" class="pri" data-do="send" ${data.reminderSkipMessage ? html`disabled` : ""}>Send this reminder</button></div>`
    );
  }

  function templates(data) {
    put(
      $("[data-templates]", root),
      html`<div class="head"><div><h2>Approved templates</h2><p>${data.error ? html`<span class="urgent">${data.error}</span>` : data.syncedAt ? `Checked ${stampDate(data.syncedAt)}, ${stampTime(data.syncedAt)}` : "Not checked yet"}</p></div><button type="button" class="sec" data-do="sync">Check with Botspace</button></div>
      <h3 style="margin-top:14px">Used by this app</h3><ul class="log">${data.expected.map((row) => html`<li><span><strong>${templateLabel(row.name)}</strong><br><span class="soft">${row.name}</span></span><span class="${row.approved ? "" : data.syncedAt ? "urgent strong" : "soft"}">${row.approved ? "Approved" : data.syncedAt ? "Not approved" : "Not checked"}</span></li>`)}</ul>
      ${data.templates.length ? html`<h3 style="margin-top:22px">All approved</h3><div class="scroll"><table class="table-cards"><thead><tr><th>Name</th><th>Language</th><th>Type</th><th>Buttons</th><th>Text</th></tr></thead><tbody>${data.templates.map((row) => html`<tr><th scope="row">${row.name}</th><td>${row.language}</td><td>${row.category}</td><td data-label="Buttons">${row.buttons}</td><td>${row.body}</td></tr>`)}</tbody></table></div>` : ""}`
    );
  }

  const refresh = async () => templates(await api("/api/templates"));
  $("[data-find]", root).addEventListener("input", debounce((event) => busy(null, async () => {
    const q = event.target.value.trim();
    const rows = q.length < 2 ? [] : (await api(`/api/customers?q=${encodeURIComponent(q)}`)).rows.slice(0, 6);
    put($("[data-found]", root), q.length < 2 ? "" : rows.length ? rows.map((row) => html`<li><span><strong>${row.name}</strong> ${plate(row)}</span><button type="button" class="sec" data-do="pick" data-id="${row.id}">Preview</button></li>`) : html`<li>Nobody matches.</li>`);
  })));
  actions(root, {
    pick: (button) => {
      id = Number(button.dataset.id);
      busy(button, show);
    },
    send: (button) => busy(button, async () => {
      await remind(id);
    }),
    sync: (button) => busy(button, async () => {
      try {
        const data = await post("/api/templates/sync");
        templates(data);
        toast(`${data.templates.length} approved templates found.`);
      } catch (error) {
        await refresh();
        throw error;
      }
    }),
  });
  return { refresh: async () => {}, ready: Promise.all([refresh(), show()]) };
}
