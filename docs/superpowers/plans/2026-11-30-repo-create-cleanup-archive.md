# repo-create — plan 3b: `cleanup.ts` and `archive.ts` (the first deleting modes)

Date: 2026-11-30. Status: DRAFT for the builder. Spec: `docs/superpowers/specs/2026-11-09-repo-create-design.md` (§3 rows `--cleanup` and `--archive`, §7, §9). Previous plan (format, fixture, conventions): `docs/superpowers/plans/2026-11-30-repo-create-fleet-secrets.md` (3a). Code measured at `main` **ccc8d2d** (clean). Plan 3c (`--launch`, `--transfer`) is separate and council-reviewed.

> [!WARNING]
> **Codex did NOT challenge this plan.** On 2026-11-30, `codex exec` still failed with `400 model_not_found` (`~/.codex/config.toml:4`). The "Acordado / En disputa" section below is the author's own refutation.

> **For agentic workers:** REQUIRED SUB-SKILL: `superpowers:subagent-driven-development` (with `subagent-driven-development-extras`). Steps use `- [ ]`. Report any figure that disagrees with this plan instead of changing code to match it. You may contest any test skeleton here: say which lazy implementation would pass it. Acceptance command: `bash tests/accept-3b.sh` (T0). Run it inside the Ralph loop with `--max-iterations 10`.

**Goal.** Close the 3a preconditions, then add the first two modes that delete:

1. `bun cleanup.ts <owner/name>` lists cleanup candidates and writes nothing. `--delete <key,key,…>` and `--delete-all <kind>=<N>` delete exactly the candidates the owner names, then read each one back.
2. `bun archive.ts <owner/name> --step <step>` runs ONE retirement step per call. It lists without writing, unless `--confirm <owner/name>` is given.

**Out of scope:**
- Org-level objects (org secrets, org webhooks).
- The fleet (`--all`) for either mode. Fixes go repo by repo (spec §3).
- Unarchiving.
- Plan 3c.

**Architecture.**
- `apply.ts` stays unable to delete. Its `oneWay()`/`blocker()` refuse every `DELETE` and every `archived` key, and that invariant and its tests are unchanged (owner, 2026-11-30: "New scripts, name each item").
- The new writer is `lib/delete.ts`. It holds the pure decisions: candidate rules, key parsing, the refusal check, gh argv and the read-back verdict. It does no I/O, following the `lib/apply.ts` pattern.
- `cleanup.ts` and `archive.ts` are the CLI glue.
- The listing helpers `cleanup.ts` needs from `secrets.ts` are moved verbatim into `lib/inventory.ts` (T1, no behaviour change): `list`, `file`, `workflows`, `dependabot`, `inventory`.
- **Read-back = the item is absent from a fresh GET of its collection.** A write's exit code is never the evidence (spec §9), and neither is a single 404. This is the same principle as `apply.ts:5`.

## Global constraints

- **Nothing is written without an exact owner instruction.** No flag means the run is a listing:
  - `writes.log` is empty;
  - every `calls.log` line matches `^(api [^ ]+|repo list .*)$`.
  The fake's exit code is not evidence.
- **A delete names its targets.** `--delete` takes candidate keys exactly as the listing printed them. `--delete-all <kind>=<N>` requires N to equal the LIVE candidate count of that kind at delete time. If any named key is not a current candidate, or N differs, NOTHING is written (exit 2). Candidates are always recomputed at delete time, never read from an earlier listing.
- **Unknown is never a candidate.** An unreadable GET or an `unknown (…)` secret verdict lists the item as `FAIL: …` or `unknown`, outside the candidate set. A repo-level FAIL refuses every delete of that kind.
- Never: the default branch, a protected branch, an org-level object, `--admin`, a shell (`spawnSync("gh", argv)` only, as `apply.ts:52`).
- Secrets: names only. No script prints a value.
- Exit codes, the same as `apply.ts:7-8`:
  - 0 = a listing was printed, or every written item read back as gone;
  - 1 = something was written and at least one item is FAILED or UNVERIFIED;
  - 2 = nothing was written (usage error, refusal, unreadable repo).
- Lines 1–2 of every new `.ts`/`.sh` are the SPDX + Copyright lines.
- Surgical: `apply.ts`, `lib/apply.ts` and the 24 audit checks do not change.
- Work happens in `~/tmp/repo-create-3b`, off `origin/main`. PRs:
  - PR A = T0–T2 (preconditions, plus the T1 move);
  - PR B = T3–T4 (cleanup);
  - PR C = T5–T6 (archive, docs).

  Each PR goes draft → `bun test tests/` green → CI green → the owner merges. Verify each merge by sha.

