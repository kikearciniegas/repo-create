// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Rafael Arciniegas
// lib/leaks.ts: the full-history gitleaks scan that gates the private -> public flip. The scanner is the T3 fake (exit code and
// report file are the whole contract); K9 runs the real binary when it is installed.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fakeGitleaks, type GitleaksSpec } from "./fixture.ts";
import { checkRotated, scanMirror } from "../skills/repo-create/scripts/lib/leaks.ts";

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), "repo-create-leaks-test-")));
const PATH0 = process.env.PATH;
afterAll(() => { process.env.PATH = PATH0; rmSync(ROOT, { recursive: true, force: true }); });
let n = 0, bin = "";
beforeEach(() => { bin = join(ROOT, `bin${n++}`); mkdirSync(bin); process.env.PATH = `${bin}:/usr/bin:/bin`; });
const scan = (spec?: GitleaksSpec) => { if (spec) fakeGitleaks(bin, spec); return scanMirror(join(ROOT, "mirror")); };

const SENTINEL = "SENTINEL-SECRET-VALUE";
const f = (i: number) => ({ RuleID: `rule-${i}`, File: `f${i}.txt`, StartLine: i, Commit: `c${i}`, Fingerprint: `c${i}:f${i}.txt:rule-${i}:${i}`, Secret: SENTINEL, Match: SENTINEL });

describe("scanMirror", () => {
  test("K1 exit 0 with [] is clean", () => {
    expect(scan({ exit: 0, report: [] })).toEqual({ verdict: "clean" });
  });
  test("K2 exit 2 with two findings lists them and never the secret", () => {
    const r = scan({ exit: 2, report: [f(1), f(2)] });
    expect(r).toEqual({ verdict: "findings", findings: [
      { fp: "c1:f1.txt:rule-1:1", rule: "rule-1", file: "f1.txt", line: 1, commit: "c1" },
      { fp: "c2:f2.txt:rule-2:2", rule: "rule-2", file: "f2.txt", line: 2, commit: "c2" }] });
    expect(JSON.stringify(r)).not.toContain(SENTINEL);
  });
  test("K3 exit 1 and no report is refused", () => {
    const r = scan({ exit: 1 });
    expect(r.verdict).toBe("refused");
  });
  test("K3 exit 1 is refused even when a report lists findings", () => {
    expect(scan({ exit: 1, report: [f(1)] }).verdict).toBe("refused");
  });
  test("K4 exit 126 is refused", () => {
    expect(scan({ exit: 126, report: [] }).verdict).toBe("refused");
  });
  test("K5 no gitleaks on PATH is refused", () => {
    expect(scan().verdict).toBe("refused");
  });
  test("K6 exit 0 with a garbled report is refused", () => {
    expect(scan({ exit: 0, report: "{not json" }).verdict).toBe("refused");
  });
  test("K7 exit 2 with an empty report is refused", () => {
    expect(scan({ exit: 2, report: [] }).verdict).toBe("refused");
  });
  test("exit 0 with a non-empty report is refused", () => {
    expect(scan({ exit: 0, report: [f(1)] }).verdict).toBe("refused");
  });
  test("the report lives in a temp directory that is removed afterwards", () => {
    const seen = join(ROOT, "seen");
    scan({ exit: 0, report: [], before: `for a in "$@"; do echo "$a"; done > ${seen}` });
    const args = spawnSync("cat", [seen], { encoding: "utf8" }).stdout.split("\n");
    expect(args.slice(0, 2)).toEqual(["git", join(ROOT, "mirror")]);
    for (const a of ["--no-banner", "--redact", "--report-format", "json"]) expect(args).toContain(a);
    expect(args[args.indexOf("--exit-code") + 1]).toBe("2");
    expect(spawnSync("test", ["-e", args[args.indexOf("--report-path") + 1]]).status).not.toBe(0);
  });
});

describe("scanner invocation", () => {
  test("every GITLEAKS_* variable is stripped, --config is explicit, --ignore-gitleaks-allow is passed", () => {
    const seen = join(ROOT, "env-seen");
    process.env.GITLEAKS_CONFIG = "/nonexistent"; process.env.GITLEAKS_ENABLE_RULE = "x";
    try { scan({ exit: 0, report: [], before: `{ for a in "$@"; do echo "ARG $a"; done; env | grep '^GITLEAKS_'; } > ${seen}` }); }
    finally { delete process.env.GITLEAKS_CONFIG; delete process.env.GITLEAKS_ENABLE_RULE; }
    const out = spawnSync("cat", [seen], { encoding: "utf8" }).stdout;
    expect(out).not.toContain("GITLEAKS_");
    expect(out).toContain("ARG --ignore-gitleaks-allow");
    expect(out).toContain("ARG --config");
  });
  test("a scanner that outlives the timeout is refused", () => {
    fakeGitleaks(bin, { exit: 0, report: [], before: "exec sleep 5" });
    const t0 = Date.now(), r = scanMirror(join(ROOT, "mirror"), 300);
    expect(r.verdict).toBe("refused");
    expect(Date.now() - t0).toBeLessThan(3000);
  });
});

