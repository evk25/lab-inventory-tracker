# Mock Outline Wiki (Discord Auth + Embedded Inventory Portal)

Local Docker Compose stack running [Outline](https://github.com/outline/outline) on `http://192.168.1.170:3000` to test:

1. Native **Discord OAuth2** sign-in (with optional Discord server & role restrictions).
2. Embedding the Lab Inventory Control Panel (`http://192.168.1.170:8000/portal/`) inside an Outline wiki page titled **"Inventory"** — **no custom Outline plugin or fork is required**.

---

## 1. Install Docker & Docker Compose (Ubuntu)

If Docker is not yet installed on this host:

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl gnupg

sudo install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg | sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
sudo chmod a+r /etc/apt/keyrings/docker.gpg

echo \
  "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] \
  https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | \
  sudo tee /etc/apt/sources.list.d/docker.list > /dev/null

sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin

# Allow running docker without sudo (log out and back in, or run `newgrp docker`)
sudo usermod -aG docker "$USER"
newgrp docker

docker compose version
```

---

## 2. Create the Discord OAuth2 Application

Outline natively supports Discord OAuth2 (`plugins/discord/server/auth/discord.ts`).

1. Go to the [Discord Developer Portal](https://discord.com/developers/applications) and click **New Application** (e.g., `Lab Wiki (Mock)`).
2. Open the **OAuth2** tab in the left sidebar.
3. Copy the **Client ID**.
4. Click **Reset Secret** and copy the **Client Secret** (shown once).
5. Under **Redirects**, click **Add Redirect** and add the exact callback URL:
   ```text
   http://192.168.1.170:3000/auth/discord.callback
   ```
   *(Discord allows `http://` redirect URIs for private LAN IPs like `192.168.x.x`; include the port and no trailing slash.)*
6. Click **Save Changes**.
7. *(Optional, recommended)* To restrict logins to your lab's Discord server:
   - Enable **Developer Mode** in Discord (`Settings → Advanced → Developer Mode`).
   - Right-click your Discord server icon → **Copy Server ID** for `DISCORD_SERVER_ID`.
   - Optionally right-click specific role(s) → **Copy Role ID** for `DISCORD_SERVER_ROLES` (comma-separated).
8. Edit `mock-wiki/.env` (already created from `.env.example` with pre-generated `SECRET_KEY`, `UTILS_SECRET`, and `POSTGRES_PASSWORD`, and gitignored via `mock-wiki/.gitignore`) and fill in:
   ```env
   DISCORD_CLIENT_ID=...
   DISCORD_CLIENT_SECRET=...
   DISCORD_SERVER_ID=...      # optional
   DISCORD_SERVER_ROLES=...   # optional, requires DISCORD_SERVER_ID
   ```

*(If recreating `.env` from `.env.example`, generate secrets with `openssl rand -hex 32`.)*

---

## 3. Launch Outline

From `mock-wiki/`:

```bash
cd /home/evan/projects/lab-inventory-tracker/mock-wiki
docker compose up -d
```

Watch startup & database migrations:

```bash
docker compose logs -f outline
```

Verify health:

```bash
curl -fsS http://192.168.1.170:3000/_health
# Expected: OK
```

Open `http://192.168.1.170:3000` in your browser and click **Sign in with Discord** to initialize your workspace and admin account.

---

## 4. Provision the "Inventory" Page with Embedded Portal

### Option A: Automated Script (`provision_inventory_page.py`)

1. In Outline, click your avatar/settings → **Settings → API & Apps → New API Key**.
2. Create a token (e.g., `inventory-provisioner`) and copy it (`ol_api_...`).
3. Run the provisioning script:

```bash
python3 /home/evan/projects/lab-inventory-tracker/mock-wiki/provision_inventory_page.py \
  --url http://192.168.1.170:3000 \
  --token "ol_api_YOUR_TOKEN_HERE"
```

Useful flags:
- `--replace`: Delete and re-import the `"Inventory"` page if it already exists.
- `--include-kiosk-page`: Also create a `"Shelf Kiosk"` page embedding `http://192.168.1.170:8000/phone/`.
- `--portal-url` / `--phone-url` / `--collection` / `--title`: Override defaults.

The script creates (or reuses) the **`Lab`** collection, imports an HTML document containing Outline's native embed node (`<iframe class="embed" data-canonical-url="http://192.168.1.170:8000/portal/" ...>`), and sets `fullWidth: true`.

### Option B: Manual Insertion in Outline's Editor

Stock Outline includes a built-in generic iframe embed (`shared/editor/embeds/index.tsx`, matching `^https?://(.*)$`). Because its `matchOnInput` is `false`, pasting a bare URL will **not** auto-embed it; instead:

1. Create a document titled **`Inventory`** and toggle **Full width** in the document `•••` menu.
2. Type `/embed` in the editor and press Enter.
3. Paste `http://192.168.1.170:8000/portal/` and confirm.
4. Drag the bottom resize handle on the iframe to your preferred height (default is `400px`).

---

## 5. Important Caveats & Technical Notes

- **No custom Outline plugin required**: Modern stock Outline includes a generic `Embed` descriptor (`id: "embed"`, `regexMatch: [/^https?:\/\/(.*)$/]`) that renders any `http://` or `https://` URL inside `<iframe sandbox="allow-same-origin allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms allow-downloads allow-storage-access-by-user-activation" ...>`. Outline's own CSP (`server/middlewares/csp.ts`) sets `frame-src * data:`, so Outline itself does not block framing LAN URLs.
- **Why `documents.import` (HTML) is used instead of `documents.create` (Markdown)**: Outline's `/api/documents.create` converts bare URLs only for embeds with `matchOnInput: true` (e.g., YouTube/Figma), and its Markdown parser turns arbitrary `[url](url)` links into plain link paragraphs rather than `embed` nodes. `/api/documents.import` with `text/html` parses via ProseMirror's DOM parser (`Embed.schema.parseDOM`), producing a genuine interactive iframe `embed` node.
- **`X-Frame-Options` & CSP `frame-ancestors` on the Inventory Backend**:
  - The inventory backend (`http://192.168.1.170:8000`) must **not** send `X-Frame-Options: DENY` or `SAMEORIGIN`, and must **not** send `Cross-Origin-Embedder-Policy` other than `unsafe-none`.
  - **Subtle Outline `/embed` preflight check** (`server/utils/embeds.ts`): When inserting via the `/embed` UI menu, Outline fetches the target URL server-side and rejects `Content-Security-Policy: frame-ancestors ...` **unless `*` is listed or `frame-ancestors` is omitted** (even a specific origin like `frame-ancestors http://192.168.1.170:3000` is treated as blocked by Outline's conservative parser). The `provision_inventory_page.py` HTML import bypasses that preflight check, while browsers still enforce the real `frame-ancestors` header normally.
- **Plain HTTP on LAN (`FORCE_HTTPS=false`, `PROXY_HEADERS_TRUSTED=false`)**:
  - Required when accessing Outline directly at `http://192.168.1.170:3000` without TLS/reverse proxy; otherwise Outline redirects to `https://` and marks OAuth state cookies `Secure`.
  - **Mixed content warning**: When moving to a production `https://` Outline wiki, the embedded inventory portal must also be served over `https://` (browsers block `http://` iframes inside `https://` pages).
- **Future Discord Identity / SSO Forwarding**:
  - Outline runs the embedded portal in a cross-origin `<iframe>` (`:3000` vs `:8000`) and does **not** forward its `accessToken` cookie or logged-in Discord user identity into arbitrary iframes.
  - For future identity integration (e.g., auto-populating `borrower` / `added_by` from Discord):
    1. **Reverse-proxy SSO (recommended for production)**: Host both Outline and the Inventory app under the same domain/proxy (e.g., behind Caddy/Nginx + OAuth2 Proxy or Authentik/Discord OAuth) so a shared auth header/cookie authenticates both apps seamlessly; or
    2. **Independent Discord OAuth2 in Inventory**: Let the inventory portal run its own Discord OAuth2 login (same Discord app with a second redirect URI `.../auth/discord/callback`, or popup login inside the iframe since `allow-popups` and `allow-same-origin` are enabled on Outline's iframe sandbox).

---

## 6. Usage & Operations

### Firewall (LAN Access)
If `ufw` is active on the host VM and you are accessing Outline from another workstation or phone on the LAN, allow port `3000` (alongside port `8000` for the inventory server):
```bash
sudo ufw allow 3000/tcp
sudo ufw allow 8000/tcp
```

### Testing the Embedded Pages
1. Make sure the Lab Inventory Tracker backend is running on `0.0.0.0:8000` (from the repo root):
   ```bash
   .venv/bin/uvicorn main:app --app-dir backend --host 0.0.0.0 --port 8000
   ```
2. Open Outline at `http://192.168.1.170:3000` and sign in with Discord.
3. Navigate to **`Lab → Inventory`** to use the embedded Control Panel (`http://192.168.1.170:8000/portal/`).
   - Drag the handle along the bottom edge of the embed frame to resize its height if needed.
   - Use the top links on the page to jump to standalone `/portal/` or `/phone/` views.
4. If you ran `provision_inventory_page.py --include-kiosk-page`, open **`Lab → Shelf Kiosk`** to test the mobile `/phone/` view embedded in a separate page (available on the `phone` branch).

### Common Stack Commands
Run inside `mock-wiki/`:
```bash
# View container status
docker compose ps

# Follow Outline server logs
docker compose logs -f outline

# Stop the stack (preserves Postgres, Redis, and Outline volumes)
docker compose down

# Full wipe / fresh reset (DELETES all mock wiki pages and users)
docker compose down -v
```

### Troubleshooting
- **Discord login redirects to `https://` or loops**: Confirm `FORCE_HTTPS=false` and `PROXY_HEADERS_TRUSTED=false` in `mock-wiki/.env`, and verify the redirect URI in the Discord Developer Portal matches `http://192.168.1.170:3000/auth/discord.callback` exactly (no trailing slash).
- **Blank iframe / connection refused inside `"Inventory"`**: Confirm the inventory server is running on `0.0.0.0:8000` (not `127.0.0.1`) and reachable directly from your browser at `http://192.168.1.170:8000/portal/`.
- **`provision_inventory_page.py` says document already exists**: Pass `--replace` to delete and re-import the `"Inventory"` page cleanly.
