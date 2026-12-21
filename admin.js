// Shop admin page / phone app: orders (Firebase), and items, timelapses, downloads and
// store settings (saved to GitHub, like the Store Editor does).
// Only the shop owner can use it: orders are protected by the database rules,
// and items need a GitHub key that only the owner has.
// You normally never need to edit this file.

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[c]));

// Inside the Android app the page isn't on the website, so pictures and products.json
// come from the website's address (the app sets window.ADMIN_SITE).
const SITE = window.ADMIN_SITE || "";
const IN_APP = !!SITE;
const siteUrl = (p) => (SITE && p && !/^(https?:|data:|blob:)/i.test(p) ? SITE + p : p);

let store = {};          // store settings (from the website's products.json)
let backend = null;      // Firebase helper (backend.js), when online orders are on
let user = null;

// ===================================================================
// Small helpers
// ===================================================================
function money(n, sym) {
  const v = Number(n);
  return isFinite(v) ? (sym ?? store.currency_symbol ?? "$") + v.toFixed(2) : "";
}

const shortId = (id) => "#" + String(id).slice(0, 6).toUpperCase();

function slugify(t) {
  return String(t || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "item";
}

function toast(msg, bad = false) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.toggle("bad", bad);
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), bad ? 7000 : 3500);
}

function showMsg(el, text) {
  el.textContent = text || "";
  el.hidden = !text;
}

function paypalMeUser() {
  return String(store.paypal_me || "").trim()
    .replace(/^https?:\/\//i, "").replace(/^(www\.)?paypal\.me\//i, "")
    .replace(/^@/, "").split(/[/?#]/)[0];
}

function niceDate(d) {
  return d ? d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "just now";
}

// ===================================================================
// Start up + sign in
// ===================================================================
const ordersOn = () => !!(store.accounts_enabled && store.firebase && store.firebase.apiKey);

async function start() {
  try {
    const res = await fetch(siteUrl("products.json"), { cache: "no-store" });
    store = (await res.json()).store || {};
  } catch {
    store = {};
  }
  $("brand").innerHTML = (store.icon ? `<img class="brand-icon" src="${esc(siteUrl(store.icon))}" alt="">` : "") +
    `<span>${esc(store.name || "Shop")} · admin</span>`;

  if (!ordersOn()) {
    // No owner account to check against: the GitHub key is what protects the other pages.
    $("loading").hidden = true;
    document.querySelector('#admin-tabs [data-view="orders"]').hidden = true;
    document.querySelector('#admin-tabs [data-view="chats"]').hidden = true;
    $("sign-out").hidden = true;
    showNav(true);
    if (!location.hash || location.hash === "#orders") location.hash = "#items";
    route();
    return;
  }

  try {
    backend = await import(window.ADMIN_BACKEND || "./backend.js");
    backend.init(store.firebase);
  } catch (e) {
    $("loading").textContent = "Couldn't connect to the order system. Check your internet and reload.";
    return;
  }
  backend.onUser((u) => {
    user = u;
    $("loading").hidden = true;
    const isOwner = u && store.firebase.owner_uid && u.uid === store.firebase.owner_uid;
    $("gate").hidden = !!u;
    $("not-owner").hidden = !u || isOwner;
    showNav(isOwner);
    if (u && !isOwner) $("no-email").textContent = u.email;
    if (!isOwner) {
      document.querySelectorAll(".view, #gh-connect").forEach((v) => (v.hidden = true));
      stopChats();
      return;
    }
    route();
    loadOrders();
    startChats();
  });
}

$("gate-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("g-submit").disabled = true;
  showMsg($("g-error"), "");
  try {
    await backend.signIn($("g-email").value.trim(), $("g-password").value);
  } catch (err) {
    showMsg($("g-error"), backend.friendlyError(err));
  }
  $("g-submit").disabled = false;
});

const doSignOut = (e) => { e && e.preventDefault(); backend && backend.signOut(); };
$("sign-out").addEventListener("click", doSignOut);
$("no-signout").addEventListener("click", doSignOut);

function showNav(on) {
  $("admin-nav").hidden = !on;
  $("admin-tabs").hidden = !on;
  document.body.classList.toggle("has-tabs", on);
}

// ----- simple page switching (#orders / #items / #timelapses / #downloads / #settings) -----
const VIEWS = ["orders", "chats", "items", "timelapses", "downloads", "settings"];
const FIREBASE_VIEWS = ["orders", "chats"];   // these don't need the GitHub key
let currentView = "";

function route() {
  if ($("admin-tabs").hidden) return;
  let view = location.hash.replace("#", "") || (ordersOn() ? "orders" : "items");
  if (!VIEWS.includes(view)) view = ordersOn() ? "orders" : "items";
  if (FIREBASE_VIEWS.includes(view) && !ordersOn()) view = "items";
  if (view !== currentView) {
    window.scrollTo(0, 0);
    if (currentView) { closeAllForms(); formState = false; }
  }
  currentView = view;
  const needsGitHub = !FIREBASE_VIEWS.includes(view);
  const connected = !!items.token;
  for (const v of VIEWS) $(v + "-view").hidden = v !== view || (needsGitHub && !connected);
  $("gh-connect").hidden = !needsGitHub || connected;
  document.querySelectorAll("#admin-tabs [data-view]").forEach((a) => a.classList.toggle("active", a.dataset.view === view));
  if (view === "chats") renderChats();
  if (!needsGitHub) return;
  if (!connected) {
    $("gh-repo").value = items.repo || guessRepo();
    return;
  }
  if (!items.data && !items.loading) loadItems();
  renderView(view);
}
window.addEventListener("hashchange", route);

function renderView(view = currentView) {
  if (view === "items") openItems();
  else if (view === "timelapses") renderTimelapses();
  else if (view === "downloads") renderDownloads();
  else if (view === "settings") fillSettings();
  else if (view === "chats") renderChats();
}

// ===================================================================
// CHATS with customers (live while the page / app is open)
// Each conversation has a subject. Folders: Inbox (waiting for your reply), Answered, Archived.
// ===================================================================
let chats = [];
let chatsLoaded = false;
let stopAllChats = null;
let chatOpen = null;        // id of the open conversation, or "new" when writing a new one
let newChat = null;         // { uid, email, name, subject } for a new conversation you start
let stopThread = null;
let thread = [];
let chatFolder = "inbox";

const FOLDERS = {
  inbox: (c) => !c.archived && (c.last_from !== "owner" || c.unread_owner),
  answered: (c) => !c.archived && c.last_from === "owner" && !c.unread_owner,
  archived: (c) => !!c.archived,
  all: () => true,
};

function startChats() {
  if (stopAllChats) return;
  stopAllChats = backend.watchAllChats((list) => {
    chats = list;
    chatsLoaded = true;
    showMsg($("c-msg"), "");
    const unread = chats.filter((c) => c.unread_owner).length;
    $("chat-count").textContent = unread;
    $("chat-count").hidden = !unread;
    if (currentView === "chats") renderChats();
    if (chatOpen && document.visibilityState === "visible" && chats.find((c) => c.id === chatOpen)?.unread_owner) {
      backend.updateChat(chatOpen, { unread_owner: false }).catch(() => {});
    }
  }, (e) => {
    showMsg($("c-msg"), e.code === "permission-denied"
      ? "Chats need the new database rules. In the Store Editor open Online orders, click 📋 Copy rules, and paste them in Firebase (Firestore → Rules → Publish)."
      : "Couldn't load chats: " + backend.friendlyError(e));
    stopAllChats = null;
  });
}

function stopChats() {
  if (stopAllChats) stopAllChats();
  stopAllChats = null;
  closeChat();
}

function ago(d) {
  if (!d) return "";
  const s = (Date.now() - d.getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return Math.floor(s / 60) + " min ago";
  if (s < 86400) return Math.floor(s / 3600) + " h ago";
  if (s < 7 * 86400) return Math.floor(s / 86400) + " d ago";
  return d.toLocaleDateString();
}

const chatName = (c) => c.name || c.email || "Customer";
const chatSubject = (c) => c.subject || "Chat";

function renderChats() {
  if (chatOpen) return renderThread();
  $("c-list-wrap").hidden = false;
  $("c-convo").hidden = true;
  for (const b of document.querySelectorAll("#c-folders .chip")) {
    const n = chats.filter(FOLDERS[b.dataset.f]).length;
    b.classList.toggle("active", b.dataset.f === chatFolder);
    b.querySelector("span").textContent = b.dataset.f === "all" || !n ? "" : ` (${n})`;
  }
  if (!chatsLoaded) {
    if ($("c-msg").hidden) showMsg($("c-msg"), "Loading chats…");
    $("c-list").innerHTML = "";
    return;
  }
  const list = chats.filter(FOLDERS[chatFolder]);
  const empty = {
    inbox: chats.length ? "Nothing waiting for a reply. 🎉" : "No chats yet.",
    answered: "No answered conversations.",
    archived: "Nothing archived. Open a conversation and click 📁 Archive to file it here.",
    all: "No chats yet.",
  }[chatFolder];
  $("c-list").innerHTML = list.map((c) => `
    <button type="button" class="c-row${c.unread_owner ? " unread" : ""}" data-id="${esc(c.id)}">
      <span class="c-avatar">${esc(chatName(c).trim().charAt(0).toUpperCase() || "?")}</span>
      <span class="c-info"><b>${esc(chatName(c))}</b><span class="c-subj">${esc(chatSubject(c))}</span>
        <span class="note">${c.last_from === "owner" ? "You: " : ""}${esc(c.last_text || "")}</span></span>
      <span class="c-when">${esc(ago(c.updated))}${c.unread_owner ? `<i class="c-new">New</i>` : ""}${c.archived && chatFolder === "all" ? `<i class="c-tag">Archived</i>` : ""}</span>
    </button>`).join("") ||
    `<p class="empty">${empty}${store.chat_enabled ? "" : " Turn on the chat button in ⚙️ Settings so customers can write to you."}</p>`;
}

$("c-folders").addEventListener("click", (e) => {
  const b = e.target.closest(".chip");
  if (!b) return;
  chatFolder = b.dataset.f;
  renderChats();
});

$("c-list").addEventListener("click", (e) => {
  const row = e.target.closest("[data-id]");
  if (row) openChat(row.dataset.id);
});

function openChat(id) {
  closeChat();
  chatOpen = id;
  thread = [];
  formOpened();
  stopThread = backend.watchMessages(id, (list) => { thread = list; renderThread(); },
    (e) => showMsg($("c-error"), backend.friendlyError(e)));
  if (chats.find((c) => c.id === id)?.unread_owner) backend.updateChat(id, { unread_owner: false }).catch(() => {});
  showMsg($("c-error"), "");
  renderThread();
  window.scrollTo(0, 0);
}

// Start a new conversation with a customer (from an order)
function messageCustomer(o) {
  if (!o.uid) return toast("This order has no customer account to message.", true);
  location.hash = "#chats";
  route();
  const subject = "Your order " + shortId(o.id);
  const old = chats.find((c) => c.uid === o.uid && c.subject === subject);
  if (old) return openChat(old.id);
  closeChat();
  chatOpen = "new";
  newChat = { uid: o.uid, email: o.email || "", name: o.name || "", subject };
  thread = [];
  formOpened();
  showMsg($("c-error"), "");
  $("c-subject-input").value = subject;
  renderThread();
  $("c-input").focus();
  window.scrollTo(0, 0);
}

function closeChat() {
  if (stopThread) stopThread();
  stopThread = null;
  chatOpen = null;
  newChat = null;
  thread = [];
}

function renderThread() {
  const isNew = chatOpen === "new";
  const c = isNew ? newChat : chats.find((x) => x.id === chatOpen) || {};
  $("c-list-wrap").hidden = true;
  $("c-convo").hidden = false;
  $("c-name").textContent = chatName(c);
  $("c-subject").textContent = isNew ? "" : chatSubject(c);
  $("c-subject").hidden = isNew;
  $("c-subject-row").hidden = !isNew;
  $("c-who").innerHTML = c.email ? `<a href="mailto:${esc(c.email)}">${esc(c.email)}</a>` : "";
  $("c-archive").hidden = $("c-delete").hidden = isNew;
  $("c-archive").textContent = c.archived ? "📥 Move back to inbox" : "📁 Archive";
  const box = $("c-thread");
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  box.innerHTML = thread.map((m) => `
    <div class="c-msg ${m.from === "owner" ? "mine" : "theirs"}${m.sending ? " sending" : ""}">
      <p>${esc(m.text).replace(/https?:\/\/[^\s<]+[^\s<.,!?)]/g, (u) => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`)}</p>
      <time>${m.sending ? "Sending…" : esc(m.at ? m.at.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "")}</time>
    </div>`).join("") || `<p class="note">${isNew ? "Write the first message below. The customer sees it in their Messages." : "No messages."}</p>`;
  if (atBottom || !box.dataset.shown) box.scrollTop = box.scrollHeight;
  box.dataset.shown = "1";
}

function backToList() {
  closeChat();
  formClosed();
  $("c-thread").dataset.shown = "";
  renderChats();
}
$("c-back").addEventListener("click", backToList);

async function sendReply() {
  const text = $("c-input").value.trim();
  if (!text || !chatOpen) return;
  $("c-input").value = "";
  showMsg($("c-error"), "");
  try {
    if (chatOpen === "new") {
      const { uid, email, name } = newChat;
      const subject = $("c-subject-input").value.trim() || "Message from " + (store.name || "the shop");
      const id = await backend.startChat(uid, "owner", text, { subject, email, ...(name ? { name } : {}) });
      openChat(id);
    } else {
      await backend.sendChat(chatOpen, "owner", text);
    }
  } catch (e) {
    $("c-input").value = text;
    showMsg($("c-error"), "Couldn't send: " + backend.friendlyError(e));
  }
}
$("c-form").addEventListener("submit", (e) => { e.preventDefault(); sendReply(); });
$("c-input").addEventListener("keydown", (e) => {
  // Enter sends on a computer; on a phone Enter makes a new line (use the Send button)
  if (e.key === "Enter" && !e.shiftKey && matchMedia("(pointer: fine)").matches) { e.preventDefault(); sendReply(); }
});

$("c-archive").addEventListener("click", async () => {
  const c = chats.find((x) => x.id === chatOpen);
  if (!c) return;
  try {
    await backend.updateChat(c.id, { archived: !c.archived, unread_owner: false });
    toast(c.archived ? "Moved back to the inbox" : "Archived");
    backToList();
  } catch (e) {
    showMsg($("c-error"), "Couldn't change it: " + backend.friendlyError(e));
  }
});

$("c-delete").addEventListener("click", async () => {
  const c = chats.find((x) => x.id === chatOpen);
  if (!c || !confirm(`Delete the whole conversation "${chatSubject(c)}" with ${chatName(c)}? This can't be undone.`)) return;
  const id = chatOpen;
  try {
    closeChat();
    await backend.deleteChat(id);
    formClosed();
    $("c-thread").dataset.shown = "";
    toast("Conversation deleted");
    renderChats();
  } catch (e) {
    showMsg($("c-error"), "Couldn't delete: " + backend.friendlyError(e));
  }
});

// When the app comes back to the front, clear the "new" mark on the open conversation
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && chatOpen && chats.find((c) => c.id === chatOpen)?.unread_owner) {
    backend.updateChat(chatOpen, { unread_owner: false }).catch(() => {});
  }
});

