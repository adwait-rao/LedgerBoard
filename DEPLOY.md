# LedgerBoard — Setup, Deploy & Two-Window Sync Testing

LedgerBoard runs locally/in-preview as a full-stack Express + WebSocket + SQLite app (`server.ts`) that mirrors the exact Cloudflare Workers + D1 + per-project SQLite Durable Object architecture included in `/cloudflare/`.

## 1. Local & Preview Setup

1. Install dependencies:
   ```bash
   npm install
   ```
2. Configure environment variables (`.env` locally, or **Settings > Secrets** in AI Studio):
   - `GITHUB_CLIENT_ID` — GitHub OAuth App Client ID
   - `GITHUB_CLIENT_SECRET` — GitHub OAuth App Client Secret
   - `APP_URL` — Public origin URL (injected automatically in AI Studio)
3. Start the full-stack server (port `3000`):
   ```bash
   npm run dev
   ```
4. Register these callback URLs in your GitHub OAuth App (**Settings > Developer settings > OAuth Apps**):
   - Development: `<APP_URL>/auth/callback`
   - Production: `<PROD_URL>/auth/callback`

Data files are created automatically under `data/`:
- `data/d1.sqlite` — users, hashed sessions, teams, team members, invites, projects
- `data/projects/<projectId>.sqlite` — one isolated SQLite database per project (columns, tickets, comments, decisions, decision links, event log, processed `mutationId`s)

---

## 2. Cloudflare Workers + D1 + Durable Objects Deploy

1. Authenticate with Wrangler:
   ```bash
   npx wrangler login
   ```
2. Create the D1 database and copy the returned `database_id` into `cloudflare/wrangler.toml`:
   ```bash
   npx wrangler d1 create ledgerboard-d1
   ```
3. Apply the D1 schema migration:
   ```bash
   npx wrangler d1 execute ledgerboard-d1 --file=cloudflare/migrations/0001_init_d1.sql --remote
   ```
4. Add OAuth secrets to the Worker:
   ```bash
   cd cloudflare
   npx wrangler secret put GITHUB_CLIENT_ID
   npx wrangler secret put GITHUB_CLIENT_SECRET
   ```
5. Update `APP_URL` in `cloudflare/wrangler.toml` to your Worker domain, build the React frontend, and deploy:
   ```bash
   npm run build
   npx wrangler deploy --config cloudflare/wrangler.toml
   ```

---

## 3. Two-Window Real-Time Sync Test Checklist

1. **Initial sync**: Open the app in **Window A** and sign in (create an account or continue with GitHub). Open **Window B** signed into the same project (or invite a second email via **Teams > Invite member** and accept in Window B).
2. **Instant cross-window drag & drop**: Drag a ticket between **To do** and **Doing** in Window A. Confirm it moves immediately in Window A and appears in Window B with zero reload.
3. **Offline queue & missed-event replay**:
   - In Window B, click **Live** in the top-right toolbar and choose **Disconnect to test queue**.
   - Make an edit in Window A (move a ticket, post a comment, or log a decision).
   - While Window B is **Offline**, add a new ticket in Window B (observe the queued count increment).
   - Click **Reconnect & replay** in Window B. Confirm missed events from Window A replay and Window B's queued edit syncs to Window A without duplication.
4. **Description conflict preservation**:
   - Open the same ticket in both windows.
   - Edit and save the description in Window A (version increments from `v1` to `v2`).
   - Save a different description draft in Window B.
   - Confirm Window B rejects the outdated write, **keeps the user's draft text**, displays the latest saved version, and offers **Overwrite with my draft** or **Load latest**.
5. **Role check & instant disconnect**:
   - Invite a second user as **Viewer (read-only)**; confirm edit controls are disabled and server rejects any mutation.
   - Remove that member from **Teams > Members** while their tab is open; confirm their WebSocket closes immediately (`4003 Removed from team`).
