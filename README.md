# Crew Site

Crew sign-up and crew sheets for broadcast/videoboard productions.

- **Website**: static files (this repo), hosted free on GitHub Pages. Contains no user data.
- **Backend**: Google Apps Script attached to the crew database Google Sheet (`backend/Code.gs`).
- **Database**: the Google Sheet (`database/Crew Database Templates.xlsx` is the starting template).

**What people can do**

| Who | Can |
|---|---|
| Anyone | See the upcoming schedule (no names). Request to join the roster. |
| Roster member (Active) | Sign in with an emailed 6-digit code. Mark Available / Maybe / Unavailable + a note on each game. See crew sheets (shareable link, printable). See their own assignments, run counts and training. |
| Editor (Roster `Editor` = Y) | Build and edit crew sheets for today and future games: crews on/off, control rooms, slots, cameras, assignments, schedule, strike plan. Copy from a previous game. See everyone's run counts. |
| Admin (Roster `Admin` = Y) | Everything an editor can do, plus lock/unlock games, approve or deny join requests, and edit past games. |

---

## Try it first (demo mode)

Open `index.html` through any web server with `API_URL` left blank in `js/config.js` – the site runs the **real backend code** in your browser against fake sample data. Sign-in codes are shown on screen. "Reset demo data" in the yellow bar starts over.

```bash
python3 -m http.server 8000     # then open http://localhost:8000
```

---

## Set it up for real (about 20 minutes)

### 1. Create the database Sheet
1. Upload `database/Crew Database Templates.xlsx` to Google Drive → open it → **File › Save as Google Sheets**.
2. **File › Settings**: Locale **United States**, Time zone **(GMT-06:00) Central Time**. Save.
3. On **Roster**, replace the fake example people with real ones. **Put yourself in with Status = Active, Editor = Y, Admin = Y** – that's how you'll first sign in.
4. Clear the yellow example rows on **Game Positions, Game Schedule, Game Strike, Availability, Change Log** (fake people): select the white input cells and press Delete. Don't delete the rows themselves – the grey formula columns beside them should stay.

> Keep the header names exactly as they are – the backend finds columns by header text. On **Roster**, the training columns must stay to the right of **Notes**.

### 2. Add the backend
1. In the Sheet: **Extensions › Apps Script**.
2. Replace everything in `Code.gs` with the contents of `backend/Code.gs`.
3. **Project Settings (⚙) › Show "appsscript.json" manifest file in editor** → open `appsscript.json` and replace it with `backend/appsscript.json`. Save.
4. Pick **setup** in the function dropdown → **Run**. Approve the permissions (Google shows "unverified app" because it's your own script: *Advanced › Go to … (unsafe)*). The log should say **Setup OK**. If it lists missing tabs/columns, fix them and run again.
5. Run **testEmail** – you should get an email. (This also confirms Gmail sending works.)
6. Optional – **Project Settings › Script Properties**:
   - `APP_NAME` – shown in emails (e.g. `Baylor Broadcast Crew`)
   - `SITE_URL` – your site link, included in approval emails

### 3. Deploy the backend
1. **Deploy › New deployment** → gear icon → **Web app**.
2. Execute as: **Me** · Who has access: **Anyone** → **Deploy**.
3. Copy the **Web app URL** (ends in `/exec`).

### 4. Publish the website
1. Create a **public** GitHub repo and upload everything in this folder.
2. Edit `js/config.js`: paste the URL into `API_URL`, set `SITE_NAME` (and `SUPPORT_EMAIL` if you like).
3. Repo **Settings › Pages** → Source: *Deploy from a branch* → `main` / `(root)` → Save. The site appears at `https://<you>.github.io/<repo>/` within a minute or two.
4. Open it, sign in with your email, and you're live. For a custom subdomain, add it under Settings › Pages and create the CNAME record your DNS host shows.

### Updating the backend later
After changing `Code.gs`: **Deploy › Manage deployments › ✏️ Edit › Version: New version › Deploy**. The URL stays the same. (Saving the script alone does **not** update the live site.)

---

## How it works

- **Sign-in**: email → 6-digit code (10 minutes, 5 tries, 5 codes/hour per email). The site never says whether an email is on the roster. A successful sign-in gets a signed token good for 30 days. Only roster rows with Status = Active can sign in.
- **Join**: name, email, phone, title → email code to prove the address → added to Roster as **Pending** → an admin approves on the **People** page (or sets Status in the Sheet).
- **Crew sheets** live at `#/game/<GameCode>` – share the link; viewers must sign in. Print / PDF from the page.
- **Editing**: editors can change today's and future games unless locked. Saving replaces that game's rows on Game Positions / Game Schedule / Game Strike and updates crews and control rooms on the Master Schedule. If someone else saved in the meantime you get a "someone else saved first" warning instead of overwriting them.
- **Run counts** (done vs scheduled) come from Game Positions + the game date. Cameras also count by Hard / Handheld / PTZ from the camera position's type.
- **Training** comes from the Roster training columns (a date = trained).
- **Change Log** records sign-ups, availability changes, saves, every assignment change, locks and approvals.

## Security notes

- The Apps Script URL is public by design; every request is checked server-side (token signature, roster status, role, lock, dates).
- Phone numbers are hidden on crew sheets for anyone with **Hide Phone = Y** (editors still see them).
- Text written to the Sheet is stored as plain text (no formula injection).
- To sign **everyone** out immediately: delete the `TOKEN_SECRET` script property (a new one is created automatically).
- To remove someone's access: set their Roster Status to **Inactive** – it takes effect on their next click.
- Email limit: a personal Gmail account can send about **100 emails/day** (codes + approvals). Sessions last 30 days so normal use stays well under that.

## Files

```
index.html            the site
css/styles.css
js/config.js          ← your settings (API_URL, SITE_NAME)
js/app.js             the app
backend/Code.gs       Apps Script backend (paste into the Sheet's script)
backend/appsscript.json
demo/                 demo mode (stand-in for Google services + fake sample data). Safe to delete in production.
database/             starting Sheet template
tools/                tests: node tools/test_api.js · python3 tools/test_ui.py <url> <outdir>
```

## Troubleshooting

| Problem | Fix |
|---|---|
| "Could not reach the server" | `API_URL` must be the `/exec` URL, deployment access must be **Anyone**. |
| "Missing column … on tab …" | A header was renamed. Run `checkSetup` in Apps Script to list problems. |
| Changes to Code.gs don't show up | Deploy a **New version** (see above). |
| Times look off by hours | Sheet time zone (File › Settings) and `appsscript.json` should both be Central. |
| No code email arrives | Check spam; confirm the person is **Active** on Roster; run `testEmail`; check the daily quota in the `setup` log. |
