# App Flow: repo-create

> [!NOTE]
> repo-create has no screens: its journeys are commands an owner or an agent runs, and one hook. Procedure and rules: [`SKILL.md`](../skills/repo-create/SKILL.md) and [`POLICY.md`](../skills/repo-create/POLICY.md). Planned modes: design spec §3 ([`docs/superpowers/specs/2026-11-09-repo-create-design.md`](superpowers/specs/2026-11-09-repo-create-design.md)).

## Journeys

| Journey | Entry | Status |
|---|---|---|
| Before creating a repo | `bun audit.ts --owner <login>`, then `gh repo create` by hand | DONE |
| Audit an existing repo | `bun audit.ts <repo-path>`; apply printed fixes by hand; run again | DONE |
| Hook reminder | an agent's Bash command that changes repository settings | DONE |
| New repo: interview, scan, create, starter files, proposal, apply | `/repo-create` (`SKILL.md` "New repo journey") | scripts DONE; prose IN PROGRESS; rehearsal OPEN |
| Existing repo: proposal, apply | `/repo-create --audit <path>` (`SKILL.md` "Existing repo journey") | scripts DONE; prose IN PROGRESS; rehearsal OPEN |
| Fleet report | `bun audit.ts --all [--owner <login>]` | DONE (plan 3a) |
| Secret inventory | `bun secrets.ts <owner/name>` or `--all` | DONE (plan 3a) |
| Cleanup | `bun cleanup.ts <owner/name>`, then `--delete` / `--delete-all` | IN PROGRESS (plan 3b) |
| Archive | `bun archive.ts <owner/name> --step <step>`, then `--confirm` | IN PROGRESS (plan 3b) |
| Launch | `bun launch.ts <owner/name> --name <product>`, then `--step rename`, `remotes`, `flip`, `extras` | IN PROGRESS (plan 3c; rehearsal OPEN) |
| Transfer | `bun transfer.ts <owner/name> --to <org>`, then `--step transfer`, `verify`, `remotes` | IN PROGRESS (plan 3c; rehearsal OPEN) |

## Before creating a repo (`--owner`)

