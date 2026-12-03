# Running RenVer for real

This covers three things: keeping it running on your own computer, moving it to a server with a public domain, and what to check before you trust it with real apps.

## 1. On your computer (Windows)

```bash
npm run build          # once, and again after any code change
npm start              # or: npm run serve   (builds, then starts)
```

Use the production build. `npm run dev` compiles each page the first time you open it, which is why it feels slow.

To start it by itself when you sign in (so it survives a reboot):

```bash
powershell -ExecutionPolicy Bypass -File scripts\autostart.ps1
```

Also set Docker Desktop to start at sign-in. After a reboot RenVer's watchdog restarts any app or database container that should be running and re-sends the routes to Caddy.

Remove it again with `-Remove`.

## Quick start: `npm run setup` (recommended)

```bash
git clone https://github.com/rohitindustry09/RenVer.git && cd RenVer
sudo bash scripts/install.sh --domain example.com   # server only: installs Docker, Caddy, Git, Node.js
npm ci
npm run setup                                         # asks questions, writes .env, builds, can write the service file
npm start                                             # or the systemd service it prints
```

`npm run setup` asks one question at a time (computer or server, domain, username, password, two-factor, backup passphrase, allowed addresses), can make strong passwords for you, checks your authenticator code before saving, and finishes with a readiness check. Run `npm run setup -- --check` any time to see what is missing. You can still edit `.env` by hand instead (see `.env.example`); both ways produce the same file.

**Only one settings file counts: `.env` in the project folder.** RenVer reads it itself, so `$`, `#` and Windows line endings in a password are safe. If the same setting is also in `/etc/renver.env`, the service file or your shell, that outside value wins and RenVer prints a warning at start. That is the usual reason a correct password is "wrong".

**"Unit renver.service not found"** means RenVer was only started by hand, never installed as a service. Run `npm run service` (as your normal user, not sudo): it writes the service file and prints the three `sudo` commands that install and start it.

**Why the panel may not be running after a reboot or a crash:** systemd stops retrying after a few quick failures. The service files RenVer writes now set `StartLimitIntervalSec=0` (never give up). Check `journalctl -u renver -n 50` for the reason, and `npm run setup -- --check`.

### Trying it first, with no domain (server IP and port)

`npm run setup` → "On a server" → "By the server's IP address and port". It sets `RENVER_BIND_HOST=0.0.0.0`, `RENVER_ALLOW_HTTP=true` and `RENVER_PUBLISH_APPS=true`:

- the panel opens at `http://<server ip>:3000`;
- each app opens at `http://<server ip>:<its port>` (the project page shows it; ports start at 4001);
- open those ports in the server firewall (`sudo ufw allow 3000/tcp` and the app ports). Docker may publish app ports even if ufw blocks them.

This is plain http: your password crosses the internet unencrypted and anyone can reach those ports. Use it only to try things, with two-factor on and `RENVER_ALLOWED_IPS` set to your own address. When it all works, add a domain in the panel (Domains page: it shows the exact A and TXT records to create at your DNS provider and checks them), set the panel address, remove the three lines and redeploy apps so their ports go back to private. You can add as many domains as you like, any time.

## 2. On a server (VPS)

You need a Linux server (Ubuntu 22.04+ or Debian 12+, 2 GB RAM or more) and a domain.

1. **DNS.** At your domain's DNS provider add two A records pointing at the server's public IP: `@` (the domain itself) and `*` (every subdomain). Add the panel name too if you do not use the wildcard, for example `panel`.
2. **Install tools.** Copy the project to the server, then:
   ```bash
   sudo bash scripts/install.sh --domain example.com
   ```
   It installs Docker, Caddy, Git and Node.js, after showing what it will do.
3. **Settings.** Run `npm run setup` (or create `.env` in the project folder by hand, mode 600):
   ```
   RENVER_ADMIN_PASSWORD=choose-a-long-password
   ```
   In `scripts/renver.service` set `RENVER_BASE_DOMAIN` (your domain) and `RENVER_PANEL_HOST` (for example `panel.example.com`). In production the panel refuses to start without a password.
4. **Build and run.**
   ```bash
   npm ci && npm run build
   sudo cp scripts/renver.service /etc/systemd/system/ && sudo systemctl enable --now renver
   ```
