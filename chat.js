// Messages with the shop owner: a 💬 button in the corner of every page that opens the customer's inbox.
// Customers need an account (sign in on account.html); the owner answers in the admin page / phone app.
// Each conversation has its own subject. The account page also lists them (an element with id="inbox").
// Also keeps the "Sign in / My account" menu link up to date, with a count of unread replies.
// You normally never need to edit this file.

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[c]));
const ALERT_GAP_MS = 30 * 60 * 1000;   // email the owner at most once per half hour per conversation

let store = {}, backend = null, user = null, profileName = "";
let chats = [], loaded = false, messages = [];
let view = "list";                     // "list", "new" or a conversation id
let stopList = null, stopMsgs = null;
let chatOn = false;
let ask = null;                        // { subject, url, name } while asking about an item
let resumeAsk = false;                 // came back from signing in to ask about an item
let el = {};

function timeText(d) {
  if (!d) return "";
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : d.toLocaleDateString([], { month: "short", day: "numeric" }) + ", " + d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}
const shortTime = (d) => !d ? "" : new Date().toDateString() === d.toDateString()
  ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : d.toLocaleDateString([], { month: "short", day: "numeric" });

// Links in messages become clickable
const linkify = (t) => esc(t).replace(/https?:\/\/[^\s<]+[^\s<.,!?)]/g, (u) => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`);
const subjectOf = (c) => c.subject || "Chat";
const unreadCount = () => chats.filter((c) => c.unread_customer).length;

function build() {
  const wrap = document.createElement("div");
  wrap.className = "chat-widget";
  wrap.innerHTML = `
    <button type="button" class="chat-fab" aria-label="Messages"><span>💬</span><b>Chat</b><i class="chat-dot" hidden></i></button>
    <section class="chat-panel" role="dialog" aria-label="Messages" hidden>
      <header class="chat-head">
        <button type="button" class="chat-back" aria-label="Back to messages" hidden>‹</button>
        <div class="chat-title"><strong></strong><small></small></div>
        <button type="button" class="chat-close" aria-label="Close">✕</button>
      </header>
      <div class="chat-body" aria-live="polite"></div>
      <form class="chat-form" hidden>
        <textarea rows="1" maxlength="2000" placeholder="Write a message…" aria-label="Message"></textarea>
        <button type="submit" class="btn btn-primary" aria-label="Send">➤</button>
      </form>
      <p class="chat-error" hidden></p>
    </section>`;
  document.body.appendChild(wrap);
  el = {
    fab: wrap.querySelector(".chat-fab"), dot: wrap.querySelector(".chat-dot"), panel: wrap.querySelector(".chat-panel"),
    back: wrap.querySelector(".chat-back"), title: wrap.querySelector(".chat-title strong"), sub: wrap.querySelector(".chat-title small"),
    body: wrap.querySelector(".chat-body"), form: wrap.querySelector(".chat-form"),
    input: wrap.querySelector(".chat-form textarea"), err: wrap.querySelector(".chat-error"),
  };
  el.body.addEventListener("click", (e) => {
    if (e.target.closest(".chat-signin a")) {
      sessionStorage.setItem("chat-return", location.pathname + location.search);
      if (ask) sessionStorage.setItem("chat-ask", JSON.stringify(ask));   // pick the question up again after signing in
    }
    const row = e.target.closest("[data-chat]");
    if (row) go(row.dataset.chat);
  });
  el.body.addEventListener("submit", (e) => { e.preventDefault(); startNew(); });
  el.back.addEventListener("click", () => go("list"));
  el.fab.addEventListener("click", () => (el.panel.hidden ? open() : close()));
  wrap.querySelector(".chat-close").addEventListener("click", close);
  el.form.addEventListener("submit", (e) => { e.preventDefault(); send(); });
  el.input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && matchMedia("(pointer: fine)").matches) { e.preventDefault(); send(); }
  });
  el.input.addEventListener("input", () => grow(el.input));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !el.panel.hidden) close(); });
}

function grow(t) {
  t.style.height = "auto";
  t.style.height = Math.min(t.scrollHeight, 120) + "px";
}

// Opens the panel at the inbox ("list"), a new message ("new") or one conversation (its id)
function open(where) {
  if (!el.panel) return;
  el.panel.hidden = false;
  document.body.classList.add("chat-open");
  go(where || (view !== "list" && view !== "new" && !chats.some((c) => c.id === view) ? "list" : view));
}

function close() {
  ask = null;
  el.panel.hidden = true;
  document.body.classList.remove("chat-open");
  if (location.hash.startsWith("#chat")) history.replaceState(null, "", location.pathname + location.search);
}

function go(where) {
  if (where !== view) {
    if (stopMsgs) stopMsgs();
    stopMsgs = null;
    messages = [];
    view = where;
    if (user && where !== "list" && where !== "new") {
      stopMsgs = backend.watchMessages(where, (list) => { messages = list; render(); }, (e) => showError(backend.friendlyError(e)));
    }
  }
  showError("");
  render();
  if (!el.panel.hidden && user) {
    setTimeout(() => {
      const f = view === "new" ? el.body.querySelector(ask ? ".chat-compose textarea" : ".chat-compose input") : view !== "list" ? el.input : null;
      if (f && matchMedia("(pointer: fine)").matches) f.focus();
    }, 50);
  }
  markRead();
}

function markRead() {
  const c = chats.find((x) => x.id === view);
  if (user && c && c.unread_customer && el.panel && !el.panel.hidden && document.visibilityState === "visible") {
    backend.updateChat(c.id, { unread_customer: false }).catch(() => {});
  }
}

const hello = `<div class="chat-msg owner hello"><p>Hi! 👋 Ask me anything about an item, a custom print or an order. I'll reply here.</p></div>`;

