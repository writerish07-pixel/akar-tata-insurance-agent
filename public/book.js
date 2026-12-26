import { $, actions, api, busy, dialog, html, post, put } from "./ui.js";

const token = location.pathname.split("/").filter(Boolean).pop();
const TEXT = {
  en: {
    other: "हिन्दी", title: "Book your service", change: "Change your booking", hello: "Hello", day: "Which day?", time: "What time?", full: "This hour is full. Choose another time.",
    left: (n) => (n === 1 ? "1 place left in this hour" : `${n} places left in this hour`), hours: "Any time from 9:30 am to 5:00 pm", outside: "Choose a time from 9:30 am to 5:00 pm", car: "How will the car come?", drive: "I will bring it", pickup: "Collect it from home",
    book: "Book service", save: "Change booking", keep: "Keep the old time", booked: "Your service is booked", confirmed: "Your service is confirmed",
    call: "The workshop may call you to confirm.", soon: "We will see you at the workshop.", move: "Change the time", cancel: "Cancel booking", sure: "Cancel your booking?",
    sureText: "Your place will be given to someone else. You can book again with the same link.", yes: "Yes, cancel", cancelled: "Your booking is cancelled. You can choose a new time below.",
    phone: "Call the workshop", map: "Open the map", none: "No times are open right now. Please call the workshop.", collected: "We will collect the car from your home.", back: "Go back", here: "Your car has arrived at the workshop.",
  },
  hi: {
    other: "English", title: "सर्विस बुक करें", change: "समय बदलें", hello: "नमस्ते", day: "किस दिन?", time: "किस समय?", full: "यह घंटा भर गया है। दूसरा समय चुनें।",
    left: (n) => `इस घंटे में ${n} जगह बाकी`, hours: "सुबह 9:30 से शाम 5:00 तक कोई भी समय", outside: "सुबह 9:30 से शाम 5:00 तक का समय चुनें", car: "गाड़ी कैसे आएगी?", drive: "मैं खुद लाऊँगा/लाऊँगी", pickup: "घर से ले जाएँ",
    book: "सर्विस बुक करें", save: "समय बदलें", keep: "पुराना समय रखें", booked: "आपकी सर्विस बुक हो गई है", confirmed: "आपकी सर्विस पक्की हो गई है",
    call: "पक्का करने के लिए वर्कशॉप आपको कॉल कर सकती है।", soon: "वर्कशॉप पर मिलते हैं।", move: "समय बदलें", cancel: "बुकिंग रद्द करें", sure: "बुकिंग रद्द करें?",
    sureText: "आपकी जगह किसी और को मिल जाएगी। आप इसी लिंक से फिर बुक कर सकते हैं।", yes: "हाँ, रद्द करें", cancelled: "आपकी बुकिंग रद्द हो गई है। नीचे नया समय चुन सकते हैं।",
    phone: "वर्कशॉप को कॉल करें", map: "नक्शा खोलें", none: "अभी कोई समय खाली नहीं है। कृपया वर्कशॉप को कॉल करें।", collected: "हम गाड़ी आपके घर से ले जाएँगे।", back: "वापस", here: "आपकी गाड़ी वर्कशॉप पहुँच गई है।",
  },
};
const root = $("main");
const state = { data: null, lang: "en", day: "", time: "", transport: "drive", changing: false, message: "" };

