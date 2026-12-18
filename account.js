// Customer account page: sign in / sign up, order history, payment after approval.
// You normally never need to edit this file.

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[c]));

const STATUS = {
  pending:   ["Waiting for approval", "I'll review your order soon. Nothing has been charged."],
  approved:  ["Approved — ready to pay", ""],
  paid:      ["Paid — being made", "Thanks! Your order is being printed."],
  shipped:   ["Shipped", "Your order is on its way."],
  declined:  ["Declined", ""],
  cancelled: ["Cancelled", ""],
};

let store = {};
let newItemsOn = false;   // "Tell me about new items" as saved
let backend;
let mode = "signin"; // signin | signup | reset
const next = new URLSearchParams(location.search).get("next");

function money(n, sym) {
  const v = Number(n);
  return isFinite(v) ? (sym ?? store.currency_symbol ?? "$") + v.toFixed(2) : "";
}

// Only allow normal web links as payment links
function safeUrl(u) {
  try {
    const url = new URL(u);
    return url.protocol === "https:" ? url.href : "";
  } catch { return ""; }
}

function showError(msg) {
  $("a-ok").hidden = true;
  $("a-error").textContent = msg;
  $("a-error").hidden = !msg;
}

function setMode(m) {
  mode = m;
  document.querySelectorAll(".tabs .chip").forEach((c) => c.classList.toggle("active", c.dataset.tab === m));
  $("name-field").hidden = m !== "signup";
  $("pw-field").hidden = m === "reset";
  $("a-password").required = m !== "reset";
  $("a-password").autocomplete = m === "signup" ? "new-password" : "current-password";
  $("a-submit").textContent = { signin: "Sign in", signup: "Create account", reset: "Send reset email" }[m];
  showError("");
}

async function onSubmit(e) {
  e.preventDefault();
  const email = $("a-email").value.trim();
  const pw = $("a-password").value;
  $("a-submit").disabled = true;
  showError("");
  try {
    if (mode === "signup") await backend.signUp(email, pw, $("a-name").value.trim());
    else if (mode === "signin") await backend.signIn(email, pw);
    else {
      await backend.resetPassword(email);
      $("a-ok").textContent = "If that email has an account, a reset link is on its way.";
      $("a-ok").hidden = false;
    }
  } catch (err) {
    showError(backend.friendlyError(err));
  } finally {
    $("a-submit").disabled = false;
  }
}

function orderHtml(o) {
  const sym = o.currency_symbol ?? store.currency_symbol;
  const [label, blurb] = STATUS[o.status] || [o.status, ""];
  const date = o.created ? o.created.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "just now";
  const items = (o.items || []).map((i) =>
    `<li>${i.qty} × ${esc(i.name)}${i.option ? " (" + esc(i.option) + ")" : ""} — ${money(i.price * i.qty, sym)}</li>`).join("");

  let extra = "";
  if (o.seller_message) extra += `<div class="seller-msg">${esc(o.seller_message)}</div>`;
  if (o.status === "approved") {
    const due = o.amount_due ?? o.subtotal;
    const link = safeUrl(o.pay_link);
    extra += `<p class="cart-total">Amount due: ${money(due, sym)}</p>`;
    extra += link
      ? `<a class="btn btn-paypal btn-block" href="${esc(link)}" target="_blank" rel="noopener">Pay ${money(due, sym)} with <b>Pay<span>Pal</span></b></a>
         <p class="note">Please add your order number <b>#${esc(o.id.slice(0, 6).toUpperCase())}</b> in the PayPal note.</p>`
      : `<p class="note">The seller will send you payment details by email.</p>`;
  } else if (blurb) {
    extra += `<p class="note">${blurb}</p>`;
  }
  if (o.status === "shipped" && o.tracking) extra += `<p class="note">Tracking: <b>${esc(o.tracking)}</b></p>`;
  if (o.status === "pending" || o.status === "approved") {
    extra += `<p class="note"><button class="link-btn" data-cancel="${esc(o.id)}">Cancel this order</button></p>`;
  }

  return `
    <div class="order">
      <div class="order-top">
        <div><b>Order #${esc(o.id.slice(0, 6).toUpperCase())}</b> <span class="note">· ${esc(date)}</span></div>
        <span class="pill ${esc(o.status)}">${esc(label)}</span>
      </div>
      <ul>${items}</ul>
      <div class="note">Subtotal: ${money(o.subtotal, sym)}</div>
      ${extra}
    </div>`;
}

