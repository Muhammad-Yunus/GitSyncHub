<div align="center">
  <img src="./docs/icon.svg" alt="GitSync Hub Logo" width="96" height="96" />

  <h1>GitSync Hub</h1>

  <p>
    <strong>Local-first bidirectional GitHub ⇄ GitLab mirroring studio with encrypted PAT vault, live CI/CD analytics, and safe ZIP export syncing.</strong>
  </p>

  <p>
    <img src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=0b1120" alt="React 19" />
    <img src="https://img.shields.io/badge/TypeScript-7-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/Vite-8-646CFF?style=flat-square&logo=vite&logoColor=white" alt="Vite 8" />
    <img src="https://img.shields.io/badge/Tailwind_CSS-v4-06B6D4?style=flat-square&logo=tailwindcss&logoColor=white" alt="Tailwind CSS v4" />
    <img src="https://img.shields.io/badge/Express-4.21-000000?style=flat-square&logo=express&logoColor=white" alt="Express" />
    <img src="https://img.shields.io/badge/SQLite-WAL_%2B_Drizzle-003B57?style=flat-square&logo=sqlite&logoColor=white" alt="SQLite Drizzle" />
    <img src="https://img.shields.io/badge/Vault-AES--256--GCM-10B981?style=flat-square&logo=shield&logoColor=white" alt="AES-256-GCM" />
    <img src="https://img.shields.io/badge/GitHub_%E2%87%84_GitLab-Bidirectional-8B5CF6?style=flat-square&logo=git&logoColor=white" alt="GitHub and GitLab" />
  </p>

  <p>
    <a href="#-preview">Preview</a> •
    <a href="#-key-features">Features</a> •
    <a href="#-project-structure">Project Structure</a> •
    <a href="#-system-architecture">Architecture</a> •
    <a href="#-tech-stack">Tech Stack</a> •
    <a href="#-how-to-build">How to Build</a> •
    <a href="#-how-to-deploy">How to Deploy</a>
  </p>
</div>

---

## Preview

<p align="center">
  <img src="./docs/dashboard-desktop.png" alt="GitSync Hub Desktop Dashboard" width="100%" />
</p>

---

## Key Features

- **Bidirectional Mirroring (`GH ⇄ GL`, `GH → GL`, `GL → GH`)** — Sync repositories between GitHub and GitLab (including self-hosted HTTPS GitLab instances) with conflict detection and zero force-push surprises.
- **Repository Governance** — Toggle repos between *Synced* and *Ignored*, enable/disable per-repo auto-sync, create missing mirrors on the opposite platform, and manually pair differently named repos.
- **Empty Repository Detection** — Automatically detects empty repos via GitLab's `empty_repo` flag and GitHub's `size === 0` + HEAD branch verification, complete with **`Kosong`** badges and an `empty` filter tab.
- **Safe Remote Deletion** — Remove repositories on GitHub, GitLab, or both via a warning modal that requires typing the exact `owner/repo` name, verified both client-side and server-side.
- **Detected ZIP Sync (Google AI Studio Exports)** — Watches `Downloads/` (or accepts browser uploads), matches filenames with learned stem patterns, shows a full diff preview, generates deterministic non-AI Conventional Commit messages, and pushes only on explicit confirmation.
- **Configurable Exclude Rules & Cleanup** — Ignore AI Studio artifacts (default `.aistudio/artifacts/` and `public/assets/`, with `publics/assets/` preset), optionally untrack/remove already-tracked excluded files plus update `.gitignore`, and auto-delete the source `.zip` only after commit and all requested pushes succeed.
- **Live CI/CD Telemetry & Audit Logs** — Indexes real GitHub Actions runs and GitLab CI/CD pipeline jobs alongside sanitized sync logs and optional desktop notifications.
- **Security by Default** — PATs are encrypted at rest with **AES-256-GCM**, never sent back to the browser, protected by same-origin CSRF guards, SSRF host filtering, per-repo concurrency locks, and strict path confinement.

---

## Project Structure