1. The owner or agent runs `bun ~/.claude/skills/repo-create/scripts/audit.ts --owner <login>`.
2. The report names the owner type, the plan (read, or inferred from a private repo's protection), the repo counts, what a new private and a new public repo get, this month's Actions minutes, and a random development name.
3. Nothing is created. The report suggests `gh repo create <login>/<random-name> --private`, the audit to run after the first push, and the rename at launch. On a plan whose private repos get no protection, it suggests creating the repo under the Team org instead.

```mermaid
sequenceDiagram
  actor U as Owner or agent
  participant A as audit.ts --owner
  participant G as gh
  participant GH as GitHub
  U->>A: --owner <login>
  A->>G: api users/<login>
  G->>GH: GET
  GH-->>A: type User or Organization
  A->>G: api orgs/<login> or api user
  A->>G: repo list <login> --limit 1000
  opt plan field not readable
    A->>G: api repos/<login>/<private repo>/branches/<b>/protection
  end
  opt plan known
    A->>G: api .../settings/billing/usage (and budgets, org only)
  end
  A-->>U: plan, counts, capability table, minutes, suggested commands
  Note over U: gh repo create runs by hand, after reading
```

## Audit an existing repo

1. `bun audit.ts <repo-path> [--ref <git-ref>] [--repo <owner/name>] [--strict]`.
2. The tree is read at the ref (default `origin/main`) with `git show`, never the working tree.
3. The slug comes from `--repo` or the `origin` URL; repository, protection and settings are read with `gh api` GETs.
4. The 24 checks run; each row is `pass`, **FAIL**, **blocked** or `n.a.` with its evidence.
5. Fixes print under "Hardening — suggested, NOT applied". The owner reads and runs them by hand, then audits again.

```mermaid
sequenceDiagram
  actor U as Owner or agent
  participant A as audit.ts
  participant Git as git (local clone)
  participant G as gh api
  U->>A: <repo-path> [--ref] [--repo] [--strict]
  A->>Git: ls-tree -r <ref>
  alt ref unreadable
    A-->>U: error, exit 2
  end
  A->>Git: show <ref>:.github/workflows/*
  A->>Git: remote get-url origin (unless --repo)
  A->>G: GET repos/<slug>
  A->>G: prefetch settings GETs in parallel
  A->>G: GET branches/<default>/protection
  A->>Git: log -n 200, local pre-commit hook
  A-->>U: table, counts, Hardening commands
  A-->>U: exit 0, or 1 with --strict and a FAIL
```

## New repo (`/repo-create`)

The agent follows `SKILL.md` "New repo journey"; every question is an `AskUserQuestion`, and nothing is written to GitHub before the owner answers.

1. `audit.ts --owner <login>` (and `<org>`): plan, counts, minutes, a random development name. A plan it cannot read is asked.
2. Interview: owner and plan; then visibility, existing code, purpose signals; then name and licence (`none`, or `full` with `mit` or `all-rights-reserved`). The product name, when a random name is used, is kept where the owner says; the skill stores nothing.
3. Existing code: `scan.ts <path>`; the claude-security scan is offered with its cost and runs only on yes; a path with history runs `gitleaks git <path> --redact` before any push.
4. Public is confirmed on its own question. `gh repo create <owner>/<name> --private|--public [--source <path> --remote origin --push]`, read back with `gh repo view <owner>/<name> --json name,visibility,owner`.
5. `starter.ts` (absent files only), `local-setup.ts` (gitleaks line, repo-local noreply email, Synology exclusions printed). The personal-data rule (ci-flow POLICY §1) and the owner's denylist are pointed to, not restated. Commit, push, verify by sha; the owner proves the hook with one blocked fake-secret commit.
6. `apply.ts <path> --propose` → one approval question (apply all / choose rows / apply none) → `apply.ts <path> --rows <ids>` → read-back table and skip line, verbatim.
7. A repo with CI: ci-flow takes over, with the scan's Dependabot ecosystems; protection belongs to the repository's own protect script.

```mermaid
sequenceDiagram
  actor O as Owner
  participant Ag as Agent
  participant S as scripts
  participant GH as GitHub
  Ag->>S: audit.ts --owner <login>
  Ag->>O: interview (AskUserQuestion batches)
  opt existing code
    Ag->>S: scan.ts, gitleaks git (history)
  end
  Ag->>O: confirm visibility (public: its own question)
  Ag->>GH: gh repo create, then gh repo view (read-back)
  Ag->>S: starter.ts, local-setup.ts, commit, push
  Ag->>S: apply.ts --propose
  Ag->>O: approve rows
  Ag->>S: apply.ts --rows <ids>
  S->>GH: approved writes, then the audit again (GETs)
  S-->>O: read-back table, skip line
```

## Fleet report (`audit.ts --all`)

1. The owner runs `audit.ts --all [--owner <login>]`. Without `--owner` it uses the login of the signed-in `gh` user.
2. It lists the owner's repos, makes a temporary clone of each, runs the audit on it and reads cache and artifacts through GETs, and LFS use from the clone's root `.gitattributes`. The clones are deleted at the end.
3. It prints one table, the owner-level rows once, this month's minutes, and the stale repos (no push in 6 months).
4. To fix a repo, the owner follows the existing repo journey on that repo: `audit.ts <clone>`, `apply.ts --propose`, approval, `apply.ts --rows`.

Nothing is written to GitHub. Failure paths: an unreadable answer puts `FAIL: <first line of the error>` in that cell; a repo whose clone or audit fails still has its row; an archived repo shows `archived` in the drift cell; a list cut at 1,000 repos says so; a bad login or an unreadable owner is exit 2.

## Secret inventory (`secrets.ts`)

1. The owner runs `secrets.ts <owner/name>` for one repo, or `secrets.ts --all [--owner <login>]` for the fleet.
2. It lists secret names for the repo, each environment, Dependabot and the organization, with the last-updated date. It reads the default branch's workflow files and `dependabot.yml` and marks each name used, unused or unknown.
3. A name older than 365 days gets a "rotate?" mark. Rotation and any deletion stay with the owner.

No value is read or printed. Failure paths: an unreadable list or date shows `FAIL:` in its place; unreadable workflows make every used/unused unknown; a dynamic reference makes the names unknown, never unused; a bad slug, an unreadable owner or an unreadable repo is exit 2. Codespaces secrets are not listed.

## Cleanup (`cleanup.ts`)

1. The owner runs `cleanup.ts <owner/name>`. It reads branches, pull requests, caches, artifacts, environments, deploy keys, secret names and the default branch's workflows, fresh, and prints a table of candidates (`<kind>:<id>`, why, evidence), a count per kind, and a "Listed, never candidates" table (`review` and `unknown`). Nothing is written.
2. The owner reads the listing and names targets: `--delete <key> [--delete <key>]...` with keys exactly as printed, or `--delete-all <kind>=<N>` with N equal to the count printed.
3. The script recomputes the candidates, refuses the whole run if any named key is not a current candidate, N differs, or the source of that kind could not be read (exit 2, nothing written). It builds every DELETE command first; a malformed key or id is also exit 2.
4. It deletes in the order branch, cache, artifact, secret, env, key, reads each kind back in full, and prints `| <key> | gone |`, `FAILED: still present` or `UNVERIFIED: <first stderr line>` per key.
5. The first failed write, or any read-back that is not `gone`, stops the run: every remaining named key prints `not attempted`, exit 1. Otherwise exit 0.

```mermaid
sequenceDiagram
  actor O as Owner
  participant C as cleanup.ts
  participant GH as GitHub
  O->>C: cleanup.ts owner/name
  C->>GH: GETs, fully paged
  C-->>O: candidates, review/unknown rows, counts
  O->>C: --delete keys or --delete-all kind=N
  C->>GH: GETs again, candidates recomputed
  alt a key is not a candidate, N differs, a source is unreadable, or a key is malformed
    C-->>O: refused, nothing written, exit 2
  else
    C->>GH: DELETE in order, then GET read-back per kind
    C-->>O: gone, FAILED or UNVERIFIED per key, the rest not attempted
  end
```

Unknown is never a candidate: an unreadable read shows as `FAIL:` or `unknown`. When a whole list cannot be read, every delete of the kinds that depend on it is refused: branches, caches, artifacts, environments, deploy keys and secrets for their own kind; pull requests are a source for branch and cache; workflows are a source for env and secret. A single branch's date or a single environment's deployment that cannot be read makes only that item `unknown`. An unreadable organization-secrets list blocks nothing and prints a `FAIL` line; org secrets are named in a note. An environment with a deployment in the last 6 months is `review`; a branch with no PR and no commit in 6 months is `review`. Deleting an environment also deletes its secrets and protection rules (the listing says so). Deploy-key candidates (D6) are shipped but unverified on live data: there were no deploy keys on 2026-11-30.

## Archive (`archive.ts`)

1. The owner runs `archive.ts <owner/name> --step keys`. Without `--confirm` it lists what the step would do, and names any earlier step that is not yet empty. Nothing is written.
2. The owner runs the same command with `--confirm <owner/name>`, which must equal the slug byte for byte. The step deletes its items (deploy keys, then secrets regardless of use, then environments, then webhooks), or disables Actions, or archives the repo, and reads the collection back.
3. The owner repeats for `secrets`, `envs`, `hooks`, `actions`, `archive`, in that order. Each `--step` is its own run.

Refusal and failure paths: a `--confirm` that is not the slug, an earlier step's collection non-empty or unreadable, an unreadable collection, a webhook with a non-numeric id (that step and later ones refuse), a malformed key: exit 2, nothing written. The first failed write stops the run and the remaining items print `not attempted`; a read-back that is not `gone` is exit 1 (the read-back comes after all writes, so nothing is `not attempted` then). Organization objects are never touched; the secret values live in 1Password.

## Launch (`launch.ts`)

1. The owner runs `launch.ts <owner/name> --name <product>`: the state of every step, read from GitHub, nothing written. The product name is typed on every run; nothing stores it.
2. `--step rename`, then the same with `--confirm <owner/name>` (the OLD slug). It renames by `PATCH`, reads the repo back by id and prints the next command.
3. `--step remotes --from <old-name>` on the new slug prints `git remote set-url` commands for clones found under the configured roots, the roots and depth searched, and "other machines: not checked". It writes nothing and touches no checkout. The owner runs the commands.
4. `--step flip`: the gates run and are printed (private, named as the product, a `SECURITY.md`, a gitleaks scan of a mirror clone of every ref, every finding named by `--rotated <fingerprint>`, refs unchanged). Only with `--confirm <owner/product>` and all gates passing does it `PATCH visibility=public`, then read it back by id. This is a one-way door.
5. `--step extras --path <repo-path>` lists the public-only settings; with `--confirm` it runs the failing ones through `apply.ts --rows`, then audits again. All four reading `pass` is exit 0.

```mermaid
sequenceDiagram
  actor O as Owner
  participant L as launch.ts
  participant GH as GitHub
  O->>L: --step flip (no --confirm)
  L->>GH: GETs, mirror clone, gitleaks
  L-->>O: each gate pass or would refuse, findings with fingerprints
  O->>L: --step flip --rotated fp --confirm slug
  L->>GH: scan again, ls-remote refs
  alt a gate fails or refs moved
    L-->>O: refused, nothing written, exit 2
  else
    L->>GH: PATCH visibility=public, GET by id
    L-->>O: public read back, exit 0 (FAILED or UNVERIFIED, exit 1)
  end
```

Refusal and failure paths: a `--confirm` that is not the slug, a slug that is not the repo's current name, a development-style `--name`, a product name already taken, a missing or failing gate, a scan that did not complete (no gitleaks, a timeout, a clone failure), a ref that moved since the scan: exit 2, nothing written. A Ctrl-C (SIGINT) during the mirror clone can leave the private mirror in `$TMPDIR` (`repo-create-launch-*`); delete it by hand. A PATCH that fails is read back by id too (public = success plus the error; not yet with an `HTTP 4xx` = `FAILED`; a 5xx, a timeout or an unreadable read-back = `UNVERIFIED`, re-run the flip listing), and one that exits 0 but does not read back is `FAILED` or `UNVERIFIED`, exit 1. After the flip, a public-only setting still not `pass` is `PUBLIC BUT INCOMPLETE`, exit 1; the repo stays public and the owner fixes it by hand. Not scanned: issues, releases, artifacts, the wiki, LFS objects. Unverified on real GitHub until the T14 rehearsal: that `clone --mirror` brings `refs/pull/*` (U6), the `visibility` field and a 422's text (U5), the old name's redirect (U3), the effect on forks (U9).

## Transfer (`transfer.ts`)

1. The owner runs `transfer.ts <owner/name> --to <org>`: the pre-checks (owner, admin, active org member, name free in the org, no open pull request, no queued or running workflow) and the warnings (forks, the org's Actions budget). Nothing is written, and the exit is 0 even where a check would refuse.
2. `--step transfer --confirm <owner/name>`: a snapshot of the settings is saved first (mode 0600, outside any git work tree), then the transfer is requested and the repo is read back by id. Printed: the repository id.
3. Read back as in the org: exit 0. Not yet: exit 3, pending. The owner re-runs `--step verify --id <n>` until it exits 0; it reads once per run and writes nothing.
4. `--step remotes --id <n>` verifies first, then prints the `git remote set-url` commands (never run). Re-applying what the org changes stays by hand: `audit.ts --repo <org/name>`, `apply.ts --propose`, the approved rows.

```mermaid
sequenceDiagram
  actor O as Owner
  participant T as transfer.ts
  participant GH as GitHub
  O->>T: --step transfer --confirm slug
  T->>GH: GET pre-checks
  alt a pre-check fails or the snapshot fails
    T-->>O: refused, nothing written, exit 2
  else
    T->>GH: POST transfer, GET by id
    T-->>O: in the org, exit 0 (or accepted, id n, exit 3)
  end
  O->>T: --step verify --id n
  T->>GH: GET repositories/n, GET old slug
  T-->>O: verified 0, pending 3, failed or takeover 1
```

Refusal, pending and failure paths: a `--confirm` that is not the slug, a failing pre-check, an unreadable one, a failed snapshot: exit 2, nothing written. A POST that fails is read back by id too: in the org = success plus GitHub's error (exit 0); not yet and no `HTTP 4xx`, or unreadable = `UNVERIFIED`, exit 1 (run `verify`, do not POST again); not yet and an `HTTP 4xx` = `FAILED`, exit 1. A read-back that cannot be read: `UNVERIFIED`, exit 1. Pending (exit 3) is neither success nor failure. `verify` exits 1 when the id is unreadable, owned by a third party, or when the old slug now answers a different repository (`TAKEOVER`), or cannot be read; `remotes` then prints nothing and exits 2. Unverified on real GitHub until the T14 rehearsal: the 202 and its delay (U1, U2), what survives (U4), membership enough to transfer (U7), the takeover (U8).

## Existing repo (`/repo-create --audit <path>`)

1. No interview. `--audit` is how the owner asks for this journey, not an `audit.ts` flag.
2. `apply.ts <path> --propose`; the table is shown verbatim.
3. One approval question; `apply.ts <path> --rows <ids>`; the read-back table and the skip line are shown verbatim.
4. On request, the scan step of the new-repo journey (`scan.ts`, the offered security scan).

## Hook reminder

1. An agent is about to run a Bash command.
2. If the command, segment by segment, is `gh repo create|edit|rename|delete|archive|unarchive|transfer|deploy-key add`, `gh secret set` or a `gh api` write whose path is not graphql, branch protection or rulesets (those are ci-flow's), the hook adds one line of context: load repo-create, follow POLICY, run `--owner` before creating, audit after a change.
3. It fires once per session per repository root, and never blocks.

Which commands fire:

```mermaid
flowchart TD
  A["PreToolUse payload"] --> B{{"has gh?"}}
  B -- no --> Z["silent, exit 0"]
  B -- yes --> C{{"Bash?"}}
  C -- no --> Z
  C -- yes --> D["split on &amp;&amp; || ; |, take each segment in turn"]
  D --> F{{"gh repo verb? ¹"}}
  F -- yes --> H(["fires: marker step"])
  F -- no --> G{{"gh api write? ²"}}
  G -- no --> N["next segment; none left: silent"]
  G -- yes --> P{{"ci-flow path? ³"}}
  P -- "yes (ci-flow's)" --> N
  P -- no --> H
```

¹ `gh repo create`, `edit`, `rename`, `delete`, `archive`, `unarchive`, `transfer` or `deploy-key add`, or `gh secret set`; an unquoted `echo`/`printf` segment only prints. ² `-X`/`--method` PUT, POST, PATCH or DELETE; or `-f`, `-F`, `--field`, `--raw-field`, `--input`, unless the segment is an unambiguous `-X GET`; attached forms (`-XPATCH`, `--method=PATCH`, `-fa=b`, `--field=a=b`) and a field flag as the first argument count. ³ The path argument (a quoted value with spaces is one word, so it cannot pose as the path) is `graphql`, `branches/*/protection` or `rulesets`.

Handoff: the first segment that fires stops the scan and passes its action name to the marker step below. A segment that is ci-flow's does not stop the scan, so a later segment can still fire; when no segment is left, the hook exits silently.

Once per session per repository, and what is printed:

```mermaid
flowchart TD
  H(["a segment fired"]) --> J["find repo root ⁴"]
  J --> K{{"marker dir safe? ⁴"}}
  K -- "no: every time" --> M["print reminder ⁵"]
  K -- yes --> L{{"marker exists?"}}
  L -- yes --> Z["silent, exit 0"]
  L -- no --> N["create marker"] --> M
  M --> X["exit 0"]
```

⁴ The root is the `cd` target at the start of the command, else the session's cwd, then `git rev-parse --show-toplevel`. "Safe" means the marker directory and its session subdirectory are real directories owned by this user, not symlinks. ⁵ One `additionalContext` line naming the action and the root, pointing at POLICY.md, `audit.ts --owner` before a create and `audit.ts <root>` after a change.

## Error and empty paths

| Situation | What happens |
|---|---|
| No arguments, an unknown extra argument, or a flag without its value | usage on stderr, exit 2 |
| `--ref` not readable in the clone | `cannot read <ref> in <path>`, exit 2 |
| `--repo` not `owner/name` | `--repo must be owner/name`, exit 2 |
| `origin` is not a github.com URL and no `--repo` | every repository check is FAIL "no GitHub slug" (unknown = FAIL); the two local checks still run |
| `gh` fails TLS in a sandbox | rows FAIL as unknown; re-run the one command outside the sandbox |
| Plan not readable | inferred from the protection answer on a private repo; otherwise `plan-detected` FAIL with the scope to add |
| Plan lacks a feature the project needs | `blocked`, with the options listed; `--strict` does not count it |
| Plan lacks a feature the project does not need | `n.a.`, saying why |
| Workflow YAML does not parse | `branch-baseline` (no CI found), and a plan row for a feature the plan lacks, FAIL as unknown: the project's needs cannot be read |
| A list returns a full page of 100 keys or webhooks | FAIL "may be truncated" |
| No deploy keys, webhooks or collaborators | pass, "no deploy keys" and so on |
| No local pre-commit hook | `gitleaks-precommit` FAIL, with an add-never-overwrite fix |
| `--owner` login not found | the `gh` error on stderr, exit 2 |
| `--owner` repo list fails | "not listed: …"; the rest of the report still prints |
| `--owner` with 1,000 or more repos | counted as `1000+`; counts cover the first 1,000 |
| `apply.ts` without `--propose` or `--rows`, or both | usage on stderr, exit 2 |
| `apply.ts`: the audit cannot read the repo | the audit's stderr, exit 2, nothing written |
| `apply.ts --rows`: an id not in the audit, a passing, n.a., blocked or by-hand row, an org-wide call, a one-way door, a path outside the repo | `refused, nothing written: <id> (<why>)`, exit 2; one refused id stops every row |
| `apply.ts --rows`: a write exits 0 but the setting did not change | the row reads `FAILED: still <status>`, exit 1; never retried blindly |
| `apply.ts --rows`: the second audit cannot run | `UNVERIFIED: read-back failed`, exit 1 |
| `branch-baseline` on a repo with a PR-triggered workflow | refused (`n.a.`): the repository's protect script is the single writer |
| `audit.ts --all`: a repo cannot be cloned or audited | its row stays, with `FAIL: <reason>` in the drift cell |
| `audit.ts --all`: only one billing row for the month | the per-repo minutes read as unreliable, with a note, not as a number |
| `secrets.ts`: a list, a file or a date cannot be read | `FAIL:` in that cell or note; never counted as unused |
| `secrets.ts`: a bad slug, an unreadable owner or an unreadable repo | message on stderr, exit 2 |
| `cleanup.ts`: a bad slug, an unreadable repo, or an unknown flag | message or usage on stderr, exit 2 |
| `cleanup.ts --delete` / `--delete-all`: a key not a current candidate, a wrong N, a source unreadable, a malformed key | `refused, nothing written: …`, exit 2 |
| `cleanup.ts`: a DELETE fails, or a read-back is `FAILED` / `UNVERIFIED` | the run stops, remaining keys `not attempted`, exit 1 |
| `archive.ts`: `--confirm` differs from the slug, an earlier step not empty or unreadable | `refused, nothing written: …`, exit 2 |
| `archive.ts`: a write fails (DELETE; PUT for `actions`, PATCH for `archive`) | the items already written are read back, the failed one reads `FAILED`, the rest `not attempted`, exit 1 |
| `archive.ts`: every write ran but the read-back (made after all writes) is not `gone` | that item reads `FAILED` or `UNVERIFIED`, nothing is `not attempted`, exit 1 |
| `launch.ts`: a `--confirm` that is not the slug, a slug that is not the current name, a development-style or taken `--name`, a failing gate, an incomplete scan, a moved ref | `refused, nothing written: …`, exit 2 |
| `launch.ts`: a PATCH fails or does not read back | the PATCH is read back by id: renamed = success plus the error; `FAILED: <first stderr line>` (not yet, `HTTP 4xx`) or `UNVERIFIED: …`, exit 1 |
| `launch.ts --step extras`: a setting still not `pass` after the apply | `PUBLIC BUT INCOMPLETE: …`, exit 1; the repo stays public |
| `transfer.ts`: a `--confirm` that is not the slug, a failing or unreadable pre-check, a failed snapshot | `refused, nothing written: …`, exit 2 |
| `transfer.ts`: the POST fails; the read-back is unreadable | the POST is read back by id: `FAILED: …` (not yet, `HTTP 4xx`) or `UNVERIFIED: …`, exit 1 |
| `transfer.ts`: the POST is accepted but the repo is not yet in the org | `accepted, not complete: id <n>`, exit 3; run `--step verify --id <n>` |
| `transfer.ts --step verify`: the old slug answers a different repository | `TAKEOVER: …`, exit 1 |
| `transfer.ts --step remotes`: the transfer is not verified | nothing printed, exit 2 |
| `scan.ts` on a path that is not a directory | usage, exit 2 |
| `scan.ts` on an empty folder | every list empty, exit 0 |
| `starter.ts`: a bad `--slug`, `--license` or `--level`, `--level full` with `--license none`, an existing LICENSE of the other kind, a symlinked target | refused, nothing written, exit 2 |
| `starter.ts`: a file already exists | `kept <file>`, byte-identical |
| `starter.ts`: no `origin` named like the slug yet | the docs stubs are written; `docs/*.html` are not rendered (run render-docs after `gh repo create`) |
| `starter.ts`: the `.gitignore` template cannot be fetched | `FAILED .gitignore`, exit 1; the other files are still written |
| `local-setup.ts` on a path that is not the top of a git repository | refused, exit 2 |
| `local-setup.ts`: a hook that is a symlink, not a shell script, or outside the repo, or that ignores gitleaks' failure | `by hand: …`, the hook untouched, exit 1 |
| `local-setup.ts`: email not noreply and no `--email` | the fix is printed; no config written |
| History gitleaks finds a secret | the push is blocked until the secret is rotated |
| Hook: marker already present | silent |
| Hook: marker directory is a symlink or foreign-owned | reminds every time rather than write through it |
