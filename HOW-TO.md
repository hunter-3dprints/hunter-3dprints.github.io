# Your 3D Print Store — How To

## What's in this folder

| File | What it is |
|---|---|
| **Store Editor.exe** | The program you use to add, edit and publish items. Keep it in this folder. |
| `ffmpeg.exe` | Used by the editor to crop timelapse videos. Keep it next to Store Editor.exe. Never published. |
| `products.json` | Your items and store info. The editor writes this file. |
| `images/` | Your product photos and logos. The editor copies them here for you. |
| `videos/` | Your timelapse videos (created when you add the first one). |
| `index.html`, `style.css`, `store.js` | The website itself. |
| `timelapses.html`, `timelapses.js` | The timelapse gallery page. |
| `downloads.html`, `downloads.js` | The Downloads page. |
| `downloads/` | Files you share on the Downloads page (created when you add the first one). |
| `account.html`, `account.js`, `backend.js` | Customer accounts & orders (only active once you turn them on). |
| `chat.js` | The 💬 Chat button on your website (only shows once you turn chat on). |
| `admin.html`, `admin.js`, `admin.css` | Your private admin page / phone app (orders, items, timelapses, downloads, settings). |
| `admin.webmanifest`, `admin-sw.js`, `images/app-icon-*.png` | Let the admin page install as an app on your phone. |
| `store_editor.pyw` | Source code for the editor (only needed if you want to change the program). |

The `.exe` never gets uploaded to your website (`.gitignore` leaves it out).

---

## First-time setup (about 10 minutes, once)

### 1. Make a GitHub repository
1. Sign in at https://github.com (create a free account if you need one).
2. Click **+** (top right) → **New repository**.
3. Name it **`YOUR-USERNAME.github.io`** (use your real username, e.g. `budz.github.io`).
   Your store will be at `https://YOUR-USERNAME.github.io/`.
   *(Any other name works too, but then the address is `https://YOUR-USERNAME.github.io/REPO-NAME/`.)*
4. Set it to **Public** and click **Create repository**.
5. Copy the address it shows, like `https://github.com/YOUR-USERNAME/YOUR-USERNAME.github.io.git`

### 2. Set up your store
1. Double-click **Store Editor.exe**.
2. Open the **Store settings** tab: fill in your store name, tagline, about text and **contact email**.
   (Your email is shown on the website, and email orders go to it.)
3. Delete the 4 sample items and add your own (see below).

### 3. Publish
1. Click **🚀 Publish to website**.
2. Paste the repository address from step 1.
3. Enter a name and your GitHub email (Git labels your updates with these).
4. A GitHub sign-in window will pop up. Sign in. **You only do steps 2–4 once.**

### 4. Turn on GitHub Pages
1. On your repository page on github.com, go to **Settings → Pages**.
2. Under **Build and deployment**, set Source to **Deploy from a branch**, branch **main**, folder **/ (root)**, then **Save**.
3. After a minute or two your store is live at the address shown on that page.

---

## Every day use

1. Open **Store Editor.exe**
2. Add or change items
3. Click **👀 Preview in browser** to check it (optional)
4. Click **🚀 Publish to website**. The live site updates within a minute or two.

Not sure if you've published something yet? Open the **Unpublished** tab. It lists everything that's different from your live website: new, changed or deleted items (with what changed, like "price: 5.00 → 7.50"), store settings, timelapses, and new photos or files. The tab's name shows how many changes are waiting, e.g. **Unpublished (3)**. After a successful publish it says "Everything is published".

