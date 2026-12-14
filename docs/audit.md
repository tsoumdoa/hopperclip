# Dependency audits

The repository has two dependency trees:

| Tree           | Manager | Manifest and lockfile                                   | Version source                          |
| -------------- | ------- | ------------------------------------------------------- | --------------------------------------- |
| App and Convex | pnpm    | `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml` | `packageManager` in `package.json`      |
| Parser sandbox | Bun     | `parser/sand/package.json`, `parser/sand/bun.lock`      | `BUN_VERSION` in the workflow (`1.3.3`) |

`parser/sand` is not part of the pnpm workspace and is excluded from the Vercel
build (`.vercelignore`), so it needs its own audit.

## Automated run

[`.github/workflows/dependency-audit.yml`](../.github/workflows/dependency-audit.yml)
runs:

- every Monday at 06:17 UTC;
- on pull requests and pushes to `main` that change either manifest, lockfile,
  `pnpm-workspace.yaml` or the workflow itself;
- on demand from the Actions tab (**Run workflow**).

Each tree is a separate job. A job fails when an advisory of severity `high` or
`critical` is found (`AUDIT_LEVEL` in the workflow). Lower-severity advisories,
outdated packages and the version inventory never fail the run.

Outputs per run:

- **Step summary**: tool version, package count and outdated dependencies.
- **Artifacts** `dependency-audit-pnpm` and `dependency-audit-bun`, kept 30 days:

  | File                                     | Content                                     |
  | ---------------------------------------- | ------------------------------------------- |
  | `pnpm-tools.txt`, `bun-tools.txt`        | Tool version and commit                     |
  | `pnpm-direct.txt`, `pnpm-direct.json`    | Direct dependencies with resolved versions  |
  | `pnpm-all.txt`                           | Every resolved package path in the lockfile |
  | `bun-direct.txt`, `bun-all.txt`          | Direct and full `bun pm ls` trees           |
  | `*-audit.json`                           | Full audit result at all severities         |
  | `pnpm-outdated.json`, `bun-outdated.txt` | Available updates                           |

### Privileges

- The workflow token has no scopes by default (`permissions: {}`); each job
  gets only `contents: read`. No secrets are used.
- Checkout does not persist credentials.
- Third-party actions are pinned to full commit SHAs, with the release tag in a
  comment. Update both together.
- The pnpm job installs nothing: every command reads `pnpm-lock.yaml`. pnpm 12
  is a native executable, so Node.js is not set up.
- The Bun job installs from `bun.lock` with `--frozen-lockfile --ignore-scripts`
  so dependency lifecycle scripts never run. The install is only needed for
  `bun pm ls` and `bun outdated`; `bun audit` reads the lockfile.

## Running locally

Use the pnpm version from `packageManager` (Corepack or `pnpm self-update`
selects it). From the repository root:

```bash
pnpm install --frozen-lockfile --lockfile-only --ignore-scripts
pnpm audit --audit-level=high        # exits non-zero on high/critical
pnpm audit                           # every severity
pnpm outdated                        # exits 1 when anything is outdated
pnpm ls --depth 0 --lockfile-only    # direct dependency inventory
```

For the parser sandbox, with Bun `1.3.3` (or the workflow's `BUN_VERSION`):

```bash
cd parser/sand
bun install --frozen-lockfile --ignore-scripts
bun audit --audit-level=high
bun audit
bun outdated
bun pm ls --all
```

`audit-report/` is git-ignored if you redirect output there.

## Handling findings

1. Open the failed job and its `*-audit.json` artifact for the advisory, path
   and patched range.
2. Prefer upgrading the direct dependency that pulls the vulnerable package.
3. If only a transitive version can move, add a narrowly scoped override:
   `overrides` in `pnpm-workspace.yaml` for pnpm, `overrides` in
   `parser/sand/package.json` for Bun. Reference the advisory in the change
   description and remove the override once the parent package catches up.
4. Regenerate the lockfile with the pinned tool version, run the checks in the
   [README](../README.md#checks), and confirm the workflow passes on the PR.
5. If an advisory does not apply and cannot be fixed yet, ignore it explicitly
   (`pnpm audit --ignore <GHSA>`, `bun audit --ignore <CVE>`) in the workflow
   with a comment giving the reason and a review date.

New pnpm versions are held for a day before install (`minimumReleaseAge` in
`pnpm-workspace.yaml`); allow for that when a fix was published very recently.

## Keeping this current

- When `packageManager` changes, nothing else needs editing: the workflow reads it.
- When changing Bun, update `BUN_VERSION` in the workflow and this page together.
- When adding another manifest or lockfile, add it to the workflow `paths`
  filters and to the table above.

## Checking interaction speed

Run `bun scripts/benchmark-snippets.ts 20` from the root to compare the
small and large XML fixtures. It reports the first run, median and 95th
percentile for parsing, graph preparation and clipboard normalization.
Compare commits on the same machine under similar load.

For the browser, record a production preview with the Performance panel.
Use a test library with 100 cards, then 1,000. Record cold and warm runs
separately, with the same network profile and viewport. Measure navigation
to the first usable card, the first key to settled search results, Copy to
clipboard confirmation, and Open to the first responsive canvas. Check
clearing search after five pages and closing a large graph during loading.
Report median and p95 across at least 20 runs per case. Share only durations
and size bands. Raw traces may contain private snippet text and URLs.

## Rolling out tag counts

Deploy the Convex schema and functions together. New libraries initialize
counts on the first saved card. Existing libraries keep computing exact counts
from posts until the index is ready. To populate them, select the intended
deployment and run the internal mutation once after deployment.

```sh
pnpm exec convex run ghInternalMutation:backfillUserTags '{}'
```

The job schedules its continuation and skips ready libraries. Each mutation
rebuilds at most one library atomically. Libraries over 2,000 posts or 3,000
distinct tags stay on the original query path if uninitialized. The job skips
them without writing partial totals. After manual post edits or a rollback to
older writers, run the mutation with `force` set to true to reconcile counts.
An optional `clerkUserId` limits the repair to one library. Check the mutation
results and scheduled jobs for skipped or failed rebuilds.