## Measured figures (2026-11-30, read-only GETs; script kept in the session scratchpad, re-runnable from this text)

Fleet: 18 non-archived repos (14 on the owner account, 4 in the org). The command per repo was `gh api repos/<s>/{branches,actions/caches,actions/artifacts,environments,keys,hooks}`.

| Claim | Measured | Consequence |
|---|---|---|
| "Fully merged" (`compare/<default>...<b>` `ahead_by == 0`) finds stale branches | **0 of 9** non-default branches. The repos squash-merge (`allow_squash_merge` only, `delete_branch_on_merge: true`). | Rejected as a predicate. D2 uses the PR state. |
| Non-default branches today | 9 = 8 with an open PR + 1 (`dev`) with no PR, pushed 2026-11-27 | **0 stale candidates live.** The T3 tests carry the positive cases. |
| Per-PR caches (`ref` starts `refs/pull/`) | 9 (kintag 3, torquestripe 2, golden-ember-510 2, lightfast 1, repo-create 1) | Open versus closed PR was NOT measured per cache, so the candidate count is unverified. |
| Artifacts | lightfast 819 = 591 (2026-10) + 228 (2026-11), 284 MB, 0 expired; kintag 5; dyna-dash 2 | lightfast has more than 100, so paging is required (Review focus 2). About 591 are ≥ 30 days old; the exact number depends on the run date. |
| Environments | kintag Preview+Production, lightfast Preview+Production, torquestripe production; 0 elsewhere | Usage against workflow `environment:` was not measured. |
| Deploy keys / webhooks | **0 / 0** in all 18 | D6 (`last_used`) cannot be checked against live data: **unverified**. |
| Repo churn | `next-inlinecss-preload` returned 404 halfway through the measurement (another session) | Candidates must be recomputed at delete time. |

What these figures cannot see: anything in a repo not listed by `gh repo list`, and caches or artifacts created after the measurement.

## Decisions (made here; each checkable)

- **D1 — Candidate key format:** `<kind>:<id>`, where kind ∈ {`branch`, `cache`, `artifact`, `env`, `secret`, `key`}.
  - Ids: branch name; cache `id`; artifact `id`; environment name; secret `<scope>/<name>`, scope ∈ {`repo`, `env:<E>`, `dependabot`}; deploy key `id`.
  - The listing prints the key verbatim in the first column, and `--delete` parses the same string. One format, one parser (`parseKey` in `lib/delete.ts`), so they cannot drift.
- **D2 — Stale branch** (owner, 2026-11-30):
  - Candidate iff all of these hold:
    - not the default branch;
    - `protected` is false;
    - some PR from `GET repos/<s>/pulls?state=all` has `head.ref == b`, `head.sha == <branch head sha>` and `state == "closed"`;
    - no PR with `head.ref == b` has `state == "open"`.
  - A branch with no PR and no commit in `STALE_MONTHS` (6, imported from `lib/fleet.ts:21`) is listed as `review`, never as a candidate.
  - Delete with `DELETE repos/<s>/git/refs/heads/<b>`, with the branch name URI-encoded per segment.
- **D3 — Per-PR cache:** `ref` matches `^refs/pull/(\d+)/` and PR n is `closed` in the same pulls list. A cache of an open PR, or of a PR missing from the list, is not a candidate. Delete with `DELETE repos/<s>/actions/caches/<id>`.
- **D4 — Old artifact** (owner, 2026-11-30):
  - Candidate iff all of these hold:
    - `expired` is false;
    - `created_at` is ≥ `ARTIFACT_DAYS` (30, a choice) before now;
    - it is not the newest artifact of its `name`.
  - Delete with `DELETE repos/<s>/actions/artifacts/<id>`.
- **D5 — Unused environment:** the name appears in no `environment:` value in the default branch's workflow files, read with `lib/inventory.ts` `workflows()`.
  - Unreadable workflows, or an `environment:` built with `${{`, make every environment `unknown`.
  - The listing warns that deleting an environment also deletes its secrets and protection rules.
  - Delete with `DELETE repos/<s>/environments/<name>`.