### Item fields
- **Name / Price / Category**: Categories become filter buttons on the site. Pick an existing one from the dropdown or type a new one.
- **Subcategory** (optional): e.g. Category `Accessories`, Subcategory `Keychains`. When a visitor picks a category, a second row of buttons appears with its subcategories. The dropdown suggests subcategories you've already used in that category.
- **Description**: Leave a blank line between paragraphs.
- **Photos**: Click **Add photos…**. Big phone photos are shrunk automatically so the site stays fast. The ★ photo is the main one shown in the shop grid.
- **Choices**: For things like colors: `Red, Black, Silk Gold`. Buyers pick one before ordering.
- **Buy link**: See "Getting paid" below. Leave it empty to take orders by email.
- **Model**: Who designed it. **I designed it** shows an "Original design" tag on the item. **Free community model** shows "Community model by (designer) · see the original" in the item popup, so fill in the **Designer** and **Link** boxes (most free licenses on Printables, Thingiverse and MakerWorld require credit, and some don't allow selling prints at all, so check the license first). **Don't say** shows nothing.
- **Commercial license (Patreon)**: paste your Patreon link in **Store settings → Commercial license**. Items marked **I designed it** then show "Want to sell prints of this design? Get a commercial license on Patreon", and the link also appears in the Contact section. If it's a patreon.com link, the website's menu gets a **Patreon** tab that opens it too. Community models never show it, because they aren't yours to license.
- **In stock**: Untick to show "Sold out".
- **Coming soon**: Tick to show the item with a blue "Coming soon" badge so people can see what's next, but nobody can buy it or add it to their cart yet. Set the price to 0 to show "Price TBA". Untick it when the item is ready to sell.
- **Featured**: Adds a "Featured" badge.
- **Hidden**: Keeps the item in the editor but off the website. Use it for things you'll restock.

Use **▲ Move up / ▼ Move down** to change the order items appear in the shop.

---

## New items

- **"New" badge:** items get a green **NEW** badge for a while after you add them (14 days unless you change it in **Store settings → Selling → "New" badge**, or ⚙️ Settings in the app; 0 turns it off). The editor and the app remember the date each item was added. Items you already had got the date they first went on the site.
- **New item alerts:** with the chat on, signed-in customers can tick **✨ Tell me about new items** on their account page. Items you add after that show up as a **✨ New items** entry in their 💬 Messages (with the green dot) the next time they visit the site. It's not an email or a phone notification: they see it when they come back.

## Facebook posts

The Store Editor can post your new items to your Facebook Page: photo, price, description and a link to the item.

**One-time setup (about 15 minutes):**
1. Go to https://developers.facebook.com/apps/ (log in with the Facebook account that runs your Page). Click **Create app**, give it any name (e.g. "Shop poster"), and pick the use case **Manage everything on your Page**. Finish creating it.
2. In the app, open **App settings → Basic**. Copy the **App ID** and the **App secret** (click Show).
3. Open https://developers.facebook.com/tools/explorer/. On the right, pick your app under **Meta App**. Under **Permissions** add `pages_manage_posts`, `pages_read_engagement` and `pages_show_list`. Click **Generate Access Token**, and when Facebook asks which Pages to allow, pick your shop's Page. Copy the token.
4. In the Store Editor, open the **Facebook** tab and click **Connect Facebook Page…** (top right). Paste the App ID, App secret and token, then click **Connect**. (The token from the Explorer runs out after about an hour, so do this step right away.)

The editor turns that into a Page key that doesn't run out and keeps it on this computer only (in your Windows user folder), never on the website. The App secret isn't saved.

**Every day:** after a Publish, the editor shows the items you added since connecting (from the editor or the phone app) that haven't been posted yet. Check the photo and text, change the text if you like, untick any you don't want, and click **📣 Post**. Unticked items aren't offered again. Nothing is ever posted without you clicking Post.

**The Facebook tab** lists every item with when it went up on Facebook ("Not posted" items are in orange). Click an item to see its photo and change its text, then click **📣 Post to Facebook**. Ctrl+click to post several at once. **🔗 See it on Facebook** opens a post you made, and **↺ Reset text** brings back the standard text. Untick "After I publish, offer to post the new items" to stop the window that pops up after a Publish.

**If your posts don't show up for other people:** Facebook may only show posts from a new app to you while the app is in **Development** mode. In the app's dashboard, switch it to **Live** (Facebook asks for a link to a privacy policy first) and post again.

**If posting stops working** ("the key isn't valid any more"), for example after you change your Facebook password: make a new token (step 3) and connect again.

## Catalog mode (show items without selling)

To turn the shop into a catalog, go to **Store settings → Selling**, tick **Catalog only**, and click Publish.

- Items still show their photos, description, **price** (untick **Show prices** to hide them) and **colors/choices**, which are listed as text, e.g. "Color: red, black, blue".
- The cart, Buy/PayPal buttons and "order by email" links are hidden. Each item gets an **Ask about this item** button. With the chat on, it's **💬 Ask about this item**: it opens the chat with a new message titled "Question about: (item name)", and a link to the item is added to the message so you can see which one they mean. Asking about the same item again reopens that conversation. Signed-out visitors are asked to sign in first and then come back to the question. With the chat off, it's **✉ Ask about this item** and emails you instead (it needs your contact email).
- The menu says **Catalog** instead of Shop.
- If customer accounts are set up, people can still **sign in or make an account** (the **Sign in** link in the menu), so they can message you. Their account page shows their messages and name; the orders and shipping address are hidden.
- Coming soon / Sold out badges still show.
- To sell again, untick it and Publish. Your PayPal and online-order settings are kept.

## Getting paid

GitHub Pages only hosts plain web pages, with no server, so payments go through PayPal (or another checkout) links. For each item, the Buy button uses the **first** of these that's set up:

1. **The item's Buy link** (set per item in the editor)
2. **Your PayPal.me** (set once in Store settings, used for every item)
3. **Order by email** (opens the buyer's email app with the order filled in)

When a PayPal button is showing, buyers also get a small "or order by email instead" link.

### Option A: PayPal.me (easiest, about 2 minutes)
1. Get your link at https://www.paypal.com/paypalme. It looks like `paypal.me/YourShopName`.
2. In the editor → **Store settings**, type `YourShopName` into **PayPal.me username**. Check that **Currency code** is right (`USD`, `GBP`, `EUR`…).
3. Publish. Every item now has a yellow **Pay $24.00 with PayPal** button with the price filled in.

Things to know:
- The buyer is asked to add the item name in the PayPal note. Always check the note and amount before you ship.
- To get the buyer's shipping address and seller protection, they should pay as **Goods and Services**. Their address then shows in the payment details.
- If you charge shipping, include it in your prices.

### Option B: PayPal payment links (smoother checkout, per item)
Needs a free **PayPal Business** account. In PayPal, go to **Pay Links & Buttons** and create a link for an item. You can set its price, collect a shipping address, add shipping cost and tax, and track inventory. Copy the link and paste it into that item's **Buy link** in the editor. The button becomes **Buy with PayPal**.

You can mix both: use payment links for best sellers and PayPal.me for everything else.

### Other checkouts
A **Stripe Payment Link** or an **Etsy listing** URL also works in **Buy link**. The button then says **Buy now**.

---

## Logos
In **Store settings**, under **Logos**:
- **Main logo**: the big logo at the top of the shop. It replaces the big title text.
- **Icon**: the small logo next to your store name, also used as the browser-tab icon.

Click **Choose…** and pick an image. A white background is removed automatically, and the tab icon is made for you.

## Timelapses
Use the **Timelapses** tab in the editor. Once you've added one, your site gets:
- a **Timelapses** tab in the top menu, which opens a gallery page (`timelapses.html`) with every video, filter buttons by item category, and a search box
- a **Latest timelapses** strip on the home page (the first 3 in your list) with a "See all" link. Use **▲ Up / ▼ Down** in the editor to choose which come first.

Each video has its own share link. Open it in the gallery and copy the address, e.g. `…/timelapses.html#watch-2`.

- **Video file:** click **Choose video file…**. MP4 works best. GitHub can't store files over 100 MB, so the editor stops at 95 MB.
  Your whole site can be up to about 1 GB, so a handful of short clips is fine.
- **Cropping (keeps people out of the video):** after you choose a video, a window shows a picture from it with an orange box. Drag the box over the part to keep (drag its corners to resize it), then click **✂ Crop video**. Everything outside the box is cut out of the video file itself, so nobody standing near the printer ends up on your site. The box remembers where you put it last, so for the next video you usually just click **✂ Crop video**. **Keep whole video** skips it. To crop a video you added earlier, click **✂ Crop…** next to it. This uses `ffmpeg.exe` in this folder; keep it next to `Store Editor.exe` (it's never published). The phone app crops too: it plays the video once while cropping, so keep the screen on until it's done.
- **YouTube link (better for big or long videos):** upload the video to YouTube (set it to **Unlisted** if you don't want it in search), then paste the link. The video still plays right on your site.
- **Show with item:** links the video to an item. That item's popup gets a **▶ Watch it being printed** button, and the video gets a **See this item in the shop** button.
- **Too big?** Shrink it with the free app HandBrake (https://handbrake.fr). The "Fast 1080p30" preset usually cuts timelapses down a lot.

Click **Publish** afterwards, as usual. Big videos take a bit longer to upload.

## Downloads (free files)

Share model files, Stream Deck plugins, software setups or anything else on a **Downloads** page. It's at `…/downloads.html` and appears in the site's menu once you add something.

1. In the editor, open the **Downloads** tab and click **➕ New**.
2. Fill in a **Title** and **Category**. "3D models", "Stream Deck plugins" and "Software setups" are suggested, or type your own. Then add a **Description**.
3. Either:
   - **Choose file…**: any file type, up to 95 MB (GitHub's limit). Put several files in a .zip. Choosing a new version of a file with the same name keeps the same download link.
   - **or a link**, for bigger files or ones hosted elsewhere (Printables, MakerWorld, a GitHub release, Google Drive, Elgato Marketplace…).
4. Optional: a **Version** (e.g. 1.2.0), **Pictures** (screenshots or renders: add as many as you like; the ★ one is the cover on the Downloads page, and the download's own page shows them all with thumbnails to click through), and a **License** (e.g. "CC BY-NC 4.0").
5. Click **Publish**.

Visitors can filter by category, search, and click **🔗 Copy link** to share a single download. That link jumps straight to it, e.g. `…/downloads.html#dl-obs-scene-switcher`. The "Updated" date changes by itself when you choose a new file or change the version.

Only share files you're allowed to share: your own designs, or remixes whose license allows it.

## Customer accounts & order approval (optional)

Turning this on changes how the shop works:

- Item buttons become **Add to cart**. Customers check out with a free account on your site.
- **Placing an order charges nothing.** It arrives in the editor's **Orders** tab as "Needs approval".
- You **approve** it: set the final amount (add shipping here), and a PayPal link is filled in for you.
  Or you **decline** it with a message.
- Only after you approve does the customer see a **Pay with PayPal** button on their **My account** page.
- When the money arrives, click **Mark paid**. When you send it, click **Mark shipped** (tracking number optional).
  The customer sees each step on their account page.

Accounts and orders are stored in **Firebase**, Google's free database service. Your site stays on GitHub Pages; Firebase only holds the accounts and orders. The free plan easily covers a small shop.

### One-time setup (about 15 minutes)
1. Go to https://console.firebase.google.com and click **Create a project**. Any name works; you can turn off Google Analytics.
2. **Turn on logins:** left menu **Security → Authentication → Get started**, then on the **Sign-in method** tab click **Email/Password**, switch it **on** and **Save**.
3. **Create the database:** left menu **Databases & Storage → Firestore → Create database**. Pick a location near you and choose **production mode**.
4. **Get your config:** click the ⚙ gear → **Project settings**. Under "Your apps", click the **</>** (Web) icon, give it any nickname, then **Register app**. Copy the `firebaseConfig = { … }` block it shows.
5. In the Store Editor, open the **Orders** tab and click **⚙ Set up online orders**:
   - **Step 1:** paste the config.
   - **Step 2:** enter an email and password for your **owner account** and click **Create owner account**. This is the login you'll use in the editor to manage orders.
   - **Step 3:** click **📋 Copy rules**. In Firebase, go to **Databases & Storage → Firestore → Rules**, select everything, paste, and click **Publish**.
     These rules make sure customers can only see their own orders and only you can approve them.
   - Tick **Turn on accounts & online orders on my website** and click **Save**.
6. Click **🚀 Publish to website**. Your live store now has **Sign in** and **Cart** buttons.

The editor stays signed in to your owner account between launches. Check the **Orders** tab for new orders; the tab title shows how many need approval.

### Good to know
- **New-order alerts:** there's no automatic email when an order comes in (that needs a paid server). Open the editor to check, and use **✉ Email customer** to reply.
- **Price check:** the editor warns ⚠ if an order's prices don't match your store's current prices. Always check before approving.
- **Matching payments:** customers are asked to put their order number (e.g. `#4EE29F`) in the PayPal note, so you can match payments to orders.
- **Turning it off:** untick the box in **⚙ Set up online orders** and Publish. The shop goes back to PayPal/email buttons, and your past orders stay in Firebase.
- **Password resets:** customers can click "Forgot your password?". Firebase emails them a reset link.

## Chat with customers
Your website can show a **💬 Chat** button in the bottom corner of every page. Customers sign in (or make a free account) and send you messages; you answer in the **Chats** tab of the Shop admin app or the admin page. Replies show up live.

**Inboxes:** it works like email. Each conversation has a **subject** (e.g. "Custom dragon in purple"), and a customer can have several.
- **Customers** see their inbox when they click 💬 Chat, and under **💬 Messages** on their **My account** page. Conversations with a new reply say **New reply**, and the menu link shows a green number.
- **You** get folders in the Chats tab: **📥 Inbox** (waiting for your reply), **✅ Answered** (you replied last), **📁 Archived** (ones you filed away with the 📁 Archive button) and **All**. If a customer writes in an archived conversation, it comes back to your Inbox.
- **Starting one yourself:** open an order in the Orders tab and click **💬 Message customer**. It starts a conversation called "Your order #…" that the customer sees in their inbox.

**Turning it on (once):**
1. It needs **Customer accounts** set up (see above).
2. Update your database rules: in the Store Editor open **Online orders**, click **📋 Copy rules**, then in Firebase go to **Firestore → Rules**, select everything, paste, and click **Publish**. (The new rules add chats; your order rules stay the same.) If you pasted rules before the inboxes were added (December 18, 2026), paste them again.
3. Tick **💬 Chat button on the website** (Store settings → Selling, or ⚙️ Settings in the app), then publish.

**Email alerts:** with **Email me when someone writes** ticked, you get an email at your contact email when a customer starts a conversation or writes in one (at most one every 30 minutes per conversation). The email's subject has the conversation's subject. The emails come from FormSubmit (formsubmit.co), a free service. **The very first time, FormSubmit sends you an "activate" email: click the link in it**, or no alerts will arrive. Check your spam folder if you don't see it.

**Good to know:** the message text passes through FormSubmit for the alert email. In the app you can archive or delete a whole conversation (the buttons at the bottom of it). Customers can't see each other's chats or pretend to be you; the database rules block that.

## Admin app (manage the shop from your phone)

Your website has a private admin page that only you can use. You can install it on your phone as an app:

**https://hunter-3dprints.github.io/admin.html**

**Real Android app:** there's also an installable app (an .apk file) in `Documents\Shop admin app`. See the README there. It does the same things as this page.

**Installing it on Android:** open that link in **Chrome**, then tap **📲 Install** at the top (or Chrome's ⋮ menu → **Install app** / **Add to Home screen**). It gets an icon made from your shop icon and opens full-screen like a normal app. On a computer it works in any browser. The page isn't linked anywhere on the shop.

The app has five tabs (along the bottom on a phone):

- **Orders.** Sign in with your **owner account** (the one the Store Editor uses for orders). Approve orders (the PayPal.me link fills in for you), mark them paid or shipped with tracking, decline, email the customer or delete. Anyone else who signs in just sees "Not allowed", and the database refuses them anyway.
- **Items.** Add, edit, reorder and delete items, with photos straight from your camera or gallery.
- **Timelapses.** Add a video from your phone, or paste a YouTube link, and link it to an item.
- **Downloads.** Share a file (model, Stream Deck plugin, zip…) or a link, with a picture, version and license. Uploading a new version of the same file keeps its download link the same.
- **Settings.** Shop name, tagline, about text, contact email, currency, PayPal.me, **Catalog only / Show prices**, contact links, and your logo and icon (a white background is removed automatically).

**Save & publish** puts each change live on the website in about a minute. The phone's Back button closes a form without saving.

**File size:** from the app, videos and download files can be up to **50 MB**. For bigger ones use the Store Editor on your computer (up to 95 MB), or upload to YouTube / Google Drive and paste the link.

**Still done on the computer:** turning online orders on/off and the Firebase setup.

The first time on each phone or computer, the app asks you to connect to GitHub. Follow the steps on the page to make a **fine-grained token**:
- **Repository access:** only your store's repository.
- **Permissions:** **Contents** set to **Read and write**, nothing else.

The key is saved only on that phone or browser. If you lose a phone, delete the token on GitHub (Settings → Developer settings → Fine-grained tokens) and it stops working immediately. When the token expires, tap **Disconnect GitHub on this device** (at the bottom of Settings) and connect with a new one.

**Using both the app and the Store Editor is fine.** The editor downloads your app changes when it opens and again whenever you click Publish. It combines them piece by piece (each item, timelapse, download and setting), so nothing gets overwritten. If you change the very same field in both places before publishing, the editor's version wins.

## Customizing the look
Open `style.css` in Notepad. The colors at the top control the whole site.
For example, change `--accent: #e8572a;` to a different color code.

**Light / dark mode:** the 🌙/☀️ button in the site's menu switches it. Until a visitor presses it, the site follows their phone or computer setting, and their choice is remembered. The dark colors are in the `html[data-theme="dark"]` block right under the light ones. Black-and-white logos turn white in dark mode automatically; colorful logos are left as they are.

**The Store Editor has a dark mode too:** the 🌙 Dark mode / ☀ Light mode button in its bottom-right corner. It starts out matching your Windows setting and remembers your choice. This only changes the editor, not the website.

## If you change the editor's code
Rebuild the .exe from a terminal in this folder:
```
python -m pip install pyinstaller pillow
python -m PyInstaller --onefile --windowed --name "Store Editor" --distpath . store_editor.pyw
```

## Troubleshooting
- **Opening `index.html` directly shows "Products can't load"**: Browsers block that on purpose. Use **Preview in browser** in the editor instead.
- **Publish says sign-in failed**: Click Publish again and finish signing in when the GitHub window appears.
- **Site not updating**: Wait 2 minutes and refresh with **Ctrl+F5**. You can check progress on your repository's **Actions** tab.
- **Publish needs Git**: It's already installed on this PC. On a new PC, install it from https://git-scm.com/download/win.
