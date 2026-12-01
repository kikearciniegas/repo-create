// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Rafael Arciniegas
// lib/clones.ts: finds local clones under configured roots and PRINTS `git remote set-url` commands. Real git in temp dirs;
// the module must never write another checkout, so C6 compares HEAD, status and .git/config bytes before and after.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
const ROOT = realpathSync(mkdtempSync(join(tmpdir(), "repo-create-clones-test-")));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));
process.env.GIT_CONFIG_GLOBAL = "/dev/null";
process.env.GIT_CONFIG_SYSTEM = "/dev/null";
process.env.HOME = ROOT;
const { configuredRoots, findClones, remoteCommands, remotesReport } = await import("../skills/repo-create/scripts/lib/clones.ts");

const git = (cwd: string, ...a: string[]) => {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...a], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  return r.stdout;
};
let n = 0;
/** A checkout under `parent` (default ROOT) with one commit and the given remotes (name -> url). */
const mk = (remotes: Record<string, string>, parent = ROOT) => {
  const d = join(parent, `c${n++}`);
  mkdirSync(d, { recursive: true });
  git(d, "init", "-q");
  git(d, "commit", "-q", "--allow-empty", "-m", "i");
  for (const [k, v] of Object.entries(remotes)) git(d, "remote", "add", k, v);
  return d;
};
const gd = (d: string) => join(d, ".git");

