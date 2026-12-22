const dueCustomers = [
  {
    name: "Anita Sharma",
    mobile: "98765 00001",
    vehicle: "Nexon · MH12AB1001",
    due: "10 Jan 2027",
    status: "due",
    last: "Not sent",
  },
  {
    name: "Ravi Patil",
    mobile: "98765 00002",
    vehicle: "Punch · MH12AB1002",
    due: "02 Jan 2027",
    status: "due",
    last: "WhatsApp · 18 Dec",
  },
  {
    name: "Sneha Kulkarni",
    mobile: "98765 00003",
    vehicle: "Harrier · MH14CD2003",
    due: "28 Dec 2026",
    status: "due",
    last: "WhatsApp · 17 Dec",
  },
  {
    name: "Imran Qureshi",
    mobile: "98765 00004",
    vehicle: "Altroz · MH14CD2004",
    due: "18 Jan 2027",
    status: "due",
    last: "Not sent",
  },
  {
    name: "Meera Joshi",
    mobile: "98765 00005",
    vehicle: "Tiago · MH12EF3005",
    due: "Overdue · 20 Nov",
    status: "overdue",
    last: "WhatsApp · 12 Dec",
  },
  {
    name: "Vikram Desai",
    mobile: "98765 00006",
    vehicle: "Safari · MH12EF3006",
    due: "05 Jan 2027",
    status: "booked",
    last: "Booked Sat 10:00",
  },
  {
    name: "Pooja Nair",
    mobile: "98765 00007",
    vehicle: "Nexon EV · MH12GH4007",
    due: "Overdue · 28 Nov",
    status: "overdue",
    last: "No reply",
  },
  {
    name: "Kavita Rao",
    mobile: "98765 00009",
    vehicle: "Punch · MH12JK5009",
    due: "22 Dec 2026",
    status: "due",
    last: "WhatsApp · 16 Dec",
  },
  {
    name: "Suresh Iyer",
    mobile: "98765 00010",
    vehicle: "Harrier · MH12JK5010",
    due: "Overdue · 01 Dec",
    status: "overdue",
    last: "Called · 15 Dec",
  },
  {
    name: "Farhan Sheikh",
    mobile: "98765 00012",
    vehicle: "Tiago · MH12LM6012",
    due: "30 Dec 2026",
    status: "due",
    last: "Not sent",
  },
];

const campaigns = [
  {
    name: "December service due",
    detail: "42 customers · template with Booking button · sent 16 Dec",
    state: "Live",
  },
  {
    name: "Overdue service leak",
    detail: "11 customers · second reminder · scheduled 20 Dec 09:00",
    state: "Scheduled",
  },
  {
    name: "Nexon EV first service",
    detail: "Draft · 6 vehicles · not sent",
    state: "Draft",
  },
];

const threads = [
  {
    id: "anita",
    name: "Anita Sharma",
    mobile: "98765 00001",
    vehicle: "Nexon · MH12AB1001",
    preview: "Can I come Saturday morning?",
    unread: 1,
    lastDir: "inbound",
    messages: [
      {
        dir: "out",
        text: "Namaste Anita, your Tata Nexon (MH12AB1001) is due for service around 10 Jan 2027. Book a slot at Akar Tata workshop, Jaipur, Rajasthan.",
        booking: true,
        time: "09:14",
      },
      { dir: "in", text: "Can I come Saturday morning?", time: "09:41" },
    ],
  },
  {
    id: "ravi",
    name: "Ravi Patil",
    mobile: "98765 00002",
    vehicle: "Punch · MH12AB1002",
    preview: "Reminder sent · waiting for reply",
    unread: 0,
    lastDir: "outbound",
    messages: [
      {
        dir: "out",
        text: "Namaste Ravi, your Tata Punch (MH12AB1002) service is due on 2 Jan 2027. Tap Booking to pick a workshop slot.",
        booking: true,
        time: "Yesterday",
      },
    ],
  },
  {
    id: "sneha",
    name: "Sneha Kulkarni",
    mobile: "98765 00003",
    vehicle: "Harrier · MH14CD2003",
    preview: "Booked Mon 11:00, thank you",
    unread: 0,
    lastDir: "inbound",
    messages: [
      {
        dir: "out",
        text: "Namaste Sneha, your Tata Harrier (MH14CD2003) is due for service on 28 Dec 2026.",
        booking: true,
        time: "17 Dec",
      },
      { dir: "in", text: "Booked Mon 11:00, thank you", time: "17 Dec" },
      { dir: "out", text: "Confirmed. See you Monday at 11:00 at Akar Tata, Jaipur, Rajasthan.", time: "17 Dec" },
    ],
  },
  {
    id: "meera",
    name: "Meera Joshi",
    mobile: "98765 00005",
    vehicle: "Tiago · MH12EF3005",
    preview: "Is pickup available from Kothrud?",
    unread: 1,
    lastDir: "inbound",
    messages: [
      {
        dir: "out",
        text: "Namaste Meera, your Tata Tiago (MH12EF3005) service is overdue. Please book a slot this week.",
        booking: true,
        time: "12 Dec",
      },
      { dir: "in", text: "Is pickup available from Kothrud?", time: "12 Dec" },
    ],
  },
  {
    id: "pooja",
    name: "Pooja Nair",
    mobile: "98765 00007",
    vehicle: "Nexon EV · MH12GH4007",
    preview: "Second reminder sent",
    unread: 0,
    lastDir: "outbound",
    messages: [
      {
        dir: "out",
        text: "Namaste Pooja, a reminder that your Nexon EV service is overdue. Booking is still open.",
        booking: true,
        time: "18 Dec",
      },
    ],
  },
  {
    id: "kavita",
    name: "Kavita Rao",
    mobile: "98765 00009",
    vehicle: "Punch · MH12JK5009",
    preview: "What is the approximate cost?",
    unread: 1,
    lastDir: "inbound",
    messages: [
      {
        dir: "out",
        text: "Namaste Kavita, your Tata Punch (MH12JK5009) is due for service on 22 Dec 2026.",
        booking: true,
        time: "16 Dec",
      },
      { dir: "in", text: "What is the approximate cost?", time: "16 Dec" },
    ],
  },
  {
    id: "vikram",
    name: "Vikram Desai",
    mobile: "98765 00006",
    vehicle: "Safari · MH12EF3006",
    preview: "Appointment confirmed for Sat 10:00",
    unread: 0,
    lastDir: "outbound",
    messages: [
      {
        dir: "out",
        text: "Namaste Vikram, your Tata Safari (MH12EF3006) is due for service on 5 Jan 2027.",
        booking: true,
        time: "15 Dec",
      },
      { dir: "in", text: "Saturday 10 works.", time: "15 Dec" },
      { dir: "out", text: "Appointment confirmed for Sat 10:00. See you then.", time: "15 Dec" },
    ],
  },
];