// ===================================================================
// ORDERS
// ===================================================================
const STATUS = {
  pending: "Needs approval",
  approved: "Approved, awaiting payment",
  paid: "Paid, to ship",
  shipped: "Shipped",
  declined: "Declined",
  cancelled: "Cancelled by customer",
};
const FILTERS = {
  pending: ["pending"], approved: ["approved"], paid: ["paid"],
  open: ["pending", "approved", "paid"], all: null,
};
let orders = [];
let orderFilter = "pending";
let openOrder = null;   // id of the expanded order

async function loadOrders() {
  showMsg($("o-msg"), "Loading orders…");
  try {
    orders = await backend.allOrders();
    showMsg($("o-msg"), "");
  } catch (e) {
    showMsg($("o-msg"), "Couldn't load orders: " + backend.friendlyError(e));
    orders = [];
  }
  renderOrders();
}

function renderOrders() {
  const pending = orders.filter((o) => o.status === "pending").length;
  $("pending-count").textContent = pending;
  $("pending-count").hidden = !pending;

  const wanted = FILTERS[orderFilter];
  const list = orders.filter((o) => !wanted || wanted.includes(o.status));
  if (!list.length) {
    $("o-list").innerHTML = `<p class="empty">${orders.length ? "No orders here." : "No orders yet."}</p>`;
    return;
  }
  $("o-list").innerHTML = list.map(orderCard).join("");
}

function orderCard(o) {
  const sym = o.currency_symbol || store.currency_symbol || "$";
  const total = o.amount_due ?? o.subtotal ?? 0;
  const isOpen = openOrder === o.id;
  const count = (o.items || []).reduce((n, it) => n + Number(it.qty || 1), 0);
  let html = `
    <article class="order${isOpen ? " open" : ""}" data-id="${esc(o.id)}">
      <button class="order-top order-toggle" type="button">
        <div><b>${esc(shortId(o.id))}</b> <span class="note">· ${esc(niceDate(o.created))}</span><br>
          <span>${esc(o.name || o.email || "")}</span> <span class="note">· ${count} item${count === 1 ? "" : "s"}</span></div>
        <div class="order-right"><b>${esc(money(total, sym))}</b><br><span class="pill ${esc(o.status)}">${esc(STATUS[o.status] || o.status)}</span></div>
      </button>`;
  if (isOpen) html += orderDetails(o, sym);
  return html + `</article>`;
}