5. **Open the panel** at `https://panel.example.com`. Caddy gets the HTTPS certificate by itself the first time the name is used; ports 80 and 443 must be open in the server's firewall.
6. **Add your domain** on the Domains page and add the TXT record it shows, so RenVer knows you own it.

Updating RenVer later: copy the new code, then `npm ci && npm run build && sudo systemctl restart renver`. Your projects keep running while it restarts.

### Which port RenVer uses

`npm start`, `npm run dev` and the service all start RenVer through `scripts/launcher.mjs`. It uses port 3000, or `RENVER_PORT` if you set one. **If that port is taken it picks the next free one** and tells you, and the panel's proxy route follows automatically, so nothing needs changing.

It also refuses to start a **second** RenVer on the same data folder (two panels sharing one database would run every backup and check twice). It prints where the running one is instead. The lock lives in `data/.renver.lock` and is ignored once that process is gone, so a crash never blocks the next start.

In `scripts/renver.service`, if `node` is not at `/usr/bin/node` on your server (for example it was installed with nvm), change the `ExecStart` path (`which node` shows it).

### What those commands do

```bash
npm ci && npm run build && sudo systemctl enable --now renver
```

Each command runs only if the one before it worked (`&&`):

- `npm ci` installs the exact packages in `package-lock.json`, from scratch, so every machine gets the same result.
- `npm run build` compiles RenVer into its fast production version (the `.next` folder). This is where the UI becomes the final site.
- `sudo systemctl enable --now renver` tells systemd, the service manager built into Linux: `enable` starts RenVer at every boot, `--now` also starts it right away. It needs `sudo` because services are managed as an administrator, and it only works after the service file is installed (step 4 above).

Day to day:

```bash
sudo systemctl status renver       # is it running?
sudo systemctl restart renver      # after an update
sudo systemctl stop renver         # stop it
journalctl -u renver -f            # watch its output
```

### systemd or PM2?

systemd does the same job as PM2 (keep it running in the background, restart it if it crashes, start it after a reboot) and is already on the server, so nothing extra is installed. It also starts RenVer after Docker is up. PM2 works too if you prefer it:

```bash
npm install -g pm2
pm2 start scripts/launcher.mjs --name renver -- start
pm2 startup && pm2 save            # start at boot
```

With PM2 set the environment variables (`RENVER_MODE`, `RENVER_ADMIN_PASSWORD`, …) in `.env` in the project folder, which is the one settings file RenVer reads.

## WordPress websites

On **New Project** choose **Create a WordPress website**. Give it a title, an address and an admin username, email and password. RenVer starts a MariaDB database, builds WordPress from the official image, installs it with your admin account, and only then marks the deploy live. You land on a site you can sign in to at `/wp-admin/`.

Good to know:

- WordPress's files (themes, plugins, uploads) live in a saved folder. RenVer backups include the database, **not** that folder.
- The admin password is kept encrypted only until setup finishes, then removed. If setup fails, press Redeploy and it tries again.
- RenVer does not send email, so WordPress password-reset mails need an SMTP plugin.
- Deleting the website leaves its database; remove it on the Databases page.

## Local AI (Ollama, optional)

Ollama runs AI models on this computer, free and private. RenVer treats it as optional: nothing breaks, blocks or nags when it is not installed.

**Set it up.** Open **Local AI** in the sidebar (or the Setup page). *Install Ollama* runs `winget` on Windows, `brew` on macOS and the official archive on Linux, with live output and a Cancel button. The page then shows the version and path it found (by running `ollama --version`, never guessed), whether the server is running, your models, and free memory and disk. Start the server with the button; download a model (it runs the real `ollama pull` and shows percent, size, speed and time left, and keeps going if you reload the page).

**Pick a model that fits.** Use the smallest that is good enough. On a computer with 8 GB of memory and no graphics card, start with `gemma3:270m`, `gemma3:1b`, `qwen2.5:0.5b` or `llama3.2:1b`. The page warns when a model needs more memory than is free. RenVer keeps the model loaded for an hour (`keep_alive`), warms the default one when it starts Ollama, and starts Ollama with `OLLAMA_MAX_LOADED_MODELS=1` and `OLLAMA_NUM_PARALLEL=1`.

**Use it from an app.** On the project's **Runtime** tab switch on *Use local AI (Ollama)* and optionally pick a model. On the next deploy the container gets:

