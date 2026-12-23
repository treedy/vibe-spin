# Renovate Dependency Automation

Vibe Spin uses [Mend Renovate](https://docs.renovatebot.com/) to keep npm packages, GitHub Actions, Docker images, Node.js versions, and the `pnpm` package manager up to date automatically while minimizing PR noise and supply-chain risk.

---

## Overview

Renovate is configured in [`renovate.json`](../renovate.json) and manages dependencies across the repository:

| Surface                   | Files Managed                                                                                                                                         | What Renovate Updates                                                                                                                                                          |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **npm & pnpm**            | [`package.json`](../package.json), [`pnpm-lock.yaml`](../pnpm-lock.yaml)                                                                              | `dependencies`, `devDependencies`, `engines`, `packageManager`, and periodic lockfile maintenance                                                                              |
| **Corepack `pnpm` sync**  | [`docker/Dockerfile`](../docker/Dockerfile)                                                                                                           | Custom regex manager matching `corepack prepare pnpm@<version>` so Docker builds stay aligned with `packageManager` in `package.json`                                          |
| **GitHub Actions**        | [`.github/workflows/lint.yml`](../.github/workflows/lint.yml), [`.github/workflows/playwright.yml`](../.github/workflows/playwright.yml)              | Workflow actions (`uses:`), GitHub-hosted runners (`runs-on:`, e.g. `ubuntu-24.04`), and `actions/setup-node` `node-version` inputs (`actions/node-versions`, `depName: node`) |
| **Docker & DevContainer** | [`docker/Dockerfile`](../docker/Dockerfile), [`.devcontainer/Dockerfile`](../.devcontainer/Dockerfile), [`docker-compose.yml`](../docker-compose.yml) | Base and service container images (`node:24-alpine`, `mcr.microsoft.com/devcontainers/typescript-node:24-trixie`, `postgres:17-alpine`)                                        |

> **Note:** [`server/package.json`](../server/package.json) only declares `{"type": "module"}` for ESM resolution of the compiled backend and has no dependencies of its own; all runtime and development dependencies live in the root [`package.json`](../package.json).

---

## Configuration Summary

The full configuration is defined in [`renovate.json`](../renovate.json).

### Presets

- **`config:recommended`** — Enables the **Dependency Dashboard** issue, conventional commit prefixes, recommended monorepo/package groupings, and merge confidence badges.
- **`:configMigration`** — Automatically opens a migration PR if Renovate deprecates or renames configuration keys in future releases.
- **`security:minimumReleaseAgeNpm`** — Enforces a **3-day release cooldown** on regular npm minor/patch updates before opening PRs, reducing exposure to compromised or quickly yanked releases. This preset sets `minimumReleaseAge: null` for `lockFileMaintenance`, `replacement`, `pin`, `bump`, `lockfileUpdate`, and `rollback` updates (adding a note in the PR body) so those maintenance operations are not delayed. (If you also want local `pnpm install` runs to enforce a release-age threshold, pnpm natively supports `minimumReleaseAge` in [`pnpm-workspace.yaml`](../pnpm-workspace.yaml), which complements Renovate's PR-side cooldown.)

### Maintenance Window & Rate Limits

- **Schedule:** Mondays `00:00–05:59 UTC` (`"timezone": "UTC"`, `"schedule": ["* 0-5 * * 1"]`).
- **Rate limits:** At most **5 concurrent open PRs** (`"prConcurrentLimit": 5`) and **2 PRs created per hour** (`"prHourlyLimit": 2`).
- **Adjusting the schedule:** Update `"timezone"` (for example, `"America/New_York"` or `"Europe/London"`) and `"schedule"` in [`renovate.json`](../renovate.json), then validate locally with `renovate-config-validator --strict`.

### PNPM & Monorepo Defaults

- **`separateMajorMinor: true`** — Separates breaking major updates from minor/patch updates even for the same package.
- **`postUpdateOptions: ["pnpmDedupe"]`** — Runs `pnpm dedupe` after lockfile updates to eliminate redundant transitive dependency resolutions.
- **Weekly `lockFileMaintenance`** — Enabled during the Monday `00:00–05:59 UTC` window with the `lockfile-maintenance` label (plus the base `dependencies` label) to refresh transitive dependencies within existing semver ranges.
- **`engines` preservation** — `"rangeStrategy": "widen"` on `engines` in `package.json` keeps minimum runtime constraints (such as `"pnpm": ">=9"`) intact instead of pinning or narrowing them.
- **`packageManager` pinning & sync** — Both `packageManager` in `package.json` and `corepack prepare pnpm@<version>` in `docker/Dockerfile` are matched with `"depTypeTemplate": "packageManager"`, pinned (`"rangeStrategy": "pin"`), and grouped into a single `package manager (pnpm)` PR.

### Grouping & Labels

All Renovate PRs receive the base `dependencies` label. Specific rules add grouping, approval gating, and scoped labels:

| Rule / Feature                    | Manager(s) & Dep Types                                                    | Update Types                   | Group Name                           | Approval Required              | Labels                                         |
| --------------------------------- | ------------------------------------------------------------------------- | ------------------------------ | ------------------------------------ | ------------------------------ | ---------------------------------------------- |
| **Base config**                   | All                                                                       | All                            | —                                    | No                             | `dependencies`                                 |
| **pnpm packageManager sync**      | `npm` (`packageManager`) + custom regex (`docker/Dockerfile`)             | All (`rangeStrategy: "pin"`)   | `package manager (pnpm)`             | Major gated by major rule      | `dependencies`, `tooling` (+ `major` if major) |
| **Engine constraints**            | `npm` (`engines`)                                                         | All (`rangeStrategy: "widen"`) | Ungrouped                            | Major gated by major rule      | `dependencies` (+ `major` if major)            |
| **Node.js in CI**                 | `github-actions` (`uses-with`, `actions/node-versions` / `depName: node`) | All (`rangeStrategy: "pin"`)   | `Node.js (CI)`                       | Major gated by major rule      | `dependencies`, `ci` (+ `major` if major)      |
| **Dev dependencies (non-major)**  | `npm` (`devDependencies`)                                                 | `minor`, `patch`               | `devDependencies (non-major)`        | No                             | `dependencies`, `dev-dependencies`             |
| **Prod dependencies (non-major)** | `npm` (`dependencies`)                                                    | `minor`, `patch`               | `dependencies (non-major)`           | No                             | `dependencies`                                 |
| **Major updates**                 | All                                                                       | `major`                        | Ungrouped (monorepo / package rules) | **Yes** (Dependency Dashboard) | `dependencies`, `major` (+ rule labels)        |
| **GitHub Actions (non-major)**    | `github-actions` (`action`, `github-runner`)                              | `minor`, `patch`, `digest`     | `GitHub Actions`                     | No                             | `dependencies`, `ci`                           |
| **Docker images (non-major)**     | `dockerfile`, `docker-compose`                                            | `minor`, `patch`, `digest`     | `Docker images`                      | No                             | `dependencies`, `docker`                       |
| **Lockfile maintenance**          | `lockFileMaintenance`                                                     | Lockfile refresh               | — (single PR)                        | No                             | `dependencies`, `lockfile-maintenance`         |
| **Vulnerability alerts**          | `vulnerabilityAlerts`                                                     | Security fixes                 | Ungrouped                            | No                             | `dependencies`, `security`                     |

`major` updates are intentionally ungrouped across unrelated dependencies (inheriting only `config:recommended` monorepo groups, plus package-specific rules like `package manager (pnpm)` and `Node.js (CI)`) and require manual approval via `dependencyDashboardApproval: true`.

### Immediate Vulnerability Alerts

`vulnerabilityAlerts` is enabled with `"addLabels": ["security"]`. Renovate's built-in `vulnerabilityAlerts.schedule: []` default overrides the top-level Monday schedule via `force`, so when a GitHub security advisory affects a dependency, Renovate bypasses both the weekly maintenance window and the `security:minimumReleaseAgeNpm` release-age cooldown to open a PR labeled `dependencies` and `security` immediately.

---

## Enabling Renovate & Onboarding Guide

### Step 1: Install the Mend Renovate GitHub App

1. Open the [Mend Renovate GitHub App](https://github.com/apps/renovate) and click **Configure** (or **Install**).
2. Grant access to **`treedy/vibe-spin`** under **Only select repositories** (or all repositories in the account).

### Step 2: Onboarding Behavior

- **Recommended path (merge `renovate.json` to `main` first, then install the app):**
  Renovate detects [`renovate.json`](../renovate.json) on `main`, skips creating a `Configure Renovate` onboarding PR, opens the **Dependency Dashboard** issue, and raises initial grouped PRs during the next Monday `00:00–05:59 UTC` maintenance window (or immediately for any updates you check in the Dependency Dashboard).
- **Alternative path (install the app before merging `renovate.json`):**
  Renovate opens a `Configure Renovate` onboarding PR on branch `renovate/configure`. Review the planned update summary in its PR description, then either replace its generated config with this repository's `renovate.json` or merge this repository's `renovate.json` PR first and close the `Configure Renovate` PR.

### Step 3: Reviewing Initial PRs & Dependency Dashboard

- **Major updates:** Major version bumps have `dependencyDashboardApproval: true`, so Renovate lists them as unchecked items in the **Dependency Dashboard** issue rather than opening PRs automatically. Check an item's box when you are ready for Renovate to open that PR.
- **CI checks:** Before merging any Renovate PR, verify that both required workflows pass:
  - **Lint** ([`.github/workflows/lint.yml`](../.github/workflows/lint.yml))
  - **Playwright Tests** ([`.github/workflows/playwright.yml`](../.github/workflows/playwright.yml))

> **GitHub Labels Note:** Renovate automatically creates any missing labels (`dependencies`, `dev-dependencies`, `major`, `security`, `tooling`, `ci`, `docker`, `lockfile-maintenance`) on the first PR that uses them. If you prefer custom colors or descriptions, pre-create these labels in **Settings → Labels**.

### Step 4: Validating & Previewing Future Config Changes

Always validate edits to [`renovate.json`](../renovate.json) locally before committing:

```bash
pnpm dlx --package renovate renovate-config-validator --strict
```

When `:configMigration` detects deprecated options, Renovate opens a PR on `renovate/migrate-config` (whereas manual reconfigure PRs use `renovate/reconfigure`) so you can preview and merge configuration updates safely.

---

## Renovate vs. Dependabot Trade-offs

| Capability                              | Mend Renovate (Chosen)                                                                                                 | GitHub Dependabot                                                                              |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| **PNPM & lockfile tooling**             | Native `pnpmDedupe` post-update option and scheduled `lockFileMaintenance`                                             | Basic `pnpm` support; no built-in deduplication post-step or separate lockfile maintenance PRs |
| **Custom regex managers**               | Supported — keeps `corepack prepare pnpm@<version>` in `docker/Dockerfile` synced with `package.json` `packageManager` | Not supported; `Dockerfile` Corepack versions would drift without manual updates               |
| **Dependency Dashboard & major gating** | Built-in issue dashboard with per-package checkbox approval (`dependencyDashboardApproval: true`)                      | No central dashboard issue; major updates must either open PRs directly or be ignored entirely |
| **Supply-chain release cooldown**       | Built-in `security:minimumReleaseAgeNpm` (3-day npm cooldown, bypassed for security alerts)                            | Supported via `cooldown`, though without Renovate's preset ecosystem                           |
| **Grouping & rule flexibility**         | Rich `packageRules` matching by manager, `depType`, `updateType`, and custom templates                                 | Simpler `.github/dependabot.yml` `groups` syntax; fewer manager/depType selectors              |
| **Setup & hosting model**               | Requires installing the Mend Renovate GitHub App                                                                       | Built natively into GitHub (zero external app installation)                                    |

**Recommendation:** Renovate is the stronger fit for Vibe Spin because it keeps `docker/Dockerfile` Corepack `pnpm` versions synchronized with `package.json`, runs `pnpmDedupe` cleanly, enforces a 3-day npm release cooldown, and gates breaking major upgrades behind the Dependency Dashboard. Dependabot remains an easy fallback if zero third-party GitHub Apps is ever preferred over custom manager sync and `pnpmDedupe`.