const dueBody = document.getElementById("due-body");
const campaignList = document.getElementById("campaign-list");
const threadRoot = document.getElementById("threads");
const threadHead = document.getElementById("thread-head");
const messagesEl = document.getElementById("messages");
const toastEl = document.getElementById("toast");

let dueFilter = "all";
let threadFilter = "all";
let threadQuery = "";
let activeThreadId = "anita";
let includeBooking = false;
let selectedDay = "";
let selectedTime = "";

function showToast(text) {
  toastEl.textContent = text;
  toastEl.classList.remove("hidden");
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => toastEl.classList.add("hidden"), 2200);
}

function currentScreen() {
  const hash = (location.hash || "#admin").slice(1);
  return ["admin", "crm", "customer"].includes(hash) ? hash : "admin";
}

function renderScreen() {
  const screen = currentScreen();
  document.querySelectorAll(".screen").forEach((el) => {
    el.classList.toggle("active", el.id === `screen-${screen}`);
  });
  document.querySelectorAll(".nav-link").forEach((el) => {
    el.classList.toggle("active", el.dataset.screen === screen);
  });
  if (screen === "crm") renderThreads();
}

function renderDue() {
  const rows = dueCustomers.filter((row) => dueFilter === "all" || row.status === dueFilter);
  dueBody.innerHTML = rows
    .map(
      (row) => `<tr>
        <td><strong>${row.name}</strong><br /><span class="muted">${row.mobile}</span></td>
        <td>${row.vehicle}</td>
        <td><span class="tag ${row.status}">${row.status === "due" ? "Due soon" : row.status === "overdue" ? "Overdue" : "Booked"}</span><br />${row.due}</td>
        <td>${row.last}</td>
        <td><button type="button" class="btn ghost small" data-open-crm="${row.name}">Open chat</button></td>
      </tr>`
    )
    .join("");
}

function renderCampaigns() {
  campaignList.innerHTML = campaigns
    .map(
      (item) => `<li>
        <strong>${item.name}</strong>
        <p>${item.detail}</p>
        <span class="tag ${item.state === "Live" ? "booked" : item.state === "Scheduled" ? "due" : "overdue"}">${item.state}</span>
      </li>`
    )
    .join("");
}

function visibleThreads() {
  return threads.filter((thread) => {
    const matchesFilter =
      threadFilter === "all" ||
      (threadFilter === "inbound" && thread.lastDir === "inbound") ||
      (threadFilter === "outbound" && thread.lastDir === "outbound");
    const q = threadQuery.trim().toLowerCase();
    const matchesQuery = !q || thread.name.toLowerCase().includes(q) || thread.mobile.includes(q);
    return matchesFilter && matchesQuery;
  });
}

function renderThreads() {
  const list = visibleThreads();
  if (!list.some((thread) => thread.id === activeThreadId) && list[0]) {
    activeThreadId = list[0].id;
  }
  threadRoot.innerHTML = list
    .map(
      (thread) => `<button type="button" class="thread ${thread.id === activeThreadId ? "active" : ""}" data-thread="${thread.id}">
        <strong>${thread.name} ${thread.unread ? `<span class="unread">${thread.unread}</span>` : ""}</strong>
        <span>${thread.preview}</span>
        <em>${thread.lastDir === "inbound" ? "Inbound" : "Outbound"} · ${thread.vehicle}</em>
      </button>`
    )
    .join("");
  renderActiveThread();
}

