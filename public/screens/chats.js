import { $, actions, api, busy, callState, date, debounce, dialog, due, html, mobile, patch, plate, post, put, sendStatus, slot, stampDate, stampTime, telLink, templateLabel, toast } from "../ui.js";
import { bookDialog, bookingBox, confirmBooking, editDialog, markArrival, remind } from "./customer.js";

const VIEWS = [["waiting", "Waiting"], ["mine", "Mine"], ["all", "All"]];

export function mount(root, { arg, user, onCounts }) {
  const own = user.role === "cre";
  const views = own ? VIEWS.filter(([key]) => key !== "mine") : VIEWS;
  const state = { view: arg ? "all" : "waiting", q: "", id: arg ? Number(arg) : null, thread: null, chats: [], staff: [], cres: [], includeBooking: false };
  put(
    root,
    html`<div class="head"><div><h1>Chats</h1><p>${own ? "WhatsApp messages with customers given to you." : "WhatsApp replies from customers."}</p></div></div>
      <div class="chat ${arg ? "open" : ""}">
        <section class="chat-list" aria-label="Conversations"><div><div class="chips" role="group" aria-label="Show"></div>
          <label style="display:block;margin-top:10px"><span class="sr">Search chats</span><input type="search" placeholder="Name, mobile or number plate"></label></div><ul></ul></section>
        <section class="thread" aria-label="Conversation"><p class="empty">Choose a conversation.</p></section>
        <aside class="chat-side" aria-label="Customer details"></aside>
      </div>`
  );
  const box = $(".chat", root);
  const pane = $(".thread", root);
  document.body.classList.toggle("in-chat", Boolean(arg));

  async function loadList() {
    const asked = `${state.view}|${state.q}`;
    const data = await api(`/api/chats?view=${state.view}&q=${encodeURIComponent(state.q)}`);
    if (asked !== `${state.view}|${state.q}`) return;
    state.chats = data.chats;
    state.staff = data.staff;
    state.cres = data.cres;
    state.live = data.whatsapp.live;
    onCounts({ reply: data.counts.waiting });
    put($(".chips", root), views.map(([key, label]) => html`<button type="button" class="chip" data-do="view" data-view="${key}" aria-pressed="${String(!state.q && state.view === key)}">${label} ${data.counts[key]}</button>`));
    put(
      $(".chat-list ul", root),
      data.chats.length
        ? data.chats.map(
            (chat) => html`<li><button type="button" data-do="open" data-id="${chat.id}" ${chat.id === state.id ? html`aria-current="true"` : ""}>
              <span class="row between" style="flex-wrap:nowrap"><strong class="clip">${chat.name}</strong><span class="small soft" style="flex:none">${stampDate(chat.lastAt) === stampDate(Date.now()) ? stampTime(chat.lastAt) : stampDate(chat.lastAt, { short: true })}</span></span>
              <span class="clip ${chat.unread ? "strong" : ""}">${chat.lastDir === "out" ? "You: " : ""}${chat.preview}</span>
              <span class="small ${chat.waiting && (own || !chat.assignedName) ? "urgent strong" : "soft"}">${[chat.waiting && "Waiting for a reply", own ? "" : chat.assignedTo === user.id ? "Yours" : chat.assignedName || (chat.waiting && "nobody assigned"), chat.booking && (chat.booking.status === "confirmed" ? "Booking confirmed" : callState(chat.booking)), !own && chat.booking?.assignedName].filter(Boolean).join(", ") || chat.registration}</span>
            </button></li>`
          )
        : html`<li class="empty" style="padding-inline:16px">${state.q ? "Nobody matches." : state.view === "waiting" ? "Nobody is waiting for a reply." : "No chats here."}</li>`
    );
  }

  function bubbles() {
    let day = "";
    return state.thread.messages.map((message) => {
      const stamp = stampDate(message.createdAt);
      const mark = stamp === day ? "" : html`<p class="day-mark">${stamp}</p>`;
      day = stamp;
      const out = message.direction === "out";
      const failed = message.status === "failed";
      const label = [out && message.sentBy && (message.sentBy === user.userId ? "You" : message.sentBy), out && message.templateName && templateLabel(message.templateName), stampTime(message.createdAt), out && sendStatus(message.status), message.status === "web" && "On the booking page", message.status === "rated" && "On the rating page"].filter(Boolean).join(", ");
      return html`${mark}<div class="bubble ${out ? "out" : ""} ${failed ? "failed" : ""}">${message.body}${out && message.bookingUrl ? html`<a class="cta" href="${message.bookingUrl}" target="_blank" rel="noreferrer">Book service</a>` : ""}<small>${label}${failed && message.error ? html`<br>${message.error}` : ""}</small></div>`;
    });
  }

  function quickReplies() {
    const { customer, language } = state.thread;
    const hindi = language === "hi";
    return [
      [hindi ? "थोड़ी देर में कॉल करेंगे" : "We will call you", hindi ? "धन्यवाद। हम आपको थोड़ी देर में कॉल करेंगे।" : "Thank you. We will call you shortly."],
      customer.dueDate && [hindi ? "सर्विस की तारीख" : "Service due date", hindi ? `आपकी ${customer.model} की सर्विस ${date(customer.dueDate)} को होनी है।` : `Your ${customer.model} service is due on ${date(customer.dueDate)}.`],
    ].filter(Boolean);
  }

  function creBox(cre) {
    const { alert } = cre;
    const failed = !alert || alert.status === "failed" || alert.status === "skipped";
    return html`<div class="slot-box"><strong>Given to ${cre.name}</strong><br>
      ${failed ? html`<span class="urgent">The WhatsApp did not reach them. ${alert?.error || ""}</span>` : html`<span class="small soft">${alert.status === "recorded" ? "WhatsApp is not connected, so nothing was sent" : "WhatsApp sent"}, ${stampDate(alert.at, { short: true })}, ${stampTime(alert.at)}</span>`}
      ${cre.result ? html`<br>${cre.result === "contacted" ? "Spoke to the customer" : "Could not reach the customer"}, ${stampDate(cre.resultAt, { short: true })}, ${stampTime(cre.resultAt)}${cre.note ? html`<br><q>${cre.note}</q>` : ""}` : ""}
      ${failed ? html`<div class="row"><button type="button" class="sec" data-do="tell" data-cre="${cre.id}">Send again</button></div>` : ""}</div>`;
  }

  function sideView() {
    const { customer, note, noteBy, language, cre } = state.thread;
    return html`<h2 style="font-size:20px">${customer.model}</h2>${plate(customer)}
      <dl style="margin-top:12px" class="facts"><dt>Service</dt><dd class="${customer.daysUntilDue < 0 && !customer.booking ? "urgent" : ""}">${due(customer).replace(/^Service /, "")}</dd><dt>Last</dt><dd>${date(customer.lastService) || "Not known"}</dd>${language ? html`<dt>Language</dt><dd>${language === "hi" ? "Hindi" : "English"}</dd>` : ""}</dl>
      ${cre && !own ? creBox(cre) : ""}${bookingBox(customer, { mine: own })}
      ${customer.booking ? "" : html`<button type="button" class="pri wide" style="margin-top:14px" data-do="book">Book a time</button>`}
      <h3 style="margin:18px 0 4px">Team note</h3>${note ? html`<p class="memo">${note}</p><p class="small soft">${noteBy}</p>` : ""}<button type="button" class="link" data-do="note">${note ? "Change note" : "Add a note"}</button>
      ${own ? "" : html`<p><button type="button" class="link" data-do="edit">Edit customer</button></p>`}`;
  }

  function drawThread() {
    const { customer, window: replyWindow, assignedTo, cre } = state.thread;
    const waiting = state.thread.messages.some((message) => message.direction === "in");
    put(
      pane,
      html`<header><div class="row"><button type="button" class="sec back" data-do="back">Back</button><div><h2 style="font-size:20px">${customer.name}</h2><a href="${telLink(customer.mobile)}">${mobile(customer.mobile)}</a></div></div>
          <div class="row">${own ? "" : html`<label><span class="sr">Who looks after this chat</span><select data-assign><option value="">Nobody assigned</option>
            <optgroup label="Has a login">${state.staff.map((person) => html`<option value="user:${person.id}" ${person.id === assignedTo ? html`selected` : ""}>${person.id === user.id ? "Assigned to you" : person.name}</option>`)}</optgroup>
            ${state.cres.length ? html`<optgroup label="CRE, told on WhatsApp">${state.cres.map((person) => html`<option value="cre:${person.id}" ${person.id === cre?.id ? html`selected` : ""}>${person.name}</option>`)}</optgroup>` : ""}</select></label>`}
          ${waiting ? html`<button type="button" class="sec" data-do="done">No reply needed</button>` : ""}</div></header>
        <div class="messages" tabindex="0" aria-label="Messages" aria-live="polite"></div>
        <form class="composer">
          ${replyWindow.open
            ? html`${replyWindow.until ? html`<p class="small soft">You can type freely until ${stampTime(replyWindow.until)}, ${stampDate(replyWindow.until)}. After that, WhatsApp only allows a reminder.</p>` : ""}
              <div class="chips">${quickReplies().map(([label, text]) => html`<button type="button" class="chip" data-do="quick" data-text="${text}">${label}</button>`)}<button type="button" class="chip" data-do="free">Free times</button><button type="button" class="chip" data-do="book">Book a time</button>${state.live || own ? "" : html`<button type="button" class="chip" data-do="pretend">Try a customer reply</button>`}</div>
              <label for="reply" class="sr">Reply to ${customer.name}</label><textarea id="reply" rows="2" placeholder="Write a reply"></textarea>
              <div class="row between"><button type="button" class="sec" data-do="link" aria-pressed="false">Add booking link</button><button type="submit" class="pri">Send reply</button></div>`
            : html`<p>WhatsApp allows a typed reply only within 24 hours of the customer's last message.</p><div class="row"><a class="sec" href="${telLink(customer.mobile)}">Call</a>${customer.booking ? "" : html`<button type="button" class="pri" data-do="remind">Send reminder</button>`}</div>`}
        </form>`
    );
    drawMessages(true);
  }

  function drawMessages(toEnd) {
    const list = $(".messages", pane);
    const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
    put(list, state.thread.messages.length ? bubbles() : html`<p class="empty">No messages yet.</p>`);
    if (toEnd || atEnd) list.scrollTop = list.scrollHeight;
    put($(".chat-side", root), sideView());
  }

  async function loadThread({ redraw = false } = {}) {
    const wanted = state.id;
    if (!wanted) return;
    let data;
    try {
      data = await api(`/api/threads/${wanted}`);
    } catch (error) {
      // Deleted, or given to someone else while it was open: stop showing it.
      if (error.status === 404 && wanted === state.id) leave();
      throw error;
    }
    if (wanted !== state.id) return;
    const windowChanged = state.thread && state.thread.window.open !== data.window.open;
    const typing = $("#reply", pane)?.value;
    state.thread = data;
    if (redraw || windowChanged || !$(".messages", pane)) drawThread();
    else drawMessages(false);
    if (typing && !redraw && $("#reply", pane)) $("#reply", pane).value = typing;
  }

  function leave() {
    box.classList.remove("open");
    document.body.classList.remove("in-chat");
    state.id = null;
    state.thread = null;
    put(pane, html`<p class="empty">Choose a conversation.</p>`);
    put($(".chat-side", root), "");
    history.replaceState(null, "", "#chats");
  }

  async function open(id) {
    state.id = Number(id);
    state.includeBooking = false;
    box.classList.add("open");
    document.body.classList.add("in-chat");
    history.replaceState(null, "", `#chats/${id}`);
    await loadThread({ redraw: true });
    await loadList();
  }

  const refresh = async () => {
    await loadThread().catch((error) => {
      if (error.status !== 404) throw error;
      toast("This chat is no longer open to you.", true);
    });
    await loadList();
  };
  const after = async () => {
    await loadThread({ redraw: true });
    await loadList();
  };
  async function assign(body) {
    const { alert, cre } = await post(`/api/threads/${state.id}/assign`, body);
    await refresh();
    if (!alert) return toast(body.userId ? "Assigned." : "Nobody is assigned now.");
    if (alert.alreadySent) return toast(`${cre.name} was already told on WhatsApp.`);
    if (!alert.sent) return toast(`Given to ${cre.name}, but the WhatsApp was not sent. ${alert.error}`, true);
    return toast(alert.mode === "local" ? `Given to ${cre.name}. WhatsApp is not connected, so nothing was sent.` : `Given to ${cre.name} and told on WhatsApp.`);
  }
  const insert = (text) => {
    const field = $("#reply", pane);
    field.value = field.value ? `${field.value.trimEnd()} ${text}` : text;
    field.focus();
  };

  actions(root, {
    view: (button) => {
      state.view = button.dataset.view;
      state.q = "";
      $('input[type="search"]', root).value = "";
      busy(null, async () => {
        await loadList();
        $(`[data-view="${state.view}"]`, root)?.focus();
      });
    },
    open: (button) => busy(button, () => open(button.dataset.id)),
    back: () => {
      leave();
      busy(null, loadList);
    },
    done: (button) => busy(button, async () => {
      await post(`/api/threads/${state.id}/done`);
      toast("Taken off the waiting list.");
      await loadList();
    }),
    quick: (button) => insert(button.dataset.text),
    free: (button) => busy(button, async () => {
      const slots = await api("/api/slots");
      if (!slots.days.length) throw new Error("No free times are open right now.");
      const days = slots.days.slice(0, 3).map((day) => date(day, { weekday: true, short: true })).join(", ");
      insert(state.thread.language === "hi" ? `खुले दिन: ${days}. सुबह 9:30 से शाम 5:00 तक कोई भी समय चुन सकते हैं।` : `Open days: ${days}. You can choose any time from 9:30 am to 5:00 pm.`);
    }),
    link: (button) => {
      state.includeBooking = !state.includeBooking;
      button.setAttribute("aria-pressed", String(state.includeBooking));
      button.textContent = state.includeBooking ? "Booking link added" : "Add booking link";
    },
    pretend: () =>
      dialog("Try a customer reply", html`<label class="field">What the customer writes <textarea name="text" rows="2" required>Can I come Saturday morning?</textarea></label><p class="help">Only while WhatsApp is not connected.</p>`, {
        submit: "Add reply",
        onSubmit: async ({ text }) => {
          await post("/api/dev/inbound", { customerId: state.id, text });
          await after();
        },
      }),
    tell: (button) => busy(button, () => assign({ creId: Number(button.dataset.cre) })),
    remind: (button) => busy(button, async () => {
      await remind(state.id);
      await after();
    }),
    book: (button) => busy(button, () => bookDialog(state.id, state.thread.customer.name, { moving: Boolean(state.thread.customer.booking), onDone: after })),
    move: (button) => busy(button, () => bookDialog(state.id, state.thread.customer.name, { moving: true, onDone: after })),
    confirm: (button) => busy(button, async () => {
      await confirmBooking(state.id);
      await after();
    }),
    arrived: (button) => busy(button, async () => {
      await markArrival(state.id, "arrived");
      await after();
    }),
    unarrive: (button) => busy(button, async () => {
      await markArrival(state.id, "waiting");
      await after();
    }),
    missed: () =>
      dialog("Did not come", html`<p>This frees the booking and sends a new service reminder.</p>`, {
        submit: "Mark as did not come",
        onSubmit: async () => {
          await markArrival(state.id, "not_arrived");
          await after();
        },
      }),
    cancel: () =>
      dialog("Cancel booking", html`<p>The place becomes free. No message is sent, so tell the customer in this chat.</p>`, {
        submit: "Cancel booking",
        danger: true,
        onSubmit: async () => {
          await post(`/api/customers/${state.id}/cancel-booking`);
          await after();
        },
      }),
    edit: () => editDialog(state.thread.customer, { onDone: after }),
    note: () =>
      dialog("Team note", html`<label class="field">Only your team sees this <textarea name="note" rows="4" maxlength="1000">${state.thread.note}</textarea></label>`, {
        onSubmit: async (values) => {
          await patch(`/api/customers/${state.id}`, values);
          await refresh();
        },
      }),
  });
  pane.addEventListener("change", (event) => {
    if (!event.target.matches("[data-assign]")) return;
    const [kind, id] = event.target.value.split(":");
    busy(event.target, () => assign(kind === "cre" ? { creId: Number(id) } : { userId: id ? Number(id) : null }));
  });
  pane.addEventListener("submit", (event) => {
    event.preventDefault();
    const field = $("#reply", pane);
    const text = field?.value.trim();
    if (!text) return field?.focus();
    busy($('[type="submit"]', pane), async () => {
      try {
        const result = await post(`/api/threads/${state.id}/reply`, { text, includeBooking: state.includeBooking });
        state.includeBooking = false;
        toast(result.mode === "local" ? "Reply saved here. WhatsApp is not connected, so it was not sent." : "Reply sent.");
      } catch (error) {
        // Keep what was typed so it can be sent again.
        await refresh().catch(() => {});
        throw error;
      }
      await after();
    });
  });
  $('input[type="search"]', root).addEventListener("input", debounce((event) => {
    state.q = event.target.value.trim();
    busy(null, loadList);
  }));

  const ready = (async () => {
    await loadList();
    if (state.id) await loadThread({ redraw: true });
    else if (matchMedia("(min-width: 761px)").matches && state.chats.length) await open(state.chats[0].id).then(() => history.replaceState(null, "", "#chats"));
  })();
  return { refresh, ready, destroy: () => document.body.classList.remove("in-chat") };
}