function listHtml(list, link) {
  const tag = link ? "a" : "button";
  return list.map((c) => `
    <${tag} ${link ? `href="#chat-${esc(c.id)}"` : `type="button"`} class="inbox-row${c.unread_customer ? " unread" : ""}" data-chat="${esc(c.id)}">
      <span class="inbox-info"><b>${esc(subjectOf(c))}</b>
        <span class="inbox-last">${c.last_from === "owner" ? "" : "You: "}${esc(c.last_text || "")}</span></span>
      <span class="inbox-when">${esc(shortTime(c.updated))}${c.unread_customer ? `<i class="inbox-new">New reply</i>` : ""}</span>
    </${tag}>`).join("");
}

function render() {
  renderNav();
  renderInboxPage();
  if (!el.panel) return;
  el.dot.hidden = !unreadCount();
  if (el.panel.hidden) return;
  el.back.hidden = !user || view === "list";
  el.form.hidden = true;
  if (!user) {
    el.title.textContent = "Chat with " + (store.name || "the shop");
    el.sub.textContent = "I usually reply within a day.";
    el.body.innerHTML = `
      <div class="chat-signin">
        <p>Questions about an item, a custom print or an order? Send me a message here.</p>
        <p class="note">To chat, sign in or make a free account, so I can answer you here and you can see the replies later.</p>
        <a class="btn btn-primary" href="account.html?next=chat">Sign in to chat</a>
      </div>`;
    return;
  }
  if (view === "list") {
    el.title.textContent = "Messages";
    el.sub.textContent = "Chat with " + (store.name || "the shop") + " · I usually reply within a day.";
    if (!loaded) { el.body.innerHTML = `<p class="note chat-center">Loading…</p>`; return; }
    el.body.innerHTML = `<button type="button" class="btn btn-primary chat-new" data-chat="new">＋ New message</button>` +
      (chats.length ? `<div class="inbox">${listHtml(chats)}</div>`
        : hello + `<p class="note chat-center">No messages yet.</p>`);
    return;
  }
  if (view === "new") {
    el.title.textContent = "New message";
    el.sub.textContent = "To " + (store.name || "the shop");
    if (!el.body.querySelector(".chat-compose")) {
      el.body.innerHTML = hello + `
        <form class="chat-compose">
          ${ask ? `<p class="chat-about">About: <a href="${esc(ask.url)}">${esc(ask.name)}</a></p>` : ""}
          <label><span>Subject</span><input maxlength="120" placeholder="e.g. Custom dragon in purple" value="${ask ? esc(ask.subject) : ""}"></label>
          <label><span>Message</span><textarea rows="4" maxlength="2000" placeholder="Write a message…" required></textarea></label>
          <button type="submit" class="btn btn-primary">Send</button>
        </form>`;
    }
    return;
  }
  // one conversation
  const c = chats.find((x) => x.id === view);
  el.title.textContent = c ? subjectOf(c) : "Messages";
  el.sub.textContent = store.name || "";
  el.form.hidden = false;
  const atBottom = !el.body.querySelector(".chat-msg:not(.hello)")
    || el.body.scrollHeight - el.body.scrollTop - el.body.clientHeight < 40;
  el.body.innerHTML = messages.map((m) => `
    <div class="chat-msg ${m.from === "owner" ? "owner" : "me"}${m.sending ? " sending" : ""}">
      <p>${linkify(m.text)}</p><time>${m.sending ? "Sending…" : esc(timeText(m.at))}</time>
    </div>`).join("");
  if (atBottom) el.body.scrollTop = el.body.scrollHeight;
}

