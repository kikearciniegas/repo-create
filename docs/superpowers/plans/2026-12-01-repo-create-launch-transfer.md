# repo-create — plan 3c: `launch.ts`, `transfer.ts` and four parked fixes (the one-way doors)

Date: 2026-12-01. Status: DRAFT for the builder. Spec: `docs/superpowers/specs/2026-11-09-repo-create-design.md` (§2, §3 rows `--launch` and `--transfer`, §4, §5, §12 and the amendments; plan 3c's own amendments are recorded at its end). Previous plan (format, fixture, conventions): `docs/superpowers/plans/2026-11-30-repo-create-cleanup-archive.md` (3b). Code and figures measured at `main` **19ad779** (clean), 2026-12-01, in the worktree `~/tmp/repo-create-plan3c`.

> [!WARNING]
> **The council had no quorum.** Per the controller: agy timed out, codex answered (counted blind), three Claude seats answered. Nobody challenged this plan after it was written. The owner decisions below are binding; the controller's defaults are `Ruling:` lines the owner may override at review.

> [!WARNING]
> **Nothing here about how GitHub behaves was checked against GitHub.** The transfer's asynchrony, what a redirect does, what survives a transfer and what a 422 says are claims by the council seats. They are listed under "Unverified" and routed to a manual rehearsal (T14) on disposable repos. The automated tests model them in the fake `gh`; **the model is an assumption, not evidence**.

> **For agentic workers:** REQUIRED SUB-SKILL: `superpowers:subagent-driven-development` (with `subagent-driven-development-extras`). Steps use `- [ ]`. Report any figure that disagrees with this plan instead of changing code to match it. You may contest any test skeleton here: say which lazy implementation would pass it. Acceptance command: `bash tests/accept-3c.sh` (T0). Run it inside the Ralph loop with `--max-iterations 10`. The loop never edits `tests/accept-3c.sh`; at the end `git diff --quiet <T0 commit> -- tests/accept-3c.sh` must exit 0.

**Goal.** Add the two modes that cannot be undone by another write, each as its own script that does one step per run and reads every write back by repo id; and close four parked defects of 3a/3b.

1. `bun launch.ts <owner/name> --name <product> [--step rename|remotes|flip|extras]` takes a private development repo public: rename to the product name, print the `git remote set-url` lines, flip visibility after a full-history secret scan, then apply the public-only extras.
2. `bun transfer.ts <owner/name> --to <org> [--step transfer|verify|remotes]` moves a personal repo into an org, snapshots its settings first, treats the API's answer as "accepted, not done", and verifies by id.

**Out of scope:**
- Deleting old Actions runs or artifacts after a transfer (owner, 2026-12-01).
- Writing any clone's git config (the scripts print, never run `git remote set-url`).
- The fleet (`--all`) for either mode; a rename without a launch; `--as <new name>` on a transfer.
- Parked for later (not in 3c): duplicate `cell` (`lib/secrets.ts:43`, `lib/proposal.ts:35`); a branch whose only PR comes from a fork is not listed by `cleanup.ts`; the `archive.ts` `secrets` step refusing when a workflow or `dependabot.yml` file is unreadable.
- Extending the claude-config trigger hook: it matches `gh repo …` commands, and these scripts are run as `bun …`. Proposed for the report, not done here.

**Architecture.**
- `apply.ts` and `lib/apply.ts` do not change. They refuse every one-way call (`DOOR_KEYS` and the `transfer` path, `lib/apply.ts:10` and `:13`). A test pins it, and `accept-3c.sh` checks the bytes against 19ad779.
- The new writers are `launch.ts` and `transfer.ts`, shaped like `archive.ts`: one step per run; a run without `--confirm` is a read-only listing; the state of every step comes from GETs on that run, never from a stored file.
- Every write is `gh api -X <METHOD> <path> …` through `spawnSync("gh", argv)`. Never a shell, never `gh repo rename|edit|transfer` (the fake `gh` records only `api -X` writes, so a verb it does not record would "succeed" unseen; the acceptance script greps for it).
- The read-back is a GET of `repositories/<id>` (the repo id captured before the write), never of the slug: a slug can redirect to the repo or, after a takeover, to another one. `lib/write.ts`'s `writeGroup` only judges `gone` (`lib/delete.ts` `readback`), so a new helper `lib/repoid.ts` judges "the field now has the wanted value".
- The public-only extras are applied through the existing two-way machinery: `audit.ts --json` → `apply.ts --rows`. Nothing in `launch.ts` writes a setting itself except the rename and the flip.
- Pure decisions stay out of the CLI glue: `lib/leaks.ts`, `lib/clones.ts`, `lib/repoid.ts`, `lib/audit-paths.ts`, `lib/snapshot.ts`.

## Global constraints

- **Nothing is written without an exact owner instruction.** A run without `--confirm` has an empty `writes.log`, and every line of `calls.log` matches `^(api [^ ]+|repo (list|clone) .*)$`. The fake's exit code is not evidence.
- **`--confirm` equals the slug argument byte for byte**: rename → the OLD slug; flip, extras, transfer → the slug being acted on. A mismatch is exit 2 with nothing written.
- **Every step refuses a slug that is not the repo's current name** (`full_name` from the GET, compared ignoring case). A redirected old name is exit 2 with the current slug in the message.
- **Exit codes**, as `apply.ts:7-8` plus one:
  - 0 = a listing was printed, or every written item read back as wanted (also "nothing to do, already so");
  - 1 = something was written and failed or did not read back (`FAILED`, `UNVERIFIED`), or `PUBLIC BUT INCOMPLETE`, or a takeover;
  - 2 = nothing was written (usage, refusal, an unreadable precondition);
  - **3 = pending** (transfer accepted, the repo is not yet in the org). Pending is neither success nor failure.
- **A GitHub refusal keeps its reason verbatim**: the first stderr line of the failed `gh` call (it carries `HTTP 403/404/422` and GitHub's sentence) is printed unchanged, never summarised.
- **Unknown is never a pass.** A GET that fails where a value was needed is a refusal (before a write) or `UNVERIFIED` (after one).
- Secrets: names only. No script prints a secret value; the scan's report is parsed for fingerprints, rules, files, lines and commit ids, never the `Secret` or `Match` fields.
- Lines 1–2 of every new `.ts`/`.sh` are the SPDX + Copyright lines. Surgical: the 24 audit checks do not change (the `audit.ts` edits in T1, T4 and T10 move code or fix one guard; the suite proves it).
- Work happens in a worktree off `origin/main` under `~/tmp/`. PRs, stacked: **PR A** = T0–T5 (acceptance, parked fixes, fixture, shared libs); **PR B** = T6–T9 (launch); **PR C** = T10–T14 (transfer, docs, rehearsal). Each goes draft → `bun test tests/` green → CI green → the owner merges. Verify each merge by sha.

## Owner decisions (2026-12-01, binding)

- **O1, product name:** `--name <product>` on each launch run; nothing is stored.
- **O2, clones:** the scripts PRINT `git remote set-url` commands for clones found under configured roots, deduped by `--git-common-dir`, matched on the exact old URL. They never write another checkout's config. They report the roots searched and say "other machines: not checked".
- **O3, gitleaks before the flip:** findings are allowed only with `--rotated <fingerprint>` per finding; an unknown or duplicate fingerprint is rejected; the scan re-runs. A missing binary, or an exit that is not an allowed one, refuses. (See conflict C2 about which exits are allowed.)
- **O4, transfer warnings:** a short org Actions budget or existing forks WARN in the listing and proceed; `--confirm` is the decision point.

## Spec / decision conflicts found while writing (reported, not resolved silently)

- **C1, "every clone's remote updated" (spec §3 `--launch`) versus O2 (print only).** Resolved by O2, which is the owner's later word; recorded in the spec amendments. No test enforced the old wording.
- **C2, O3 says "exit not in {0,1} = refuse"; measured gitleaks 8.30.1 exits 1 BOTH for findings and for an error** (a path that does not exist exited 1, no report written). So {0,1} cannot tell a leak from a failure to scan. Handled: the scan runs with `--exit-code 2`, which measured as 0 = clean (report `[]`), 2 = findings (report non-empty), 1 = error (no report). The allowed exits become {0, 2} and the report must agree with the exit. The owner's intent (a failed scan never passes) is kept; its letter changes. **The owner may veto at review.**
- **C3, "scripts must use `gh api -X`, never `gh repo rename`" versus `tests/audit.test.ts:298-300`,** which pin the audit's PRINTED suggestion `gh repo rename …`. The audit only prints; the test is enforced. Handled: the audit's text stays; `launch.ts` is the executor; `SKILL.md` (T13) says so beside the suggestion.
- **C4, spec §4 and §13 ("the product name is recorded where the owner chooses at runtime") versus O1 (`--name`, nothing stored).** Resolved by O1; amended. Nothing enforced the old wording (grep of `tests/` finds no test of it).
- **C5, spec §3 `--transfer` says "re-apply what the org changes" as part of the mode.** Decision: re-applying stays audit → approval → `apply.ts`, by hand after `verify`; branch protection keeps its single writer. Amended.
- **C6, `SKILL.md:100` ("wording") is named by the controller without its defect.** The paragraph at that line is "Unknown is never a candidate…". T1 asks for the defect; until it is named the line is left as it is. OPEN.

## Rulings (controller defaults and the author's calls; the owner may override at review)

- Ruling: the scan runs inside the flip step, refs are re-checked with `ls-remote` just before the PATCH, and the window between that check and the PATCH is accepted and documented — a script cannot close it — cost if wrong: a secret pushed in that window goes public; the repo is public for seconds before anyone could react anyway.
- Ruling: the scan clones with `--mirror` and covers every ref, `refs/pull/*` included; issues, releases, artifacts, the wiki and LFS objects are printed as "not scanned" — a mirror clone has none of them — cost if wrong: a secret in an issue or a release asset goes public unnoticed.
- Ruling: the ref comparison before the PATCH covers `refs/heads/*`, `refs/tags/*` and `refs/pull/*/head` only — GitHub computes `refs/pull/*/merge` itself and it may change without a push (UNVERIFIED) — cost if wrong: a moving merge ref would refuse a good flip (a re-run fixes it).
- Ruling: public-only extras are applied AFTER the flip (they exist only on public repos). `security-policy` is a PRE-flip gate, read through the contents API. Any extra still not `pass` after the apply → print `PUBLIC BUT INCOMPLETE`, exit 1. The repo is never reverted to private — cost if wrong: none; a one-way door is not reopened by a script.
- Ruling: `--step extras` needs `--path <repo-path>` (and `--ref`, default `origin/main`) because `audit.ts` reads the tree through git — cost if wrong: one more flag. The audit reads the local ref as it is; the output says to fetch first. The script never fetches in a checkout it was handed.
- Ruling: the steps of a launch are `rename → remotes → flip → extras`, one per run, state from GETs. `remotes` needs `--from <old-name>` (the name before the rename), because after the rename no GET can say what the old name was — cost if wrong: a typed name.
- Ruling: a transfer's id is carried on the command line (`--id <n>` for `verify` and `remotes`), printed by the `transfer` step. No journal file: a stored file is state that can be stale or missing — cost if wrong: a lost number; it is also inside the snapshot file.
- Ruling: `verify` is re-runnable and read-only; it polls `repositories/<id>`. Pending is exit 3.
- Ruling: open PRs and queued or in-progress runs REFUSE a transfer (the owner decided only forks and budget are warnings) — cost if wrong: the owner closes a PR or waits for a run they would have accepted; there is no override flag.
- Ruling: the transfer's budget warning is `minutesOf(<org>, true, plan).warn` from `lib/plans.ts` (80% of the included minutes used, or no stop-usage budget); an unreadable billing answer is the warning `budget: unknown`, never silence.
- Ruling: the pre-transfer snapshot is `<name>-transfer-<YYYYMMDD-HHMMSS>.json` under `$REPO_CREATE_BACKUPS_DIR` or `~/.claude-backups/`, mode 0600, never overwritten, refused when the directory is inside any git work tree. It holds the raw GET JSON of `repos/<R>` and of every path of `audit.ts`'s prefetch list (extracted to `lib/audit-paths.ts` so the two cannot drift), plus the error text of any that failed. The secrets list is names only (that is what the API returns). Webhook URLs may embed tokens: hence 0600 and outside the tree — cost if wrong: Actions variables, environment secrets, Dependabot secrets and Pages are NOT captured (printed as such).
- Ruling: clone roots come from `$REPO_CREATE_ROOTS_FILE` or `~/.config/repo-create/clone-roots` (one directory per line, `~/` expanded, `#` comments), searched to depth 6, skipping `node_modules` — the same convention as the private-prefix file — cost if wrong: a deeper clone is missed; the output states the depth searched.
- Ruling: the real-gitleaks test is skipped when the binary is absent (the CI runner has none) and `accept-3c.sh` says "NOT RUN" instead of passing it — cost if wrong: the one test that proves the scanner finds a secret reachable only from `refs/pull/*` does not run on a machine without gitleaks.
- Ruling: `RANDOMISH`, the private-prefix list and `shq` move from `audit.ts` into `lib/names.ts`, unchanged, so `launch.ts` can judge "product-named" with the audit's own rule — cost if wrong: a pure move; the 108 audit tests prove it.
- Ruling: `cleanup.ts` decides "this PR's head is this repo" by repo id (`head.repo.id === repo.id`), not by the slug typed — cost if wrong: a PR whose head repo has no id is not evidence, so fewer candidates, never wrong deletes.

## Measured figures (2026-12-01, at 19ad779, in the worktree; commands re-runnable)

| Claim | Measured | Consequence |
|---|---|---|
| Suite size | `bun test tests/` (bun 1.4.5): **446 pass, 0 fail, 15 files**, 113.83 s | Base for the arithmetic below. The loop pays this on every acceptance run. |
| Per-file passes | cleanup 37, archive 15, fleet 15, apply 24, audit 108, secrets 15 | cleanup becomes 40 and fleet 16 in 3c (T1, T2). |
| `audit.ts --all --repo ""` | **exits 0** and prints the fleet report (measured through the fixture's `fleet()`) | The slip is real: `audit.ts:44` tests `slugArg` for truthiness. T1. |
| `cleanup.ts` on a renamed repo | a closed PR with the same head sha whose `head.repo.full_name` is `o/renamed`, slug typed `o/r`: **0 branch candidates, exit 0** | Real: `lib/delete.ts:120` compares `full_name === slug`. T2. |
| gitleaks 8.30.1 exit codes | default: findings **1**, nonexistent path **1** (no report file); with `--exit-code 2`: findings **2** (report non-empty), error **1**, clean **0** (report `[]`) | C2. |
| gitleaks and `refs/pull/*` | a secret committed only under `refs/pull/7/head` of a local mirror: found, exit 2, 1 finding; the same mirror without that ref: exit 0 | Measured on a LOCAL mirror with a hand-made ref. That GitHub's `clone --mirror` fetches `refs/pull/*` is U6. |
| Fingerprint shape | `<commit sha>:<file>:<rule id>:<line>` | The `--rotated` argument. |
| Fake `gh` | writes are logged only as `api -X <M> <path>` (`tests/fixture.ts:97-100`); any other non-GET shape exits 9; unrouted GETs exit 1 with no stderr (`:144`); `repo clone` ignores `--mirror` (`:93`); a write changes state only when `<key>.after.json` exists | T3 adds what 3c needs; today it cannot model async, a redirect, an HTTP 404 for an unrouted path, or a mirror. (Read from the code, not run.) |
| `gh` | 2.106.0 | |
| Code anchors | `audit.ts:44` (the slip), `audit.ts:111-118` (prefetch list), `audit.ts:90` (`shq`), `audit.ts:150-158` (private prefixes), `audit.ts:230` (`RANDOMISH`), `lib/delete.ts:120` (`own`), `lib/write.ts` (24 lines), `tests/fixture.ts` (311 lines), `skills/repo-create/SKILL.md:100`, `:123` | Figures expire when T1, T2, T4 or T10 land; re-measure by name, not by line. |

What these figures cannot see: how GitHub answers a transfer, a rename, a visibility PATCH or a `--mirror` clone.

## Unverified (claims by the council seats, nothing run against GitHub)

Each is modelled in the fake `gh`, and each is a question for the T14 rehearsal. The fake is changed there if reality differs.

- **U1.** `POST repos/{o}/{r}/transfer` answers `202` and completes later. **U2.** How long it takes, and what `GET repositories/<id>` says in between.
- **U3.** After a rename or a transfer, the old slug redirects to the repo (GETs and git remotes). **U8.** The old name can be claimed by someone else afterwards (the takeover `verify` fails on).
- **U4.** What survives a transfer: Actions secrets, environments and their policies, deploy keys, webhooks, Pages, Actions variables, branch protection, Dependabot settings, issues, PRs, stars. Snapshot-versus-live is the evidence.
- **U5.** `PATCH repos/{slug}` with `visibility=public` is accepted (versus `private=false`), and what a 422 says when the org forbids public repos.
- **U6.** `gh repo clone <slug> <dir> -- --mirror` brings `refs/pull/*`. **U7.** `GET user/memberships/orgs/<org>` with `state: active` is enough to be allowed to receive a transfer.
- **U9.** What a flip does to existing forks.

## Review focus (each pinned to a test)

1. **A step given an old name after a rename** (GitHub redirects it): every step refuses a slug that is not the current `full_name` (launch test 3; T4 `slugGuard`).
2. **A secret reachable only from a pull ref or a tag**, on no branch: the scan covers every ref (T6 real-gitleaks test; launch test 15).
3. **A scanner that cannot run, or whose exit lies**: missing, 126, exit 1 with no report, exit 0 with a garbled report, exit 2 with an empty report: all refuse (T6 tests K3–K7).
4. **A transfer that is accepted but not done, or an old name re-taken by another repo**: exit 3 and exit 1 (transfer tests 15, 20).
5. **The tip moves between the scan and the PATCH, or an extra fails after the flip** (launch tests 18, 22).

## Tasks

### T0 — Acceptance script (committed first; the loop never edits it)

**Files:** `tests/accept-3c.sh` (already written with this plan; shebang, SPDX, Copyright, shape of `accept-3b.sh`).

It exits 0 only when: step 1 the fixture, repoid and clones test files pass (≥ 8, 7, 8); step 2 `leaks.test.ts` ≥ 8 and, when `gitleaks` is installed, the real-gitleaks test passes (else it prints `NOT RUN`); step 3 `launch.test.ts` ≥ 26; step 4 `audit-paths.test.ts` ≥ 3 and `transfer.test.ts` ≥ 25; step 5 `cleanup.test.ts` ≥ 40 and `fleet.test.ts` ≥ 16; step 6 the CLI surface (`launch.ts` and `transfer.ts` with no args or a bad `--step` exit 2; `audit.ts --all --json` exit 2; `audit.ts --all --repo ""` exit 2); step 7 no gh repo write verb in the new sources (each file must exist, or the grep would pass on nothing) and `apply.ts` / `lib/apply.ts` byte-identical to 19ad779; step 8 the full suite `0 fail`; step 9 `render-docs --check`.

- [x] Written. **Red run on the unchanged tree (executed 2026-12-01, exit 1):** `FAIL step 1: fixture.test.ts`, because bun matched no test file for `tests/fixture.test.ts`. That is the reason it must fail: the new files do not exist yet.
- [x] `check_counts` falsified in a subshell (executed): `8 pass / 0 fail` accepted at min 8; `7 pass`, `8 pass / 1 fail` and empty input rejected.
- [ ] Commit it alone. Record its sha as the loop's verifier base.
- [ ] After T1, run `bun skills/repo-create/scripts/audit.ts --all --repo ""` and `--all --json`: both must exit 2 (step 6 depends on it).

### T1 — `audit.ts --all` rejects an empty `--repo`; the `SKILL.md:100` wording

**Files:** modify `skills/repo-create/scripts/audit.ts:44` (and the flag loop beside it); test `tests/fleet.test.ts`; `skills/repo-create/SKILL.md:100`.

- [ ] Test (fleet.test.ts, +1 → 16): `fleet(…, [], ["--repo", ""])` exits 2 with the usage text and prints no fleet report. It exits 0 today (measured).
- [ ] Code: track that `--repo` was given (a boolean set where `slugArg` is read, as `refGiven` is for `--ref`) and test that boolean at `audit.ts:44`, not the string's truthiness. One flag, no other change.
- [ ] Falsify: restore the truthiness test; the new test must fail with exit 0 (prediction: `expected 2, received 0`).
- [ ] `SKILL.md:100`: **OPEN, the controller names the defect before this step.** The paragraph is the "Unknown is never a candidate…" block. Until a defect is named, leave the line unchanged and report that. Do not guess a rewording.
- [ ] Commit.

### T2 — `cleanup.ts` judges a PR by repo id; the `writeGroup` test gaps

**Files:** modify `tests/fixture.ts` (`REPO` gains `id: 1, full_name: "o/r"`), `skills/repo-create/scripts/lib/delete.ts` (`Input`, `candidates`), `skills/repo-create/scripts/cleanup.ts`; tests `tests/cleanup.test.ts`.

**Interfaces.** Produces: `Input.repoId: number` (replaces the use of `slug` inside `own`); `cleanup.ts` passes `repo.data.id`. Consumes: nothing new. `candidates(i)`'s other behaviour is unchanged.

- [ ] Test "CLI: a renamed repo still gets its branch candidates": the PR's `head.repo` is `{ id: 1, full_name: "o/renamed" }`, slug typed `o/r`, `GET repos/o/r` answers id 1 → `branch:feat/x` is a candidate (+1). Today: no candidate (measured).
- [ ] Update the `pr()` helper (`tests/cleanup.test.ts:29`) to give `head.repo.id = 1`, and the fork test (`:403`) `id: 2`; the 37 existing tests must still pass.
- [ ] Code: `own = (p) => p.head?.repo?.id === i.repoId`, with `repoId` a finite integer or nothing is `own`.
- [ ] Test "CLI: a read-back that is not `gone` stops the later kinds": an artifact DELETE exits 0, its `__after` still lists it, a later-kind key (`env:Preview`) was named too → `FAILED: still present`, `| env:Preview | not attempted |`, nothing of the later kind in `writes.log`, exit 1 (+1). It may already pass: say so, then falsify by removing the `if (!r.bad) continue` guard at `cleanup.ts:100`.
- [ ] Test "CLI: a failed write prints FAILED exactly once": a DELETE exits 1 → `out.match(/FAILED/g).length === 1` (+1).
- [ ] Falsify the id rule: compare `full_name === slug` again; the renamed-repo test must fail (the side that carries dirty data is the PR's `head.repo`).
- [ ] Count: `cleanup.test.ts` 37 + 3 = 40. Commit.

### T3 — The fake `gh`: what 3c needs, with self-tests

**Files:** modify `tests/fixture.ts`; create `tests/fixture.test.ts`.

The fake today cannot model: a GET that answers differently each time (async), a repo answered by id, a repo that moved, a mirror clone, a scanner. Add (names are contracts for T6–T12):
- **Routes:** `repositories/*` → key `byid` (default `{ ...REPO }`); `user/memberships/orgs/*` → `membership`; `repos/o/r/actions/runs*` → `runs`; `repos/o/r/transfer` → `transfer`; `repos/<owner ≠ o>/<name>` → `dest` (default `{ __err: "gh: Not Found (HTTP 404)" }`); `REPO` also gains `forks_count: 0` and `permissions: { admin: true }`.
- **Sequenced GETs:** `<key>__seq: [body, …]`: the nth GET of the key answers the nth body; the last repeats. The counter is per fixture session.
- **Aliases:** a write to `repos/o/r` that has `repo__after` also applies `byid__after` when present, so "the old slug serves the new body" and "the id shows the new state" move together; `alias: { "o/prod": "r" }` makes `repos/o/prod…` answer as `repos/o/r…` (the new name after a rename).
- **Mirror:** `gh repo clone o/<n> <dir> -- --mirror` makes a bare mirror of `$GH_DIR/../<n>` (all refs).
- **Scanner:** `fakeGitleaks(bin, { exit, report, before? })` writes an executable `gitleaks` that runs the optional `before` shell snippet, writes `report` to the `--report-path` file, and exits `exit`; omitted = no binary on the fixture PATH.
- **Sessions:** `harness().session(script, gh, opts)` returns `{ dir, run(args): Result }`: several runs share the fixture directory, its logs, its sequence counters and its `TMPDIR`. `opts` carry `source` (a real git repo at `<dir>/<name>` with the commits to scan), `roots` (writes the roots file and sets `REPO_CREATE_ROOTS_FILE`), `backups` (sets `REPO_CREATE_BACKUPS_DIR`), `localRepo` (a fixture work tree whose path replaces the argument `@REPO@`, for `--path`). `launchRun` and `transferRun` are `session` shortcuts for one run.

**Tests (`tests/fixture.test.ts`, 8):**
- [ ] F1 sequence: three GETs of a `__seq` key answer body 1, body 2, then body 2 again.
- [ ] F2 a second session starts its sequence at 1.
- [ ] F3 two `run`s in one session append to the same `writes.log`.
- [ ] F4 after a write to `repos/o/r` with `repo__after` and `byid__after`: `repos/o/r`, `repos/o/prod` (alias) and `repositories/1` all answer the new body.
- [ ] F5 a write with no `__after` exits 0 and changes nothing (and is in `writes.log`): the model of "a PATCH that exits 0 and does nothing".
- [ ] F6 `fakeGitleaks` exits 0, 2, 1 and 126 as told, writes the given report, and is absent from PATH when not installed.
- [ ] F7 `repo clone … -- --mirror` gives a bare repo that has a `refs/pull/7/head` the source had.
- [ ] F8 negative control: `gh repo rename x y` is in `calls.log`, is NOT in `writes.log`, and exits 9.
- [ ] Run the whole suite: the 446 must still pass (the `REPO` additions touch every file). Commit.

### T4 — `lib/repoid.ts` and `lib/names.ts`

**Files:** create `lib/repoid.ts`, `lib/names.ts`, `tests/repoid.test.ts`; modify `audit.ts` (import `RANDOMISH`, the prefix list and `shq` from `lib/names.ts`; delete the local copies).

**Produces (consumed by T7–T12):**
```
byId(id: number): GhRes                                   // ghGet(`repositories/${id}`)
slugGuard(arg: string, data: any): string                 // "" when data.full_name equals arg ignoring case, else why (names the current slug)
type Seen = "same" | "gone" | "other" | "unknown"
oldSlug(slug: string, id: number): Seen                   // GET repos/<slug>: same id / 404 / a DIFFERENT id (takeover) / unreadable
apiWrite(argv: string[]): { ok: boolean; err: string }    // spawnSync("gh", argv); err = first stderr line, verbatim
type Back = { verdict: "done" | "not yet" | "unknown"; ev: string }
readBack(id: number, want: (d: any) => boolean): Back    // done = want(data); "not yet" = readable but not wanted; unknown = the GET failed, ev = its reason
// lib/names.ts: export const RANDOMISH: RegExp; PREFIX_WORDS: string[]; PREFIX: RegExp; shq(s: string): string   (moved verbatim from audit.ts:230, :150-158, :90)
```

**Tests (`tests/repoid.test.ts`, 7):**
- [ ] R1 `slugGuard("O/R", {full_name:"o/r"})` is `""`; `("o/old", {full_name:"o/prod"})` names `o/prod`; missing `full_name` is non-empty.
- [ ] R2 `oldSlug` answers `gone` on a 404, `same` on the same id, `other` on a different id, `unknown` on a 500.
- [ ] R3 `readBack` answers `done`, `not yet` and `unknown` (verbatim reason) for the three fake answers.
- [ ] R4 `apiWrite` returns ok on exit 0 and the `HTTP 422` line verbatim on exit 1.
- [ ] R5 `byId(1)` calls `api repositories/1` (never `repos/…`) in `calls.log`.
- [ ] R6 `RANDOMISH` accepts `amber-falcon-123` and rejects `acme`; R7 `PREFIX` built from the fixture's prefixes file matches `acme_x` and not `other`.
- [ ] Falsify `slugGuard`: make the compare case-sensitive; R1 must fail. Falsify `oldSlug`: treat any 200 as `same`; R2's `other` case must fail.
- [ ] Full suite (audit's 108 must stay 108). Commit.

### T5 — `lib/clones.ts` (print-only remote commands)

**Files:** create `lib/clones.ts`, `tests/clones.test.ts`.

**Produces (consumed by T7 and T12):**
```
configuredRoots(): string[]                                   // $REPO_CREATE_ROOTS_FILE ?? ~/.config/repo-create/clone-roots; "~/" expanded; # comments and blanks skipped; no file = []
findClones(roots: string[]): { gitDirs: string[]; searched: string[]; unreadable: string[] }   // depth 6, skips node_modules; gitDirs are absolute --git-common-dir values, deduped
remoteCommands(gitDirs: string[], oldSlug: string, newSlug: string): { lines: string[] }       // exact old-URL matches only
remotesReport(oldSlug: string, newSlug: string): string      // the text launch.ts and transfer.ts print: lines, roots searched, depth, "other machines: not checked"
```
A command line is `git --git-dir=<shq gitDir> remote set-url [--push] <remote> <new url>`. The exact old forms matched are `https://github.com/<old>`, `https://github.com/<old>.git`, the scp-style SSH form (user `git`, host `github.com`, then a colon and `<old>`) with and without `.git`, and the `ssh://` form (`ssh://` + user `git` + `@github.com/<old>.git`); the new URL keeps the form. Case is exact. A `pushurl` match gets `--push`. Nothing here runs `git remote set-url`, `git fetch` or any write.

**Tests (`tests/clones.test.ts`, 8, real git in temp dirs):**
- [ ] C1 the roots file: `~/` expanded, comments and blanks skipped; no file gives `[]`.
- [ ] C2 a main checkout with a linked worktree gives ONE git dir and ONE command.
- [ ] C3 each of the five URL forms gives the exact expected line.
- [ ] C4 non-matches give nothing: another owner (`p/old`), a prefix decoy (`o/old-extra`), a different case (`o/OLD`), a non-github host.
- [ ] C5 a matching `pushurl` gets `--push`.
- [ ] C6 never writes: for the main checkout, the linked worktree (on another branch, with an uncommitted change) and a separate clone, `HEAD`, `status --porcelain` and the bytes of `.git/config` are identical before and after `remotesReport` ran.
- [ ] C7 the report names every root searched, the depth, an unreadable root, and the sentence `other machines: not checked`; with no roots it says none are configured.
- [ ] C8 a clone inside `node_modules` and one deeper than 6 are not found.
- [ ] Falsify C2: skip the common-dir dedupe; C2 must fail with two commands. Falsify C4's decoy: match by prefix; C4 must fail. Commit. **PR A = T0–T5.**

### T6 — `lib/leaks.ts`

**Files:** create `lib/leaks.ts`, `tests/leaks.test.ts`.

**Produces (consumed by T8):**
```
type Finding = { fp: string; rule: string; file: string; line: number; commit: string }   // never the secret or the match
type Scan = { verdict: "clean" } | { verdict: "findings"; findings: Finding[] } | { verdict: "refused"; why: string }
scanMirror(mirrorDir: string): Scan
checkRotated(findings: Finding[], rotated: string[]): string   // "" only when each finding's fp is named exactly once and every named fp is a finding; else why
```
`scanMirror` runs `gitleaks git <dir> --no-banner --redact --exit-code 2 --report-format json --report-path <tmp file>` and trusts neither the exit alone nor the report alone: exit 0 needs a report that parses to `[]`; exit 2 needs one that parses to a non-empty array; every other outcome (a missing binary, 1, 126, a missing or garbled report, a disagreement) is `refused` with the reason. The report file lives in a fresh temp directory removed afterwards.

**Tests (`tests/leaks.test.ts`, 8 + 1 conditional; fake scanner from T3):**
- [ ] K1 exit 0 with `[]` → `clean`. K2 exit 2 with two findings → their fingerprints, and the object has no secret field (a `SENTINEL` secret in the report appears nowhere in the result).
- [ ] K3 exit 1 and no report → `refused`. K4 exit 126 → `refused`. K5 no binary on PATH → `refused`. K6 exit 0 with a garbled report → `refused`. K7 exit 2 with an empty `[]` report → `refused`.
- [ ] K8 `checkRotated`: an exact cover is `""`; an unknown fingerprint, a duplicate, and an uncovered finding each give a reason naming the fingerprint.
- [ ] K9 `test.skipIf(!Bun.which("gitleaks"))("real gitleaks …")`: a real mirror whose only secret is under `refs/pull/7/head` is `findings` with 1 finding; the same mirror without that ref is `clean`. (Measured by the author with 8.30.1 on a local mirror, 2026-12-01.)
- [ ] Falsify K7: drop the "exit and report must agree" check; K7 must fail. Falsify K3: treat exit 1 as findings; K3 must fail. Commit.

### T7 — `launch.ts`: listing, `rename`, `remotes`

**Files:** create `skills/repo-create/scripts/launch.ts`, `tests/launch.test.ts`.

**CLI contract:**
```
bun launch.ts <owner/name> --name <product>                                  # listing: the state of every step, read-only
bun launch.ts <owner/name> --name <product> --step rename [--confirm <owner/name>]
bun launch.ts <owner/new-name> --name <product> --step remotes --from <old-name>     # print only
bun launch.ts <owner/new-name> --name <product> --step flip [--confirm <owner/new-name>] [--rotated <fp>]...
bun launch.ts <owner/new-name> --name <product> --step extras [--confirm <owner/new-name>] --path <repo-path> [--ref <git-ref>]
```
`--name` must be 1–100 chars of `[A-Za-z0-9._-]`, not `.`, `..` or ending `.git`, not `RANDOMISH`, and not starting with a private folder label (`PREFIX`): exit 2 before any GET. The state read on every run is `GET repos/<slug>` (`id`, `name`, `full_name`, `private`, `default_branch`, `owner`), then `slugGuard`.

**Rename:** refused unless `repo.name` is not yet the product name; if it already is, "already renamed", nothing written, exit 0. Target free: `GET repos/<owner>/<name>` must be missing (a 200 is exit 2). With `--confirm` = the old slug: `apiWrite(["api","-X","PATCH","repos/<slug>","-f","name=<product>"])`, then `readBack(id, d => d.full_name === "<owner>/<product>")`. `done` → exit 0 and the next command (`--step remotes --from <old-name>`); `not yet` → `FAILED`, exit 1; `unknown` → `UNVERIFIED: <reason>`, exit 1; a failed write prints GitHub's reason verbatim, exit 1.

**Remotes:** prints `remotesReport("<owner>/<from>", "<owner>/<name>")`; refused unless the repo's current name is `--name`. Writes nothing, ever.

**Tests (`tests/launch.test.ts`, first 11 of 26):**
- [ ] 1 the listing: `writes.log` empty, every call matches the global regex and more than 5 ran, each step's state printed.
- [ ] 2 usage and name: no `--name`; a `RANDOMISH` name; a name starting with the fixture's private label; a name with `/`; each exit 2 and `calls.log` empty.
- [ ] 3 slug guard: a slug whose GET answers `full_name: o/prod` → exit 2, message names `o/prod`, nothing written.
- [ ] 4 `--confirm` ≠ slug → exit 2, nothing written. 5 target name exists → exit 2, nothing written.
- [ ] 6 rename happy: `writes.log` holds exactly `PATCH repos/o/r` with `name=prod`; the by-id read-back shows `o/prod`; exit 0; the next-step line is printed.
- [ ] 7 PATCH exits 0 but state unchanged → `FAILED`, exit 1. 8 PATCH exits 1 with `HTTP 422` text → the text verbatim, exit 1. 9 already renamed → nothing written, exit 0.
- [ ] 10 remotes prints the exact commands for a real-git fixture (main, worktree, clone, decoy) and the root/depth/"not checked" lines; the other checkouts' `HEAD`, status and config are unchanged. 11 no roots configured → says so, exit 0.
- [ ] Falsify 7: make the read-back trust the PATCH's exit; test 7 must fail. Commit.

### T8 — `launch.ts`: `flip`

**Files:** modify `skills/repo-create/scripts/launch.ts`, `tests/launch.test.ts`.

**Flip gates (all read, none written; a listing without `--confirm` runs them and prints each as pass or "would refuse"):** the repo is private (already public → "already public", exit 0, nothing written); `repo.name === --name` (product-named); a SECURITY.md exists at `SECURITY.md`, `.github/SECURITY.md` or `docs/SECURITY.md` on the default branch (contents API, as the audit's regex; its content is printed "not checked"); the history scan: `gh repo clone <slug> <tmp> -- --mirror`, `scanMirror(tmp)`, the temp directory removed in a `finally`. Findings are listed as `fingerprint | rule | file:line | commit`, never a secret. Not scanned, printed every time: issues, releases, artifacts, the wiki, LFS objects.

**With `--confirm <slug>`:** every gate must pass and `checkRotated(findings, --rotated…)` must be `""` (a clean scan needs no `--rotated`; a `--rotated` given on a clean scan is "unknown fingerprint", refused). Then re-compare the mirror's `refs/heads/*`, `refs/tags/*`, `refs/pull/*/head` against `git -C <mirror> ls-remote origin` (a moved tip is exit 2, nothing written), then `apiWrite(["api","-X","PATCH","repos/<slug>","-f","visibility=public"])` (field name: U5), then `readBack(id, d => d.private === false)`. `done` → exit 0 and "run `--step extras`"; otherwise as rename. The rotation itself (new credentials) is the owner's, outside the script.

**Tests (continuing `launch.test.ts`, +9 → 20 of 26):**
- [ ] 12 not renamed (name ≠ `--name`) → refused. 13 no SECURITY.md → refused. 14 already public → exit 0, nothing written.
- [ ] 15 findings and no `--rotated`: listing shows the fingerprints and no `SENTINEL` secret; `--confirm` run exits 2, `writes.log` empty.
- [ ] 16 `--rotated` validation: an unknown fingerprint, a duplicate and a partial cover each refuse with nothing written; the exact cover proceeds.
- [ ] 17 scanner failure (no binary; exit 126; exit 1 with no report) → exit 2, nothing written, and no `repo-create-launch-*` temp directory is left in the fixture `TMPDIR` (also after a success).
- [ ] 18 the tip moves during the scan (the fake scanner's `before` snippet commits to the source repo) → exit 2, nothing written.
- [ ] 19 happy: `PATCH repos/o/prod` with `visibility=public`, the by-id read-back shows `private: false`, exit 0, "not scanned" listed.
- [ ] 20 PATCH exits 0, state unchanged → `FAILED`, exit 1.
- [ ] Falsify 16: accept a partial cover; it must fail. Falsify 18: skip the ls-remote compare; it must fail (the compare must be fed the moved tip, not the scan's own). Commit.

### T9 — `launch.ts`: `extras`

**Files:** modify `launch.ts`, `tests/launch.test.ts`.

`--step extras` needs the repo public (else exit 2) and `--path`. It runs `bun audit.ts <path> --repo <slug> [--ref] --json` through `process.execPath`, reads the rows `fork-pr-policy`, `secret-scanning`, `private-vuln-reporting`, `security-policy`; without `--confirm` it prints their status and exits 0. With `--confirm <slug>` it runs `bun apply.ts <path> --repo <slug> [--ref] --rows <the failing ones that apply.ts can run>` (never `security-policy`, a by-hand row), reads the audit again, and: all four `pass` → exit 0; else prints `PUBLIC BUT INCOMPLETE: <row: evidence>…` and exits 1. It never writes a visibility, never reverts, and says to fetch the clone first (the audit reads the local ref).

**Tests (+6 → 26 of 26):**
- [ ] 21 extras happy: the fixture's PUT/PATCH for the three rows are in `writes.log` (through `apply.ts`), the second audit passes, exit 0.
- [ ] 22 one extra still failing after the apply → the line `PUBLIC BUT INCOMPLETE`, exit 1, and no `private` or `visibility` write in `writes.log`.
- [ ] 23 on a private repo → exit 2, nothing written.
- [ ] 24 the pin (pure): `blocker`/`oneWay` of `lib/apply.ts` refuse `PATCH {visibility}`, `PATCH {name}`, `PATCH {private}`, `POST repos/o/r/transfer` and `DELETE`.
- [ ] 25 static: no source of `launch.ts`, `transfer.ts` or the new libs contains a `["repo", "rename"|"edit"|"transfer"|"delete"|"create"|"archive"` argv.
- [ ] 26 sweep: each of `rename`, `flip`, `extras` without `--confirm` leaves `writes.log` empty.
- [ ] Count: `launch.test.ts` has 26. Commit. **PR B = T6–T9.**

### T10 — `lib/audit-paths.ts` and `lib/snapshot.ts`

**Files:** create `lib/audit-paths.ts`, `lib/snapshot.ts`, `tests/audit-paths.test.ts`; modify `audit.ts:111-118` to call `prefetchPaths`.

**Produces (consumed by T11):**
```
prefetchPaths(a: { slug: string; defaultBranch: string; ci: boolean; isPublic: boolean; isOrg: boolean; owner: string }): string[]   // exactly what audit.ts passes to prefetch()
backupsDir(): string                                    // $REPO_CREATE_BACKUPS_DIR ?? ~/.claude-backups
takeSnapshot(slug: string, repoJson: any, dir: string): { ok: true; file: string; bytes: number; paths: number } | { ok: false; why: string }
```
`takeSnapshot` refuses before creating anything when `dir`'s nearest existing ancestor is inside a git work tree; writes `<name>-transfer-<YYYYMMDD-HHMMSS>.json` (mode 0600, `wx`: never overwrites) holding `repos/<slug>` and the GET of every `prefetchPaths({ …, ci: false })` path as `{ path: raw JSON | { error: "<first stderr line>" } }`; reads the file back, parses it and checks the repo id before saying ok.

**Tests (`tests/audit-paths.test.ts`, 3):**
- [ ] P1 every path `prefetchPaths` returns for the fixture appears as a GET in the audit's own `calls.log` (the refactor kept the list).
- [ ] P2 `ci: false` includes `rules/branches/<default>` and `ci: true` does not. P3 private includes the usage path, public includes `private-vulnerability-reporting`.
- [ ] Falsify P1: delete one entry from `prefetchPaths`; P1 must fail. Full suite (audit's 108). Commit.

### T11 — `transfer.ts`: pre-checks, listing, `transfer`

**Files:** create `skills/repo-create/scripts/transfer.ts`, `tests/transfer.test.ts`.

**CLI contract:**
```
bun transfer.ts <owner/name> --to <org>                                          # listing: pre-checks, warnings, next step; read-only
bun transfer.ts <owner/name> --to <org> --step transfer [--confirm <owner/name>]
bun transfer.ts <owner/name> --to <org> --step verify --id <n>                   # read-only, re-runnable
bun transfer.ts <owner/name> --to <org> --step remotes --id <n>                  # print only
```
**Pre-checks** (each a GET; refusals are exit 2; an unreadable GET is a refusal): the slug guard; `repo.owner.login` is the slug's owner and differs from `--to`; `permissions.admin === true`; `GET user/memberships/orgs/<org>` has `state: "active"` (U7); `GET repos/<org>/<name>` is missing (a 200 prints GitHub's answer); no open PR (`pulls?state=open&per_page=1`); no queued or in-progress run (`actions/runs?status=queued`, `…in_progress`). **Warnings** (printed, never refusing): `forks_count > 0` (absent = "forks: unknown"), and the budget Ruling. The repo `id` is captured from the first GET and printed on every run.

**`transfer` step with `--confirm <slug>`**, in this order: (1) `takeSnapshot(slug, repoJson, backupsDir())`; a failure is exit 2 and NO POST; (2) `apiWrite(["api","-X","POST","repos/<slug>/transfer","-f","new_owner=<org>"])` — `new_owner` only, no `new_name`; a failure prints GitHub's reason verbatim, exit 1; (3) one `readBack(id, d => d.owner.login.toLowerCase() === "<org>")`: `done` → exit 0; `not yet` → print "accepted, not complete: id <n>; run `--step verify --id <n>`" and **exit 3**; `unknown` → `UNVERIFIED`, exit 1. A repo already in the org (by id) is "already transferred", exit 0, nothing written.

**Tests (`tests/transfer.test.ts`, first 17 of 25):**
- [ ] 1 usage: no `--to`, a bad slug, an unknown `--step`, `verify` without `--id` → exit 2, `calls.log` empty. 2 the listing: `writes.log` empty, reads only, prints the id and every pre-check.
- [ ] 3 not admin → refused. 4 not an active member → refused. 5 `<org>/<name>` exists → refused, GitHub's answer shown. 6 open PR → refused. 7 queued or running run → refused. All with nothing written.
- [ ] 8 forks warn and the listing is not refused; with `--confirm` it proceeds. 9 budget: a warning from `minutesOf`; billing unreadable → `budget: unknown`.
- [ ] 10 `--confirm` ≠ slug → exit 2. 11 the backups directory is not writable → exit 2 and **no POST in `writes.log`** (the snapshot comes first). 12 the backups directory inside a git work tree → refused before anything is created.
- [ ] 13 the snapshot file: mode 0600, outside the tree, contains `repos/<slug>` and every `prefetchPaths` path, records the error text of a 404 path, holds secret NAMES and no `SENTINEL` value, and `stat`s as non-empty.
- [ ] 14 `writes.log` holds exactly one `POST repos/o/r/transfer` whose arguments are `new_owner=org1` and nothing else.
- [ ] 15 the POST succeeds and the by-id answer still shows the old owner → exit 3, the text says "not complete", never "transferred". 16 the by-id answer already shows the org → exit 0. 17 the POST fails with `HTTP 422` text → the text verbatim, exit 1.
- [ ] Falsify 11: move the snapshot after the POST; test 11 must fail (a POST appears). Falsify 15: treat the POST's 0 exit as success; test 15 must fail with exit 0. Commit.

### T12 — `transfer.ts`: `verify` and `remotes`

**Files:** modify `transfer.ts`, `tests/transfer.test.ts`.

`verify --id <n>` (read-only): `byId(n)`: unreadable → exit 1 with the reason verbatim; owner is `--to` → then `oldSlug(slug, n)`: `other` → "TAKEOVER: <slug> now answers a different repository (id <m>); do not trust the old URL anywhere", exit 1 (even though the move itself succeeded); otherwise "verified", exit 0, followed by the by-hand next steps (`audit.ts <path> --repo <org>/<name>`, `apply.ts --propose`, `--rows`; "branch protection is written by its own writer"); owner is neither the old owner nor `--to` → exit 1; owner still the old one → "pending", exit 3. `remotes --id <n>` runs the same verification first (not verified → exit 2, nothing printed), then prints `remotesReport("<slug>", "<byId full_name>")`.

**Tests (+8 → 25 of 25):**
- [ ] 18 verify in one session: pending (exit 3), pending (exit 3), then the sequenced answer shows the org (exit 0): re-runnable, no write in any run.
- [ ] 19 verified while the old slug redirects to the same id → exit 0 and the audit/apply next-step text. 20 the old slug answers a different id → exit 1 and the word TAKEOVER. 21 `repositories/<id>` 404 → exit 1, reason verbatim. 22 the owner is a third party → exit 1.
- [ ] 23 `remotes` before the move is verified → exit 2, no command printed. 24 `remotes` after: the exact old-to-new commands for a real-git fixture.
- [ ] 25 running `--step transfer --confirm` again after success: "already transferred", no second POST.
- [ ] Falsify 20: make `oldSlug` treat any 200 as the same repo; test 20 must fail. Count: `transfer.test.ts` has 25. Commit.

### T13 — Prose and docs

- [ ] `skills/repo-create/SKILL.md`: a "Launch and transfer" section (each step, each gate, the exit codes including 3, `--rotated`, `--from`, `--id`, the "not scanned" list, "apply.ts never flips, renames or transfers"), and the "Naming lifecycle" bullet (`SKILL.md:123`) pointing at `launch.ts` instead of `gh repo rename`, next to the audit's still-printed suggestion (C3). `SKILL.md:100` only if the controller named its defect (T1).
- [ ] `skills/repo-create/POLICY.md`: under §1 "Visibility and names" and "Transfers", one line each pointing at the scripts and the exit-3 meaning; nothing that restates a rule.
- [ ] `README.md`: usage lines and the file map. `docs/app-flow.md`: two journeys (launch, transfer) with their refusal, pending and failure paths, and the `docs/app-flow.md:19` row. `docs/prd.md:43`: the modes row.
- [ ] `docs/implementation-plan.md`: row 3c and mermaid node `P3c` to DONE with the merge shas and the rehearsal result, after T14 and the owner's merge.
- [ ] `bun ~/.claude/scripts/render-docs.ts .` then `--check` (exit 0). `bash tests/accept-3c.sh` exits 0. Commit.

### T14 — Rehearsal on disposable repos (manual; the owner runs or approves each step; not part of the acceptance)

A script that passes its tests has never met GitHub (the rule: an interface is not verified until it meets real data). Before the row is DONE:

- [ ] **Launch**, on a throwaway private repo with a random name: a planted fake secret in history gates the flip until `--rotated`; run `rename`, `remotes` (against a real clone under a configured root), `flip`, `extras`. Record: the exact `PATCH` field that worked (U5), the 422 text of a refused one, whether `clone --mirror` carried `refs/pull/*` (U6), whether the old name redirected (U3).
- [ ] **Transfer**, on a throwaway private repo with an Actions secret, an environment, a deploy key, a webhook and an Actions variable: record the POST's answer (U1), how many `verify` runs it took (U2), what the old slug did (U3, U8), and a table of what survived against the snapshot (U4). A forked or open-PR variant confirms the warnings and refusals read the fields the fake assumes.
- [ ] Update the fake `gh` and the Unverified list where reality differed, in a follow-up commit. Delete both repos (the owner; `delete_repo` scope), confirm the 404.
- [ ] Record the dated results in `docs/implementation-plan.md`. Commit. **PR C = T10–T14.**

## Acordado / En disputa / Recomendación (self-refutation; no seat challenged this plan)

- **Acordado:** `apply.ts` cannot take these doors, by design and by test; read-back by id is the only read-back that survives a redirect; a pending transfer needs its own exit code.
- **En disputa:**
  - C2 changes the owner's exit rule; the owner may prefer to keep {0,1} and accept that an error reads as findings (it then still refuses, as it needs `--rotated` for findings it cannot list).
  - Refusing on open PRs and running runs is stricter than the owner's two warnings.
  - `remotes` needs `--from`: a typed name where a stored one would do, by O1.
  - The scan covers refs, not issues, releases or the wiki.
- **Recomendación:** build as written; escalate C2 and the open-PR refusal to the owner at the PR B and PR C reviews, with the test output as evidence; do not call the plan done before T14.

## Risks

- The fake `gh` models U1–U9; a wrong model means green tests and a script that misreads GitHub. T14 is the only check, and it is manual.
- The suite is 113.83 s and the loop runs it every iteration: ten iterations are about twenty minutes of wall time before any new test.
- Until T1 lands, `accept-3c.sh` step 6's `audit.ts --all --repo ""` is not refused and reaches the real `gh` (read-only GETs of the fleet). Steps 1–5 fail first on an unchanged tree, so it is only reached late.
- The extras step reads a local clone that may be stale; the output says so, and `audit.ts` is the judge.
- The snapshot may hold webhook URLs with embedded tokens: 0600 and outside every tree is the whole protection.

## Arithmetic and expiry (measured at 19ad779; re-measure after each task)

- New test files: fixture 8 + repoid 7 + clones 8 + leaks 8 (+1 conditional) + audit-paths 3 + launch 26 + transfer 25 = **85** (86 with gitleaks), plus 1 in `fleet.test.ts` and 3 in `cleanup.test.ts` = **89** (90).
- Suite: `446 + 89 = 535` without gitleaks, `536` with it. **This is a prediction; report the actual count.** T3's `REPO` change and T4's `audit.ts` import move must leave the 446 passing, which the count alone cannot show: a suite that lost tests still passes, so compare per-file counts (audit 108, cleanup 37→40, fleet 15→16, apply 24, secrets 15, archive 15).
- A figure that depends on code an earlier task touched (every line number above) expires when that task lands.

## Unverified (summary)

- Everything under "Unverified", U1–U9: GitHub's transfer, redirect, survival, visibility and mirror behaviour.
- That the fake's key names cover what `launch.ts` and `transfer.ts` end up reading: the builder reports a GET the fake cannot answer.
- Which defect `SKILL.md:100` carries (C6).
- No seat reviewed this plan after it was written.

## Execution record (2026-12-02)

Merged: PR #17 (7910a8a), PR #18 (a091f50), PR #19 (ad5f81d). 589 pass / 0 fail; `tests/accept-3c.sh` ACCEPTANCE OK; the verifier is unchanged since cb0dbd1. T14 (rehearsal) is OPEN.

Rulings made during execution (each: what — why — cost if wrong):

- gitleaks runs with `--exit-code 2`; exits {0, 2} are accepted, anything else refuses — gitleaks 8.30.1 exits 1 on its own errors, so 1 cannot also mean "findings" — one exit-code mapping.
- The SKILL.md:100 wording item was dropped from T1 — the original defect could not be recovered — a possibly vague paragraph stays.
- T1 and T2 were built in one dispatch — both small parked fixes in PR A — one larger review.
- The review of task N ran while task N+1 was being built; reviewers read only the diff file and `git show <sha>:path`; fix rounds waited for the running builder — about 30 min saved per task — a fix could conflict with N+1's work.
- T8: a failed temp-dir `rm` is swallowed and the flip continues — nothing unsafe — a stray temp dir.
- T9's fix round waited for T10 to commit — a full-suite run during T10's half-written files would mislead — about 10 min.
- The T5, T6 and T10 fixes were accepted without a separate re-review — each test-backed and red before the fix; the T6 security fixes were verified by mutation (no env strip → 1 fail; no `--ignore-gitleaks-allow` → 2 fail) — an unreviewed small diff.
- Parked, not fixed: T2 M1/M2, T3 fixture fidelity, T4 M3/M4, T8 symlink case, T9 slug gate/E4, T6 duplicate fingerprints/dangling, T10 S-tests — all fail closed or are test-only — a test gap ships.
- Three residuals from the final review were applied as an addendum to the same fix wave (0e8197b), verified by mutation instead of a second re-review (no 4xx condition in `afterFailedWrite` → 3 fail; no full_name guard → 1 fail) — an unreviewed diff of about 3 lines plus tests.
- Parked for T14: the `transfer.ts` pending-hint wording, and `verify` exit 3 not telling "never landed" from "still in progress" (U1/U2) — owner confusion on a pending transfer.
- CI finding on PR #17: `command -v` misses with 1 in bash and 127 in dash (Linux `/bin/sh`), so the fixture test asserts any non-zero exit with empty output — an OS-only difference no local tier catches.