```text
GitSyncHub/
├── docs/                           # Documentation media (screenshots, logo, diagrams)
│   ├── architecture.svg            # Vector system architecture diagram
│   ├── dashboard-desktop.png       # Desktop dashboard screenshot
│   └── icon.svg                    # App icon copy for README header
├── public/                         # Static web assets bundled by Vite
│   ├── icon.svg                    # App favicon & notification icon
│   └── orbital-bg.jpg              # Dashboard orbital backdrop image
├── server/                         # Local Express backend engines & persistence
│   ├── credentialsStore.ts         # Encrypted PAT vault read/write helpers
│   ├── crypto.ts                   # AES-256-GCM encryption & secret log sanitizer
│   ├── db.ts                       # SQLite (WAL) connection & idempotent migrations
│   ├── gitClients.ts               # GitHub REST & GitLab API v4 clients
│   ├── schema.ts                   # Drizzle ORM table definitions
│   ├── syncEngine.ts               # Mirror sync engine, scheduler, mirror create & delete
│   ├── validators.ts               # Zod schemas, SSRF URL check & safe git ref guards
│   └── zipEngine.ts                # ZIP watcher, safe extraction, exclude purge & cleanup
├── src/                            # React 19 frontend (SPA)
│   ├── components/
│   │   ├── BrandIcons.tsx          # GitHub, GitLab & GitSync emblem SVGs
│   │   ├── DashboardView.tsx       # Overview cards, pipeline mini-graphs & status strip
│   │   ├── InfinityVisualizer.tsx  # Animated dual-loop sync conduit visualizer
│   │   ├── LogsView.tsx            # Filterable sanitized audit logs
│   │   ├── PipelinesView.tsx       # GitHub Actions & GitLab CI/CD run history
│   │   ├── RepositoriesView.tsx    # Mirror mapping, empty badges & safe delete modal
│   │   ├── SettingsView.tsx        # PAT setup, sync schedule, ZIP excludes & auto-delete
│   │   └── ZipImportsView.tsx      # ZIP detection, diff preview & manual commit/push
│   ├── api.ts                      # Typed frontend API client
│   ├── App.tsx                     # App shell, navigation & toast/notification host
│   ├── index.css                   # Tailwind CSS v4 entry & frosted-glass design tokens
│   ├── main.tsx                    # React entry point
│   ├── notifications.ts            # Browser desktop notification helper
│   └── types.ts                    # Shared TypeScript interfaces
├── .env.example                    # Environment variable template (no real secrets)
├── .gitignore                      # Ignores data/, .env*, .aistudio/artifacts/, public/assets/aistudio/
├── index.html                      # HTML entry point & favicon registration
├── metadata.json                   # App metadata
├── package.json                    # Scripts & dependencies
├── server.ts                       # Express server, CSRF middleware & Vite dev/static mount
├── tsconfig.json                   # TypeScript configuration
└── vite.config.ts                  # Vite 8 build configuration
```

> At runtime, local state is created inside `./data/` (git-ignored): `gitsync.db` (SQLite database), `mirrors/` (bare Git repositories), `zip_uploads/` (uploaded archives), and `.master.key` (mode `0600`, auto-generated if `ENCRYPTION_KEY` is unset).

---

## System Architecture

<p align="center">
  <img src="./docs/architecture.svg" alt="GitSync Hub System Architecture" width="100%" />
</p>

1. **Client Layer (`src/`)** — A React 19 SPA styled with Tailwind CSS v4 and Recharts. Communicates exclusively with the local Express server via `/api/*` JSON routes and never receives raw Personal Access Tokens.
2. **API & Security Layer (`server.ts`, `server/validators.ts`, `server/crypto.ts`)** — Enforces same-origin CSRF protection on all mutating endpoints, validates payloads with Zod, blocks loopback/private/metadata URLs for custom GitLab hosts, redacts secrets in logs, and serializes per-repository Git operations with an in-memory mutex lock.
3. **Sync & ZIP Engines (`server/syncEngine.ts`, `server/zipEngine.ts`)** — Executes `git` directly via `execFile` (`shell: false`) using ephemeral `GIT_CONFIG_KEY_*` auth headers inside confined bare mirror directories. Watches `Downloads/` for `.zip` archives, applies configurable exclude rules, produces deterministic commit messages, and cleans up the source archive strictly after commit and all requested pushes succeed.
4. **Persistence (`server/db.ts`, `server/schema.ts`)** — Stores encrypted credentials, repositories, empty-repo flags, pipeline runs, sync logs, ZIP import records, and remembered filename stem patterns in SQLite (WAL mode) via Drizzle ORM.

