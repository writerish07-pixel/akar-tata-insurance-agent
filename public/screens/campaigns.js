import { $, actions, api, busy, dialog, html, plural, post, put, stampDate, stampTime, toast } from "../ui.js";
import { confirmSendAll } from "./bulk.js";

const AUDIENCE = { due: "Due soon", overdue: "Overdue", all: "Due soon and overdue" };
const REASONS = {
  "no-matching-step": "not at a reminder day yet (7, 3, 1 or 0 days before)",
  "recently-sent": "got a reminder in the last 3 days",
  "no-mobile": "no mobile number",
  "wrong-number": "wrong number",
  "opted-out": "asked for no messages",
  booked: "already booked",
  sample: "sample customers, never messaged",
  sending: "being sent right now",
};
const STATUS = { draft: "Not sent", sending: "Sending", sent: "Sent", failed: "Failed", stopped: "Stopped halfway" };

const skippedList = (skipped) => Object.entries(skipped).map(([reason, count]) => html`<li>${count} ${REASONS[reason] || reason}</li>`);

export function mount(root, { user }) {
  let data = null;
  put(root, html`<div class="head"><div><h1>Send reminders</h1><p>One WhatsApp reminder, with a booking link, to a whole group.</p></div><div class="row"><button type="button" class="sec" data-do="remind-all">Send reminder to all customers</button><button type="button" class="pri" data-do="new">New campaign</button></div></div><div data-body><p class="loading">Loading…</p></div>`);
  const body = $("[data-body]", root);

  function groupView(key) {
    const group = data.audiences[key];
    return html`<div class="slot-box" style="margin:0"><h3>${AUDIENCE[key]}</h3><p style="font-size:30px;font-weight:700;line-height:1.2">${group.ready}</p><p>${group.ready === 1 ? "customer" : "customers"} would get it now, of ${group.total}</p>
      ${Object.keys(group.skipped).length ? html`<ul class="small soft" style="margin-top:8px">${skippedList(group.skipped)}</ul>` : ""}</div>`;
  }

  async function refresh() {
    data = await api("/api/campaigns");
    const missed = data.audiences.due.skipped["no-matching-step"];
    put(
      body,
      html`<div class="steps section" style="gap:16px">${["due", "overdue", "all"].map(groupView)}</div>
        ${missed ? html`<p class="memo" style="margin-top:14px">${plural(missed, "customer")} due soon cannot be reached yet, because WhatsApp needs an approved template for “due soon”. ${user.role === "admin" ? html`<a href="#settings/reminders">Add its name in Settings</a>.` : "Ask an admin to add one in Settings."}</p>` : ""}
        <section class="section"><h2>Campaigns</h2><div class="scroll"><table class="table-cards"><thead><tr><th>Name</th><th>Who</th><th>Last result</th><th></th></tr></thead><tbody>
        ${data.campaigns.map((row) => {
          const parts = [row.sent_count && `${row.sent_count} sent`, row.failed_count && `${row.failed_count} failed`, row.skipped_count && `${row.skipped_count} skipped`].filter(Boolean).join(", ");
          return html`<tr><th scope="row">${row.name}</th><td>${AUDIENCE[row.audience] || row.audience}</td>
            <td><span class="${["failed", "stopped"].includes(row.status) ? "urgent strong" : ""}">${STATUS[row.status] || row.status}</span>${parts ? `. ${parts}` : ""}${row.sent_at ? html`<br><span class="small soft">${stampDate(row.sent_at)}, ${stampTime(row.sent_at)}</span>` : ""}</td>
            <td><button type="button" class="sec" data-do="send" data-id="${row.id}" ${row.status === "sending" ? html`disabled` : ""}>${row.status === "sent" ? "Send again" : row.status === "sending" ? "Sending…" : "Send"}</button></td></tr>`;
        })}</tbody></table></div></section>`
    );
    clearTimeout(refresh.timer);
    if (data.campaigns.some((row) => row.status === "sending") && root.isConnected) refresh.timer = setTimeout(() => refresh().catch(() => {}), 3000);
  }

  actions(root, {
    "remind-all": () => confirmSendAll({ live: data?.whatsapp?.live, onDone: () => refresh().catch(() => {}) }),
    new: () =>
      dialog("New campaign", html`<label class="field">Name <input name="name" required maxlength="80" value="Service reminder"></label><label class="field">Who gets it <select name="audience">${Object.entries(AUDIENCE).map(([key, label]) => html`<option value="${key}">${label}</option>`)}</select></label>`, {
        submit: "Create",
        onSubmit: async (values) => {
          await post("/api/campaigns", values);
          await refresh();
        },
      }),
    send: (button) =>
      busy(button, async () => {
        await refresh();
        const campaign = data.campaigns.find((row) => row.id === Number(button.dataset.id));
        const group = data.audiences[campaign.audience];
        if (!group.ready) throw new Error("Nobody in this group can get a reminder right now. The reasons are shown above.");
        dialog(
          campaign.name,
          html`<p>${data.whatsapp.live ? "This sends a real WhatsApp to" : "WhatsApp is not connected, so this only saves a message for"} <strong>${plural(group.ready, "customer")}</strong>.</p>${Object.keys(group.skipped).length ? html`<div><p>Skipped:</p><ul class="soft">${skippedList(group.skipped)}</ul></div>` : ""}`,
          {
            submit: `Send to ${group.ready}`,
            onSubmit: async () => {
              const result = await post(`/api/campaigns/${campaign.id}/send`);
              if (result.running) toast("Sending. This page shows the progress.");
              else toast(`${result.sent} sent${result.failed ? `, ${result.failed} failed. ${result.firstError}` : "."}`, Boolean(result.failed));
              await refresh();
            },
          }
        );
      }),
  });
  return { refresh, ready: refresh(), destroy: () => clearTimeout(refresh.timer) };
}
