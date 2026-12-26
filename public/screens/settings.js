import { $, actions, addDays, api, busy, dialog, html, mobile, patch, plural, post, put, sendStatus, stampDate, stampTime, templateLabel, toast, todayIso } from "../ui.js";
import { uploadFile } from "./customers.js";
import { editDialog } from "./customer.js";

const TABS = { workshop: "Workshop", booking: "Booking", reminders: "Reminders", connections: "Connections", uploads: "Uploads", team: "Team", office: "Office PC" };
const WEEK = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const hour = (value) => (value === 24 || value === 0 ? "Midnight" : value === 12 ? "Noon" : `${value % 12} ${value < 12 ? "am" : "pm"}`);
const hours = (chosen, from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i).map((value) => html`<option value="${value}" ${String(value) === String(chosen) ? html`selected` : ""}>${hour(value)}</option>`);
const save = html`<div><button type="submit" class="pri">Save</button></div>`;

const views = {
  workshop: ({ settings }) => html`<form class="form" data-save><div class="fields">
      <label class="field">Workshop name <input name="dealership" required value="${settings.dealership}"><small>Shown to customers in messages and on the booking page</small></label>
      <label class="field">WhatsApp name <input name="whatsappName" required value="${settings.whatsappName}"></label>
      <label class="field">Workshop phone <input name="workshopPhone" type="tel" value="${settings.workshopPhone}"><small>Shown on the booking page</small></label>
      <label class="field">Map link <input name="mapsUrl" type="url" placeholder="https://maps.app.goo.gl/…" value="${settings.mapsUrl}"></label>
      <label class="field full">Web address of this app <input name="publicBaseUrl" type="url" required value="${settings.publicBaseUrl}"><small>Booking links start with this. It must open on a customer's phone.</small></label>
    </div>${save}</form>`,

  booking: ({ settings }) => {
    const off = settings.weeklyOff.split(/[\s,]+/).filter(Boolean);
    return html`<form class="form" data-save><div class="fields">
      <p class="full">Customers choose any time from 9:30 am to 5:00 pm. Staff do not list fixed booking times.</p>
      <label class="field">Cars each hour <input name="slotCapacity" type="number" min="1" max="200" required value="${settings.slotCapacity}"><small>When this many cars are booked between, say, 10:00 and 10:59, that hour is full</small></label>
      <label class="field">Cars in one day <input name="dayCapacity" type="number" min="1" max="2000" value="${settings.dayCapacity}" placeholder="No limit"><small>Optional. When this many cars are booked, that day is not offered</small></label>
      <fieldset class="full" style="border:0;padding:0;margin:0"><legend class="strong">Closed every week on</legend><div class="row">${WEEK.map((day, i) => html`<label class="check"><input type="checkbox" name="off" value="${i}" ${off.includes(String(i)) ? html`checked` : ""}> ${day}</label>`)}</div></fieldset>
      <label class="field full">Holidays <input name="closedDates" value="${settings.closedDates}" placeholder="2027-01-26, 2027-03-22"><small>Year-month-day, with commas between</small></label>
      <label class="check full"><input type="checkbox" name="pickup" ${settings.pickupOffered === "1" ? html`checked` : ""}> Offer to collect the car from home</label>
    </div>${save}</form>`;
  },

  reminders: ({ settings }, extra) => {
    const names = extra.templates.map((row) => row.name);
    const pick = (key, label, help) => html`<label class="field">${label} <input name="${key}" list="template-names" value="${settings[key]}" autocomplete="off"><small>${help}</small></label>`;
    return html`<form class="form" data-save><p>Automatic reminders go out 7 days, 3 days and 1 day before the service date, and on the day itself.</p><div class="fields">
      <label class="field">Send from <select name="reminderFromHour">${hours(settings.reminderFromHour, 0, 23)}</select><small>India time</small></label>
      <label class="field">Until <select name="reminderUntilHour">${hours(settings.reminderUntilHour, 1, 24)}</select><small>Nothing automatic goes out later than this, except the 2-hour booking reminder</small></label>
      <label class="field">Count as “due soon” <input name="reminderWindowDays" type="number" min="1" max="365" required value="${settings.reminderWindowDays}"><small>Days before the service date</small></label>
      <label class="field">Days between services <input name="serviceIntervalDays" type="number" min="1" max="1000" required value="${settings.serviceIntervalDays}"><small>Used when the report gives no next service date, and after each visit</small></label>
      ${pick("dueSoonTemplate", "Template for “due soon”", "Optional. An approved template with name, car, date and link. Lets you message people on any day before the service date.")}
      ${pick("overdueTemplate", "Template for “overdue”", "Optional. Without one, overdue customers get the “due today” template.")}
      <label class="check full"><input type="checkbox" name="feedback" ${settings.feedbackOn === "1" ? html`checked` : ""}> Ask for a rating the day after each visit. Needs the approved template service_feedback.</label>
    </div><datalist id="template-names">${names.map((name) => html`<option value="${name}"></option>`)}</datalist>${save}</form>`;
  },

  connections: ({ settings, connections, webhookProtected }) => {
    const { whatsapp, insights } = connections;
    const hook = `${settings.publicBaseUrl.replace(/\/$/, "")}/webhooks/whatsapp`;
    return html`<div class="form"><section><h2>WhatsApp</h2><p><strong class="${whatsapp.live ? "" : "urgent"}">${whatsapp.live ? `Connected through ${whatsapp.provider === "botspace" ? "Botspace" : "Meta"}` : "Not connected"}</strong>. ${whatsapp.live ? "" : "Messages are saved here but not sent. The keys are set on the server, not in this app."}</p>
        <p style="margin-top:10px">Address for replies: <code>${hook}</code></p>
        ${webhookProtected ? html`<p>Replies are checked with a secret.</p>` : html`<p class="memo" style="margin-top:10px">Replies are not checked yet, so anyone could post a fake one. On the server, set WEBHOOK_SECRET to a long random word. Then give Botspace this address with ?token= and the same word at the end.</p>`}</section>
      <form data-insights style="display:grid;gap:18px"><h2>Tata Insights</h2><p>${insights.detail}</p><div class="fields">
        <label class="field full">Insights token <input name="insightsToken" type="password" autocomplete="off" placeholder="${insights.tokenSet ? "Saved. Paste a new one to replace it" : "Paste the token"}"><small>Kept on the server and never shown again</small></label>
        <label class="field">Next service from <input name="fromDate" type="date" required value="${insights.fromDate || todayIso()}"></label>
        <label class="field">to <input name="toDate" type="date" required value="${insights.toDate || addDays(todayIso(), 30)}"></label></div>
        <div class="row"><button type="submit" class="sec">Save</button><button type="button" class="pri" data-do="sync">Save and fetch customers</button></div><p data-sync role="status"></p></form></div>`;
  },

  uploads: ({ sampleCustomers, connections, storage }) => html`<div class="form">
      ${storage.warning ? html`<section><h2>Where the data is kept</h2><p class="memo"><strong class="urgent">The next app update will erase everything.</strong> The server has no permanent disk. In Railway, add a volume to this service with the mount path <code>/data</code>, then upload the customer list again.</p></section>` : storage.onVolume ? html`<section><h2>Where the data is kept</h2><p>On the permanent disk. App updates do not erase it.</p></section>` : ""}
      <section><h2>Customer list</h2><p class="soft">Excel or CSV from the Next Service Type Report. The same chassis is updated. A new row whose mobile already belongs to another customer is rejected, and that existing customer is not overwritten.</p><div class="row" style="margin-top:12px"><button type="button" class="pri" data-do="upload">Choose file</button><input type="file" hidden accept=".csv,text/csv,.xlsx"><a class="sec" href="/api/import/sample.xlsx" download>Download sample Excel</a><button type="button" class="sec" data-do="add">Add one customer</button></div></section>
      <section><h2>Sample customers</h2><p class="soft">${sampleCustomers ? `${plural(sampleCustomers, "made-up customer")} in the list. They never get a real WhatsApp.` : "Made-up customers for trying the app out."}</p><div class="row" style="margin-top:12px">${sampleCustomers ? html`<button type="button" class="sec warn" data-do="unsample">Remove sample customers</button>` : connections.whatsapp.live ? html`<p>Not available while WhatsApp is connected.</p>` : html`<button type="button" class="sec" data-do="sample">Load sample customers</button>`}</div></section></div>`,

  team: ({ staffAlertSends }, extra) => html`<div class="form"><section><h2>Team WhatsApp numbers</h2><p class="soft">Each booking is given to one saved number, chosen at random among the numbers with the fewest bookings, so every saved number is used. The same booking alert is not sent to every number. That CRE gets the booking, arrival and no-show WhatsApps, with a link to mark them. They do not need a login. In Chats you can also give any customer to one of them, and they are told on WhatsApp.</p>
      <ul class="log">${extra.numbers.length ? extra.numbers.map((row) => html`<li><span><strong>${row.name}</strong><br>${mobile(row.mobile)}</span><span class="row"><button type="button" class="sec" data-do="member" data-id="${row.id}">Edit</button><button type="button" class="sec warn" data-do="unmember" data-id="${row.id}">Remove</button></span></li>`) : html`<li>No numbers yet.</li>`}</ul>
      <div style="margin-top:12px"><button type="button" class="pri" data-do="member">Add number</button></div></section>
      ${[["advisor", "Service advisors", "Add service advisor"], ["mechanic", "Mechanics", "Add mechanic"]].map(([role, title, add]) => {
        const people = extra.staff.filter((person) => person.role === role);
        return html`<section><h2>${title}</h2><p class="soft">${role === "advisor" ? "When a car arrives, one name from this list must be chosen. The dashboard then shows each advisor's cars and ratings." : "Also chosen when a car arrives, so an unhappy customer can be traced to who worked on the car."}</p>
          <ul class="log">${people.length ? people.map((person) => html`<li><strong>${person.name}</strong><span class="row"><button type="button" class="sec" data-do="person" data-role="${role}" data-id="${person.id}">Edit</button><button type="button" class="sec warn" data-do="unperson" data-id="${person.id}">Remove</button></span></li>`) : html`<li>No names yet, so arrivals are saved without one.</li>`}</ul>
          <div style="margin-top:12px"><button type="button" class="pri" data-do="person" data-role="${role}">${add}</button></div></section>`;
      })}
      <section><h2>Latest to the team</h2><ul class="log">${staffAlertSends.length ? staffAlertSends.map((row) => html`<li><span><strong>${row.teamName || mobile(row.mobile)}</strong>, about ${row.name}<br><span class="soft">${templateLabel(row.templateName)}</span>${row.error ? html`<br><span class="urgent">${row.error}</span>` : ""}</span><span class="${row.status === "failed" ? "urgent strong" : "soft"}">${sendStatus(row.status)}<br>${stampDate(row.createdAt, { short: true })}, ${stampTime(row.createdAt)}</span></li>`) : html`<li>Nothing sent yet.</li>`}</ul></section></div>`,

  office: (_, extra) => html`<div class="form"><section><h2>Office PC</h2><p class="soft">The PC that can open Tata Insights sends the report here by itself. It needs a key. The Tata password stays on that PC.</p>
      <ul class="log">${extra.keys.length ? extra.keys.map((key) => html`<li><span><strong>${key.label}</strong><br><span class="soft">${key.prefix}…, ${key.lastUsedAt ? `last used ${stampDate(key.lastUsedAt)}, ${stampTime(key.lastUsedAt)}` : "not used yet"}</span></span>${key.revoked ? html`<span class="soft">Turned off</span>` : html`<button type="button" class="sec warn" data-do="unkey" data-id="${key.id}">Turn off</button>`}</li>`) : html`<li>No keys yet.</li>`}</ul>
      <div style="margin-top:12px"><button type="button" class="pri" data-do="key">Create key</button></div></section></div>`,
};