- **D6 — Orphan deploy key:** `last_used` is a date older than `STALE_MONTHS`. A null `last_used` means "never used" and counts as a candidate. A MISSING field means `unknown`, not a candidate. **Unverified:** no live key exists to confirm the field (see Measured figures).
- **D7 — Unused secret:** the 3a verdict `unused` from `judge()` (`lib/secrets.ts:34`), for repo, environment and Dependabot scopes only. `unknown (…)` is never a candidate. Org secrets: listed in a note, never candidates.
- **D8 — Archive steps, fixed order:**

  | Step | What it does |
  |---|---|
  | `keys` | delete every deploy key |
  | `secrets` | delete every repo, environment and Dependabot secret |
  | `envs` | delete every environment |
  | `hooks` | delete every webhook |
  | `actions` | `PUT repos/<s>/actions/permissions` with `enabled=false` |
  | `archive` | `PATCH repos/<s>` with `archived=true` |

  - Without `--confirm`, a run lists what the step would do.
  - `--confirm <owner/name>` must equal the slug byte for byte.
  - A step refuses (exit 2, nothing written) while any EARLIER step's collection is non-empty or unreadable. So `archive` runs last, as the spec's "one step at a time" requires.
  - Archive deletes regardless of use: the repo is retired, and the values live in 1Password (spec §9). The listing says so.
- **D9 — Read-back:** after the writes of one kind, GET the collection again, paging it in full. Each written item is:
  - `gone` if it is absent;
  - `FAILED: still present` if it is still listed;
  - `UNVERIFIED: <first stderr line>` if the GET fails.

  `actions` reads back `enabled == false` from `actions/permissions`. `archive` reads back `archived == true` from `repos/<s>`. A failed DELETE stops that kind; whatever was already written is still read back.
- **D10 — Paging:** every list GET uses the `list()` helper (moved to `lib/inventory.ts`), with `per_page=100` until it gets an empty page or reaches `total_count`. Branches and pulls have no `total_count`, so they page until an empty page.

## Review focus (each pinned to a test)

1. A key named in `--delete` that is no longer a candidate at delete time (its PR reopened, or the item is gone) → whole run refused, nothing written (T3 test "stale key").
2. More than 100 artifacts → candidates come from every page. `--delete-all artifact=N` with N = the all-pages count succeeds; N = the first page's count is refused (T3 "paging").
3. A branch whose closed PR's `head.sha` differs from the branch head (new commits after the merge) → not a candidate (T3 "reused branch").
4. Unreadable workflows → no `env` or `secret` candidates, and `--delete env:X` is refused (T3 "unknown never deletes").
5. A DELETE that exits 0 while the item stays listed → `FAILED: still present`, exit 1. A DELETE that exits 1 partway → later items of that kind are not attempted, the earlier ones are read back, exit 1 (T4).

## Spec / code conflicts (owner decided, 2026-11-30)

