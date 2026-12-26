// Timelapse gallery page. Reads the same products.json as the shop.
// You normally never need to edit this file: use the Store Editor's Timelapses tab instead.

(function () {
  const $ = (id) => document.getElementById(id);
  let store = {};
  let products = [];
  let videos = [];     // visible timelapses
  let filter = "All";

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));

  function paragraphs(text) {
    return String(text || "").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)
      .map((p) => "<p>" + esc(p).replace(/\n/g, "<br>") + "</p>").join("");
  }

  function youtubeId(url) {
    const m = String(url || "").match(/(?:youtu\.be\/|[?&]v=|\/(?:embed|shorts|live)\/)([\w-]{11})/);
    return m ? m[1] : "";
  }

  const itemFor = (t) => products.find((p) => t.product && p.id === t.product);

  // ---------- Filters (by the linked item's category) ----------
  function renderFilters() {
    const cats = [...new Set(videos.map((t) => itemFor(t)?.category).filter(Boolean))];
    const chips = ["All", ...cats];
    if (videos.some((t) => !itemFor(t)?.category) && cats.length) chips.push("Other");
    $("tl-filters").hidden = chips.length <= 2;
    $("tl-filters").innerHTML = chips
      .map((c) => `<button class="chip${c === filter ? " active" : ""}" data-f="${esc(c)}">${esc(c)}</button>`)
      .join("");
  }

  // ---------- Grid ----------
  function renderGrid() {
    const q = $("tl-search").value.trim().toLowerCase();
    const list = videos.filter((t) => {
      const item = itemFor(t);
      if (filter === "Other" && item?.category) return false;
      if (filter !== "All" && filter !== "Other" && item?.category !== filter) return false;
      if (!q) return true;
      return [t.title, t.description, item?.name, item?.category, item?.subcategory]
        .join(" ").toLowerCase().includes(q);
    });

    $("tl-grid").innerHTML = list.map((t) => {
      const i = videos.indexOf(t);
      const yt = youtubeId(t.youtube);
      const item = itemFor(t);
      const thumb = yt
        ? `<img src="https://img.youtube.com/vi/${yt}/hqdefault.jpg" alt="" loading="lazy">`
        : `<video src="${esc(t.video)}#t=0.5" preload="metadata" muted playsinline></video>`;
      return `
        <button class="card tl-card" data-tl="${i}">
          <div class="tl-thumb">${thumb}<span class="play"></span></div>
          <div class="card-body">
            <h3>${esc(t.title || "Timelapse")}</h3>
            ${item ? `<p class="tl-item">🛒 ${esc(item.name)}</p>` : ""}
            ${t.description ? `<p>${esc(t.description)}</p>` : ""}
          </div>
        </button>`;
    }).join("");

    $("tl-empty").hidden = list.length > 0;
    if (!list.length && videos.length) $("tl-empty").textContent = "No timelapses match your search.";
  }

  // ---------- Player ----------
  function openVideo(i) {
    const t = videos[i];
    if (!t) return;
    const yt = youtubeId(t.youtube);
    $("video-player").innerHTML = yt
      ? `<iframe src="https://www.youtube-nocookie.com/embed/${yt}?autoplay=1&rel=0" title="${esc(t.title)}"
           allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe>`
      : `<video src="${esc(t.video)}" controls autoplay playsinline></video>`;
    $("v-title").textContent = t.title || "Timelapse";
    $("v-desc").innerHTML = paragraphs(t.description);
    const item = itemFor(t);
    $("v-item").hidden = !item;
    if (item) {
      $("v-item").href = "index.html#item-" + encodeURIComponent(item.id);
      $("v-item").textContent = "See " + item.name + " in the shop";
    }
    $("video").showModal();
    history.replaceState(null, "", "#watch-" + (i + 1)); // shareable link to this video
  }

  function closeVideo() {
    $("video").close();
  }

  // Opens a video from a shared link like  timelapses.html#watch-2
  function openFromHash() {
    const m = location.hash.match(/^#watch-(\d+)$/);
    if (m && !$("video").open) openVideo(Number(m[1]) - 1);
  }

  // ---------- Events ----------
  $("tl-filters").addEventListener("click", (e) => {
    const b = e.target.closest(".chip");
    if (!b) return;
    filter = b.dataset.f;
    renderFilters();
    renderGrid();
  });
  $("tl-search").addEventListener("input", renderGrid);
  $("tl-grid").addEventListener("click", (e) => {
    const c = e.target.closest("[data-tl]");
    if (c) openVideo(Number(c.dataset.tl));
  });
  $("video-close").addEventListener("click", closeVideo);
  $("video").addEventListener("click", (e) => { if (e.target === $("video")) closeVideo(); });
  $("video").addEventListener("close", () => {
    $("video-player").innerHTML = ""; // stops playback
    history.replaceState(null, "", location.pathname);
  });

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
      products = (data.products || []).filter((p) => !p.hidden);
      videos = (data.timelapses || []).filter((t) => !t.hidden && (t.video || t.youtube));
      if (store.catalog_mode) document.querySelector('.nav a[href="index.html#shop"]').textContent = "Catalog";
      $("nav-downloads").hidden = !(data.downloads || []).some((d) => !d.hidden && (d.file || d.url));

      const name = store.name || "3D Print Shop";
      document.title = "Timelapses · " + name;
      $("brand").innerHTML = (store.icon ? `<img class="brand-icon" src="${esc(store.icon)}" alt="">` : "") +
        `<span>${esc(name)}</span>`;
      $("footer-text").textContent = "© " + new Date().getFullYear() + " " + name;
      if (videos.length) {
        $("tl-count").textContent = videos.length + (videos.length === 1 ? " timelapse" : " timelapses") +
          ". Watch the prints come to life, layer by layer.";
      }

      renderFilters();
      renderGrid();

      openFromHash();
      window.addEventListener("hashchange", openFromHash);
    })
    .catch(() => {
      $("tl-empty").hidden = false;
      $("tl-empty").innerHTML = location.protocol === "file:"
        ? "Videos can't load when the page is opened as a file.<br>Use the <b>Preview</b> button in the Store Editor instead."
        : "Couldn't load timelapses. Please refresh the page.";
    });
})();