const extras = {
  reminders: () => api("/api/templates"),
  team: async () => ({ ...(await api("/api/team-numbers")), ...(await api("/api/workshop-staff")) }),
  office: () => api("/api/upload-keys"),
};

export function mount(root, { arg }) {
  const tab = TABS[arg] ? arg : "workshop";
  let extra = {};
  put(root, html`<div class="head"><h1>Settings</h1></div><nav class="tabs" aria-label="Settings">${Object.entries(TABS).map(([key, label]) => html`<a href="#settings/${key}" ${key === tab ? html`aria-current="page"` : ""}>${label}</a>`)}</nav><div data-body><p class="loading">Loading…</p></div>`);
  const body = $("[data-body]", root);
  $('[aria-current="page"]', root).scrollIntoView({ block: "nearest", inline: "center" });

  async function refresh() {
    const [overview, more] = await Promise.all([api("/api/overview"), extras[tab] ? extras[tab]() : {}]);
    extra = more;
    put(body, views[tab](overview, more));
  }

  const act = (work, message) => (button) => busy(button, async () => {
    await work(button);
    toast(message);
    await refresh();
  });
  const ask = (title, text, submit, work) =>
    dialog(title, html`<p>${text}</p>`, {
      submit,
      danger: true,
      onSubmit: async () => {
        await work();
        await refresh();
      },
    });

  body.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.target;
    const values = Object.fromEntries(new FormData(form));
    if (tab === "booking") {
      values.weeklyOff = new FormData(form).getAll("off").join(",");
      values.pickupOffered = form.pickup.checked ? "1" : "0";
    }
    if (tab === "reminders") values.feedbackOn = form.feedback.checked ? "1" : "0";
    busy($('[type="submit"]', form), async () => {
      await patch("/api/settings", values);
      toast("Settings saved.");
      await refresh();
    });
  });
  body.addEventListener("change", (event) => {
    if (event.target.type !== "file") return;
    busy($('[data-do="upload"]', body), async () => {
      if (await uploadFile(event.target)) await refresh();
    });
  });
  actions(body, {
    sync: (button) => busy(button, async () => {
      const form = $("[data-insights]", body);
      if (!form.reportValidity()) return;
      const values = Object.fromEntries(new FormData(form));
      await patch("/api/settings", values);
      $("[data-sync]", body).textContent = "Fetching from Tata Insights. This can take a minute.";
      const result = await post("/api/insights/sync", { fromDate: values.fromDate, toDate: values.toDate }).catch((error) => ({ fallback: true, message: error.message }));
      await refresh();
      const line = $("[data-sync]", body);
      line.className = result.fallback ? "error" : "strong";
      const rejected = result.rejectedMobiles || [];
      line.textContent = result.fallback ? result.message : `${plural(result.imported, "customer")} fetched.${rejected.length ? ` Rejected duplicate mobiles: ${rejected.join(", ")}.` : ""}`;
    }),
    upload: () => $('input[type="file"]', body).click(),
    add: () => editDialog(null),
    sample: act(() => post("/api/import/sample"), "Sample customers loaded."),
    unsample: () => ask("Remove sample customers", "This deletes the made-up customers with their messages and bookings. Your own customers stay.", "Remove", async () => {
      const { removed } = await api("/api/import/sample", { method: "DELETE" });
      toast(`${plural(removed, "sample customer")} removed.`);
    }),
    member: (button) => {
      const row = (extra.numbers || []).find((item) => item.id === Number(button.dataset.id));
      dialog(row ? "Edit number" : "Add number", html`<label class="field">Name <input name="name" required maxlength="80" value="${row?.name}"></label><label class="field">WhatsApp number <input name="mobile" type="tel" inputmode="numeric" required maxlength="15" value="${row ? mobile(row.mobile) : ""}"></label>`, {
        onSubmit: async (values) => {
          await (row ? patch(`/api/team-numbers/${row.id}`, values) : post("/api/team-numbers", values));
          await refresh();
        },
      });
    },
    person: (button) => {
      const { role, id } = button.dataset;
      const row = extra.staff.find((person) => person.id === Number(id));
      dialog(`${row ? "Edit" : "Add"} ${role === "advisor" ? "service advisor" : "mechanic"}`, html`<label class="field">Name <input name="name" required maxlength="80" value="${row?.name}"></label>`, {
        onSubmit: async (values) => {
          await (row ? patch(`/api/workshop-staff/${row.id}`, values) : post("/api/workshop-staff", { role, ...values }));
          await refresh();
        },
      });
    },
    unperson: (button) => ask("Remove name", "They can no longer be chosen for a car. Their past cars and ratings stay on the dashboard.", "Remove", () => api(`/api/workshop-staff/${button.dataset.id}`, { method: "DELETE" })),
    unmember: (button) => ask("Remove number", "This number gets no more booking messages.", "Remove", () => api(`/api/team-numbers/${button.dataset.id}`, { method: "DELETE" })),
    key: () =>
      dialog("Create key", html`<label class="field">Which PC is it for? <input name="label" maxlength="80" value="Office PC"></label>`, {
        submit: "Create",
        onSubmit: async (values) => {
          const { key } = await post("/api/upload-keys", values);
          await refresh();
          const box = dialog("Copy this key now", html`<p>It is shown only once. Paste it into the connector on the office PC.</p><label class="field">Key <input readonly value="${key.key}"></label><button type="button" class="pri" data-do="copy">Copy key</button>`);
          actions(box, {
            copy: async (button) => {
              $("input", box).select();
              await navigator.clipboard?.writeText(key.key).then(() => (button.textContent = "Copied")).catch(() => {});
            },
          });
        },
      }),
    unkey: (button) => ask("Turn off key", "The office PC using this key can no longer send reports.", "Turn off", () => post(`/api/upload-keys/${button.dataset.id}/revoke`)),
  });
  // Never redraw by itself: that would wipe what someone is typing.
  return { refresh: async () => {}, ready: refresh() };
}
