import { dialog, html, plural, post, toast } from "../ui.js";

export function selectedIds(root) {
  return [...root.querySelectorAll("input[data-pick]:checked")].map((box) => Number(box.value)).filter(Boolean);
}

export function bulkDeleteBar(count) {
  return html`<div class="bulk-bar">
    <label class="check"><input type="checkbox" data-pick-all> Select all on this list</label>
    <button type="button" class="sec warn" data-do="bulk-delete" ${count ? "" : html`disabled`}>Delete selected</button>
    <span class="soft" data-picked>${count ? plural(count, "customer") + " selected" : "No customers selected"}</span>
  </div>`;
}

export function pickBox(id, checked) {
  return html`<input type="checkbox" data-pick value="${id}" ${checked ? html`checked` : ""} aria-label="Select customer">`;
}

export function syncBulkBar(root) {
  const boxes = [...root.querySelectorAll("input[data-pick]")];
  const chosen = boxes.filter((box) => box.checked);
  const all = root.querySelector("input[data-pick-all]");
  if (all) {
    all.checked = boxes.length > 0 && chosen.length === boxes.length;
    all.indeterminate = chosen.length > 0 && chosen.length < boxes.length;
  }
  const button = root.querySelector('[data-do="bulk-delete"]');
  if (button) button.disabled = chosen.length === 0;
  const label = root.querySelector("[data-picked]");
  if (label) label.textContent = chosen.length ? `${plural(chosen.length, "customer")} selected` : "No customers selected";
}

export function bindBulkPicks(root) {
  root.addEventListener("change", (event) => {
    if (event.target.matches("input[data-pick-all]")) {
      root.querySelectorAll("input[data-pick]").forEach((box) => {
        box.checked = event.target.checked;
      });
    }
    if (event.target.matches("input[data-pick], input[data-pick-all]")) syncBulkBar(root);
  });
}

// The page redraws itself every few seconds. Call before the redraw, then call the result after it.
export function keepPicks(root) {
  const ids = new Set(selectedIds(root));
  return () => {
    root.querySelectorAll("input[data-pick]").forEach((box) => {
      box.checked = ids.has(Number(box.value));
    });
    syncBulkBar(root);
  };
}

export function confirmBulkDelete(root, { onDone } = {}) {
  const ids = selectedIds(root);
  if (!ids.length) return;
  dialog(
    `Delete ${plural(ids.length, "customer")}`,
    html`<p>This removes the selected customers and their bookings, messages, reminders, tokens, calls and team alerts. This cannot be undone.</p>`,
    {
      submit: "Delete selected",
      danger: true,
      onSubmit: async () => {
        const result = await post("/api/customers/bulk-delete", { ids });
        toast(`${plural(result.deleted, "customer")} deleted.`);
        onDone?.();
      },
    }
  );
}

export function uploadSummary(result, fileName) {
  const skipped = Array.isArray(result.skipped) ? result.skipped.length : Number(result.skipped || 0);
  const rejected = result.rejectedMobiles || [];
  const parts = [`${plural(result.imported, "customer")} saved from ${fileName}.`];
  if (skipped) parts.push(`${plural(skipped, "row")} skipped.`);
  if (rejected.length) parts.push(`Rejected duplicate mobile${rejected.length === 1 ? "" : "s"}: ${rejected.join(", ")}.`);
  return parts.join(" ");
}

export async function sendRemindersToAll() {
  const result = await post("/api/reminders/all");
  if (result.running) {
    toast("Sending reminders to all customers. This page shows the result when it finishes.");
    return result;
  }
  toast(
    `${result.sent} sent, ${result.skipped} skipped, ${result.failed} failed${result.failed && result.firstError ? `. ${result.firstError}` : "."}`,
    Boolean(result.failed)
  );
  return result;
}

export function confirmSendAll({ live, onDone } = {}) {
  dialog(
    "Send reminder to all customers",
    html`<p>${live ? "This sends an approved WhatsApp reminder to" : "WhatsApp is not connected, so this only saves a reminder for"} every customer who can get one. Customers with an open booking, a missing or wrong number, or no matching due template are skipped. Templates used: service_due_7_day, service_due_3_days, service_due_1_day, service_due_today.</p>`,
    {
      submit: "Send reminders",
      onSubmit: async () => {
        await sendRemindersToAll();
        onDone?.();
      },
    }
  );
}
