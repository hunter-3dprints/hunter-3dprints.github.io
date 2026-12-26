// Loads products.json and builds the store page.
// You normally never need to edit this file: use the Store Editor instead.

(function () {
  const $ = (id) => document.getElementById(id);
  let store = {};
  let products = [];
  let timelapses = [];
  let activeCategory = "All";
  let activeSub = "All";
  let current = null; // product open in the popup
  let ordersOn = false; // true when accounts + online orders are switched on
  // Catalog mode: items are shown, but nothing can be bought (no cart, no Buy/PayPal buttons)
  const catalog = () => !!store.catalog_mode;
  const showPrices = () => !catalog() || store.catalog_show_prices !== false;
  let backend = null;   // backend.js module (Firebase)
  let user = null;      // signed-in customer

  function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));
  }

  function paragraphs(text) {
    return String(text || "")
      .split(/\n\s*\n/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => "<p>" + esc(p).replace(/\n/g, "<br>") + "</p>")
      .join("");
  }

  function money(n) {
    const v = Number(n);
    if (!isFinite(v)) return "";
    const sym = store.currency_symbol ?? "$";
    return sym + v.toFixed(2);
  }

  function placeholder() {
    return "data:image/svg+xml," + encodeURIComponent(
      "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 400 400'><rect width='400' height='400' fill='#f0ece6'/><text x='200' y='215' font-family='sans-serif' font-size='28' fill='#a39c92' text-anchor='middle'>No photo yet</text></svg>"
    );
  }

  // Can this item be bought right now? (not sold out and not "coming soon")
  function buyable(p) {
    return p.in_stock !== false && !p.coming_soon;
  }

  // Price text; coming-soon items without a price yet say "Price TBA"
  function priceText(p) {
    if (!showPrices()) return "";
    return p.coming_soon && !Number(p.price) ? "Price TBA" : money(p.price);
  }

  // "Original design" / "Community model by X" (with a link to the original page)
  function safeUrl(u) {
    u = String(u || "").trim();
    if (!u) return "";
    if (!/^https?:\/\//i.test(u)) u = "https://" + u;
    return /^https?:\/\/[^\s"'<>]+$/i.test(u) ? u : "";
  }

  function creditHtml(p) {
    if (p.model_source === "original") return "✏️ <b>Original design</b> — modeled by me";
    if (p.model_source !== "community") return "";
    const url = safeUrl(p.model_link);
    const who = p.designer ? " by " + esc(p.designer) : "";
    const link = url ? ` · <a href="${esc(url)}" target="_blank" rel="noopener">see the original</a>` : "";
    return "🌍 <b>Community model</b>" + who + " — free design, printed by me" + link;
  }

  // Commercial license link (Store settings). Only for your own designs: community models aren't yours to license.
  function licenseName() {
    return /^https?:\/\/([\w-]+\.)*patreon\.com(\/|$)/i.test(safeUrl(store.license_url)) ? " on Patreon" : "";
  }
  function licenseHtml(p) {
    const url = safeUrl(store.license_url);
    if (!url || p.model_source !== "original") return "";
    return `💼 Want to sell prints of this design? <a href="${esc(url)}" target="_blank" rel="noopener">Get a commercial license${licenseName()} ↗</a>`;
  }

  function firstImage(p) {
    return (p.images && p.images[0]) || placeholder();
  }

  // ---------- Store info ----------
  function renderStoreInfo() {
    const name = store.name || "3D Print Shop";
    document.title = name;
    $("brand").innerHTML = (store.icon ? `<img class="brand-icon" src="${esc(store.icon)}" alt="">` : "") +
      `<span>${esc(name)}</span>`;
    $("hero-title").textContent = name;
    if (store.logo) {
      $("hero-logo").src = store.logo;
      $("hero-logo").alt = name;
      $("logo-band").hidden = false; // big logo sits just above the About section
    }
    $("hero-tagline").textContent = store.tagline || "";
    if (catalog()) {
      $("nav-shop").textContent = "Catalog";
      $("hero-btn").textContent = "Browse the catalog";
    }
    $("about-text").innerHTML = paragraphs(store.about);
    $("footer-text").textContent = "© " + new Date().getFullYear() + " " + name;

    const email = store.contact_email;
    if (email) {
      $("contact-email").href = "mailto:" + email;
      $("contact-email").textContent = email;
    } else {
      $("contact-email").hidden = true;
    }

    const links = (store.links || []).filter((l) => l && l.url);
    const license = safeUrl(store.license_url);
    if (license) links.push({ label: "💼 Commercial license" + licenseName(), url: license });
    $("links").innerHTML = links
      .map((l) => `<a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label || l.url)}</a>`)
      .join("");
  }

  // ---------- Category chips ----------
  function renderFilters() {
    const cats = ["All", ...new Set(products.map((p) => p.category).filter(Boolean))];
    $("filters").hidden = cats.length <= 2;
    $("filters").innerHTML = cats
      .map((c) => `<button class="chip${c === activeCategory ? " active" : ""}" data-cat="${esc(c)}">${esc(c)}</button>`)
      .join("");

    // Subcategories of the chosen category (or of everything, if there's only one category)
    const pool = activeCategory === "All" && cats.length > 2 ? [] :
      products.filter((p) => activeCategory === "All" || p.category === activeCategory);
    const subs = [...new Set(pool.map((p) => p.subcategory).filter(Boolean))];
    $("subfilters").hidden = subs.length === 0;
    $("subfilters").innerHTML = ["All", ...subs]
      .map((s) => `<button class="chip${s === activeSub ? " active" : ""}" data-sub="${esc(s)}">${
        s === "All" ? "All " + esc(activeCategory === "All" ? "items" : activeCategory) : esc(s)}</button>`)
      .join("");
  }

  // ---------- Product grid ----------
  function renderGrid() {
    const q = $("search").value.trim().toLowerCase();
    const list = products.filter((p) => {
      if (activeCategory !== "All" && p.category !== activeCategory) return false;
      if (activeSub !== "All" && p.subcategory !== activeSub) return false;
      if (!q) return true;
      return [p.name, p.description, p.category, p.subcategory].join(" ").toLowerCase().includes(q);
    });

    $("grid").innerHTML = list.map((p) => {
      const i = products.indexOf(p);
      let badge = "";
      if (p.coming_soon) badge = `<span class="badge soon">Coming soon</span>`;
      else if (p.in_stock === false) badge = `<span class="badge">Sold out</span>`;
      else if (p.featured) badge = `<span class="badge featured">Featured</span>`;
      if (isNew(p) && !p.coming_soon) badge += `<span class="badge new">New</span>`;
      return `
        <button class="card${p.coming_soon ? " coming-soon" : p.in_stock === false ? " sold-out" : ""}" data-i="${i}">
          <div class="card-img">
            <img src="${esc(firstImage(p))}" alt="${esc(p.name)}" loading="lazy">
            ${badge}
          </div>
          <div class="card-body">
            <h3>${esc(p.name)}</h3>
            ${priceText(p) ? `<p class="price">${esc(priceText(p))}</p>` : ""}
            ${p.model_source === "original" ? `<p class="card-tag">Original design</p>` : ""}
          </div>
        </button>`;
    }).join("");

    $("empty").hidden = list.length > 0;
  }

  // ---------- Product popup ----------
  function showImage(src, idx) {
    $("m-img").src = src;
    [...$("m-thumbs").children].forEach((b, j) => b.classList.toggle("active", j === idx));
  }

  // "https://paypal.me/name", "@name" or "name"  ->  "name"
  function paypalMeUser() {
    return String(store.paypal_me || "").trim()
      .replace(/^https?:\/\//i, "").replace(/^(www\.)?paypal\.me\//i, "")
      .replace(/^@/, "").split(/[/?#]/)[0];
  }

  const PAYPAL_LOGO = "<b>Pay<span>Pal</span></b>";

  function emailOrderLink(p, option) {
    const subject = "Order: " + p.name + (option ? " (" + option + ")" : "");
    const body = "Hi! I'd like to order:\n\n" + p.name +
      (option ? "\nOption: " + option : "") +
      "\nPrice: " + money(p.price) +
      "\n\nMy name:\nShipping address:\n";
    return "mailto:" + store.contact_email +
      "?subject=" + encodeURIComponent(subject) +
      "&body=" + encodeURIComponent(body);
  }

  // Items added in the last few days (Store settings → "New" badge) get a New badge
  function isNew(p) {
    const days = store.new_days ?? 14;
    const added = Date.parse(p.added || "");
    return days > 0 && added > 0 && Date.now() - added < days * 86400000;
  }

  // The chat (chat.js) is on, so questions about an item can go there
  const chatAsk = () => !!(store.chat_enabled && store.accounts_enabled && store.firebase && store.firebase.apiKey);

  function updateBuyButton() {
    const p = current;
    const btn = $("m-buy");
    const note = $("m-note");
    const alt = $("m-alt");
    btn.classList.remove("disabled", "btn-paypal");
    btn.classList.add("btn-primary");
    note.textContent = "";
    alt.hidden = true;

    if (catalog()) {
      // Catalog: no buying, just a way to ask about the item (in the chat when it's on, else by email)
      btn.hidden = !(chatAsk() || store.contact_email);
      if (chatAsk()) {
        btn.textContent = "💬 Ask about this item";
        btn.href = "#chat";
        btn.target = "_self";
      } else if (store.contact_email) {
        btn.textContent = "✉ Ask about this item";
        btn.href = "mailto:" + store.contact_email + "?subject=" + encodeURIComponent("Question about: " + p.name);
        btn.target = "_self";
      }
      if (p.coming_soon) note.textContent = "Coming soon!";
      else if (p.in_stock === false) note.textContent = "Currently out of stock.";
      return;
    }
    btn.hidden = false;

    if (p.coming_soon) {
      btn.textContent = "Coming soon";
      btn.classList.add("disabled");
      btn.removeAttribute("href");
      note.textContent = "Not available yet — check back soon!" +
        (store.contact_email ? " Email me if you'd like to hear when it's ready." : "");
      return;
    }

    if (p.in_stock === false) {
      btn.textContent = "Sold out";
      btn.classList.add("disabled");
      btn.removeAttribute("href");
      if (store.contact_email) note.textContent = "Email me if you'd like one made.";
      return;
    }

    if (ordersOn) {
      btn.textContent = "Add to cart — " + money(p.price);
      btn.href = "#";
      btn.target = "_self";
      note.textContent = "Nothing is charged until your order is approved.";
      return;
    }

    const option = $("m-options-wrap").hidden ? "" : $("m-options").value;
    const ppUser = paypalMeUser();
    const usePayPalStyle = () => { btn.classList.remove("btn-primary"); btn.classList.add("btn-paypal"); };

    if (p.buy_link) {
      // A checkout link made for this item (PayPal payment link, Stripe, Etsy…)
      btn.href = /^https?:\/\//i.test(p.buy_link) ? p.buy_link : "https://" + p.buy_link;
      btn.target = "_blank";
      if (/paypal\./i.test(p.buy_link)) {
        usePayPalStyle();
        btn.innerHTML = "Buy with " + PAYPAL_LOGO + " — " + esc(money(p.price));
      } else {
        btn.textContent = "Buy now — " + money(p.price);
      }
      if (option) note.textContent = "Mention \"" + option + "\" at checkout.";
    } else if (ppUser) {
      // PayPal.me with the price filled in
      const code = (store.currency_code || "USD").trim().toUpperCase();
      const amount = Number(p.price || 0).toFixed(2);
      btn.href = "https://paypal.me/" + encodeURIComponent(ppUser) + "/" + amount + code;
      btn.target = "_blank";
      usePayPalStyle();
      btn.innerHTML = "Pay " + esc(money(p.price)) + " with " + PAYPAL_LOGO;
      note.textContent = "In PayPal, add a note saying: " + p.name + (option ? " (" + option + ")" : "") +
        ". Your order ships to the address on your PayPal account.";
    } else if (store.contact_email) {
      btn.textContent = "Order by email";
      btn.href = emailOrderLink(p, option);
      btn.target = "_self";
      note.textContent = "Opens your email app with the order filled in.";
    } else {
      btn.textContent = "Not available online";
      btn.classList.add("disabled");
      btn.removeAttribute("href");
    }

    // Offer email as a backup whenever the main button is a payment link
    if ((p.buy_link || ppUser) && store.contact_email) {
      alt.href = emailOrderLink(p, option);
      alt.hidden = false;
    }
  }

  function openProduct(i) {
    const p = products[i];
    if (!p) return;
    current = p;

    const imgs = p.images && p.images.length ? p.images : [placeholder()];
    $("m-img").alt = p.name;
    $("m-thumbs").innerHTML = imgs.length > 1
      ? imgs.map((src, j) => `<button data-j="${j}" aria-label="Photo ${j + 1}"><img src="${esc(src)}" alt=""></button>`).join("")
      : "";
    showImage(imgs[0], 0);

    $("m-category").textContent = [p.category, p.subcategory].filter(Boolean).join(" › ");
    $("m-name").textContent = p.name;
    $("m-price").textContent = priceText(p);
    $("m-price").hidden = !priceText(p);
    const credit = creditHtml(p);
    $("m-credit").innerHTML = credit;
    $("m-credit").hidden = !credit;
    const license = licenseHtml(p);
    $("m-license").innerHTML = license;
    $("m-license").hidden = !license;
    $("m-desc").innerHTML = paragraphs(p.description);

    const opts = (p.options || []).filter(Boolean);
    $("m-options-wrap").hidden = opts.length === 0;
    $("m-options-wrap").querySelector("span").textContent = p.options_label || "Option";
    $("m-options").innerHTML = opts.map((o) => `<option>${esc(o)}</option>`).join("");
    if (catalog()) {
      // Nothing to choose when you can't buy: list the choices as text instead
      $("m-options-wrap").hidden = true;
      $("m-options-text").hidden = opts.length === 0;
      $("m-options-text").innerHTML = `<b>${esc(p.options_label || "Options")}:</b> ${opts.map(esc).join(", ")}`;
    } else {
      $("m-options-text").hidden = true;
    }

    updateBuyButton();
    $("m-watch").hidden = !timelapses.some((t) => t.product && t.product === p.id);
    $("modal").showModal();
    history.replaceState(null, "", "#item-" + encodeURIComponent(p.id || i));
  }

  // Lets the chat's "New items" list open an item on this page. Returns false if there's no such item.
  window.shopOpenItem = (id) => {
    const i = products.findIndex((p, k) => String(p.id || k) === String(id));
    if (i < 0) return false;
    openProduct(i);
    return true;
  };

  function closeProduct() {
    $("modal").close();
  }

  // ---------- Timelapses ----------
  function youtubeId(url) {
    const m = String(url || "").match(/(?:youtu\.be\/|[?&]v=|\/(?:embed|shorts|live)\/)([\w-]{11})/);
    return m ? m[1] : "";
  }

  function renderTimelapses() {
    const show = timelapses.length > 0;
    $("timelapses").hidden = !show;
    $("nav-timelapses").hidden = !show;
    $("tl-all").textContent = "See all " + timelapses.length + (timelapses.length === 1 ? " timelapse →" : " timelapses →");
    $("tl-grid").innerHTML = timelapses.slice(0, 3).map((t, i) => {
      const yt = youtubeId(t.youtube);
      const thumb = yt
        ? `<img src="https://img.youtube.com/vi/${yt}/hqdefault.jpg" alt="" loading="lazy">`
        : `<video src="${esc(t.video)}#t=0.5" preload="metadata" muted playsinline></video>`;
      return `
        <button class="card tl-card" data-tl="${i}">
          <div class="tl-thumb">${thumb}<span class="play"></span></div>
          <div class="card-body">
            <h3>${esc(t.title || "Timelapse")}</h3>
            ${t.description ? `<p>${esc(t.description)}</p>` : ""}
          </div>
        </button>`;
    }).join("");
  }

  let videoItem = null; // product linked to the open video

  function openVideo(i) {
    const t = timelapses[i];
    if (!t) return;
    const yt = youtubeId(t.youtube);
    $("video-player").innerHTML = yt
      ? `<iframe src="https://www.youtube-nocookie.com/embed/${yt}?autoplay=1&rel=0" title="${esc(t.title)}"
           allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe>`
      : `<video src="${esc(t.video)}" controls autoplay playsinline></video>`;
    $("v-title").textContent = t.title || "Timelapse";
    $("v-desc").innerHTML = paragraphs(t.description);
    videoItem = products.findIndex((p) => t.product && p.id === t.product);
    $("v-item").hidden = videoItem < 0;
    if ($("modal").open) $("modal").close();
    $("video").showModal();
  }

  function closeVideo() {
    $("video").close();
  }

  $("tl-grid").addEventListener("click", (e) => {
    const c = e.target.closest("[data-tl]");
    if (c) openVideo(Number(c.dataset.tl));
  });
  $("video-close").addEventListener("click", closeVideo);
  $("video").addEventListener("click", (e) => { if (e.target === $("video")) closeVideo(); });
  $("video").addEventListener("close", () => { $("video-player").innerHTML = ""; }); // stops playback
  $("v-item").addEventListener("click", () => { closeVideo(); openProduct(videoItem); });
  $("m-watch").addEventListener("click", () => {
    const i = timelapses.findIndex((t) => current && t.product === current.id);
    if (i >= 0) openVideo(i);
  });

  // ---------- Cart (online orders) ----------
  const CART_KEY = "cart";

  function getCart() {
    try { return JSON.parse(localStorage.getItem(CART_KEY)) || []; } catch { return []; }
  }

  function setCart(cart) {
    localStorage.setItem(CART_KEY, JSON.stringify(cart));
    renderCartCount();
  }

  // Cart lines joined with the current product info (drops items no longer for sale)
  function cartLines() {
    return getCart().map((line) => {
      const p = products.find((x) => x.id === line.id);
      return p && buyable(p) ? { ...line, p } : null;
    }).filter(Boolean);
  }

  function cartSubtotal(lines) {
    return lines.reduce((sum, l) => sum + Number(l.p.price || 0) * l.qty, 0);
  }

  function renderCartCount() {
    $("cart-count").textContent = getCart().reduce((n, l) => n + l.qty, 0);
  }

  function addToCart() {
    const p = current;
    const option = $("m-options-wrap").hidden ? "" : $("m-options").value;
    const cart = getCart();
    const found = cart.find((l) => l.id === p.id && l.option === option);
    if (found) found.qty += 1;
    else cart.push({ id: p.id, option, qty: 1 });
    setCart(cart);
    closeProduct();
    openCart();
  }

  function showCartView(which) {
    for (const v of ["cart-view", "checkout-view", "done-view"]) $(v).hidden = v !== which;
  }

  function renderCart() {
    const lines = cartLines();
    $("cart-items").innerHTML = lines.map((l, k) => `
      <div class="cart-line">
        <img src="${esc(firstImage(l.p))}" alt="">
        <div>
          <div><b>${esc(l.p.name)}</b></div>
          <div class="meta">${l.option ? esc(l.option) + " · " : ""}${money(l.p.price)} each</div>
          <button class="link-btn" data-remove="${k}">Remove</button>
        </div>
        <div class="qty">
          <button data-dec="${k}" aria-label="One less">−</button>
          <span>${l.qty}</span>
          <button data-inc="${k}" aria-label="One more">+</button>
        </div>
      </div>`).join("");
    $("cart-empty").hidden = lines.length > 0;
    $("cart-footer").hidden = lines.length === 0;
    $("cart-subtotal").textContent = money(cartSubtotal(lines));
  }

  function openCart() {
    renderCart();
    showCartView("cart-view");
    if (!$("cart").open) $("cart").showModal();
  }

  async function openCheckout() {
    if (!user) {
      location.href = "account.html?next=checkout";
      return;
    }
    $("checkout-who").textContent = "Signed in as " + user.email;
    $("co-subtotal").textContent = money(cartSubtotal(cartLines()));
    $("co-error").hidden = true;
    showCartView("checkout-view");
    if (!$("cart").open) $("cart").showModal();
    try {
      const prof = await backend.getProfile();
      if (!$("co-name").value) $("co-name").value = prof.name || "";
      if (!$("co-address").value) $("co-address").value = prof.address || "";
    } catch { /* profile is optional */ }
  }

  async function submitOrder(e) {
    e.preventDefault();
    const lines = cartLines();
    if (!lines.length) return openCart();
    const btn = $("co-submit");
    btn.disabled = true;
    btn.textContent = "Sending…";
    $("co-error").hidden = true;
    try {
      const name = $("co-name").value.trim();
      const address = $("co-address").value.trim();
      const id = await backend.createOrder({
        name,
        address,
        notes: $("co-notes").value.trim(),
        items: lines.map((l) => ({
          id: l.p.id, name: l.p.name, option: l.option || "",
          price: Number(l.p.price || 0), qty: l.qty,
        })),
        subtotal: Math.round(cartSubtotal(lines) * 100) / 100,
        currency_code: (store.currency_code || "USD").toUpperCase(),
        currency_symbol: store.currency_symbol ?? "$",
      });
      backend.saveProfile({ name, address }).catch(() => {});
      setCart([]);
      $("co-notes").value = "";
      $("done-code").textContent = "#" + id.slice(0, 6).toUpperCase();
      showCartView("done-view");
    } catch (err) {
      $("co-error").textContent = backend.friendlyError(err);
      $("co-error").hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = "Send order request";
    }
  }

  async function enableOrders() {
    try {
      backend = await import("./backend.js");
      backend.init(store.firebase);
    } catch (err) {
      console.error("Online orders unavailable:", err);
      return; // fall back to PayPal / email buttons
    }
    $("nav-account").hidden = false;           // accounts work in catalog mode too (for messages)
    if (catalog()) return;                      // ...but there's no cart
    ordersOn = true;
    $("cart-btn").hidden = false;
    renderCartCount();
    backend.onUser((u) => {
      user = u;
      if (!document.querySelector("#nav-account .nav-badge")) $("nav-account").textContent = u ? "My account" : "Sign in";
      if (location.hash === "#checkout" && u) {
        history.replaceState(null, "", location.pathname);
        openCheckout();
      }
    });
  }

  $("cart-btn").addEventListener("click", openCart);
  $("cart-close").addEventListener("click", () => $("cart").close());
  $("cart").addEventListener("click", (e) => { if (e.target === $("cart")) $("cart").close(); });
  $("cart-checkout").addEventListener("click", openCheckout);
  $("co-back").addEventListener("click", (e) => { e.preventDefault(); openCart(); });
  $("checkout-view").addEventListener("submit", submitOrder);
  $("cart-items").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const lines = cartLines();
    const cart = lines.map(({ id, option, qty }) => ({ id, option, qty }));
    const k = Number(b.dataset.inc ?? b.dataset.dec ?? b.dataset.remove);
    if (b.dataset.inc !== undefined) cart[k].qty += 1;
    else if (b.dataset.dec !== undefined) cart[k].qty -= 1;
    else cart[k].qty = 0;
    setCart(cart.filter((l) => l.qty > 0));
    renderCart();
  });
  $("m-buy").addEventListener("click", (e) => {
    if (catalog() && chatAsk() && current) {
      e.preventDefault();
      const p = current;
      const url = location.origin + location.pathname + "#item-" + encodeURIComponent(p.id || products.indexOf(p));
      closeProduct();                          // the chat can't show on top of the item window
      if (!window.shopChat || !window.shopChat.askAbout({ name: p.name, url })) {
        if (store.contact_email) location.href = "mailto:" + store.contact_email + "?subject=" + encodeURIComponent("Question about: " + p.name);
      }
      return;
    }
    if (!ordersOn) return;
    e.preventDefault();
    if (current && buyable(current)) addToCart();
  });

  // ---------- Events ----------
  $("filters").addEventListener("click", (e) => {
    const b = e.target.closest(".chip");
    if (!b) return;
    activeCategory = b.dataset.cat;
    activeSub = "All";
    renderFilters();
    renderGrid();
  });
  $("subfilters").addEventListener("click", (e) => {
    const b = e.target.closest(".chip");
    if (!b) return;
    activeSub = b.dataset.sub;
    renderFilters();
    renderGrid();
  });
  $("search").addEventListener("input", renderGrid);
  $("grid").addEventListener("click", (e) => {
    const c = e.target.closest(".card");
    if (c) openProduct(Number(c.dataset.i));
  });
  $("m-thumbs").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const j = Number(b.dataset.j);
    showImage(current.images[j], j);
  });
  $("m-options").addEventListener("change", updateBuyButton);
  $("modal-close").addEventListener("click", closeProduct);
  $("modal").addEventListener("click", (e) => { if (e.target === $("modal")) closeProduct(); });
  $("modal").addEventListener("close", () => {
    if (location.hash.startsWith("#item-")) history.replaceState(null, "", location.pathname);
  });

  // ---------- Load data ----------
  fetch("products.json", { cache: "no-store" })
    .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then((data) => {
      store = data.store || {};
      // Patreon tab: shows when the Commercial license link (Store settings) goes to Patreon
      const patreon = String(store.license_url || "").trim().replace(/^(?!https?:)/i, "https://");
      if (/^https?:\/\/([\w-]+\.)*patreon\.com(\/|$)/i.test(patreon)) {
        $("nav-patreon").href = patreon;
        $("nav-patreon").hidden = false;
      }
      products = (data.products || []).filter((p) => !p.hidden);
      timelapses = (data.timelapses || []).filter((t) => !t.hidden && (t.video || t.youtube));
      $("nav-downloads").hidden = !(data.downloads || []).some((d) => !d.hidden && (d.file || d.url));
      renderStoreInfo();
      renderFilters();
      renderGrid();
      renderTimelapses();
      if (store.accounts_enabled && store.firebase && store.firebase.apiKey) enableOrders();

      // Open a product directly from a shared link like  yoursite/#item-dragon
      const m = location.hash.match(/^#item-(.+)$/);
      if (m) {
        const id = decodeURIComponent(m[1]);
        const i = products.findIndex((p, k) => String(p.id || k) === id);
        if (i >= 0) openProduct(i);
      }
    })
    .catch(() => {
      $("grid").innerHTML = "";
      $("empty").hidden = false;
      $("empty").innerHTML = location.protocol === "file:"
        ? "Products can't load when the page is opened as a file.<br>Use the <b>Preview</b> button in the Store Editor instead."
        : "Couldn't load products. Please refresh the page.";
    });
})();