// The "Sign in / My account" link in the menu, with the number of unread replies
function renderNav() {
  const a = document.getElementById("nav-account");
  if (!a) return;
  a.hidden = false;
  const n = unreadCount();
  a.innerHTML = (user ? "My account" : "Sign in") + (n ? ` <span class="nav-badge" title="New replies">${n}</span>` : "");
}

// The Messages list on the account page
function renderInboxPage() {
  const box = document.getElementById("inbox");
  if (!box || !chatOn) return;
  const wrap = document.getElementById("inbox-wrap");
  if (wrap) wrap.hidden = !user;
  if (!user) return;
  box.innerHTML = !loaded ? `<p class="note">Loading…</p>` :
    (chats.length ? `<div class="inbox">${listHtml(chats, true)}</div>`
      : `<p class="note">No messages yet. Questions about an item or a custom print? Send me one.</p>`) +
    `<a class="btn btn-outline" href="#chat-new">＋ New message</a>`;
}

function showError(text) {
  if (!el.err) return;
  el.err.textContent = text;
  el.err.hidden = !text;
}

function myInfo() {
  const info = { email: user.email };
  if (profileName) info.name = profileName;
  return info;
}

async function startNew() {
  const form = el.body.querySelector(".chat-compose");
  if (!form || !user) return;
  const subjectBox = form.querySelector("input"), textBox = form.querySelector("textarea");
  const text = textBox.value.trim();
  if (!text) return textBox.focus();
  const subject = subjectBox.value.trim() || text.split("\n")[0].slice(0, 60);
  const body = ask ? text + "\n\nItem: " + ask.url : text;    // so the owner can see which item it's about
  const button = form.querySelector("button");
  button.disabled = true;
  showError("");
  try {
    const id = await backend.startChat(user.uid, "customer", body, { ...myInfo(), subject });
    ask = null;
    emailOwner({ id, subject }, body, true);
    go(id);
  } catch (e) {
    button.disabled = false;
    showError("Couldn't send: " + backend.friendlyError(e));
  }
}

async function send() {
  const text = el.input.value.trim();
  const c = chats.find((x) => x.id === view);
  if (!text || !user || !c) return;
  el.input.value = "";
  grow(el.input);
  try {
    await backend.sendChat(c.id, "customer", text, myInfo());
    emailOwner(c, text);
  } catch (e) {
    el.input.value = text;
    showError("Couldn't send: " + backend.friendlyError(e));
  }
}

