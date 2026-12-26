// The rating page a customer opens from WhatsApp the day after a visit. No sign-in: the link is the key.
import { $, actions, api, busy, html, post, put } from "./ui.js";

const token = location.pathname.split("/").filter(Boolean).pop();
const TEXT = {
  en: {
    other: "हिन्दी", title: "How was your service?", visit: "Visit on", stars: ["Very bad", "Bad", "Okay", "Good", "Very good"], legend: "Choose 1 to 5",
    bad: "What went wrong? We will call you.", good: "Anything you want to tell us? (optional)", send: "Send rating", thanks: "Thank you",
    happy: "We are glad the service went well.", sorry: "We are sorry. Someone from the workshop will call you to put it right.", phone: "Call the workshop",
  },
  hi: {
    other: "English", title: "आपकी सर्विस कैसी रही?", visit: "सर्विस की तारीख", stars: ["बहुत खराब", "खराब", "ठीक", "अच्छी", "बहुत अच्छी"], legend: "1 से 5 में से चुनें",
    bad: "क्या गलत हुआ? हम आपको कॉल करेंगे।", good: "कुछ और बताना चाहते हैं? (ज़रूरी नहीं)", send: "रेटिंग भेजें", thanks: "धन्यवाद",
    happy: "हमें खुशी है कि सर्विस अच्छी रही।", sorry: "हमें खेद है। वर्कशॉप से कोई आपको कॉल करके इसे ठीक करेगा।", phone: "वर्कशॉप को कॉल करें",
  },
};
const root = $("main");
const state = { page: null, lang: "en", rating: 0, comment: "" };

const day = (iso) => new Intl.DateTimeFormat(state.lang === "hi" ? "hi-IN-u-nu-latn" : "en-IN", { timeZone: "UTC", day: "numeric", month: "long" }).format(new Date(`${iso}T00:00:00Z`));

function form(t) {
  return html`<form style="display:grid;gap:18px">
    <fieldset class="options"><legend>${t.legend}</legend>${[5, 4, 3, 2, 1].map((value) => html`<label>${value}<span>${t.stars[value - 1]}</span><input type="radio" name="rating" value="${value}" required ${value === state.rating ? html`checked` : ""}></label>`)}</fieldset>
    ${state.rating ? html`<label class="field">${state.rating <= state.page.unhappy ? t.bad : t.good}<textarea name="comment" rows="4" maxlength="1000">${state.comment}</textarea></label>` : ""}
    <button type="submit" class="pri wide" ${state.rating ? "" : html`disabled`}>${t.send}</button></form>`;
}

function draw(focus) {
  const t = TEXT[state.lang];
  const { customer, dealership, rating, unhappy, visit, workshopPhone } = state.page;
  document.documentElement.lang = state.lang;
  put(
    root,
    html`<header><div class="row between"><strong>${dealership}</strong><button type="button" class="lang" data-do="lang" lang="${state.lang === "hi" ? "en" : "hi"}">${t.other}</button></div>
        <h1>${rating ? `${t.thanks} ${customer.name}` : t.title}</h1><p>${customer.model} ${customer.registration ? html`<span class="plate">${customer.registration}</span>` : ""}</p><p>${t.visit} ${day(visit)}</p></header>
      <div>${rating ? html`<div role="status"><h2>${rating} / 5</h2><p style="margin-top:8px">${rating <= unhappy ? t.sorry : t.happy}</p></div>${rating <= unhappy && workshopPhone ? html`<a class="sec wide" href="tel:${workshopPhone.replace(/[^\d+]/g, "")}">${t.phone}</a>` : ""}` : form(t)}</div>`
  );
  if (focus) $(focus, root)?.focus();
}

async function load() {
  state.page = await api(`/api/rate/${token}`);
  if (state.page.language === "hi") state.lang = "hi";
}

actions(root, {
  lang: () => {
    state.lang = state.lang === "hi" ? "en" : "hi";
    draw('[data-do="lang"]');
  },
});
root.addEventListener("input", (event) => {
  if (event.target.name === "comment") state.comment = event.target.value;
});
root.addEventListener("change", (event) => {
  if (event.target.name !== "rating") return;
  state.rating = Number(event.target.value);
  draw('[name="rating"]:checked');
});
root.addEventListener("submit", (event) => {
  event.preventDefault();
  busy($('[type="submit"]', root), async () => {
    state.page = await post(`/api/rate/${token}`, { rating: state.rating, comment: state.comment });
    draw();
    scrollTo(0, 0);
  });
});

load().then(() => draw()).catch((error) => put($("main > div"), html`<p class="error">${error.message}</p>`));