async function loadOrders() {
  try {
    const list = await backend.myOrders();
    $("orders").innerHTML = list.map(orderHtml).join("");
    $("no-orders").hidden = list.length > 0;
  } catch (err) {
    $("orders").innerHTML = `<p class="error">${esc(backend.friendlyError(err))}</p>`;
  }
}

async function loadProfile() {
  try {
    const p = await backend.getProfile();
    $("p-name").value = p.name || "";
    $("p-new").checked = newItemsOn = !!p.new_items;
    $("p-address").value = p.address || "";
  } catch { /* ignore */ }
}

async function start() {
  try {
    const r = await fetch("products.json", { cache: "no-store" });
    store = (await r.json()).store || {};
  } catch { /* use defaults */ }
  const name = store.name || "3D Print Shop";
  $("brand").innerHTML = (store.icon ? `<img class="brand-icon" src="${esc(store.icon)}" alt="">` : "") +
    `<span>${esc(name)}</span>`;
  document.title = "My account · " + name;

  if (!(store.accounts_enabled && store.firebase && store.firebase.apiKey)) {
    $("loading").hidden = true;
    $("off").hidden = false;
    return;
  }

  backend = await import("./backend.js");
  backend.init(store.firebase);

  backend.onUser((u) => {
    $("loading").hidden = true;
    if (!u) {
      $("auth").hidden = false;
      $("me").hidden = true;
      return;
    }
    if (next === "checkout") {
      location.href = "index.html#checkout";
      return;
    }
    if (next === "chat") {
      location.href = (sessionStorage.getItem("chat-return") || "index.html") + "#chat";
      return;
    }
    $("auth").hidden = true;
    $("me").hidden = false;
    $("me-email").textContent = u.email;
    $("orders-wrap").hidden = !!store.catalog_mode;   // no ordering in catalog mode
    $("p-new-row").hidden = !store.chat_enabled;
    if (store.catalog_mode) {
      $("p-title").textContent = "Your details";
      $("p-note").textContent = "Your name is shown with your messages.";
      $("p-address-row").hidden = true;
    }
    if (!store.catalog_mode) loadOrders();
    loadProfile();
  });

  document.querySelector(".tabs").addEventListener("click", (e) => {
    const b = e.target.closest(".chip");
    if (b) setMode(b.dataset.tab);
  });
  $("forgot").addEventListener("click", (e) => { e.preventDefault(); setMode("reset"); });
  $("auth-form").addEventListener("submit", onSubmit);
  $("signout").addEventListener("click", () => backend.signOut());
  $("orders").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-cancel]");
    if (!b || !confirm("Cancel this order?")) return;
    try {
      await backend.cancelOrder(b.dataset.cancel);
      loadOrders();
    } catch (err) {
      alert(backend.friendlyError(err));
    }
  });
  $("profile").addEventListener("submit", async (e) => {
    e.preventDefault();
    const data = { name: $("p-name").value.trim(), address: $("p-address").value.trim() };
    if (store.chat_enabled) {
      data.new_items = $("p-new").checked;
      // start counting from now, so turning it on doesn't list every item that's already there
      if (data.new_items && !newItemsOn) data.new_items_seen = new Date().toISOString();
      newItemsOn = data.new_items;
    }
    await backend.saveProfile(data);
    $("p-saved").hidden = false;
    setTimeout(() => ($("p-saved").hidden = true), 2000);
  });

  if (next === "checkout") {
    setMode("signin");
    showError("");
    $("a-ok").textContent = "Sign in or create an account to finish your order.";
    $("a-ok").hidden = false;
  }
}

start();
