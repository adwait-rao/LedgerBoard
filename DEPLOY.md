# LedgerBoard :- Free Cloudflare Workers Deployment Guide

Your `/cloudflare/` folder is now a **complete** Cloudflare Workers backend with:
- **Static Assets** serving the built React app (`dist/`) with SPA fallback
- **D1 (SQLite)** for users, sessions, edge-safe OAuth states, teams, invites, and projects
- **One SQLite Durable Object per project** (`ProjectDO`) using the **WebSocket Hibernation API**, `mutationId` deduplication, monotonic `seq` replay, fractional ordering, per-field LWW, outdated description conflict preservation, decision log replacements, live role re-checks, and instant disconnect on member removal
- **GitHub OAuth** + **Email/Password sign-in** (using Web Crypto `PBKDF2-SHA256` — zero native Node dependencies)

Everything below runs on the **Cloudflare Workers Free plan** (no credit card required for `workers.dev`):
- Workers + Durable Objects (SQLite): 100,000 requests/day free; hibernating WebSockets don't count toward duration
- D1 SQLite database: free tier included

---

## Step 1: Log in to Cloudflare

Make sure you have a free account at https://dash.cloudflare.com, then run in your project folder:

```bash
npx wrangler login
```

---

## Step 2: Create the D1 Database

```bash
npx wrangler d1 create ledgerboard-d1
```

Copy the `database_id` printed in the terminal and paste it into `cloudflare/wrangler.toml`:

```toml
[[d1_databases]]
binding = "DB"
database_name = "ledgerboard-d1"
database_id = "YOUR_COPIED_DATABASE_ID"
migrations_dir = "migrations"
```

Apply the database schema to Cloudflare:

```bash
npx wrangler d1 migrations apply ledgerboard-d1 --remote --config cloudflare/wrangler.toml
```

*(When prompted to apply `0001_init_d1.sql`, type `y` and press Enter.)*

---

## Step 3: Build & Deploy

```bash
npm install
npm run build
npx wrangler deploy --config cloudflare/wrangler.toml
```

Wrangler will upload the built frontend + Worker + SQLite Durable Object migration (`v1`) and print your live URL, e.g.:

```
https://ledgerboard.<your-subdomain>.workers.dev
```

At this point, **email/password sign-up, teams, Kanban drag-and-drop, real-time WebSocket sync, and decision logs are already live**!

*(Optional)* Pin `APP_URL` in `cloudflare/wrangler.toml` to that exact `https://ledgerboard.<your-subdomain>.workers.dev` URL and re-run `npx wrangler deploy --config cloudflare/wrangler.toml` to lock `Origin` checks to your exact domain.

---

## Step 4: Enable GitHub OAuth (Optional)

1. Go to https://github.com/settings/developers → **OAuth Apps** → **New OAuth App**.
2. Set:
   - **Homepage URL:** `https://ledgerboard.<your-subdomain>.workers.dev`
   - **Authorization callback URL:** `https://ledgerboard.<your-subdomain>.workers.dev/auth/callback`
3. Store your credentials as encrypted Worker secrets:
   ```bash
   npx wrangler secret put GITHUB_CLIENT_ID --config cloudflare/wrangler.toml
   npx wrangler secret put GITHUB_CLIENT_SECRET --config cloudflare/wrangler.toml
   ```

---

## Optional: Local Cloudflare Simulation (Before Deploying)

You can test the exact Workers + D1 + Durable Object stack locally:

```bash
npm run build
npx wrangler d1 migrations apply ledgerboard-d1 --local --config cloudflare/wrangler.toml
npx wrangler dev --config cloudflare/wrangler.toml
```

---

## Two-Window Sync Verification Checklist

1. Open your deployed URL in **Window A** and create an account (or sign in with GitHub).
2. Open **Teams**, invite a second email as **Viewer (read-only)**, copy the invite link, and accept it in **Window B** (incognito window or second browser profile).
3. Drag tickets between columns in Window A → confirm Window B updates live with zero refresh.
4. In Window B, click **Live → Disconnect to test queue**. Make edits in Window A and Window B, then click **Reconnect & replay** → verify missed events replay and queued edits sync with zero duplicates.
5. Open the same ticket in both windows, save a description update in Window A, then save a different draft in Window B → confirm Window B rejects the stale write and keeps the user's draft text.
6. Remove Window B's user from **Teams → Members** → confirm their open WebSocket closes immediately (`4003`).
