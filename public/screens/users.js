import { $, actions, api, busy, dialog, html, patch, post, put, toast } from "../ui.js";

const ROLES = { user: "CRM staff", admin: "Admin" };

export function mount(root, { user: me }) {
  let users = [];
  put(root, html`<div class="head"><div><h1>Users</h1><p>CRM staff work with customers. Admins also see the dashboard, settings and users.</p></div><button type="button" class="pri" data-do="new">Add user</button></div><section class="section"><p class="loading">Loading…</p></section>`);

  async function refresh() {
    users = (await api("/api/users")).users;
    const admins = users.filter((row) => row.role === "admin" && row.active);
    put(
      $("section", root),
      html`<table class="table-cards"><thead><tr><th>User id</th><th>Role</th><th>Status</th><th></th></tr></thead><tbody>${users.map((row) => {
        const only = admins.length === 1 && admins[0].id === row.id;
        return html`<tr><th scope="row">${row.userId}${row.id === me.id ? " (you)" : ""}</th>
          <td><select style="max-width:180px" data-role="${row.id}" aria-label="Role of ${row.userId}" ${only ? html`disabled` : ""}>${Object.entries(ROLES).map(([key, label]) => html`<option value="${key}" ${row.role === key ? html`selected` : ""}>${label}</option>`)}</select></td>
          <td class="${row.active ? "" : "urgent"}">${row.active ? "Active" : "Turned off"}${only ? html`<br><span class="small soft">The only admin, so it must stay</span>` : ""}</td>
          <td><div class="row"><button type="button" class="sec" data-do="password" data-id="${row.id}">New password</button>${only ? "" : html`<button type="button" class="sec" data-do="toggle" data-id="${row.id}">${row.active ? "Turn off" : "Turn on"}</button><button type="button" class="sec warn" data-do="remove" data-id="${row.id}">Delete</button>`}</div></td></tr>`;
      })}</tbody></table>`
    );
  }
  const find = (button) => users.find((row) => row.id === Number(button.dataset.id));

  actions(root, {
    new: () =>
      dialog("Add user", html`<label class="field">User id <input name="userId" required maxlength="60" autocomplete="off"></label><label class="field">Password <input name="password" type="password" minlength="6" required autocomplete="new-password"><small>At least 6 characters</small></label><label class="field">Role <select name="role">${Object.entries(ROLES).map(([key, label]) => html`<option value="${key}">${label}</option>`)}</select></label>`, {
        submit: "Add user",
        onSubmit: async (values) => {
          await post("/api/users", values);
          toast(`${values.userId} can sign in now.`);
          await refresh();
        },
      }),
    password: (button) => {
      const row = find(button);
      dialog(`New password for ${row.userId}`, html`<label class="field">New password <input name="password" type="password" minlength="6" required autocomplete="new-password"><small>At least 6 characters</small></label><p class="help">Everyone signed in with the old password is signed out.</p>`, {
        onSubmit: async (values) => {
          await patch(`/api/users/${row.id}`, values);
          toast("Password changed.");
        },
      });
    },
    toggle: (button) => busy(button, async () => {
      const row = find(button);
      await patch(`/api/users/${row.id}`, { active: !row.active });
      await refresh();
    }),
    remove: (button) => {
      const row = find(button);
      dialog(`Delete ${row.userId}`, html`<p>This account can no longer sign in. Customers, messages and call history stay.</p>`, {
        submit: "Delete",
        danger: true,
        onSubmit: async () => {
          await api(`/api/users/${row.id}`, { method: "DELETE" });
          await refresh();
        },
      });
    },
  });
  root.addEventListener("change", (event) => {
    if (!event.target.dataset.role) return;
    busy(event.target, async () => {
      try {
        await patch(`/api/users/${event.target.dataset.role}`, { role: event.target.value });
        toast("Role changed.");
      } finally {
        await refresh();
      }
    });
  });
  return { refresh: async () => {}, ready: refresh() };
}