function orderDetails(o, sym) {
  const byId = Object.fromEntries((items.data?.products || []).map((p) => [p.id, p]));
  let computed = 0;
  const lines = (o.items || []).map((it) => {
    const qty = Number(it.qty || 1), price = Number(it.price || 0);
    computed += qty * price;
    const p = byId[it.id];
    let warn = "";
    if (items.data && !p) warn = `<div class="warn">⚠ this item isn't in your store anymore</div>`;
    else if (p && Math.abs(Number(p.price || 0) - price) > 0.005) warn = `<div class="warn">⚠ your store price is ${esc(money(p.price, sym))}</div>`;
    return `<li>${qty} × ${esc(it.name)}${it.option ? ` <span class="note">(${esc(it.option)})</span>` : ""} — ${esc(money(qty * price, sym))}${warn}</li>`;
  }).join("");
  const subtotal = Number(o.subtotal || 0);
  const st = o.status;

  let h = `<div class="order-body">
    <p><b>${esc(o.name || "")}</b> &lt;<a href="mailto:${esc(o.email)}">${esc(o.email)}</a>&gt;</p>
    <p class="addr">${esc(o.address || "(no address)")}</p>
    ${o.notes ? `<p><b>Customer notes:</b> ${esc(o.notes)}</p>` : ""}
    <ul>${lines}</ul>
    <p><b>Subtotal: ${esc(money(subtotal, sym))}</b></p>
    ${Math.abs(subtotal - computed) > 0.005 ? `<p class="warn">⚠ Items add up to ${esc(money(computed, sym))}. Double-check before approving.</p>` : ""}
    ${o.amount_due != null ? `<p>Amount due: <b>${esc(money(o.amount_due, sym))}</b></p>` : ""}
    ${o.pay_link ? `<p class="note">Payment link: ${esc(o.pay_link)}</p>` : ""}
    ${o.seller_message ? `<p class="note">Your message: ${esc(o.seller_message)}</p>` : ""}
    ${o.tracking ? `<p class="note">Tracking: ${esc(o.tracking)}</p>` : ""}
    ${st === "approved" ? `<p class="note">When the PayPal payment arrives (the note should say ${esc(shortId(o.id))}), tap “Mark paid”.</p>` : ""}`;

  if (st === "pending") {
    const code = (o.currency_code || store.currency_code || "USD").toUpperCase();
    const pp = paypalMeUser();
    h += `
    <form class="approve-form" data-pp="${esc(pp)}" data-code="${esc(code)}">
      <h3>Approve this order</h3>
      <label class="field"><span>Amount to charge <em>(add shipping here if you charge it)</em></span>
        <input name="amount" inputmode="decimal" value="${esc(subtotal.toFixed(2))}"></label>
      <label class="field"><span>Payment link <em>${pp ? "(filled in from your PayPal.me)" : "(paste a PayPal or other payment link)"}</em></span>
        <input name="link" inputmode="url" value="${esc(pp ? `https://paypal.me/${pp}/${subtotal.toFixed(2)}${code}` : "")}"></label>
      <label class="field"><span>Message to customer <em>(optional)</em></span>
        <textarea name="message" rows="2" placeholder="Thanks! Ships within 5 days."></textarea></label>
      <button class="btn btn-primary" type="submit">✅ Approve</button>
    </form>`;
  }

  const btn = (act, label, cls = "") => `<button class="btn btn-small ${cls}" type="button" data-act="${act}">${label}</button>`;
  h += `<div class="order-actions">
      ${st === "approved" ? btn("paid", "💰 Mark paid", "btn-primary") : ""}
      ${st === "paid" ? btn("shipped", "📦 Mark shipped", "btn-primary") : ""}
      ${st === "pending" || st === "approved" ? btn("decline", "✖ Decline") : ""}
      ${o.uid && store.chat_enabled ? btn("message", "💬 Message customer") : ""}
      <a class="btn btn-small" href="mailto:${esc(o.email)}?subject=${encodeURIComponent("Your order " + shortId(o.id))}">✉ Email customer</a>
      ${btn("delete", "🗑 Delete", "btn-danger")}
    </div>
  </div>`;
  return h;
}

$("o-filters").addEventListener("click", (e) => {
  const b = e.target.closest(".chip");
  if (!b) return;
  orderFilter = b.dataset.f;
  document.querySelectorAll("#o-filters .chip").forEach((c) => c.classList.toggle("active", c === b));
  renderOrders();
});
$("o-refresh").addEventListener("click", loadOrders);

async function setOrder(o, fields, msg) {
  try {
    await backend.updateOrder(o.id, fields);
    Object.assign(o, fields);
    toast(`✓ ${shortId(o.id)} ${msg}`);
    renderOrders();
  } catch (e) {
    toast("Couldn't update the order: " + backend.friendlyError(e), true);
  }
}

$("o-list").addEventListener("click", async (e) => {
  const card = e.target.closest(".order");
  if (!card) return;
  const o = orders.find((x) => x.id === card.dataset.id);
  if (e.target.closest(".order-toggle")) {
    openOrder = openOrder === o.id ? null : o.id;
    if (openOrder && !items.data && items.token) loadItems(true); // for the price checks
    renderOrders();
    return;
  }
  const act = e.target.closest("[data-act]")?.dataset.act;
  if (!act) return;
  if (act === "paid" && confirm(`Mark ${shortId(o.id)} as paid? Only do this once the money is in your PayPal.`)) {
    setOrder(o, { status: "paid" }, "marked paid");
  } else if (act === "shipped") {
    const tracking = prompt("Tracking number (optional):", "");
    if (tracking !== null) setOrder(o, { status: "shipped", tracking: tracking.trim() }, "marked shipped");
  } else if (act === "decline") {
    const reason = prompt("Decline this order? Optional message to the customer (why):", "");
    if (reason !== null) setOrder(o, { status: "declined", seller_message: reason.trim() }, "declined");
  } else if (act === "message") {
    messageCustomer(o);
  } else if (act === "delete") {
    if (!confirm(`Permanently delete order ${shortId(o.id)}? This can't be undone, and the customer won't see it anymore.`)) return;
    try {
      await backend.deleteOrder(o.id);
      orders = orders.filter((x) => x !== o);
      toast(`✓ ${shortId(o.id)} deleted`);
      renderOrders();
    } catch (err) {
      toast("Couldn't delete: " + backend.friendlyError(err), true);
    }
  }
});

// Approve form: keep the PayPal.me link in step with the amount (until you edit the link yourself)
$("o-list").addEventListener("input", (e) => {
  const f = e.target.closest(".approve-form");
  if (!f) return;
  if (e.target.name === "link") f.dataset.edited = "1";
  if (e.target.name === "amount" && f.dataset.pp && !f.dataset.edited) {
    const a = parseFloat(f.amount.value.replace(",", ".").replace(/^[$£€]/, ""));
    f.link.value = isFinite(a) ? `https://paypal.me/${f.dataset.pp}/${a.toFixed(2)}${f.dataset.code}` : "";
  }
});

$("o-list").addEventListener("submit", (e) => {
  const f = e.target.closest(".approve-form");
  if (!f) return;
  e.preventDefault();
  const o = orders.find((x) => x.id === f.closest(".order").dataset.id);
  const a = Math.round(parseFloat(f.amount.value.replace(",", ".").replace(/^[$£€]/, "")) * 100) / 100;
  if (!(a > 0)) return toast("Please enter the amount to charge.", true);
  const link = f.link.value.trim();
  if (link && !/^https:\/\//i.test(link)) return toast("The payment link should start with https://", true);
  if (!link && !confirm("There's no payment link, so the customer will be told you'll email payment details. Approve anyway?")) return;
  setOrder(o, { status: "approved", amount_due: a, pay_link: link, seller_message: f.message.value.trim() },
    "approved. The customer can pay now.");
});

// ===================================================================
// ITEMS (stored in products.json in the GitHub repository)
// ===================================================================
const GH_API = window.ADMIN_GH_API || "https://api.github.com";
const TOKEN_KEY = "shopAdminGitHub";

const items = {
  token: "", repo: "", branch: "main",
  data: null,          // the full products.json
  editing: null,       // id of the item in the form, or "" for a new one
  photos: [],          // form photos: {path} (already uploaded) or {dataUrl, base64} (new)
};

(function loadSavedKey() {
  try {
    const saved = JSON.parse(localStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(TOKEN_KEY) || "null");
    if (saved) { items.token = saved.token; items.repo = saved.repo; }
  } catch { /* ignore */ }
})();

// Guess "owner/repo" from the website address (owner.github.io/repo/)
function guessRepo() {
  const where = SITE ? new URL(SITE) : location;
  const h = where.hostname;
  if (!h.endsWith(".github.io")) return "";
  const owner = h.split(".")[0];
  const first = where.pathname.split("/").filter(Boolean)[0];
  return first && !first.includes(".") ? `${owner}/${first}` : `${owner}/${owner}.github.io`;
}

async function gh(path, opts = {}) {
  const res = await fetch(GH_API + path, {
    ...opts,
    cache: "no-store",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: "Bearer " + items.token,
      ...(opts.body ? { "Content-Type": "application/json" } : {}),
    },
  });
  if (!res.ok) {
    let m = "";
    try { m = (await res.json()).message || ""; } catch { /* ignore */ }
    const err = new Error(m || res.statusText);
    err.status = res.status;
    throw err;
  }
  return res.status === 204 ? null : res.json();
}

function ghError(e) {
  if (e.status === 401) return "GitHub didn't accept the key. Check you copied the whole token. If it has expired, tap “Disconnect GitHub” and connect with a new one.";
  if (e.status === 403) return `The key isn't allowed to save to ${items.repo || "this repository"}. On GitHub, open Settings → Developer settings → Fine-grained tokens, edit this key: under Repository access pick ${items.repo || "your shop's repository"}, and under Permissions set Contents to “Read and write”. Then try again: the same key works once it’s changed, no need to make a new one.` + (e.message && e.message !== "no write access" ? ` (GitHub said: ${e.message})` : "");
  if (e.status === 404) return "Repository not found. Check the name and that the token can access it.";
  if (e instanceof TypeError) return "Couldn't reach GitHub. Check your internet connection.";
  return "GitHub error: " + e.message;
}

// base64 <-> text (UTF-8 safe)
function b64ToText(b64) {
  const bin = atob(b64.replace(/\s/g, ""));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

function openItems() {
  $("items-list-wrap").hidden = items.editing !== null;
  $("item-form").hidden = items.editing === null;
}

$("gh-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  items.repo = $("gh-repo").value.trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\.git$/, "").replace(/\/$/, "");
  items.token = $("gh-token").value.trim();
  $("gh-submit").disabled = true;
  showMsg($("gh-error"), "");
  try {
    const repo = await gh(`/repos/${items.repo}`);
    if (repo.permissions && !repo.permissions.push) {
      throw Object.assign(new Error("no write access"), { status: 403 });
    }
    // Make sure the key can really write (a read-only key can still see a public repo).
    // A loose blob changes nothing on the site and GitHub cleans it up later.
    await gh(`/repos/${items.repo}/git/blobs`, {
      method: "POST",
      body: JSON.stringify({ content: "write check", encoding: "utf-8" }),
    });
    const saved = JSON.stringify({ token: items.token, repo: items.repo });
    if ($("gh-remember").checked) localStorage.setItem(TOKEN_KEY, saved);
    else sessionStorage.setItem(TOKEN_KEY, saved);
    $("gh-token").value = "";
    route();
  } catch (err) {
    items.token = "";
    showMsg($("gh-error"), ghError(err));
  }
  $("gh-submit").disabled = false;
});

$("gh-disconnect").addEventListener("click", (e) => {
  e.preventDefault();
  if (!confirm("Forget the GitHub key on this device? You'll need to paste a token again to edit items here.")) return;
  localStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(TOKEN_KEY);
  items.token = "";
  items.data = null;
  route();
});

