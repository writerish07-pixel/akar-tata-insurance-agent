import { $, api, busy, dialog, html, post, put, toast } from "./ui.js";
import * as today from "./screens/today.js";
import * as bookings from "./screens/bookings.js";
import * as chats from "./screens/chats.js";
import * as customers from "./screens/customers.js";
import * as campaigns from "./screens/campaigns.js";
import * as cre from "./screens/cre.js";
import * as dashboard from "./screens/dashboard.js";
import * as messages from "./screens/messages.js";
import * as my from "./screens/my.js";
import * as scorecard from "./screens/scorecard.js";
import * as settings from "./screens/settings.js";
import * as users from "./screens/users.js";

// A CRE login gets these pages and nothing else.
const CRE_SCREENS = {
  day: [my.day, "My day"],
  mine: [my.customers, "My customers", "Customers"],
  chats: [chats, "Chats"],
  booked: [my.bookings, "My bookings", "Bookings"],
  numbers: [my.numbers, "My numbers", "Numbers"],
};
// name: [screen, label, admin only]
const SCREENS = {
  dashboard: [dashboard, "Dashboard", true],
  today: [today, "Today", false],
  bookings: [bookings, "Bookings", false],
  chats: [chats, "Chats", false],
  customers: [customers, "Customers", false],
  cre: [cre, "CRE stats", false],
  scorecard: [scorecard, "Scorecard", true],
  campaigns: [campaigns, "Send reminders", false],
  messages: [messages, "Messages", true],
  users: [users, "Users", true],
  settings: [settings, "Settings", true],
};
const PHONE = ["today", "bookings", "chats", "customers"];
// Links and bookmarks from the earlier version.
const OLD = { admin: "dashboard", crm: "today", inbox: "chats", customer: "messages" };
const REFRESH_MS = 5000;

const main = $("main");
let user = null;
let screen = null;
let counts = {};

const isCre = () => user.role === "cre";
const screens = () => (isCre() ? CRE_SCREENS : SCREENS);
const allowed = () => isCre() ? Object.entries(CRE_SCREENS) : Object.entries(SCREENS).filter(([, [, , adminOnly]]) => !adminOnly || user.role === "admin");
const badge = (name) => {
  const value = name === "today" || name === "day" ? counts.all : name === "chats" ? counts.reply : 0;
  return value ? html`<span class="badge">${value}</span>` : "";
};

function where() {
  const [name, arg] = location.hash.slice(1).split("/");
  const wanted = OLD[name] || name;
  const home = isCre() ? "day" : user.role === "admin" ? "dashboard" : "today";
  return allowed().some(([key]) => key === wanted) ? { name: wanted, arg } : { name: home, arg: "" };
}

function drawNav() {
  const { name } = where();
  const link = (key, label) => html`<a href="#${key}" ${key === name ? html`aria-current="page"` : ""}>${label}${badge(key)}</a>`;
  put($(".side nav"), allowed().map(([key, [, label]]) => link(key, label)));
  if (isCre()) return put($(".phone-bar"), allowed().map(([key, [, label, short]]) => link(key, short || label)));
  put($(".phone-bar"), html`${PHONE.map((key) => link(key, SCREENS[key][1]))}<a href="#more" data-more ${PHONE.includes(name) ? "" : html`aria-current="page"`}>More</a>`);
}

function onCounts(next) {
  counts = { ...counts, ...next };
  drawNav();
}

async function show() {
  const { name, arg } = where();
  screen?.destroy?.();
  // A fresh element drops the old screen's listeners with it.
  const root = document.createElement("div");
  main.replaceChildren(root);
  document.title = `${screens()[name][1]} · Akar Tata`;
  scrollTo(0, 0);
  drawNav();
  const mounted = screens()[name][0].mount(root, { arg, user, onCounts });
  screen = mounted;
  try {
    await mounted.ready;
  } catch (error) {
    if (screen !== mounted) return;
    const old = root.querySelector(".loading");
    if (old) put(old, html`${error.message} <button type="button" class="sec" onclick="location.reload()">Try again</button>`);
    else toast(error.message, true);
  }
}

function more() {
  const rest = allowed().filter(([key]) => !PHONE.includes(key));
  const box = dialog(`Signed in as ${user.userId}`, html`<ul>${rest.map(([key, [, label]]) => html`<li><a class="sec wide" style="margin-bottom:8px" href="#${key}">${label}</a></li>`)}<li><button type="button" class="sec wide" data-out>Sign out</button></li></ul>`);
  box.addEventListener("click", (event) => {
    if (event.target.closest("a")) box.close();
    if (event.target.closest("[data-out]")) signOut();
  });
}

async function signOut() {
  await busy(null, () => post("/api/logout"));
  location.href = "/login";
}

$(".phone-bar").addEventListener("click", (event) => {
  if (!event.target.closest("[data-more]")) return;
  event.preventDefault();
  more();
});
document.querySelectorAll("[data-out]").forEach((button) => button.addEventListener("click", signOut));
addEventListener("hashchange", () => {
  document.querySelectorAll("dialog").forEach((box) => box.close());
  show();
});

// Keep the page current, but not while a dialog is open or nobody is looking.
async function tick() {
  if (document.hidden || $("dialog[open]")) return;
  try {
    onCounts((await api("/api/counts")).counts);
    await screen?.refresh();
  } catch {
    // The next round tries again.
  }
}
setInterval(tick, REFRESH_MS);
document.addEventListener("visibilitychange", tick);

(async () => {
  try {
    ({ user } = await api("/api/me"));
    $("#signed-in").textContent = `Signed in as ${user.userId}`;
    const data = await api("/api/counts");
    counts = data.counts;
    $("#whatsapp-state").textContent = data.whatsapp.live ? "WhatsApp connected" : "WhatsApp not connected";
    $(".notice").hidden = data.whatsapp.live;
    $(".phone-top button").hidden = !isCre();
    $("[data-connect]").hidden = user.role !== "admin";
    await show();
  } catch (error) {
    put(main, html`<p class="loading">${error.message} <button type="button" class="sec" onclick="location.reload()">Try again</button></p>`);
  }
})();
