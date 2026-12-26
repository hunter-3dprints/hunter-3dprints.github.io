"""
Store Editor - add, edit and publish items for your 3D print store.

Double-click "Open Store Editor.bat" (or this file) to start it.
Everything is saved to products.json and the images/ folder next to this file.
"""

import json
import mimetypes
import os
import queue
import re
import shutil
import socket
import subprocess
import tempfile
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
import functools
import hashlib
import http.server
import tkinter as tk
from datetime import datetime
from tkinter import ttk, filedialog, messagebox, simpledialog

try:
    from PIL import Image, ImageTk, ImageOps  # optional: resizes photos + shows previews
    HAVE_PIL = True
except ImportError:
    HAVE_PIL = False

if getattr(sys, "frozen", False):          # running as Store Editor.exe
    SITE_DIR = os.path.dirname(os.path.abspath(sys.executable))
else:                                       # running as a .pyw script
    SITE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_FILE = os.path.join(SITE_DIR, "products.json")
IMAGE_DIR = os.path.join(SITE_DIR, "images")
MAX_PHOTO_SIZE = 1600  # pixels; bigger photos are shrunk so the site loads fast

NEW_PRODUCT = {
    "id": "",
    "name": "New item",
    "price": 0.0,
    "category": "",
    "subcategory": "",
    "description": "",
    "images": [],
    "options_label": "Color",
    "options": [],
    "buy_link": "",
    "model_source": "",
    "designer": "",
    "model_link": "",
    "in_stock": True,
    "coming_soon": False,
    "featured": False,
    "hidden": False,
}


def slugify(text):
    s = re.sub(r"[^a-z0-9]+", "-", str(text).lower()).strip("-")
    return s or "item"


def first_seen_dates():
    """{item id or name: when it first appeared in products.json}, from the git history."""
    out = {}
    ok, log = git("log", "--reverse", "--format=%H %aI", "--", "products.json", timeout=60)
    if not ok:
        return out
    for line in log.splitlines():
        try:
            rev, when = line.split()
            ok, text = git("show", f"{rev}:products.json", timeout=60)
            for p in json.loads(text).get("products", []) if ok else []:
                for key in (p.get("id"), p.get("name")):
                    if key and key not in out:
                        out[key] = when
        except (ValueError, json.JSONDecodeError):
            continue
    return out


def load_data():
    if not os.path.exists(DATA_FILE):
        return {"store": {"name": "My 3D Print Shop", "currency_symbol": "$", "links": []}, "products": []}
    with open(DATA_FILE, encoding="utf-8") as f:
        return fill_defaults(json.load(f))


def fill_defaults(data):
    data.setdefault("store", {})
    data.setdefault("products", [])
    data.setdefault("timelapses", [])
    data.setdefault("downloads", [])
    for p in data["products"]:
        for k, v in NEW_PRODUCT.items():
            p.setdefault(k, list(v) if isinstance(v, list) else v)
    return data


