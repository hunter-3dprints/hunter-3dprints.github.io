// Lets the shop admin app install on a phone and open even with a bad connection.
// It always tries the internet first, so you never get an old version of the page.
// You normally never need to edit this file.
const CACHE = "shop-admin-v1";
const SHELL = ["admin.html", "admin.js", "admin.css", "style.css", "backend.js", "admin.webmanifest",
               "images/app-icon-192.png", "images/favicon.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL).catch(() => {})));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;  // GitHub, Firebase: never touched
  const name = url.pathname.split("/").pop() || "admin.html";
  if (!SHELL.includes(name) && !SHELL.includes("images/" + name)) return;
  e.respondWith(
    fetch(e.request).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