---

## Tech Stack

| Layer | Technology |
| --- | --- |
| **Frontend** | React 19, TypeScript 7, Vite 8, Tailwind CSS v4, Lucide React, Recharts (`react-is` 19) |
| **Backend** | Node.js, Express 4.21, `tsx`, Zod 4, `dotenv` |
| **Database** | SQLite (`better-sqlite3` in WAL mode) + Drizzle ORM |
| **Git & Archives** | System `git` CLI (`execFile`, `shell: false`), `adm-zip` |
| **Security** | Node `crypto` AES-256-GCM vault, per-repo mutex locks, same-origin CSRF guard, SSRF checks |
| **External APIs** | GitHub REST API (`api.github.com`), GitLab REST API v4 (`gitlab.com` or self-hosted HTTPS) |

---

## Environment Variables

Copy `.env.example` to `.env` if you want to customize runtime behavior (all optional for local workstation use):

| Variable | Description | Default |
| --- | --- | --- |
| `ENCRYPTION_KEY` | Optional 64-char hex key for AES-256-GCM PAT encryption | Auto-generated `./data/.master.key` (`0600`) |
| `HOST` | Bind address for Express server | `127.0.0.1` locally (`0.0.0.0` in containers) |
| `PORT` | HTTP port to listen on | `3000` |
| `APP_URL` | Optional hosting URL for self-referential links | — |
| `GEMINI_API_KEY` | Unused by GitSync Hub core (platform template variable) | — |

---

## How to Build

### Prerequisites

- **Node.js** `>= 22.6` (or `>= 20` if running production server via `npx tsx server.ts`)
- **Git** installed and available on `PATH` (`git --version`)
- **npm** (or **Bun**, lockfile included)

### 1. Clone & Install Dependencies

```bash
git clone <your-repo-url>
cd GitSyncHub
npm install
```

### 2. Run in Development Mode

```bash
npm run dev
```

Open `http://127.0.0.1:3000`, navigate to **Settings**, and configure your GitHub & GitLab Personal Access Tokens:
- **GitHub PAT**: `repo` scope (add `delete_repo` only if you want to use the **Remove** button).
- **GitLab PAT**: `api` scope (Owner role required to delete projects).

### 3. Type-Check & Build for Production

```bash
npm run lint    # Runs tsc --noEmit
npm run build   # Builds frontend SPA into ./dist
```

---

## How to Deploy

### Option A — Local Workstation / Self-Hosted Server

```bash
# 1. Build frontend assets
npm run build

# 2. Set a persistent encryption key (recommended)
# Generate once with: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
export ENCRYPTION_KEY="<64-hex-chars>"
export NODE_ENV=production
export PORT=3000
export HOST=127.0.0.1

# 3. Start production server (Node 22+ with native TypeScript execution)
npm start

# Or using tsx (works on Node 20+)
npx tsx server.ts
```

> **Note:** Mount or back up `./data/` so your encrypted PAT vault, SQLite catalog, and remembered ZIP filename patterns persist across restarts.

### Option B — Process Manager (PM2)

```bash
npm run build
pm2 start "npx tsx server.ts" --name gitsync-hub --env production
pm2 save
```

### Option C — Container / Reverse Proxy (Docker Example)

```dockerfile
FROM node:22-slim
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
VOLUME ["/app/data"]
EXPOSE 3000
CMD ["npx", "tsx", "server.ts"]
```

When exposing beyond `127.0.0.1`, always place GitSync Hub behind a **TLS reverse proxy** (Caddy, Nginx, or Cloudflare Tunnel) with **authentication** enabled, because the app is designed as a single-operator local studio without a built-in login layer.

---

## Cleaning Ignored Folders from Git

`.gitignore` excludes:
- `data/` (local SQLite DB, bare mirrors, and master encryption key)
- `.aistudio/artifacts/`
- `public/assets/aistudio/`

If `public/assets/aistudio/` was already pushed to a remote repository, untrack it once on your local clone:

```powershell
git rm -r --cached --ignore-unmatch public/assets/aistudio .aistudio/artifacts
git add .gitignore docs public/orbital-bg.jpg src/index.css README.md
git commit -m "docs: add modern README, architecture diagram, and ignore AI Studio assets"
git push
```
