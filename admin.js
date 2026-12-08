// Shop admin page: manage orders (Firebase) and items (saved to GitHub).
// Only the shop owner can use it: orders are protected by the database rules,
// and items need a GitHub key that only the owner has.
// You normally never need to edit this file.

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[c]));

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
    const res = await fetch("products.json", { cache: "no-store" });
    store = (await res.json()).store || {};
  } catch {
    store = {};
  }
  $("brand").innerHTML = (store.icon ? `<img class="brand-icon" src="${esc(store.icon)}" alt="">` : "") +
    `<span>${esc(store.name || "Shop")} · admin</span>`;

  if (!ordersOn()) {
    // No owner account to check against: the GitHub key is what protects the Items page.
    $("loading").hidden = true;
    document.querySelector('[data-view="orders"]').hidden = true;
    $("sign-out").hidden = true;
    $("admin-nav").hidden = false;
    location.hash = "#items";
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
    $("admin-nav").hidden = !isOwner;
    if (u && !isOwner) $("no-email").textContent = u.email;
    if (!isOwner) {
      document.querySelectorAll(".view").forEach((v) => (v.hidden = true));
      return;
    }
    route();
    loadOrders();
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

// ----- simple page switching (#orders / #items) -----
function route() {
  if ($("admin-nav").hidden) return;
  let view = location.hash.replace("#", "") || (ordersOn() ? "orders" : "items");
  if (view !== "items" && view !== "orders") view = "orders";
  if (view === "orders" && !ordersOn()) view = "items";
  $("orders-view").hidden = view !== "orders";
  $("items-view").hidden = view !== "items";
  document.querySelectorAll("#admin-nav [data-view]").forEach((a) => a.classList.toggle("active", a.dataset.view === view));
  if (view === "items") openItems();
}
window.addEventListener("hashchange", route);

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
  const h = location.hostname;
  if (!h.endsWith(".github.io")) return "";
  const owner = h.split(".")[0];
  const first = location.pathname.split("/").filter(Boolean)[0];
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
  if (e.status === 403) return "The key isn't allowed to save. Make sure it has Contents: Read and write for this repository.";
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
  const connected = !!items.token;
  $("gh-connect").hidden = connected;
  $("items-list-wrap").hidden = !connected || items.editing !== null;
  $("item-form").hidden = !connected || items.editing === null;
  if (!connected) {
    $("gh-repo").value = items.repo || guessRepo();
    return;
  }
  if (!items.data) loadItems();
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
    const saved = JSON.stringify({ token: items.token, repo: items.repo });
    if ($("gh-remember").checked) localStorage.setItem(TOKEN_KEY, saved);
    else sessionStorage.setItem(TOKEN_KEY, saved);
    $("gh-token").value = "";
    openItems();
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
  openItems();
});

// Reads the newest products.json straight from GitHub (the website itself can be a minute behind)
async function fetchLatest() {
  const repo = await gh(`/repos/${items.repo}`);
  items.branch = repo.default_branch || "main";
  const ref = await gh(`/repos/${items.repo}/git/ref/heads/${encodeURIComponent(items.branch)}`);
  const head = ref.object.sha;
  const file = await gh(`/repos/${items.repo}/contents/products.json?ref=${head}`);
  return { head, data: JSON.parse(b64ToText(file.content)) };
}

async function loadItems(quiet = false) {
  if (!quiet) showMsg($("i-msg"), "Loading items from GitHub…");
  try {
    items.data = (await fetchLatest()).data;
    items.data.products = items.data.products || [];
    showMsg($("i-msg"), "");
  } catch (e) {
    showMsg($("i-msg"), ghError(e));
  }
  renderItems();
  if (openOrder) renderOrders();
}

function itemStatus(p) {
  if (p.hidden) return ["hidden", "Hidden"];
  if (p.coming_soon) return ["soon", "Coming soon"];
  if (p.in_stock === false) return ["out", "Sold out"];
  return p.featured ? ["featured", "★ Featured"] : ["ok", "For sale"];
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
          ${img ? `<img src="${esc(img)}" data-path="${esc(img)}" alt="" loading="lazy">` : `<span class="i-noimg">📦</span>`}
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
  const used = new Set();
  for (const p of data.products) {
    let id = p.id || slugify(p.name), base = id, n = 2;
    while (used.has(id)) id = `${base}-${n++}`;
    p.id = id;
    used.add(id);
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
}

function closeForm() {
  items.editing = null;
  openItems();
  renderItems();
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
      <img src="${esc(ph.dataUrl || ph.path)}" ${ph.path ? `data-path="${esc(ph.path)}"` : ""} alt="">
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
      data.products.push({ id: "", ...fields });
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

start();