// Reads the newest products.json straight from GitHub (the website itself can be a minute behind)
async function fetchLatest() {
  const repo = await gh(`/repos/${items.repo}`);
  items.branch = repo.default_branch || "main";
  const ref = await gh(`/repos/${items.repo}/git/ref/heads/${encodeURIComponent(items.branch)}`);
  const head = ref.object.sha;
  const file = await gh(`/repos/${items.repo}/contents/products.json?ref=${head}`);
  const data = JSON.parse(b64ToText(file.content));
  data.store = data.store || {};
  data.products = data.products || [];
  data.timelapses = data.timelapses || [];
  data.downloads = data.downloads || [];
  return { head, data };
}

// Shows a status line in the current section ("Loading…", errors)
function sectionMsg(text) {
  showMsg($("i-msg"), text);
  document.querySelectorAll(".view .msg").forEach((el) => showMsg(el, text));
}

async function loadItems(quiet = false) {
  if (!quiet) sectionMsg("Loading from GitHub…");
  items.loading = true;
  try {
    items.data = (await fetchLatest()).data;
    sectionMsg("");
  } catch (e) {
    sectionMsg(ghError(e));
  }
  items.loading = false;
  renderItems();
  if (items.data && currentView !== "orders") renderView();
  if (openOrder) renderOrders();
}

function itemStatus(p) {
  if (p.hidden) return ["hidden", "Hidden"];
  if (p.coming_soon) return ["soon", "Coming soon"];
  if (p.in_stock === false) return ["out", "Sold out"];
  const word = items.data?.store?.catalog_mode ? "Shown" : "For sale";
  return p.featured ? ["featured", "★ Featured"] : ["ok", word];
}

// Newly uploaded photos aren't on the website for a minute or so: fall back to GitHub's copy.
function rawUrl(path) {
  return `https://raw.githubusercontent.com/${items.repo}/${items.branch}/${path}`;
}
document.addEventListener("error", (e) => {
  const img = e.target;
  if (img.tagName === "IMG" && img.dataset.path && !img.dataset.retried && items.repo) {
    img.dataset.retried = "1";
    img.src = rawUrl(img.dataset.path);
  }
}, true);

function renderItems() {
  const list = $("i-list");
  if (!items.data) { list.innerHTML = ""; return; }
  const q = $("i-search").value.trim().toLowerCase();
  const all = items.data.products;
  const shown = all.filter((p) => !q || [p.name, p.category, p.subcategory, p.description].join(" ").toLowerCase().includes(q));
  if (!shown.length) {
    list.innerHTML = `<p class="empty">${all.length ? "No items match." : "No items yet. Tap “New item” to add one."}</p>`;
    return;
  }
  list.innerHTML = shown.map((p) => {
    const i = all.indexOf(p);
    const [cls, label] = itemStatus(p);
    const img = (p.images || [])[0];
    return `
      <div class="i-row" data-id="${esc(p.id)}">
        <button type="button" class="i-open">
          ${img ? `<img src="${esc(siteUrl(img))}" data-path="${esc(img)}" alt="" loading="lazy">` : `<span class="i-noimg">📦</span>`}
          <span class="i-info"><b>${esc(p.name)}</b><span class="note">${esc([p.category, p.subcategory].filter(Boolean).join(" › "))}</span></span>
          <span class="i-right"><b>${esc(money(p.price))}</b><span class="tag ${cls}">${label}</span></span>
        </button>
        ${q ? "" : `<span class="i-move">
          <button type="button" data-move="-1" title="Move up" ${i === 0 ? "disabled" : ""}>▲</button>
          <button type="button" data-move="1" title="Move down" ${i === all.length - 1 ? "disabled" : ""}>▼</button>
        </span>`}
      </div>`;
  }).join("");
}

$("i-search").addEventListener("input", renderItems);
$("i-reload").addEventListener("click", () => loadItems());
document.querySelectorAll(".reload-btn").forEach((b) => b.addEventListener("click", () => {
  if (!busy) { closeAllForms(); loadItems(); }
}));

$("i-list").addEventListener("click", (e) => {
  const row = e.target.closest(".i-row");
  if (!row) return;
  const mv = e.target.closest("[data-move]");
  if (mv) return moveItem(row.dataset.id, Number(mv.dataset.move));
  if (e.target.closest(".i-open")) editItem(row.dataset.id);
});

// ---------- saving to GitHub ----------
// Every change is applied to the NEWEST products.json on GitHub, so edits made in the
// Store Editor (or on another phone) in the meantime aren't lost.
let busy = false;

function assignIds(data) {
  for (const [list, nameKey] of [[data.products, "name"], [data.downloads, "title"]]) {
    const used = new Set();
    for (const p of list) {
      let id = p.id || slugify(p[nameKey]), base = id, n = 2;
      while (used.has(id)) id = `${base}-${n++}`;
      p.id = id;
      used.add(id);
    }
  }
}

async function publish(change, newFiles, message) {
  if (busy) return false;
  busy = true;
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const { head, data } = await fetchLatest();
      data.products = data.products || [];
      const result = change(data);
      assignIds(data);

      const tree = [];
      for (const f of newFiles) {
        const blob = await gh(`/repos/${items.repo}/git/blobs`, { method: "POST", body: JSON.stringify({ content: f.base64, encoding: "base64" }) });
        tree.push({ path: f.path, mode: "100644", type: "blob", sha: blob.sha });
      }
      const json = JSON.stringify(data, null, 2) + "\n";
      const blob = await gh(`/repos/${items.repo}/git/blobs`, { method: "POST", body: JSON.stringify({ content: json, encoding: "utf-8" }) });
      tree.push({ path: "products.json", mode: "100644", type: "blob", sha: blob.sha });

      const headCommit = await gh(`/repos/${items.repo}/git/commits/${head}`);
      const newTree = await gh(`/repos/${items.repo}/git/trees`, { method: "POST", body: JSON.stringify({ base_tree: headCommit.tree.sha, tree }) });
      const commit = await gh(`/repos/${items.repo}/git/commits`, {
        method: "POST",
        body: JSON.stringify({ message, tree: newTree.sha, parents: [head] }),
      });
      try {
        await gh(`/repos/${items.repo}/git/refs/heads/${encodeURIComponent(items.branch)}`, {
          method: "PATCH", body: JSON.stringify({ sha: commit.sha, force: false }),
        });
      } catch (e) {
        if (e.status === 422 && attempt === 0) continue; // someone published at the same moment: redo on top
        throw e;
      }
      items.data = data;
      return result ?? true;
    }
  } catch (e) {
    if (e.code === "gone") toast(e.message, true);
    else toast(ghError(e), true);
    return false;
  } finally {
    busy = false;
  }
}

function findIndex(data, id) {
  const i = data.products.findIndex((p) => p.id === id);
  if (i < 0) throw Object.assign(new Error("That item was deleted somewhere else (maybe in the Store Editor). Reload the list."), { code: "gone" });
  return i;
}

async function moveItem(id, dir) {
  const p = items.data.products.find((x) => x.id === id);
  const ok = await publish((data) => {
    const i = findIndex(data, id), j = i + dir;
    if (j < 0 || j >= data.products.length) return;
    [data.products[i], data.products[j]] = [data.products[j], data.products[i]];
  }, [], `Move ${p ? p.name : "item"} (admin page)`);
  if (ok) { toast("✓ Order saved"); renderItems(); }
}

// ---------- item form ----------
function fillDatalists() {
  const ps = items.data?.products || [];
  const uniq = (arr) => [...new Set(arr.filter(Boolean))].sort((a, b) => a.localeCompare(b));
  $("dl-cats").innerHTML = uniq(ps.map((p) => p.category)).map((c) => `<option value="${esc(c)}">`).join("");
  const cat = $("f-category").value.trim();
  $("dl-subs").innerHTML = uniq(ps.filter((p) => !cat || p.category === cat).map((p) => p.subcategory))
    .map((c) => `<option value="${esc(c)}">`).join("");
}

function editItem(id) {
  const p = id ? items.data.products.find((x) => x.id === id) : null;
  if (id && !p) return;
  items.editing = id || "";
  $("f-title").textContent = p ? "Edit item" : "New item";
  $("f-delete").hidden = !p;
  $("f-name").value = p?.name || "";
  $("f-price").value = p ? Number(p.price || 0).toFixed(2) : "";
  $("f-category").value = p?.category || "";
  $("f-subcategory").value = p?.subcategory || "";
  $("f-description").value = p?.description || "";
  $("f-opt-label").value = p?.options_label || "Color";
  $("f-options").value = (p?.options || []).join(", ");
  $("f-buy-link").value = p?.buy_link || "";
  $("f-source").value = p?.model_source || "";
  $("f-designer").value = p?.designer || "";
  $("f-model-link").value = p?.model_link || "";
  $("f-in-stock").checked = p ? p.in_stock !== false : true;
  $("f-coming-soon").checked = !!p?.coming_soon;
  $("f-featured").checked = !!p?.featured;
  $("f-hidden").checked = !!p?.hidden;
  items.photos = (p?.images || []).map((path) => ({ path }));
  showMsg($("f-error"), "");
  updateCommunity();
  renderPhotos();
  fillDatalists();
  openItems();
  window.scrollTo(0, 0);
  formOpened();
}

function closeForm() {
  formClosed();
  items.editing = null;
  openItems();
  renderItems();
}

function closeAllForms() {
  closeChat();
  items.editing = null;
  tl.editing = null;
  dls.editing = null;
  openItems();
}

function updateCommunity() {
  const on = $("f-source").value === "community";
  document.querySelectorAll(".community-only").forEach((el) => (el.hidden = !on));
}
$("f-source").addEventListener("change", updateCommunity);
$("f-category").addEventListener("input", fillDatalists);