| Variable | Value |
|---|---|
| `OLLAMA_URL` | `http://host.docker.internal:11434` |
| `OLLAMA_MODEL` | the app's model, else the default model |
| `OLLAMA_AVAILABLE` | `true` |

When it is off, or Ollama is not installed or running at deploy time, none of them are set, so `if (process.env.OLLAMA_URL)` is a safe check. Example:

```js
const reply = await fetch(`${process.env.OLLAMA_URL}/api/chat`, {
  method: "POST",
  body: JSON.stringify({ model: process.env.OLLAMA_MODEL, stream: false, messages: [{ role: "user", content: "Hello" }] }),
}).then((r) => r.json());
```

`GET /api/ai/status` returns `{ installed, running, url, defaultModel, models }` for apps that want to check first. It needs no login but only answers requests that come from this machine or a Docker container (not through Caddy or a tunnel), holds no paths or keys, and allows 60 calls a minute.

**Security: never expose port 11434 to the internet.** Anyone who can reach it can use your models and your computer's power. RenVer starts Ollama listening on `127.0.0.1` (Windows, macOS, where Docker Desktop reaches it as `host.docker.internal`) or on the Docker bridge address (Linux, usually `172.17.0.1`), never on `0.0.0.0`, and never puts it behind Caddy or a tunnel. On Linux RenVer adds `--add-host=host.docker.internal:host-gateway` to app containers. If you start Ollama yourself, set `OLLAMA_HOST` to the same address (for example `OLLAMA_HOST=172.17.0.1:11434` on Linux), not `0.0.0.0`.

**Things to do by hand.**
- *Windows:* if apps cannot reach Ollama, allow inbound TCP 11434 from the Docker network in Windows Defender Firewall (private networks only), and keep Docker Desktop's *host networking* defaults.
- *Linux:* make sure the Docker bridge (`docker0`) exists and that port 11434 is not open to the internet in your firewall.
- *Ollama desktop app:* it can restart the server on its own address (`127.0.0.1` only). Quit it, then use **Start server** on the Local AI page, if containers cannot connect on Linux.

**Backups.** Model files live in `~/.ollama` (or `OLLAMA_MODELS`) and are **not** in RenVer backups; download them again after moving machines. Only your choices are saved: the default model and each app's switch and model. If Ollama stops while apps use it, RenVer raises an alert.

## 3. Before you rely on it

- **Test one real domain first.** Deploy a small app on a spare subdomain and check that `https://` works and the certificate is valid. Everything on `*.localhost` runs without certificates, so only a real domain proves this part.
- **Reboot the machine once** and check that the panel, Caddy and your apps come back by themselves.
- **Backups.** Every backup (automatic, manual or full) holds RenVer's settings and keys **and the data inside your running databases**, so one file is enough to bring everything back. A full backup also keeps each project's source, which is what lets apps be rebuilt on a new machine. Each database also has its own backups (Databases page → Backups) if you only want to save or restore one. Copy a backup off the machine now and then (Settings → Backups → Download): a backup on the same disk does not protect you from losing the disk.
- **Restoring.** Settings → Backups → Restore (or `npm run restore -- <file>` if RenVer will not start). Everything comes back **paused**. Resume each database first (it is created again and its data loaded if needed), then each project. A paused database is not included in new backups, because its data cannot be read until it runs.
- **Panel password.** Always set `RENVER_ADMIN_PASSWORD` on a server. The panel can run code, so anyone who can open it controls the machine.
- **Alerts.** Settings → Notifications sends a message to Discord, Slack or Telegram when something needs attention.
- **Auto-deploy.** On a project imported from GitHub, Settings → Auto-deploy shows the address and secret to paste into the repository's webhook settings. It only works when the panel is reachable from the internet.

## Troubleshooting

- *The disk is filling up:* Settings → **Disk cleanup** shows what Docker is keeping that nothing uses (old build cache, unused images, leftover volumes), with sizes and a Details button for each part. The first two are safe to remove and are ticked for you; volumes can hold data, so they are never ticked for you and need you to type "delete". Running apps, databases, backups and saved folders are never touched. New containers also keep their logs to 30 MB, so logs cannot fill the disk.

- *A page says the app is not responding:* open the project → Runtime for its logs, memory use and a restart button.
- *Out of memory:* lower the memory per app in Settings, or give one project its own limit under Runtime.
- *Something went wrong after a change:* Deployments → open an older deployment that was live → "Redeploy this version".
