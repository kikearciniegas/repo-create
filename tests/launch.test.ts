// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Rafael Arciniegas
// `launch.ts`: the listing, `rename` and `remotes` steps. Tests run the real CLI against the fake gh, which logs every call:
// "nothing written" is proven from writes.log, never from an exit code.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { harness, REPO } from "./fixture";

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