- C1: the spec says cleanup and archive write "after approval", but `apply.ts` refuses every DELETE. → New scripts. `apply.ts` unchanged.
- C2: "stale branches" has no measurable definition under squash merges. → D2.
- C3: "old artifacts" undefined. → D4 (30 days, newest per name kept).
- C4 (author's call; the owner can veto at review): with many artifacts, retyping each key is impractical. → `--delete-all <kind>=<N>`, where the count is the confirmation (lightfast: about 591).

## Tasks

### T0 — Acceptance script (committed first; the loop never edits it)

**Files:** create `tests/accept-3b.sh` (shebang + SPDX + Copyright, like `tests/accept-3a.sh`).

It exits 0 only when every step holds:
1. `bun test tests/` has ` 0 fail`;
2. `tests/cleanup.test.ts` has ≥ 12 pass and 0 fail;
3. `tests/archive.test.ts` has ≥ 8 pass and 0 fail;
4. `tests/secrets.test.ts` has ≥ 15 pass (base 12, +3 from T2);
5. `bun skills/repo-create/scripts/audit.ts --all --json` exits 2;
6. `bun skills/repo-create/scripts/cleanup.ts` with no args exits 2;
7. `bun skills/repo-create/scripts/archive.ts o/r --step nope` exits 2;
8. `bun ~/.claude/scripts/render-docs.ts . --check` exits 0.

Reuse `check_counts` from `accept-3a.sh` (copy it; do not source the 3a script).

- [ ] Write it. Run it on the unchanged tree: it must exit non-zero. Report the step that fails and why; it is expected to be step 2 or 5.
- [ ] Falsify `check_counts`: it accepts `12 pass / 0 fail` and rejects `11/0`, `12/1` and empty output.
- [ ] Commit it alone. Record its sha as the loop's verifier base.

### T1 — Move the listing helpers into `lib/inventory.ts` (no behaviour change)

**Files:** create `skills/repo-create/scripts/lib/inventory.ts`; modify `skills/repo-create/scripts/secrets.ts`.

**Produces:** `list(path, key)`, `file(slug, path, q)`, `workflows(slug, q)`, `dependabot(slug, q)`, `inventory(slug, isOrg, branch)` and their types, exported with their current signatures (`secrets.ts:29-99` at ccc8d2d). Consumed by T2, T3 and T5.

- [ ] Move them verbatim and import them back into `secrets.ts`.
- [ ] Before and after, `bun test tests/secrets.test.ts` is 12 pass / 0 fail. The count must not drop.
- [ ] Commit.

### T2 — The 3 preconditions from 3a's final review

**Files:** modify `secrets.ts` and `audit.ts`; test files `tests/secrets.test.ts` and `tests/fleet.test.ts`.

- [ ] **1,000-repo cut** (`secrets.ts:128`). When the repo list returns `LIMIT` entries:
  - print `the list was cut at 1000: more may exist`;
  - every org-level verdict becomes `unknown (list cut at 1000)`, never `unused`.

  Test: a repolist of exactly `LIMIT` entries containing an org secret referenced nowhere → `unknown (list cut`, not `| unused |`. Falsify by removing the guard.
- [ ] **Org section output tests** (`secrets.ts --all` on an org). Three tests:
  - (a) an org secret referenced in repo `r` only → `used`;
  - (b) one referenced nowhere, with every repo readable → `unused`;
  - (c) one repo with unreadable workflows → every org verdict is `unknown`, plus the note.

  For each, `calls` does not contain `repos/o/r/actions/organization-secrets` (Ruling 13 in 3a).
- [ ] **`audit.ts --all` rejects `--json`, `--strict` and `--ref`** with the usage message and exit 2 (`audit.ts:33-36`). One test per flag, in `fleet.test.ts`.
- [ ] Full suite once; record the count (base 390 at ccc8d2d).
- [ ] Commit. PR A = T0–T2.

### T3 — `lib/delete.ts` + `cleanup.ts` (listing and refusals)

**Files:** create `lib/delete.ts`, `scripts/cleanup.ts` and `tests/cleanup.test.ts`; modify `tests/fixture.ts`.

**Fixture first.** Add these routes to `FAKE_GH`, each with its own key:
- `repos/o/r/branches*` → `branches`;
- `repos/o/r/pulls*` → `pulls`;
- `repos/o/r/git/refs/heads/*` → `refs`.

Keep the existing `keys*`, `hooks*`, `caches*`, `artifacts*`, `environments*` and `secrets*` routes, which already match the item paths. A write to a key swaps in its `__after` answer (`fixture.ts:84-85`). That is how a test makes the read-back GET see the item gone or still present. Also add `harness().cleanupRun(args, gh = {})` and `archiveRun(args, gh = {})`, mirroring `secretsRun`.

**Produces (in `lib/delete.ts`):**
- `parseKey(s): {kind, id} | null`;
- `candidates(input): {key, kind, ev, reason}[]`, the pure D2–D7 rules over already-fetched lists;
- `refuse(named, live): string`, which returns "" when every named key is a live candidate;
- `delArgv(slug, key): string[]`;
- `readback(written, after): {key, verdict}[]`;
- `ARTIFACT_DAYS = 30`.

Consumed by T4 and T5.

Tests (≥ 12 in total across T3 and T4):
- [ ] **Listing:** no flags → table of candidates, `writes.log` empty, every `calls.log` line matches the global regex, and the calls really ran (> 5 lines).
- [ ] **Branch, positive:** closed PR with the same head sha and no open PR → `branch:feat/x` is a candidate.
- [ ] **Reused branch:** closed PR head sha ≠ branch head → not a candidate (Review focus 3).
- [ ] Open PR → not a candidate. Default branch and protected branch → never.
- [ ] **Cache:** `refs/pull/7/merge` with PR 7 closed → candidate; with PR 7 open → not.
- [ ] **Artifact:** 31 days old and not the newest of its name → candidate; the newest of a name → not; `expired` → not.
- [ ] **Paging:** 150 artifacts over 2 pages → candidates come from both (Review focus 2).
- [ ] **Unknown never deletes:** unreadable workflows → no env or secret candidates; `--delete env:Preview` → exit 2, `writes.log` empty (Review focus 4).
- [ ] **Stale key:** `--delete branch:feat/x` where the PR is now open → exit 2, nothing written (Review focus 1).
- [ ] **`--delete-all artifact=N`:** wrong N → exit 2, nothing written.
- [ ] Commit.

### T4 — `cleanup.ts` writes and read-back

- [ ] **Delete one of each kind:** `writes.log` holds exactly the D2–D7 DELETE paths, with the branch name URI-encoded. The `__after` answers drop the items, and each reads back as `gone`. Exit 0.
- [ ] **Still present:** a DELETE exits 0 but `__after` still lists the item → `FAILED: still present`, exit 1.
- [ ] **Partial failure:** `__wfail` on the second artifact → the third is never attempted, the first reads back `gone`, the second is `FAILED`, exit 1 (Review focus 5).
- [ ] **Sentinel:** a secret listing with a `SENTINEL` value field never prints it (names only).
- [ ] **Falsify:** remove the `refuse()` call → the stale-key test fails. Remove the `head.sha` check → the reused-branch test fails. Report the actual output.
- [ ] Full suite once; record the count. Commit. PR B = T3–T4.

### T5 — `archive.ts`

**Files:** create `scripts/archive.ts` and `tests/archive.test.ts`. Reuses `delArgv`/`readback` from T3 and `inventory()` from T1.

Tests (≥ 8):
- [ ] Each step with no `--confirm` → listing, nothing written.
- [ ] `--confirm o/x` on repo `o/r` → exit 2, nothing written.
- [ ] `--step secrets` while a deploy key exists → refused (an earlier step is not empty), nothing written.
- [ ] `--step archive` while `actions` reads `enabled: true` → refused.
- [ ] `--step keys --confirm o/r` → deletes every key, read back `gone`, exit 0.
- [ ] `--step actions --confirm o/r` → `PUT …/actions/permissions` with `enabled=false` in `writes.log`, read back `enabled == false`.
- [ ] `--step archive --confirm o/r` after all earlier steps are empty → `PATCH repos/o/r` with `archived=true`, read back `true`.
- [ ] An unknown `--step` → exit 2.
- [ ] Commit.

### T6 — Prose and docs

- [ ] `skills/repo-create/SKILL.md`: a "Cleanup and archive" section stating:
  - D1–D9, each in one line;
  - the thresholds as choices;
  - "apply.ts never deletes".
- [ ] `README.md`: usage lines and the file map.
- [ ] `docs/app-flow.md`: two journeys with their refusal and failure paths.
- [ ] `docs/implementation-plan.md`: row 3b and mermaid node `P3b` set to IN PROGRESS, then DONE with the merge shas after the owner merges.
- [ ] Spec: a dated "Amendments (plan 3b)" section recording C1–C4 and D2–D6.
- [ ] `render-docs .` and `--check`, then `bash tests/accept-3b.sh` → exit 0.
- [ ] Commit. PR C = T5–T6.
- [ ] **Surface check, by the controller, after PR C is green:** run `bun cleanup.ts <owner>/repo-create` with no flags against the real repo, read-only. Expected: a listing, no writes, and the measured per-PR cache (1, if it still exists) shown with its PR state. No delete runs live in this plan unless the owner names one.

## Acordado / En disputa / Recomendación (self-refutation; Codex unavailable)

- **Acordado:**
  - A new writer is needed. `apply.ts` refuses deletes by design and its tests enforce it.
  - Read-back by collection absence is checkable in the existing fixture through `__after`.
- **En disputa:**
  - `--delete-all` weakens "name each item". The count-as-confirmation still fails closed when the set changes, but the owner retypes a number, not names.
  - D6 rests on an unverified `last_used` field.
  - Environment deletion also removes protection rules: is "unused by workflows" enough?
- **Recomendación:** build as written. Escalate D5 and D6 to the owner at PR B review, with the T3 test outputs as evidence.

## Risks

- The candidate rules run against the API's current fields. A field GitHub drops reads as missing, which is unknown, so the failure mode is "fewer candidates", never "wrong deletes".
- The lightfast artifact delete is about 591 sequential DELETEs. That is a wall-time risk only; no parallelism is planned.
- Cache ids are reassigned when caches are re-saved. Candidates are recomputed at delete time, so a stale listing id is refused.

## Unverified

- `last_used` on deploy keys (0 live keys).
- The open-versus-closed split of the 9 per-PR caches.
- Whether any environment is unused by workflows.
- Codex review.
