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

  // Light formatting for descriptions: ## headings, **bold**, *italic*, `code`,
  // - bullet lists, 1. numbered lists and [links](https://...). Everything is escaped first.
  function inline(t) {
    return esc(t)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[^*\w])\*(?!\s)(.+?)\*(?!\w)/g, "$1<em>$2</em>")
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label, url) => {
        const u = safeUrl(url.replace(/&amp;/g, "&"));
        return u ? `<a href="${esc(u)}" target="_blank" rel="noopener">${label}</a>` : label;
      });
  }
  function markdown(text) {
    const out = [];
    let para = [], list = null;
    const flushPara = () => { if (para.length) out.push("<p>" + para.map(inline).join("<br>") + "</p>"); para = []; };
    const flushList = () => { if (list) out.push(`<${list.tag}>` + list.items.map((i) => "<li>" + inline(i) + "</li>").join("") + `</${list.tag}>`); list = null; };
    for (const raw of String(text || "").replace(/\r/g, "").split("\n")) {
      const line = raw.trim();
      let m;
      if (!line) { flushPara(); flushList(); continue; }
      if ((m = line.match(/^(#{1,4})\s+(.*)$/))) {
        flushPara(); flushList();
        const lvl = Math.min(m[1].length + 1, 4);
        out.push(`<h${lvl}>${inline(m[2])}</h${lvl}>`);
      } else if ((m = line.match(/^[-*•]\s+(.*)$/)) || (m = line.match(/^\d+[.)]\s+(.*)$/))) {
        flushPara();
        const tag = /^\d/.test(line) ? "ol" : "ul";
        if (!list || list.tag !== tag) { flushList(); list = { tag, items: [] }; }
        list.items.push(m[1]);
      } else if (list && /^\s{2,}/.test(raw)) {
        list.items[list.items.length - 1] += " " + line;
      } else {
        flushList();
        para.push(line);
      }
    }
    flushPara(); flushList();
    return out.join("");
  }

  // Plain-text start of the description for the cards (formatting marks removed)
  function summary(text, max = 170) {
    const plain = String(text || "")
      .replace(/^#{1,4}\s+.*$/gm, "")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/[*`#]/g, "")
      .replace(/^\s*[-•]\s+/gm, "")
      .replace(/\s+/g, " ").trim();
    if (plain.length <= max) return plain;
    return plain.slice(0, max).replace(/\s+\S*$/, "") + "…";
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
  const pageUrl = (d) => "downloads.html?d=" + encodeURIComponent(d.id || "");

  function getButton(d) {
    const url = d.file ? d.file : safeUrl(d.url);
    if (url && d.file) return `<a class="btn btn-primary" href="${esc(url)}" download>⬇ Download</a>`;
    if (url) {
      const site = siteName(url);
      return `<a class="btn btn-primary" href="${esc(url)}" target="_blank" rel="noopener">Get it${site ? " on " + esc(site) : ""} ↗</a>`;
    }
    return "";
  }

  function metaLine(d) {
    return [
      d.version ? "v" + String(d.version).replace(/^v/i, "") : "",
      d.file ? [fileType(d), niceSize(d.size)].filter(Boolean).join(" · ") : "",
      d.updated ? "Updated " + niceDate(d.updated) : "",
    ].filter(Boolean);
  }

  // A download's pictures. Older downloads have just one, in "image".
  function pics(d) {
    const list = (Array.isArray(d.images) ? d.images : []).filter(Boolean);
    return list.length ? list : (d.image ? [d.image] : []);
  }

  function card(d) {
    const meta = metaLine(d);
    const cover = pics(d)[0];
    const page = esc(pageUrl(d));
    return `
      <article class="dl-card clickable" id="${esc(anchor(d))}" data-page="${page}">
        <a class="dl-img" href="${page}" tabindex="-1" aria-hidden="true">${cover
          ? `<img src="${esc(cover)}" alt="" loading="lazy">${pics(d).length > 1 ? `<span class="dl-count">📷 ${pics(d).length}</span>` : ""}`
          : `<span class="dl-icon">${iconFor(d)}</span>`}</a>
        <div class="dl-body">
          ${d.category ? `<p class="dl-cat">${esc(d.category)}</p>` : ""}
          <h3><a href="${page}">${esc(d.title || "Download")}</a></h3>
          <p class="desc">${esc(summary(d.description))}</p>
          ${meta.length ? `<p class="dl-meta">${meta.map(esc).join(" · ")}</p>` : ""}
          <div class="dl-actions">
            <a class="btn btn-outline" href="${page}">More info</a>
            ${getButton(d)}
          </div>
        </div>
      </article>`;
  }

  // ---------- One download's own page (downloads.html?d=<id>) ----------
  function renderPage(d) {
    document.title = (d.title || "Download") + " · " + (store.name || "Downloads");
    const desc = document.querySelector('meta[name="description"]');
    if (desc) desc.content = summary(d.description, 155);
    $("dl-list-view").hidden = true;
    $("dl-page").hidden = false;
    const imgs = pics(d);
    $("dl-page").innerHTML = `
      <a class="dl-back" href="downloads.html">← All downloads</a>
      <div class="dl-page-grid">
        <div class="dl-page-pics">
          <div class="dl-page-img">${imgs.length
            ? `<a id="dl-main-link" href="${esc(imgs[0])}" target="_blank" rel="noopener"><img id="dl-main-img" src="${esc(imgs[0])}" alt="${esc(d.title || "")}"></a>`
            : `<span class="dl-icon" aria-hidden="true">${iconFor(d)}</span>`}</div>
          ${imgs.length > 1 ? `<div class="thumbs dl-thumbs">${imgs.map((src, i) =>
            `<button type="button" data-pic="${i}" class="${i ? "" : "active"}" aria-label="Picture ${i + 1} of ${imgs.length}">
               <img src="${esc(src)}" alt="" loading="lazy"></button>`).join("")}</div>` : ""}
        </div>
        <div class="dl-page-info">
          ${d.category ? `<p class="dl-cat">${esc(d.category)}</p>` : ""}
          <h1>${esc(d.title || "Download")}</h1>
          <ul class="dl-facts">
            ${d.version ? `<li><span>Version</span>${esc(String(d.version).replace(/^v/i, ""))}</li>` : ""}
            ${d.file ? `<li><span>File</span>${esc([fileType(d), niceSize(d.size)].filter(Boolean).join(" · "))}</li>` : ""}
            ${d.updated ? `<li><span>Updated</span>${esc(niceDate(d.updated))}</li>` : ""}
            ${d.license ? `<li><span>License</span>${esc(d.license)}</li>` : ""}
            ${!d.file && safeUrl(d.url) ? `<li><span>Hosted on</span>${esc(siteName(safeUrl(d.url)))}</li>` : ""}
          </ul>
          <div class="dl-actions">
            ${getButton(d)}
            <button class="btn btn-outline dl-share" type="button" data-share>🔗 Copy link</button>
          </div>
        </div>
      </div>
      ${d.description ? `<div class="dl-text">${markdown(d.description)}</div>` : ""}
      ${getButton(d) && String(d.description || "").length > 600 ? `<div class="dl-actions dl-bottom">${getButton(d)}</div>` : ""}`;
    window.scrollTo(0, 0);
  }

  function renderNotFound() {
    $("dl-list-view").hidden = true;
    $("dl-page").hidden = false;
    $("dl-page").innerHTML = `<a class="dl-back" href="downloads.html">← All downloads</a>
      <p class="empty">That download isn't available anymore.</p>`;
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
    const old = downloads.find((d) => anchor(d) === id);
    if (old) { location.replace(pageUrl(old)); return; }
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
  // The whole card opens the download's page (links and buttons inside keep working)
  $("dl-grid").addEventListener("click", (e) => {
    if (e.target.closest("a, button")) return;
    if (getSelection().toString()) return;
    const c = e.target.closest("[data-page]");
    if (c) location.href = c.dataset.page;
  });
  function pagePics() {
    const thumbs = [...document.querySelectorAll(".dl-thumbs img")].map((i) => i.getAttribute("src"));
    return thumbs.length ? thumbs : [$("dl-main-img").getAttribute("src")];
  }
  function showPic(i) {
    const list = pagePics();
    picIndex = (i + list.length) % list.length;
    $("dl-main-img").src = list[picIndex];
    $("dl-main-link").href = list[picIndex];
    document.querySelectorAll(".dl-thumbs button").forEach((b, n) => b.classList.toggle("active", n === picIndex));
  }
  let picIndex = 0;
  $("dl-page").addEventListener("click", (e) => {
    const t = e.target.closest("[data-pic]");
    if (!t) return;
    showPic(Number(t.dataset.pic));
  });

  // ---------- Picture viewer (click the big picture) ----------
  const viewer = document.createElement("div");
  viewer.className = "dl-viewer";
  viewer.hidden = true;
  viewer.setAttribute("role", "dialog");
  viewer.setAttribute("aria-modal", "true");
  viewer.setAttribute("aria-label", "Picture viewer");
  viewer.innerHTML = `
    <button type="button" class="dl-viewer-close" data-v="close" aria-label="Close">✕</button>
    <button type="button" class="dl-viewer-nav prev" data-v="prev" aria-label="Previous picture">‹</button>
    <img alt="">
    <button type="button" class="dl-viewer-nav next" data-v="next" aria-label="Next picture">›</button>
    <p class="dl-viewer-count"></p>`;
  document.body.appendChild(viewer);
  function viewerShow() {
    const list = pagePics();
    viewer.querySelector("img").src = list[picIndex];
    viewer.querySelector(".dl-viewer-count").textContent = list.length > 1 ? `${picIndex + 1} / ${list.length}` : "";
    viewer.querySelectorAll(".dl-viewer-nav").forEach((b) => (b.hidden = list.length < 2));
  }
  function openViewer() {
    viewerShow();
    viewer.hidden = false;
    document.body.style.overflow = "hidden";
    viewer.querySelector(".dl-viewer-close").focus();
  }
  function closeViewer() {
    if (viewer.hidden) return;
    viewer.hidden = true;
    document.body.style.overflow = "";
    const link = $("dl-main-link");
    if (link) link.focus();
  }
  function stepViewer(n) { showPic(picIndex + n); viewerShow(); }
  $("dl-page").addEventListener("click", (e) => {
    if (!e.target.closest("#dl-main-link")) return;
    e.preventDefault();
    openViewer();
  });
  viewer.addEventListener("click", (e) => {
    const b = e.target.closest("[data-v]");
    if (b && b.dataset.v === "prev") return stepViewer(-1);
    if (b && b.dataset.v === "next") return stepViewer(1);
    if (b || e.target === viewer) closeViewer();   // ✕ or the dark area around the picture
  });
  document.addEventListener("keydown", (e) => {
    if (viewer.hidden) return;
    if (e.key === "Escape") closeViewer();
    else if (e.key === "ArrowLeft") stepViewer(-1);
    else if (e.key === "ArrowRight") stepViewer(1);
  });
  // Phone swipe left/right
  let touchX = null;
  viewer.addEventListener("touchstart", (e) => { touchX = e.touches[0].clientX; }, { passive: true });
  viewer.addEventListener("touchend", (e) => {
    if (touchX === null) return;
    const dx = e.changedTouches[0].clientX - touchX;
    touchX = null;
    if (Math.abs(dx) > 50 && pagePics().length > 1) stepViewer(dx < 0 ? 1 : -1);
  });
  $("dl-page").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-share]");
    if (!b) return;
    const link = location.href.split("#")[0];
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
      // Patreon tab: shows when the Commercial license link (Store settings) goes to Patreon
      const patreon = String(store.license_url || "").trim().replace(/^(?!https?:)/i, "https://");
      if (/^https?:\/\/([\w-]+\.)*patreon\.com(\/|$)/i.test(patreon)) {
        $("nav-patreon").href = patreon;
        $("nav-patreon").hidden = false;
      }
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
      const wanted = new URLSearchParams(location.search).get("d");
      if (wanted !== null) {
        const d = downloads.find((x) => x.id === wanted);
        if (d) renderPage(d); else renderNotFound();
        return;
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
