// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Rafael Arciniegas
// `launch.ts`: the listing, `rename` and `remotes` steps. Tests run the real CLI against the fake gh, which logs every call:
// "nothing written" is proven from writes.log, never from an exit code.
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { harness, REPO } from "./fixture";
import { blocker, oneWay } from "../skills/repo-create/scripts/lib/apply.ts";

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), "repo-create-launch-test-")));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));
const { launchRun, session } = harness(ROOT);
import { LAUNCH } from "./fixture";

const CALL = /^(api [^ ]+|repo (list|clone) .*)$/;
const lines = (s: string) => s.trim().split("\n").filter(Boolean);
const NEW = { ...REPO, name: "prod", full_name: "o/prod" };
/** The repo as GitHub answers before the rename, and after the PATCH is applied (the slug and the id answer move together). */
const RENAMING = { repo: { ...REPO, __after: NEW }, byid: { ...REPO, __after: NEW } };
/** A session after the rename: `o/prod` answers as the repo (the fake's alias only turns on after a write, so it is switched on by hand). */
const renamed = (opts: Parameters<typeof session>[2] = {}) => {
  const s = session(LAUNCH, { repo: { ...NEW } }, { ...opts, alias: { "o/prod": "r" } });
  writeFileSync(join(s.dir, "gh", "alias.on"), "");
  return s;
};
const git = (cwd: string, ...a: string[]) => {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=1+t@users.noreply.github.com", "-c", "init.defaultBranch=main", ...a], { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  return r.stdout;
};