function renderPhotos() {
  $("f-photos").innerHTML = items.photos.map((ph, i) => `
    <div class="ph${i === 0 ? " main" : ""}">
      <img src="${esc(ph.dataUrl || siteUrl(ph.path))}" ${ph.path ? `data-path="${esc(ph.path)}"` : ""} alt="">
      ${i === 0 ? `<span class="ph-main">Main</span>` : `<button type="button" data-ph="main" data-i="${i}" title="Make main photo">★</button>`}
      <button type="button" class="ph-del" data-ph="del" data-i="${i}" title="Remove">✕</button>
    </div>`).join("") || `<p class="note">No photos yet.</p>`;
}

$("f-photos").addEventListener("click", (e) => {
  const b = e.target.closest("[data-ph]");
  if (!b) return;
  const i = Number(b.dataset.i);
  if (b.dataset.ph === "del") items.photos.splice(i, 1);
  else items.photos.unshift(items.photos.splice(i, 1)[0]);
  renderPhotos();
});

// Shrinks photos (max 1600px) and turns them into JPEGs, like the Store Editor does
async function preparePhoto(file) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  const dataUrl = c.toDataURL("image/jpeg", 0.85);
  return { dataUrl, base64: dataUrl.split(",")[1] };
}

$("f-files").addEventListener("change", async (e) => {
  const files = [...e.target.files];
  e.target.value = "";
  for (const f of files) {
    try {
      items.photos.push(await preparePhoto(f));
    } catch {
      toast(`Couldn't read ${f.name}. Try a JPG or PNG photo.`, true);
    }
    renderPhotos();
  }
});

$("f-back").addEventListener("click", () => {
  if (busy) return;
  closeForm();
});

$("item-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (busy) return;
  const name = $("f-name").value.trim();
  const priceTxt = $("f-price").value.trim().replace(",", ".").replace(/^[$£€]/, "");
  const price = priceTxt ? Math.round(parseFloat(priceTxt) * 100) / 100 : 0;
  if (!name) return showMsg($("f-error"), "Please give the item a name.");
  if (!isFinite(price) || price < 0) return showMsg($("f-error"), "The price should be a number, like 12.50");
  showMsg($("f-error"), "");

  // New photos get file names like images/spiral-vase-k3x9a1.jpg
  const stamp = Date.now().toString(36);
  const newFiles = [];
  const images = items.photos.map((ph, n) => {
    if (ph.path) return ph.path;
    const path = `images/${slugify(name)}-${stamp}${n}.jpg`;
    newFiles.push({ path, base64: ph.base64 });
    return path;
  });

  const fields = {
    name, price,
    category: $("f-category").value.trim(),
    subcategory: $("f-subcategory").value.trim(),
    description: $("f-description").value.trim(),
    images,
    options_label: $("f-opt-label").value.trim() || "Option",
    options: $("f-options").value.split(",").map((s) => s.trim()).filter(Boolean),
    buy_link: $("f-buy-link").value.trim(),
    model_source: $("f-source").value,
    designer: $("f-designer").value.trim(),
    model_link: $("f-model-link").value.trim(),
    in_stock: $("f-in-stock").checked,
    coming_soon: $("f-coming-soon").checked,
    featured: $("f-featured").checked,
    hidden: $("f-hidden").checked,
  };

  const id = items.editing;
  $("f-save").disabled = true;
  $("f-save").textContent = "Publishing…";
  const ok = await publish((data) => {
    if (id) {
      const i = findIndex(data, id);
      data.products[i] = { ...data.products[i], ...fields };
    } else {
      data.products.push({ id: "", ...fields, added: new Date().toISOString() });   // for the "New" badge
    }
  }, newFiles, `${id ? "Update" : "Add"} ${name} (admin page)`);
  $("f-save").disabled = false;
  $("f-save").textContent = "Save & publish";
  if (ok) {
    toast(`✓ ${name} saved. It's on the website in about a minute.`);
    closeForm();
  }
});

$("f-delete").addEventListener("click", async () => {
  const id = items.editing;
  const p = items.data.products.find((x) => x.id === id);
  if (!p || busy) return;
  if (!confirm(`Delete “${p.name}” from your store? (Tip: tick “Hidden” instead if you might sell it again.)`)) return;
  const ok = await publish((data) => {
    data.products.splice(findIndex(data, id), 1);
  }, [], `Delete ${p.name} (admin page)`);
  if (ok) {
    toast(`✓ ${p.name} deleted`);
    closeForm();
  }
});

$("i-new").addEventListener("click", () => editItem(null));

// ===================================================================
// Shared bits for the GitHub sections
// ===================================================================
// The phone's Back button closes an open form instead of leaving the app
let formState = false;
function formOpened() {
  if (!formState) { history.pushState({ form: true }, ""); formState = true; }
}
function formClosed() {
  if (formState) { formState = false; history.back(); }
}
window.addEventListener("popstate", () => {
  if (!formState) return;
  formState = false;
  if (busy) { formOpened(); return; }  // still saving: stay on the form
  closeAllForms();
  renderView();
});

const PHONE_LIMIT_MB = 50;  // GitHub's limit is 100 MB, but big uploads from a phone tend to fail
document.querySelectorAll(".phone-limit").forEach((el) => (el.textContent = PHONE_LIMIT_MB));

const today = () => new Date().toISOString().slice(0, 10);

function niceSize(n) {
  n = Number(n) || 0;
  if (n >= 1e6) return (n / 1e6).toFixed(1) + " MB";
  if (n >= 1e3) return Math.round(n / 1e3) + " KB";
  return n ? n + " bytes" : "";
}

function safeFilename(name) {
  const dot = name.lastIndexOf(".");
  let base = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : "";
  base = base.replace(/[^\w.\-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "") || "download";
  ext = ext.replace(/[^\w.]+/g, "");
  return base + ext;
}

// Reads a chosen file for uploading: {name, size, base64}
function readFile(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve({ name: file.name, size: file.size, base64: String(r.result).split(",")[1] || "" });
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

function tooBig(file) {
  const mb = file.size / 1e6;
  if (mb <= PHONE_LIMIT_MB) return false;
  alert(`This file is ${mb.toFixed(0)} MB. From the admin page the limit is ${PHONE_LIMIT_MB} MB.\n\n` +
    "Use the Store Editor on your computer (up to 95 MB), zip it, or upload it somewhere else " +
    "(YouTube, Google Drive, GitHub release…) and paste the link instead.");
  return true;
}

function formError(form, text) {
  showMsg(form.querySelector(".form-error"), text);
}

async function saveWith(form, label, run) {
  const btn = form.querySelector(".save-btn");
  btn.disabled = true;
  btn.textContent = label;
  try { return await run(); } finally {
    btn.disabled = false;
    btn.innerHTML = "Save &amp; publish";
  }
}

function findIn(list, test, what) {
  const i = list.findIndex(test);
  if (i < 0) throw Object.assign(new Error(`That ${what} was deleted somewhere else (maybe in the Store Editor). Tap ↻ to reload.`), { code: "gone" });
  return i;
}

// ===================================================================
// CROPPING A TIMELAPSE (in the phone/browser: plays the video once and records the box)
// ===================================================================
const DEFAULT_TIMELAPSE_CROP = { x: 0.25, y: 0, w: 0.75, h: 1 };

function recorderType() {
  if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) return "";
  return ["video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"]
    .find((t) => MediaRecorder.isTypeSupported(t)) || "";
}

// Fractions -> whole, even pixel numbers inside the video
function cropPixels(c, vw, vh) {
  const even = (n) => Math.max(16, Math.round(n / 2) * 2);
  const w = Math.min(even(c.w * vw), vw - (vw % 2)), h = Math.min(even(c.h * vh), vh - (vh % 2));
  const x = Math.min(Math.max(0, Math.round((c.x * vw) / 2) * 2), vw - w);
  const y = Math.min(Math.max(0, Math.round((c.y * vh) / 2) * 2), vh - h);
  return { x, y, w, h };
}

// Shows the crop box over a frame of the video. Resolves to null (cancelled),
// {file: original} (keep whole video) or {file: croppedFile, crop}.
function cropDialog(file, startCrop) {
  return new Promise((resolve) => {
    const type = recorderType();
    if (!type) return resolve({ file });               // this phone/browser can't record video: upload as is
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.src = url;
    const modal = $("crop-modal"), stage = $("crop-stage"), canvas = $("crop-canvas"), rect = $("crop-rect");
    let box = { ...startCrop }, vw = 0, vh = 0, done = false, cancelRun = null;

    const finish = (val) => {
      if (done) return;
      done = true;
      modal.hidden = true;
      stage.classList.remove("working");
      URL.revokeObjectURL(url);
      video.removeAttribute("src");
      video.load();
      $("crop-ok").onclick = $("crop-full").onclick = $("crop-cancel").onclick = null;
      stage.onpointerdown = null;
      resolve(val);
    };

    const draw = () => {
      rect.style.left = box.x * 100 + "%";
      rect.style.top = box.y * 100 + "%";
      rect.style.width = box.w * 100 + "%";
      rect.style.height = box.h * 100 + "%";
      const p = cropPixels(box, vw, vh);
      $("crop-size").textContent = `Video will be ${p.w} × ${p.h} pixels (from ${vw} × ${vh}).`;
    };

    video.onerror = () => finish({ file });            // a format the phone can't play: upload as is
    video.onloadedmetadata = () => {
      vw = video.videoWidth;
      vh = video.videoHeight;
      if (!vw || !vh) return finish({ file });
      video.currentTime = Math.min(1, (video.duration || 2) / 2);
    };
    video.onseeked = () => {
      if (done || modal.hidden === false) return;
      canvas.width = vw;
      canvas.height = vh;
      canvas.getContext("2d").drawImage(video, 0, 0);
      $("crop-head").textContent = "Crop the video";
      $("crop-help").hidden = false;
      $("crop-progress").hidden = true;
      $("crop-actions").hidden = false;
      $("crop-ok").hidden = $("crop-full").hidden = false;
      modal.hidden = false;
      draw();
    };

    // Dragging the box (works with fingers and a mouse)
    stage.onpointerdown = (e) => {
      if (stage.classList.contains("working")) return;
      const r = stage.getBoundingClientRect();
      const corner = e.target.dataset?.c || (e.target === rect ? "move" : "");
      if (!corner) return;
      e.preventDefault();
      const sx = e.clientX, sy = e.clientY, b0 = { ...box }, MIN = 0.08;
      const move = (ev) => {
        const dx = (ev.clientX - sx) / r.width, dy = (ev.clientY - sy) / r.height;
        let { x, y, w, h } = b0;
        if (corner === "move") {
          x = Math.min(Math.max(0, x + dx), 1 - w);
          y = Math.min(Math.max(0, y + dy), 1 - h);
        } else {
          let x1 = x + w, y1 = y + h;
          if (corner[0] === "l") x = Math.min(Math.max(0, x + dx), x1 - MIN); else x1 = Math.max(Math.min(1, x1 + dx), x + MIN);
          if (corner[1] === "t") y = Math.min(Math.max(0, y + dy), y1 - MIN); else y1 = Math.max(Math.min(1, y1 + dy), y + MIN);
          w = x1 - x;
          h = y1 - y;
        }
        box = { x, y, w, h };
        draw();
      };
      const up = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); };
      addEventListener("pointermove", move);
      addEventListener("pointerup", up);
    };

    $("crop-cancel").onclick = () => (cancelRun ? cancelRun() : finish(null));
    $("crop-full").onclick = () => finish({ file });
    $("crop-ok").onclick = async () => {
      if (box.w > 0.995 && box.h > 0.995) return finish({ file });
      const crop = Object.fromEntries(Object.entries(box).map(([k, v]) => [k, Math.round(v * 1e4) / 1e4]));
      const p = cropPixels(crop, vw, vh);
      stage.classList.add("working");
      $("crop-head").textContent = "✂ Cropping…";
      $("crop-help").hidden = true;
      $("crop-size").textContent = "Keep this screen open until it's done. It takes as long as the video plays.";
      $("crop-ok").hidden = $("crop-full").hidden = true;
      $("crop-progress").hidden = false;
      canvas.width = p.w;
      canvas.height = p.h;
      const ctx = canvas.getContext("2d");
      const paint = () => ctx.drawImage(video, p.x, p.y, p.w, p.h, 0, 0, p.w, p.h);
      const stream = canvas.captureStream(30);
      const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: Math.min(8e6, Math.max(2e6, p.w * p.h * 2.5)) });
      const chunks = [];
      let stopped = false;
      rec.ondataavailable = (ev) => ev.data.size && chunks.push(ev.data);
      cancelRun = () => { stopped = true; video.pause(); rec.state !== "inactive" && rec.stop(); finish(null); };
      const loop = () => {
        if (stopped) return;
        paint();
        $("crop-bar").style.width = Math.min(100, (video.currentTime / (video.duration || 1)) * 100) + "%";
        if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(loop); else requestAnimationFrame(loop);
      };
      rec.onstop = () => {
        if (done) return;
        const ext = type.includes("mp4") ? ".mp4" : ".webm";
        const out = new File(chunks, file.name.replace(/\.[^.]+$/, "") + "-cropped" + ext, { type: type.split(";")[0] });
        $("crop-ok").hidden = $("crop-full").hidden = false;
        finish(out.size ? { file: out, crop } : { file });
      };
      video.onended = () => { stopped = true; paint(); setTimeout(() => rec.state !== "inactive" && rec.stop(), 150); };
      video.onseeked = null;
      video.currentTime = 0;
      await new Promise((r) => (video.onseeked = r));
      video.onseeked = null;
      paint();
      rec.start(500);
      try { await video.play(); } catch { cancelRun(); return; }
      loop();
    };
  });
}

