/* Light / dark mode. Loaded in <head> so the page never flashes the wrong colors.
   Follows the phone/computer setting until the visitor picks one with the 🌙/☀️ button. */
(function () {
  var KEY = "theme";
  var root = document.documentElement;
  var media = window.matchMedia ? matchMedia("(prefers-color-scheme: dark)") : null;

  function saved() {
    try { return localStorage.getItem(KEY); } catch (e) { return null; }
  }
  function system() {
    return media && media.matches ? "dark" : "light";
  }
  function apply(t) {
    root.setAttribute("data-theme", t);
    var b = document.querySelector(".theme-toggle");
    if (b) {
      var dark = t === "dark";
      b.textContent = dark ? "☀️" : "🌙";
      b.title = dark ? "Switch to light mode" : "Switch to dark mode";
      b.setAttribute("aria-label", b.title);
    }
  }

  apply(saved() || system());
  if (media && media.addEventListener) {
    media.addEventListener("change", function () { if (!saved()) apply(system()); });
  }

  // Black logos would vanish on a dark background: spot them and flip them to white in dark mode.
  document.addEventListener("load", function (e) {
    var img = e.target;
    if (!img || img.tagName !== "IMG" || !img.matches(".hero-logo, .brand-icon")) return;
    try {
      var c = document.createElement("canvas");
      c.width = c.height = 48;
      var ctx = c.getContext("2d");
      ctx.drawImage(img, 0, 0, 48, 48);
      var d = ctx.getImageData(0, 0, 48, 48).data, sum = 0, n = 0;
      for (var i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 128) continue;
        var r = d[i], g = d[i + 1], bl = d[i + 2];
        if (Math.max(r, g, bl) - Math.min(r, g, bl) > 60) { n = 0; break; }   // colorful logo: leave it alone
        sum += (0.299 * r + 0.587 * g + 0.114 * bl) / 255;
        n++;
      }
      img.classList.toggle("logo-ink", n > 0 && sum / n < 0.35);
    } catch (err) { /* couldn't read the picture: leave it as is */ }
  }, true);

  document.addEventListener("DOMContentLoaded", function () {
    var nav = document.querySelector(".site-header .nav");
    if (!nav) return;
    var b = document.createElement("button");
    b.type = "button";
    b.className = "theme-toggle";
    b.addEventListener("click", function () {
      var t = root.getAttribute("data-theme") === "dark" ? "light" : "dark";
      try { localStorage.setItem(KEY, t); } catch (e) {}
      apply(t);
    });
    nav.appendChild(b);
    apply(root.getAttribute("data-theme"));
  });
})();
