# Els Tricolors: FM27 stream system

Stream overlays, a phone control panel, Twitch chat features and a "save hub" website for an FC Andorra save in
Football Manager 2027. It all runs on your own PC. Nothing is hosted in the cloud, and nothing reads the FM save
file or the game's memory.

The data comes from three places:

1. **A walkthrough video** you record before each stream. Claude Code reads it with `/update-from-video` and writes
   `data/stream-data.json`: squad, table, results, fixtures, stats, tactics and news.
2. **The score reader (OCR)**, which watches the match screen through OBS for a live scoreboard and goal alerts.
3. **The control panel** on your phone, for goals, cards, corrections and anything the other two miss.

Contents:
[Setup](#1-setup) ·
[OBS](#2-obs-browser-sources) ·
[obs-websocket](#3-turn-on-obs-websocket) ·
[Claude API key](#4-claude-api-key-optional) ·
[Calibration](#5-calibrate-the-score-reader) ·
[Twitch](#6-twitch-chat) ·
[Before each stream](#7-before-each-stream) ·
[Save hub](#8-the-save-hub) ·
[Publishing the hub](#9-publishing-the-hub) ·
[Troubleshooting](#10-troubleshooting) ·
[Files](#11-where-things-live)

---

## 1. Setup

You need Windows 10 or 11, OBS Studio 30 or newer, and Claude Code (for `/update-from-video`).

1. Get the project onto your PC (clone it with git, or download the ZIP from GitHub and unzip it).
2. Double-click **`start.bat`**. On the first run it:
   - checks for Node.js and tells you the install command if it's missing,
   - runs `npm install`,
   - sets up Python for the score reader (`.venv`),
   - starts the server and prints every URL you need.
3. If something is missing, run the doctor. It checks Node, Python and ffmpeg and prints the exact install command:

   ```bash
   npm run doctor
   ```

   The installs it suggests, in PowerShell:

   ```bash
   winget install -e --id OpenJS.NodeJS.LTS
   ```

   ```bash
   winget install -e --id Python.Python.3.12
   ```

   ```bash
   winget install -e --id Gyan.FFmpeg
   ```

   Close and reopen the terminal after installing, then run `start.bat` again.
4. Optional secrets go in **`secrets.json`** in the project folder. Copy `secrets.example.json` to `secrets.json` and fill
   in only what you use. `secrets.json` is git-ignored and the server never sends it to any page.

   ```json
   {
     "obsPassword": "",
     "anthropicApiKey": "",
     "twitchBotUsername": "",
     "twitchBotOauth": ""
   }
   ```

Everyday settings (port, colours, Twitch channel, cooldowns, layout) are in **`config.json`**. The server picks up most
changes without a restart. The default port is **3030**.

When it's running, the terminal shows:

```
OBS browser sources (1920x1080):
  http://localhost:3030/overlay/stage
  http://localhost:3030/overlay/alerts
  http://localhost:3030/overlay/scoreboard
  http://localhost:3030/overlay/ticker
From your phone (same Wi-Fi):
  http://192.168.x.x:3030/control
Save hub: http://localhost:3030/hub
```

## 2. OBS browser sources

Add one **Browser** source per overlay. For each one:

1. In the scene, **Sources → + → Browser**, and give it a name (e.g. "FM stage").
2. **URL:** from the list below. **Width 1920, Height 1080.** Leave "Use custom frame rate" off.
3. Leave **Custom CSS** at its default (it makes the background transparent).
4. Turn **off** "Shutdown source when not visible", so alerts aren't missed while you're in another scene.
5. The source should cover the whole canvas. Right-click → Transform → Fit to screen if it doesn't.

| Source | URL | What it shows |
|---|---|---|
| Scoreboard | `http://localhost:3030/overlay/scoreboard` | Always-on score, clock and teams during a match |
| Stage | `http://localhost:3030/overlay/stage` | Rotating graphics: player cards, top scorers, table, form, predicted XI, polls |
| Ticker | `http://localhost:3030/overlay/ticker` | Fun-fact badges, bottom right |
| Alerts | `http://localhost:3030/overlay/alerts` | Goal celebrations, chants and banners (keep this source on top) |
| All in one | `http://localhost:3030/overlay/all` | Everything above in one source, if you prefer |

Keep **Alerts** at the top of the source list. Graphics stay out of the webcam corner (`config.json → layout.safeZones`).
If you move your camera, update the safe zone there; the terminal warns if a graphic would overlap it.

After editing a page or the colours, right-click the source → **Refresh**.

## 3. Turn on obs-websocket

The score reader and table scan take screenshots of your game capture through OBS's built-in WebSocket server.

1. In OBS: **Tools → WebSocket Server Settings**.
2. Tick **Enable WebSocket server**. Leave the port at **4455**.
3. Tick **Enable Authentication**, then click **Show Connect Info** and copy the **Server Password**.
4. Paste it into `secrets.json` as `"obsPassword"`.
5. In `config.json`, set `obs.source` to the exact name of your game capture source (e.g. `"Game Capture"`).

The **Score reader** line on the panel's Match tab shows **Ready** (or **Reading** during a match) when it works. If OBS isn't running, the reader falls back to
capturing the monitor in `config.json → ocr.monitor`.

## 4. Claude API key (optional)

Only the **Scan table** button uses it, to read FM's league table screen mid-stream. Without a key, scans use the local
reader and always go to the review sheet on your phone. With a key, a clean read applies straight away.

1. Create a key in the Claude Console (console.anthropic.com → API keys).
2. Put it in `secrets.json` as `"anthropicApiKey"`. The server reads it each time it scans, so no restart is needed.

Each scan sends one cropped image of the table and costs a few cents. The model is set in `config.json → tableScan.model`.
`/update-from-video` runs inside Claude Code and doesn't use this key.

## 5. Calibrate the score reader

Do this once, and again if you change FM's match screen layout or your OBS capture.

1. Start a match in FM so the match screen is showing, with OBS running.
2. On the PC, open `http://localhost:3030/calibrate`.
3. Click **Grab frame from game**, then draw the boxes on the frame:
   - **Anchor:** something on the match screen that never changes (it tells the reader the match screen is showing).
   - **Home score**, **Away score** (or one **Score** box), and **Clock**.
   - **Table** (optional): the league table area, for **Scan table**.
4. Click **Test read**: the reads should match the screen. Then **Save boxes**.

Turn the reader on or off from the panel's Match tab. A goal it detects shows a prompt on your phone to pick the scorer.
If you don't answer within 15 seconds it celebrates without a name (`config.json → match.promptSec`; set
`match.autoCelebrate` to `true` to celebrate straight away and name the scorer afterwards).

## 6. Twitch chat

Reading chat needs no login. Replies in chat need a separate bot account (optional).

1. In `config.json`, set `twitch.channel` to your channel name, e.g. `"elstricolors"`.
2. Restart. The panel's **Chat** tab says "Reading #yourchannel".

What chat can do:

| Command | Who | What happens |
|---|---|---|
| `!lima`, `!ndjantou`, … | everyone | The player's chant pops up on stream (from `chants.json`) |
| `!stats <player>` | everyone | Shows the player card, "requested by" the viewer |
| `!hub` | everyone | Posts the save hub link (needs `hub.publicUrl`, see section 9) |
| `!1` … `!4` | everyone | Votes in a running poll (latest vote counts) |
| `!goal [player]`, `!card <player>`, `!fact` | mods, broadcaster | Logs a goal, shows a player card, shows a fun fact |

Mods and you skip cooldowns; the cooldowns for everyone else are in `config.json → cooldowns`. Each feature has a switch
on the Chat tab, and **Try a command** there runs any command as a test without going live.

**Chants:** edit `chants.json`. Each player has `aliases` (what chat can type) and `chants` with `{name}`, `{short}` and
`{club}` placeholders. Changes apply immediately.

**Polls:** start one from the Chat tab (2 to 4 options, optional time limit). It takes over the stage graphic until it ends.

**Bot replies (optional):**

1. Create a second Twitch account for the bot and make it a mod in your channel (`/mod botname`).
2. Get a user access token for the bot with the `chat:read` and `chat:edit` scopes. The official
   [Twitch CLI](https://dev.twitch.tv/docs/cli/) can do this: register an application at dev.twitch.tv, then run
   `twitch token -u -s "chat:read chat:edit"` while logged in as the bot.
3. Put `"twitchBotUsername"` and `"twitchBotOauth"` in `secrets.json`. With no token, `!hub` and poll results show on
   the overlay instead of in chat.

## 7. Before each stream

1. **Record a walkthrough** of the save in OBS (**Start Recording**) at 1080p, following
   [docs/recording-checklist.md](docs/recording-checklist.md). It takes about five minutes: squad views, league table,
   stats screens, fixtures, tactics and the portal. Don't advance time in FM while recording.
2. **Put the video in `./videos`** (anywhere inside it; the newest file is used).
3. In Claude Code, in this folder, run **`/update-from-video`**. It pulls frames out of the video, reads every screen,
   checks the numbers add up (points, goal difference, positions), and writes the new snapshot, the fun facts and
   `data/changes.md`. Anything it wasn't sure about goes to `data/flags.json` rather than being guessed.
4. **Review on your phone:** open `/control` → **Review**. Fix any flagged values, check the facts on the **Facts** tab,
   and set the predicted XI on the **XI** tab if it changed.
5. **Go live.** During matches, use the **Match** tab: kick-off, goals (or let the score reader prompt you), full time.
   At full time the league table updates provisionally; **Scan table** confirms it from FM's table screen.
6. **Update the public hub** (if it's on Vercel, see section 9): commit and push the new data, and Vercel rebuilds the
   site in about a minute. `/update-from-video` offers to do this for you at the end.

   ```bash
   git add data chants.json
   ```

   ```bash
   git commit -m "Update from video"
   ```

   ```bash
   git push
   ```

## 8. The save hub

A small website about the save, built from the same data: `http://localhost:3030/hub` (or `/hub` on your phone).

- **Home:** league position, form, next fixture, latest results, top scorers, fun facts, and what changed since the
  last update.
- **Squad:** sortable table with a position filter and search.
- **Player pages:** profile, season stats, league rankings, their chant, goals logged on stream, and trend charts
  (goals, assists, rating, appearances) that fill in as you record more updates.
- **Table:** the full league table with zones, a chart of our position over the season and a points race chart.
- **Fixtures & results:** every match; each result opens a match page with the score and, for matches played on stream,
  the scorers and minutes from the goal log.
- **Records:** season-by-season summary, all-time top scorers, assisters and appearances, goals logged on stream,
  biggest wins and defeats, milestones, and transfers (when a video includes the transfers screen).
- **Stream log:** every video update and every match played on stream, newest first.

Each season is kept separate: when the in-game season rolls over, the old season moves under **Season ▾** in the header.
The hub only reads data; there are no logins and nothing on it changes anything.

### What it looks like

Home, records and the phone squad page use the real save data (one update so far). The player, table and season-menu
shots use test data with two updates and a past season, so the charts have lines.

| Home | Player |
|---|---|
| ![Hub home page: 10th of 22, form, next fixture, latest results, top scorers, fun facts](docs/screenshots/hub-home.png) | ![Player page for Luis Lima: stat tiles, rankings, chant, goals logged on stream, trend charts](docs/screenshots/hub-player.png) |

| Table | Records |
|---|---|
| ![League table with zones, position chart and points race](docs/screenshots/hub-table.png) | ![Records: season by season, all-time scorers, biggest wins and defeats, milestones](docs/screenshots/hub-records.png) |

| Squad on a phone | Season menu on a phone |
|---|---|
| <img src="docs/screenshots/hub-squad-phone.png" alt="Squad table on a phone with search and position filter" width="300"> | <img src="docs/screenshots/hub-seasons-phone.png" alt="Season menu open on the home page on a phone" width="300"> |

## 9. Publishing the hub

The public hub is a static, read-only copy of the local one: plain HTML, CSS and the font, with relative links. It
never includes the control panel, the overlays, the API, `config.json`, `secrets.json` or chat details, and the build
stops with an error if any page would contain one of your secrets.

### Vercel, from GitHub (recommended)

Vercel builds the site from this repository and rebuilds it every time you push to `main`. The repo's `vercel.json`
tells it to run `npm run export-hub` and publish only the `public-hub` folder, so nothing else in the repo is served.

1. Go to vercel.com and sign in with GitHub.
2. **Add New… → Project → Import Git Repository**, and pick this repository. If it isn't listed, click
   **Adjust GitHub App Permissions** and give Vercel access to it (private repositories are fine on the free plan).
   - If Vercel shows **Import multi-service project** and there's no Deploy button, click **Import single project**
     on the "app · Express" row. Don't use that page's **Copy prompt** suggestion: it would deploy the server too.
3. Leave the settings as Vercel fills them in from `vercel.json`: Framework Preset **Other** (if it says Express,
   change it to Other), Root Directory `./`, no environment variables. Click **Deploy**.
4. After about a minute you get an address like `https://fm-project-chi.vercel.app`. To choose a nicer one, open the
   project → **Settings → Domains** and add e.g. `els-tricolors-hub.vercel.app`.
5. Check that `https://<your address>/control` shows a 404 page. If it shows the control panel, Vercel deployed the
   server: set Framework Preset to **Other** under **Settings → Build and Deployment** and redeploy.

From then on, the live hub updates whenever you push (step 6 of "Before each stream").

### Other hosts: build the folder yourself

```bash
npm run export-hub
```

This writes the site to **`./public-hub`** (git-ignored). Re-run it after each `/update-from-video` and upload the
folder again.

Then pick a host (all free for a site like this):

**Netlify (simplest):** go to app.netlify.com/drop and drag the `public-hub` folder onto the page. To update, open the
site → **Deploys** and drag the new folder.

**Cloudflare Pages:** dash.cloudflare.com → **Workers & Pages → Create → Pages → Upload assets**, name the project and
drag in `public-hub`. To update from the terminal:

```bash
npx wrangler pages deploy public-hub --project-name els-tricolors-hub
```

**GitHub Pages:** use a separate public repository for the site (this project repo stays as it is).

1. Create a new public repository, e.g. `els-tricolors-hub`.
2. Copy the contents of `public-hub` into it (including the `.nojekyll` file) and push to `main`.
3. In that repository: **Settings → Pages → Build and deployment → Deploy from a branch → main / (root)**.
4. The site appears at `https://<your-username>.github.io/els-tricolors-hub/` after a minute.

Then put the address in `config.json` so `!hub` can share it:

```json
"hub": { "publicUrl": "https://fm-project-chi.vercel.app" }
```

## 10. Troubleshooting

**Phone can't open the control panel**
- The phone must be on the same Wi-Fi as the PC (not mobile data, not a guest network).
- Use the address the terminal prints under "From your phone", not `localhost`.
- Windows Firewall: the first time Node runs, allow it on **Private networks**. If you missed that prompt: Windows
  Security → Firewall & network protection → **Allow an app through firewall** → tick **Private** for Node.js.
- Your Wi-Fi must be set as a Private network: Settings → Network & internet → Wi-Fi → your network → **Private**.

**Port already in use** ("EADDRINUSE")
- Another copy is probably still running: close its terminal window. To see what's using the port:

  ```bash
  netstat -ano | findstr :3030
  ```

- Or change `port` in `config.json`, then update the OBS source URLs to match.

**The score reader misreads or doesn't see the match**
- Re-open `/calibrate` and check the boxes still line up; make the score boxes tight around the digits.
- Check `obs.source` is the game capture, and that FM isn't behind another window in that capture.
- Raise `ocr.confirmReads` (how many identical reads it needs) if it flickers.
- Fix the score from the panel at any time; turn the reader off from the Match tab if it's misbehaving.
- The terminal lines starting with `[ocr]` say what it's doing.

**Python / score reader won't start**
- Run `npm run setup` to create or repair `.venv`.
- If that fails, delete the `.venv` folder and run `npm run setup` again.
- Python must be 3.9 or newer from python.org or winget (not the Microsoft Store stub): `npm run doctor` checks.
- The overlays, panel and hub work without the score reader.

**`/update-from-video` problems**
- "No video found": the video must be somewhere inside `./videos`.
- Missing or cut-off values: see [docs/recording-checklist.md](docs/recording-checklist.md) (widen columns, scroll slowly).
- Check `data/changes.md` and `data/flags.json`, and fix values on the panel's Review tab.

**Chat commands don't work**
- `twitch.channel` in `config.json` must be your channel name; the Chat tab shows the connection state.
- Check the feature switch on the Chat tab, and that the command isn't on cooldown (mods skip cooldowns).
- Use **Try a command** on the Chat tab to test without chat.

**Overlays don't update in OBS**
- Right-click the browser source → Refresh. Check the terminal for errors, and that the URL uses the right port.

## 11. Where things live

| Path | What |
|---|---|
| `start.bat` | Double-click to start everything |
| `config.json` | Settings (no secrets) |
| `secrets.json` | Your passwords and keys (git-ignored; copy from `secrets.example.json`) |
| `chants.json` | Player chants and the names chat can use |
| `videos/` | Walkthrough recordings (`/update-from-video` reads the newest) |
| `data/stream-data.json` | The current snapshot of the save |
| `data/history/` | Earlier snapshots and the table log (feeds the hub's charts and records) |
| `data/facts.json`, `data/changes.md`, `data/flags.json` | Fun facts, what changed, what needs checking |
| `data/match-log.json` | Every match played on stream, with goals |
| `public-hub/` | The exported hub (after `npm run export-hub`; git-ignored) |
| `vercel.json`, `.vercelignore` | How Vercel builds the public hub from this repo |
| `docs/recording-checklist.md` | What to record before each stream |

Commands:

| Command | What |
|---|---|
| `npm start` | Start the server and score reader (what `start.bat` runs) |
| `npm run doctor` | Check Node, Python and ffmpeg |
| `npm run setup` | Create or repair the Python environment |
| `npm run export-hub` | Build the static hub in `./public-hub` |
| `npm test` | Run the tests |