// ===================================================================
// TIMELAPSES
// ===================================================================
const tl = { editing: null, key: "", video: "", newVideo: null, crop: null };
const tlKey = (t) => t.video || t.youtube || t.title || "";

function renderTimelapses() {
  const editing = tl.editing !== null;
  $("tl-list-wrap").hidden = editing;
  $("tl-form").hidden = !editing;
  if (editing || !items.data) return;
  const list = items.data.timelapses;
  const names = Object.fromEntries(items.data.products.map((p) => [p.id, p.name]));
  $("tl-list").innerHTML = list.map((t, i) => `
    <div class="i-row" data-i="${i}">
      <button type="button" class="i-open">
        <span class="i-noimg">${t.youtube && !t.video ? "▶️" : "🎬"}</span>
        <span class="i-info"><b>${esc(t.title || "(no title)")}</b>
          <span class="note">${esc(t.video ? t.video.replace(/^videos\//, "") : t.youtube ? "YouTube" : "no video yet")}${t.product && names[t.product] ? " · " + esc(names[t.product]) : ""}</span></span>
        <span class="i-right">${t.hidden ? `<span class="tag hidden">Hidden</span>` : `<span class="tag">Shown</span>`}</span>
      </button>
      <span class="i-move">
        <button type="button" data-move="-1" title="Move up" ${i === 0 ? "disabled" : ""}>▲</button>
        <button type="button" data-move="1" title="Move down" ${i === list.length - 1 ? "disabled" : ""}>▼</button>
      </span>
    </div>`).join("") || `<p class="empty">No timelapses yet. Tap “New timelapse” to add one.</p>`;
}

$("tl-list").addEventListener("click", async (e) => {
  const row = e.target.closest(".i-row");
  if (!row || busy) return;
  const i = Number(row.dataset.i), t = items.data.timelapses[i];
  const mv = e.target.closest("[data-move]");
  if (mv) {
    const key = tlKey(t), dir = Number(mv.dataset.move);
    const ok = await publish((data) => {
      const a = findIn(data.timelapses, (x) => tlKey(x) === key, "timelapse"), b = a + dir;
      if (b < 0 || b >= data.timelapses.length) return;
      [data.timelapses[a], data.timelapses[b]] = [data.timelapses[b], data.timelapses[a]];
    }, [], `Move timelapse ${t.title} (admin page)`);
    if (ok) { toast("✓ Order saved"); renderTimelapses(); }
    return;
  }
  if (e.target.closest(".i-open")) editTimelapse(i);
});