describe("checkRotated", () => {
  const fs = [f(1), f(2)].map(x => ({ fp: x.Fingerprint, rule: x.RuleID, file: x.File, line: x.StartLine, commit: x.Commit }));
  const [a, b] = [fs[0].fp, fs[1].fp];
  test("K8 an exact cover is empty", () => { expect(checkRotated(fs, [b, a])).toBe(""); });
  test("K8 an unknown fingerprint is named", () => { expect(checkRotated(fs, [a, b, "zz:unknown"])).toContain("zz:unknown"); });
  test("K8 a duplicate is named", () => { expect(checkRotated(fs, [a, a, b])).toContain(a); });
  test("K8 an uncovered finding is named", () => { expect(checkRotated(fs, [a])).toContain(b); });
});

// A real mirror whose only secret is reachable only from refs/pull/7/head, as GitHub keeps a closed PR's commits.
describe("real gitleaks", () => {
  const git = (cwd: string, ...a: string[]) => {
    const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...a], { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" } });
    if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const TOKEN = ["ghp", "R7qL2xW9mZk4TnB8vC3dF6gHj1sA5pYe0uIo"].join("_");
  // A bare mirror whose only commit carries the line.
  const leakMirror = (name: string, line: string) => {
    const work = join(ROOT, `${name}-w`), mirror = join(ROOT, `${name}.git`);
    mkdirSync(work); git(work, "init"); writeFileSync(join(work, "k.txt"), line);
    git(work, "add", "k.txt"); git(work, "commit", "-m", "leak");
    git(work, "init", "--bare", mirror); git(work, "push", mirror, "HEAD:refs/heads/main");
    return mirror;
  };
  test.skipIf(!Bun.which("gitleaks"))("GITLEAKS_CONFIG and GITLEAKS_CONFIG_TOML cannot turn a finding into clean", () => {
    process.env.PATH = PATH0;
    const mirror = leakMirror("envcfg", `token = "${TOKEN}"\n`);
    const allowAll = join(ROOT, "allow-all.toml");
    const body = "[allowlist]\nregexes = ['''.*''']\n";
    writeFileSync(allowAll, body);
    process.env.GITLEAKS_CONFIG = allowAll;
    process.env.GITLEAKS_CONFIG_TOML = body;
    try { expect(scanMirror(mirror).verdict).toBe("findings"); }
    finally { delete process.env.GITLEAKS_CONFIG; delete process.env.GITLEAKS_CONFIG_TOML; }
  });
  test.skipIf(!Bun.which("gitleaks"))("a committed gitleaks:allow comment does not hide a secret", () => {
    process.env.PATH = PATH0;
    expect(scanMirror(leakMirror("allowc", `token = "${TOKEN}" # gitleaks:allow\n`)).verdict).toBe("findings");
  });
  test.skipIf(!Bun.which("gitleaks"))("real gitleaks finds a secret reachable only from refs/pull/7/head", () => {
    process.env.PATH = PATH0; // the real binary
    const work = join(ROOT, "work"), mirror = join(ROOT, "real.git");
    mkdirSync(work); git(work, "init"); git(work, "commit", "--allow-empty", "-m", "base");
    git(work, "init", "--bare", mirror); git(work, "push", mirror, "main");
    writeFileSync(join(work, "k.txt"), `token = "${["ghp", "R7qL2xW9mZk4TnB8vC3dF6gHj1sA5pYe0uIo"].join("_")}"\n`);
    git(work, "add", "k.txt"); git(work, "commit", "-m", "leak");
    git(work, "push", mirror, "HEAD:refs/pull/7/head");
    const r = scanMirror(mirror);
    expect(r.verdict).toBe("findings");
    if (r.verdict === "findings") expect(r.findings.length).toBe(1);
    git(mirror, "update-ref", "-d", "refs/pull/7/head");
    expect(scanMirror(mirror)).toEqual({ verdict: "clean" });
  });
});
