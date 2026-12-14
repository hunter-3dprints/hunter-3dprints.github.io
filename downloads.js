// Downloads page. Reads the same products.json as the shop.
// You normally never need to edit this file: use the Store Editor's Downloads tab instead.

(function () {
  const $ = (id) => document.getElementById(id);
  let store = {};
  let downloads = [];   // visible downloads
  let filter = "All";

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));

  function paragraphs(text) {
    return String(text || "").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)
      .map((p) => "<p>" + esc(p).replace(/\n/g, "<br>") + "</p>").join("");
  }

  // Only normal web links (adds https:// if it was left off)
  function safeUrl(u) {
    u = String(u || "").trim();
    if (!u) return "";
    if (!/^https?:\/\//i.test(u)) u = "https://" + u;
    return /^https?:\/\/[^\s"'<>]+$/i.test(u) ? u : "";
  }

  function niceSize(bytes) {
    const b = Number(bytes);
    if (!b) return "";
    if (b < 1024 * 1024) return Math.max(1, Math.round(b / 1024)) + " KB";
    return (b / 1024 / 1024).toFixed(b < 10 * 1024 * 1024 ? 1 : 0) + " MB";
  }

  function niceDate(iso) {
    const d = new Date(iso + "T12:00:00");
    return isNaN(d) ? "" : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  }

  // A friendly icon when there's no picture, based on the file type
  function iconFor(d) {
    const ext = String(d.file || "").split(".").pop().toLowerCase();
    if (["stl", "3mf", "obj", "step", "stp", "f3d", "blend", "scad"].includes(ext)) return "🧊";
    if (["streamdeckplugin", "streamdeckprofile"].includes(ext)) return "🎛️";
    if (["zip", "7z", "rar"].includes(ext)) return "🗜️";
    if (["exe", "msi"].includes(ext)) return "💿";
    if (["json", "ini", "cfg", "txt", "xml", "yaml", "yml"].includes(ext)) return "⚙️";
    if (["pdf"].includes(ext)) return "📄";
    return d.file ? "📦" : "🔗";
  }

  const anchor = (d) => "dl-" + (d.id || "");

  const TYPE_NAMES = { streamdeckplugin: "Stream Deck plugin", streamdeckprofile: "Stream Deck profile" };
  function fileType(d) {
    const ext = String(d.file || "").split(".").pop().toLowerCase();
    return TYPE_NAMES[ext] || ext.toUpperCase();
  }

  const SITES = {
    "drive.google.com": "Google Drive", "github.com": "GitHub", "printables.com": "Printables",
    "makerworld.com": "MakerWorld", "thingiverse.com": "Thingiverse", "dropbox.com": "Dropbox",
    "marketplace.elgato.com": "Elgato Marketplace", "thangs.com": "Thangs", "cults3d.com": "Cults3D",
  };
  function siteName(url) {
    try {
      const host = new URL(url).hostname.replace(/^www\./, "");
      return SITES[host] || host;
    } catch { return ""; }
  }

  // ---------- Filters (by category) ----------
  function renderFilters() {
    const cats = [...new Set(downloads.map((d) => d.category).filter(Boolean))];
    const chips = ["All", ...cats];
    if (downloads.some((d) => !d.category) && cats.length) chips.push("Other");
    $("dl-filters").hidden = chips.length <= 2;
    $("dl-filters").innerHTML = chips
      .map((c) => `<button class="chip${c === filter ? " active" : ""}" data-f="${esc(c)}">${esc(c)}</button>`)
      .join("");
  }

  // ---------- Cards ----------
  function card(d) {
    const url = d.file ? d.file : safeUrl(d.url);
    const meta = [
      d.version ? "v" + String(d.version).replace(/^v/i, "") : "",
      d.file ? [fileType(d), niceSize(d.size)].filter(Boolean).join(" · ") : "",
      d.updated ? "Updated " + niceDate(d.updated) : "",
    ].filter(Boolean);

    let button = "";
    if (url && d.file) {
      button = `<a class="btn btn-primary" href="${esc(url)}" download>⬇ Download</a>`;
    } else if (url) {
      const site = siteName(url);
      button = `<a class="btn btn-primary" href="${esc(url)}" target="_blank" rel="noopener">Get it${site ? " on " + esc(site) : ""} ↗</a>`;
    }

    return `
      <article class="dl-card" id="${esc(anchor(d))}">
        <div class="dl-img">${d.image
          ? `<img src="${esc(d.image)}" alt="" loading="lazy">`
          : `<span class="dl-icon" aria-hidden="true">${iconFor(d)}</span>`}</div>
        <div class="dl-body">
          ${d.category ? `<p class="dl-cat">${esc(d.category)}</p>` : ""}
          <h3>${esc(d.title || "Download")}</h3>
          <div class="desc">${paragraphs(d.description)}</div>
          ${meta.length ? `<p class="dl-meta">${meta.map(esc).join(" · ")}</p>` : ""}
          ${d.license ? `<p class="dl-meta">License: ${esc(d.license)}</p>` : ""}
          <div class="dl-actions">
            ${button}
            <button class="btn btn-outline dl-share" type="button" data-share="${esc(anchor(d))}">🔗 Copy link</button>
          </div>
        </div>
      </article>`;
  }

  function renderGrid() {
    const q = $("dl-search").value.trim().toLowerCase();
    const list = downloads.filter((d) => {
      if (filter === "Other" && d.category) return false;
      if (filter !== "All" && filter !== "Other" && d.category !== filter) return false;
      if (!q) return true;
      return [d.title, d.description, d.category, d.file].join(" ").toLowerCase().includes(q);
    });
    $("dl-grid").innerHTML = list.map(card).join("");
    $("dl-empty").hidden = list.length > 0;
    if (!list.length && downloads.length) $("dl-empty").textContent = "No downloads match your search.";
  }

  // Shared links like downloads.html#dl-my-plugin scroll to (and highlight) that download
  function showFromHash() {
    const id = decodeURIComponent(location.hash.slice(1));
    if (!id.startsWith("dl-")) return;
    let el = document.getElementById(id);
    if (!el && (filter !== "All" || $("dl-search").value)) {
      filter = "All";
      $("dl-search").value = "";
      renderFilters();
      renderGrid();
      el = document.getElementById(id);
    }
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.remove("flash");
    void el.offsetWidth;
    el.classList.add("flash");
  }

  // ---------- Events ----------
  $("dl-filters").addEventListener("click", (e) => {
    const b = e.target.closest(".chip");
    if (!b) return;
    filter = b.dataset.f;
    renderFilters();
    renderGrid();
  });
  $("dl-search").addEventListener("input", renderGrid);
  $("dl-grid").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-share]");
    if (!b) return;
    const link = location.origin + location.pathname + "#" + b.dataset.share;
    try {
      await navigator.clipboard.writeText(link);
      b.textContent = "✓ Link copied";
    } catch {
      prompt("Copy this link:", link);
    }
    setTimeout(() => (b.textContent = "🔗 Copy link"), 2000);
  });
  window.addEventListener("hashchange", showFromHash);

  // ---------- Load ----------
  fetch("products.json", { cache: "no-store" })
    .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then((data) => {
      store = data.store || {};
      downloads = (data.downloads || []).filter((d) => !d.hidden && (d.file || safeUrl(d.url)));
      const name = store.name || "3D Print Shop";
      document.title = "Downloads · " + name;
      $("brand").innerHTML = (store.icon ? `<img class="brand-icon" src="${esc(store.icon)}" alt="">` : "") +
        `<span>${esc(name)}</span>`;
      $("footer-text").textContent = "© " + new Date().getFullYear() + " " + name;
      if (store.catalog_mode) document.querySelector('.nav a[href="index.html#shop"]').textContent = "Catalog";
      $("nav-timelapses").hidden = !(data.timelapses || []).some((t) => !t.hidden && (t.video || t.youtube));
      if (downloads.length) {
        $("dl-count").textContent = downloads.length + (downloads.length === 1 ? " free download" : " free downloads") +
          ": models, plugins and setups.";
      }
      renderFilters();
      renderGrid();
      showFromHash();
    })
    .catch(() => {
      $("dl-empty").hidden = false;
      $("dl-empty").textContent = "Couldn't load the downloads. Please refresh the page.";
    });
})();