function showTlVideo() {
  const name = tl.newVideo ? `${tl.newVideo.name} (${niceSize(tl.newVideo.size)}, new)` : tl.video.replace(/^videos\//, "");
  $("tl-video-now").textContent = name || "No video file.";
  $("tl-video-remove").hidden = !name;
}

function editTimelapse(i) {
  const t = i === null ? null : items.data.timelapses[i];
  tl.editing = t ? i : -1;
  tl.key = t ? tlKey(t) : "";
  tl.video = t?.video || "";
  tl.newVideo = null;
  tl.crop = null;
  $("tl-form-title").textContent = t ? "Edit timelapse" : "New timelapse";
  $("tl-delete").hidden = !t;
  $("tl-title").value = t?.title || "";
  $("tl-description").value = t?.description || "";
  $("tl-youtube").value = t?.youtube || "";
  $("tl-hidden").checked = !!t?.hidden;
  $("tl-product").innerHTML = `<option value="">(not linked to an item)</option>` +
    items.data.products.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("");
  $("tl-product").value = t?.product || "";
  formError($("tl-form"), "");
  showTlVideo();
  renderTimelapses();
  window.scrollTo(0, 0);
  formOpened();
}

$("tl-new").addEventListener("click", () => items.data && editTimelapse(null));

$("tl-video").addEventListener("change", async (e) => {
  let f = e.target.files[0];
  e.target.value = "";
  if (!f) return;
  const picked = f.name;
  const res = await cropDialog(f, items.data?.store?.timelapse_crop || DEFAULT_TIMELAPSE_CROP);
  if (!res) return;                                   // cancelled
  if (res.file) {
    f = res.file;
    tl.crop = res.crop;                                // remembered for next time (saved with the timelapse)
  }
  if (tooBig(f)) return;
  tl.newVideo = f;
  if (!$("tl-title").value.trim()) $("tl-title").value = picked.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ");
  showTlVideo();
});
$("tl-video-remove").addEventListener("click", () => {
  tl.newVideo = null;
  tl.video = "";
  showTlVideo();
});

$("tl-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (busy) return;
  const form = $("tl-form");
  const title = $("tl-title").value.trim();
  const youtube = $("tl-youtube").value.trim();
  if (!title) return formError(form, "Please give the timelapse a title.");
  if (!tl.video && !tl.newVideo && !youtube) return formError(form, "Choose a video file or paste a YouTube link.");
  if (youtube && !/^https?:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\//i.test(youtube)) return formError(form, "That doesn't look like a YouTube link.");
  formError(form, "");

  await saveWith(form, tl.newVideo ? "Uploading video…" : "Publishing…", async () => {
    const newFiles = [];
    let video = tl.video;
    if (tl.newVideo) {
      const f = await readFile(tl.newVideo);
      const ext = (f.name.match(/\.[a-z0-9]+$/i)?.[0] || ".mp4").toLowerCase();
      video = `videos/${slugify(title)}-${Date.now().toString(36)}${ext}`;
      newFiles.push({ path: video, base64: f.base64 });
    }
    const fields = {
      title, description: $("tl-description").value.trim(), video, youtube,
      product: $("tl-product").value, hidden: $("tl-hidden").checked,
    };
    const key = tl.key, isNew = tl.editing < 0;
    const crop = tl.crop;
    const ok = await publish((data) => {
      if (crop) data.store.timelapse_crop = crop;
      if (isNew) data.timelapses.push(fields);
      else {
        const i = findIn(data.timelapses, (x) => tlKey(x) === key, "timelapse");
        data.timelapses[i] = { ...data.timelapses[i], ...fields };
      }
    }, newFiles, `${isNew ? "Add" : "Update"} timelapse ${title} (admin page)`);
    if (ok) {
      toast(`✓ ${title} saved. It's on the website in about a minute.`);
      closeTimelapse();
    }
  });
});

function closeTimelapse() {
  formClosed();
  tl.editing = null;
  renderTimelapses();
}
$("tl-form").querySelector(".form-back").addEventListener("click", () => !busy && closeTimelapse());

$("tl-delete").addEventListener("click", async () => {
  if (busy) return;
  const key = tl.key, title = $("tl-title").value.trim() || "this timelapse";
  if (!confirm(`Delete “${title}” from your Timelapses page?`)) return;
  const ok = await publish((data) => {
    data.timelapses.splice(findIn(data.timelapses, (x) => tlKey(x) === key, "timelapse"), 1);
  }, [], `Delete timelapse ${title} (admin page)`);
  if (ok) { toast(`✓ ${title} deleted`); closeTimelapse(); }
});

// ===================================================================
// DOWNLOADS
// ===================================================================
const DL_CATEGORIES = ["3D models", "Stream Deck plugins", "Software setups"];
const dls = { editing: null, file: "", size: 0, newFile: null, photos: [] };  // photos: {path} or {dataUrl, base64} (new)

// A download's pictures. Older downloads have just one, in "image".
function dlPics(d) {
  const list = (Array.isArray(d?.images) ? d.images : []).filter(Boolean);
  return list.length ? list : (d?.image ? [d.image] : []);
}

function dlType(d) {
  const ext = (d.file || "").split(".").pop().toLowerCase();
  if (!d.file) return d.url ? "Link" : "—";
  if (ext === "streamdeckplugin") return "Plugin";
  if (ext === "streamdeckprofile") return "Profile";
  return ext.toUpperCase();
}

function renderDownloads() {
  const editing = dls.editing !== null;
  $("dl-list-wrap").hidden = editing;
  $("dl-form").hidden = !editing;
  if (editing || !items.data) return;
  const list = items.data.downloads;
  $("dl-list").innerHTML = list.map((d, i) => `
    <div class="i-row" data-id="${esc(d.id)}">
      <button type="button" class="i-open">
        ${dlPics(d)[0] ? `<img src="${esc(siteUrl(dlPics(d)[0]))}" data-path="${esc(dlPics(d)[0])}" alt="" loading="lazy">` : `<span class="i-noimg">📦</span>`}
        <span class="i-info"><b>${esc(d.title || "(no title)")}</b>
          <span class="note">${esc([d.category, dlType(d), niceSize(d.size)].filter(Boolean).join(" · "))}</span></span>
        <span class="i-right">${d.hidden ? `<span class="tag hidden">Hidden</span>` : !d.file && !d.url ? `<span class="tag out">No file</span>` : `<span class="tag">Shown</span>`}</span>
      </button>
      <span class="i-move">
        <button type="button" data-move="-1" title="Move up" ${i === 0 ? "disabled" : ""}>▲</button>
        <button type="button" data-move="1" title="Move down" ${i === list.length - 1 ? "disabled" : ""}>▼</button>
      </span>
    </div>`).join("") || `<p class="empty">No downloads yet. Tap “New download” to share a file.</p>`;
}

$("dl-list").addEventListener("click", async (e) => {
  const row = e.target.closest(".i-row");
  if (!row || busy) return;
  const id = row.dataset.id, d = items.data.downloads.find((x) => x.id === id);
  const mv = e.target.closest("[data-move]");
  if (mv) {
    const dir = Number(mv.dataset.move);
    const ok = await publish((data) => {
      const a = findIn(data.downloads, (x) => x.id === id, "download"), b = a + dir;
      if (b < 0 || b >= data.downloads.length) return;
      [data.downloads[a], data.downloads[b]] = [data.downloads[b], data.downloads[a]];
    }, [], `Move download ${d.title} (admin page)`);
    if (ok) { toast("✓ Order saved"); renderDownloads(); }
    return;
  }
  if (e.target.closest(".i-open")) editDownload(id);
});

function showDlFile() {
  const now = dls.newFile ? `${dls.newFile.name} (${niceSize(dls.newFile.size)}, new)`
    : dls.file ? `${dls.file.replace(/^downloads\//, "")} (${niceSize(dls.size)})` : "";
  $("dl-file-now").textContent = now || "No file.";
  $("dl-file-remove").hidden = !now;
  $("dl-pic").innerHTML = dls.photos.map((ph, i) => `
    <div class="ph${i === 0 ? " main" : ""}">
      <img src="${esc(ph.dataUrl || siteUrl(ph.path))}" ${ph.path ? `data-path="${esc(ph.path)}"` : ""} alt="">
      ${i === 0 ? `<span class="ph-main">Cover</span>` : `<button type="button" data-ph="main" data-i="${i}" title="Make cover picture">★</button>`}
      <button type="button" class="ph-del" data-ph="del" data-i="${i}" title="Remove">✕</button>
    </div>`).join("") || `<p class="note">No pictures.</p>`;
}

function editDownload(id) {
  const d = id ? items.data.downloads.find((x) => x.id === id) : null;
  dls.editing = d ? d.id : "";
  Object.assign(dls, { file: d?.file || "", size: d?.size || 0, newFile: null, photos: dlPics(d).map((path) => ({ path })) });
  $("dl-form-title").textContent = d ? "Edit download" : "New download";
  $("dl-delete").hidden = !d;
  $("dl-title").value = d?.title || "";
  $("dl-category").value = d?.category || "";
  $("dl-version").value = d?.version || "";
  $("dl-description").value = d?.description || "";
  $("dl-url").value = d?.url || "";
  $("dl-license").value = d?.license || "";
  $("dl-hidden").checked = !!d?.hidden;
  const cats = [...new Set([...DL_CATEGORIES, ...items.data.downloads.map((x) => x.category).filter(Boolean)])];
  $("dl-cat-list").innerHTML = cats.map((c) => `<option value="${esc(c)}">`).join("");
  formError($("dl-form"), "");
  showDlFile();
  renderDownloads();
  window.scrollTo(0, 0);
  formOpened();
}

$("dl-new").addEventListener("click", () => items.data && editDownload(null));

$("dl-file").addEventListener("change", (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f || tooBig(f)) return;
  dls.newFile = f;
  if (!$("dl-title").value.trim()) $("dl-title").value = f.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ");
  if (!$("dl-category").value.trim()) {
    const ext = f.name.split(".").pop().toLowerCase();
    if (["stl", "3mf", "step", "stp", "obj", "f3d", "scad"].includes(ext)) $("dl-category").value = "3D models";
    else if (ext.startsWith("streamdeck")) $("dl-category").value = "Stream Deck plugins";
  }
  showDlFile();
});
$("dl-file-remove").addEventListener("click", () => {
  Object.assign(dls, { newFile: null, file: "", size: 0 });
  showDlFile();
});
$("dl-pic-file").addEventListener("change", async (e) => {
  const files = [...e.target.files];
  e.target.value = "";
  for (const f of files) {
    try { dls.photos.push(await preparePhoto(f)); } catch { toast(`Couldn't read ${f.name}. Try a JPG or PNG picture.`, true); }
    showDlFile();
  }
});
$("dl-pic").addEventListener("click", (e) => {
  const b = e.target.closest("[data-ph]");
  if (!b) return;
  const i = Number(b.dataset.i);
  if (b.dataset.ph === "del") dls.photos.splice(i, 1);
  else dls.photos.unshift(dls.photos.splice(i, 1)[0]);
  showDlFile();
});

$("dl-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (busy) return;
  const form = $("dl-form");
  const title = $("dl-title").value.trim();
  const url = $("dl-url").value.trim();
  if (!title) return formError(form, "Please give the download a title.");
  if (url && !/^https?:\/\//i.test(url)) return formError(form, "The link should start with https://");
  if (!dls.file && !dls.newFile && !url && !$("dl-hidden").checked) return formError(form, "Choose a file or paste a link (or tick Hidden to save it for later).");
  formError(form, "");

  const id = dls.editing;
  await saveWith(form, dls.newFile ? "Uploading file…" : "Publishing…", async () => {
    const newFiles = [];
    let file = dls.file, size = dls.size;
    const changedFile = !!dls.newFile;
    if (dls.newFile) {
      const f = await readFile(dls.newFile);
      // Keep the real file name (people see it when they download). A new version of the
      // same file keeps its name, so links to it keep working.
      const name = safeFilename(f.name), dot = name.lastIndexOf(".");
      const base = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : "";
      const taken = new Set(items.data.downloads.filter((x) => x.id !== id).map((x) => (x.file || "").toLowerCase()));
      file = `downloads/${name}`;
      for (let n = 2; taken.has(file.toLowerCase()); n++) file = `downloads/${base}-${n}${ext}`;
      size = f.size;
      newFiles.push({ path: file, base64: f.base64 });
    }
    const stamp = Date.now().toString(36);
    const images = dls.photos.map((ph, n) => {
      if (ph.path) return ph.path;
      const path = `images/dl-${slugify(title)}-${stamp}${n}.jpg`;
      newFiles.push({ path, base64: ph.base64 });
      return path;
    });
    const fields = {
      title, category: $("dl-category").value.trim(), version: $("dl-version").value.trim(),
      description: $("dl-description").value.trim(), file, size: file ? size : 0, url,
      license: $("dl-license").value.trim(), images, image: images[0] || "", hidden: $("dl-hidden").checked,
    };
    const ok = await publish((data) => {
      if (!id) data.downloads.push({ id: "", ...fields, updated: today() });
      else {
        const i = findIn(data.downloads, (x) => x.id === id, "download");
        const old = data.downloads[i];
        const updated = changedFile || old.version !== fields.version || old.url !== fields.url ? today() : old.updated || today();
        data.downloads[i] = { ...old, ...fields, updated };
      }
    }, newFiles, `${id ? "Update" : "Add"} download ${title} (admin page)`);
    if (ok) {
      toast(`✓ ${title} saved. It's on the website in about a minute.`);
      closeDownload();
    }
  });
});

function closeDownload() {
  formClosed();
  dls.editing = null;
  renderDownloads();
}
$("dl-form").querySelector(".form-back").addEventListener("click", () => !busy && closeDownload());