const locale = () => (state.lang === "hi" ? "hi-IN-u-nu-latn" : "en-IN");
const format = (iso, options) => new Intl.DateTimeFormat(locale(), { timeZone: "UTC", ...options }).format(new Date(`${iso}T00:00:00Z`));
const clock = (value) => new Intl.DateTimeFormat(locale(), { timeZone: "UTC", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(`2026-01-01T${value}:00Z`));

function help(t) {
  const { workshopPhone, mapsUrl } = state.data;
  if (!workshopPhone && !mapsUrl) return "";
  // A workshop number can be a landline, so it is dialled as typed.
  return html`<div class="${workshopPhone && mapsUrl ? "two" : ""}">${workshopPhone ? html`<a class="sec wide" href="tel:${workshopPhone.replace(/[^\d+]/g, "")}">${t.phone}</a>` : ""}${mapsUrl ? html`<a class="sec wide" href="${mapsUrl}" target="_blank" rel="noreferrer">${t.map}</a>` : ""}</div>`;
}

function doneView(t, booking) {
  const arrived = booking.arrival === "arrived";
  return html`<div role="status"><h2>${booking.status === "confirmed" ? t.confirmed : t.booked}</h2>
      <p style="font-size:24px;font-weight:700;margin-top:10px">${format(booking.date, { weekday: "long", day: "numeric", month: "long" })}<br>${clock(booking.time)}</p>
      <p style="margin-top:8px">${arrived ? t.here : booking.transport === "pickup" ? t.collected : booking.status === "confirmed" ? t.soon : t.call}</p></div>
    ${help(t)}
    ${booking.canChange ? html`<div class="two"><button type="button" class="sec" data-do="move">${t.move}</button><button type="button" class="sec warn" data-do="cancel">${t.cancel}</button></div>` : ""}`;
}

function chosenTime(value) {
  return String(value || "").slice(0, 5);
}

function inHours(slots, time) {
  const chosen = chosenTime(time);
  return Boolean(chosen && chosen >= slots.from && chosen <= slots.until);
}

function placesLeft(slots, day, time) {
  return slots.left[`${day} ${chosenTime(time).slice(0, 2)}`] || 0;
}

function timeChoice(t, slots) {
  const time = chosenTime(state.time);
  const left = time && inHours(slots, time) ? placesLeft(slots, state.day, time) : 0;
  return {
    time,
    ready: Boolean(time && inHours(slots, time) && left),
    note: !time ? t.hours : !inHours(slots, time) ? t.outside : left ? t.left(left) : t.full,
  };
}

function refreshTime(t) {
  const choice = timeChoice(t, state.data.slots);
  const field = $('[name="time"]', root);
  const note = field?.parentElement?.querySelector("small");
  const button = $('[type="submit"]', root);
  if (note) note.textContent = choice.note;
  if (button) button.disabled = !choice.ready;
}

function formView(t) {
  const { slots, pickupOffered } = state.data;
  if (!slots.days.length) return html`<p>${t.none}</p>${help(t)}`;
  if (!slots.days.includes(state.day)) state.day = slots.days[0];
  const { time, ready, note } = timeChoice(t, slots);
  return html`${state.message ? html`<p class="memo" role="status">${state.message}</p>` : ""}
    <form style="display:grid;gap:20px">
      <fieldset class="pick"><legend>${t.day}</legend>${slots.days.map((day) => html`<label><small>${format(day, { weekday: "short" })}</small>${format(day, { day: "numeric", month: "short" })}<input type="radio" name="day" value="${day}" ${day === state.day ? html`checked` : ""}></label>`)}</fieldset>
      <label class="field">${t.time}<input type="time" name="time" min="${slots.from}" max="${slots.until}" step="60" value="${time}" required><small>${note}</small></label>
      ${pickupOffered ? html`<fieldset class="options"><legend>${t.car}</legend>${["drive", "pickup"].map((way) => html`<label>${t[way]}<input type="radio" name="transport" value="${way}" ${way === state.transport ? html`checked` : ""}></label>`)}</fieldset>` : ""}
      <button type="submit" class="pri wide" ${ready ? "" : html`disabled`}>${state.changing ? t.save : t.book}</button>
      ${state.changing ? html`<button type="button" class="sec wide" data-do="keep">${t.keep}</button>` : ""}
    </form>${help(t)}`;
}

function draw(focus) {
  const t = TEXT[state.lang];
  const { customer, booking, dealership } = state.data;
  const showForm = !booking || state.changing;
  document.documentElement.lang = state.lang;
  put(
    root,
    html`<header><div class="row between"><strong>${dealership}</strong><button type="button" class="lang" data-do="lang" lang="${state.lang === "hi" ? "en" : "hi"}">${t.other}</button></div>
        <h1>${showForm ? (state.changing ? t.change : t.title) : `${t.hello} ${customer.name}`}</h1><p>${customer.model} ${customer.registration ? html`<span class="plate">${customer.registration}</span>` : ""}</p></header>
      <div>${showForm ? formView(t) : doneView(t, booking)}</div>`
  );
  if (focus) $(focus, root)?.focus();
}

async function load() {
  state.data = await api(`/api/book/${token}`);
  state.lang = state.data.language || state.lang;
}

actions(root, {
  lang: () => {
    state.lang = state.lang === "hi" ? "en" : "hi";
    state.data.language = state.lang;
    state.message = "";
    draw('[data-do="lang"]');
  },
  move: () => {
    state.changing = true;
    state.time = "";
    draw('[name="day"]:checked');
  },
  keep: () => {
    state.changing = false;
    draw();
  },
  cancel: () => {
    const t = TEXT[state.lang];
    const box = dialog(t.sure, html`<p>${t.sureText}</p>`, {
      submit: t.yes,
      danger: true,
      onSubmit: async () => {
        const { lang } = state;
        await post(`/api/book/${token}/cancel`, { language: lang });
        await load();
        state.message = TEXT[lang].cancelled;
        draw();
      },
    });
    $("[data-close]", box).textContent = t.back;
  },
});
function rememberTime(event) {
  if (event.target.name !== "time") return false;
  state.time = chosenTime(event.target.value);
  refreshTime(TEXT[state.lang]);
  return true;
}
root.addEventListener("input", rememberTime);
root.addEventListener("change", (event) => {
  if (rememberTime(event)) return;
  const { name, value } = event.target;
  state[name] = value;
  draw(`[name="${name}"][value="${value}"]`);
});
root.addEventListener("submit", (event) => {
  event.preventDefault();
  busy($('[type="submit"]', root), async () => {
    try {
      await post(`/api/book/${token}${state.changing ? "/change" : ""}`, { date: state.day, time: state.time, transport: state.transport, language: state.lang });
      state.changing = false;
      state.message = "";
    } finally {
      // Also after a refusal: someone else may have taken the last place, so show what is really left.
      await load();
      draw();
      scrollTo(0, 0);
    }
  });
});

load().then(() => draw()).catch((error) => put($("main > div"), html`<p class="error">${error.message}</p>`));
