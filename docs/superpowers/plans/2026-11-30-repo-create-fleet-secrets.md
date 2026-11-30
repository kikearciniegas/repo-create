# repo-create — plan 3a: read-only fleet modes (`audit.ts --all`, `secrets.ts`)

Date: 2026-11-30. Status: DRAFT for the builder. Spec: `docs/superpowers/specs/2026-11-09-repo-create-design.md` (§3 rows `--audit --all` and `--secrets`, §7, §9, §11). Plan 2 (format, conventions): `docs/superpowers/plans/2026-11-10-repo-create-apply.md`. Code measured at `main` **d8bb755** (clean). Plan 3 was split by risk (owner, 2026-11-30): 3a read-only (this plan), 3b `--cleanup`/`--archive`, 3c `--launch`/`--transfer` (council-reviewed).

> [!WARNING]
> **Codex did NOT challenge this plan.** `codex exec -s read-only` exited 1 on 2026-11-30 with `400 model_not_found` ("The 'gpt-6.2-sol' model is not supported when using Codex with a ChatGPT account"; `~/.codex/config.toml:4`). The Acordado / En disputa blocks are the author's own refutation. Re-run the one-call `codex exec` once the owner fixes the Codex model, or the owner accepts the plan as self-reviewed.

> **For agentic workers:** REQUIRED SUB-SKILL: `superpowers:subagent-driven-development` (with `subagent-driven-development-extras`). Steps use `- [ ]`. Report any figure that disagrees with this plan instead of changing code to match it. Acceptance command: `bash tests/accept-3a.sh` (T0). Run it inside the Ralph loop with `--max-iterations 10`.

**Goal.** Two read-only modes:

1. `bun audit.ts --all [--owner <login>]` prints one table across every repo of an owner. It shows drift (from the existing 24 checks, unchanged), size and LFS, Actions cache against 10 GB with per-PR copies, artifact storage, Linux minutes per repo against the owner's quota, and stale repos.
2. `bun secrets.ts <owner/name> | --all [--owner <login>]` prints secret NAMES with their scopes, `updated_at`, used/unused/unknown and rotation reminders.

Neither mode writes to GitHub.

**Out of scope:** plan 3b (`--cleanup`, `--archive`) and plan 3c (`--launch`, `--transfer`).

**Architecture.**
- The audit stays the single judge, and the fleet reuses it. For each repo, the fleet clones the repo shallowly into a temp dir and spawns the real `audit.ts <clone> --ref HEAD --repo <slug> --json`. It spawns it the same way `apply.ts:37` does (`process.execPath`, `import.meta.dir`).
- On top of the audit output, the fleet adds a few storage GETs and the owner's minutes from `minutesOf`.
- Pure aggregation goes in `lib/fleet.ts` and `lib/secrets.ts`, with no I/O, following the `lib/apply.ts` pattern.
- CLI glue: `fleetReport(owner): never` lives in `lib/fleet.ts` and is dispatched from `audit.ts` the way `ownerReport` is. The secrets mode gets a new `scripts/secrets.ts`.

## Global constraints

- **Zero GitHub writes in both modes** (spec §3: "never"). Proof:
  - `writes.log` is empty;
  - every line in `calls.log` matches `^(api [^ ]+|repo list .*|repo clone o/[\w.-]+ .*)$`.
  The fake's exit code is not evidence (see C2).
- Secrets: names only. No script prints a value, a workflow line, or an env-file line past the `=`.
- Unknown = FAIL, never PASS and never 0. An unreadable GET puts `FAIL: <first stderr line>` in its cell. A repo is never dropped from the table.
- Surgical: none of the 24 checks changes. `audit.ts` gains only the `--all` flag, its usage text and a dispatch line.
- Exit codes: 0 = a report was printed; 2 = usage error, bad slug or unreadable owner (same as `audit.ts:9`).
- Lines 1–2 of every new `.ts`/`.sh` are the SPDX + Copyright lines, as in every existing script. No header in `.md` files.
- Work happens in `~/tmp/repo-create-fleet`, off `origin/main`. PRs:
  - PR A = T0–T2;
  - PR B = T3;
  - PR C = T4.
- Each PR goes draft → `bun test tests/` green → CI green → **the owner merges**. Verify each merge by sha with `git merge-base --is-ancestor`.

## Measured figures (2026-11-30; command beside each)