describe("launch.ts: listing, rename, remotes", () => {
  test("1 the listing: nothing written, every call a read, each step's state printed", () => {
    const r = launchRun(["o/r", "--name", "prod"], RENAMING);
    expect(r.status).toBe(0);
    expect(r.writes).toBe("");
    const calls = lines(r.calls);
    expect(calls.every((l) => CALL.test(l))).toBe(true);
    expect(calls.length).toBeGreaterThan(1); // the repo and the target name; flip and extras (T8, T9) add their reads
    for (const s of ["rename", "remotes", "flip", "extras"]) expect(r.out).toContain(s);
    expect(r.out).toMatch(/rename.*pending/);
  });

  test("2 usage and name: no --name, a development name, a private label, a slash, dots, .git: exit 2, no call", () => {
    for (const args of [["o/r"], ["o/r", "--name", "quiet-otter-42"], ["o/r", "--name", "acme_widget"], ["o/r", "--name", "a/b"], ["o/r", "--name", ".."],
      ["o/r", "--name", "x.git"], ["o/r", "--name", "a".repeat(101)], ["o/r", "--name", "prod", "--step", "nope"], ["o/r", "--name", "prod", "--bogus"]]) {
      const r = launchRun(args, RENAMING);
      expect(r.status, args.join(" ")).toBe(2);
      expect(r.calls, args.join(" ")).toBe("");
      expect(r.writes).toBe("");
    }
  });

  test("3 slug guard: the GET answers another name: exit 2, the current slug is named, nothing written", () => {
    const r = launchRun(["o/r", "--name", "prod", "--step", "rename", "--confirm", "o/r"], { repo: { ...REPO, full_name: "o/prod" } });
    expect(r.status).toBe(2);
    expect(r.out).toContain("o/prod");
    expect(r.writes).toBe("");
  });

  test("4 --confirm that is not the slug: exit 2, nothing written; no --confirm: a preview", () => {
    const a = launchRun(["o/r", "--name", "prod", "--step", "rename", "--confirm", "o/x"], RENAMING);
    expect(a.status).toBe(2);
    expect(a.writes).toBe("");
    const dry = launchRun(["o/r", "--name", "prod", "--step", "rename"], RENAMING); // no --confirm: a preview, never a write
    expect(dry.status).toBe(0);
    expect(dry.writes).toBe("");
    expect(dry.out).toContain("--confirm o/r");
  });

  test("5 the target name exists: exit 2, nothing written", () => {
    const s = session(LAUNCH, RENAMING);
    mkdirSync(join(s.dir, "gh", "prod")); // the fake serves repos/o/prod from this directory: a repo already there
    writeFileSync(join(s.dir, "gh", "prod", "repo.json"), JSON.stringify({ ...REPO, id: 9, name: "prod", full_name: "o/prod" }));
    const b = s.run(["o/r", "--name", "prod", "--step", "rename", "--confirm", "o/r"]);
    expect(b.status).toBe(2);
    expect(b.out).toContain("o/prod");
    expect(b.writes).toBe("");
  });

  test("6 rename: exactly one PATCH with name=prod, read back by id, exit 0, the next command printed", () => {
    const r = launchRun(["o/r", "--name", "prod", "--step", "rename", "--confirm", "o/r"], RENAMING, { alias: { "o/prod": "r" } });
    expect(r.status).toBe(0);
    expect(lines(r.writes)).toEqual(["WRITE PATCH repos/o/r -f name=prod"]);
    expect(lines(r.calls)).toContain("api repositories/1");
    expect(r.out).toContain("--step remotes --from r");
    expect(r.out).toContain("o/prod");
  });

  test("7 the PATCH exits 0 but nothing changed: FAILED, exit 1", () => {
    const r = launchRun(["o/r", "--name", "prod", "--step", "rename", "--confirm", "o/r"], {}, {});
    expect(lines(r.writes)).toEqual(["WRITE PATCH repos/o/r -f name=prod"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("FAILED");
  });

  test("8 the PATCH is refused: GitHub's text verbatim, exit 1", () => {
    const a = launchRun(["o/r", "--name", "prod", "--step", "rename", "--confirm", "o/r"], { repo: { ...REPO, __wfail: "gh: Repository name already exists on this account (HTTP 422)" } });
    expect(a.status).toBe(1);
    expect(a.out).toContain("gh: Repository name already exists on this account (HTTP 422)");
  });

  test("8b the PATCH fails: it is read back by id. Renamed anyway: success plus the error (exit 0); not yet and no HTTP 4xx: UNVERIFIED (exit 1); HTTP 4xx: FAILED; unreadable: UNVERIFIED", () => {
    const go = ["o/r", "--name", "prod", "--step", "rename", "--confirm", "o/r"];
    const bad = { __wfail: "gh: Bad Gateway (HTTP 502)" };
    const done = launchRun(go, { repo: { ...REPO, ...bad }, byid: { ...NEW } });
    expect(done.status).toBe(0);
    expect(done.out).toContain("read back by id");
    expect(done.out).toContain("HTTP 502");
    expect(done.out).not.toContain("FAILED");
    const later = launchRun(go, { repo: { ...REPO, ...bad } });
    expect(later.status).toBe(1);
    expect(later.out).toContain("UNVERIFIED");
    expect(later.out).toContain("HTTP 502");
    expect(later.out).not.toContain("FAILED");
    const refused = launchRun(go, { repo: { ...REPO, __wfail: "gh: Validation Failed (HTTP 422)" } });
    expect(refused.status).toBe(1);
    expect(refused.out).toContain("FAILED");
    const blind = launchRun(go, { repo: { ...REPO, __wfail: "gh: timeout" }, byid: { __err: "gh: Bad Gateway (HTTP 502)" } });
    expect(blind.status).toBe(1);
    expect(blind.out).toContain("UNVERIFIED");
  });

  test("9 already renamed: nothing written, exit 0", () => {
    const b = renamed().run(["o/prod", "--name", "prod", "--step", "rename", "--confirm", "o/prod"]);
    expect(b.status).toBe(0);
    expect(b.out).toContain("already renamed");
    expect(b.writes).toBe("");
  });

  test("10 remotes prints the exact commands and the report lines, and no other checkout changes", () => {
    const s = renamed({ roots: ["@DIR@/code"] });
    const code = join(s.dir, "code"); mkdirSync(code);
    const mk = (name: string, url: string) => { const d = join(code, name); mkdirSync(d); git(d, "init", "-q"); git(d, "commit", "-q", "--allow-empty", "-m", "i"); git(d, "remote", "add", "origin", url); return d; };
    const main = mk("main", "https://github.com/o/r"), clone = mk("clone", "git@github.com:o/r.git"), decoy = mk("decoy", "https://github.com/o/r-other");
    const wt = join(code, "wt"); git(main, "worktree", "add", "-q", wt, "-b", "side");
    writeFileSync(join(wt, "dirty.txt"), "x\n");
    const snap = () => [main, wt, clone, decoy].map((d) => [git(d, "rev-parse", "HEAD"), git(d, "symbolic-ref", "HEAD"), git(d, "status", "--porcelain"),
      readFileSync(join(git(d, "rev-parse", "--path-format=absolute", "--git-common-dir").trim(), "config"), "utf8")]);
    const before = snap();
    const r = s.run(["o/prod", "--name", "prod", "--step", "remotes", "--from", "r"]);
    expect(r.status).toBe(0);
    expect(r.writes).toBe("");
    const set = lines(r.out).filter((l) => l.includes("remote set-url"));
    expect(set.map((l) => l.trim()).sort()).toEqual([
      `git --git-dir=${clone}/.git remote set-url origin git@github.com:o/prod.git`,
      `git --git-dir=${main}/.git remote set-url origin https://github.com/o/prod`,
    ].sort());
    expect(r.out).toContain(code);
    expect(r.out).toContain("depth 6");
    expect(r.out).toContain("other machines: not checked");
    expect(snap()).toEqual(before);
  });

  test("11 remotes with no roots configured says so, exit 0; remotes needs --from and the current name", () => {
    const s = renamed();
    const a = s.run(["o/prod", "--name", "prod", "--step", "remotes", "--from", "r"]);
    expect(a.status).toBe(0);
    expect(a.out).toContain("No clone roots are configured");
    expect(a.writes).toBe("");
    const b = s.run(["o/prod", "--name", "prod", "--step", "remotes"]);
    expect(b.status).toBe(2);
    const c = launchRun(["o/r", "--name", "prod", "--step", "remotes", "--from", "r"], {});
    expect(c.status).toBe(2); // the repo is not yet named prod
  });
});

// flip: a repo named prod (served from the fake's `r` through the alias), private, with SECURITY.md, a source repo to mirror, and a clean scanner.
const PUBLIC = { ...NEW, private: false };
const FLIPPING = { repo: { ...NEW, __after: PUBLIC }, byid: { ...NEW, __after: PUBLIC }, contents_SECURITY_md: { name: "SECURITY.md", type: "file" } };
// A git shim in the session's bin: logs "<GIT_TERMINAL_PROMPT> <argv>" per call, fails `ls-remote` when asked, else runs the real git.
const gitShim = (s: { dir: string }, failLsRemote = false, hang = false) => {
  rmSync(join(s.dir, "bin", "git"), { force: true });
  writeFileSync(join(s.dir, "bin", "git"), `#!/bin/sh
echo "GTP=$GIT_TERMINAL_PROMPT SSH=$GIT_SSH_COMMAND $*" >> "$TMPDIR/git.log"
${hang ? `for a in "$@"; do [ "$a" = ls-remote ] && exec ${Bun.which("sleep")} 30; done` : ""}
${failLsRemote ? 'for a in "$@"; do [ "$a" = ls-remote ] && { echo "fatal: could not read Username (no credentials)" >&2; exit 128; }; done' : ""}
for a in "$@"; do case "$a" in https://github.com/o/prod.git) a="$TMPDIR/prod" ;; esac; set -- "$@" "$a"; shift; done
exec ${Bun.which("git")} "$@"
`, { mode: 0o755 });
};

const flipSession = (gh: Record<string, unknown | null> = {}, opts: Parameters<typeof session>[2] = {}) => {
  const s = session(LAUNCH, { ...FLIPPING, ...gh }, { source: { name: "prod" }, gitleaks: { exit: 0, report: [] }, alias: { "o/prod": "r" }, ...opts });
  writeFileSync(join(s.dir, "gh", "alias.on"), "");
  gitShim(s); // ls-remote goes to https://github.com/o/prod.git: the shim points it at the local source repo
  return s;
};
const FLIP = ["o/prod", "--name", "prod", "--step", "flip"];
const GO = [...FLIP, "--confirm", "o/prod"];
const PATCH = "WRITE PATCH repos/o/prod -f visibility=public";
// The secret is built at run time (a literal would trip the commit-time secret scan) and must never reach the output.
const SECRET = "SENTINEL" + "-secret-value";
const finding = (fp: string) => ({ Fingerprint: fp, RuleID: "generic-api-key", File: "src/a.txt", StartLine: 3, Commit: "abc1234", Secret: SECRET, Match: SECRET });
const FINDINGS = { exit: 2, report: [finding("fp-one"), finding("fp-two")] };

describe("launch.ts: flip", () => {
  test("12 not renamed (name is not --name): refused, nothing written", () => {
    const r = flipSession({ repo: { ...REPO }, byid: { ...REPO } }).run(["o/r", "--name", "prod", "--step", "flip", "--confirm", "o/r"]);
    expect(r.status).toBe(2);
    expect(r.out).toContain("is named r, not prod");
    expect(r.writes).toBe("");
  });

  test("13 no SECURITY.md: refused, nothing written", () => {
    const r = flipSession({ contents_SECURITY_md: null }).run(GO);
    expect(r.status).toBe(2);
    expect(r.out).toContain("no SECURITY.md");
    expect(r.writes).toBe("");
  });

  test("14 already public: exit 0, nothing written", () => {
    const r = flipSession({ repo: { ...PUBLIC }, byid: { ...PUBLIC } }).run(GO);
    expect(r.status).toBe(0);
    expect(r.out).toContain("already public");
    expect(r.writes).toBe("");
  });

  test("15 findings and no --rotated: the listing shows fingerprints, never the secret; --confirm exits 2, nothing written", () => {
    const s = flipSession({}, { gitleaks: FINDINGS });
    const l = s.run(FLIP);
    expect(l.status).toBe(0);
    expect(l.out).toContain("fp-one | generic-api-key | src/a.txt:3 | abc1234");
    expect(l.out).toContain("would refuse");
    expect(l.out).not.toContain("SENTINEL");
    expect(l.writes).toBe("");
    const c = s.run(GO);
    expect(c.status).toBe(2);
    expect(c.out).not.toContain("SENTINEL");
    expect(c.writes).toBe("");
  });

  test("16 --rotated: unknown, duplicate, partial cover and a clean scan's stray fingerprint refuse; the exact cover proceeds", () => {
    const s = flipSession({}, { gitleaks: FINDINGS });
    const bad = (...rot: string[]) => s.run([...GO, ...rot.flatMap((x) => ["--rotated", x])]);
    for (const rot of [["fp-one", "fp-two", "nope"], ["fp-one", "fp-one", "fp-two"], ["fp-one"]]) {
      const r = bad(...rot);
      expect(r.status, rot.join(",")).toBe(2);
      expect(r.writes, rot.join(",")).toBe("");
    }
    const clean = flipSession().run([...GO, "--rotated", "fp-x"]);
    expect(clean.status).toBe(2);
    expect(clean.out).toContain("not a finding");
    expect(clean.writes).toBe("");
    const ok = bad("fp-one", "fp-two");
    expect(ok.status).toBe(0);
    expect(lines(ok.writes)).toEqual([PATCH]);
  });

  test("17 scanner failure (no binary, exit 126, exit 1 without a report): exit 2, nothing written, no temp dir left (also after a success)", () => {
    const left = (dir: string) => readdirSync(dir).filter((f) => f.startsWith("repo-create-launch-"));
    for (const g of [undefined, { exit: 126 }, { exit: 1 }]) {
      const s = flipSession({}, { gitleaks: g as any });
      const r = s.run(GO);
      expect(r.status, JSON.stringify(g)).toBe(2);
      expect(r.writes).toBe("");
      expect(left(s.dir)).toEqual([]);
    }
    const s = flipSession();
    expect(s.run(GO).status).toBe(0);
    expect(left(s.dir)).toEqual([]);
  });

  test("18 a tip moves during the scan: exit 2, nothing written", () => {
    const before = `git -C "$TMPDIR/prod" -c user.name=t -c user.email=1+t@users.noreply.github.com commit -q --allow-empty -m moved`;
    const r = flipSession({}, { gitleaks: { exit: 0, report: [], before } }).run(GO);
    expect(r.status).toBe(2);
    expect(r.out).toContain("moved since the scan");
    expect(r.writes).toBe("");
  });

  test("19 happy: a dry run writes nothing; --confirm sends one PATCH visibility=public, reads back by id, lists what was not scanned", () => {
    const s = flipSession();
    const dry = s.run(FLIP);
    expect(dry.status).toBe(0);
    expect(dry.writes).toBe("");
    expect(dry.out).toContain("All gates pass");
    expect(lines(dry.calls).every((l) => CALL.test(l))).toBe(true); // the dry run only reads
    const r = s.run(GO);
    expect(r.status).toBe(0);
    expect(lines(r.writes)).toEqual([PATCH]);
    expect(lines(r.calls)).toContain("api repositories/1");
    for (const w of ["issues", "releases", "artifacts", "wiki", "LFS"]) expect(r.out).toContain(w);
    expect(r.out).toContain("--step extras");
  });

  test("20 the PATCH exits 0 but the repo stays private: FAILED, exit 1", () => {
    const r = flipSession({ repo: { ...NEW }, byid: { ...NEW } }).run(GO);
    expect(lines(r.writes)).toEqual([PATCH]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("FAILED");
  });

  test("21 rename: the PATCH exits 0 but the by-id read-back fails: UNVERIFIED, exit 1, the PATCH is logged", () => {
    const r = launchRun(["o/r", "--name", "prod", "--step", "rename", "--confirm", "o/r"], { repo: { ...REPO, __after: NEW }, byid: { __err: "gh: Bad Gateway (HTTP 502)" } });
    expect(lines(r.writes)).toEqual(["WRITE PATCH repos/o/r -f name=prod"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("UNVERIFIED");
    expect(r.out).toContain("HTTP 502");
  });

  // a case-only rename: the slug is o/Prod, GitHub answers it (the alias is switched on by hand), --name is prod
  const caseOnly = (target?: object, applied = true) => {
    const old = { ...REPO, name: "Prod", full_name: "o/Prod" };
    const s = session(LAUNCH, applied ? { repo: { ...old, __after: NEW }, byid: { ...old, __after: NEW } } : { repo: old, byid: old }, { alias: { "o/Prod": "r" } });
    writeFileSync(join(s.dir, "gh", "alias.on"), "");
    if (target) { mkdirSync(join(s.dir, "gh", "prod")); writeFileSync(join(s.dir, "gh", "prod", "repo.json"), JSON.stringify(target)); }
    return s.run(["o/Prod", "--name", "prod", "--step", "rename", "--confirm", "o/Prod"]);
  };

  test("22 a case-only rename (Prod -> prod) is written, not reported as already renamed", () => {
    const r = caseOnly();
    expect(r.out).not.toContain("already renamed");
    expect(lines(r.writes)).toEqual(["WRITE PATCH repos/o/Prod -f name=prod"]);
    const noop = caseOnly(undefined, false); // the PATCH changed nothing: o/Prod is not o/prod, so the read-back must say FAILED
    expect(noop.status).toBe(1);
    expect(noop.out).toContain("FAILED");
  });

  test("23 the target name answering with THIS repo's id (a redirect from the old name) is not 'already exists'; another id still is", () => {
    const same = caseOnly({ ...REPO, name: "Prod", full_name: "o/Prod" });
    expect(same.out).not.toContain("already exists");
    expect(lines(same.writes)).toEqual(["WRITE PATCH repos/o/Prod -f name=prod"]);
    expect(same.status).toBe(0);
    const other = caseOnly({ ...REPO, id: 9, name: "prod", full_name: "o/prod" });
    expect(other.status).toBe(2);
    expect(other.writes).toBe("");
  });

  test("24 the ref re-check runs git ls-remote with gh as the only credential helper and no terminal prompt", () => {
    const s = flipSession();
    gitShim(s);
    expect(s.run(GO).status).toBe(0);
    const ls = readFileSync(join(s.dir, "git.log"), "utf8").split("\n").filter((l) => l.includes("ls-remote"));
    expect(ls.length).toBe(1);
    expect(ls[0]).toContain("GTP=0 SSH=ssh -o BatchMode=yes");
    expect(ls[0]).toContain(" ls-remote https://github.com/o/prod.git"); // explicit https URL, not `origin`
    expect(ls[0]).toContain("-c credential.helper= -c credential.helper=!gh auth git-credential");
  });

  test("25 refusals before the PATCH, each exit 2 with nothing written: SECURITY.md read error, a SECURITY.md directory, clone failure, ls-remote failure, private not a boolean, a --confirm that is not the slug, no temp dir", () => {
    const nothing = (r: { status: number; writes: string }, why: string) => { expect(r.status, why).toBe(2); expect(r.writes, why).toBe(""); };
    const e = flipSession({ contents_SECURITY_md: { __err: "gh: Server Error (HTTP 500)" } }).run(GO);
    nothing(e, "500"); expect(e.out).toContain("HTTP 500");
    nothing(flipSession({ contents_SECURITY_md: [{ name: "x", type: "file" }] }).run(GO), "a directory at SECURITY.md");
    for (const type of ["symlink", "submodule"]) nothing(flipSession({ contents_SECURITY_md: { name: "SECURITY.md", type } }).run(GO), `SECURITY.md is a ${type}`);
    const h = flipSession({}, { env: { REPO_CREATE_GIT_TIMEOUT_MS: "1500" } }); gitShim(h, false, true); // ls-remote hangs past the limit
    const hung = h.run(GO); nothing(hung, "hung ls-remote"); expect(hung.out).toContain("timed out");
    const c = flipSession({}, { source: undefined }).run(GO);
    nothing(c, "clone"); expect(c.out).toContain("clone failed");
    const s = flipSession(); gitShim(s, true);
    const l = s.run(GO); nothing(l, "ls-remote"); expect(l.out).toContain("cannot compare refs");
    nothing(flipSession({ repo: { ...NEW, private: "yes" } }).run(GO), "private not boolean");
    nothing(flipSession().run([...FLIP, "--confirm", "o/other"]), "confirm mismatch");
    const t = flipSession(); chmodSync(t.dir, 0o555); // mkdtemp in TMPDIR (= the session dir) fails
    try { const m = t.run(GO); nothing(m, "mkdtemp"); expect(m.out).toContain("scan setup failed"); } finally { chmodSync(t.dir, 0o755); }
  });

  test("25b a failed scan names its reason once: no second `the scan did not complete` gate beside the clone failure", () => {
    const c = flipSession({}, { source: undefined }).run(GO);
    expect(c.status).toBe(2);
    expect(c.writes).toBe("");
    expect(c.out).toContain("clone failed");
    expect(c.out).not.toContain("the scan did not complete");
  });

  test("26 after the PATCH: unreadable read-back is UNVERIFIED; a failed PATCH is re-read (public: success, private: FAILED, unreadable: UNVERIFIED); all exit 1 unless public", () => {
    const un = flipSession({ repo: { ...NEW, __after: PUBLIC }, byid: { __err: "gh: Server Error (HTTP 500)" } }).run(GO);
    expect(lines(un.writes)).toEqual([PATCH]);
    expect(un.status).toBe(1); expect(un.out).toContain("UNVERIFIED");
    const fail = "gh: Resource not accessible (HTTP 403)";
    const landed = flipSession({ repo: { ...NEW, __wfail: fail }, byid: { ...PUBLIC } }).run(GO);
    expect(landed.status).toBe(0); expect(landed.out).toContain("now public");
    const still = flipSession({ repo: { ...NEW, __wfail: fail }, byid: { ...NEW } }).run(GO);
    expect(still.status).toBe(1); expect(still.out).toContain(`FAILED: ${fail}`);
    const later = flipSession({ repo: { ...NEW, __wfail: "gh: Bad Gateway (HTTP 502)" }, byid: { ...NEW } }).run(GO); // no 4xx: the PATCH may still land
    expect(later.status).toBe(1); expect(later.out).toContain("UNVERIFIED"); expect(later.out).toContain("HTTP 502"); expect(later.out).not.toContain("FAILED");
    expect(later.out).toContain(`bun launch.ts o/prod --name prod --step flip`);
    const unk = flipSession({ repo: { ...NEW, __wfail: fail }, byid: { __err: "gh: Server Error (HTTP 500)" } }).run(GO);
    expect(unk.status).toBe(1); expect(unk.out).toContain("UNVERIFIED");
  });

  test("R5 remotes: the owner typed in another case (O/prod) still finds a clone whose remote is o/r", () => {
    const s = session(LAUNCH, { repo: { ...NEW } }, { roots: ["@DIR@/code"], alias: { "O/prod": "r" } });
    writeFileSync(join(s.dir, "gh", "alias.on"), "");
    const d = join(s.dir, "code", "c"); mkdirSync(d, { recursive: true });
    git(d, "init", "-q"); git(d, "remote", "add", "origin", "git@github.com:o/r.git");
    const r = s.run(["O/prod", "--name", "prod", "--step", "remotes", "--from", "r"]);
    expect(r.status).toBe(0);
    expect(lines(r.out).filter((l) => l.includes("set-url")).map((l) => l.trim())).toEqual([`git --git-dir=${realpathSync(d)}/.git remote set-url origin git@github.com:O/prod.git`]);
  });
  test("R4 rename: the owner typed in another case (O/r for o/r): the rename succeeds and reads back, exit 0", () => {
    const s = session(LAUNCH, RENAMING, { alias: { "O/r": "r" } });
    writeFileSync(join(s.dir, "gh", "alias.on"), ""); // the fake answers repos/O/r only through its alias
    const r = s.run(["O/r", "--name", "prod", "--step", "rename", "--confirm", "O/r"]);
    expect(lines(r.writes)).toEqual(["WRITE PATCH repos/O/r -f name=prod"]);
    expect(r.out).not.toContain("FAILED");
    expect(r.status).toBe(0);
  });
});

// extras: a public repo named prod (served through the alias) whose three public-only settings are off; the audit reads the local clone at @REPO@.
const SA = (on: boolean) => ({ secret_scanning: { status: on ? "enabled" : "disabled" }, secret_scanning_push_protection: { status: on ? "enabled" : "disabled" } });
const EXTRAS = {
  repo: { ...PUBLIC, security_and_analysis: SA(false), __after: { ...PUBLIC, security_and_analysis: SA(true) } },
  forkpub: { approval_policy: "first_time_contributors_new_to_github", __after: { approval_policy: "all_external_contributors" } },
  pvr: { enabled: false, __after: { enabled: true } },
};
const extrasSession = (gh: Record<string, unknown | null> = {}, files: Record<string, string> = { "SECURITY.md": "Report privately.\n" }) => {
  const s = session(LAUNCH, { ...EXTRAS, ...gh }, { localRepo: files, alias: { "o/prod": "r" } });
  writeFileSync(join(s.dir, "gh", "alias.on"), "");
  return s;
};
const XT = ["o/prod", "--name", "prod", "--step", "extras", "--path", "@REPO@", "--ref", "main"];
const XGO = [...XT, "--confirm", "o/prod"];

describe("launch.ts: extras", () => {
  test("E1 extras happy: the three rows are applied through apply.ts (PUT/PATCH in writes.log), the second audit passes, exit 0, no visibility write", () => {
    const s = extrasSession();
    const dry = s.run(XT);
    expect(dry.status).toBe(0);
    expect(dry.writes).toBe("");
    for (const row of ["fork-pr-policy", "secret-scanning", "private-vuln-reporting", "security-policy"]) expect(dry.out).toContain(row);
    expect(dry.out).toContain("fetch");
    const r = s.run(XGO);
    const w = lines(r.writes);
    expect(w.length).toBe(3);
    expect(w).toContain("WRITE PUT repos/o/prod/actions/permissions/fork-pr-contributor-approval -f approval_policy=all_external_contributors");
    expect(w.some((l) => l.startsWith("WRITE PATCH repos/o/prod ") && l.includes("secret_scanning][status]=enabled"))).toBe(true);
    expect(w.some((l) => l.startsWith("WRITE PUT repos/o/prod/private-vulnerability-reporting"))).toBe(true);
    expect(r.out).not.toContain("PUBLIC BUT INCOMPLETE");
    expect(r.status).toBe(0);
  });

  test("E2 one extra still failing after the apply (and SECURITY.md absent): PUBLIC BUT INCOMPLETE naming both, exit 1, no private or visibility write, security-policy never run", () => {
    const r = extrasSession({ pvr: { enabled: false } }, {}).run(XGO);
    expect(r.status).toBe(1);
    expect(r.out).toContain("PUBLIC BUT INCOMPLETE");
    expect(r.out).toMatch(/PUBLIC BUT INCOMPLETE.*private-vuln-reporting/);
    expect(r.out).toMatch(/PUBLIC BUT INCOMPLETE.*security-policy/);
    expect(lines(r.writes).length).toBe(3); // the three runnable rows were attempted
    expect(r.writes).not.toMatch(/visibility|[ \[]private[=\]]|-[fF] name=|security-policy/i); // private-vulnerability-reporting is a legitimate path
  });

  // The second audit reads the repo as private (n.a. rows) or lacks a row: not a pass, so PUBLIC BUT INCOMPLETE, exit 1, no visibility write.
  const noRepoWrite = { repo: { ...PUBLIC, security_and_analysis: SA(true) } }; // secret-scanning already passes: no repo PATCH ends the seq
  const repoGets = (lag: number, tail: unknown) => ({ repo__seq: [...Array(lag).fill({ ...PUBLIC, security_and_analysis: SA(true) }), tail] });
  test("E7 the second audit reads the repo as private (rows n.a.): PUBLIC BUT INCOMPLETE, exit 1, no visibility write", () => {
    const probe = extrasSession(noRepoWrite).run(XGO);
    const n = lines(probe.calls).filter((l) => l === "api repos/o/prod").length; // repo GETs of a whole run: the last one is the second audit's
    expect(probe.status).toBe(0);
    const priv = { ...NEW, security_and_analysis: SA(true) };
    const r = extrasSession({ ...repoGets(n - 1, priv) }).run(XGO);
    expect(r.out).toContain("PUBLIC BUT INCOMPLETE");
    expect(r.out).toMatch(/PUBLIC BUT INCOMPLETE: secret-scanning: private: .*private-vuln-reporting: private repo/s); // the n.a. rows' own evidence
    expect(r.status).toBe(1);
    expect(r.writes).not.toMatch(/visibility|[ \[]private[=\]]|-[fF] name=/);
  });

  test("E8 a row missing from the second audit is not a pass: PUBLIC BUT INCOMPLETE, exit 1", () => {
    // the apply of the failing rows ran (pvr fixed); then the second audit is cut off from the repo answer: fork-pr-policy etc. missing
    const n = lines(extrasSession(noRepoWrite).run(XGO).calls).filter((l) => l === "api repos/o/prod").length;
    const r = extrasSession({ ...repoGets(n - 1, { __err: "x" }) }).run(XGO);
    expect(r.out).toMatch(/PUBLIC BUT INCOMPLETE|UNVERIFIED/);
    expect(r.status).toBe(1);
  });

  test("E3 extras on a private repo, without --path, or with a --confirm that is not the slug: exit 2, nothing written", () => {
    const priv = extrasSession({ repo: { ...NEW } }).run(XGO);
    expect(priv.status).toBe(2);
    expect(priv.out).toContain("not public");
    expect(priv.writes).toBe("");
    const nopath = extrasSession().run(["o/prod", "--name", "prod", "--step", "extras", "--confirm", "o/prod"]);
    expect(nopath.status).toBe(2);
    expect(nopath.out).toContain("--path");
    expect(nopath.writes).toBe("");
    const bad = extrasSession().run([...XT, "--confirm", "o/other"]);
    expect(bad.status).toBe(2);
    expect(bad.writes).toBe("");
    const stray = extrasSession().run(["o/prod", "--name", "prod", "--step", "flip", "--path", "@REPO@"]); // --path belongs to extras only
    expect(stray.status).toBe(2);
  });

  test("E4 the pin: blocker/oneWay of lib/apply.ts refuse PATCH visibility, PATCH name, PATCH private, a transfer POST and DELETE", () => {
    const calls = [
      { method: "PATCH", path: "repos/o/r", fields: { visibility: "public" } },
      { method: "PATCH", path: "repos/o/r", fields: { name: "x" } },
      { method: "PATCH", path: "repos/o/r", fields: { private: true } },
      { method: "PATCH", path: "repos/o/r", input: { private: false } },
      { method: "POST", path: "repos/o/r/transfer", fields: { new_owner: "x" } },
      { method: "DELETE", path: "repos/o/r" },
    ];
    for (const c of calls) {
      expect(oneWay(c), JSON.stringify(c)).not.toBe("");
      expect(blocker({ id: "x", status: "fail", ev: "e", apply: [c] }, "o/r", null), JSON.stringify(c)).toBe("one-way door");
    }
    expect(blocker({ id: "x", status: "fail", ev: "e", apply: [{ method: "PUT", path: "repos/o/r/private-vulnerability-reporting" }] }, "o/r", null)).toBe(""); // control
  });

  test("E5 static: no source of launch.ts, transfer.ts or the 3c libs holds a [\"repo\", rename|edit|transfer|delete|create|archive] argv", () => {
    const SCRIPTS = join(import.meta.dir, "../skills/repo-create/scripts");
    const BAD = /["'`]repo["'`]\s*,\s*["'`](rename|edit|transfer|delete|create|archive)["'`]/;
    expect(BAD.test(`spawnSync("gh", ["repo", "rename", x])`)).toBe(true); // the pattern can fail
    const files = ["launch.ts", "transfer.ts", "lib/clones.ts", "lib/leaks.ts", "lib/repoid.ts", "lib/audit-paths.ts"].map((f) => join(SCRIPTS, f)).filter(existsSync);
    expect(files.length).toBeGreaterThanOrEqual(4);
    for (const f of files) expect(BAD.test(readFileSync(f, "utf8")), f).toBe(false);
  });

  test("E6 sweep: rename, flip and extras without --confirm leave writes.log empty (and each really ran: exit 0)", () => {
    const rename = launchRun(["o/r", "--name", "prod", "--step", "rename"], RENAMING);
    const flip = flipSession().run(FLIP);
    const extras = extrasSession().run(XT);
    for (const [n, r] of Object.entries({ rename, flip, extras })) { expect(r.status, n).toBe(0); expect(r.writes, n).toBe(""); }
  });
});
