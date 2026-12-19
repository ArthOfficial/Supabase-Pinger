<div align="center">

![Supabase-Pinger Hero Banner](./docs/images/hero-banner.jpg)

# Supabase-Pinger

> **Live Web Dashboard:** [https://arthofficial.github.io/Supabase-Pinger/](https://arthofficial.github.io/Supabase-Pinger/) *(or run locally via \
pm start\ / \start-dashboard.bat\)*

**Zero-downtime keep-alive web dashboard & automatic GitHub Actions workflow generator for Supabase free-tier databases and web apps — engineered so GitHub never auto-disables your scheduled workflows.**

[![Node.js >=20](https://img.shields.io/badge/Node.js-%3E%3D20-10b981?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)
[![GitHub Actions](https://img.shields.io/badge/GitHub%20Actions-Auto%20Keep--Alive-0d1311?style=flat-square&logo=githubactions&logoColor=10b981)](./.github/workflows)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-Zero-38bdf8?style=flat-square)](./package.json)
[![Anti-60d Guard](https://img.shields.io/badge/60--Day%20Inactivity%20Guard-Protected-10b981?style=flat-square)](./.github/workflows/keepalive-guard.yml)

</div>

---

## Why Supabase-Pinger Exists

Supabase pauses free-tier projects after **7 days of inactivity**. The standard workaround is a GitHub Actions `cron` workflow—**but GitHub automatically disables scheduled workflows after 60 days without repository commits** (`state: disabled_inactivity`), silently killing your pinger two months later.

**Supabase-Pinger fixes both problems permanently:**

1. **Automated Keep-Alive Pings:** Pings any number of Supabase REST/Auth endpoints and web app URLs (Vercel, Render, Fly.io, Railway, custom APIs) on configurable schedules (`Every 3 days`, `Daily`, `Every 12 hours`, or custom cron).
2. **Built-In Anti-60-Day Inactivity Protection:**
   - Every ping commits lightweight telemetry to `data/status.json` and `data/keepalive.json` using `[skip ci]`, keeping the repository continuously active.
   - A dedicated [`keepalive-guard.yml`](./.github/workflows/keepalive-guard.yml) workflow runs on the **1st and 15th of every month** to refresh `data/keepalive.json` and automatically re-enable any workflow GitHub ever marks `disabled_inactivity`.
3. **Full Local & GitHub-Synced Web Dashboard:** Add targets, test live HTTP/Supabase responses without CORS issues, preview generated workflow YAML in real time, write `.github/workflows/ping-<slug>.yml` automatically, and push to GitHub in one click.

---

## Architecture & Anti-Disable Flow

![Supabase-Pinger Architecture Diagram](./docs/images/architecture-flow.jpg)

> **Diagram Description:** The **Local Web Dashboard** (`http://127.0.0.1:4173` or GitHub Pages) registers each Supabase project or web app in [`config/targets.json`](./config/targets.json) and auto-generates a dedicated `.github/workflows/ping-<slug>.yml` file inside the **GitHub Repository**. The **GitHub Actions Scheduler** executes `scripts/ping-targets.mjs` on schedule (with automatic fallback from `/rest/v1/<table>` to `/auth/v1/health`), pings your **Supabase REST API** and **Web Apps / APIs**, and commits telemetry back to [`data/status.json`](./data/status.json) with `[skip ci]` so GitHub's 60-day workflow auto-disable rule never triggers.

---

## Key Features

| Feature | Description |
| :--- | :--- |
| **One-Click Workflow Generator** | Enter a Supabase URL or Web App endpoint in the dashboard to automatically generate `.github/workflows/ping-<slug>.yml` with retry logic, timeouts, and telemetry commits. |
| **Dual Mode (Local + GitHub Pages)** | Run locally via `node server.mjs` (writes files directly to disk, runs CORS-free live test pings, and pushes via Git) **or** host on GitHub Pages and sync via browser-stored GitHub PAT. |
| **Zero External Dependencies** | Built strictly with native Node.js 20+ APIs (`http`, `fs`, `fetch`) and vanilla HTML/CSS/ES Modules—no `npm install` required. |
| **Smart Supabase Health Fallback** | Queries `/rest/v1/<table>?select=*&limit=1` first, and automatically falls back to `/auth/v1/health` if the table does not exist so projects without a `heartbeat` table still stay awake. |
| **Two-Layer Anti-Disable Guard** | Combines `[skip ci]` telemetry commits in every ping workflow with a bi-weekly [`keepalive-guard.yml`](./.github/workflows/keepalive-guard.yml) auto-re-enabler. |
| **Secret-First Security** | Supports storing private Supabase URLs and anon keys in GitHub Repository Secrets (`SUPABASE_URL`, `SUPABASE_ANON_KEY`, or per-target secret names). |

---

## Quick Start (Local Web Dashboard)

### 1. Clone & Launch

```bash
git clone https://github.com/ArthOfficial/Supabase-Pinger.git
cd Supabase-Pinger
npm start
```

Or on Windows, simply double-click **`start-dashboard.bat`** (or run `.\start-dashboard.ps1`).

The local dashboard opens at **`http://127.0.0.1:4173`**.

### 2. Add a Supabase Project or App

1. Click **`+ New Workflow`** in the top-right corner.
2. Select **Supabase Project** or **Web App / API URL**, enter your project name, URL (or GitHub Secret name), and schedule (`Every 3 days` is recommended for Supabase Free Tier).
3. Click **`Test Ping First`** to verify HTTP status and latency immediately.
4. Click **`Create Workflow & Save`** — this updates [`config/targets.json`](./config/targets.json) and writes `.github/workflows/ping-<slug>.yml`.
5. Click **`Push to GitHub`** to commit and activate the new scheduled workflow on GitHub Actions.

### 3. Configure GitHub Secrets (For Private Supabase Keys)

In your GitHub repository, navigate to **Settings → Secrets and variables → Actions** and add:

- `SUPABASE_URL` — e.g. `https://abcdefghijkl.supabase.co`
- `SUPABASE_ANON_KEY` — your project's public `anon` key (or per-target secret names you configure in the dashboard)

Also confirm **Settings → Actions → General → Workflow permissions** is set to **Read and write permissions** (each generated workflow also declares `permissions: contents: write`).

---

## Project Structure

```text
Supabase-Pinger/
├── .github/workflows/
│   ├── ping-all.yml              # Master scheduler for all targets in config/targets.json
│   ├── keepalive-guard.yml       # Bi-weekly anti-60-day inactivity guard & auto-re-enabler
│   ├── supabase-heartbeat.yml    # Legacy secret-based heartbeat (upgraded with anti-disable guard)
│   └── ping-<slug>.yml           # Auto-generated per-target workflows created by the dashboard
├── assets/
│   ├── app.js                    # Dashboard UI logic (Local API, GitHub REST API, Offline YAML export)
│   └── styles.css                # Obsidian + emerald telemetry console styles
├── config/
│   └── targets.json              # Declarative registry of monitored Supabase DBs & Web Apps
├── data/
│   ├── status.json               # Live ping telemetry & run history committed by Actions
│   └── keepalive.json            # Anti-60-day inactivity heartbeat marker
├── docs/images/
│   ├── hero-banner.jpg           # Repository hero banner
│   └── architecture-flow.jpg     # End-to-end architecture & anti-disable diagram
├── scripts/
│   ├── ping-targets.mjs          # Zero-dependency Node.js health pinger with retry & fallback
│   └── workflow-generator.mjs    # Automated GitHub Actions YAML generator
├── index.html                    # Local & GitHub Pages dashboard entry point
├── server.mjs                    # Local zero-dependency dashboard & Git sync server
├── start-dashboard.bat           # Windows one-click launcher
└── start-dashboard.ps1           # PowerShell launcher
```

---

## CLI Commands

| Command | Action |
| :--- | :--- |
| `npm start` | Launch the local web dashboard at `http://127.0.0.1:4173` |
| `npm run ping` | Run all enabled pings locally and update `data/status.json` |
| `npm run sync-workflows` | Regenerate `.github/workflows/ping-*.yml` files from `config/targets.json` |

---

## License

MIT © [ArthOfficial](https://github.com/ArthOfficial)
