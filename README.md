# Paper Roadmap

A lightweight, flowchart-style planner for the papers and blog posts you want to read. Paste a link and it appears as a card with a preview. Stack cards into day piles like lego bricks, then tick them off. It keeps **alphaXiv** and your **reading-notes Google Doc** in sync, so links don't get bookmarked and forgotten.

It only stores links and light metadata (title, authors, short snippet). It never stores paper contents.

## What happens when…

| You… | Roadmap | alphaXiv (papers) | Notes doc |
|---|---|---|---|
| paste / add a link | card lands in the chosen pile with a preview | saved to **Want to read** | – |
| click a card | opens it (papers open on alphaXiv), marks it **Reading** | moved to **Reading** | adds `link - Title` under *Papers/Blogs I've Read* with an empty bullet for notes |
| tick ✓ | card animates out and moves to **Completed** | moved to **Completed** | finds the entry by link and ticks it ✅ (adds it first if missing) |
| undo from Completed | back to today as Reading | back to **Reading** | removes the ✅ |

Other shortcuts and features:

- Paste a link anywhere on the page (no need to focus the input). <kbd>/</kbd> focuses the add bar; <kbd>1</kbd>/<kbd>2</kbd> switch tabs.
- Drag a link from your browser's address bar onto any day.
- Days have goals and progress bars. Unfinished past days show **Roll over to today**.
- Bare arXiv ids (`2610.24061`) work. Links from arXiv, alphaXiv and Hugging Face papers are all recognised as the same paper.
- Works offline / without a backend (local only). Connect the backend to sync across machines.

## Architecture

```
GitHub Pages (this repo, rebuilt on every push to main)
        │  fetch (text/plain POST, token-protected)
        ▼
Google Apps Script web app — bound to your notes doc   (backend/Code.gs)
  ├─ roadmap state → one small JSON file in your Drive
  ├─ previews      → arXiv API / OpenGraph tags
  ├─ alphaXiv      → MCP server  https://api.alphaxiv.org/mcp/v1  (API key)
  └─ notes doc     → DocumentApp (append entries, tick ✅)
```

No secrets live in this repo. The alphaXiv key, the token and your doc id all stay in the Apps Script's Script Properties. Each browser stores only the web-app URL and token.

## Setup (once, ≈2 min)

1. Open your notes doc → **Extensions → Apps Script**. Replace `Code.gs` with [`backend/Code.gs`](backend/Code.gs) (or use **⚙ Settings → Copy script** in the app).
2. Create an alphaXiv API key (alphaxiv.org → Settings → MCP/API) and paste it into `ALPHAXIV_API_KEY` at the top.
3. Choose `setup` → **Run** → approve. Copy the **TOKEN** from the execution log.
4. **Deploy → New deployment → Web app**. Execute as **Me**, access **Anyone**. Copy the URL.
5. In the app: **⚙ Settings**, paste the URL and token, then **Connect**. Use **Copy link for another machine** to connect your other computers in one click.
6. Optional: **Import already-read entries from doc** fills *Completed* from what's already in your notes.

Updating the backend later: paste the new `Code.gs`, then go to **Deploy → Manage deployments → ✎ → Version: New version**. The URL stays the same. The app warns you when the script is out of date.

## Develop

```bash
npm install
npm run dev      # http://localhost:5173
npm run build
```

## Self-hosting on your tailnet (shared data on every device)

`server/server.mjs` is a zero-dependency Node server. It serves the app and the same `/api` as the Apps Script backend, keeping state in `~/.paper-roadmap/state.json` with daily backups. Each device opens one HTTPS URL on your tailnet and sees the same roadmap. The app connects to it automatically.

On a Mac that stays on:

```bash
curl -fsSL https://raw.githubusercontent.com/Sylindril/paper-roadmap/main/server/install-mac.sh | bash
```

The script installs Node into `~/.local/node`, clones the repo, registers a launchd agent and runs `tailscale serve`. The site is then at `https://<mac>.<tailnet>.ts.net`. Every 5 minutes the server pulls the latest `main` and rebuilds, and it restarts itself if the server code changed.

Optional `~/.paper-roadmap/config.json` keys: `alphaxivApiKey`, `docUrl`, `appsScriptUrl` + `appsScriptToken` (the server forwards doc edits to the Apps Script backend), `token`, `autoUpdate`.

To move links you added on another copy, such as the github.io page: open ⚙ Settings there and connect to `https://<mac>.<tailnet>.ts.net/api` with any token. Your local links upload, and from then on both copies stay in sync.