// Lets the owner know by email (through FormSubmit) when a customer writes after a quiet spell
async function emailOwner(c, text, isNew) {
  const to = store.contact_email;
  if (!to || store.chat_email_alerts === false) return;
  if (!isNew && c.alerted && Date.now() - c.alerted.getTime() < ALERT_GAP_MS) return;
  try {
    await backend.updateChat(c.id, { alerted: backend.chatTimestamp() });
    await fetch("https://formsubmit.co/ajax/" + encodeURIComponent(to), {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        _subject: `💬 ${isNew ? "New message" : "New reply"} from ${profileName || user.email}: ${subjectOf(c)}`,
        _template: "table",
        _captcha: "false",
        From: (profileName ? profileName + " " : "") + `<${user.email}>`,
        Subject: subjectOf(c),
        Message: text,
        "Reply in": "your Shop admin app (Chats tab) or the admin page on your website",
      }),
    });
  } catch { /* the message itself was sent; the email is just a heads-up */ }
}

function watch(u) {
  if (stopList) stopList();
  if (stopMsgs) stopMsgs();
  stopList = stopMsgs = null;
  chats = [];
  messages = [];
  loaded = false;
  view = "list";
  user = u;
  if (u) {
    stopList = backend.watchMyChats(u.uid, (list) => {
      chats = list;
      const first = !loaded;
      loaded = true;
      if (first && resumeAsk) { resumeAsk = false; askAbout(ask); return; }
      render();
      markRead();
    }, (e) => { loaded = true; showError(backend.friendlyError(e)); render(); });
    backend.getProfile().then((p) => (profileName = p.name || "")).catch(() => {});
  }
  render();
  fromHash();
}

// "Ask about this item" on the shop page: opens the conversation about that item,
// or a new message with the subject filled in. item = { name, url }
function askAbout(item) {
  if (!el.panel || !item) return false;
  ask = { name: item.name, url: item.url, subject: item.subject || "Question about: " + item.name };
  if (view === "new") el.body.innerHTML = "";   // rebuild the form with this subject
  const old = user && chats.find((c) => c.subject === ask.subject);
  open(!user ? "list" : old ? old.id : "new");
  if (old) ask = null;
  return true;
}
window.shopChat = { askAbout };

// #chat opens the inbox, #chat-new a new message, #chat-<id> one conversation
function fromHash() {
  const m = location.hash.match(/^#chat(?:-(.+))?$/);
  if (!m || !el.panel) return;
  open(m[1] ? decodeURIComponent(m[1]) : "list");
}

async function start() {
  try {
    const r = await fetch("products.json", { cache: "no-store" });
    store = (await r.json()).store || {};
  } catch { return; }
  if (!(store.accounts_enabled && store.firebase && store.firebase.apiKey)) return;
  if (location.pathname.endsWith("/admin.html")) return;
  chatOn = !!store.chat_enabled;
  if (chatOn) build();
  try {
    backend = await import("./backend.js");
    backend.init(store.firebase);
  } catch {
    if (el.fab) el.fab.hidden = true;
    return;
  }
  try {                                       // back from signing in to ask about an item
    const saved = JSON.parse(sessionStorage.getItem("chat-ask") || "null");
    if (saved && location.hash === "#chat") {     // (not on the sign-in page itself)
      sessionStorage.removeItem("chat-ask");
      ask = saved;
      resumeAsk = true;
    }
  } catch { /* ignore */ }
  backend.onUser(watch);
  window.addEventListener("hashchange", fromHash);
  document.addEventListener("visibilitychange", markRead);
  // Clicking a conversation on the account page when the hash is already the same still opens it
  document.addEventListener("click", (e) => {
    const a = e.target.closest('#inbox a[href^="#chat"]');
    if (a && a.getAttribute("href") === location.hash) { e.preventDefault(); fromHash(); }
  });
}

start();