| Figure | Value | Command |
|---|---|---|
| Suite | **364 pass, 0 fail, 11 files**, 39.2 s | `bun test tests/` |
| Checks | 24 `check("…")` calls, lines 186–440 | `grep -c '^check("' audit.ts` |
| argv / dispatch | usage + parse at `audit.ts:23–40`; `if (ownerArg) ownerReport(ownerArg)` at `:44`; `--json` object at `:452–453` | file read |
| `--all` today | parsed as the positional repo path → **exit 2** | `bun audit.ts --all; echo $?` |
| Tree source | `git ls-tree -r <ref>` + `git show` (`audit.ts:46–53`), so a local clone is required | file read |
| Clone-local checks | `commit-email-noreply` (`git log -n 200`, `:403`) and `gitleaks-precommit` (the clone's hook, `:415`) | file read |
| Owner-level rows | `plan-detected`, `plan-minutes`, `org-baseline`, `account-2fa` (same on every repo of one owner) | file read |
| Reusable symbols | `run`; `prefetch` (`gh.ts:13`, a per-process Map, caches only prefetched paths); `ghGet` (`:24`); `planOf`, `QUOTA`, `capsFor`, `usagePath`, `minutesOf` (`plans.ts:13–36`); `byRepo(name)` (`:66`); `Row`/`Status` (`lib/apply.ts:6–8`). `LIMIT = 1000` is local to `ownerReport` (`owner.ts:17`) | `grep -n export` |
| Not reused | `IMPACT`/`renderProposal` hold per-row proposal text, and the fleet prints ids only; `live` (`hooks.ts:11`) reads a local hook file | file read |
| Fake `gh` | serves GETs only for `repos/o/r/*`; `repo list` → `repolist.json` (`fixture.ts:86`); `api -X` writes are **logged and exit 0, not refused** (`:88–91`); any other shape exits 9 (`:93`); the `repos/o/r/environments*` route (`:110`) would also catch `environments/<E>/secrets` | file read |
| Fixture audit cost | **17** gh calls, 0 writes, per `--json` run | scratch script over `harness().audit` |
| Fleet (live, read-only) | **18 repos** (14 personal; 0 and 4 across the orgs); 0 archived; **0** with no push in ≥ 6 or ≥ 12 months; max diskUsage 217,570 KB | `gh repo list <o> --limit 1000 --json …` |
| Actions cache (live) | 5,738 MB fleet total; max 2,024 MB in one repo | `repos/<s>/actions/cache/usage` per repo |
| Endpoint shapes (live) | `actions/secrets`, `dependabot/secrets`, `codespaces/secrets`, `environments/<E>/secrets` → `{total_count, secrets:[{name, created_at, updated_at}]}`. `repos/<user-repo>/actions/organization-secrets` → **HTTP 422**. `actions/cache/usage` → `{active_caches_size_in_bytes, active_caches_count, full_name}`. `actions/caches` items → `{id, key, ref, size_in_bytes, last_accessed_at, created_at, version}`. `actions/artifacts` → `{total_count, artifacts}`. `orgs/<o>/actions/cache/usage-by-repository` exists (orgs only) | `gh api <path> --jq keys` |
| Secrets (live) | 2 repo, 9 environment (across 5 envs), 0 Dependabot, 0 Codespaces (repo and org); oldest `updated_at` **47 days** | per-repo GETs (failed GETs counted as 0; see Unverified) |
| `user/codespaces/secrets` | **HTTP 403** with the current token | `gh api user/codespaces/secrets` |
| Billing split (live, Nov) | Personal: 55 `Actions Linux` rows across 7 repos, all with `repositoryName` (bare name, no `/`), 471 min. Orgs: 0 rows, and 85 rows across 4 repos, 7,104 min. SKUs seen: only `Actions Linux` (Minutes) and `Actions storage` (GigabyteHours); **no LFS SKU** | `gh api <usage path> --jq …` |
| Token scopes | `admin:org delete_repo gist repo user workflow` | `gh auth status` |
| Acceptance today | `bun test tests/fleet.test.ts` rc=1 (no file); `secrets.ts` absent; `render-docs . --check` rc=0 | the commands |

## Decisions (made here; each checkable)

- **D1 CLI.**
  - The command is `audit.ts --all [--owner <login>]`. The owner defaults to `gh api user --jq .login`.
  - `--owner` alone still runs `ownerReport`.
  - `--all` together with a repo path is a usage error (exit 2).
  - `--audit` stays prose routing (SKILL.md, "Existing repo journey").
- **D2 Tree by shallow clone.**
  - Per repo:
    1. `gh repo clone <slug> <tmp>/<name> -- --depth 1 --no-checkout -q`, under `mkdtemp(join(tmpdir(), "repo-create-fleet-"))`;
    2. spawn `audit.ts <clone> --ref HEAD --repo <slug> --json`;
    3. `rmSync` the clone in a `finally`.
  - GitHub writes: 0. Local writes: temp clones only (C1).
  - A failed clone, an empty repo (unborn HEAD) or an audit exit 2 gives the row `FAIL: <first stderr line>`.
  - Archived repos are listed as `archived` and not audited, because GitHub refuses settings writes on them. There are none today.
- **D3 Drift** = the `fail` + `blocked` ids from the audit JSON, minus two sets:
  - `LOCAL_ONLY = {commit-email-noreply, gitleaks-precommit}`: these describe a clone, and a depth-1 clone has only 1 commit;
  - `OWNER_ROWS`: the four owner-level rows above. They are printed once under the table, from the first readable audit.
- **D4 Storage per repo.** Fetched with `prefetch`, then `ghGet`, in one prefetch batch per repo:
  - `actions/cache/usage` gives total bytes and count.
  - `actions/caches?per_page=100&page=N` is paged until the fetched count reaches `total_count`, to count `refs/pull/*` copies (count and MB).
  - `actions/artifacts?per_page=100&page=N` is paged the same way; sum `size_in_bytes` where `!expired`.
  - Size comes from the repo list's `diskUsage` (KB).
  - LFS: whether the clone's `HEAD:.gitattributes` contains `filter=lfs` (pattern count). LFS storage is printed as `not reported` (C5).
  - Cache cell: `X MB of 10 GB (Y%)`. The 10 GB figure comes from spec §7 and has not been re-verified (see Unverified).
- **D5 Minutes.**
  - Plan = `planOf` of the `plan` field in the first readable audit JSON. If no audit is readable, the minutes column shows `FAIL: plan unknown`.
  - Call `minutesOf(owner, isOrg, plan)` once and print its `line` and `warn`. Per-repo minutes come from `byRepo(name)`.
  - **The per-repo split is unreliable** when any `Actions Linux` row lacks `repositoryName`, or when the report has exactly one `Actions Linux` row (the 2026-11-08 shape, spec §7). In that case the per-repo cells show `?`, and one line says `per-repo split unreliable: <why>`.
  - Minutes billed to names that are not in the list are printed as `N min outside the listed repos (deleted or renamed?)`. They are never spread across the listed repos.
- **D6 Stale** = no push in ≥ **6 months** (`STALE_MONTHS = 6`, a choice; 0 repos qualify today). Printed as `stale (no push ≥ 6 months, a choice): <names> | none`.
- **D7 `secrets.ts`.**
  - Per repo, it reads `actions/secrets`, `environments` + `environments/<E>/secrets`, and `dependabot/secrets`.
  - An org-owned repo also gets `actions/organization-secrets`. That endpoint is never called on a user repo (it returns 422, measured).
  - `--all` on an org adds `orgs/<o>/actions/secrets` and `orgs/<o>/dependabot/secrets`.
  - Workflows are read through the contents API: `repos/<s>/contents/.github/workflows?ref=<default>`, then each `.yml`/`.yaml` file's base64 `content`. `.github/dependabot.yml` is read the same way.
  - A 404 means "no workflows". Any other failure makes every name in that repo `unknown`.
  - An environments 403/404 carrying GitHub's upgrade message is `blocked by plan`, not FAIL.
  - **Codespaces is OUT.** 0 secrets were measured across the 18 repos and the orgs, and the user-level endpoint returns 403 with this token. The footer names Codespaces as not inventoried.
- **D8 Used / unused / unknown.**
  - **used:** `secrets.NAME`, `secrets['NAME']` or `secrets["NAME"]` appears, matched case-insensitively (GitHub expressions ignore case). Workflow files count for Actions and environment secrets; `dependabot.yml` counts for Dependabot secrets.
  - **unknown** (never "unused"): a file contains `toJSON(secrets)`, a non-literal `secrets[`, or a job with `secrets: inherit` whose `uses:` is not local (`./…`). YAML is parsed with `Bun.YAML`, as `audit.ts:62` does.
  - What this misses:
    - workflows on other branches;
    - consumers outside Actions;
    - environment scoping (a reference in a job without that `environment:` still counts);
    - org secrets with `selected` visibility (used = referenced in any listed repo).
  - Org secrets are judged "unused" only under `--all`. In single-repo mode they read `not referenced here`.
- **D9 Rotation and 1Password.**
  - A secret is marked `rotate?` when its `updated_at` is older than **365 days** (`ROTATE_DAYS = 365`, a choice; the oldest today is 47 days).
  - Whether a value is in 1Password cannot be observed without an `op` read, which is out of scope. The footer carries one constant line: every name listed must have its value in 1Password (spec §9); this is an owner check and is not verified.
- **D10 Output.** One line per secret: `scope | name | updated | age d | used | rotate?`. Never a value, and never a workflow line: the reason for `unknown` is given only as `file: <path>`.

## Review focus (each pinned to a test)

1. Zero writes in both modes → T2 test 1, T3 test 1.
2. A value never appears in the output, wherever the fixture hides it → T3 test "sentinel".
3. Unknown never reads as PASS, 0 or "unused" → T2 tests 5–6, T3 tests 4 and 7.
4. Drift comes from the real audit, not from a copy of its logic → T2 seam test.

## Spec / code conflicts (owner decides)

- **C1 Temp clones — DECIDED (owner, 2026-11-30): accept temp clones.** Spec §3 says these modes "never" write, but the fleet needs a local tree per repo, so it creates temp clones and deletes them. The spec's "never" is read as "never writes to GitHub", and GitHub writes stay at 0.
- **C2 The fake `gh` accepts writes.** The brief said the fake `gh` refuses writes. Measured: `api -X` writes are logged and exit 0 (`fixture.ts:88–91`). Read-only must be proven from `writes.log` + `calls.log`, never from an exit code.
- **C3 Flag name.** Spec §3 names `--audit --all`, but `--audit` is prose routing, not an `audit.ts` flag. The CLI here is `audit.ts --all`.
- **C4 Billing split.** Spec §7 describes the per-repo split as unreliable (2026-11-08: one row). Measured today, every row carries `repositoryName`. D5 judges reliability on every run instead of assuming either way.
- **C5 LFS usage.** Spec §7 asks for measured LFS usage. No per-repo LFS endpoint is known (not measured), and no LFS SKU appeared this month. The fleet reports only whether LFS is in use.
- **C6 1Password.** Spec §3 asks "which belong in 1Password". That is not observable (D9).

## Tasks

Order: T0 → T1 → T2 (PR A) → T3 (PR B) → T4 (PR C).

### T0 — Acceptance script (committed first; the loop never edits it)

**File:** `tests/accept-3a.sh` (bash, `set -euo pipefail`).

- [ ] The script runs these steps in order:
  1. `bun test tests/` → the output contains ` 0 fail`;
  2. `bun test tests/fleet.test.ts` → at least 10 pass, 0 fail;
  3. `bun test tests/secrets.test.ts` → at least 9 pass, 0 fail;
  4. `bun skills/repo-create/scripts/audit.ts --help 2>&1 | grep -q -- '--all'`;
  5. `bun skills/repo-create/scripts/secrets.ts` with no arguments exits **2**;
  6. `bun ~/.claude/scripts/render-docs.ts . --check`.
- [ ] Run it on d8bb755. It **must exit non-zero**: step 2 fails because `fleet.test.ts` does not exist (measured rc=1). Record that rc in the commit message.
- [ ] At loop end, `git diff --quiet <T0 sha> -- tests/accept-3a.sh` must exit 0.

### T1 — Fixture: many repos, clone, new routes (no behaviour change)

**Files:** `tests/fixture.ts`.

- [ ] The fake serves `repos/o/<name>/…` from `$GH_DIR/<name>/<key>.json` when that directory exists, and exactly as today otherwise.
- [ ] `repo clone o/<name> <dir> -- …` runs `git clone -q --no-checkout "$GH_DIR/../<name>" "<dir>"` and is logged.
- [ ] Add these routes, with `environments/*/secrets*` placed **before** `environments*`:
  - `environments/*/secrets*`
  - `dependabot/secrets*`
  - `actions/organization-secrets*`
  - `actions/cache/usage`
  - `actions/caches*`
  - `actions/artifacts*`
  - `contents/*`
  - `orgs/o/actions/secrets*`
  - `orgs/o/dependabot/secrets*`
- [ ] `harness()` gains two helpers. Both set `TMPDIR` to the fixture directory and return `Result`:
  - `fleet(repos: { name: string; files?: Record<string,string|null>; gh?: Record<string,unknown> }[], owner?: Record<string,unknown>, extra?: string[])`;
  - `secretsRun(args: string[], …)`.
- [ ] `bun test tests/` → **364 pass**. Check the count, not just the colour.
- [ ] Commit `test: multi-repo fake gh for fleet modes`.

### T2 — `audit.ts --all` (fleet)

**Files:**
- `scripts/audit.ts`: argv, usage text and one dispatch line;
- `scripts/lib/fleet.ts`;
- `scripts/lib/owner.ts`: hoist `LIMIT` to an export, no other change;
- `tests/fleet.test.ts`.

**Signatures:**
- `drift(rows: Row[]): { fail: string[]; blocked: string[] }`
- `split(items: any[], names: string[]): { reliable: boolean; why: string; byRepo: Map<string, number>; outside: number }`
- `stale(pushedAt: string, now: Date): boolean`
- `fleetRow(a: AuditJson | { error: string }, x: Extra): string[]`
- `renderFleet(…): string`
- `fleetReport(owner: string): never`

- [ ] Write these tests in `fleet.test.ts`. Tests named `CLI:` spawn the real CLI against the fake `gh`.
  1. `CLI: writes nothing` — repos `a` and `b`. Assert `writes.log` is empty and every `calls.log` line matches the read-only regex.
  2. `CLI: temp clones removed` — no `repo-create-fleet-*` directory remains under `TMPDIR`.
  3. `CLI: drift from the real audit` — `b` has `retention: {days: 90}`. `b`'s drift cell contains `log-retention`; `a`'s shows `0`.
  4. `CLI: clone-local and owner rows excluded` — with the hook absent (`opts.hook = null`), no drift cell contains `gitleaks-precommit` or `commit-email-noreply`. `plan-detected` is printed once, under the table.
  5. `CLI: unreadable repo is FAIL` — a repo whose clone fails still has a row, containing `FAIL:`; exit 0.
  6. `CLI: unknown cache is FAIL, not 0` — with `cacheusage.err`, the cell starts with `FAIL`.
  7. `CLI: per-PR cache copies` — caches with refs `refs/heads/main` plus 2 × `refs/pull/7/merge` → the cell shows `2 PR copies`.
  8. `CLI: unreliable split` — a usage row without `repositoryName` → per-repo cells are `?` and the output contains `per-repo split unreliable`. Negative control: the standard usage fixture → `600` for `r`.
  9. `stale` — 7 months ago → true; 5 months ago → false.
  10. **Seam:** take the real stdout of `harness().audit({}, {retention: {days: 90}}, ["--json"], {hook: null})`, `JSON.parse` it, and pass it to `drift(...)`. `.fail` contains `log-retention` and does not contain `gitleaks-precommit`.
  11. `CLI: --all with a path` → exit 2 and zero `gh` calls.
- [ ] Run the tests → they FAIL.
- [ ] Implement D1–D6.
- [ ] Run `bun test tests/` → green. Record the counts.
- [ ] Commit `feat(audit): --all fleet report, read-only`.
- [ ] Open PR A (T0–T2) as a draft → CI → **the owner merges** → read back the sha.

### T3 — `secrets.ts`

**Files:** `scripts/secrets.ts`, `scripts/lib/secrets.ts`, `tests/secrets.test.ts`.

**Signatures:**
- `refs(files: { path: string; text: string }[]): { names: Set<string>; dynamic: string[] }` (names upper-cased)
- `judge(name: string, r: ReturnType<typeof refs>): "used" | "unused" | \`unknown (${string})\``
- `rotate(updatedAt: string, now: Date): boolean`
- `renderSecrets(…): string`
- CLI: `secrets.ts <owner/name> | --all [--owner <login>]`

- [ ] Write these tests:
  1. `CLI: writes nothing` — for both forms, with the same regex as T2.
  2. `CLI: names, scopes, dates` — `NPM_TOKEN` (repo) and `VERCEL_TOKEN` (environment `production`) are both listed with their scopes.
  3. Used/unused — `secrets.npm_token` (lower case) → used; a name referenced nowhere → `unused`.
  4. Dynamic:
     - `toJSON(secrets)` → every name reads `unknown (dynamic: .github/workflows/x.yml)`;
     - a remote `uses: o/x/.github/workflows/y.yml@<sha>` with `secrets: inherit` → unknown;
     - a local `./…` reusable workflow → not unknown.
  5. Rotation — 366 days → `rotate?`; 364 days → blank.
  6. User-owned repo — `calls.log` contains no `organization-secrets`.
  7. A GET `.err` on `actions/secrets` → `FAIL:`; exit 0.
  8. **Sentinel** — the fixture hides five markers:
     - `SENTINEL-1` in a secret object's `value` field;
     - `SENTINEL-2` as an `encrypted_value` field;
     - `SENTINEL-3` in a workflow comment next to a reference;
     - `SENTINEL-4` as a `password:` in `dependabot.yml`;
     - `SENTINEL-5` in a `.env` file served by the contents route.

     Neither mode's stdout or stderr contains `SENTINEL`. Negative control: the same fixture still lists `NPM_TOKEN`.
  9. No arguments → exit 2.
- [ ] Run the tests → they FAIL.
- [ ] Implement D7–D10.
- [ ] Run the tests → green. Record the counts.
- [ ] Commit `feat(secrets): names-only inventory, read-only`.
- [ ] Open PR B → CI → **the owner merges** → read back the sha.

### T4 — Prose and docs

**Files:**
- `skills/repo-create/SKILL.md`: a "Fleet and secrets" section covering both commands, that both are read-only, that fixes go repo by repo through `audit.ts <clone>` + `apply.ts`, and the D6/D9 thresholds named as choices;
- `README.md`: usage;
- `docs/app-flow.md`: two journeys, with their FAIL paths;
- `docs/implementation-plan.md`: split row 39 and the mermaid node `P3` at line 19 into 3a DONE (with PR shas), 3b OPEN and 3c OPEN;
- the rendered `.html` files.

- [ ] `bash tests/accept-3a.sh` → exit 0.
- [ ] Open PR C → CI → **the owner merges** → read back the sha.
- [ ] Remove the worktree.

## Acordado / En disputa / Recomendación (self-refutation; Codex unavailable)

**Acordado**
- The audit stays the judge. The fleet consumes its `--json`, and test 10 crosses that seam with real output.
- Read-only is proven by the logs, not by exit codes (C2).

**En disputa** (each with the check that decides it)
- *Clone vs a contents-API tree.* Reading the tree through the API would avoid local writes. But `audit.ts:46–53` reads the tree through git, so switching would mean rewriting it, which is not surgical. DECIDED: clones (C1).
- *Is `gh repo clone -- --no-checkout` enough for `--ref HEAD`?* Assumed yes: `git clone --no-checkout` still creates the local default branch. Decided by: T2 test 3 passing on a real clone in the fixture, and T4 running `audit.ts --all` live once (read-only). Not run yet.
- *Owner rows hidden from drift.* Hiding them could hide a per-repo `plan-minutes` failure. However, although `plan-minutes` depends on the repo through `byRepo`, its fail condition reads only the owner's totals (`audit.ts:208–220`), so printing it once loses nothing. Verified by reading the code.

**Recomendación**
- Run T0–T2 now. Execution: subagent-driven, inside the Ralph loop (owner, 2026-11-30).
- T4 records C3–C6 in the spec, with the owner's ruling.

## Risks

- Cost: about 17 GETs + 1 clone + 3–5 GETs per repo, roughly 400 calls for 18 repos. Each audit subprocess fetches the billing report once, because there is no cache across processes. Wall time was not measured.
- A repo with a large tip downloads it in full (depth 1, no blob filter). The largest repo has 217,570 KB of history; its tip size was not measured.
- Secret matching is textual; D8 lists what it misses.

## Unverified

- The 10 GB cache limit (a spec figure; GitHub may now allow paid increases), the absence of a per-repo LFS endpoint, and the LFS SKU name.
- The live secret counts treated failed GETs as 0, so they may undercount.
- Test counts after the change (estimated 364 + ~11 fleet + ~9 secrets).