describe("lib/clones.ts", () => {
  const rf = join(ROOT, "roots");
  beforeEach(() => { process.env.REPO_CREATE_ROOTS_FILE = rf; });

  test("C1 the roots file: ~/ expanded, comments and blanks skipped; no file gives []", () => {
    writeFileSync(rf, `# mine\n\n~/code\n  /abs/two  \n  # indented comment\n`);
    expect(configuredRoots()).toEqual([`${ROOT}/code`, "/abs/two"]);
    process.env.REPO_CREATE_ROOTS_FILE = join(ROOT, "absent");
    expect(configuredRoots()).toEqual([]);
  });

  test("C2 a main checkout with a linked worktree gives ONE git dir and ONE command", () => {
    const base = join(ROOT, "base2"); mkdirSync(base);
    const main = mk({ origin: "https://github.com/o/old" }, base);
    git(main, "worktree", "add", "-q", join(base, "wt"), "-b", "other");
    const f = findClones([base]);
    expect(f.gitDirs).toEqual([gd(main)]);
    expect(remoteCommands(f.gitDirs, "o/old", "o/new").lines).toEqual([`git --git-dir=${gd(main)} remote set-url origin https://github.com/o/new`]);
  });

  test("C3 each of the five URL forms gives the exact expected line", () => {
    const old = "o/old", nu = "o/new";
    const forms: [string, string][] = [
      [`https://github.com/${old}`, `https://github.com/${nu}`],
      [`https://github.com/${old}.git`, `https://github.com/${nu}.git`],
      [`git@github.com:${old}`, `git@github.com:${nu}`],
      [`git@github.com:${old}.git`, `git@github.com:${nu}.git`],
      [`ssh://git@github.com/${old}.git`, `ssh://git@github.com/${nu}.git`],
    ];
    for (const [from, to] of forms) {
      const d = mk({ origin: from });
      expect(remoteCommands([gd(d)], old, nu).lines).toEqual([`git --git-dir=${gd(d)} remote set-url origin ${to}`]);
    }
  });

  test("C4 non-matches give nothing: another owner, a prefix decoy, a non-github host", () => {
    const d = mk({ a: "https://github.com/p/old", b: "https://github.com/o/old-extra", d: "https://gitlab.com/o/old", e: "git@github.com:o/old-extra.git", f: "https://github.com/o/old/x" });
    expect(remoteCommands([gd(d)], "o/old", "o/new").lines).toEqual([]);
  });

  test("C4b the slug matches case-insensitively, and the new URL keeps its form", () => {
    const d = mk({ origin: "https://github.com/o/OLD", up: "git@github.com:O/old.git" });
    expect(remoteCommands([gd(d)], "o/old", "o/new").lines).toEqual([
      `git --git-dir=${gd(d)} remote set-url origin https://github.com/o/new`,
      `git --git-dir=${gd(d)} remote set-url up git@github.com:o/new.git`,
    ]);
  });

  test("C5 a matching pushurl gets --push", () => {
    const d = mk({ origin: "https://github.com/o/old" });
    git(d, "remote", "set-url", "--push", "origin", "git@github.com:o/old.git");
    expect(remoteCommands([gd(d)], "o/old", "o/new").lines).toEqual([
      `git --git-dir=${gd(d)} remote set-url origin https://github.com/o/new`,
      `git --git-dir=${gd(d)} remote set-url --push origin git@github.com:o/new.git`,
    ]);
  });

  test("C6 never writes: HEAD, status and .git/config bytes are identical before and after remotesReport", () => {
    const base = join(ROOT, "base6"); mkdirSync(base);
    const main = mk({ origin: "https://github.com/o/old" }, base);
    const wt = join(base, "wt");
    git(main, "worktree", "add", "-q", wt, "-b", "other");
    writeFileSync(join(wt, "dirty.txt"), "uncommitted\n");
    writeFileSync(join(main, "untracked.txt"), "x\n");
    const sep = mk({ origin: "git@github.com:o/old.git" }, base);
    writeFileSync(rf, `${base}\n`);
    const snap = () => [main, wt, sep].map((d) => [git(d, "rev-parse", "HEAD"), git(d, "symbolic-ref", "HEAD"), git(d, "status", "--porcelain"),
      readFileSync(join(git(d, "rev-parse", "--path-format=absolute", "--git-common-dir").trim(), "config"), "utf8")]);
    const before = snap();
    const text = remotesReport("o/old", "o/new");
    expect(text).toContain("remote set-url");
    expect(snap()).toEqual(before);
    expect(before[1][1].trim()).toBe("refs/heads/other");
  });

  test("C7 the report names every root, the depth, an unreadable root and 'other machines: not checked'; no roots says none configured", () => {
    const base = join(ROOT, "base7"); mkdirSync(base);
    mk({ origin: "https://github.com/o/old" }, base);
    const gone = join(ROOT, "no-such-root");
    writeFileSync(rf, `${base}\n${gone}\n`);
    const t = remotesReport("o/old", "o/new");
    expect(t).toContain(base);
    expect(t).toContain(gone);
    expect(t).toMatch(/Unreadable.*no-such-root/s);
    expect(t).toMatch(/depth 6/);
    expect(t).toContain("other machines: not checked");
    process.env.REPO_CREATE_ROOTS_FILE = join(ROOT, "absent");
    const none = remotesReport("o/old", "o/new");
    expect(none).toMatch(/no clone roots are configured/i);
    expect(none).toContain("other machines: not checked");
  });

  test("C8 a clone inside node_modules and one deeper than 6 are not found; one at depth 6 is", () => {
    const base = join(ROOT, "base8"); mkdirSync(base);
    const inNm = mk({}, join(base, "node_modules", "pkg"));
    const at6 = mk({}, join(base, "a", "b", "c", "d", "e"));      // base/a/b/c/d/e/cN = 6 levels below base
    const at7 = mk({}, join(base, "a", "b", "c", "d", "e", "f")); // 7 levels
    const f = findClones([base]).gitDirs;
    expect(f).toContain(gd(at6));
    expect(f).not.toContain(gd(at7));
    expect(f).not.toContain(gd(inNm));
  });

  test("C9 with several urls of one kind the printed command names the old url as an anchored pattern; running it in a copy changes only that url", () => {
    const base = join(ROOT, "base9"); mkdirSync(base);
    const d = mk({ origin: "https://example.com/other/thing" }, base);
    git(d, "config", "--add", "remote.origin.url", "https://github.com/o/old");
    git(d, "config", "--add", "remote.origin.url", "https://github.com/o/old.git");
    const { lines } = remoteCommands([gd(d)], "o/old", "o/new");
    expect(lines.length).toBe(2);
    expect(lines.every((l) => /'\^[^']*\$'$/.test(l))).toBe(true);
    const copy = join(base, "copy"); cpSync(d, copy, { recursive: true });
    for (const l of lines) {
      const r = spawnSync("sh", ["-c", l.replaceAll(gd(d), gd(copy))], { encoding: "utf8" });
      expect(r.status).toBe(0);
    }
    expect(git(copy, "config", "--get-all", "remote.origin.url").trim().split("\n")).toEqual(["https://example.com/other/thing", "https://github.com/o/new", "https://github.com/o/new.git"]);
    expect(git(d, "config", "--get-all", "remote.origin.url").trim().split("\n")[0]).toBe("https://example.com/other/thing");
  });

  test("C9 several pushurls: the same anchored form with --push", () => {
    const base = join(ROOT, "base9p"); mkdirSync(base);
    const d = mk({ origin: "https://github.com/o/old" }, base);
    git(d, "config", "--add", "remote.origin.pushurl", "ssh://example.com/x");
    git(d, "config", "--add", "remote.origin.pushurl", "git@github.com:o/old.git");
    const { lines } = remoteCommands([gd(d)], "o/old", "o/new");
    const push = lines.filter((l) => l.includes("--push"));
    expect(push.length).toBe(1);
    const copy = join(base, "copy"); cpSync(d, copy, { recursive: true });
    expect(spawnSync("sh", ["-c", push[0].replaceAll(gd(d), gd(copy))], { encoding: "utf8" }).status).toBe(0);
    expect(git(copy, "config", "--get-all", "remote.origin.pushurl").trim().split("\n")).toEqual(["ssh://example.com/x", "git@github.com:o/new.git"]);
  });

  test("C10 a checkout whose common git dir cannot be read is listed as unreadable, not dropped", () => {
    const base = join(ROOT, "base10"); mkdirSync(join(base, "broken"), { recursive: true });
    writeFileSync(join(base, "broken", ".git"), "gitdir: /nonexistent/nowhere\n");
    const f = findClones([base]);
    expect(f.gitDirs).toEqual([]);
    expect(f.unreadable).toContain(join(base, "broken"));
  });
});