# ---------------------------------------------------------------------------
# Logos
# ---------------------------------------------------------------------------
def prepare_logo(src, dest, max_size):
    """Saves a logo as a PNG with a see-through background (white backgrounds are removed)."""
    im = ImageOps.exif_transpose(Image.open(src)).convert("RGBA")
    w, h = im.size
    corners = [im.getpixel(p) for p in ((0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1))]
    white_bg = all(a > 250 and min(r, g, b) > 235 for r, g, b, a in corners)
    if white_bg:
        px = list(im.getdata())
        grayscale = all(max(r, g, b) - min(r, g, b) < 24 for r, g, b, a in px[::max(1, len(px) // 5000)])
        if grayscale:
            # one-color logo: darkness becomes opacity, so edges stay smooth
            lum = im.convert("L")
            alpha = lum.point(lambda v: 255 - v)
            im = Image.new("RGBA", im.size, (0, 0, 0, 0))
            im.putalpha(alpha)
            im = Image.composite(Image.new("RGBA", im.size, (0, 0, 0, 255)), im, alpha)
        else:
            im.putdata([(r, g, b, 0) if min(r, g, b) > 240 else (r, g, b, a) for r, g, b, a in px])
    box = im.getbbox()
    if box:
        im = im.crop(box)
    im.thumbnail((max_size, max_size))
    im.save(dest, optimize=True)
    return im


def make_favicon(icon_img, dest):
    """Icon centered on a white rounded square, so it shows on light and dark browser tabs."""
    size, pad = 128, 14
    from PIL import ImageDraw
    bg = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ImageDraw.Draw(bg).rounded_rectangle((0, 0, size - 1, size - 1), 26, fill=(255, 255, 255, 255))
    ic = icon_img.copy()
    ic.thumbnail((size - 2 * pad, size - 2 * pad))
    bg.alpha_composite(ic, ((size - ic.width) // 2, (size - ic.height) // 2))
    bg.resize((64, 64), Image.LANCZOS).save(dest, optimize=True)
    # Home-screen icons for the admin page when it's installed as a phone app
    for size, pad in ((192, 30), (512, 80)):
        tile = Image.new("RGBA", (size, size), (255, 255, 255, 255))
        ic = icon_img.copy()
        ic.thumbnail((size - 2 * pad, size - 2 * pad), Image.LANCZOS)
        tile.alpha_composite(ic, ((size - ic.width) // 2, (size - ic.height) // 2))
        tile.convert("RGB").save(os.path.join(os.path.dirname(dest), f"app-icon-{size}.png"), optimize=True)


# ---------------------------------------------------------------------------
# Local preview server
# ---------------------------------------------------------------------------
_server_port = None


def start_preview_server():
    global _server_port
    if _server_port:
        return _server_port
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]

    class QuietHandler(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def end_headers(self):
            self.send_header("Cache-Control", "no-store")
            super().end_headers()

    handler = functools.partial(QuietHandler, directory=SITE_DIR)
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    _server_port = port
    return port


# ---------------------------------------------------------------------------
# Git helpers
# ---------------------------------------------------------------------------
def git(*args, timeout=300):
    """Run a git command in the site folder. Returns (ok, output)."""
    env = dict(os.environ, GIT_TERMINAL_PROMPT="0")
    flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    try:
        r = subprocess.run(
            ["git", *args], cwd=SITE_DIR, capture_output=True, text=True,
            encoding="utf-8", errors="replace",
            env=env, creationflags=flags, timeout=timeout,
        )
    except FileNotFoundError:
        return False, "Git is not installed. Get it from https://git-scm.com/download/win"
    except subprocess.TimeoutExpired:
        return False, f"Git took too long (over {timeout} seconds)."
    return r.returncode == 0, (r.stdout + r.stderr).strip()


# ---------------------------------------------------------------------------
# Staying in step with the admin page
# (items edited on the website's admin page are saved straight to GitHub)
# ---------------------------------------------------------------------------
def _json_at(ref):
    ok, txt = git("show", f"{ref}:products.json")
    if not ok:
        return None
    try:
        return json.loads(txt)
    except ValueError:
        return None


def _merge_fields(b, o, t):
    """One item/setting block changed in both places: keep each side's changed fields
    (where both changed the same field, this computer's version wins)."""
    b = b or {}
    m = dict(o)
    for f in set(o) | set(t):
        if o.get(f) == b.get(f):
            if f in t:
                m[f] = t[f]
            else:
                m.pop(f, None)
    return m


def _merge_list(base, ours, theirs, key):
    B = {key(p): p for p in base}
    O = {key(p): p for p in ours}
    T = {key(p): p for p in theirs}

    def pick(k):
        b, o, t = B.get(k), O.get(k), T.get(k)
        if o is not None and t is not None:
            if o == t or t == b or b is None:
                return o
            if o == b:
                return t
            return _merge_fields(b, o, t)              # both changed: combine field by field
        if o is not None:                         # gone on GitHub
            return None if (b is not None and o == b) else o
        if t is not None:                         # gone here
            return None if (b is not None and t == b) else t
        return None

    ours_order = list(O)
    if [k for k in ours_order if k in B] == [k for k in B if k in O]:   # order not changed here
        order = list(T) + [k for k in ours_order if k not in T]
    else:
        order = ours_order + [k for k in T if k not in O]
    out, seen = [], set()
    for k in order:
        if k in seen:
            continue
        seen.add(k)
        p = pick(k)
        if p is not None:
            out.append(p)
    return out


LIST_KEYS = {
    "products": lambda p: p.get("id") or slugify(p.get("name")),
    "downloads": lambda d: d.get("id") or slugify(d.get("title")),
    "timelapses": lambda t: t.get("video") or t.get("youtube") or t.get("title") or "",
}


def merge_store_data(base, ours, theirs):
    """Three-way merge of products.json: items, downloads and timelapses one by one (and field
    by field), store settings field by field.
    base = last version both sides had, ours = this computer, theirs = GitHub."""
    out = dict(ours)
    for k in set(base) | set(ours) | set(theirs):
        if k in LIST_KEYS:
            continue
        b, o, t = base.get(k), ours.get(k), theirs.get(k)
        if o == b:                                # not changed here -> take GitHub's
            if k in theirs:
                out[k] = t
            else:
                out.pop(k, None)
        elif t != b and isinstance(o, dict) and isinstance(t, dict):   # e.g. store settings
            out[k] = _merge_fields(b if isinstance(b, dict) else {}, o, t)
    for k, keyfn in LIST_KEYS.items():
        if k in base or k in ours or k in theirs:
            out[k] = _merge_list(base.get(k) or [], ours.get(k) or [], theirs.get(k) or [], keyfn)
    return out


_ASSET_LINK = re.compile(r'((?:src|href)=")([^"?#:]+\.(?:js|css))(?:\?v=[0-9a-f]*)?(")')


def stamp_asset_versions():
    """Adds ?v=<fingerprint> to each page's own script and style links, so visitors' browsers
    load the new copy right after a publish instead of a saved old one. The fingerprint only
    changes when that file changes. Returns how many pages were updated."""
    changed = 0
    for name in sorted(os.listdir(SITE_DIR)):
        if not name.lower().endswith(".html"):
            continue
        path = os.path.join(SITE_DIR, name)
        try:
            with open(path, encoding="utf-8", newline="") as f:
                html = f.read()
        except (OSError, UnicodeDecodeError):
            continue

        def stamp(m):
            target = os.path.join(SITE_DIR, *m.group(2).split("/"))
            try:
                with open(target, "rb") as f:
                    fp = hashlib.sha1(f.read()).hexdigest()[:8]
            except OSError:
                return m.group(0)          # not one of our files: leave it alone
            return f"{m.group(1)}{m.group(2)}?v={fp}{m.group(3)}"

        new = _ASSET_LINK.sub(stamp, html)
        if new != html:
            with open(path, "w", encoding="utf-8", newline="") as f:
                f.write(new)
            changed += 1
    return changed


def sync_with_github(log=lambda s: None):
    """Brings in changes published from somewhere else (the admin page) and combines them
    with the changes on this computer. Returns (changed, problem_message)."""
    if not os.path.isdir(os.path.join(SITE_DIR, ".git")) or not git("remote", "get-url", "origin")[0]:
        return False, ""
    ok, out = git("fetch", "origin", "main", timeout=40)
    if not ok:
        if "couldn't find remote ref" in out.lower():
            return False, ""          # nothing published yet
        return False, "Couldn't check GitHub for new changes (offline?)."
    if git("merge-base", "--is-ancestor", "origin/main", "HEAD")[0]:
        return False, ""              # nothing new on GitHub

    log("Getting changes made on the admin page…")
    git("add", "-A")
    if git("status", "--porcelain")[1].strip():
        git("commit", "-m", "Store update " + datetime.now().strftime("%Y-%m-%d %H:%M"))
    ok, base_sha = git("merge-base", "HEAD", "origin/main")
    if not ok:
        # First publish onto a repository that was made on github.com (e.g. with a README)
        ok, out = git("merge", "--no-edit", "--allow-unrelated-histories", "-X", "ours", "origin/main")
        return ok, "" if ok else "Couldn't combine with GitHub:\n" + out
    base, ours, theirs = _json_at(base_sha.strip()), _json_at("HEAD"), _json_at("origin/main")
    ok, out = git("merge", "--no-edit", "-X", "ours", "origin/main")
    if not ok:
        git("merge", "--abort")
        return False, "Couldn't combine with GitHub:\n" + out
    if base is not None and ours is not None and theirs is not None:
        merged = merge_store_data(base, ours, theirs)
        if merged != _json_at("HEAD"):
            with open(DATA_FILE, "w", encoding="utf-8") as f:
                json.dump(merged, f, indent=2, ensure_ascii=False)
                f.write("\n")
            git("add", "products.json")
            git("commit", "-m", "Combine item changes from the admin page")
    return True, ""


# ---------------------------------------------------------------------------
# Firebase (accounts + orders) — talks to Google's REST APIs directly
# ---------------------------------------------------------------------------
AUTH_URL = "https://identitytoolkit.googleapis.com/v1"
TOKEN_URL = "https://securetoken.googleapis.com/v1/token"
FIRESTORE_URL = "https://firestore.googleapis.com/v1"
SESSION_FILE = os.path.join(os.environ.get("APPDATA") or os.path.expanduser("~"),
                            "StoreEditor", "session.json")

# Database security rules. Customers can only see/create/cancel their own orders;
# only the owner account (you) can approve, change or delete orders.
RULES_TEMPLATE = """rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    function isOwner() {
      return request.auth != null && request.auth.uid == "OWNER_UID";
    }
    function signedIn() {
      return request.auth != null;
    }

    match /orders/{orderId} {
      allow read: if isOwner()
        || (signedIn() && resource.data.uid == request.auth.uid);

      allow create: if signedIn()
        && request.resource.data.uid == request.auth.uid
        && request.resource.data.status == "pending"
        && !request.resource.data.keys().hasAny(["amount_due", "pay_link", "seller_message", "tracking"]);

      // Customers may only cancel their own order before it's paid.
      allow update: if isOwner()
        || (signedIn()
            && resource.data.uid == request.auth.uid
            && resource.data.status in ["pending", "approved"]
            && request.resource.data.status == "cancelled"
            && request.resource.data.diff(resource.data).affectedKeys().hasOnly(["status", "updated"]));

      allow delete: if isOwner();
    }

    match /users/{userId} {
      allow read, write: if signedIn() && request.auth.uid == userId;
    }

    // Chat: each conversation belongs to one customer (its uid field) and has a subject.
    match /chats/{chatId} {
      function customerKeys() {
        return request.resource.data.keys().hasOnly(["uid", "email", "name", "subject", "updated", "last_text",
                                                     "last_from", "unread_owner", "unread_customer", "alerted", "archived"])
          && (request.resource.data.get("archived", false) == false     // only you can archive
              || (resource != null && request.resource.data.archived == resource.data.get("archived", false)))
          && request.resource.data.get("subject", "") is string
          && request.resource.data.get("subject", "").size() <= 120;
      }
      allow read: if isOwner() || (signedIn() && resource.data.uid == request.auth.uid);
      allow create: if isOwner()
        || (signedIn() && request.resource.data.uid == request.auth.uid && customerKeys());
      allow update: if isOwner()
        || (signedIn() && resource.data.uid == request.auth.uid
            && request.resource.data.uid == request.auth.uid && customerKeys());
      allow delete: if isOwner();

      match /messages/{msgId} {
        allow read: if isOwner()
          || (signedIn() && get(/databases/$(database)/documents/chats/$(chatId)).data.uid == request.auth.uid);
        allow create: if request.resource.data.text is string
          && request.resource.data.text.size() > 0
          && request.resource.data.text.size() <= 2000
          && ((isOwner() && request.resource.data.from == "owner")
              || (signedIn() && request.resource.data.from == "customer"
                  && getAfter(/databases/$(database)/documents/chats/$(chatId)).data.uid == request.auth.uid));
        allow delete: if isOwner();
      }
    }
  }
}
"""

ORDER_STATUS = {
    "pending": "⏳ Needs approval",
    "approved": "👍 Approved, awaiting payment",
    "paid": "💰 Paid, to ship",
    "shipped": "📦 Shipped",
    "declined": "✖ Declined",
    "cancelled": "✖ Cancelled by customer",
}
ORDER_FILTERS = {
    "Needs approval": {"pending"},
    "Waiting for payment": {"approved"},
    "Paid, to ship": {"paid"},
    "All open orders": {"pending", "approved", "paid"},
    "Everything": None,
}

FRIENDLY_CLOUD_ERRORS = {
    "EMAIL_EXISTS": "There's already an account with that email. Use \"Sign in\" instead.",
    "INVALID_LOGIN_CREDENTIALS": "Wrong email or password.",
    "INVALID_PASSWORD": "Wrong email or password.",
    "EMAIL_NOT_FOUND": "No account with that email. Use \"Create owner account\" instead.",
    "WEAK_PASSWORD": "Please use a password with at least 6 characters.",
    "INVALID_EMAIL": "That email address doesn't look right.",
    "TOO_MANY_ATTEMPTS_TRY_LATER": "Too many tries. Wait a few minutes and try again.",
    "OPERATION_NOT_ALLOWED": "Email/Password sign-in isn't turned on in Firebase (Security → Authentication → Sign-in method).",
    "CONFIGURATION_NOT_FOUND": "Authentication isn't set up in Firebase yet (Security → Authentication → Get started).",
    "API_KEY_INVALID": "The Firebase config looks wrong. Paste it again in Set up online orders.",
    "TOKEN_EXPIRED": "Your sign-in expired. Please sign in again.",
    "INVALID_REFRESH_TOKEN": "Your sign-in expired. Please sign in again.",
    "USER_NOT_FOUND": "Your sign-in expired. Please sign in again.",
}


class CloudError(Exception):
    pass


def friendly_cloud_error(msg):
    for key, nice in FRIENDLY_CLOUD_ERRORS.items():
        if msg.startswith(key):
            return nice
    low = msg.lower()
    if "permission" in low:
        return ("Firebase refused access. Open \"⚙ Set up online orders\" and make sure the rules "
                "were copied into Firebase (Databases & Storage → Firestore → Rules → Publish).")
    if "database" in low and ("not exist" in low or "not found" in low):
        return "The Firestore database hasn't been created yet (Firebase console → Databases & Storage → Firestore → Create database)."
    if "api key not valid" in low:
        return FRIENDLY_CLOUD_ERRORS["API_KEY_INVALID"]
    return msg


def http_json(method, url, body=None, token=None, form=False):
    headers = {}
    data = None
    if body is not None:
        if form:
            data = urllib.parse.urlencode(body).encode()
            headers["Content-Type"] = "application/x-www-form-urlencoded"
        else:
            data = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
    if token:
        headers["Authorization"] = "Bearer " + token
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            text = r.read().decode("utf-8")
            return json.loads(text) if text.strip() else {}
    except urllib.error.HTTPError as e:
        try:
            err = json.loads(e.read().decode("utf-8")).get("error", {})
        except Exception:
            err = {}
        msg = (err.get("message") if isinstance(err, dict) else str(err)) or f"Error {e.code}"
        raise CloudError(friendly_cloud_error(msg)) from None
    except urllib.error.URLError:
        raise CloudError("Couldn't connect. Check your internet connection.") from None


def to_fs(v):
    """Python value -> Firestore REST value."""
    if v is None:
        return {"nullValue": None}
    if isinstance(v, bool):
        return {"booleanValue": v}
    if isinstance(v, int):
        return {"integerValue": str(v)}
    if isinstance(v, float):
        return {"doubleValue": v}
    if isinstance(v, datetime):
        return {"timestampValue": v.astimezone().isoformat()}
    if isinstance(v, (list, tuple)):
        return {"arrayValue": {"values": [to_fs(x) for x in v]}}
    if isinstance(v, dict):
        return {"mapValue": {"fields": {k: to_fs(x) for k, x in v.items()}}}
    return {"stringValue": str(v)}


def from_fs(v):
    """Firestore REST value -> Python value."""
    if "stringValue" in v:
        return v["stringValue"]
    if "integerValue" in v:
        return int(v["integerValue"])
    if "doubleValue" in v:
        return float(v["doubleValue"])
    if "booleanValue" in v:
        return v["booleanValue"]
    if "timestampValue" in v:
        return v["timestampValue"]
    if "arrayValue" in v:
        return [from_fs(x) for x in v["arrayValue"].get("values", [])]
    if "mapValue" in v:
        return {k: from_fs(x) for k, x in v["mapValue"].get("fields", {}).items()}
    return None


def parse_firebase_config(text):
    """Pulls apiKey/authDomain/projectId/appId out of the snippet Firebase shows you."""
    found = dict(re.findall(r'["\']?(apiKey|authDomain|projectId|appId|storageBucket|messagingSenderId)["\']?\s*:\s*["\']([^"\']+)["\']', text))
    if not found.get("apiKey") or not found.get("projectId"):
        return None
    return {k: found.get(k, "") for k in ("apiKey", "authDomain", "projectId", "appId")}


def short_id(order_id):
    return "#" + order_id[:6].upper()


def nice_time(ts):
    if not ts:
        return ""
    try:
        dt = datetime.fromisoformat(ts.replace("Z", "+00:00")).astimezone()
        return dt.strftime("%b %d, %I:%M %p").replace(" 0", " ")
    except ValueError:
        return ts[:16]


class Cloud:
    """Owner's connection to Firebase."""

    def __init__(self, config):
        self.key = config["apiKey"]
        self.project = config["projectId"]
        self.id_token = None
        self.refresh_token = None
        self.expires = 0
        self.uid = None
        self.email = None
        self.load_session()

    @property
    def signed_in(self):
        return bool(self.refresh_token)

    def _db(self, path=""):
        return f"{FIRESTORE_URL}/projects/{self.project}/databases/(default)/documents{path}"

    # ----- sign in -----
    def sign_in(self, email, password, create=False):
        endpoint = "accounts:signUp" if create else "accounts:signInWithPassword"
        r = http_json("POST", f"{AUTH_URL}/{endpoint}?key={self.key}",
                      {"email": email, "password": password, "returnSecureToken": True})
        self.id_token = r["idToken"]
        self.refresh_token = r["refreshToken"]
        self.expires = time.time() + int(r.get("expiresIn", 3600)) - 60
        self.uid = r["localId"]
        self.email = r.get("email", email)
        self.save_session()

    def token(self):
        if not self.refresh_token:
            raise CloudError("Please sign in first.")
        if not self.id_token or time.time() > self.expires:
            try:
                r = http_json("POST", f"{TOKEN_URL}?key={self.key}",
                              {"grant_type": "refresh_token", "refresh_token": self.refresh_token}, form=True)
            except CloudError:
                self.sign_out()
                raise
            self.id_token = r["id_token"]
            self.refresh_token = r["refresh_token"]
            self.expires = time.time() + int(r.get("expires_in", 3600)) - 60
            self.uid = r.get("user_id", self.uid)
            self.save_session()
        return self.id_token

    def sign_out(self):
        self.id_token = self.refresh_token = self.uid = self.email = None
        try:
            sessions = self._read_sessions()
            sessions.pop(self.project, None)
            self._write_sessions(sessions)
        except OSError:
            pass

    # ----- remember sign-in between launches (stored in your Windows user folder, not on the website) -----
    def _read_sessions(self):
        try:
            with open(SESSION_FILE, encoding="utf-8") as f:
                return json.load(f)
        except (OSError, ValueError):
            return {}

    def _write_sessions(self, sessions):
        os.makedirs(os.path.dirname(SESSION_FILE), exist_ok=True)
        with open(SESSION_FILE, "w", encoding="utf-8") as f:
            json.dump(sessions, f)

    def save_session(self):
        sessions = self._read_sessions()
        sessions[self.project] = {"refresh_token": self.refresh_token, "uid": self.uid, "email": self.email}
        try:
            self._write_sessions(sessions)
        except OSError:
            pass

    def load_session(self):
        s = self._read_sessions().get(self.project)
        if s:
            self.refresh_token, self.uid, self.email = s.get("refresh_token"), s.get("uid"), s.get("email")

    # ----- orders -----
    def list_orders(self):
        orders, page = [], None
        while True:
            url = self._db("/orders?pageSize=300") + (f"&pageToken={urllib.parse.quote(page)}" if page else "")
            r = http_json("GET", url, token=self.token())
            for d in r.get("documents", []):
                o = {k: from_fs(v) for k, v in d.get("fields", {}).items()}
                o["id"] = d["name"].rsplit("/", 1)[-1]
                orders.append(o)
            page = r.get("nextPageToken")
            if not page:
                break
        orders.sort(key=lambda o: o.get("created") or "", reverse=True)
        return orders

    def update_order(self, order_id, fields):
        fields = dict(fields, updated=datetime.now().astimezone())
        mask = "&".join("updateMask.fieldPaths=" + urllib.parse.quote(k) for k in fields)
        url = self._db(f"/orders/{order_id}?{mask}&currentDocument.exists=true")
        http_json("PATCH", url, {"fields": {k: to_fs(v) for k, v in fields.items()}}, token=self.token())

    def delete_order(self, order_id):
        http_json("DELETE", self._db(f"/orders/{order_id}"), token=self.token())


# ---------------------------------------------------------------------------
# Timelapses tab
# ---------------------------------------------------------------------------
VIDEO_DIR = os.path.join(SITE_DIR, "videos")
VIDEO_HARD_LIMIT_MB = 95   # GitHub refuses files over 100 MB
VIDEO_WARN_MB = 50

NO_ITEM = "(not linked to an item)"


def youtube_id(url):
    m = re.search(r"(?:youtu\.be/|[?&]v=|/(?:embed|shorts|live)/)([\w-]{11})", url or "")
    return m.group(1) if m else ""


# ----- Lists grouped by category (Items, Timelapses, Downloads) -----
def fill_grouped(tree, rows, closed, empty_names=("(no category)",)):
    """Fills a Treeview with rows grouped under folder rows.
    rows: (iid, group path tuple, text, values). Groups keep the order they first appear in,
    with the unnamed group last. A blank sub-group puts the row straight under its parent group.
    With only one group, the list stays flat. `closed` = set of group iids the user folded up."""
    tree.delete(*tree.get_children())
    tree.tag_configure("group", font=("Segoe UI", 9, "bold"), foreground=PAL["group_fg"], background=PAL["group_bg"])
    tops = []
    for _, path, _, _ in rows:
        if path[0] not in tops:
            tops.append(path[0])
    if len(tops) <= 1 and not any(len(pt) > 1 and pt[1] for _, pt, _, _ in rows):
        for iid, _, text, values in rows:
            tree.insert("", "end", iid=iid, text=text, values=values)
        return
    tops.sort(key=lambda g: g == "")              # unnamed group last, others keep their order
    count = {}
    for _, path, _, _ in rows:
        for k in range(1, len(path) + 1):
            if path[k - 1] or k == 1:
                count[path[:k]] = count.get(path[:k], 0) + 1
    gid = lambda path: "g:" + "\x1f".join(path)
    blank = ["" for _ in tree["columns"]]
    for top in tops:
        name = top or empty_names[0]
        tree.insert("", "end", iid=gid((top,)), text=f"{name}  ({count[(top,)]})", values=blank,
                    open=gid((top,)) not in closed, tags=("group",))
    for iid, path, text, values in rows:
        parent = gid(path[:1])
        if len(path) > 1 and path[1]:
            sub = gid(path[:2])
            if not tree.exists(sub):
                tree.insert(parent, "end", iid=sub, text=f"{path[1]}  ({count[path[:2]]})", values=blank,
                            open=sub not in closed, tags=("group",))
            parent = sub
        tree.insert(parent, "end", iid=iid, text=text, values=values)


def track_folding(tree, closed):
    """Remembers which groups were folded up, so they stay that way when the list refreshes."""
    def on(ev, opened):
        iid = tree.focus()
        if iid.startswith("g:"):
            (closed.discard if opened else closed.add)(iid)
    tree.bind("<<TreeviewOpen>>", lambda e: on(e, True), add="+")
    tree.bind("<<TreeviewClose>>", lambda e: on(e, False), add="+")


def picked_row(tree):
    """The selected list row's number, or None (nothing, or a group row was clicked)."""
    sel = tree.selection()
    return int(sel[0]) if sel and sel[0].isdigit() else None


def group_neighbor(items, i, d, key):
    """Index of the next item up (d=-1) or down (d=1) in the same group as items[i], or None."""
    j = i + d
    while 0 <= j < len(items):
        if key(items[j]) == key(items[i]):
            return j
        j += d
    return None


# ----- Cropping timelapse videos (keeps people walking past the printer out of the video) -----
# Starting box before one has been saved: cuts off the left quarter of the camera picture
DEFAULT_TIMELAPSE_CROP = {"x": 0.25, "y": 0.0, "w": 0.75, "h": 1.0}


def find_ffmpeg():
    """ffmpeg.exe next to the editor (not published: *.exe is ignored), else the Python package, else PATH."""
    here = os.path.join(SITE_DIR, "ffmpeg.exe")
    if os.path.exists(here):
        return here
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return shutil.which("ffmpeg") or ""


def _run_quiet(cmd, **kw):
    flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    return subprocess.run(cmd, capture_output=True, creationflags=flags, **kw)


def video_frame(ffmpeg, path):
    """A still picture from the video (about 1 second in) as a PIL image, plus the video's size."""
    import io
    for at in ("1", "0"):
        r = _run_quiet([ffmpeg, "-hide_banner", "-ss", at, "-i", path, "-frames:v", "1",
                        "-f", "image2pipe", "-vcodec", "png", "-"], timeout=60)
        if r.returncode == 0 and r.stdout:
            img = Image.open(io.BytesIO(r.stdout))
            img.load()
            return img
    raise RuntimeError(r.stderr.decode("utf-8", "replace")[-400:])


def video_duration(ffmpeg, path):
    r = _run_quiet([ffmpeg, "-hide_banner", "-i", path], timeout=60)
    m = re.search(r"Duration: (\d+):(\d+):([\d.]+)", r.stderr.decode("utf-8", "replace"))
    return int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3)) if m else 0


def crop_box(crop, vw, vh):
    """Fractions {x,y,w,h} -> whole, even pixel numbers inside the video."""
    w = max(16, int(round(crop["w"] * vw / 2)) * 2)
    h = max(16, int(round(crop["h"] * vh / 2)) * 2)
    w, h = min(w, vw - vw % 2), min(h, vh - vh % 2)
    x = min(max(0, int(round(crop["x"] * vw / 2)) * 2), vw - w)
    y = min(max(0, int(round(crop["y"] * vh / 2)) * 2), vh - h)
    return w, h, x, y


def crop_video(ffmpeg, src, dest, crop, size, progress=None):
    """Re-encodes src into dest (MP4) keeping only the crop area. Raises on failure."""
    w, h, x, y = crop_box(crop, *size)
    total = video_duration(ffmpeg, src) or 1
    cmd = [ffmpeg, "-hide_banner", "-y", "-i", src, "-map", "0:v:0", "-map", "0:a:0?",
           "-vf", f"crop={w}:{h}:{x}:{y},format=yuv420p", "-c:v", "libx264", "-preset", "medium", "-crf", "22",
           "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", dest]
    flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    proc = subprocess.Popen(cmd, stderr=subprocess.PIPE, stdout=subprocess.DEVNULL, creationflags=flags)
    tail, buf = "", b""
    while True:
        ch = proc.stderr.read(256)
        if not ch:
            break
        buf += ch
        parts = re.split(rb"[\r\n]", buf)
        buf = parts.pop()
        for line in parts:
            t = line.decode("utf-8", "replace")
            tail = (tail + "\n" + t)[-600:]
            m = re.search(r"time=(\d+):(\d+):([\d.]+)", t)
            if m and progress:
                done = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
                progress(min(1.0, done / total))
    if proc.wait() != 0 or not os.path.exists(dest):
        try:
            os.remove(dest)
        except OSError:
            pass
        raise RuntimeError(tail.strip()[-400:] or "ffmpeg failed")


class CropDialog(tk.Toplevel):
    """Shows a frame of the video; drag the box to choose what stays in the video."""
    HANDLE = 9

    def __init__(self, app, frame, crop=None):
        super().__init__(app)
        self.title("Crop timelapse")
        self.transient(app)
        self.resizable(False, False)
        self.result = None   # {"x","y","w","h"} fractions, or "full" to keep the whole video
        self.vw, self.vh = frame.size
        scale = min(760 / self.vw, 480 / self.vh, 1.0)
        self.cw, self.ch = int(self.vw * scale), int(self.vh * scale)
        self.photo = ImageTk.PhotoImage(frame.convert("RGB").resize((self.cw, self.ch), Image.LANCZOS))

        f = ttk.Frame(self, padding=14)
        f.pack(fill="both", expand=True)
        ttk.Label(f, text="Drag the box over the part to keep. Drag its edges or corners to resize it.\n"
                          "Everything outside the box is cut out of the video, so people walking past don't show.",
                  style="Muted.TLabel", justify="left").pack(anchor="w", pady=(0, 8))
        self.cv = tk.Canvas(f, width=self.cw, height=self.ch, highlightthickness=0, cursor="fleur", bg="#000")
        self.cv.pack()
        self.cv.create_image(0, 0, image=self.photo, anchor="nw")
        c = crop or {"x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0}
        self.box = [c["x"] * self.cw, c["y"] * self.ch, (c["x"] + c["w"]) * self.cw, (c["y"] + c["h"]) * self.ch]
        self.shades = [self.cv.create_rectangle(0, 0, 0, 0, fill="#000", stipple="gray50", outline="") for _ in range(4)]
        self.rect = self.cv.create_rectangle(0, 0, 0, 0, outline="#ff6a2b", width=3)
        self.handles = [self.cv.create_rectangle(0, 0, 0, 0, fill="#fff", outline="#ff6a2b") for _ in range(4)]
        self.size_lbl = ttk.Label(f, text="", style="Muted.TLabel")
        self.size_lbl.pack(anchor="w", pady=(6, 0))
        self.draw()
        self.cv.bind("<ButtonPress-1>", self.press)
        self.cv.bind("<B1-Motion>", self.drag)
        self.cv.bind("<Motion>", self.hover)

        b = ttk.Frame(f)
        b.pack(fill="x", pady=(12, 0))
        ttk.Button(b, text="Reset box", command=self.reset).pack(side="left")
        ttk.Button(b, text="Cancel", command=self.destroy).pack(side="right")
        ttk.Button(b, text="✂ Crop video", style="Big.TButton", command=self.ok).pack(side="right", padx=8)
        ttk.Button(b, text="Keep whole video", command=self.full).pack(side="right")
        self.bind("<Return>", lambda e: self.ok())
        self.bind("<Escape>", lambda e: self.destroy())
        self.grab_set()
        self.focus_set()

    def draw(self):
        x0, y0, x1, y1 = self.box
        W, H = self.cw, self.ch
        for item, r in zip(self.shades, ((0, 0, W, y0), (0, y1, W, H), (0, y0, x0, y1), (x1, y0, W, y1))):
            self.cv.coords(item, *r)
        self.cv.coords(self.rect, x0, y0, x1, y1)
        k = self.HANDLE / 2
        for item, (hx, hy) in zip(self.handles, ((x0, y0), (x1, y0), (x0, y1), (x1, y1))):
            self.cv.coords(item, hx - k, hy - k, hx + k, hy + k)
        w, h, _, _ = crop_box(self.fractions(), self.vw, self.vh)
        self.size_lbl.config(text=f"Video will be {w} × {h} pixels (from {self.vw} × {self.vh}).")

    def where(self, x, y):
        """Which part of the box is under the mouse: edges ('l','r','t','b' combined), 'move' or ''."""
        x0, y0, x1, y1 = self.box
        g = 10
        part = ""
        if y0 - g <= y <= y1 + g:
            if abs(x - x0) <= g: part += "l"
            elif abs(x - x1) <= g: part += "r"
        if x0 - g <= x <= x1 + g:
            if abs(y - y0) <= g: part += "t"
            elif abs(y - y1) <= g: part += "b"
        if not part and x0 < x < x1 and y0 < y < y1:
            part = "move"
        return part

    def hover(self, e):
        p = self.where(e.x, e.y)
        cur = {"l": "sb_h_double_arrow", "r": "sb_h_double_arrow", "t": "sb_v_double_arrow", "b": "sb_v_double_arrow",
               "lt": "size_nw_se", "rb": "size_nw_se", "rt": "size_ne_sw", "lb": "size_ne_sw", "move": "fleur"}
        self.cv.config(cursor=cur.get(p, "crosshair"))

    def press(self, e):
        self.mode = self.where(e.x, e.y)
        self.start = (e.x, e.y, list(self.box))
        if not self.mode:              # start a brand-new box
            self.mode = "rb"
            self.start = (e.x, e.y, [e.x, e.y, e.x, e.y])

    def drag(self, e):
        sx, sy, b = self.start
        dx, dy = e.x - sx, e.y - sy
        x0, y0, x1, y1 = b
        W, H, MIN = self.cw, self.ch, 24
        if self.mode == "move":
            dx = max(-x0, min(W - x1, dx))
            dy = max(-y0, min(H - y1, dy))
            x0, x1, y0, y1 = x0 + dx, x1 + dx, y0 + dy, y1 + dy
        else:
            if "l" in self.mode: x0 = max(0, min(x1 - MIN, x0 + dx))
            if "r" in self.mode: x1 = min(W, max(x0 + MIN, x1 + dx))
            if "t" in self.mode: y0 = max(0, min(y1 - MIN, y0 + dy))
            if "b" in self.mode: y1 = min(H, max(y0 + MIN, y1 + dy))
        self.box = [x0, y0, x1, y1]
        self.draw()

    def fractions(self):
        x0, y0, x1, y1 = self.box
        return {"x": round(x0 / self.cw, 4), "y": round(y0 / self.ch, 4),
                "w": round((x1 - x0) / self.cw, 4), "h": round((y1 - y0) / self.ch, 4)}

    def reset(self):
        self.box = [0, 0, self.cw, self.ch]
        self.draw()

    def ok(self):
        c = self.fractions()
        self.result = "full" if c["w"] > 0.995 and c["h"] > 0.995 else c
        self.destroy()

    def full(self):
        self.result = "full"
        self.destroy()


class BusyWindow(tk.Toplevel):
    def __init__(self, app, text):
        super().__init__(app)
        self.title("Please wait")
        self.transient(app)
        self.resizable(False, False)
        self.protocol("WM_DELETE_WINDOW", lambda: None)
        f = ttk.Frame(self, padding=18)
        f.pack()
        ttk.Label(f, text=text).pack(anchor="w")
        self.bar = ttk.Progressbar(f, length=320, maximum=1.0)
        self.bar.pack(pady=(10, 0))
        self.grab_set()


class TimelapseMixin:
    def _build_timelapse_tab(self):
        f = self.tl_tab
        self.data.setdefault("timelapses", [])
        self.tl_current = None
        self.tl_loading = False

        left = ttk.Frame(f)
        left.pack(side="left", fill="y", padx=(0, 14))
        self.tl_tree = ttk.Treeview(left, columns=("src",), show="tree headings", selectmode="browse", height=14)
        self.tl_tree.heading("#0", text="Timelapse")
        self.tl_tree.heading("src", text="Source")
        self.tl_tree.column("#0", width=200)
        self.tl_tree.column("src", width=62)
        self.tl_tree.pack(fill="y", expand=True)
        self.tl_tree.bind("<<TreeviewSelect>>", self.on_tl_select)
        self.tl_closed = set()
        track_folding(self.tl_tree, self.tl_closed)
        b = ttk.Frame(left)
        b.pack(fill="x", pady=(8, 0))
        ttk.Button(b, text="➕ New", command=self.tl_add).grid(row=0, column=0, sticky="ew", padx=(0, 4), pady=2)
        ttk.Button(b, text="🗑 Delete", command=self.tl_delete).grid(row=0, column=1, sticky="ew", pady=2)
        ttk.Button(b, text="▲ Up", command=lambda: self.tl_move(-1)).grid(row=1, column=0, sticky="ew", padx=(0, 4), pady=2)
        ttk.Button(b, text="▼ Down", command=lambda: self.tl_move(1)).grid(row=1, column=1, sticky="ew", pady=2)
        b.columnconfigure((0, 1), weight=1)

        self.tl_empty = ttk.Label(f, text="No timelapses yet. Click \"➕ New\" to add one.", style="Muted.TLabel")
        self.tl_form = ttk.Frame(f)
        g = self.tl_form
        g.columnconfigure(1, weight=1)

        self.tv_title = tk.StringVar()
        self.tv_youtube = tk.StringVar()
        self.tv_item = tk.StringVar()
        self.tv_hidden = tk.BooleanVar()

        ttk.Label(g, text="Title").grid(row=0, column=0, sticky="w", pady=5, padx=(0, 12))
        ttk.Entry(g, textvariable=self.tv_title).grid(row=0, column=1, sticky="ew", pady=5)

        ttk.Label(g, text="Description").grid(row=1, column=0, sticky="nw", pady=5)
        self.tl_desc = tk.Text(g, height=4, wrap="word", font=("Segoe UI", 10), relief="solid", borderwidth=1, padx=6, pady=4)
        self.tl_desc.grid(row=1, column=1, sticky="ew", pady=5)
        self.tl_desc.bind("<<Modified>>", self.on_tl_desc)

        ttk.Label(g, text="Video file").grid(row=2, column=0, sticky="nw", pady=(12, 4))
        vf = ttk.Frame(g)
        vf.grid(row=2, column=1, sticky="w", pady=(12, 4))
        ttk.Button(vf, text="Choose video file…", command=self.tl_choose_video).pack(side="left")
        ttk.Button(vf, text="✂ Crop…", command=self.tl_crop_current).pack(side="left", padx=(6, 0))
        ttk.Button(vf, text="Remove", command=self.tl_remove_video).pack(side="left", padx=6)
        self.tl_file_lbl = ttk.Label(g, text="", style="Muted.TLabel", wraplength=330)
        self.tl_file_lbl.grid(row=3, column=1, sticky="w")
        ttk.Label(g, text=f"MP4 works best. Up to {VIDEO_HARD_LIMIT_MB} MB (GitHub's limit).",
                  style="Muted.TLabel", wraplength=330).grid(row=4, column=1, sticky="w")

        ttk.Label(g, text="or YouTube link").grid(row=5, column=0, sticky="w", pady=(12, 4))
        ttk.Entry(g, textvariable=self.tv_youtube).grid(row=5, column=1, sticky="ew", pady=(12, 4))
        ttk.Label(g, text="Best for long or big videos: upload to YouTube (\"Unlisted\" is fine) and paste the link.",
                  style="Muted.TLabel", wraplength=330).grid(row=6, column=1, sticky="w")

        ttk.Label(g, text="Show with item").grid(row=7, column=0, sticky="w", pady=(12, 4))
        self.tl_item_box = ttk.Combobox(g, textvariable=self.tv_item, state="readonly", width=34)
        self.tl_item_box.grid(row=7, column=1, sticky="w", pady=(12, 4))
        ttk.Label(g, text="Adds a \"▶ Watch it being printed\" button to that item.",
                  style="Muted.TLabel", wraplength=280).grid(row=8, column=1, sticky="w")

        ttk.Checkbutton(g, text="Hidden (don't show on website)", variable=self.tv_hidden).grid(
            row=9, column=1, sticky="w", pady=(12, 0))

        for v in (self.tv_title, self.tv_youtube, self.tv_item, self.tv_hidden):
            v.trace_add("write", lambda *a: self.tl_changed())

        self.tl_refresh()
        if self.data["timelapses"]:
            self.tl_select(0)
        else:
            self.tl_show_form(False)

    # ----- list -----
    def tl_source(self, t):
        if t.get("youtube"):
            return "YouTube"
        return "Video" if t.get("video") else "(none)"

    def tl_group(self, t):
        """Grouped by the category of the item it's linked to."""
        p = next((p for p in self.data["products"] if t.get("product") and p.get("id") == t["product"]), None)
        if not p:
            return ("",)
        return ((p.get("category") or "").strip() or "Other items",)

    def tl_refresh(self):
        rows = []
        for i, t in enumerate(self.data["timelapses"]):
            title = (t.get("title") or "(no title)") + ("  (hidden)" if t.get("hidden") else "")
            rows.append((str(i), self.tl_group(t), title, (self.tl_source(t),)))
        fill_grouped(self.tl_tree, rows, self.tl_closed, empty_names=("Not linked to an item",))
        self.tl_groups = [self.tl_group(t) for t in self.data["timelapses"]]

    def tl_item_names(self):
        return [NO_ITEM] + [p.get("name") or "(no name)" for p in self.data["products"]]

    def tl_show_form(self, yes):
        if yes:
            self.tl_empty.pack_forget()
            self.tl_form.pack(side="left", fill="both", expand=True)
        else:
            self.tl_form.pack_forget()
            self.tl_empty.pack(side="left", pady=40)

    def on_tl_select(self, _e=None):
        i = picked_row(self.tl_tree)
        if i is not None and i != self.tl_current:
            self.tl_load(i)

    def tl_select(self, i):
        self.tl_tree.selection_set(str(i))
        self.tl_tree.see(str(i))
        self.tl_load(i)

    def tl_load(self, i):
        self.tl_current = i
        t = self.data["timelapses"][i]
        self.tl_loading = True
        self.tv_title.set(t.get("title", ""))
        self.tl_desc.delete("1.0", "end")
        self.tl_desc.insert("1.0", t.get("description", ""))
        self.tl_desc.edit_modified(False)
        self.tv_youtube.set(t.get("youtube", ""))
        self.tl_item_box["values"] = self.tl_item_names()
        linked = next((p for p in self.data["products"] if t.get("product") and p.get("id") == t["product"]), None)
        self.tv_item.set((linked.get("name") or "(no name)") if linked else NO_ITEM)
        self.tv_hidden.set(bool(t.get("hidden")))
        self.tl_show_file()
        self.tl_loading = False
        self.tl_show_form(True)

    def tl_show_file(self):
        t = self.data["timelapses"][self.tl_current]
        path = t.get("video")
        if not path:
            self.tl_file_lbl.config(text="(none)")
            return
        full = os.path.join(SITE_DIR, path)
        size = f"{os.path.getsize(full) / 1e6:.1f} MB" if os.path.exists(full) else "missing!"
        self.tl_file_lbl.config(text=f"{os.path.basename(path)}  ({size})")

    def tl_changed(self):
        if self.tl_loading or self.tl_current is None:
            return
        t = self.data["timelapses"][self.tl_current]
        t["title"] = self.tv_title.get().strip()
        t["youtube"] = self.tv_youtube.get().strip()
        t["hidden"] = self.tv_hidden.get()
        name = self.tv_item.get()
        idx = self.tl_item_names().index(name) - 1 if name in self.tl_item_names() else -1
        if idx >= 0:
            self.assign_ids()
            t["product"] = self.data["products"][idx]["id"]
        else:
            t["product"] = ""
        if getattr(self, "tl_groups", None) != [self.tl_group(x) for x in self.data["timelapses"]]:
            self.tl_refresh()                    # linked to an item in another category: regroup
            self.tl_tree.selection_set(str(self.tl_current))
            self.tl_tree.see(str(self.tl_current))
        else:
            self.tl_tree.item(str(self.tl_current),
                              text=(t["title"] or "(no title)") + ("  (hidden)" if t["hidden"] else ""),
                              values=(self.tl_source(t),))
        self.mark_dirty()

    def on_tl_desc(self, _e=None):
        if self.tl_desc.edit_modified():
            self.tl_desc.edit_modified(False)
            if not self.tl_loading and self.tl_current is not None:
                self.data["timelapses"][self.tl_current]["description"] = self.tl_desc.get("1.0", "end-1c").strip()
                self.mark_dirty()

    # ----- actions -----
    def tl_add(self):
        self.data["timelapses"].append({"title": "New timelapse", "description": "", "video": "",
                                        "youtube": "", "product": "", "hidden": False})
        self.tl_refresh()
        self.tl_select(len(self.data["timelapses"]) - 1)
        self.mark_dirty()

    def tl_delete(self):
        if self.tl_current is None:
            return
        t = self.data["timelapses"][self.tl_current]
        if not messagebox.askyesno("Delete timelapse", f"Delete \"{t.get('title')}\"?"
                                   + ("\n\nIts video file will be removed from your site too." if t.get("video") else "")):
            return
        old = t.get("video")
        del self.data["timelapses"][self.tl_current]
        self.tl_forget_file(old)
        self.tl_current = None
        self.tl_refresh()
        if self.data["timelapses"]:
            self.tl_select(0)
        else:
            self.tl_show_form(False)
        self.mark_dirty()

    def tl_move(self, d):
        i = self.tl_current
        items = self.data["timelapses"]
        j = None if i is None else group_neighbor(items, i, d, self.tl_group)
        if j is None:
            return
        items[i], items[j] = items[j], items[i]
        self.tl_refresh()
        self.tl_select(j)
        self.mark_dirty()

    def tl_forget_file(self, path):
        """Deletes a video file if no timelapse uses it anymore."""
        if path and not any(t.get("video") == path for t in self.data["timelapses"]):
            try:
                os.remove(os.path.join(SITE_DIR, path))
            except OSError:
                pass

    def tl_choose_video(self):
        if self.tl_current is None:
            return
        src = filedialog.askopenfilename(title="Choose a timelapse video",
                                         filetypes=[("Videos", "*.mp4 *.webm *.mov *.m4v"), ("All files", "*.*")])
        if not src:
            return
        mb = os.path.getsize(src) / 1e6
        if mb > VIDEO_HARD_LIMIT_MB:
            messagebox.showerror(
                "Video too big",
                f"This video is {mb:.0f} MB. GitHub can't store files over 100 MB.\n\n"
                "Options:\n• Upload it to YouTube (\"Unlisted\" is fine) and paste the link instead\n"
                "• Make it smaller with a free tool like HandBrake (the \"Fast 1080p30\" preset usually works)")
            return
        if mb > VIDEO_WARN_MB and not messagebox.askyesno(
                "Big video", f"This video is {mb:.0f} MB. That works, but big videos make publishing slower "
                "and use up your site's 1 GB space.\n\nYouTube is better for big videos. Use this file anyway?"):
            return
        ext = os.path.splitext(src)[1].lower()
        if ext not in (".mp4", ".m4v", ".webm") and not messagebox.askyesno(
                "Video format", f"{ext} videos don't play in every browser. MP4 works best.\n\nUse it anyway?"):
            return
        os.makedirs(VIDEO_DIR, exist_ok=True)
        t = self.data["timelapses"][self.tl_current]
        crop = self.tl_ask_crop(src)
        if crop is None:
            return
        if crop != "full":
            self.tl_crop_into(t, src, crop)
            return
        base = slugify(t.get("title") or "timelapse")
        n = 1
        while os.path.exists(os.path.join(VIDEO_DIR, f"{base}-{n}{ext}")):
            n += 1
        dest = os.path.join(VIDEO_DIR, f"{base}-{n}{ext}")
        self.config(cursor="watch")
        self.update_idletasks()
        try:
            shutil.copy2(src, dest)
        except OSError as e:
            messagebox.showerror("Video", f"Couldn't copy the video:\n{e}")
            return
        finally:
            self.config(cursor="")
        old = t.get("video")
        t["video"] = f"videos/{base}-{n}{ext}"
        self.tl_forget_file(old)
        self.tl_show_file()
        self.tl_changed()

    # ----- cropping -----
    def tl_ask_crop(self, src):
        """Shows the crop box (set to the last crop used). Returns fractions, "full", or None (cancelled)."""
        ffmpeg = find_ffmpeg()
        if not ffmpeg or not HAVE_PIL:
            return "full"            # can't crop on this computer: keep the video as it is
        self.config(cursor="watch")
        self.update_idletasks()
        try:
            frame = video_frame(ffmpeg, src)
        except Exception:
            return "full"            # not a video ffmpeg understands: just use it as it is
        finally:
            self.config(cursor="")
        d = CropDialog(self, frame, self.data["store"].get("timelapse_crop") or DEFAULT_TIMELAPSE_CROP)
        self.wait_window(d)
        if d.result is None:
            return None
        self._tl_frame_size = frame.size
        if d.result != "full":
            if self.data["store"].get("timelapse_crop") != d.result:
                self.data["store"]["timelapse_crop"] = d.result   # remembered for the next video (also on the phone)
                self.mark_dirty()
        return d.result

    def tl_crop_into(self, t, src, crop):
        """Crops src into a new MP4 in videos/ and points the timelapse at it."""
        base = slugify(t.get("title") or "timelapse")
        n = 1
        while any(os.path.exists(os.path.join(VIDEO_DIR, f"{base}-{n}{e}")) for e in (".mp4", ".webm", ".mov", ".m4v")):
            n += 1
        rel = f"videos/{base}-{n}.mp4"
        dest = os.path.join(SITE_DIR, rel)
        busy = BusyWindow(self, "✂ Cropping the video…")
        result = {}

        def work():
            try:
                crop_video(find_ffmpeg(), src, dest, crop, self._tl_frame_size,
                           progress=lambda f: self.after(0, lambda: busy.bar.configure(value=f)))
            except Exception as e:
                result["error"] = e

        th = threading.Thread(target=work, daemon=True)
        th.start()
        while th.is_alive():
            self.update()
            time.sleep(0.03)
        busy.destroy()
        if "error" in result:
            messagebox.showerror("Crop video", f"Couldn't crop the video:\n{result['error']}")
            return False
        old = t.get("video")
        t["video"] = rel
        if os.path.getsize(dest) / 1e6 > VIDEO_HARD_LIMIT_MB:
            messagebox.showwarning("Video too big", "The cropped video is still over GitHub's 100 MB limit. "
                                   "Upload it to YouTube instead.")
        self.tl_forget_file(old if old != rel else None)
        self.tl_show_file()
        self.tl_changed()
        return True

    def tl_crop_current(self):
        """Crops the video this timelapse already has (e.g. ones added before cropping existed)."""
        if self.tl_current is None:
            return
        t = self.data["timelapses"][self.tl_current]
        path = t.get("video")
        if not path or not os.path.exists(os.path.join(SITE_DIR, path)):
            messagebox.showinfo("Crop video", "Choose a video file first.")
            return
        if not find_ffmpeg():
            messagebox.showerror("Crop video", "Cropping needs ffmpeg.exe in the same folder as Store Editor.exe.")
            return
        src = os.path.join(SITE_DIR, path)
        crop = self.tl_ask_crop(src)
        if crop in (None, "full"):
            return
        # crop from a temporary copy, so the original is only removed once the new one is ready
        tmp = os.path.join(tempfile.gettempdir(), "store-editor-crop" + os.path.splitext(path)[1])
        shutil.copy2(src, tmp)
        try:
            self.tl_crop_into(t, tmp, crop)
        finally:
            try:
                os.remove(tmp)
            except OSError:
                pass

    def tl_remove_video(self):
        if self.tl_current is None:
            return
        t = self.data["timelapses"][self.tl_current]
        old, t["video"] = t.get("video"), ""
        self.tl_forget_file(old)
        self.tl_show_file()
        self.tl_changed()


# ---------------------------------------------------------------------------
# Downloads tab (free files: model files, Stream Deck plugins, software setups…)
# ---------------------------------------------------------------------------
DOWNLOAD_DIR = os.path.join(SITE_DIR, "downloads")
DOWNLOAD_HARD_LIMIT_MB = 95   # GitHub refuses files over 100 MB
DOWNLOAD_WARN_MB = 50
DOWNLOAD_CATEGORIES = ["3D models", "Stream Deck plugins", "Software setups"]


def safe_filename(name):
    base, ext = os.path.splitext(os.path.basename(name))
    base = re.sub(r"[^\w.\-]+", "-", base).strip("-.") or "download"
    ext = re.sub(r"[^\w.]+", "", ext)
    return base + ext


class DownloadsMixin:
    def _build_downloads_tab(self):
        f = self.dl_tab
        self.data.setdefault("downloads", [])
        self.dl_current = None
        self.dl_loading = False

        left = ttk.Frame(f)
        left.pack(side="left", fill="y", padx=(0, 14))
        self.dl_tree = ttk.Treeview(left, columns=("kind",), show="tree headings", selectmode="browse", height=14)
        self.dl_tree.heading("#0", text="Download")
        self.dl_tree.heading("kind", text="Type")
        self.dl_tree.column("#0", width=200)
        self.dl_tree.column("kind", width=56)
        self.dl_tree.pack(fill="y", expand=True)
        self.dl_tree.bind("<<TreeviewSelect>>", self.on_dl_select)
        self.dl_closed = set()
        track_folding(self.dl_tree, self.dl_closed)
        b = ttk.Frame(left)
        b.pack(fill="x", pady=(8, 0))
        ttk.Button(b, text="➕ New", command=self.dl_add).grid(row=0, column=0, sticky="ew", padx=(0, 4), pady=2)
        ttk.Button(b, text="🗑 Delete", command=self.dl_delete).grid(row=0, column=1, sticky="ew", pady=2)
        ttk.Button(b, text="▲ Up", command=lambda: self.dl_move(-1)).grid(row=1, column=0, sticky="ew", padx=(0, 4), pady=2)
        ttk.Button(b, text="▼ Down", command=lambda: self.dl_move(1)).grid(row=1, column=1, sticky="ew", pady=2)
        b.columnconfigure((0, 1), weight=1)

        self.dl_empty = ttk.Label(f, text="No downloads yet. Click \"➕ New\" to share a file\n"
                                          "(model files, Stream Deck plugins, software setups…).", style="Muted.TLabel")
        self.dl_form = ttk.Frame(f)
        g = self.dl_form
        g.columnconfigure(1, weight=1)

        self.dv_title = tk.StringVar()
        self.dv_category = tk.StringVar()
        self.dv_url = tk.StringVar()
        self.dv_version = tk.StringVar()
        self.dv_license = tk.StringVar()
        self.dv_hidden = tk.BooleanVar()

        r = 0
        ttk.Label(g, text="Title").grid(row=r, column=0, sticky="w", pady=4, padx=(0, 12))
        ttk.Entry(g, textvariable=self.dv_title).grid(row=r, column=1, sticky="ew", pady=4)
        r += 1
        ttk.Label(g, text="Category").grid(row=r, column=0, sticky="w", pady=4)
        cf = ttk.Frame(g)
        cf.grid(row=r, column=1, sticky="ew", pady=4)
        self.dl_cat_box = ttk.Combobox(cf, textvariable=self.dv_category, postcommand=self.dl_fill_categories, width=24)
        self.dl_cat_box.pack(side="left")
        ttk.Label(cf, text="Version").pack(side="left", padx=(14, 6))
        ttk.Entry(cf, textvariable=self.dv_version, width=10).pack(side="left")
        ttk.Label(cf, text="(optional)", style="Muted.TLabel").pack(side="left", padx=6)
        r += 1
        ttk.Label(g, text="Description").grid(row=r, column=0, sticky="nw", pady=4)
        self.dl_desc = tk.Text(g, height=4, wrap="word", font=("Segoe UI", 10), relief="solid", borderwidth=1, padx=6, pady=4)
        self.dl_desc.grid(row=r, column=1, sticky="ew", pady=4)
        self.dl_desc.bind("<<Modified>>", self.on_dl_desc)
        r += 1

        ttk.Label(g, text="File").grid(row=r, column=0, sticky="nw", pady=(10, 2))
        ff = ttk.Frame(g)
        ff.grid(row=r, column=1, sticky="w", pady=(10, 2))
        ttk.Button(ff, text="Choose file…", command=self.dl_choose_file).pack(side="left")
        ttk.Button(ff, text="Remove", command=self.dl_remove_file).pack(side="left", padx=6)
        r += 1
        self.dl_file_lbl = ttk.Label(g, text="", wraplength=330)
        self.dl_file_lbl.grid(row=r, column=1, sticky="w")
        r += 1
        ttk.Label(g, text=f"Any file type (.3mf, .stl, .zip, .streamDeckPlugin…), up to {DOWNLOAD_HARD_LIMIT_MB} MB. "
                          "Zip several files together.",
                  style="Muted.TLabel", wraplength=330, justify="left").grid(row=r, column=1, sticky="w")
        r += 1
        ttk.Label(g, text="or a link").grid(row=r, column=0, sticky="w", pady=(10, 2))
        ttk.Entry(g, textvariable=self.dv_url).grid(row=r, column=1, sticky="ew", pady=(10, 2))
        r += 1
        ttk.Label(g, text="For big files or ones hosted elsewhere (Printables, GitHub release, Google Drive…). "
                          "Used only when no file is chosen.",
                  style="Muted.TLabel", wraplength=330, justify="left").grid(row=r, column=1, sticky="w")
        r += 1

        ttk.Label(g, text="Pictures").grid(row=r, column=0, sticky="nw", pady=(10, 2))
        pf = ttk.Frame(g)
        pf.grid(row=r, column=1, sticky="w", pady=(10, 2))
        self.dl_photo_list = tk.Listbox(pf, height=4, width=30, activestyle="none", exportselection=False)
        self.dl_photo_list.grid(row=0, column=0, rowspan=3, sticky="nw")
        self.dl_photo_list.bind("<<ListboxSelect>>", lambda e: self.dl_show_thumb())
        pb = ttk.Frame(pf)
        pb.grid(row=0, column=1, sticky="nw", padx=(8, 0))
        ttk.Button(pb, text="➕ Add pictures…", command=self.dl_choose_image).pack(fill="x")
        ttk.Button(pb, text="★ Make cover", command=self.dl_image_to_front).pack(fill="x", pady=3)
        ttk.Button(pb, text="Remove", command=self.dl_remove_image).pack(fill="x")
        self.dl_thumb_lbl = ttk.Label(pf, text="")
        self.dl_thumb_lbl.grid(row=0, column=2, rowspan=3, sticky="nw", padx=(10, 0))
        self.dl_thumb = None
        r += 1
        ttk.Label(g, text="Optional screenshots or renders. The ★ one is the cover; the download's page shows them all. "
                          "Without any, an icon is shown.",
                  style="Muted.TLabel", wraplength=330, justify="left").grid(row=r, column=1, sticky="w")
        r += 1
        ttk.Label(g, text="License").grid(row=r, column=0, sticky="w", pady=(10, 2))
        ttk.Entry(g, textvariable=self.dv_license).grid(row=r, column=1, sticky="ew", pady=(10, 2))
        r += 1
        ttk.Label(g, text="Optional, e.g. \"CC BY-NC 4.0\" or \"Free for personal use\".",
                  style="Muted.TLabel", wraplength=330, justify="left").grid(row=r, column=1, sticky="w")
        r += 1
        ttk.Checkbutton(g, text="Hidden (don't show on website)", variable=self.dv_hidden).grid(
            row=r, column=1, sticky="w", pady=(10, 0))

        for v in (self.dv_title, self.dv_category, self.dv_url, self.dv_version, self.dv_license, self.dv_hidden):
            v.trace_add("write", lambda *a: self.dl_changed())

        self.dl_refresh()
        if self.data["downloads"]:
            self.dl_select(0)
        else:
            self.dl_show_form(False)

    # ----- list -----
    def dl_kind(self, d):
        if d.get("file"):
            ext = os.path.splitext(d["file"])[1].lstrip(".").lower()
            return {"streamdeckplugin": "Plugin", "streamdeckprofile": "Profile"}.get(
                ext, ext.upper() if 0 < len(ext) <= 5 else "File")
        return "Link" if d.get("url") else "(none)"

    def dl_label(self, d):
        return (d.get("title") or "(no title)") + ("  (hidden)" if d.get("hidden") else "")

    @staticmethod
    def dl_group(d):
        return ((d.get("category") or "").strip(),)

    def dl_refresh(self):
        rows = [(str(i), self.dl_group(d), self.dl_label(d), (self.dl_kind(d),))
                for i, d in enumerate(self.data["downloads"])]
        fill_grouped(self.dl_tree, rows, self.dl_closed)
        self.dl_groups = [self.dl_group(d) for d in self.data["downloads"]]

    def dl_update_row(self):
        d = self.data["downloads"][self.dl_current]
        if getattr(self, "dl_groups", None) != [self.dl_group(x) for x in self.data["downloads"]]:
            self.dl_refresh()                    # category changed: move it to its new group
            self.dl_tree.selection_set(str(self.dl_current))
            self.dl_tree.see(str(self.dl_current))
        else:
            self.dl_tree.item(str(self.dl_current), values=(self.dl_kind(d),), text=self.dl_label(d))

    def dl_fill_categories(self):
        used = [d.get("category") for d in self.data["downloads"] if d.get("category")]
        self.dl_cat_box["values"] = sorted(set(DOWNLOAD_CATEGORIES + used), key=str.lower)

    def dl_show_form(self, yes):
        if yes:
            self.dl_empty.pack_forget()
            self.dl_form.pack(side="left", fill="both", expand=True)
        else:
            self.dl_form.pack_forget()
            self.dl_empty.pack(side="left", pady=40)

    def on_dl_select(self, _e=None):
        i = picked_row(self.dl_tree)
        if i is not None and i != self.dl_current:
            self.dl_load(i)

    def dl_select(self, i):
        self.dl_tree.selection_set(str(i))
        self.dl_tree.see(str(i))
        self.dl_load(i)

    def dl_load(self, i):
        self.dl_current = i
        d = self.data["downloads"][i]
        self.dl_loading = True
        self.dv_title.set(d.get("title", ""))
        self.dv_category.set(d.get("category", ""))
        self.dv_version.set(d.get("version", ""))
        self.dv_url.set(d.get("url", ""))
        self.dv_license.set(d.get("license", ""))
        self.dv_hidden.set(bool(d.get("hidden")))
        self.dl_desc.delete("1.0", "end")
        self.dl_desc.insert("1.0", d.get("description", ""))
        self.dl_desc.edit_modified(False)
        self.dl_show_file()
        self.dl_loading = False
        self.dl_show_form(True)

    def dl_show_file(self):
        d = self.data["downloads"][self.dl_current]
        path = d.get("file")
        if path:
            full = os.path.join(SITE_DIR, path)
            size = f"{os.path.getsize(full) / 1e6:.1f} MB" if os.path.exists(full) else "missing!"
            self.dl_file_lbl.config(text=f"{os.path.basename(path)}  ({size})")
        else:
            self.dl_file_lbl.config(text="(none)")
        self.dl_refresh_images()

    def dl_changed(self):
        if self.dl_loading or self.dl_current is None:
            return
        d = self.data["downloads"][self.dl_current]
        new_url = self.dv_url.get().strip()
        new_version = self.dv_version.get().strip()
        if (new_url != d.get("url", "") and not d.get("file")) or new_version != d.get("version", ""):
            d["updated"] = datetime.now().strftime("%Y-%m-%d")
        d["title"] = self.dv_title.get().strip()
        d["category"] = self.dv_category.get().strip()
        d["version"] = new_version
        d["url"] = new_url
        d["license"] = self.dv_license.get().strip()
        d["hidden"] = self.dv_hidden.get()
        self.dl_update_row()
        self.mark_dirty()

    def on_dl_desc(self, _e=None):
        if self.dl_desc.edit_modified():
            self.dl_desc.edit_modified(False)
            if not self.dl_loading and self.dl_current is not None:
                self.data["downloads"][self.dl_current]["description"] = self.dl_desc.get("1.0", "end-1c").strip()
                self.mark_dirty()

    # ----- actions -----
    def dl_add(self):
        self.data["downloads"].append({"id": "", "title": "New download", "category": "", "description": "",
                                       "file": "", "size": 0, "url": "", "version": "", "license": "",
                                       "image": "", "updated": datetime.now().strftime("%Y-%m-%d"), "hidden": False})
        self.dl_refresh()
        self.dl_select(len(self.data["downloads"]) - 1)
        self.mark_dirty()

    def dl_delete(self):
        if self.dl_current is None:
            return
        d = self.data["downloads"][self.dl_current]
        if not messagebox.askyesno("Delete download", f"Delete \"{d.get('title')}\"?"
                                   + ("\n\nIts file will be removed from your site too." if d.get("file") else "")):
            return
        del self.data["downloads"][self.dl_current]
        self.dl_forget_file(d.get("file"))
        self.dl_current = None
        self.dl_refresh()
        if self.data["downloads"]:
            self.dl_select(0)
        else:
            self.dl_show_form(False)
        self.mark_dirty()

    def dl_move(self, step):
        i = self.dl_current
        items = self.data["downloads"]
        j = None if i is None else group_neighbor(items, i, step, self.dl_group)
        if j is None:
            return
        items[i], items[j] = items[j], items[i]
        self.dl_refresh()
        self.dl_select(j)
        self.mark_dirty()

    def dl_forget_file(self, path):
        """Deletes a download file if nothing uses it anymore."""
        if path and not any(d.get("file") == path for d in self.data["downloads"]):
            try:
                os.remove(os.path.join(SITE_DIR, path))
            except OSError:
                pass

    def dl_choose_file(self):
        if self.dl_current is None:
            return
        src = filedialog.askopenfilename(title="Choose the file to share")
        if not src:
            return
        mb = os.path.getsize(src) / 1e6
        if mb > DOWNLOAD_HARD_LIMIT_MB:
            messagebox.showerror(
                "File too big",
                f"This file is {mb:.0f} MB. GitHub can't store files over 100 MB.\n\n"
                "Options:\n• Zip it (big models often shrink a lot)\n"
                "• Upload it somewhere else (GitHub release, Google Drive, Printables…) and paste the link instead")
            return
        if mb > DOWNLOAD_WARN_MB and not messagebox.askyesno(
                "Big file", f"This file is {mb:.0f} MB. That works, but big files make publishing slower "
                "and use up your site's 1 GB space.\n\nUse it anyway?"):
            return
        os.makedirs(DOWNLOAD_DIR, exist_ok=True)
        d = self.data["downloads"][self.dl_current]
        name = safe_filename(src)
        base, ext = os.path.splitext(name)
        dest, n = os.path.join(DOWNLOAD_DIR, name), 2
        old = d.get("file")
        # Re-uploading a new version of the same file keeps the same name (and link)
        while os.path.exists(dest) and (old or "").lower() != f"downloads/{os.path.basename(dest)}".lower():
            dest = os.path.join(DOWNLOAD_DIR, f"{base}-{n}{ext}")
            n += 1
        self.config(cursor="watch")
        self.update_idletasks()
        try:
            shutil.copy2(src, dest)
        except OSError as e:
            messagebox.showerror("Download", f"Couldn't copy the file:\n{e}")
            return
        finally:
            self.config(cursor="")
        d["file"] = "downloads/" + os.path.basename(dest)
        d["size"] = os.path.getsize(dest)
        d["updated"] = datetime.now().strftime("%Y-%m-%d")
        if old != d["file"]:
            self.dl_forget_file(old)
        if not d.get("title") or d["title"] == "New download":
            self.dv_title.set(base.replace("-", " ").replace("_", " "))
        self.dl_show_file()
        self.dl_update_row()
        self.mark_dirty()

    def dl_remove_file(self):
        if self.dl_current is None:
            return
        d = self.data["downloads"][self.dl_current]
        old, d["file"], d["size"] = d.get("file"), "", 0
        self.dl_forget_file(old)
        self.dl_show_file()
        self.dl_update_row()
        self.mark_dirty()

    @staticmethod
    def dl_images(d):
        """A download's pictures. Older downloads have just one, in "image"."""
        imgs = [x for x in (d.get("images") or []) if x]
        if not imgs and d.get("image"):
            imgs = [d["image"]]
        return imgs

    @staticmethod
    def dl_set_images(d, imgs):
        d["images"] = list(imgs)
        d["image"] = imgs[0] if imgs else ""     # the cover; also keeps older pages/apps working

    def dl_refresh_images(self, select=0):
        self.dl_photo_list.delete(0, "end")
        imgs = self.dl_images(self.data["downloads"][self.dl_current]) if self.dl_current is not None else []
        for k, path in enumerate(imgs):
            self.dl_photo_list.insert("end", ("★ " if k == 0 else "    ") + os.path.basename(path))
        if imgs:
            self.dl_photo_list.selection_set(max(0, min(select, len(imgs) - 1)))
        self.dl_show_thumb()

    def dl_show_thumb(self):
        self.dl_thumb_lbl.config(image="", text="")
        self.dl_thumb = None
        sel = self.dl_photo_list.curselection()
        if not HAVE_PIL or self.dl_current is None or not sel:
            return
        imgs = self.dl_images(self.data["downloads"][self.dl_current])
        if sel[0] >= len(imgs):
            return
        try:
            im = Image.open(os.path.join(SITE_DIR, imgs[sel[0]]))
            im.thumbnail((110, 80))
            self.dl_thumb = ImageTk.PhotoImage(im)
            self.dl_thumb_lbl.config(image=self.dl_thumb)
        except Exception:
            self.dl_thumb_lbl.config(text="(no preview)")

    def dl_choose_image(self):
        if self.dl_current is None:
            return
        files = filedialog.askopenfilenames(title="Choose pictures",
                                            filetypes=[("Images", "*.jpg *.jpeg *.png *.webp *.gif"), ("All files", "*.*")])
        if not files:
            return
        d = self.data["downloads"][self.dl_current]
        imgs = self.dl_images(d)
        os.makedirs(IMAGE_DIR, exist_ok=True)
        for src in files:
            try:
                imgs.append(self.import_photo(src, "dl-" + slugify(d.get("title") or "download")))
            except Exception as e:
                messagebox.showerror("Picture", f"Couldn't use {os.path.basename(src)}:\n{e}")
        self.dl_set_images(d, imgs)
        self.dl_refresh_images(len(imgs) - 1)
        self.mark_dirty()

    def dl_image_to_front(self):
        sel = self.dl_photo_list.curselection()
        if self.dl_current is None or not sel:
            return
        d = self.data["downloads"][self.dl_current]
        imgs = self.dl_images(d)
        imgs.insert(0, imgs.pop(sel[0]))
        self.dl_set_images(d, imgs)
        self.dl_refresh_images(0)
        self.mark_dirty()

    def dl_remove_image(self):
        sel = self.dl_photo_list.curselection()
        if self.dl_current is None or not sel:
            return
        d = self.data["downloads"][self.dl_current]
        imgs = self.dl_images(d)
        imgs.pop(sel[0])
        self.dl_set_images(d, imgs)
        self.dl_refresh_images(sel[0])
        self.mark_dirty()


# ---------------------------------------------------------------------------
# Orders tab
# ---------------------------------------------------------------------------
class OrdersMixin:
    def _build_orders_tab(self):
        f = self.orders_tab
        self.cloud = None
        self.orders = []

        top = ttk.Frame(f)
        top.pack(fill="x")
        self.cloud_lbl = ttk.Label(top, text="", style="Muted.TLabel")
        self.cloud_lbl.pack(side="left")
        ttk.Button(top, text="⚙ Set up online orders", command=self.open_setup).pack(side="right")
        self.signin_btn = ttk.Button(top, text="Sign in", command=self.toggle_sign_in)
        self.signin_btn.pack(side="right", padx=6)
        ttk.Button(top, text="🔄 Refresh", command=self.refresh_orders).pack(side="right")

        fl = ttk.Frame(f)
        fl.pack(fill="x", pady=(10, 4))
        ttk.Label(fl, text="Show:").pack(side="left")
        self.v_filter = tk.StringVar(value="All open orders")
        cb = ttk.Combobox(fl, textvariable=self.v_filter, values=list(ORDER_FILTERS), state="readonly", width=22)
        cb.pack(side="left", padx=6)
        cb.bind("<<ComboboxSelected>>", lambda e: self.show_orders())

        tw = ttk.Frame(f)
        tw.pack(fill="both", expand=True)
        self.otree = ttk.Treeview(tw, columns=("date", "customer", "total", "status"),
                                  show="tree headings", selectmode="browse", height=7)
        for col, text, w in (("#0", "Order", 80), ("date", "Placed", 120), ("customer", "Customer", 170),
                             ("total", "Total", 80), ("status", "Status", 190)):
            self.otree.heading(col, text=text)
            self.otree.column(col, width=w, anchor="e" if col == "total" else "w")
        osb = ttk.Scrollbar(tw, orient="vertical", command=self.otree.yview)
        self.otree.configure(yscrollcommand=osb.set)
        self.otree.pack(side="left", fill="both", expand=True)
        osb.pack(side="right", fill="y")
        self.otree.bind("<<TreeviewSelect>>", lambda e: self.show_order_details())

        self.odetail = tk.Text(f, height=11, wrap="word", font=("Segoe UI", 10), relief="solid",
                               borderwidth=1, padx=10, pady=8, state="disabled")
        self.odetail.pack(fill="both", expand=True, pady=(8, 6))
        self.odetail.tag_configure("h", font=("Segoe UI", 12, "bold"))
        self.odetail.tag_configure("warn", foreground=PAL["warn"])
        self.odetail.tag_configure("muted", foreground=PAL["muted"])

        ab = ttk.Frame(f)
        ab.pack(fill="x")
        self.order_btns = {
            "approve": ttk.Button(ab, text="✅ Approve…", command=self.approve_order),
            "decline": ttk.Button(ab, text="❌ Decline…", command=self.decline_order),
            "paid": ttk.Button(ab, text="💰 Mark paid", command=self.mark_paid),
            "shipped": ttk.Button(ab, text="📦 Mark shipped…", command=self.mark_shipped),
            "email": ttk.Button(ab, text="✉ Email customer", command=self.email_customer),
            "delete": ttk.Button(ab, text="🗑 Delete", command=self.delete_order),
        }
        for k, b in self.order_btns.items():
            b.pack(side="right" if k == "delete" else "left", padx=(0, 6))

        self.connect_cloud()

    # ----- connection -----
    def firebase_config(self):
        fb = self.data["store"].get("firebase") or {}
        return fb if fb.get("apiKey") and fb.get("projectId") else None

    def connect_cloud(self):
        cfg = self.firebase_config()
        self.cloud = Cloud(cfg) if cfg else None
        self.update_cloud_ui()
        if self.cloud and self.cloud.signed_in:
            self.after(300, lambda: self.refresh_orders(quiet=True))

    def update_cloud_ui(self):
        if not self.cloud:
            self.cloud_lbl.config(text="Online orders aren't set up yet. Click \"⚙ Set up online orders\".")
            self.signin_btn.config(state="disabled", text="Sign in")
        elif self.cloud.signed_in:
            on = "ON" if self.data["store"].get("accounts_enabled") else "OFF (customers can't order yet)"
            self.cloud_lbl.config(text=f"Signed in as {self.cloud.email}  •  Accounts on website: {on}")
            self.signin_btn.config(state="normal", text="Sign out")
        else:
            self.cloud_lbl.config(text="Sign in with your owner account to see orders.")
            self.signin_btn.config(state="normal", text="Sign in")
        self.show_orders()

    def toggle_sign_in(self):
        if not self.cloud:
            return
        if self.cloud.signed_in:
            self.cloud.sign_out()
            self.orders = []
            self.update_cloud_ui()
            return
        email = simpledialog.askstring("Sign in", "Owner email:", parent=self,
                                       initialvalue=self.cloud.email or "")
        if not email:
            return
        pw = simpledialog.askstring("Sign in", "Password:", show="•", parent=self)
        if not pw:
            return
        try:
            self.cloud.sign_in(email.strip(), pw)
        except CloudError as e:
            messagebox.showerror("Sign in", str(e))
            return
        owner = (self.data["store"].get("firebase") or {}).get("owner_uid")
        if owner and owner != self.cloud.uid:
            messagebox.showwarning("Sign in", "That isn't the owner account you set up, so you won't be able to "
                                   "see orders. Sign in with your owner account, or redo the rules in Setup.")
        self.update_cloud_ui()
        self.refresh_orders()

    def cloud_call(self, fn, *args):
        """Runs a Firebase call with a busy cursor. Returns (ok, result)."""
        self.config(cursor="watch")
        self.update_idletasks()
        try:
            return True, fn(*args)
        except CloudError as e:
            messagebox.showerror("Orders", str(e))
            self.update_cloud_ui()
            return False, None
        finally:
            self.config(cursor="")

    # ----- list -----
    def refresh_orders(self, quiet=False):
        if not self.cloud or not self.cloud.signed_in:
            if not quiet:
                self.update_cloud_ui()
            return
        if quiet:
            try:
                self.orders = self.cloud.list_orders()
            except CloudError:
                return
        else:
            ok, res = self.cloud_call(self.cloud.list_orders)
            if not ok:
                return
            self.orders = res
        self.show_orders()

    def show_orders(self):
        keep = self.otree.selection()
        self.otree.delete(*self.otree.get_children())
        wanted = ORDER_FILTERS.get(self.v_filter.get())
        for o in self.orders:
            if wanted is not None and o.get("status") not in wanted:
                continue
            sym = o.get("currency_symbol", "$")
            total = o.get("amount_due", o.get("subtotal", 0)) or 0
            self.otree.insert("", "end", iid=o["id"], text=short_id(o["id"]),
                              values=(nice_time(o.get("created")), o.get("name") or o.get("email", ""),
                                      f"{sym}{float(total):.2f}", ORDER_STATUS.get(o.get("status"), o.get("status"))))
        if keep and self.otree.exists(keep[0]):
            self.otree.selection_set(keep[0])
        new = sum(1 for o in self.orders if o.get("status") == "pending")
        self.tabs.tab(self.orders_tab, text=f"  Orders ({new} new)  " if new else "  Orders  ")
        self.show_order_details()

    def selected_order(self):
        sel = self.otree.selection()
        return next((o for o in self.orders if sel and o["id"] == sel[0]), None)

    def show_order_details(self):
        o = self.selected_order()
        t = self.odetail
        t.config(state="normal")
        t.delete("1.0", "end")
        st = o.get("status") if o else None
        for k, b in self.order_btns.items():
            allowed = {
                "approve": st == "pending", "decline": st in ("pending", "approved"),
                "paid": st == "approved", "shipped": st == "paid",
                "email": bool(o), "delete": bool(o),
            }[k]
            b.config(state="normal" if allowed else "disabled")
        if not o:
            if self.cloud and self.cloud.signed_in:
                t.insert("end", "Select an order to see its details." if self.orders else "No orders yet.", "muted")
            t.config(state="disabled")
            return

        sym = o.get("currency_symbol", "$")
        t.insert("end", f"Order {short_id(o['id'])}   ", "h")
        t.insert("end", ORDER_STATUS.get(st, st) + "\n", "muted")
        t.insert("end", f"Placed {nice_time(o.get('created'))}\n\n", "muted")
        t.insert("end", f"{o.get('name', '')}  <{o.get('email', '')}>\n")
        t.insert("end", (o.get("address") or "(no address)") + "\n\n")
        if o.get("notes"):
            t.insert("end", "Customer notes: ", "h")
            t.insert("end", o["notes"] + "\n\n")

        by_id = {p.get("id"): p for p in self.data["products"]}
        computed = 0.0
        for it in o.get("items", []):
            qty = int(it.get("qty", 1))
            price = float(it.get("price", 0))
            computed += qty * price
            opt = f" ({it['option']})" if it.get("option") else ""
            t.insert("end", f"  {qty} × {it.get('name')}{opt}  —  {sym}{price * qty:.2f}\n")
            p = by_id.get(it.get("id"))
            if not p:
                t.insert("end", "      ⚠ this item isn't in your store anymore\n", "warn")
            elif abs(float(p.get("price") or 0) - price) > 0.005:
                t.insert("end", f"      ⚠ your store price is {sym}{float(p.get('price') or 0):.2f}\n", "warn")
        subtotal = float(o.get("subtotal", 0) or 0)
        t.insert("end", f"\nSubtotal: {sym}{subtotal:.2f}\n", "h")
        if abs(subtotal - computed) > 0.005:
            t.insert("end", f"⚠ Items add up to {sym}{computed:.2f}. Double-check before approving.\n", "warn")
        if o.get("amount_due") is not None:
            t.insert("end", f"Amount due: {sym}{float(o['amount_due']):.2f}\n")
        if o.get("pay_link"):
            t.insert("end", f"Payment link: {o['pay_link']}\n", "muted")
        if o.get("seller_message"):
            t.insert("end", f"Your message: {o['seller_message']}\n", "muted")
        if o.get("tracking"):
            t.insert("end", f"Tracking: {o['tracking']}\n", "muted")
        if st == "approved":
            t.insert("end", f"\nWhen the PayPal payment arrives (note should say {short_id(o['id'])}), click \"Mark paid\".\n", "muted")
        t.config(state="disabled")

    # ----- actions -----
    def set_order(self, o, fields, msg):
        ok, _ = self.cloud_call(self.cloud.update_order, o["id"], fields)
        if ok:
            o.update(fields)
            self.show_orders()
            self.status.config(text=f"✓ {short_id(o['id'])} {msg}")

    def approve_order(self):
        o = self.selected_order()
        if o and o.get("status") == "pending":
            ApproveDialog(self, o)

    def decline_order(self):
        o = self.selected_order()
        if not o:
            return
        reason = simpledialog.askstring("Decline order", f"Decline {short_id(o['id'])}?\n\n"
                                        "Optional message the customer will see (e.g. why):", parent=self)
        if reason is None:
            return
        self.set_order(o, {"status": "declined", "seller_message": reason.strip()}, "declined")

    def mark_paid(self):
        o = self.selected_order()
        if o and messagebox.askyesno("Mark paid", f"Have you received the payment for {short_id(o['id'])}?"):
            self.set_order(o, {"status": "paid"}, "marked paid")

    def mark_shipped(self):
        o = self.selected_order()
        if not o:
            return
        tracking = simpledialog.askstring("Mark shipped", "Tracking number (optional):", parent=self)
        if tracking is None:
            return
        self.set_order(o, {"status": "shipped", "tracking": tracking.strip()}, "marked shipped")

    def email_customer(self):
        o = self.selected_order()
        if o and o.get("email"):
            subject = urllib.parse.quote(f"Your order {short_id(o['id'])}")
            webbrowser.open(f"mailto:{o['email']}?subject={subject}")

    def delete_order(self):
        o = self.selected_order()
        if not o or not messagebox.askyesno(
                "Delete order", f"Permanently delete order {short_id(o['id'])}? This can't be undone.\n\n"
                "(The customer will no longer see it either.)"):
            return
        ok, _ = self.cloud_call(self.cloud.delete_order, o["id"])
        if ok:
            self.orders.remove(o)
            self.show_orders()

    def open_setup(self):
        SetupDialog(self)


class ApproveDialog(tk.Toplevel):
    def __init__(self, app, order):
        super().__init__(app)
        self.app, self.o = app, order
        self.title(f"Approve order {short_id(order['id'])}")
        self.transient(app)
        self.resizable(False, False)
        store = app.data["store"]
        self.sym = order.get("currency_symbol") or store.get("currency_symbol", "$")
        self.code = (order.get("currency_code") or store.get("currency_code") or "USD").upper()
        self.pp = re.sub(r"^(https?://)?(www\.)?paypal\.me/|^@", "", (store.get("paypal_me") or "").strip()).split("/")[0]

        f = ttk.Frame(self, padding=16)
        f.pack(fill="both", expand=True)
        f.columnconfigure(1, weight=1)
        ttk.Label(f, text=f"Items subtotal: {self.sym}{float(order.get('subtotal', 0)):.2f}").grid(row=0, column=0, columnspan=2, sticky="w")

        ttk.Label(f, text="Amount to charge").grid(row=1, column=0, sticky="w", pady=(12, 4), padx=(0, 10))
        self.v_amount = tk.StringVar(value=f"{float(order.get('subtotal', 0)):.2f}")
        ttk.Entry(f, textvariable=self.v_amount, width=12).grid(row=1, column=1, sticky="w", pady=(12, 4))
        ttk.Label(f, text="Add shipping here if you charge it.", style="Muted.TLabel").grid(row=2, column=1, sticky="w")

        ttk.Label(f, text="Payment link").grid(row=3, column=0, sticky="w", pady=(12, 4))
        self.v_link = tk.StringVar()
        ttk.Entry(f, textvariable=self.v_link, width=52).grid(row=3, column=1, sticky="ew", pady=(12, 4))
        hint = ("Filled in from your PayPal.me. You can paste a PayPal invoice link instead."
                if self.pp else "Paste a PayPal (or other) payment link, or set your PayPal.me in Store settings.")
        ttk.Label(f, text=hint, style="Muted.TLabel").grid(row=4, column=1, sticky="w")

        ttk.Label(f, text="Message to customer").grid(row=5, column=0, sticky="nw", pady=(12, 4))
        self.msg = tk.Text(f, height=3, width=52, wrap="word", font=("Segoe UI", 10), relief="solid", borderwidth=1)
        self.msg.grid(row=5, column=1, sticky="ew", pady=(12, 4))
        ttk.Label(f, text="Optional, e.g. \"Thanks! Ships within 5 days.\"", style="Muted.TLabel").grid(row=6, column=1, sticky="w")

        b = ttk.Frame(f)
        b.grid(row=7, column=0, columnspan=2, sticky="e", pady=(16, 0))
        ttk.Button(b, text="Cancel", command=self.destroy).pack(side="right")
        ttk.Button(b, text="✅ Approve", style="Big.TButton", command=self.ok).pack(side="right", padx=8)

        self.link_edited = False
        self.auto_link()
        self.v_amount.trace_add("write", lambda *a: self.auto_link())
        self.v_link.trace_add("write", lambda *a: self.mark_edited())
        self.grab_set()

    def amount(self):
        try:
            return round(float(self.v_amount.get().strip().lstrip("$£€").replace(",", ".")), 2)
        except ValueError:
            return None

    def auto_link(self):
        if self.link_edited or not self.pp:
            return
        a = self.amount()
        self._setting = True
        self.v_link.set(f"https://paypal.me/{self.pp}/{a:.2f}{self.code}" if a is not None else "")
        self._setting = False

    def mark_edited(self):
        if not getattr(self, "_setting", False):
            self.link_edited = True

    def ok(self):
        a = self.amount()
        if a is None or a <= 0:
            messagebox.showerror("Approve", "Please enter the amount to charge.", parent=self)
            return
        link = self.v_link.get().strip()
        if link and not link.startswith("https://"):
            messagebox.showerror("Approve", "The payment link should start with https://", parent=self)
            return
        if not link and not messagebox.askyesno(
                "Approve", "There's no payment link, so the customer will be told you'll email payment "
                "details. Approve anyway?", parent=self):
            return
        message = self.msg.get("1.0", "end-1c").strip()
        self.destroy()
        self.app.set_order(self.o, {
            "status": "approved", "amount_due": a, "pay_link": link, "seller_message": message,
        }, "approved. The customer can pay now.")


class SetupDialog(tk.Toplevel):
    """One-time setup: Firebase config, owner account, database rules."""

    def __init__(self, app):
        super().__init__(app)
        self.app = app
        self.title("Set up online orders")
        self.geometry(f"760x{min(680, self.winfo_screenheight() - 120)}")
        self.minsize(600, 420)
        self.transient(app)
        store = app.data["store"]
        fb = dict(store.get("firebase") or {})

        canvas_frame = ttk.Frame(self, padding=16)
        canvas_frame.pack(fill="both", expand=True)
        f = canvas_frame
        f.columnconfigure(0, weight=1)

        ttk.Label(f, text="Step 1: Firebase config", style="Title.TLabel").grid(row=0, column=0, sticky="w")
        ttk.Label(f, text="In the Firebase console: ⚙ Project settings → Your apps → </> Web app → copy the "
                          "firebaseConfig = { … } part and paste it here.", style="Muted.TLabel",
                  wraplength=700).grid(row=1, column=0, sticky="w")
        self.cfg_text = tk.Text(f, height=7, font=("Consolas", 9), relief="solid", borderwidth=1)
        self.cfg_text.grid(row=2, column=0, sticky="ew", pady=6)
        if fb.get("apiKey"):
            self.cfg_text.insert("1.0", "const firebaseConfig = {\n" + "".join(
                f'  {k}: "{fb.get(k, "")}",\n' for k in ("apiKey", "authDomain", "projectId", "appId")) + "};")

        ttk.Label(f, text="Step 2: Your owner account", style="Title.TLabel").grid(row=3, column=0, sticky="w", pady=(10, 0))
        ttk.Label(f, text="This is the login you'll use in the Store Editor to manage orders. Only this "
                          "account can approve orders.", style="Muted.TLabel", wraplength=700).grid(row=4, column=0, sticky="w")
        acc = ttk.Frame(f)
        acc.grid(row=5, column=0, sticky="w", pady=6)
        ttk.Label(acc, text="Email").grid(row=0, column=0, padx=(0, 6))
        self.v_email = tk.StringVar(value=(app.cloud.email if app.cloud and app.cloud.email else store.get("contact_email", "")))
        ttk.Entry(acc, textvariable=self.v_email, width=30).grid(row=0, column=1)
        ttk.Label(acc, text="Password").grid(row=0, column=2, padx=(12, 6))
        self.v_pw = tk.StringVar()
        ttk.Entry(acc, textvariable=self.v_pw, show="•", width=18).grid(row=0, column=3)
        ab = ttk.Frame(f)
        ab.grid(row=6, column=0, sticky="w")
        ttk.Button(ab, text="Create owner account", command=lambda: self.connect(True)).pack(side="left")
        ttk.Button(ab, text="I already have one: sign in", command=lambda: self.connect(False)).pack(side="left", padx=6)
        self.acc_lbl = ttk.Label(ab, text="", style="Muted.TLabel")
        self.acc_lbl.pack(side="left", padx=6)

        r3 = ttk.Frame(f)
        r3.grid(row=7, column=0, sticky="ew", pady=(10, 0))
        ttk.Label(r3, text="Step 3: Database rules", style="Title.TLabel").pack(side="left")
        self.copy_btn = ttk.Button(r3, text="📋 Copy rules", command=self.copy_rules)
        self.copy_btn.pack(side="left", padx=12)
        ttk.Label(f, text="Copy these and paste them in Firebase console → Databases & Storage → Firestore → Rules "
                          "(replace everything), then click Publish.", style="Muted.TLabel",
                  wraplength=700).grid(row=8, column=0, sticky="w")
        self.rules = tk.Text(f, height=5, font=("Consolas", 9), relief="solid", borderwidth=1)
        self.rules.grid(row=9, column=0, sticky="nsew", pady=6)
        f.rowconfigure(9, weight=1)

        self.v_on = tk.BooleanVar(value=bool(store.get("accounts_enabled")))
        ttk.Checkbutton(f, text="Turn on accounts & online orders on my website (takes effect when you Publish)",
                        variable=self.v_on).grid(row=11, column=0, sticky="w", pady=(14, 0))

        b = ttk.Frame(f)
        b.grid(row=12, column=0, sticky="e", pady=(12, 0))
        ttk.Button(b, text="Save", style="Big.TButton", command=self.save).pack(side="right")

        self.owner_uid = fb.get("owner_uid") or (app.cloud.uid if app.cloud else None)
        self.show_rules()
        self.grab_set()

    def config_from_box(self):
        return parse_firebase_config(self.cfg_text.get("1.0", "end"))

    def show_rules(self):
        self.rules.config(state="normal")
        self.rules.delete("1.0", "end")
        if self.owner_uid:
            self.rules.insert("1.0", RULES_TEMPLATE.replace("OWNER_UID", self.owner_uid))
            self.copy_btn.config(state="normal")
            self.acc_lbl.config(text="✓ Owner account connected")
        else:
            self.rules.insert("1.0", "(Finish step 2 first. Your rules will appear here.)")
            self.copy_btn.config(state="disabled")
        self.rules.config(state="disabled")

    def connect(self, create):
        cfg = self.config_from_box()
        if not cfg:
            messagebox.showerror("Setup", "Step 1: that doesn't look like a Firebase config. It should contain "
                                 "apiKey and projectId.", parent=self)
            return
        email, pw = self.v_email.get().strip(), self.v_pw.get()
        if not email or not pw:
            messagebox.showerror("Setup", "Enter an email and password for your owner account.", parent=self)
            return
        cloud = Cloud(cfg)
        self.config(cursor="watch")
        self.update_idletasks()
        try:
            cloud.sign_in(email, pw, create=create)
        except CloudError as e:
            messagebox.showerror("Setup", str(e), parent=self)
            return
        finally:
            self.config(cursor="")
        self.app.cloud = cloud
        self.owner_uid = cloud.uid
        self.v_pw.set("")
        self.show_rules()

    def copy_rules(self):
        self.clipboard_clear()
        self.clipboard_append(self.rules.get("1.0", "end-1c"))
        self.copy_btn.config(text="✓ Copied! Now paste them in Firebase")

    def save(self):
        cfg = self.config_from_box()
        store = self.app.data["store"]
        if cfg:
            if self.owner_uid:
                cfg["owner_uid"] = self.owner_uid
            store["firebase"] = cfg
        elif self.cfg_text.get("1.0", "end").strip():
            messagebox.showerror("Setup", "Step 1: that doesn't look like a Firebase config.", parent=self)
            return
        if self.v_on.get() and not (cfg and self.owner_uid):
            messagebox.showerror("Setup", "Finish steps 1–3 before turning on online orders.", parent=self)
            return
        store["accounts_enabled"] = self.v_on.get()
        self.app.mark_dirty()
        self.app.save()
        self.destroy()
        self.app.connect_cloud()
        if self.v_on.get():
            messagebox.showinfo("Setup", "Saved! Click \"🚀 Publish to website\" to turn on accounts and the cart "
                                "on your live store.", parent=self.app)


# ---------------------------------------------------------------------------
# The app
# ---------------------------------------------------------------------------
MODEL_SOURCES = {
    "": "Don't say",
    "original": "I designed it",
    "community": "Free community model",
}

ITEM_FIELDS = {
    "name": "name", "price": "price", "category": "category", "subcategory": "subcategory",
    "description": "description", "images": "photos", "options_label": "options label",
    "options": "options", "buy_link": "payment link", "model_source": "model", "designer": "designer",
    "model_link": "model link", "in_stock": "in stock", "coming_soon": "coming soon",
    "featured": "featured", "hidden": "hidden", "added": "date added",
}
TL_FIELDS = {
    "title": "title", "description": "description", "video": "video file",
    "youtube": "YouTube link", "product": "linked item", "hidden": "hidden",
}
DL_FIELDS = {
    "title": "title", "category": "category", "description": "description", "file": "file",
    "url": "link", "version": "version", "license": "license", "image": "cover picture", "images": "pictures", "hidden": "hidden",
    "size": "file size", "updated": "date",
}
STORE_FIELDS = {
    "name": "shop name", "tagline": "tagline", "about": "about text", "contact_email": "contact email",
    "currency_symbol": "currency symbol", "currency_code": "currency code", "paypal_me": "PayPal.me",
    "links": "links", "accounts_enabled": "online orders", "firebase": "Firebase setup",
    "logo": "logo", "icon": "small logo", "catalog_mode": "catalog only", "catalog_show_prices": "show prices",
    "chat_enabled": "chat button", "chat_email_alerts": "chat emails", "new_days": "\"New\" badge days",
    "license_url": "commercial license link",
}


def _short(v, n=40):
    if isinstance(v, bool):
        return "yes" if v else "no"
    if isinstance(v, (list, dict)):
        return f"{len(v)} item(s)" if isinstance(v, list) else "…"
    s = " ".join(str(v if v is not None else "").split())
    return (s[: n - 1] + "…") if len(s) > n else (s or "(empty)")


def _money(x):
    try:
        return f"{float(x):.2f}"
    except (TypeError, ValueError):
        return _short(x, 12)


def _field_changes(old, new, labels):
    """Returns a readable list like ['price $5 → $6', 'description']."""
    out = []
    for key in list(labels) + [k for k in {**old, **new} if k not in labels and k != "id"]:
        a, b = old.get(key), new.get(key)
        if (a or None) == (b or None) or a == b:
            continue
        label = labels.get(key, key)
        if isinstance(a, bool) or isinstance(b, bool):
            a, b = bool(a), bool(b)
        if key == "model_source":
            out.append(f"model: {MODEL_SOURCES.get(a or '', a)} → {MODEL_SOURCES.get(b or '', b)}")
            continue
        if key == "price":
            out.append(f"price: {_money(a)} → {_money(b)}")
            continue
        if key in ("description", "about", "firebase", "options", "links", "images"):
            if key == "images":
                d = len(b or []) - len(a or [])
                label += f" ({'+' if d > 0 else ''}{d})" if d else " (changed)"
            out.append(label)
        else:
            out.append(f"{label}: {_short(a, 24)} → {_short(b, 24)}")
    return out


class ChangesMixin:
    """The 'Unpublished changes' tab: what's different from the live website."""

    def _build_changes_tab(self):
        f = self.changes_tab
        top = ttk.Frame(f)
        top.pack(fill="x")
        ttk.Label(top, text="Not on the website yet", style="Title.TLabel").pack(side="left")
        ttk.Button(top, text="↻ Refresh", command=self.refresh_changes).pack(side="right")
        ttk.Button(top, text="🚀 Publish these", command=self.publish).pack(side="right", padx=6)
        self.changes_summary = ttk.Label(f, text="", style="Muted.TLabel", wraplength=620, justify="left")
        self.changes_summary.pack(anchor="w", pady=(4, 8))

        wrap = ttk.Frame(f)
        wrap.pack(fill="both", expand=True)
        self.changes_tree = ttk.Treeview(wrap, columns=("detail",), show="tree headings", selectmode="none")
        self.changes_tree.heading("#0", text="Change")
        self.changes_tree.heading("detail", text="Details")
        self.changes_tree.column("#0", width=260)
        self.changes_tree.column("detail", width=380)
        sb = ttk.Scrollbar(wrap, orient="vertical", command=self.changes_tree.yview)
        self.changes_tree.configure(yscrollcommand=sb.set)
        self.changes_tree.pack(side="left", fill="both", expand=True)
        sb.pack(side="right", fill="y")

        self.tabs.bind("<<NotebookTabChanged>>", self._on_tab_changed, add="+")

    def _on_tab_changed(self, _e=None):
        try:
            if self.tabs.select() == str(self.changes_tab):
                self.refresh_changes()
        except tk.TclError:
            pass

    def _published_ref(self):
        """The last version that made it to GitHub, or None if nothing has been published."""
        for ref in ("origin/main", "@{u}"):
            if git("rev-parse", "--verify", "--quiet", ref)[0]:
                return ref
        return None

    def collect_changes(self):
        """Returns (groups, note). groups = [(group_title, [(what, detail), ...]), ...]"""
        if not os.path.isdir(os.path.join(SITE_DIR, ".git")):
            return [], "This folder isn't connected to GitHub yet — click Publish to set that up."
        ref = self._published_ref()
        if ref is None:
            return [], "Nothing has been published yet — your whole store will be uploaded the first time you click Publish."

        ok, txt = git("show", f"{ref}:products.json")
        try:
            live = fill_defaults(json.loads(txt)) if ok else {}
        except ValueError:
            live = {}
        cur = self.data
        groups = []

        # ----- items -----
        def key(p):
            return p.get("id") or slugify(p.get("name"))
        old_items = {key(p): p for p in live.get("products", [])}
        new_items = {key(p): p for p in cur.get("products", [])}
        rows = []
        for k, p in new_items.items():
            if k not in old_items:
                rows.append(("➕ New item: " + p.get("name", "?"), _money(p.get("price")) if p.get("price") not in (None, "") else ""))
            else:
                ch = _field_changes(old_items[k], p, ITEM_FIELDS)
                if ch:
                    rows.append(("✏️ Changed: " + p.get("name", "?"), ", ".join(ch)))
        for k, p in old_items.items():
            if k not in new_items:
                rows.append(("🗑 Deleted item: " + p.get("name", "?"), ""))
        same = [k for k in new_items if k in old_items]
        if [k for k in old_items if k in new_items] != same:
            rows.append(("↕ Item order changed", ""))
        if rows:
            groups.append(("Items", rows))

        # ----- store settings -----
        ch = _field_changes(live.get("store", {}), cur.get("store", {}), STORE_FIELDS)
        if ch:
            groups.append(("Store settings", [("✏️ " + c.split(":")[0].capitalize(), c.split(":", 1)[1].strip() if ":" in c else "")
                                              for c in ch]))

        # ----- timelapses -----
        def tkey(t):
            return t.get("video") or t.get("youtube") or t.get("title", "")
        old_tl = {tkey(t): t for t in live.get("timelapses", [])}
        new_tl = {tkey(t): t for t in cur.get("timelapses", [])}
        rows = []
        for k, t in new_tl.items():
            if k not in old_tl:
                rows.append(("➕ New timelapse: " + (t.get("title") or "untitled"), ""))
            else:
                ch = _field_changes(old_tl[k], t, TL_FIELDS)
                if ch:
                    rows.append(("✏️ Changed: " + (t.get("title") or "untitled"), ", ".join(ch)))
        for k, t in old_tl.items():
            if k not in new_tl:
                rows.append(("🗑 Removed timelapse: " + (t.get("title") or "untitled"), ""))
        if rows:
            groups.append(("Timelapses", rows))

        # ----- downloads -----
        def dkey(d):
            return d.get("id") or d.get("file") or d.get("url") or d.get("title", "")
        old_dl = {dkey(d): d for d in live.get("downloads", [])}
        new_dl = {dkey(d): d for d in cur.get("downloads", [])}
        rows = []
        for k, d in new_dl.items():
            if k not in old_dl:
                rows.append(("➕ New download: " + (d.get("title") or "untitled"), d.get("file") or d.get("url") or ""))
            else:
                ch = _field_changes(old_dl[k], d, DL_FIELDS)
                if ch:
                    rows.append(("✏️ Changed: " + (d.get("title") or "untitled"), ", ".join(ch)))
        for k, d in old_dl.items():
            if k not in new_dl:
                rows.append(("🗑 Removed download: " + (d.get("title") or "untitled"), ""))
        if rows:
            groups.append(("Downloads", rows))

        # ----- files (photos, videos, website code) -----
        files = {}
        ok, out = git("diff", "--name-status", "--no-renames", ref)
        for line in out.splitlines() if ok else []:
            parts = line.split("\t")
            if len(parts) == 2:
                files[parts[1]] = parts[0][:1]
        ok, out = git("ls-files", "--others", "--exclude-standard")
        for name in out.splitlines() if ok else []:
            files[name] = "A"
        rows = []
        verbs = {"A": "Added", "M": "Updated", "D": "Removed"}
        for name in sorted(files):
            if name in ("products.json",):
                continue
            low = name.lower()
            if low.startswith("images/"):
                kind = "photo / logo"
            elif low.startswith("videos/"):
                kind = "video"
            elif low.startswith("downloads/"):
                kind = "download file"
            elif low.endswith((".html", ".css", ".js")):
                kind = "website page / code"
            elif low.endswith((".pyw", ".py", ".md")):
                kind = "editor / guide file"
            else:
                kind = "file"
            rows.append((f"{verbs.get(files[name], 'Changed')} {kind}", name))
        if rows:
            groups.append(("Files", rows))

        note = "Includes edits you haven't saved yet — Publish saves them first." if self.dirty else ""
        return groups, note

    def refresh_changes(self):
        try:
            groups, note = self.collect_changes()
        except Exception as e:  # never let this tab break the editor
            groups, note = [], f"Couldn't check for changes: {e}"
        t = self.changes_tree
        t.delete(*t.get_children())
        total = sum(len(r) for _, r in groups)
        for title, rows in groups:
            g = t.insert("", "end", text=f"{title}  ({len(rows)})", open=True)
            for what, detail in rows:
                t.insert(g, "end", text=what, values=(detail,))
        if total:
            msg = f"{total} change{'s' if total != 1 else ''} waiting to go live. Click Publish to upload them."
        elif note:
            msg = ""
        else:
            msg = "✓ Everything is published — the website matches what you have here."
        self.changes_summary.config(text="  ".join(x for x in (msg, note) if x))
        self.tabs.tab(self.changes_tab, text=f"  Unpublished ({total})  " if total else "  Unpublished  ")


# ===================== Facebook Page posts =====================
# The Page key is kept on this computer only (in your Windows user folder), never on the website.
GRAPH_URL = os.environ.get("STORE_EDITOR_GRAPH_URL", "https://graph.facebook.com").rstrip("/")
FB_FILE = os.path.join(os.path.dirname(SESSION_FILE), "facebook.json")
FB_APPS_URL = "https://developers.facebook.com/apps/"
FB_EXPLORER_URL = "https://developers.facebook.com/tools/explorer/"


def fb_load():
    try:
        with open(FB_FILE, encoding="utf-8") as f:
            cfg = json.load(f)
            return cfg if isinstance(cfg, dict) else {}
    except (OSError, ValueError):
        return {}


def fb_save(cfg):
    os.makedirs(os.path.dirname(FB_FILE), exist_ok=True)
    tmp = FB_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(cfg, f, indent=1)
    os.replace(tmp, FB_FILE)


def fb_error_text(err, code=None):
    c = err.get("code")
    msg = err.get("message") or (f"HTTP {code}" if code else "unknown error")
    if c == 190:
        return ("Facebook says the key isn't valid any more (it may have expired or been removed). "
                "Make a fresh token in the Graph API Explorer and connect again (Facebook tab).\n\n(" + msg + ")")
    if c in (10, 200) or (isinstance(c, int) and 200 <= c < 300):
        return ("Facebook didn't allow this. When you make the key, tick pages_manage_posts, pages_read_engagement "
                "and pages_show_list, and allow your Page when Facebook asks.\n\n(" + msg + ")")
    if c == 101 or "client secret" in msg.lower() or "client_secret" in msg or "app secret" in msg.lower():
        return "The App ID or App secret doesn't look right. Copy them again from App settings → Basic.\n\n(" + msg + ")"
    return "Facebook said: " + msg


def graph(method, path, params=None, files=None):
    """Calls the Facebook Graph API. files = {"source": local path} sends a photo."""
    url = GRAPH_URL + "/" + path.lstrip("/")
    params = {k: str(v) for k, v in (params or {}).items() if v is not None}
    headers, data = {}, None
    if method == "GET":
        url += "?" + urllib.parse.urlencode(params)
    elif files:
        boundary = "----StoreEditor" + str(int(time.time() * 1000))
        parts = []
        for k, v in params.items():
            parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n'.encode()
                         + v.encode("utf-8") + b"\r\n")
        for k, path_ in files.items():
            mime = mimetypes.guess_type(path_)[0] or "application/octet-stream"
            with open(path_, "rb") as fh:
                body = fh.read()
            parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"; '
                         f'filename="{os.path.basename(path_)}"\r\nContent-Type: {mime}\r\n\r\n'.encode()
                         + body + b"\r\n")
        parts.append(f"--{boundary}--\r\n".encode())
        data = b"".join(parts)
        headers["Content-Type"] = "multipart/form-data; boundary=" + boundary
    else:
        data = urllib.parse.urlencode(params).encode()
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            err = json.loads(e.read()).get("error") or {}
        except Exception:
            err = {}
        raise CloudError(fb_error_text(err, e.code))
    except urllib.error.URLError:
        raise CloudError("Couldn't reach Facebook. Check your internet connection and try again.")


def fb_pages(app_id, app_secret, user_token):
    """Swaps the short-lived token from the Graph API Explorer for Page keys that don't expire."""
    r = graph("GET", "oauth/access_token", {"grant_type": "fb_exchange_token", "client_id": app_id.strip(),
                                            "client_secret": app_secret.strip(),
                                            "fb_exchange_token": user_token.strip()})
    long_token = r.get("access_token")
    if not long_token:
        raise CloudError("Facebook didn't send back a key. Make a new token in the Graph API Explorer and try again.")
    r = graph("GET", "me/accounts", {"fields": "id,name,access_token", "limit": 100, "access_token": long_token})
    return [p for p in r.get("data", []) if p.get("access_token")]


def parse_when(s):
    try:
        d = datetime.fromisoformat(str(s).replace("Z", "+00:00"))
        return d if d.tzinfo else d.astimezone()
    except ValueError:
        return None


def site_url():
    ok, url = git("remote", "get-url", "origin")
    m = re.search(r"github\.com[/:]([^/]+)/([^/]+?)(?:\.git)?$", url.strip()) if ok else None
    if not m:
        return ""
    user, repo = m.group(1), m.group(2)
    if repo.lower() == f"{user.lower()}.github.io":
        return f"https://{user.lower()}.github.io/"
    return f"https://{user.lower()}.github.io/{repo}/"


def item_link(site, p):
    return (site + "index.html#item-" + urllib.parse.quote(str(p.get("id", "")))) if site else ""


def fb_caption(store, p, link):
    lines = [f"✨ New in the shop: {p.get('name', '').strip()}"]
    show_price = not store.get("catalog_mode") or store.get("catalog_show_prices", True) is not False
    try:
        price = float(p.get("price") or 0)
    except (TypeError, ValueError):
        price = 0
    if show_price and price > 0:
        lines.append(f"{store.get('currency_symbol', '$')}{price:.2f}")
    desc = re.sub(r"\s+", " ", str(p.get("description") or "")).strip()
    if len(desc) > 300:
        desc = desc[:300].rsplit(" ", 1)[0].rstrip(",.;:") + "…"
    text = "\n".join(lines)
    if desc:
        text += "\n\n" + desc
    if link:
        text += "\n\nSee it here 👉 " + link
    return text


def fb_candidates(products, cfg, everything=False):
    """Items that can be posted. Normally only the ones not posted (or skipped) yet."""
    done = cfg.get("posted", {})
    out = []
    for p in products:
        if not p.get("id") or p.get("hidden") or p.get("coming_soon"):
            continue
        if everything or p["id"] not in done:
            out.append(p)
    return out


def fb_post(cfg, p, message):
    """Posts one item to the Page: its first photo with the text, or just the text. Returns the post id."""
    page, key = cfg["page_id"], cfg["token"]
    img = (p.get("images") or [""])[0]
    path = os.path.join(SITE_DIR, img) if img and not img.startswith("http") else ""
    if img.startswith("http"):
        r = graph("POST", f"{page}/photos", {"url": img, "message": message, "access_token": key})
    elif path and os.path.isfile(path):
        r = graph("POST", f"{page}/photos", {"message": message, "access_token": key}, files={"source": path})
    else:
        r = graph("POST", f"{page}/feed", {"message": message, "access_token": key})
    return r.get("post_id") or r.get("id") or ""


class FacebookConnectDialog(tk.Toplevel):
    def __init__(self, app):
        super().__init__(app)
        self.app = app
        self.title("Connect your Facebook Page")
        self.transient(app)
        self.minsize(560, 400)
        f = ttk.Frame(self, padding=16)
        f.pack(fill="both", expand=True)
        f.columnconfigure(1, weight=1)
        ttk.Label(f, text="Connect your Facebook Page", style="Title.TLabel").grid(row=0, column=0, columnspan=3, sticky="w")
        steps = (
            "One-time setup, about 15 minutes. Full steps are in HOW-TO.md → \"Facebook posts\".\n\n"
            "1. On Meta for Developers, make an app (use case: \"Manage everything on your Page\"). "
            "Copy its App ID and App secret from App settings → Basic.\n"
            "2. In the Graph API Explorer pick that app, add the permissions pages_manage_posts, "
            "pages_read_engagement and pages_show_list, click Generate Access Token, allow your Page, "
            "and copy the token.\n"
            "3. Paste all three below and click Connect. The App secret is only used once and isn't saved.")
        ttk.Label(f, text=steps, wraplength=620, justify="left").grid(row=1, column=0, columnspan=3, sticky="w", pady=(6, 8))
        links = ttk.Frame(f)
        links.grid(row=2, column=0, columnspan=3, sticky="w", pady=(0, 10))
        ttk.Button(links, text="Open Meta for Developers", command=lambda: webbrowser.open(FB_APPS_URL)).pack(side="left")
        ttk.Button(links, text="Open Graph API Explorer", command=lambda: webbrowser.open(FB_EXPLORER_URL)).pack(side="left", padx=6)
        self.v_app = tk.StringVar()
        self.v_secret = tk.StringVar()
        self.v_token = tk.StringVar()
        for r, (text, var, hide) in enumerate((("App ID", self.v_app, False), ("App secret", self.v_secret, True),
                                               ("Access token", self.v_token, True)), start=3):
            ttk.Label(f, text=text).grid(row=r, column=0, sticky="w", pady=4, padx=(0, 10))
            ttk.Entry(f, textvariable=var, show="•" if hide else "").grid(row=r, column=1, columnspan=2, sticky="ew", pady=4)
        self.msg = ttk.Label(f, text="", style="Muted.TLabel", wraplength=620, justify="left")
        self.msg.grid(row=6, column=0, columnspan=3, sticky="w", pady=(8, 0))
        bb = ttk.Frame(f)
        bb.grid(row=7, column=0, columnspan=3, sticky="e", pady=(12, 0))
        self.ok_btn = ttk.Button(bb, text="Connect", style="Big.TButton", command=self.connect)
        self.ok_btn.pack(side="left")
        ttk.Button(bb, text="Cancel", command=self.destroy).pack(side="left", padx=(6, 0))
        self.grab_set()

    def connect(self):
        app_id, secret, token = self.v_app.get().strip(), self.v_secret.get().strip(), self.v_token.get().strip()
        if not (app_id and secret and token):
            self.msg.config(text="Fill in all three boxes.")
            return
        self.msg.config(text="Connecting…")
        self.ok_btn.config(state="disabled")
        self.config(cursor="watch")
        self.update_idletasks()
        try:
            pages = fb_pages(app_id, secret, token)
        except CloudError as e:
            self.msg.config(text="✗ " + str(e))
            return
        finally:
            self.ok_btn.config(state="normal")
            self.config(cursor="")
        if not pages:
            self.msg.config(text="✗ Facebook didn't list any Pages. Generate the token again, and when Facebook asks "
                                 "which Pages to allow, pick your shop's Page.")
            return
        page = pages[0]
        if len(pages) > 1:
            names = "\n".join(f"{i}. {p.get('name')}" for i, p in enumerate(pages, 1))
            n = simpledialog.askinteger("Which Page?", f"Which Page should items be posted to?\n\n{names}",
                                        parent=self, minvalue=1, maxvalue=len(pages))
            if not n:
                return
            page = pages[n - 1]
        cfg = fb_load()
        if cfg.get("page_id") != page["id"]:
            cfg["posted"] = {}
            cfg["connected"] = datetime.now().astimezone().isoformat(timespec="seconds")
        cfg.update(page_id=page["id"], page_name=page.get("name", ""), token=page["access_token"])
        cfg.setdefault("offer", True)
        cfg.setdefault("connected", datetime.now().astimezone().isoformat(timespec="seconds"))
        fb_save(cfg)
        self.destroy()
        self.app.fb_update_ui()
        messagebox.showinfo("Facebook", f"✓ Connected to {cfg['page_name']}.\n\nAfter you publish, the editor will "
                                        "offer to post items you've added since now.", parent=self.app)


class FacebookPostDialog(tk.Toplevel):
    """Preview: tick which items to post, edit their text, then post."""

    def __init__(self, app, items, auto=False):
        super().__init__(app)
        self.app, self.auto = app, auto
        self.cfg = fb_load()
        self.title("Post to Facebook")
        self.transient(app)
        self.geometry("860x540")
        self.minsize(700, 440)
        store = app.data["store"]
        site = site_url()
        self.items = items
        self.texts, self.ticked = {}, {}
        for p in items:
            self.texts[p["id"]] = fb_caption(store, p, item_link(site, p))
            self.ticked[p["id"]] = auto

        f = ttk.Frame(self, padding=14)
        f.pack(fill="both", expand=True)
        head = "New items to post" if auto else "Post items"
        ttk.Label(f, text=f"📣 {head} to {self.cfg.get('page_name') or 'your Page'}", style="Title.TLabel").pack(anchor="w")
        ttk.Label(f, text="Tick the items to post. Click one to check its photo and change its text.",
                  style="Muted.TLabel").pack(anchor="w", pady=(2, 8))
        bottom = ttk.Frame(f)
        bottom.pack(side="bottom", fill="x", pady=(10, 0))
        body = ttk.Frame(f)
        body.pack(fill="both", expand=True)

        left = ttk.Frame(body)
        left.pack(side="left", fill="y")
        self.tree = ttk.Treeview(left, columns=("when",), show="tree headings", selectmode="browse", height=12)
        self.tree.heading("#0", text="Item")
        self.tree.heading("when", text="Added")
        self.tree.column("#0", width=230)
        self.tree.column("when", width=90)
        self.tree.pack(fill="y", expand=True)
        posted = self.cfg.get("posted", {})
        for p in items:
            d = parse_when(p.get("added"))
            note = posted.get(p["id"], {})
            when = d.strftime("%b %d").replace(" 0", " ") if d else ""
            if note.get("at"):
                when = "posted"
            self.tree.insert("", "end", iid=p["id"], text=self.label(p), values=(when,))
        self.tree.bind("<<TreeviewSelect>>", self.show)
        self.tree.bind("<space>", lambda e: self.toggle())
        self.tree.bind("<Double-1>", lambda e: self.toggle())

        right = ttk.Frame(body, padding=(14, 0, 0, 0))
        right.pack(side="left", fill="both", expand=True)
        top = ttk.Frame(right)
        top.pack(fill="x")
        self.v_tick = tk.BooleanVar()
        self.tick_chk = ttk.Checkbutton(top, text="Post this item", variable=self.v_tick, command=self.tick_changed)
        self.tick_chk.pack(side="left")
        self.thumb_lbl = ttk.Label(right, text="")
        self.thumb_lbl.pack(anchor="w", pady=8)
        self.thumb = None
        self.text = tk.Text(right, height=9, wrap="word", font=("Segoe UI", 10), relief="solid", borderwidth=1, padx=6, pady=4)
        self.text.pack(fill="both", expand=True)
        self.text.bind("<KeyRelease>", self.text_changed)

        note = ("Items you leave unticked won't be offered again (you can still post them from "
                "the Facebook tab)." if auto else "")
        self.status = ttk.Label(bottom, text=note, style="Muted.TLabel", wraplength=520, justify="left")
        self.status.pack(side="left")
        ttk.Button(bottom, text="Not now", command=self.destroy).pack(side="right")
        self.post_btn = ttk.Button(bottom, text="", style="Big.TButton", command=self.post)
        self.post_btn.pack(side="right", padx=6)
        self.update_button()
        self.current = None
        if items:
            self.tree.selection_set(items[0]["id"])
            self.tree.focus(items[0]["id"])
        self.grab_set()

    def label(self, p):
        return ("☑ " if self.ticked[p["id"]] else "☐ ") + p.get("name", "")

    def item(self, iid):
        return next(p for p in self.items if p["id"] == iid)

    def update_button(self):
        n = sum(self.ticked.values())
        self.post_btn.config(text=f"📣 Post {n} item{'s' if n != 1 else ''}" if n else "📣 Post",
                             state="normal" if n else "disabled")

    def show(self, _e=None):
        sel = self.tree.selection()
        if not sel:
            return
        self.current = sel[0]
        p = self.item(self.current)
        self.v_tick.set(self.ticked[self.current])
        self.text.delete("1.0", "end")
        self.text.insert("1.0", self.texts[self.current])
        self.thumb = None
        img = (p.get("images") or [""])[0]
        path = os.path.join(SITE_DIR, img) if img and not img.startswith("http") else ""
        if HAVE_PIL and path and os.path.isfile(path):
            try:
                im = ImageOps.exif_transpose(Image.open(path))
                im.thumbnail((220, 160))
                self.thumb = ImageTk.PhotoImage(im)
            except Exception:
                self.thumb = None
        if self.thumb:
            self.thumb_lbl.config(image=self.thumb, text="")
        else:
            self.thumb_lbl.config(image="", text="(no photo; this will be a text post)" if not img else f"Photo: {img}")

    def text_changed(self, _e=None):
        if self.current:
            self.texts[self.current] = self.text.get("1.0", "end").strip()

    def tick_changed(self):
        if self.current:
            self.ticked[self.current] = self.v_tick.get()
            self.tree.item(self.current, text=self.label(self.item(self.current)))
            self.update_button()

    def toggle(self):
        if self.current:
            self.v_tick.set(not self.v_tick.get())
            self.tick_changed()

    def post(self):
        self.text_changed()
        todo = [p for p in self.items if self.ticked[p["id"]]]
        if not todo:
            return
        self.post_btn.config(state="disabled")
        self.status.config(text="Posting…")
        results = queue.Queue()

        def work():
            done = 0
            for p in todo:
                results.put(("line", f"Posting {p.get('name')}… ({done + 1} of {len(todo)})"))
                try:
                    post_id = fb_post(self.cfg, p, self.texts[p["id"]])
                except CloudError as e:
                    return results.put(("fail", str(e), done))
                except Exception as e:
                    return results.put(("fail", f"Something went wrong: {e}", done))
                cfg = fb_load()
                cfg.setdefault("posted", {})[p["id"]] = {
                    "at": datetime.now().astimezone().isoformat(timespec="seconds"), "post": post_id}
                fb_save(cfg)
                done += 1
            results.put(("ok", "", done))

        def poll():
            try:
                while True:
                    msg = results.get_nowait()
                    if msg[0] == "line":
                        self.status.config(text=msg[1])
                        continue
                    kind, err, done = msg
                    if kind == "ok" and self.auto:     # unticked ones: don't ask about them again
                        cfg = fb_load()
                        for p in self.items:
                            if not self.ticked[p["id"]]:
                                cfg.setdefault("posted", {}).setdefault(p["id"], {
                                    "skipped": datetime.now().astimezone().isoformat(timespec="seconds")})
                        fb_save(cfg)
                    page = self.cfg.get("page_name") or "your Page"
                    try:
                        self.app.fb_refresh()
                    except Exception:
                        pass
                    if kind == "ok":
                        self.destroy()
                        messagebox.showinfo("Facebook", f"✓ Posted {done} item{'s' if done != 1 else ''} to {page}.",
                                            parent=self.app)
                    else:
                        for p in todo[:done]:
                            self.ticked[p["id"]] = False
                            self.tree.item(p["id"], text=self.label(p), values=("posted",))
                        self.update_button()
                        self.status.config(text=f"Posted {done} of {len(todo)}.")
                        messagebox.showerror("Facebook", err, parent=self)
                    return
            except queue.Empty:
                pass
            self.after(150, poll)

        threading.Thread(target=work, daemon=True).start()
        poll()


class FacebookMixin:
    """The Facebook tab: connect your Page, see which items are posted, and post them."""

    def _build_facebook_tab(self):
        t = self.fb_tab
        self.fb_texts = {}       # item id -> text you've edited (until you post it)
        self.fb_thumb = None
        self.fb_shown = None     # item id whose text is in the box

        head = ttk.Frame(t)
        head.pack(fill="x")
        ttk.Label(head, text="Facebook", style="Title.TLabel").pack(side="left")
        self.fb_connect_btn = ttk.Button(head, text="", command=self.fb_connect_toggle)
        self.fb_connect_btn.pack(side="right")
        self.fb_status = ttk.Label(head, text="")
        self.fb_status.pack(side="right", padx=10)
        opts = ttk.Frame(t)
        opts.pack(fill="x", pady=(6, 0))
        self.v_fb_offer = tk.BooleanVar(value=fb_load().get("offer", True))
        self.fb_offer_chk = ttk.Checkbutton(opts, text="After I publish, offer to post the new items",
                                            variable=self.v_fb_offer, command=self.fb_offer_changed)
        self.fb_offer_chk.pack(side="left")
        ttk.Label(t, text="Posts go up with the item's photo, price, description and a link to it. "
                          "Nothing is posted until you click Post. The Page key stays on this computer.",
                  style="Muted.TLabel", wraplength=700, justify="left").pack(anchor="w", pady=(2, 10))

        body = ttk.Frame(t)
        body.pack(fill="both", expand=True)
        left = ttk.Frame(body)
        left.pack(side="left", fill="y")
        tw = ttk.Frame(left)
        tw.pack(fill="both", expand=True)
        self.fb_tree = ttk.Treeview(tw, columns=("added", "fb"), show="tree headings", selectmode="extended", height=14)
        self.fb_tree.heading("#0", text="Item")
        self.fb_tree.heading("added", text="Added")
        self.fb_tree.heading("fb", text="On Facebook")
        self.fb_tree.column("#0", width=200)
        self.fb_tree.column("added", width=70)
        self.fb_tree.column("fb", width=110)
        self.fb_tree.tag_configure("todo", foreground=PAL["todo"])
        sb = ttk.Scrollbar(tw, orient="vertical", command=self.fb_tree.yview)
        self.fb_tree.configure(yscrollcommand=sb.set)
        self.fb_tree.pack(side="left", fill="both", expand=True)
        sb.pack(side="right", fill="y")
        self.fb_tree.bind("<<TreeviewSelect>>", self.fb_show)
        ttk.Label(left, text="Ctrl+click to pick several. Hidden and \"coming soon\"\nitems aren't listed.",
                  style="Muted.TLabel", justify="left").pack(anchor="w", pady=(6, 0))

        right = ttk.Frame(body, padding=(16, 0, 0, 0))
        right.pack(side="left", fill="both", expand=True)
        self.fb_title = ttk.Label(right, text="", font=("Segoe UI", 11, "bold"))
        self.fb_title.pack(anchor="w")
        self.fb_thumb_lbl = ttk.Label(right, text="")
        self.fb_thumb_lbl.pack(anchor="w", pady=8)
        ttk.Label(right, text="Post text", style="Muted.TLabel").pack(anchor="w")
        self.fb_text = tk.Text(right, height=9, wrap="word", font=("Segoe UI", 10), relief="solid", borderwidth=1,
                               padx=6, pady=4)
        self.fb_text.pack(fill="both", expand=True)
        self.fb_text.bind("<KeyRelease>", self.fb_text_changed)
        bb = ttk.Frame(right)
        bb.pack(fill="x", pady=(8, 0))
        self.fb_post_btn = ttk.Button(bb, text="📣 Post", style="Big.TButton", command=self.fb_post_selected)
        self.fb_post_btn.pack(side="left")
        self.fb_reset_btn = ttk.Button(bb, text="↺ Reset text", command=self.fb_reset_text)
        self.fb_reset_btn.pack(side="left", padx=6)
        self.fb_view_btn = ttk.Button(bb, text="🔗 See it on Facebook", command=self.fb_view_post)
        self.fb_view_btn.pack(side="left")
        self.fb_msg = ttk.Label(right, text="", style="Muted.TLabel", wraplength=480, justify="left")
        self.fb_msg.pack(anchor="w", pady=(6, 0))

        self.tabs.bind("<<NotebookTabChanged>>", self._fb_tab_changed, add="+")
        self.fb_update_ui()

    # ----- list -----
    def _fb_tab_changed(self, _e=None):
        try:
            if self.tabs.select() == str(self.fb_tab):
                self.fb_refresh()
        except tk.TclError:
            pass

    def fb_items(self):
        return fb_candidates(self.data["products"], fb_load(), everything=True)

    def fb_refresh(self):
        cfg = fb_load()
        posted = cfg.get("posted", {})
        keep = [i for i in self.fb_tree.selection()]
        self.fb_tree.delete(*self.fb_tree.get_children())
        for p in self.fb_items():
            d = parse_when(p.get("added"))
            note = posted.get(p["id"], {})
            if note.get("at"):
                w = parse_when(note["at"])
                state, tag = ("Posted " + w.strftime("%b %d").replace(" 0", " ")) if w else "Posted", ()
            elif note.get("skipped"):
                state, tag = "Skipped", ()
            else:
                state, tag = "Not posted", ("todo",)
            self.fb_tree.insert("", "end", iid=p["id"], text=p.get("name", ""), tags=tag,
                                values=(d.strftime("%b %d").replace(" 0", " ") if d else "", state))
        keep = [i for i in keep if self.fb_tree.exists(i)]
        if keep:
            self.fb_tree.selection_set(keep)
        elif self.fb_tree.get_children():
            self.fb_tree.selection_set(self.fb_tree.get_children()[0])
        self.fb_show()

    def fb_selected(self):
        ids = self.fb_tree.selection()
        return [p for p in self.fb_items() if p["id"] in ids]

    def fb_default_text(self, p):
        if not hasattr(self, "_fb_site"):
            self._fb_site = site_url()
        return fb_caption(self.data["store"], p, item_link(self._fb_site, p))

    def fb_show(self, _e=None):
        self.fb_text_changed()
        sel = self.fb_selected()
        on = bool(fb_load().get("token"))
        self.fb_thumb = None
        self.fb_text.config(state="normal")
        self.fb_text.delete("1.0", "end")
        self.fb_shown = None
        if len(sel) == 1:
            p = sel[0]
            self.fb_shown = p["id"]
            self.fb_title.config(text=p.get("name", ""))
            self.fb_text.insert("1.0", self.fb_texts.get(p["id"]) or self.fb_default_text(p))
            img = (p.get("images") or [""])[0]
            path = os.path.join(SITE_DIR, img) if img and not img.startswith("http") else ""
            if HAVE_PIL and path and os.path.isfile(path):
                try:
                    im = ImageOps.exif_transpose(Image.open(path))
                    im.thumbnail((240, 170))
                    self.fb_thumb = ImageTk.PhotoImage(im)
                except Exception:
                    self.fb_thumb = None
            if self.fb_thumb:
                self.fb_thumb_lbl.config(image=self.fb_thumb, text="")
            else:
                self.fb_thumb_lbl.config(image="", text="(no photo: this will be a text post)" if not img else f"Photo: {img}")
            note = fb_load().get("posted", {}).get(p["id"], {})
            self.fb_view_btn.config(state="normal" if note.get("post") else "disabled")
            self.fb_post_btn.config(text="📣 Post again" if note.get("at") else "📣 Post to Facebook")
            self.fb_reset_btn.config(state="normal")
        else:
            n = len(sel)
            self.fb_title.config(text=f"{n} items picked" if n else "Pick an item on the left")
            self.fb_thumb_lbl.config(image="", text="")
            if n:
                self.fb_text.insert("1.0", "Each item is posted on its own, with its own photo and text.\n"
                                           "Click one item to check or change its text.")
            self.fb_text.config(state="disabled")
            self.fb_view_btn.config(state="disabled")
            self.fb_reset_btn.config(state="disabled")
            self.fb_post_btn.config(text=f"📣 Post {n} items" if n else "📣 Post to Facebook")
        if not on:
            self.fb_post_btn.config(state="disabled")
            self.fb_msg.config(text="Connect your Facebook Page (top right) to post.")
        else:
            self.fb_post_btn.config(state="normal" if sel else "disabled")
            if self.fb_msg["text"].startswith("Connect your"):
                self.fb_msg.config(text="")

    def fb_text_changed(self, _e=None):
        if self.fb_shown and str(self.fb_text["state"]) == "normal":
            text = self.fb_text.get("1.0", "end").strip()
            p = next((q for q in self.fb_items() if q["id"] == self.fb_shown), None)
            if p is not None and text != self.fb_default_text(p).strip():
                self.fb_texts[self.fb_shown] = text
            else:
                self.fb_texts.pop(self.fb_shown, None)

    def fb_reset_text(self):
        if self.fb_shown:
            self.fb_texts.pop(self.fb_shown, None)
            self.fb_shown = None   # don't save the old text back
            self.fb_show()

    def fb_view_post(self):
        note = fb_load().get("posted", {}).get(self.fb_shown or "", {})
        if note.get("post"):
            webbrowser.open("https://www.facebook.com/" + note["post"])

    # ----- posting -----
    def fb_post_selected(self):
        self.fb_text_changed()
        items = self.fb_selected()
        cfg = fb_load()
        if not items or not cfg.get("token"):
            return
        if self.dirty:
            self.save()
        page = cfg.get("page_name") or "your Page"
        again = [p for p in items if cfg.get("posted", {}).get(p["id"], {}).get("at")]
        what = f"\"{items[0].get('name')}\"" if len(items) == 1 else f"{len(items)} items"
        extra = ("\n\nNote: " + ", ".join(p.get("name", "") for p in again) + " already went up before; "
                 "this posts again.") if again else ""
        if not messagebox.askyesno("Facebook", f"Post {what} to {page} now?{extra}", parent=self):
            return
        texts = {p["id"]: self.fb_texts.get(p["id"]) or self.fb_default_text(p) for p in items}
        self.fb_post_btn.config(state="disabled")
        self.fb_msg.config(text="")
        self.fb_post_items(items, texts, self.fb_msg.config, self._fb_posted)

    def _fb_posted(self, done, err):
        for i in list(self.fb_texts):
            if fb_load().get("posted", {}).get(i, {}).get("at"):
                self.fb_texts.pop(i, None)
        self.fb_refresh()
        page = fb_load().get("page_name") or "your Page"
        if err:
            self.fb_msg.config(text=f"Posted {done}. Stopped at an error." if done else "")
            messagebox.showerror("Facebook", err, parent=self)
        else:
            self.fb_msg.config(text=f"✓ Posted {done} item{'s' if done != 1 else ''} to {page}.")

    def fb_post_items(self, items, texts, show, finished):
        """Posts items one by one in the background. show(text=...) gets progress;
        finished(done_count, error_or_empty) runs at the end."""
        cfg = fb_load()
        results = queue.Queue()

        def work():
            done = 0
            for p in items:
                results.put(("line", f"Posting {p.get('name')}… ({done + 1} of {len(items)})"))
                try:
                    post_id = fb_post(cfg, p, texts[p["id"]])
                except CloudError as e:
                    return results.put(("end", done, str(e)))
                except Exception as e:
                    return results.put(("end", done, f"Something went wrong: {e}"))
                c = fb_load()
                c.setdefault("posted", {})[p["id"]] = {
                    "at": datetime.now().astimezone().isoformat(timespec="seconds"), "post": post_id}
                fb_save(c)
                done += 1
            results.put(("end", done, ""))

        def poll():
            try:
                while True:
                    msg = results.get_nowait()
                    if msg[0] == "line":
                        show(text=msg[1])
                    else:
                        return finished(msg[1], msg[2])
            except queue.Empty:
                pass
            self.after(150, poll)

        threading.Thread(target=work, daemon=True).start()
        poll()

    # ----- connection -----
    def fb_update_ui(self):
        cfg = fb_load()
        on = bool(cfg.get("token"))
        self.fb_status.config(text=f"✓ Connected to {cfg.get('page_name') or 'your Page'}" if on else "Not connected")
        self.fb_connect_btn.config(text="Disconnect" if on else "Connect Facebook Page…")
        self.fb_offer_chk.config(state="normal" if on else "disabled")
        try:
            self.fb_refresh()
        except tk.TclError:
            pass

    def fb_connect_toggle(self):
        cfg = fb_load()
        if cfg.get("token"):
            if messagebox.askyesno("Facebook", f"Disconnect {cfg.get('page_name') or 'your Page'}?\n\n"
                                               "The editor forgets the Page key. Posts already made stay on Facebook.",
                                   parent=self):
                cfg.pop("token", None)
                fb_save(cfg)
                self.fb_update_ui()
        else:
            FacebookConnectDialog(self)

    def fb_offer_changed(self):
        cfg = fb_load()
        cfg["offer"] = self.v_fb_offer.get()
        fb_save(cfg)

    def fb_offer(self):
        """Called after a publish worked: offers to post items that haven't been posted yet."""
        try:
            self.fb_refresh()
        except tk.TclError:
            pass
        cfg = fb_load()
        if not cfg.get("token") or not cfg.get("offer", True):
            return
        since = parse_when(cfg.get("connected"))
        items = [p for p in fb_candidates(self.data["products"], cfg)
                 if since and (parse_when(p.get("added")) or since) >= since]
        if items:
            FacebookPostDialog(self, items, auto=True)


# ---------------------------------------------------------------------------
# Light / dark look for the editor
# ---------------------------------------------------------------------------
UI_FILE = os.path.join(os.environ.get("APPDATA") or os.path.expanduser("~"), "StoreEditor", "editor.json")

LIGHT = {"dark": False, "muted": "#6b665f", "warn": "#b42318", "todo": "#c4431b",
         "group_fg": "#5b554d", "group_bg": "#f1ede7",
         "bg": None, "field": "#ffffff", "text": "#000000", "sel": "#cce4f7", "sel_text": "#000000"}
DARK = {"dark": True, "muted": "#a39d94", "warn": "#ff8a80", "todo": "#ff9a6b",
        "group_fg": "#d8d2c9", "group_bg": "#34312d",
        "bg": "#1f1e1c", "panel": "#2a2825", "field": "#2b2926", "text": "#ece8e1",
        "border": "#4a4640", "hover": "#3a3733", "press": "#46423d",
        "sel": "#7a3e1d", "sel_text": "#ffffff", "accent": "#f0703a", "disabled": "#7d776f"}
PAL = dict(LIGHT)


def ui_load():
    try:
        with open(UI_FILE, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def ui_save(cfg):
    try:
        os.makedirs(os.path.dirname(UI_FILE), exist_ok=True)
        with open(UI_FILE, "w", encoding="utf-8") as f:
            json.dump(cfg, f, indent=2)
    except OSError:
        pass


def windows_uses_dark():
    """True when Windows itself is set to dark mode for apps."""
    try:
        import winreg
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER,
                            r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize") as k:
            return winreg.QueryValueEx(k, "AppsUseLightTheme")[0] == 0
    except Exception:
        return False


def dark_title_bar(win, dark):
    """Makes the window's title bar dark or light (Windows 10/11)."""
    if sys.platform != "win32":
        return
    try:
        import ctypes
        win.update_idletasks()
        hwnd = ctypes.windll.user32.GetParent(win.winfo_id()) or win.winfo_id()
        on = ctypes.c_int(1 if dark else 0)
        for attr in (20, 19):           # DWMWA_USE_IMMERSIVE_DARK_MODE (new, then older Windows 10)
            if ctypes.windll.dwmapi.DwmSetWindowAttribute(hwnd, attr, ctypes.byref(on), ctypes.sizeof(on)) == 0:
                break
        # redraw the frame so the change shows right away
        ctypes.windll.user32.SetWindowPos(hwnd, 0, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0004 | 0x0010 | 0x0020)
    except Exception:
        pass


class ThemeMixin:
    def theme_init(self):
        cfg = ui_load()
        self.theme_dark = cfg["dark"] if isinstance(cfg.get("dark"), bool) else windows_uses_dark()
        self.bind_class("Toplevel", "<Map>", self._theme_new_window, add="+")

    def toggle_theme(self):
        self.theme_dark = not self.theme_dark
        cfg = ui_load()
        cfg["dark"] = self.theme_dark
        ui_save(cfg)
        self.apply_theme()

    def theme_button_text(self):
        return "☀ Light mode" if self.theme_dark else "🌙 Dark mode"

    def apply_theme(self):
        PAL.clear()
        PAL.update(DARK if self.theme_dark else LIGHT)
        st = ttk.Style(self)
        names = st.theme_names()
        if self.theme_dark or "vista" not in names:
            st.theme_use("clam")
        else:
            st.theme_use("vista")
        self.option_add("*Font", ("Segoe UI", 10))
        st.configure("Title.TLabel", font=("Segoe UI", 15, "bold"))
        st.configure("Muted.TLabel", foreground=PAL["muted"])
        st.configure("Big.TButton", font=("Segoe UI", 10, "bold"), padding=(14, 6))
        st.configure("Treeview", rowheight=28)
        if self.theme_dark:
            self._dark_styles(st)
        self._theme_widgets(self)
        dark_title_bar(self, self.theme_dark)
        for w in self.winfo_children():
            if isinstance(w, tk.Toplevel):
                dark_title_bar(w, self.theme_dark)
        if hasattr(self, "theme_btn"):
            self.theme_btn.config(text=self.theme_button_text())

    def _dark_styles(self, st):
        P = PAL
        st.configure(".", background=P["bg"], foreground=P["text"], fieldbackground=P["field"],
                     bordercolor=P["border"], lightcolor=P["panel"], darkcolor=P["panel"],
                     troughcolor=P["bg"], selectbackground=P["sel"], selectforeground=P["sel_text"],
                     insertcolor=P["text"], focuscolor=P["accent"], arrowcolor=P["text"])
        st.map(".", foreground=[("disabled", P["disabled"])],
               background=[("disabled", P["bg"])])
        st.configure("TButton", background=P["panel"], bordercolor=P["border"], padding=(10, 4))
        st.map("TButton", background=[("disabled", P["bg"]), ("pressed", P["press"]), ("active", P["hover"])],
               foreground=[("disabled", P["disabled"])],
               bordercolor=[("focus", P["accent"])])
        st.configure("Big.TButton", padding=(14, 6))
        st.configure("TEntry", fieldbackground=P["field"], foreground=P["text"], insertcolor=P["text"])
        st.map("TEntry", fieldbackground=[("disabled", P["bg"]), ("readonly", P["bg"])],
               bordercolor=[("focus", P["accent"])], lightcolor=[("focus", P["accent"])])
        for c in ("TCombobox", "TSpinbox"):
            st.configure(c, fieldbackground=P["field"], foreground=P["text"], background=P["panel"],
                         arrowcolor=P["text"], insertcolor=P["text"])
            st.map(c, fieldbackground=[("readonly", P["field"]), ("disabled", P["bg"])],
                   foreground=[("disabled", P["disabled"])],
                   selectbackground=[("readonly", P["field"])], selectforeground=[("readonly", P["text"])],
                   background=[("active", P["hover"]), ("pressed", P["press"])],
                   bordercolor=[("focus", P["accent"])], lightcolor=[("focus", P["accent"])])
        st.configure("TCheckbutton", background=P["bg"], foreground=P["text"],
                     indicatorbackground=P["field"], indicatorforeground=P["text"])
        st.map("TCheckbutton", background=[("active", P["bg"])],
               indicatorbackground=[("selected", P["accent"]), ("pressed", P["hover"])],
               indicatorforeground=[("selected", "#ffffff")])
        st.configure("TNotebook", background=P["bg"], bordercolor=P["border"])
        st.configure("TNotebook.Tab", background=P["panel"], foreground=P["muted"], bordercolor=P["border"],
                     lightcolor=P["panel"])
        st.map("TNotebook.Tab", background=[("selected", P["bg"]), ("active", P["hover"])],
               foreground=[("selected", P["text"]), ("active", P["text"])],
               lightcolor=[("selected", P["accent"])])
        st.configure("Treeview", background=P["field"], fieldbackground=P["field"], foreground=P["text"],
                     bordercolor=P["border"])
        st.map("Treeview", background=[("selected", P["sel"])], foreground=[("selected", P["sel_text"])])
        st.configure("Treeview.Heading", background=P["panel"], foreground=P["text"], bordercolor=P["border"])
        st.map("Treeview.Heading", background=[("active", P["hover"])])
        st.configure("TScrollbar", background=P["panel"], troughcolor=P["bg"], bordercolor=P["bg"],
                     arrowcolor=P["muted"], lightcolor=P["panel"], darkcolor=P["panel"])
        st.map("TScrollbar", background=[("active", P["hover"])])
        st.configure("TLabelframe", background=P["bg"], bordercolor=P["border"])
        st.configure("TLabelframe.Label", background=P["bg"], foreground=P["text"])
        st.configure("TSeparator", background=P["border"])

    def _classic_colors(self):
        P = PAL
        if P["dark"]:
            return {"bg": P["field"], "fg": P["text"], "sel": P["sel"], "sel_fg": P["sel_text"],
                    "win": P["bg"], "border": P["border"]}
        return {"bg": "SystemWindow", "fg": "SystemWindowText", "sel": "SystemHighlight",
                "sel_fg": "SystemHighlightText", "win": "SystemButtonFace", "border": "SystemWindowFrame"}

    def _theme_widgets(self, root):
        """Recolors the classic (non-ttk) widgets: text boxes, lists, canvases and windows."""
        c = self._classic_colors()
        for k, v in (("Text.background", c["bg"]), ("Text.foreground", c["fg"]),
                     ("Text.insertBackground", c["fg"]), ("Text.selectBackground", c["sel"]),
                     ("Text.selectForeground", c["sel_fg"]),
                     ("Listbox.background", c["bg"]), ("Listbox.foreground", c["fg"]),
                     ("Listbox.selectBackground", c["sel"]), ("Listbox.selectForeground", c["sel_fg"]),
                     ("Toplevel.background", c["win"]), ("Canvas.background", c["win"])):
            self.option_add("*" + k, v)
        frame_bg = ttk.Style(self).lookup("TFrame", "background") or c["win"]
        stack = [root]
        while stack:
            w = stack.pop()
            stack.extend(w.winfo_children())
            try:
                if isinstance(w, (tk.Text, tk.Listbox)):
                    w.configure(background=c["bg"], foreground=c["fg"], selectbackground=c["sel"],
                                selectforeground=c["sel_fg"], highlightbackground=c["border"],
                                highlightcolor=c["border"])
                    if isinstance(w, tk.Text):
                        w.configure(insertbackground=c["fg"])
                elif isinstance(w, tk.Canvas):
                    if str(w.cget("background")).lower() not in ("#000", "#000000", "black"):
                        w.configure(background=frame_bg)
                elif isinstance(w, (tk.Toplevel, tk.Tk)):
                    w.configure(background=frame_bg)
                elif isinstance(w, ttk.Treeview):
                    w.tag_configure("group", foreground=PAL["group_fg"], background=PAL["group_bg"])
                    w.tag_configure("todo", foreground=PAL["todo"])
                elif isinstance(w, ttk.Combobox):
                    pop = w.tk.call("ttk::combobox::PopdownWindow", str(w))
                    w.tk.call(f"{pop}.f.l", "configure", "-background", c["bg"], "-foreground", c["fg"],
                              "-selectbackground", c["sel"], "-selectforeground", c["sel_fg"])
            except tk.TclError:
                pass
        if hasattr(self, "odetail"):
            self.odetail.tag_configure("warn", foreground=PAL["warn"])
            self.odetail.tag_configure("muted", foreground=PAL["muted"])

    def _theme_new_window(self, e):
        w = e.widget
        if not isinstance(w, tk.Toplevel) or getattr(w, "_themed", None) == self.theme_dark:
            return
        w._themed = self.theme_dark
        self._theme_widgets(w)
        dark_title_bar(w, self.theme_dark)


class StoreEditor(ThemeMixin, FacebookMixin, ChangesMixin, OrdersMixin, DownloadsMixin, TimelapseMixin, tk.Tk):
    def __init__(self):
        super().__init__()
        self.title("Store Editor")
        self.geometry("1080x720")
        self.minsize(900, 600)

        self.sync_problem = ""
        try:
            _, self.sync_problem = sync_with_github()
        except Exception as e:   # never stop the editor from opening
            self.sync_problem = f"Couldn't check GitHub for new changes: {e}"
        try:
            self.data = load_data()
        except Exception as e:
            messagebox.showerror("Store Editor", f"Couldn't read products.json:\n\n{e}")
            self.destroy()
            return

        self.current = None      # index of the product being edited
        self.loading = False     # True while filling the form (ignore change events)
        self.dirty = False
        self.thumb = None        # keeps the photo preview alive

        self._style()
        self._build()
        self.apply_theme()
        self.refresh_list()
        if self.data["products"]:
            self.select(0)
        else:
            self.show_form(False)

        self.protocol("WM_DELETE_WINDOW", self.on_close)
        self.bind_all("<Control-s>", lambda e: self.save())
        if self.sync_problem:
            self.status.config(text="⚠ " + self.sync_problem.splitlines()[0])

    # ---------- look ----------
    def _style(self):
        self.theme_init()
        self.apply_theme()

    # ---------- layout ----------
    def _build(self):
        # Bottom bar
        bar = ttk.Frame(self, padding=(12, 8))
        bar.pack(side="bottom", fill="x")
        ttk.Button(bar, text="💾  Save", style="Big.TButton", command=self.save).pack(side="left")
        ttk.Button(bar, text="👀  Preview in browser", style="Big.TButton", command=self.preview).pack(side="left", padx=8)
        ttk.Button(bar, text="🚀  Publish to website", style="Big.TButton", command=self.publish).pack(side="left")
        self.theme_btn = ttk.Button(bar, text=self.theme_button_text(), command=self.toggle_theme)
        self.theme_btn.pack(side="right")
        self.status = ttk.Label(bar, text="", style="Muted.TLabel")
        self.status.pack(side="right", padx=(0, 10))

        ttk.Separator(self).pack(side="bottom", fill="x")

        body = ttk.Frame(self)
        body.pack(fill="both", expand=True)

        # ----- left: list of items -----
        left = ttk.Frame(body, padding=12)
        left.pack(side="left", fill="y")
        self.items_panel = left
        ttk.Label(left, text="Your items", style="Title.TLabel").pack(anchor="w")

        tree_wrap = ttk.Frame(left)
        tree_wrap.pack(fill="both", expand=True, pady=(8, 8))
        self.tree = ttk.Treeview(tree_wrap, columns=("price", "status"), show="tree headings",
                                 selectmode="browse", height=14)
        self.tree.heading("#0", text="Name")
        self.tree.heading("price", text="Price")
        self.tree.heading("status", text="Status")
        self.tree.column("#0", width=210)
        self.tree.column("price", width=70, anchor="e")
        self.tree.column("status", width=80)
        sb = ttk.Scrollbar(tree_wrap, orient="vertical", command=self.tree.yview)
        self.tree.configure(yscrollcommand=sb.set)
        self.tree.pack(side="left", fill="both", expand=True)
        sb.pack(side="right", fill="y")
        self.tree.bind("<<TreeviewSelect>>", self.on_tree_select)
        self.items_closed = set()
        track_folding(self.tree, self.items_closed)

        btns = ttk.Frame(left)
        btns.pack(fill="x")
        ttk.Button(btns, text="➕ New item", command=self.add_product).grid(row=0, column=0, sticky="ew", padx=(0, 4), pady=2)
        ttk.Button(btns, text="⧉ Duplicate", command=self.duplicate_product).grid(row=0, column=1, sticky="ew", pady=2)
        ttk.Button(btns, text="▲ Move up", command=lambda: self.move(-1)).grid(row=1, column=0, sticky="ew", padx=(0, 4), pady=2)
        ttk.Button(btns, text="▼ Move down", command=lambda: self.move(1)).grid(row=1, column=1, sticky="ew", pady=2)
        ttk.Button(btns, text="🗑 Delete", command=self.delete_product).grid(row=2, column=0, columnspan=2, sticky="ew", pady=2)
        btns.columnconfigure((0, 1), weight=1)

        self.items_sep = ttk.Separator(body, orient="vertical")
        self.items_sep.pack(side="left", fill="y")

        # ----- right: tabs -----
        self.tabs = ttk.Notebook(body)
        self.tabs.pack(side="left", fill="both", expand=True, padx=12, pady=12)
        self.item_tab = ttk.Frame(self.tabs, padding=14)
        self.store_tab = ttk.Frame(self.tabs, padding=14)
        self.tabs.add(self.item_tab, text="  Item details  ")
        self.tabs.add(self.store_tab, text="  Store settings  ")
        self.tl_tab = ttk.Frame(self.tabs, padding=14)
        self.tabs.add(self.tl_tab, text="  Timelapses  ")
        self.dl_tab = ttk.Frame(self.tabs, padding=14)
        self.tabs.add(self.dl_tab, text="  Downloads  ")
        self.orders_tab = ttk.Frame(self.tabs, padding=14)
        self.tabs.add(self.orders_tab, text="  Orders  ")
        self.fb_tab = ttk.Frame(self.tabs, padding=14)
        self.tabs.add(self.fb_tab, text="  Facebook  ")
        self.changes_tab = ttk.Frame(self.tabs, padding=14)
        self.tabs.add(self.changes_tab, text="  Unpublished  ")
        self._build_item_form()
        self._build_store_form()
        self._build_timelapse_tab()
        self._build_downloads_tab()
        self.tabs.bind("<<NotebookTabChanged>>", self._toggle_items_panel, add="+")
        self._build_orders_tab()
        self._build_facebook_tab()
        self._build_changes_tab()
        self.after(300, self.refresh_changes)

    def _toggle_items_panel(self, _e=None):
        """The item list only belongs to "Item details": hide it on the other tabs
        (Downloads, Timelapses, Orders…) so they're clearly their own sections."""
        try:
            on_items = self.tabs.select() == str(self.item_tab)
        except tk.TclError:
            return
        if on_items and not self.items_panel.winfo_ismapped():
            self.items_panel.pack(side="left", fill="y", before=self.tabs)
            self.items_sep.pack(side="left", fill="y", before=self.tabs)
        elif not on_items and self.items_panel.winfo_ismapped():
            self.items_panel.pack_forget()
            self.items_sep.pack_forget()

    def _build_item_form(self):
        f = self.item_tab
        self.empty_msg = ttk.Label(f, text="No items yet. Click \"➕ New item\" to add your first one.",
                                   style="Muted.TLabel")
        self.form = ttk.Frame(f)
        self.form.columnconfigure(1, weight=1)

        self.v_name = tk.StringVar()
        self.v_price = tk.StringVar()
        self.v_category = tk.StringVar()
        self.v_subcategory = tk.StringVar()
        self.v_opt_label = tk.StringVar()
        self.v_options = tk.StringVar()
        self.v_link = tk.StringVar()
        self.v_stock = tk.BooleanVar()
        self.v_soon = tk.BooleanVar()
        self.v_featured = tk.BooleanVar()
        self.v_hidden = tk.BooleanVar()
        self.v_source = tk.StringVar()
        self.v_designer = tk.StringVar()
        self.v_model_link = tk.StringVar()

        r = 0

        def label(text, hint=None):
            nonlocal r
            ttk.Label(self.form, text=text).grid(row=r, column=0, sticky="nw", pady=5, padx=(0, 12))
            if hint:
                ttk.Label(self.form, text=hint, style="Muted.TLabel").grid(row=r + 1, column=1, sticky="w")

        label("Name")
        ttk.Entry(self.form, textvariable=self.v_name).grid(row=r, column=1, sticky="ew", pady=5)
        r += 1

        label("Price")
        pf = ttk.Frame(self.form)
        pf.grid(row=r, column=1, sticky="w", pady=5)
        self.currency_lbl = ttk.Label(pf, text="$")
        self.currency_lbl.pack(side="left")
        ttk.Entry(pf, textvariable=self.v_price, width=10).pack(side="left", padx=(4, 0))
        r += 1

        label("Category")
        cf_ = ttk.Frame(self.form)
        cf_.grid(row=r, column=1, sticky="w", pady=5)
        self.cat_box = ttk.Combobox(cf_, textvariable=self.v_category, postcommand=self.fill_categories)
        self.cat_box.pack(side="left")
        ttk.Label(cf_, text="Subcategory").pack(side="left", padx=(16, 6))
        self.sub_box = ttk.Combobox(cf_, textvariable=self.v_subcategory, postcommand=self.fill_subcategories)
        self.sub_box.pack(side="left")
        ttk.Label(cf_, text="(optional)", style="Muted.TLabel").pack(side="left", padx=6)
        r += 1

        label("Description")
        self.desc = tk.Text(self.form, height=5, wrap="word", font=("Segoe UI", 10),
                            relief="solid", borderwidth=1, padx=6, pady=4)
        self.desc.grid(row=r, column=1, sticky="ew", pady=5)
        self.desc.bind("<<Modified>>", self.on_desc_change)
        r += 1

        # Photos
        label("Photos")
        ph = ttk.Frame(self.form)
        ph.grid(row=r, column=1, sticky="ew", pady=5)
        self.photo_list = tk.Listbox(ph, height=5, activestyle="none", relief="solid", borderwidth=1,
                                     exportselection=False)
        self.photo_list.pack(side="left", fill="both", expand=True)
        self.photo_list.bind("<<ListboxSelect>>", lambda e: self.show_thumb())
        pb = ttk.Frame(ph)
        pb.pack(side="left", padx=8, anchor="n")
        ttk.Button(pb, text="Add photos…", command=self.add_photos).pack(fill="x", pady=1)
        ttk.Button(pb, text="Make main photo", command=self.photo_to_front).pack(fill="x", pady=1)
        ttk.Button(pb, text="Remove", command=self.remove_photo).pack(fill="x", pady=1)
        self.thumb_lbl = ttk.Label(ph)
        self.thumb_lbl.pack(side="left", padx=4, anchor="n")
        r += 1
        ttk.Label(self.form, text="The first photo is the one shown in the shop grid.",
                  style="Muted.TLabel").grid(row=r, column=1, sticky="w")
        r += 1

        label("Choices")
        of = ttk.Frame(self.form)
        of.grid(row=r, column=1, sticky="ew", pady=(10, 0))
        of.columnconfigure(3, weight=1)
        ttk.Label(of, text="Label:").grid(row=0, column=0)
        ttk.Entry(of, textvariable=self.v_opt_label, width=10).grid(row=0, column=1, padx=(4, 10))
        ttk.Label(of, text="Choices:").grid(row=0, column=2)
        ttk.Entry(of, textvariable=self.v_options).grid(row=0, column=3, sticky="ew", padx=(4, 0))
        r += 1
        ttk.Label(self.form, text="Optional. Separate with commas, e.g.  Red, Black, Silk Gold",
                  style="Muted.TLabel").grid(row=r, column=1, sticky="w")
        r += 1

        label("Buy link")
        ttk.Entry(self.form, textvariable=self.v_link).grid(row=r, column=1, sticky="ew", pady=(10, 0))
        r += 1
        ttk.Label(self.form, text="Optional. A PayPal payment link, Stripe or Etsy link for this item.\nLeave empty to use your PayPal.me (Store settings) or take orders by email.",
                  style="Muted.TLabel").grid(row=r, column=1, sticky="w")
        r += 1

        label("Model")
        mf = ttk.Frame(self.form)
        mf.grid(row=r, column=1, sticky="ew", pady=(10, 0))
        mf.columnconfigure(4, weight=1)
        ttk.Combobox(mf, textvariable=self.v_source, values=list(MODEL_SOURCES.values()),
                     state="readonly", width=22).grid(row=0, column=0)
        ttk.Label(mf, text="Designer:").grid(row=0, column=1, padx=(10, 4))
        self.designer_entry = ttk.Entry(mf, textvariable=self.v_designer, width=16)
        self.designer_entry.grid(row=0, column=2)
        ttk.Label(mf, text="Link:").grid(row=0, column=3, padx=(10, 4))
        self.model_link_entry = ttk.Entry(mf, textvariable=self.v_model_link)
        self.model_link_entry.grid(row=0, column=4, sticky="ew")
        r += 1
        ttk.Label(self.form, text="For community models, credit the designer and link the original page "
                                  "(Printables, Thingiverse, MakerWorld…) — most free licenses require it.",
                  style="Muted.TLabel", wraplength=560, justify="left").grid(row=r, column=1, sticky="w")
        r += 1

        cf = ttk.Frame(self.form)
        cf.grid(row=r, column=1, sticky="w", pady=(12, 0))
        ttk.Checkbutton(cf, text="In stock", variable=self.v_stock).pack(side="left", padx=(0, 16))
        ttk.Checkbutton(cf, text="Coming soon", variable=self.v_soon).pack(side="left", padx=(0, 16))
        ttk.Checkbutton(cf, text="Featured", variable=self.v_featured).pack(side="left", padx=(0, 16))
        ttk.Checkbutton(cf, text="Hidden (don't show on website)", variable=self.v_hidden).pack(side="left")

        for v in (self.v_name, self.v_price, self.v_category, self.v_subcategory, self.v_opt_label, self.v_options,
                  self.v_link, self.v_stock, self.v_soon, self.v_featured, self.v_hidden,
                  self.v_source, self.v_designer, self.v_model_link):
            v.trace_add("write", lambda *a: self.form_changed())

    def _scrollable(self, parent):
        """A frame inside `parent` that scrolls (mouse wheel or scrollbar) when it's taller than the window."""
        canvas = tk.Canvas(parent, highlightthickness=0, borderwidth=0, background=ttk.Style(self).lookup("TFrame", "background") or None)
        sb = ttk.Scrollbar(parent, orient="vertical", command=canvas.yview)
        inner = ttk.Frame(canvas)
        win = canvas.create_window(0, 0, window=inner, anchor="nw")
        canvas.configure(yscrollcommand=sb.set)
        canvas.pack(side="left", fill="both", expand=True)

        def update(_e=None):
            canvas.configure(scrollregion=(0, 0, inner.winfo_reqwidth(), inner.winfo_reqheight()))
            canvas.itemconfigure(win, width=canvas.winfo_width())
            if inner.winfo_reqheight() > canvas.winfo_height() + 2:
                if not sb.winfo_ismapped():
                    sb.pack(side="right", fill="y")
            elif sb.winfo_ismapped():
                sb.pack_forget()
                canvas.yview_moveto(0)
        inner.bind("<Configure>", update)
        canvas.bind("<Configure>", update)

        def wheel(e):
            if sb.winfo_ismapped() and str(e.widget).startswith(str(canvas)) and not isinstance(e.widget, tk.Text):
                canvas.yview_scroll(int(-e.delta / 120), "units")
        self.bind_all("<MouseWheel>", wheel, add="+")
        return inner

    def _build_store_form(self):
        f = self._scrollable(self.store_tab)
        f.columnconfigure(1, weight=1)
        s = self.data["store"]
        self.s_vars = {}

        def row(r, key, text, hint=None):
            ttk.Label(f, text=text).grid(row=r, column=0, sticky="nw", pady=5, padx=(0, 12))
            v = tk.StringVar(value=s.get(key, ""))
            ttk.Entry(f, textvariable=v).grid(row=r, column=1, sticky="ew", pady=5)
            v.trace_add("write", lambda *a: self.store_changed())
            self.s_vars[key] = v
            if hint:
                ttk.Label(f, text=hint, style="Muted.TLabel").grid(row=r, column=2, sticky="w", padx=8)

        row(0, "name", "Store name")
        row(1, "tagline", "Tagline", "shown under the name")
        row(2, "contact_email", "Contact email", "orders are emailed here")
        row(3, "currency_symbol", "Currency symbol", "e.g. $  £  €")
        row(4, "currency_code", "Currency code", "3 letters for PayPal: USD, GBP, EUR, CAD…")
        row(5, "paypal_me", "PayPal.me username", "adds a \"Pay with PayPal\" button to every item")
        if not self.s_vars["currency_code"].get():
            self.loading = True
            self.s_vars["currency_code"].set("USD")
            self.loading = False

        ttk.Label(f, text="About text").grid(row=6, column=0, sticky="nw", pady=5)
        self.about = tk.Text(f, height=4, wrap="word", font=("Segoe UI", 10), relief="solid",
                             borderwidth=1, padx=6, pady=4)
        self.about.insert("1.0", s.get("about", ""))
        self.about.edit_modified(False)
        self.about.grid(row=6, column=1, sticky="ew", pady=5)
        self.about.bind("<<Modified>>", self.on_about_change)
        ttk.Label(f, text="leave a blank line\nbetween paragraphs", style="Muted.TLabel").grid(row=6, column=2, sticky="nw", padx=8)

        ttk.Label(f, text="Links", style="Title.TLabel").grid(row=8, column=0, columnspan=3, sticky="w", pady=(12, 2))
        ttk.Label(f, text="Social / shop links shown in the Contact section. Leave a URL empty to hide it.",
                  style="Muted.TLabel").grid(row=9, column=0, columnspan=2, sticky="w")
        links = list(s.get("links", []))
        while len(links) < 4:
            links.append({"label": "", "url": ""})
        self.link_vars = []
        for i, l in enumerate(links[:4]):
            lv = tk.StringVar(value=l.get("label", ""))
            uv = tk.StringVar(value=l.get("url", ""))
            ttk.Entry(f, textvariable=lv, width=16).grid(row=10 + i, column=0, sticky="w", pady=2, padx=(0, 12))
            ttk.Entry(f, textvariable=uv).grid(row=10 + i, column=1, sticky="ew", pady=2)
            for v in (lv, uv):
                v.trace_add("write", lambda *a: self.store_changed())
            self.link_vars.append((lv, uv))
        row(14, "license_url", "Commercial license")
        ttk.Label(f, text="Your Patreon (or other) page where people buy a commercial license. Shown in the Contact section "
                          "and on items marked \"I designed it\", never on community models. A Patreon link also adds a Patreon tab to the website's menu. Leave empty to hide it.",
                  style="Muted.TLabel", wraplength=560, justify="left").grid(row=15, column=1, sticky="w")

        lg = ttk.Frame(f)
        lg.grid(row=8, column=2, rowspan=6, sticky="nw", padx=(16, 0), pady=(12, 0))
        ttk.Label(lg, text="Logos", style="Title.TLabel").grid(row=0, column=0, sticky="w")
        self.logo_lbls = {}
        for col, (key, title, hint) in enumerate((
                ("logo", "Main logo", "big, at the top of the shop"),
                ("icon", "Icon", "next to the name + browser tab"))):
            box = ttk.Frame(lg)
            box.grid(row=col + 1, column=0, sticky="nw", pady=(6, 0))
            ttk.Label(box, text=f"{title}  ", ).grid(row=0, column=0, sticky="w")
            ttk.Label(box, text=hint, style="Muted.TLabel").grid(row=0, column=1, sticky="w")
            lbl = ttk.Label(box, text="", style="Muted.TLabel")
            lbl.grid(row=1, column=0, columnspan=2, sticky="w", pady=3)
            self.logo_lbls[key] = lbl
            bb = ttk.Frame(box)
            bb.grid(row=2, column=0, columnspan=2, sticky="w")
            ttk.Button(bb, text="Choose…", command=lambda k=key: self.choose_logo(k)).pack(side="left")
            ttk.Button(bb, text="Remove", command=lambda k=key: self.remove_logo(k)).pack(side="left", padx=4)
        ttk.Label(lg, text="A white background is removed automatically.", style="Muted.TLabel").grid(
            row=3, column=0, sticky="w", pady=(6, 0))
        self.logo_previews = {}
        self.show_logos()

        # Catalog mode: show items without selling them
        cat = ttk.LabelFrame(f, text=" Selling ", padding=(10, 6))
        cat.grid(row=7, column=0, columnspan=3, sticky="ew", pady=(10, 0))
        self.v_catalog = tk.BooleanVar(value=bool(s.get("catalog_mode")))
        self.v_cat_prices = tk.BooleanVar(value=s.get("catalog_show_prices", True) is not False)
        ttk.Checkbutton(cat, text="Catalog only (show items, but no buying)", variable=self.v_catalog,
                        command=self.catalog_changed).grid(row=0, column=0, sticky="w")
        self.cat_prices_chk = ttk.Checkbutton(cat, text="Show prices", variable=self.v_cat_prices,
                                              command=self.catalog_changed)
        self.cat_prices_chk.grid(row=0, column=1, sticky="w", padx=(20, 0))
        ttk.Label(cat, text="Hides the cart, Buy and PayPal buttons. Items get an \"Ask about this item\" button instead "
                            "(it opens the chat when that's on, or emails you). Customers can still sign in to message you. "
                            "Untick to sell again; your payment settings are kept.",
                  style="Muted.TLabel", wraplength=900, justify="left").grid(row=1, column=0, columnspan=2, sticky="w", pady=(2, 0))
        self.v_chat = tk.BooleanVar(value=bool(s.get("chat_enabled")))
        self.v_chat_email = tk.BooleanVar(value=s.get("chat_email_alerts", True) is not False)
        ttk.Checkbutton(cat, text="💬 Chat button on the website", variable=self.v_chat,
                        command=self.chat_changed).grid(row=2, column=0, sticky="w", pady=(8, 0))
        ttk.Checkbutton(cat, text="Email me when someone writes", variable=self.v_chat_email,
                        command=self.chat_changed).grid(row=2, column=1, sticky="w", padx=(20, 0), pady=(8, 0))
        ttk.Label(cat, text="Customers sign in to chat with you. You answer in the Shop admin app or the admin page "
                            "(Chats tab). Needs Online orders set up and the latest database rules (Online orders → 📋 Copy rules).",
                  style="Muted.TLabel", wraplength=900, justify="left").grid(row=3, column=0, columnspan=2, sticky="w", pady=(2, 0))
        nd = ttk.Frame(cat)
        nd.grid(row=4, column=0, columnspan=2, sticky="w", pady=(8, 0))
        ttk.Label(nd, text="✨ \"New\" badge on items for").pack(side="left")
        self.v_new_days = tk.StringVar(value=str(s.get("new_days", 14)))
        ttk.Spinbox(nd, from_=0, to=90, width=4, textvariable=self.v_new_days,
                    command=self.new_days_changed).pack(side="left", padx=4)
        self.v_new_days.trace_add("write", lambda *_: self.new_days_changed())
        ttk.Label(nd, text="days after you add them (0 = no badge)").pack(side="left")
        ttk.Label(cat, text="Signed-in customers can also turn on \"Tell me about new items\" on their account page; "
                            "new items then show up in their 💬 Messages (needs the chat on).",
                  style="Muted.TLabel", wraplength=900, justify="left").grid(row=5, column=0, columnspan=2, sticky="w", pady=(2, 0))
        self.catalog_changed(initial=True)

    def new_days_changed(self):
        try:
            n = max(0, min(90, int(self.v_new_days.get())))
        except ValueError:
            return
        if self.data["store"].get("new_days", 14) != n:
            self.data["store"]["new_days"] = n
            self.mark_dirty()

    def chat_changed(self):
        s = self.data["store"]
        s["chat_enabled"] = self.v_chat.get()
        s["chat_email_alerts"] = self.v_chat_email.get()
        self.mark_dirty()

    def catalog_changed(self, initial=False):
        self.cat_prices_chk.config(state="normal" if self.v_catalog.get() else "disabled")
        if initial:
            return
        s = self.data["store"]
        s["catalog_mode"] = self.v_catalog.get()
        s["catalog_show_prices"] = self.v_cat_prices.get()
        for i, p in enumerate(self.data["products"]):     # just update the Status column
            self.tree.set(str(i), "status", self.status_text(p))
        self.mark_dirty()

    def show_logos(self):
        for key, lbl in self.logo_lbls.items():
            path = self.data["store"].get(key)
            full = os.path.join(SITE_DIR, path) if path else ""
            if path and HAVE_PIL and os.path.exists(full):
                try:
                    im = Image.open(full).convert("RGBA")
                    im.thumbnail((200, 44))
                    bg = Image.new("RGBA", im.size, (250, 248, 245, 255))
                    bg.alpha_composite(im)
                    self.logo_previews[key] = ImageTk.PhotoImage(bg)
                    lbl.config(image=self.logo_previews[key], text="")
                    continue
                except Exception:
                    pass
            lbl.config(image="", text=os.path.basename(path) if path else "(none)")

    def choose_logo(self, key):
        src = filedialog.askopenfilename(title="Choose your logo",
                                         filetypes=[("Images", "*.png *.jpg *.jpeg *.webp"), ("All files", "*.*")])
        if not src:
            return
        if not HAVE_PIL:
            messagebox.showerror("Logo", "Logos need the Pillow library.")
            return
        os.makedirs(IMAGE_DIR, exist_ok=True)
        name = "logo.png" if key == "logo" else "logo-icon.png"
        try:
            im = prepare_logo(src, os.path.join(IMAGE_DIR, name), 1200 if key == "logo" else 512)
            if key == "icon":
                make_favicon(im, os.path.join(IMAGE_DIR, "favicon.png"))
        except Exception as e:
            messagebox.showerror("Logo", f"Couldn't use that image:\n{e}")
            return
        self.data["store"][key] = "images/" + name
        self.show_logos()
        self.mark_dirty()

    def remove_logo(self, key):
        if not self.data["store"].get(key):
            return
        self.data["store"][key] = ""
        if key == "icon":
            try:
                os.remove(os.path.join(IMAGE_DIR, "favicon.png"))
            except OSError:
                pass
        self.show_logos()
        self.mark_dirty()

    # ---------- list ----------
    def status_text(self, p):
        if p.get("hidden"):
            return "hidden"
        if p.get("coming_soon"):
            return "coming soon"
        if not p.get("in_stock", True):
            return "sold out"
        if self.data["store"].get("catalog_mode"):
            return "★ featured" if p.get("featured") else "shown"
        return "★ featured" if p.get("featured") else "for sale"

    @staticmethod
    def item_group(p):
        return ((p.get("category") or "").strip(), (p.get("subcategory") or "").strip())

    def refresh_list(self):
        sym = self.data["store"].get("currency_symbol", "$")
        rows = []
        for i, p in enumerate(self.data["products"]):
            try:
                price = f"{sym}{float(p.get('price') or 0):.2f}"
            except (TypeError, ValueError):
                price = "?"
            rows.append((str(i), self.item_group(p), p.get("name") or "(no name)", (price, self.status_text(p))))
        fill_grouped(self.tree, rows, self.items_closed)
        self.items_groups = [self.item_group(p) for p in self.data["products"]]
        cats = sorted({p.get("category") for p in self.data["products"] if p.get("category")})
        self.cat_box["values"] = cats
        self.currency_lbl.config(text=sym)

    def fill_categories(self):
        self.cat_box["values"] = sorted({p.get("category") for p in self.data["products"] if p.get("category")})

    def fill_subcategories(self):
        """Suggests subcategories already used in the chosen category."""
        cat = self.v_category.get().strip()
        self.sub_box["values"] = sorted({p.get("subcategory") for p in self.data["products"]
                                         if p.get("subcategory") and p.get("category") == cat})

    def update_row(self, i):
        p = self.data["products"][i]
        sym = self.data["store"].get("currency_symbol", "$")
        try:
            price = f"{sym}{float(p.get('price') or 0):.2f}"
        except (TypeError, ValueError):
            price = "?"
        if getattr(self, "items_groups", None) != [self.item_group(x) for x in self.data["products"]]:
            self.refresh_list()                  # category changed: move it to its new group
            self.tree.selection_set(str(i))
            self.tree.see(str(i))
            return
        self.tree.item(str(i), text=p.get("name") or "(no name)", values=(price, self.status_text(p)))

    def on_tree_select(self, _e=None):
        i = picked_row(self.tree)
        if i is not None and i != self.current:
            self.load_form(i)

    def select(self, i):
        self.tree.selection_set(str(i))
        self.tree.see(str(i))
        self.load_form(i)

    def show_form(self, yes):
        if yes:
            self.empty_msg.pack_forget()
            self.form.pack(fill="both", expand=True)
        else:
            self.form.pack_forget()
            self.empty_msg.pack(pady=40)

    # ---------- form <-> data ----------
    def load_form(self, i):
        self.current = i
        p = self.data["products"][i]
        self.loading = True
        self.v_name.set(p.get("name", ""))
        price = p.get("price", 0)
        self.v_price.set(f"{float(price):.2f}" if isinstance(price, (int, float)) else str(price))
        self.v_category.set(p.get("category", ""))
        self.v_subcategory.set(p.get("subcategory", ""))
        self.desc.delete("1.0", "end")
        self.desc.insert("1.0", p.get("description", ""))
        self.desc.edit_modified(False)
        self.v_opt_label.set(p.get("options_label", "Color"))
        self.v_options.set(", ".join(p.get("options", [])))
        self.v_link.set(p.get("buy_link", ""))
        self.v_source.set(MODEL_SOURCES.get(p.get("model_source", ""), MODEL_SOURCES[""]))
        self.v_designer.set(p.get("designer", ""))
        self.v_model_link.set(p.get("model_link", ""))
        self.update_model_fields()
        self.v_stock.set(bool(p.get("in_stock", True)))
        self.v_soon.set(bool(p.get("coming_soon", False)))
        self.v_featured.set(bool(p.get("featured", False)))
        self.v_hidden.set(bool(p.get("hidden", False)))
        self.refresh_photos()
        self.loading = False
        self.show_form(True)
        self.tabs.select(self.item_tab)

    def form_changed(self):
        if self.loading or self.current is None:
            return
        p = self.data["products"][self.current]
        p["name"] = self.v_name.get().strip()
        price_txt = self.v_price.get().strip().replace(",", ".").lstrip("$£€")
        try:
            p["price"] = round(float(price_txt), 2) if price_txt else 0.0
        except ValueError:
            pass  # keep last good price while typing
        p["category"] = self.v_category.get().strip()
        p["subcategory"] = self.v_subcategory.get().strip()
        p["options_label"] = self.v_opt_label.get().strip() or "Option"
        p["options"] = [o.strip() for o in self.v_options.get().split(",") if o.strip()]
        p["buy_link"] = self.v_link.get().strip()
        p["model_source"] = next((k for k, v in MODEL_SOURCES.items() if v == self.v_source.get()), "")
        p["designer"] = self.v_designer.get().strip()
        p["model_link"] = self.v_model_link.get().strip()
        self.update_model_fields()
        p["in_stock"] = self.v_stock.get()
        p["coming_soon"] = self.v_soon.get()
        p["featured"] = self.v_featured.get()
        p["hidden"] = self.v_hidden.get()
        self.update_row(self.current)
        self.mark_dirty()

    def update_model_fields(self):
        """Designer + link only make sense for community models."""
        state = "normal" if self.v_source.get() == MODEL_SOURCES["community"] else "disabled"
        self.designer_entry.config(state=state)
        self.model_link_entry.config(state=state)

    def on_desc_change(self, _e=None):
        if self.desc.edit_modified():
            self.desc.edit_modified(False)
            if not self.loading and self.current is not None:
                self.data["products"][self.current]["description"] = self.desc.get("1.0", "end-1c").strip()
                self.mark_dirty()

    def store_changed(self):
        if self.loading:
            return
        s = self.data["store"]
        for k, v in self.s_vars.items():
            s[k] = v.get().strip()
        s["links"] = [{"label": lv.get().strip(), "url": uv.get().strip()}
                      for lv, uv in self.link_vars if lv.get().strip() or uv.get().strip()]
        self.currency_lbl.config(text=s.get("currency_symbol", "$"))
        self.mark_dirty()

    def on_about_change(self, _e=None):
        if self.about.edit_modified():
            self.about.edit_modified(False)
            self.data["store"]["about"] = self.about.get("1.0", "end-1c").strip()
            self.mark_dirty()

    def mark_dirty(self):
        self.dirty = True
        self.status.config(text="● Unsaved changes")
        self.title("Store Editor  •  unsaved")

    # ---------- item actions ----------
    def add_product(self):
        p = json.loads(json.dumps(NEW_PRODUCT))
        self.data["products"].append(p)
        self.refresh_list()
        self.select(len(self.data["products"]) - 1)
        self.mark_dirty()

    def duplicate_product(self):
        if self.current is None:
            return
        p = json.loads(json.dumps(self.data["products"][self.current]))
        p["name"] = p.get("name", "") + " (copy)"
        p["id"] = ""
        self.data["products"].insert(self.current + 1, p)
        self.refresh_list()
        self.select(self.current + 1)
        self.mark_dirty()

    def delete_product(self):
        if self.current is None:
            return
        p = self.data["products"][self.current]
        if not messagebox.askyesno("Delete item", f"Delete \"{p.get('name')}\"?\n\n"
                                   "Tip: tick \"Hidden\" instead if you might sell it again."):
            return
        del self.data["products"][self.current]
        self.current = None
        self.refresh_list()
        if self.data["products"]:
            self.select(0)
        else:
            self.show_form(False)
        self.mark_dirty()

    def move(self, d):
        i = self.current
        if i is None:
            return
        items = self.data["products"]
        j = group_neighbor(items, i, d, self.item_group)     # moves within its own category
        if j is not None:
            items[i], items[j] = items[j], items[i]
            self.refresh_list()
            self.select(j)
            self.mark_dirty()

    # ---------- photos ----------
    def refresh_photos(self, select=0):
        self.photo_list.delete(0, "end")
        imgs = self.data["products"][self.current].get("images", []) if self.current is not None else []
        for k, path in enumerate(imgs):
            self.photo_list.insert("end", ("★ " if k == 0 else "    ") + os.path.basename(path))
        if imgs:
            self.photo_list.selection_set(min(select, len(imgs) - 1))
        self.show_thumb()

    def show_thumb(self):
        self.thumb_lbl.config(image="", text="")
        self.thumb = None
        if not HAVE_PIL or self.current is None:
            return
        sel = self.photo_list.curselection()
        imgs = self.data["products"][self.current].get("images", [])
        if not sel or sel[0] >= len(imgs):
            return
        path = os.path.join(SITE_DIR, imgs[sel[0]])
        try:
            im = Image.open(path)
            im.thumbnail((110, 110))
            self.thumb = ImageTk.PhotoImage(im)
            self.thumb_lbl.config(image=self.thumb)
        except Exception:
            self.thumb_lbl.config(text="(no preview)")

    def add_photos(self):
        if self.current is None:
            return
        files = filedialog.askopenfilenames(
            title="Choose photos",
            filetypes=[("Images", "*.jpg *.jpeg *.png *.webp *.gif *.svg"), ("All files", "*.*")])
        if not files:
            return
        os.makedirs(IMAGE_DIR, exist_ok=True)
        p = self.data["products"][self.current]
        base = slugify(p.get("name"))
        for src in files:
            try:
                rel = self.import_photo(src, base)
                p.setdefault("images", []).append(rel)
            except Exception as e:
                messagebox.showerror("Photo", f"Couldn't add {os.path.basename(src)}:\n{e}")
        self.refresh_photos(len(p["images"]) - 1)
        self.mark_dirty()

    def import_photo(self, src, base):
        ext = os.path.splitext(src)[1].lower()
        n = 1
        while True:
            name = f"{base}-{n}"
            if not any(os.path.exists(os.path.join(IMAGE_DIR, name + e))
                       for e in (".jpg", ".png", ".webp", ".gif", ".svg", ext)):
                break
            n += 1

        if HAVE_PIL and ext in (".jpg", ".jpeg", ".png", ".webp"):
            im = Image.open(src)
            im = ImageOps.exif_transpose(im)  # fix sideways phone photos
            im.thumbnail((MAX_PHOTO_SIZE, MAX_PHOTO_SIZE))
            if im.mode in ("RGBA", "LA", "P") and ext == ".png":
                out = name + ".png"
                im.save(os.path.join(IMAGE_DIR, out), optimize=True)
            else:
                out = name + ".jpg"
                im.convert("RGB").save(os.path.join(IMAGE_DIR, out), quality=85, optimize=True)
        else:
            out = name + (".jpg" if ext == ".jpeg" else ext)
            shutil.copy2(src, os.path.join(IMAGE_DIR, out))
        return "images/" + out

    def photo_to_front(self):
        sel = self.photo_list.curselection()
        if self.current is None or not sel:
            return
        imgs = self.data["products"][self.current]["images"]
        imgs.insert(0, imgs.pop(sel[0]))
        self.refresh_photos(0)
        self.mark_dirty()

    def remove_photo(self):
        sel = self.photo_list.curselection()
        if self.current is None or not sel:
            return
        imgs = self.data["products"][self.current]["images"]
        imgs.pop(sel[0])
        self.refresh_photos(sel[0])
        self.mark_dirty()

    # ---------- save / preview / publish ----------
    def assign_ids(self):
        """Gives every item a stable web id (used in shareable links like #item-spiral-vase)."""
        used = set()
        for p in self.data["products"]:
            pid = p.get("id") or slugify(p.get("name"))
            base, n = pid, 2
            while pid in used:
                pid, n = f"{base}-{n}", n + 1
            p["id"] = pid
            used.add(pid)
        used = set()
        for d in self.data.get("downloads", []):     # for links like downloads.html#dl-my-plugin
            did = d.get("id") or slugify(d.get("title") or "download")
            base, n = did, 2
            while did in used:
                did, n = f"{base}-{n}", n + 1
            d["id"] = did
            used.add(did)

    def stamp_added(self):
        """Every item gets the date it was added (for the "New" badge). Older items get the
        date they first showed up in the shop's history; brand-new ones get now."""
        missing = [p for p in self.data["products"] if not p.get("added")]
        if not missing:
            return
        seen = first_seen_dates()
        now = datetime.now().astimezone().isoformat(timespec="seconds")
        for p in missing:
            p["added"] = seen.get(p.get("id")) or seen.get(p.get("name")) or now

    def save(self):
        self.assign_ids()
        self.stamp_added()
        tmp = DATA_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(self.data, f, indent=2, ensure_ascii=False)
            f.write("\n")
        os.replace(tmp, DATA_FILE)
        self.dirty = False
        self.title("Store Editor")
        self.status.config(text="✓ Saved " + datetime.now().strftime("%I:%M %p").lstrip("0"))
        self.refresh_changes()
        return True

    def preview(self):
        self.save()
        port = start_preview_server()
        webbrowser.open(f"http://127.0.0.1:{port}/")
        self.status.config(text="✓ Saved — preview opened in your browser")

    def publish(self):
        self.save()
        if not os.path.isdir(os.path.join(SITE_DIR, ".git")) or not git("remote", "get-url", "origin")[0]:
            if not self.setup_github():
                return
        ok, email = git("config", "user.email")
        if not ok or not email:
            if not self.setup_identity():
                return
        PublishWindow(self)

    def setup_github(self):
        url = simpledialog.askstring(
            "Connect to GitHub",
            "First time only: paste the address of your GitHub repository.\n\n"
            "It looks like:\n   https://github.com/YOUR-NAME/YOUR-REPO.git\n\n"
            "(See HOW-TO.md if you haven't made one yet.)",
            parent=self)
        if not url:
            return False
        url = url.strip()
        if not url.endswith(".git") and "github.com" in url:
            url = url.rstrip("/") + ".git"
        if not os.path.isdir(os.path.join(SITE_DIR, ".git")):
            ok, out = git("init", "-b", "main")
            if not ok:
                messagebox.showerror("Git", out)
                return False
        git("remote", "remove", "origin")
        ok, out = git("remote", "add", "origin", url)
        if not ok:
            messagebox.showerror("Git", out)
            return False
        return True

    def setup_identity(self):
        name = simpledialog.askstring("Your name", "Git needs a name to label your updates\n(anything you like, e.g. your GitHub username):", parent=self)
        if not name:
            return False
        email = simpledialog.askstring("Your email", "And the email you use for GitHub:", parent=self)
        if not email:
            return False
        git("config", "user.name", name.strip())
        git("config", "user.email", email.strip())
        return True

    def reload_data(self):
        """Reloads products.json after changes came in from GitHub (admin page)."""
        cur_id = self.data["products"][self.current].get("id") if self.current is not None and \
            self.current < len(self.data["products"]) else None
        fresh = load_data()
        self.data.clear()
        self.data.update(fresh)
        self.refresh_list()
        ids = [p.get("id") for p in self.data["products"]]
        if self.data["products"]:
            self.select(ids.index(cur_id) if cur_id in ids else 0)
        else:
            self.current = None
            self.show_form(False)
        for refresh, select, key in ((self.tl_refresh, self.tl_select, "timelapses"),
                                     (self.dl_refresh, self.dl_select, "downloads")):
            try:
                refresh()
                if self.data.get(key):
                    select(0)
            except Exception:
                pass
        self.dirty = False
        self.title("Store Editor")
        self.refresh_changes()

    def on_close(self):
        if self.dirty:
            ans = messagebox.askyesnocancel("Store Editor", "Save your changes before closing?")
            if ans is None:
                return
            if ans:
                self.save()
        self.destroy()


class PublishWindow(tk.Toplevel):
    """Shows progress while committing and pushing to GitHub."""

    def __init__(self, app):
        super().__init__(app)
        self.title("Publishing…")
        self.geometry("620x380")
        self.transient(app)
        ttk.Label(self, text="Publishing your store to GitHub", style="Title.TLabel").pack(anchor="w", padx=14, pady=(14, 4))
        ttk.Label(self, text="If a GitHub sign-in window pops up, sign in — you only need to do that once.",
                  style="Muted.TLabel").pack(anchor="w", padx=14)
        self.log = tk.Text(self, height=12, font=("Consolas", 9), relief="solid", borderwidth=1)
        self.log.pack(fill="both", expand=True, padx=14, pady=10)
        self.close_btn = ttk.Button(self, text="Close", command=self.destroy, state="disabled")
        self.close_btn.pack(pady=(0, 12))
        self.grab_set()                # no editing while publishing
        self.synced = False
        self.messages = queue.Queue()  # worker thread -> window (tkinter isn't thread-safe)
        threading.Thread(target=self.run, daemon=True).start()
        self.poll()

    def poll(self):
        try:
            while True:
                kind, text = self.messages.get_nowait()
                self.log.insert("end", text + "\n")
                self.log.see("end")
                if kind != "line":
                    self.title("Published!" if kind == "ok" else "Publish failed")
                    self.close_btn.config(state="normal")
                    try:
                        if self.synced:
                            self.master.reload_data()
                        else:
                            self.master.refresh_changes()
                    except Exception:
                        pass
                    if kind == "ok":
                        self.master.after(400, self.master.fb_offer)
                    return
        except queue.Empty:
            pass
        self.after(100, self.poll)

    def write(self, text):
        self.messages.put(("line", text))

    def finish(self, ok, msg):
        self.messages.put(("ok" if ok else "fail", "\n" + msg))

    def run(self):
        self.write("Collecting changes…")
        try:
            stamp_asset_versions()
        except Exception as e:             # never let this stop a publish
            self.write(f"(Couldn't refresh page version tags: {e})")
        git("add", "-A")
        ok, out = git("status", "--porcelain")
        if out.strip():
            stamp = datetime.now().strftime("%Y-%m-%d %H:%M")
            ok, out = git("commit", "-m", f"Store update {stamp}")
            self.write(out.splitlines()[0] if out else "")
            if not ok:
                return self.finish(False, "✗ Couldn't save the update:\n" + out)
        else:
            self.write("No new changes since last publish — pushing anyway in case the last one didn't go through.")

        synced, problem = sync_with_github(self.write)
        if problem:
            return self.finish(False, "✗ " + problem)
        if synced:
            self.synced = True
            self.write("✓ Combined with changes made on the admin page.")

        self.write("Uploading to GitHub…")
        ok, out = git("push", "-u", "origin", "main")
        if not ok and ("rejected" in out or "fetch first" in out):
            # The GitHub repo has files we don't have (e.g. a README made on github.com). Merge them in.
            self.write("GitHub has some files this computer doesn't — merging them in…")
            ok2, out2 = git("pull", "--no-rebase", "--no-edit", "--allow-unrelated-histories",
                            "-X", "ours", "origin", "main")
            self.write(out2)
            if ok2:
                ok, out = git("push", "-u", "origin", "main")
        self.write(out)
        if ok:
            url = self.site_url()
            self.finish(True, "✓ Done! Your website updates in about a minute."
                        + (f"\n\n   {url}" if url else ""))
        else:
            hint = ""
            if "Authentication" in out or "could not read Username" in out or "403" in out:
                hint = "\n\nGitHub sign-in failed. Try Publish again and sign in when the window appears."
            elif "not found" in out.lower():
                hint = "\n\nThe repository address looks wrong. Check it on github.com."
            self.finish(False, "✗ Upload failed." + hint)

    def site_url(self):
        return site_url()


if __name__ == "__main__":
    app = StoreEditor()
    if app.winfo_exists():
        app.mainloop()