function renderActiveThread() {
  const thread = threads.find((item) => item.id === activeThreadId) || threads[0];
  threadHead.innerHTML = `<h3>${thread.name}</h3><p>${thread.mobile} · ${thread.vehicle}</p>`;
  messagesEl.innerHTML = thread.messages
    .map(
      (msg) => `<article class="msg ${msg.dir}">
        <span class="dir">${msg.dir === "out" ? "Outbound" : "Inbound"}</span>
        <p>${msg.text}</p>
        ${msg.booking ? '<span class="cta">Booking</span>' : ""}
        <time>${msg.time}</time>
      </article>`
    )
    .join("");
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function openThreadByName(name) {
  const thread = threads.find((item) => item.name === name);
  if (thread) {
    activeThreadId = thread.id;
    thread.unread = 0;
  }
  location.hash = "#crm";
  renderThreads();
}

document.querySelectorAll("[data-goto]").forEach((btn) => {
  btn.addEventListener("click", () => {
    location.hash = `#${btn.dataset.goto}`;
  });
});

document.querySelectorAll("[data-due]").forEach((btn) => {
  btn.addEventListener("click", () => {
    dueFilter = btn.dataset.due;
    document.querySelectorAll("[data-due]").forEach((chip) => chip.classList.toggle("active", chip === btn));
    renderDue();
  });
});

dueBody.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-open-crm]");
  if (btn) openThreadByName(btn.dataset.openCrm);
});

document.getElementById("mock-sync").addEventListener("click", () => {
  showToast("Sample list refreshed. Tata Insights was not contacted.");
});

document.getElementById("new-campaign").addEventListener("click", () => {
  showToast("Campaign draft saved in this mockup only. No WhatsApp sent.");
});

document.querySelectorAll("[data-thread-filter]").forEach((btn) => {
  btn.addEventListener("click", () => {
    threadFilter = btn.dataset.threadFilter;
    document.querySelectorAll("[data-thread-filter]").forEach((chip) => chip.classList.toggle("active", chip === btn));
    renderThreads();
  });
});

document.getElementById("thread-search").addEventListener("input", (event) => {
  threadQuery = event.target.value;
  renderThreads();
});

threadRoot.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-thread]");
  if (!btn) return;
  activeThreadId = btn.dataset.thread;
  const thread = threads.find((item) => item.id === activeThreadId);
  if (thread) thread.unread = 0;
  renderThreads();
});

document.getElementById("insert-booking").addEventListener("click", () => {
  includeBooking = true;
  showToast("Next reply will include a Booking button.");
});

document.getElementById("composer").addEventListener("submit", (event) => {
  event.preventDefault();
  const input = document.getElementById("reply");
  const text = input.value.trim();
  if (!text) return;
  const thread = threads.find((item) => item.id === activeThreadId);
  thread.messages.push({
    dir: "out",
    text,
    booking: includeBooking,
    time: "Now",
  });
  thread.preview = text;
  thread.lastDir = "outbound";
  includeBooking = false;
  input.value = "";
  renderThreads();
  showToast("Reply saved in this mockup. WhatsApp was not sent.");
});

const bookingBtn = document.getElementById("booking-btn");
const sheet = document.getElementById("booking-sheet");
const confirmBtn = document.getElementById("confirm-booking");

function updateConfirm() {
  confirmBtn.disabled = !(selectedDay && selectedTime);
}

bookingBtn.addEventListener("click", () => {
  sheet.classList.remove("hidden");
});

document.getElementById("close-sheet").addEventListener("click", () => {
  sheet.classList.add("hidden");
});

document.getElementById("day-slots").addEventListener("click", (event) => {
  const btn = event.target.closest("[data-day]");
  if (!btn) return;
  selectedDay = btn.dataset.day;
  document.querySelectorAll("#day-slots button").forEach((el) => el.classList.toggle("active", el === btn));
  updateConfirm();
});

document.getElementById("time-slots").addEventListener("click", (event) => {
  const btn = event.target.closest("[data-time]");
  if (!btn) return;
  selectedTime = btn.dataset.time;
  document.querySelectorAll("#time-slots button").forEach((el) => el.classList.toggle("active", el === btn));
  updateConfirm();
});

confirmBtn.addEventListener("click", () => {
  sheet.classList.add("hidden");
  const reply = document.getElementById("customer-reply");
  document.getElementById("customer-reply-text").textContent =
    `Please book ${selectedDay} at ${selectedTime} for MH12AB1001.`;
  reply.classList.remove("hidden");
  showToast("Sample booking captured on this screen only.");
});

window.addEventListener("hashchange", renderScreen);

renderDue();
renderCampaigns();
renderThreads();
renderScreen();
if (!location.hash) location.hash = "#admin";