$("dl-delete").addEventListener("click", async () => {
  if (busy) return;
  const id = dls.editing, title = $("dl-title").value.trim() || "this download";
  if (!confirm(`Delete “${title}” from your Downloads page? (Tip: tick “Hidden” instead to keep it for later.)`)) return;
  const ok = await publish((data) => {
    data.downloads.splice(findIn(data.downloads, (x) => x.id === id, "download"), 1);
  }, [], `Delete download ${title} (admin page)`);
  if (ok) { toast(`✓ ${title} deleted`); closeDownload(); }
});

// ===================================================================
// STORE SETTINGS
// ===================================================================
const st = { logo: null, icon: null, removed: {} };  // new logos waiting to be saved: {dataUrl, base64}

function fillSettings() {
  if (!items.data || busy) return;
  const s = items.data.store;
  $("st-name").value = s.name || "";
  $("st-tagline").value = s.tagline || "";
  $("st-about").value = s.about || "";
  $("st-email").value = s.contact_email || "";
  $("st-sym").value = s.currency_symbol || "";
  $("st-code").value = s.currency_code || "";
  $("st-paypal").value = s.paypal_me || "";
  $("st-catalog").checked = !!s.catalog_mode;
  $("st-prices").checked = s.catalog_show_prices !== false;
  updateCatalogBox();
  $("st-links").innerHTML = "";
  (s.links || []).forEach((l) => addLinkRow(l.label, l.url));
  $("st-chat").checked = !!s.chat_enabled;
  $("st-new-days").value = s.new_days ?? 14;
  $("st-chat-email").checked = s.chat_email_alerts !== false;
  st.logo = st.icon = null;
  st.removed = {};
  showLogos();
  formError($("st-form"), "");
}

function updateCatalogBox() {
  $("st-prices").disabled = !$("st-catalog").checked;
  $("st-prices").closest(".check").classList.toggle("off", !$("st-catalog").checked);
}
$("st-catalog").addEventListener("change", updateCatalogBox);

function addLinkRow(label = "", url = "") {
  const row = document.createElement("div");
  row.className = "link-row";
  row.innerHTML = `<input class="l-label" placeholder="Instagram" value="${esc(label)}" aria-label="Link name">
    <input class="l-url" placeholder="https://" inputmode="url" value="${esc(url)}" aria-label="Link address">
    <button type="button" class="btn btn-small" title="Remove link">✕</button>`;
  row.querySelector("button").addEventListener("click", () => row.remove());
  $("st-links").appendChild(row);
}
$("st-link-add").addEventListener("click", () => addLinkRow());

function showLogos() {
  for (const key of ["logo", "icon"]) {
    const fresh = st[key];
    const path = st.removed[key] ? "" : items.data.store[key];
    const src = fresh ? fresh.dataUrl : path;
    $(`st-${key}-prev`).innerHTML = src ? `<img src="${esc(siteUrl(src))}" ${fresh ? "" : `data-path="${esc(src)}"`} alt="">` : `<span class="note">(none)</span>`;
  }
}

// Like the Store Editor: white backgrounds become see-through, then it's trimmed and shrunk
async function prepareLogo(file, maxSize) {
  const bmp = await createImageBitmap(file);
  let c = document.createElement("canvas");
  c.width = bmp.width; c.height = bmp.height;
  let ctx = c.getContext("2d");
  ctx.drawImage(bmp, 0, 0);
  const img = ctx.getImageData(0, 0, c.width, c.height), px = img.data, w = c.width, h = c.height;
  const at = (x, y) => (y * w + x) * 4;
  const whiteBg = [at(0, 0), at(w - 1, 0), at(0, h - 1), at(w - 1, h - 1)]
    .every((i) => px[i + 3] > 250 && Math.min(px[i], px[i + 1], px[i + 2]) > 235);
  if (whiteBg) {
    const step = Math.max(1, Math.floor((w * h) / 5000)) * 4;
    let gray = true;
    for (let i = 0; i < px.length; i += step) {
      if (Math.max(px[i], px[i + 1], px[i + 2]) - Math.min(px[i], px[i + 1], px[i + 2]) >= 24) { gray = false; break; }
    }
    for (let i = 0; i < px.length; i += 4) {
      if (gray) {  // one-color logo: darkness becomes opacity, so edges stay smooth
        const lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
        px[i] = px[i + 1] = px[i + 2] = 0;
        px[i + 3] = Math.round((255 - lum) * (px[i + 3] / 255));
      } else if (Math.min(px[i], px[i + 1], px[i + 2]) > 240) px[i + 3] = 0;
    }
    ctx.putImageData(img, 0, 0);
  }
  // trim the empty edges
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (px[at(x, y) + 3] > 0) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  if (x1 < 0) { x0 = 0; y0 = 0; x1 = w - 1; y1 = h - 1; }
  const cw = x1 - x0 + 1, ch = y1 - y0 + 1, scale = Math.min(1, maxSize / Math.max(cw, ch));
  const out = document.createElement("canvas");
  out.width = Math.max(1, Math.round(cw * scale)); out.height = Math.max(1, Math.round(ch * scale));
  out.getContext("2d").drawImage(c, x0, y0, cw, ch, 0, 0, out.width, out.height);
  const dataUrl = out.toDataURL("image/png");
  return { dataUrl, base64: dataUrl.split(",")[1], canvas: out };
}

// Icon on a white rounded square (browser tab) or a full white square (phone app icon)
function iconTile(icon, size, pad, round) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  if (round && ctx.roundRect) ctx.roundRect(0, 0, size, size, round); else ctx.rect(0, 0, size, size);
  ctx.fill();
  const s = Math.min((size - 2 * pad) / icon.width, (size - 2 * pad) / icon.height);
  const w = icon.width * s, h = icon.height * s;
  ctx.drawImage(icon, (size - w) / 2, (size - h) / 2, w, h);
  return c.toDataURL("image/png").split(",")[1];
}

for (const key of ["logo", "icon"]) {
  $(`st-${key}-file`).addEventListener("change", async (e) => {
    const f = e.target.files[0];
    e.target.value = "";
    if (!f) return;
    try { st[key] = await prepareLogo(f, key === "logo" ? 1200 : 512); } catch { return toast(`Couldn't read ${f.name}. Try a PNG or JPG.`, true); }
    st.removed[key] = false;
    showLogos();
  });
}
document.querySelectorAll("[data-logo-remove]").forEach((b) => b.addEventListener("click", () => {
  const key = b.dataset.logoRemove;
  st[key] = null;
  st.removed[key] = true;
  showLogos();
}));

$("st-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (busy || !items.data) return;
  const form = $("st-form");
  const name = $("st-name").value.trim();
  if (!name) return formError(form, "Please enter your shop name.");
  const code = $("st-code").value.trim().toUpperCase();
  if (code && !/^[A-Z]{3}$/.test(code)) return formError(form, "The currency code should be 3 letters, like USD.");
  const links = [...document.querySelectorAll("#st-links .link-row")].map((r) => ({
    label: r.querySelector(".l-label").value.trim(), url: r.querySelector(".l-url").value.trim(),
  })).filter((l) => l.label || l.url);
  if (links.some((l) => l.url && !/^(https?:\/\/|mailto:)/i.test(l.url))) return formError(form, "Links should start with https://");
  formError(form, "");

  const fields = {
    name, tagline: $("st-tagline").value.trim(), about: $("st-about").value.trim(),
    contact_email: $("st-email").value.trim(), currency_symbol: $("st-sym").value.trim(),
    currency_code: code, paypal_me: $("st-paypal").value.trim(), links,
    catalog_mode: $("st-catalog").checked, catalog_show_prices: $("st-prices").checked,
    chat_enabled: $("st-chat").checked, chat_email_alerts: $("st-chat-email").checked,
    new_days: Math.max(0, Math.min(90, parseInt($("st-new-days").value, 10) || 0)),
  };
  const newFiles = [];
  if (st.logo) { fields.logo = "images/logo.png"; newFiles.push({ path: fields.logo, base64: st.logo.base64 }); }
  else if (st.removed.logo) fields.logo = "";
  if (st.icon) {
    fields.icon = "images/logo-icon.png";
    newFiles.push({ path: fields.icon, base64: st.icon.base64 });
    newFiles.push({ path: "images/favicon.png", base64: iconTile(st.icon.canvas, 64, 7, 13) });
    newFiles.push({ path: "images/app-icon-192.png", base64: iconTile(st.icon.canvas, 192, 30, 0) });
    newFiles.push({ path: "images/app-icon-512.png", base64: iconTile(st.icon.canvas, 512, 80, 0) });
  } else if (st.removed.icon) fields.icon = "";

  await saveWith(form, "Publishing…", async () => {
    const ok = await publish((data) => { Object.assign(data.store, fields); }, newFiles, "Update store settings (admin page)");
    if (ok) {
      store = { ...store, ...fields };
      $("brand").innerHTML = (store.icon ? `<img class="brand-icon" src="${esc(st.icon ? st.icon.dataUrl : siteUrl(store.icon))}" alt="">` : "") +
        `<span>${esc(store.name || "Shop")} · admin</span>`;
      toast("✓ Settings saved. The website updates in about a minute.");
      fillSettings();
    }
  });
});

$("st-form").addEventListener("reset", (e) => e.preventDefault());

// ===================================================================
// Install as a phone app
// ===================================================================
let installPrompt = null;
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  installPrompt = e;
  $("install-btn").hidden = false;
});
$("install-btn").addEventListener("click", async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  $("install-btn").hidden = true;
});
window.addEventListener("appinstalled", () => ($("install-btn").hidden = true));
if (IN_APP) {
  // Links to the shop, GitHub etc. open in the phone's browser
  document.querySelectorAll('a[href="index.html"]').forEach((a) => (a.href = SITE + "index.html"));
  document.querySelectorAll("a[target]").forEach((a) => a.removeAttribute("target"));
  document.body.classList.add("in-app");
} else if ("serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("admin-sw.js", { scope: "./admin" }).catch(() => {});
}

start();
