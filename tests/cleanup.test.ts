// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Rafael Arciniegas
// `cleanup.ts` listing and refusals, and the pure rules in lib/delete.ts. Tests named "CLI:" run the real CLI against
// the fake gh, which logs every call: "nothing written" is proven from writes.log, never from an exit code.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { harness } from "./fixture";
import { ARTIFACT_DAYS, candidates, delArgv, parseKey, readback, refuse, secretKey, type Input } from "../skills/repo-create/scripts/lib/delete.ts";

const ROOT = mkdtempSync(join(tmpdir(), "repo-create-cleanup-test-"));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));
const { cleanupRun } = harness(ROOT);

const DAY = 86400e3;
const ago = (d: number) => new Date(Date.now() - d * DAY).toISOString();
const b64 = (s: string) => ({ content: Buffer.from(s).toString("base64"), encoding: "base64" });
const NOT_FOUND = { __err: "gh: Not Found (HTTP 404)" };
const SHA = "a".repeat(40), OTHER = "b".repeat(40);
/** Everything cleanup reads, all empty: a test overrides what it exercises. */
const EMPTY = {
  branches: [], pulls: [], caches: { total_count: 0, actions_caches: [] }, artifacts: { total_count: 0, artifacts: [] },
  keys: [], deployments: [], envs: { total_count: 0, environments: [] }, envsecrets: { total_count: 0, secrets: [] },
  secrets: { total_count: 0, secrets: [] }, depsecrets: { total_count: 0, secrets: [] }, orgsecrets: { total_count: 0, secrets: [] },
  contents__github_workflows: [], contents__github_dependabot_yml: NOT_FOUND, contents__github_dependabot_yaml: NOT_FOUND,
};
const br = (name: string, sha = SHA, prot = false) => ({ name, protected: prot, commit: { sha } });
const pr = (number: number, ref: string, state: "open" | "closed", sha = SHA) => ({ number, state, head: { ref, sha, repo: { id: 1, full_name: "o/r" } } });
const art = (id: number, name: string, days: number, extra: Record<string, unknown> = {}) => ({ id, name, size_in_bytes: 10, expired: false, created_at: ago(days), ...extra });
const cache = (id: number, ref: string) => ({ id, ref, key: `k${id}`, size_in_bytes: 5, last_accessed_at: ago(1) });
const keysOf = (out: string) => out.split("Listed, never candidates")[0].split("\n").filter((l) => l.startsWith("| ")).map((l) => l.split(" | ")[0].slice(2));
const CALL = /^(api [^ ]+|repo list .*)$/;
const wfWith = (envLine: string) => ({
  contents__github_workflows: [{ name: "d.yml", type: "file", path: ".github/workflows/d.yml" }],
  contents__github_workflows_d_yml: b64(`name: d\non: push\njobs:\n  j:\n    runs-on: ubuntu-latest\n${envLine}    steps:\n      - run: echo\n`),
});

describe("cleanup.ts", () => {
  test("CLI: no flags is a listing: writes nothing, every call is a read, the calls ran", () => {
    const r = cleanupRun(["o/r"], { ...EMPTY, branches: [br("feat/x")], pulls: [pr(1, "feat/x", "closed")], artifacts: { total_count: 1, artifacts: [art(9, "a", 40)] } });
    expect(r.status).toBe(0);
    expect(r.writes).toBe("");
    const lines = r.calls.trim().split("\n");
    expect(lines.length).toBeGreaterThan(5);
    for (const l of lines) expect(l).toMatch(CALL);
    expect(keysOf(r.out)).toContain("branch:feat/x");
  });

  test("CLI: usage without a slug exits 2 and calls nothing", () => {
    const r = cleanupRun([], EMPTY);
    expect(r.status).toBe(2);
    expect(r.calls).toBe("");
    expect(cleanupRun(["not-a-slug"], EMPTY).status).toBe(2);
  });

  test("CLI: branch is a candidate only with a closed PR on the same head and no open PR", () => {
    const r = cleanupRun(["o/r"], { ...EMPTY,
      branches: [br("feat/x"), br("reused"), br("open-pr"), br("both"), br("main"), br("prot", SHA, true), br("nopr")],
      pulls: [pr(1, "feat/x", "closed"), pr(2, "reused", "closed", OTHER), pr(3, "open-pr", "open"), pr(4, "both", "closed"), pr(5, "both", "open"), pr(6, "main", "closed"), pr(7, "prot", "closed")] });
    expect(r.status).toBe(0);
    expect(keysOf(r.out).filter((k) => k.startsWith("branch:"))).toEqual(["branch:feat/x"]);
    expect(r.out).toMatch(/\| branch:nopr \| unknown \|/); // PR-less: listed, not a candidate (its date is unreadable here)
    expect(r.out).toContain("- branch: 1");
  });

  test("CLI: a per-PR cache is a candidate only when its PR is closed", () => {
    const gh = { ...EMPTY, pulls: [pr(7, "a", "closed"), pr(8, "b", "open")],
      caches: { total_count: 4, actions_caches: [cache(1, "refs/pull/7/merge"), cache(2, "refs/pull/8/merge"), cache(3, "refs/pull/99/merge"), cache(4, "refs/heads/main")] } };
    expect(keysOf(cleanupRun(["o/r"], gh).out).filter((k) => k.startsWith("cache:"))).toEqual(["cache:1"]);
  });

  test("CLI: an artifact is a candidate when old, unexpired and not the newest of its name", () => {
    const r = cleanupRun(["o/r"], { ...EMPTY, artifacts: { total_count: 6, artifacts: [
      art(1, "a", 31), art(2, "a", 40), art(3, "b", 31), art(4, "c", 40, { expired: true }), art(5, "c", 50), art(6, "d", 5)] } });
    // a: 2 is older than newest 1; b: only one (newest); c: 4 is expired so 5 is the last usable one, kept; d: too young
    expect(keysOf(r.out).filter((k) => k.startsWith("artifact:"))).toEqual(["artifact:2"]);
  });

  test("CLI: paging reads every page; --delete-all needs the all-pages count", () => {
    // 150 artifacts named "a", ids 1..150, id 1 the newest: 149 candidates, 50 of them only on page 2
    const all = Array.from({ length: 150 }, (_, i) => art(i + 1, "a", 31 + i));
    const gh = { ...EMPTY, artifacts: { total_count: 150, artifacts: all.slice(0, 100) }, artifacts__page2: { total_count: 150, artifacts: all.slice(100) } };
    const r = cleanupRun(["o/r"], gh);
    const ks = keysOf(r.out).filter((k) => k.startsWith("artifact:"));
    expect(ks.length).toBe(149);
    expect(ks).toContain("artifact:150"); // page 2
    expect(r.out).toContain("- artifact: 149");
    const first = cleanupRun(["o/r", "--delete-all", "artifact=99"], gh); // 99 = what page 1 alone would give
    expect(first.status).toBe(2);
    expect(first.out).toContain("live count is 149");
    expect(first.writes).toBe("");
    expect(cleanupRun(["o/r", "--delete-all", "artifact=149"], gh).out).not.toContain("live count");
  });

  test("CLI: unreadable workflows give no env or secret candidate, and --delete env: is refused", () => {
    const base = { ...EMPTY, envs: { total_count: 1, environments: [{ name: "Preview" }] },
      secrets: { total_count: 1, secrets: [{ name: "OLD", created_at: ago(9), updated_at: ago(9) }] } };
    // control: with readable workflows that use neither, both ARE candidates (the check can fail)
    const ok = cleanupRun(["o/r"], { ...base, ...wfWith("") });
    expect(keysOf(ok.out)).toEqual(expect.arrayContaining(["env:Preview", "secret:repo/OLD"]));
    const bad = { ...base, contents__github_workflows: { __err: "gh: Server Error (HTTP 500)" } };
    const r = cleanupRun(["o/r"], bad);
    expect(r.status).toBe(0);
    expect(keysOf(r.out).filter((k) => /^(env|secret):/.test(k))).toEqual([]);
    expect(r.out).toContain("workflows unreadable");
    const d = cleanupRun(["o/r", "--delete", "env:Preview"], bad);
    expect(d.status).toBe(2);
    expect(d.writes).toBe("");
    // a dynamic environment name is unknown too
    expect(keysOf(cleanupRun(["o/r"], { ...base, ...wfWith("    environment: ${{ matrix.e }}\n") }).out)).not.toContain("env:Preview");
    // and an environment a workflow names is used, whatever its case
    expect(keysOf(cleanupRun(["o/r"], { ...base, ...wfWith("    environment: preview\n") }).out)).not.toContain("env:Preview");
  });

  test("CLI: D5 deploy guard: an unnamed environment with a recent deployment is review, an old one a candidate, an unreadable read unknown", () => {
    const base = { ...EMPTY, envs: { total_count: 1, environments: [{ name: "a/b" }] }, ...wfWith("") };
    const dep = (days: number) => [{ id: 1, created_at: ago(days) }];
    const rows = (out: string) => out.split("Listed, never candidates")[1] ?? "";
    // (a) 1 month old: review, never a candidate, delete refused
    const a = cleanupRun(["o/r"], { ...base, deployments: dep(30) });
    expect(keysOf(a.out)).not.toContain("env:a/b");
    expect(rows(a.out)).toMatch(/env:a\/b \| review/);
    const ad = cleanupRun(["o/r", "--delete", "env:a/b"], { ...base, deployments: dep(30) });
    expect(ad.status).toBe(2);
    expect(ad.writes).toBe("");
    // (b) 8 months old, and none at all: candidate
    expect(keysOf(cleanupRun(["o/r"], { ...base, deployments: dep(240) }).out)).toContain("env:a/b");
    expect(keysOf(cleanupRun(["o/r"], { ...base, deployments: [] }).out)).toContain("env:a/b");
    // (c) unreadable, or an unparseable date: unknown, refused
    for (const deployments of [{ __err: "gh: Server Error (HTTP 500)" }, [{ id: 1, created_at: "soon" }]]) {
      const c = cleanupRun(["o/r"], { ...base, deployments });
      expect(keysOf(c.out)).not.toContain("env:a/b");
      expect(rows(c.out)).toMatch(/env:a\/b \| unknown/);
      const cd = cleanupRun(["o/r", "--delete", "env:a/b"], { ...base, deployments });
      expect(cd.status).toBe(2);
      expect(cd.writes).toBe("");
    }
    // the deployments read names the environment whole-URL-encoded, newest first
    expect(a.calls).toContain("api repos/o/r/deployments?environment=a%2Fb&per_page=1");
  });

  test("CLI: a branch that is the base of an open PR is not a candidate (deleting it would close the stacked PR)", () => {
    const gh = { ...EMPTY, branches: [br("a")], pulls: [pr(1, "a", "closed"), { number: 2, state: "open", head: { ref: "b", sha: OTHER }, base: { ref: "a" } }] };
    const r = cleanupRun(["o/r"], gh);
    expect(keysOf(r.out)).not.toContain("branch:a");
    const d = cleanupRun(["o/r", "--delete", "branch:a"], gh);
    expect(d.status).toBe(2);
    expect(d.writes).toBe("");
    // control: without the dependent PR it IS a candidate
    expect(keysOf(cleanupRun(["o/r"], { ...gh, pulls: [pr(1, "a", "closed")] }).out)).toContain("branch:a");
  });

  test("CLI: a closed PR whose head repo is unknown (deleted fork) is no evidence: not a candidate", () => {
    const gh = { ...EMPTY, branches: [br("a")], pulls: [{ number: 1, state: "closed", head: { ref: "a", sha: SHA, repo: null } }] };
    expect(keysOf(cleanupRun(["o/r"], gh).out)).not.toContain("branch:a");
  });

  test("CLI: the newest artifact of a name is judged among unexpired ones: an expired newest leaves the last usable one kept", () => {
    const gh = { ...EMPTY, artifacts: { total_count: 2, artifacts: [art(1, "a", 40), art(2, "a", 35, { expired: true })] } };
    expect(keysOf(cleanupRun(["o/r"], gh).out)).not.toContain("artifact:1");
  });

  test("CLI: a key whose DELETE argv cannot be built refuses the whole run before the first write", () => {
    const gh = { ...EMPTY, pulls: [pr(5, "x", "closed")], caches: { total_count: 1, actions_caches: [cache(11, "refs/pull/5/merge")] },
      envs: { total_count: 1, environments: [{ name: "." }] }, ...wfWith("") };
    const r = cleanupRun(["o/r", "--delete-all", "cache=1", "--delete-all", "env=1"], gh);
    expect(r.status).toBe(2);
    expect(r.writes).toBe(""); // the cache (written first) must not have gone
  });

  test("CLI: an unreadable list is a FAIL line, never a candidate", () => {
    const r = cleanupRun(["o/r"], { ...EMPTY, branches: { __err: "gh: Server Error (HTTP 500)" }, pulls: [pr(1, "feat/x", "closed")] });
    expect(r.status).toBe(0);
    expect(r.out).toContain("branches: FAIL: ");
    expect(keysOf(r.out).filter((k) => k.startsWith("branch:"))).toEqual([]);
  });

  test("CLI: stale key: a branch whose PR is open again refuses the whole run, nothing written", () => {
    const gh = { ...EMPTY, branches: [br("feat/x"), br("feat/y")], pulls: [pr(1, "feat/x", "open"), pr(2, "feat/y", "closed")] };
    const r = cleanupRun(["o/r", "--delete", "branch:feat/y", "--delete", "branch:feat/x"], gh);
    expect(r.status).toBe(2);
    expect(r.out).toContain("branch:feat/x (not a current candidate)");
    expect(r.writes).toBe(""); // feat/y was a live candidate, and still nothing was written
    const g = cleanupRun(["o/r", "--delete", "branch:gone", "--delete", "cache:abc"], gh);
    expect(g.status).toBe(2);
    expect(g.out).toContain("not a key");
    expect(g.writes).toBe("");
  });

  test("CLI: a PR-less stale branch is listed as review, an unreadable date as unknown; never a candidate, never deletable", () => {
    const commit = (d: number) => ({ commit: { committer: { date: ago(d) } } });
    const old = cleanupRun(["o/r"], { ...EMPTY, branches: [br("old")], branch: { name: "old", commit: commit(400) } });
    expect(old.status).toBe(0);
    expect(old.out).toMatch(/\| branch:old \| review \|/);
    expect(old.out).toContain("- branch: 0");
    expect(cleanupRun(["o/r"], { ...EMPTY, branches: [br("young")], branch: { name: "young", commit: commit(5) } }).out).not.toContain("branch:young");
    expect(cleanupRun(["o/r"], { ...EMPTY, branches: [br("mystery")], branch: { __err: "gh: Internal Server Error (HTTP 500)" } }).out).toMatch(/\| branch:mystery \| unknown \|/); // the per-branch read fails (an HTTP 500, not a 404)
    // a branch with any PR is not PR-less: no review row
    expect(cleanupRun(["o/r"], { ...EMPTY, branches: [br("old")], pulls: [pr(1, "old", "open")], branch: { commit: commit(400) } }).out).not.toContain("branch:old");
    for (const k of ["branch:old", "branch:mystery"]) {
      const d = cleanupRun(["o/r", "--delete", k], { ...EMPTY, branches: [br("old"), br("mystery")], branch: { commit: commit(400) } });
      expect(d.status).toBe(2);
      expect(d.out).toContain("not a current candidate");
      expect(d.writes).toBe("");
    }
  });

  test("CLI: unknown secrets and keys are listed as unknown, org secrets by name; none deletable", () => {
    const gh = { ...EMPTY, ...wfWith("    env:\n      X: ${{ secrets[matrix.s] }}\n"),
      secrets: { total_count: 1, secrets: [{ name: "DYN", created_at: ago(9), updated_at: ago(9) }] },
      orgsecrets: { total_count: 1, secrets: [{ name: "ORG_ONE", created_at: ago(9), updated_at: ago(9) }] },
      keys: [{ id: 4, title: "nolast" }] };
    const r = cleanupRun(["o/r"], gh);
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/\| secret:repo\/DYN \| unknown \|/);
    expect(r.out).toMatch(/\| key:4 \| unknown \|/);
    expect(r.out).toMatch(/organization secrets \(never candidates\): ORG_ONE/);
    const d = cleanupRun(["o/r", "--delete", "secret:repo/DYN", "--delete", "key:4"], gh);
    expect(d.status).toBe(2);
    expect(d.writes).toBe("");
  });

  test("CLI: an unreadable organization-secrets read is a FAIL line, and does not block repo candidates", () => {
    const r = cleanupRun(["o/r"], { ...EMPTY, ...wfWith(""), secrets: { total_count: 1, secrets: [{ name: "OLD", created_at: ago(9), updated_at: ago(9) }] }, orgsecrets: { __err: "gh: Server Error (HTTP 500)" } });
    expect(r.status).toBe(0);
    expect(r.out).toContain("organization secrets: FAIL: ");
    expect(keysOf(r.out)).toContain("secret:repo/OLD");
  });

  test("CLI: --delete-all with the wrong N refuses, nothing written", () => {
    const gh = { ...EMPTY, artifacts: { total_count: 2, artifacts: [art(1, "a", 31), art(2, "a", 40)] } };
    const r = cleanupRun(["o/r", "--delete-all", "artifact=2"], gh); // live count is 1
    expect(r.status).toBe(2);
    expect(r.out).toContain("artifact=2 (live count is 1)");
    expect(r.writes).toBe("");
    expect(cleanupRun(["o/r", "--delete-all", "artifact=x"], gh).status).toBe(2);
    expect(cleanupRun(["o/r", "--delete-all", "bogus=1"], gh).status).toBe(2);
  });
});

describe("cleanup.ts deletes", () => {
  const emptyColl = (k: string) => ({ total_count: 0, [k]: [] });
  /** One candidate of each kind; every write swaps that collection to its empty answer. */
  const ONE_EACH = { ...EMPTY, ...wfWith(""),
    branches: [br("feat/a b")], branches__after: [], pulls: [pr(1, "feat/a b", "closed"), pr(7, "p", "closed")],
    caches: { total_count: 1, actions_caches: [cache(11, "refs/pull/7/merge")], __after: emptyColl("actions_caches") },
    artifacts: { total_count: 2, artifacts: [art(1, "a", 31), art(2, "a", 40)], __after: { total_count: 1, artifacts: [art(1, "a", 31)] } },
    envs: { total_count: 1, environments: [{ name: "Preview" }], __after: emptyColl("environments") },
    secrets: { total_count: 1, secrets: [{ name: "OLD", value: "SENTINEL", created_at: ago(9), updated_at: ago(9) }], __after: emptyColl("secrets") },
    keys: [{ id: 5, title: "k", last_used: null }], keys__after: [] };
  const KEYS = ["branch:feat/a b", "cache:11", "artifact:2", "env:Preview", "secret:repo/OLD", "key:5"];
  const wlines = (w: string) => w.trim().split("\n").map((l) => l.trim());

  test("CLI: one of each kind: exactly the six DELETE paths, each read back as gone, exit 0; no secret value is printed", () => {
    const r = cleanupRun(["o/r", ...KEYS.flatMap((k) => ["--delete", k])], ONE_EACH);
    expect(wlines(r.writes)).toEqual([
      "WRITE DELETE repos/o/r/git/refs/heads/feat/a%20b", "WRITE DELETE repos/o/r/actions/caches/11", "WRITE DELETE repos/o/r/actions/artifacts/2",
      "WRITE DELETE repos/o/r/actions/secrets/OLD", "WRITE DELETE repos/o/r/environments/Preview", "WRITE DELETE repos/o/r/keys/5"]);
    for (const k of KEYS) expect(r.out).toContain(`| ${k} | gone |`);
    expect(r.status).toBe(0);
    expect(r.out).not.toContain("SENTINEL");
    expect(cleanupRun(["o/r"], ONE_EACH).out).not.toContain("SENTINEL"); // the listing too
  });

  test("CLI: a DELETE that exits 0 while the item stays listed is FAILED: still present, exit 1", () => {
    const { artifacts, ...rest } = ONE_EACH;
    const r = cleanupRun(["o/r", "--delete", "artifact:2"], { ...rest, artifacts: { total_count: 2, artifacts: [art(1, "a", 31), art(2, "a", 40)] } });
    expect(r.status).toBe(1);
    expect(r.out).toContain("| artifact:2 | FAILED: still present |");
    expect(wlines(r.writes)).toEqual(["WRITE DELETE repos/o/r/actions/artifacts/2"]);
  });

  test("CLI: a renamed repo still gets its branch candidates (a PR is judged by head repo id, not by the typed slug)", () => {
    const p = { number: 1, state: "closed", head: { ref: "feat/x", sha: SHA, repo: { id: 1, full_name: "o/renamed" } } };
    const r = cleanupRun(["o/r"], { ...EMPTY, branches: [br("feat/x")], pulls: [p] });
    expect(keysOf(r.out)).toContain("branch:feat/x");
  });

  test("CLI: a read-back that is not gone stops the later kinds", () => {
    const { artifacts, ...rest } = ONE_EACH;
    const r = cleanupRun(["o/r", "--delete", "artifact:2", "--delete", "env:Preview"], { ...rest, artifacts: { total_count: 2, artifacts: [art(1, "a", 31), art(2, "a", 40)] } });
    expect(r.status).toBe(1);
    expect(r.out).toContain("| artifact:2 | FAILED: still present |");
    expect(r.out).toContain("| env:Preview | not attempted |");
    expect(wlines(r.writes)).toEqual(["WRITE DELETE repos/o/r/actions/artifacts/2"]);
  });

  test("CLI: a failed write prints FAILED exactly once", () => {
    const r = cleanupRun(["o/r", "--delete", "artifact:2"], { ...ONE_EACH, artifacts: { ...ONE_EACH.artifacts, __wfail: "gh: boom (HTTP 500)" } });
    expect(r.status).toBe(1);
    expect(r.out.match(/FAILED/g)!.length).toBe(1);
  });

  test("CLI: a failed DELETE stops the run: later items and kinds are not attempted, earlier ones are read back", () => {
    const gh = { ...ONE_EACH, artifacts: { ...ONE_EACH.artifacts, __wfail: "gh: boom (HTTP 500)" } };
    const r = cleanupRun(["o/r", "--delete", "cache:11", "--delete", "artifact:2", "--delete", "env:Preview"], gh);
    expect(r.status).toBe(1);
    expect(r.out).toContain("| cache:11 | gone |");
    expect(r.out).toContain("| artifact:2 | FAILED: gh: boom (HTTP 500) |");
    expect(wlines(r.writes)).toEqual(["WRITE DELETE repos/o/r/actions/caches/11", "WRITE DELETE repos/o/r/actions/artifacts/2"]); // env never attempted
    // the same endpoint failing on its first item: the second item of that kind is not attempted
    const two = { ...EMPTY, artifacts: { total_count: 3, artifacts: [art(1, "a", 31), art(2, "a", 40), art(3, "a", 50)], __wfail: "gh: boom" } };
    expect(wlines(cleanupRun(["o/r", "--delete-all", "artifact=2"], two).writes)).toEqual(["WRITE DELETE repos/o/r/actions/artifacts/2"]);
  });

  test("CLI: a kind whose source is unreadable refuses --delete-all <kind>=0 and named keys, nothing written", () => {
    const wfBad = { ...ONE_EACH, contents__github_workflows: { __err: "gh: Server Error (HTTP 500)" } };
    for (const args of [["--delete-all", "env=0"], ["--delete-all", "secret=0"], ["--delete", "env:Preview"]]) {
      const r = cleanupRun(["o/r", ...args], wfBad);
      expect(r.status).toBe(2);
      expect(r.out).toContain("unreadable");
      expect(r.writes).toBe("");
    }
    const keysBad = cleanupRun(["o/r", "--delete-all", "key=0"], { ...ONE_EACH, keys: { __err: "gh: Server Error (HTTP 500)" } });
    expect(keysBad.status).toBe(2);
    expect(keysBad.writes).toBe("");
    // control: the same request with everything readable goes through (exit 0, empty set)
    expect(cleanupRun(["o/r", "--delete-all", "env=1"], ONE_EACH).status).toBe(0);
    expect(cleanupRun(["o/r", "--delete-all", "key=1"], ONE_EACH).status).toBe(0);
  });

  test("CLI: the same key named twice is one DELETE", () => {
    const r = cleanupRun(["o/r", "--delete", "artifact:2", "--delete", "artifact:2"], ONE_EACH);
    expect(r.status).toBe(0);
    expect(wlines(r.writes)).toEqual(["WRITE DELETE repos/o/r/actions/artifacts/2"]);
    const both = cleanupRun(["o/r", "--delete", "artifact:2", "--delete-all", "artifact=1"], ONE_EACH);
    expect(wlines(both.writes)).toEqual(["WRITE DELETE repos/o/r/actions/artifacts/2"]);
  });

  test("CLI: within one kind, the first failure stops the rest: earlier gone, failing FAILED, later not attempted and not written", () => {
    const four = [art(1, "a", 31), art(2, "a", 40), art(3, "a", 50), art(4, "a", 60)]; // candidates 2, 3, 4
    const gh = { ...EMPTY, artifacts: { total_count: 4, artifacts: four, __after: { total_count: 3, artifacts: [four[0], four[2], four[3]] } }, artifacts__wfail_3: "gh: boom (HTTP 500)" };
    const r = cleanupRun(["o/r", "--delete-all", "artifact=3"], gh);
    expect(r.status).toBe(1);
    expect(r.out).toContain("| artifact:2 | gone |");
    expect(r.out).toContain("| artifact:3 | FAILED: gh: boom (HTTP 500) |");
    expect(r.out).toContain("| artifact:4 | not attempted |");
    expect(wlines(r.writes)).toEqual(["WRITE DELETE repos/o/r/actions/artifacts/2", "WRITE DELETE repos/o/r/actions/artifacts/3"]);
  });

  test("CLI: when the run stops, every key never attempted gets a `not attempted` row", () => {
    const gh = { ...ONE_EACH, artifacts: { ...ONE_EACH.artifacts, __wfail: "gh: boom" } };
    const r = cleanupRun(["o/r", ...KEYS.flatMap((k) => ["--delete", k])], gh);
    expect(r.status).toBe(1);
    for (const k of ["secret:repo/OLD", "env:Preview", "key:5"]) expect(r.out).toContain(`| ${k} | not attempted |`);
    expect(r.out).not.toContain("| artifact:2 | not attempted |"); // it was attempted (and FAILED)
  });

  test("CLI: secrets are deleted before environments (an environment takes its secrets with it)", () => {
    const r = cleanupRun(["o/r", "--delete-all", "env=1", "--delete-all", "secret=1"], ONE_EACH);
    expect(r.status).toBe(0);
    expect(wlines(r.writes)).toEqual(["WRITE DELETE repos/o/r/actions/secrets/OLD", "WRITE DELETE repos/o/r/environments/Preview"]);
  });

  test("CLI: read-back of page 2 is real: a no-op DELETE of a page-2 item is FAILED", () => {
    const all = Array.from({ length: 150 }, (_, i) => art(i + 1, "a", 31 + i));
    const gh = { ...EMPTY, artifacts: { total_count: 150, artifacts: all.slice(0, 100) }, artifacts__page2: { total_count: 150, artifacts: all.slice(100) } };
    const r = cleanupRun(["o/r", "--delete", "artifact:150"], gh);
    expect(r.out).toContain("| artifact:150 | FAILED: still present |");
    expect(r.status).toBe(1);
  });

  test("CLI: read-back pages the whole collection: an item deleted from page 2 reads back gone", () => {
    const all = Array.from({ length: 150 }, (_, i) => art(i + 1, "a", 31 + i)); // id 1 newest; 149 candidates, ids 101..150 on page 2
    const gh = { ...EMPTY, artifacts: { total_count: 150, artifacts: all.slice(0, 100), __after: { total_count: 149, artifacts: all.slice(0, 100) } }, artifacts__page2: { total_count: 150, artifacts: all.slice(100) } };
    const r = cleanupRun(["o/r", "--delete", "artifact:150"], gh);
    expect(r.out).toContain("| artifact:150 | gone |");
    expect(r.status).toBe(0);
  });

  test("CLI: read-back is UNVERIFIED when the collection cannot be re-read, exit 1", () => {
    const { artifacts, ...rest } = ONE_EACH;
    const r = cleanupRun(["o/r", "--delete", "artifact:2"], { ...rest, artifacts: { total_count: 2, artifacts: [art(1, "a", 31), art(2, "a", 40)], __after: { __err: "x" } } });
    expect(r.status).toBe(1);
    expect(r.out).toContain("| artifact:2 | UNVERIFIED: ");
  });
});

describe("lib/delete.ts", () => {
  const now = new Date();
  const base: Input = { slug: "o/r", repoId: 1, defaultBranch: "main", now, branches: [], pulls: [], caches: [], artifacts: [], envs: [], keys: [], secrets: [], wf: [] };

  test("secretKey: an environment name keeps every character: \"x\\r\" is not environment x", () => {
    expect(secretKey({ scope: "environment x", name: "S" } as any)).toBe("secret:env:x/S");
    expect(secretKey({ scope: "environment x\r", name: "S" } as any)).not.toBe("secret:env:x/S");
  });

  test("parseKey: one parser for every kind, and only the printed shapes", () => {
    expect(parseKey("branch:feat/x")).toEqual({ kind: "branch", id: "feat/x" });
    expect(parseKey("secret:env:Preview/TOKEN")).toEqual({ kind: "secret", id: "env:Preview/TOKEN" });
    for (const bad of ["", "branch", "branch:", "cache:abc", "key:1.5", "bogus:1", "secret:TOKEN", "secret:org/TOKEN"]) expect(parseKey(bad)).toBeNull();
  });

  test("delArgv: scoped paths, encoded per segment, never a dot segment", () => {
    expect(delArgv("o/r", "branch:feat/a b")).toEqual(["api", "-X", "DELETE", "repos/o/r/git/refs/heads/feat/a%20b"]);
    expect(delArgv("o/r", "cache:5")[3]).toBe("repos/o/r/actions/caches/5");
    expect(delArgv("o/r", "env:Pre view")[3]).toBe("repos/o/r/environments/Pre%20view");
    expect(delArgv("o/r", "secret:repo/A")[3]).toBe("repos/o/r/actions/secrets/A");
    expect(delArgv("o/r", "secret:dependabot/A")[3]).toBe("repos/o/r/dependabot/secrets/A");
    expect(delArgv("o/r", "secret:env:Preview/A")[3]).toBe("repos/o/r/environments/Preview/secrets/A");
    // an environment name is one segment: `/` is %2F, so it can never address a sub-resource
    expect(delArgv("o/r", "env:a/secrets/B")[3]).toBe("repos/o/r/environments/a%2Fsecrets%2FB");
    expect(delArgv("o/r", "env:a/b")[3]).toBe("repos/o/r/environments/a%2Fb");
    expect(delArgv("o/r", "secret:env:a/b/S")[3]).toBe("repos/o/r/environments/a%2Fb/secrets/S");
    expect(() => delArgv("o/r", "env:..")).toThrow();
    expect(() => delArgv("o/r", "env:.")).toThrow();
    expect(() => delArgv("o/r", "branch:a/../b")).toThrow();
    expect(() => delArgv("o/r", "nonsense")).toThrow();
  });

  test("deploy keys: null last_used and an old date are candidates; a missing field is unknown", () => {
    const keys = [{ id: 1, title: "a", last_used: null }, { id: 2, title: "b", last_used: ago(400) }, { id: 3, title: "c", last_used: ago(5) }, { id: 4, title: "d" }];
    expect(candidates({ ...base, keys }).map((c) => c.key)).toEqual(["key:1", "key:2"]);
  });

  test("secrets: only `unused` in repo, dependabot and environment scope", () => {
    const s = (scope: string, used: string) => ({ scope, name: "N", updated: ago(1), used });
    const c = candidates({ ...base, secrets: [s("repo", "unused"), s("dependabot", "unused"), s("environment Preview", "unused"), s("repo", "used"), s("repo", "unknown (dynamic: x)"), s("org (visible here)", "not referenced here")] });
    expect(c.map((x) => x.key)).toEqual(["secret:repo/N", "secret:dependabot/N", "secret:env:Preview/N"]);
  });

  test("a closed PR from a fork is no evidence about this repo's branch", () => {
    const p = { number: 1, state: "closed", head: { ref: "x", sha: SHA, repo: { id: 2, full_name: "someone/r" } } };
    expect(candidates({ ...base, branches: [br("x")], pulls: [p] })).toEqual([]);
  });

  test("refuse: empty only when every key is live and every count equals", () => {
    const live = candidates({ ...base, artifacts: [art(1, "a", 40), art(2, "a", 31)] });
    expect(live.map((c) => c.key)).toEqual(["artifact:1"]);
    expect(refuse(["artifact:1"], live, [["artifact", 1]])).toBe("");
    expect(refuse(["artifact:2"], live)).toContain("not a current candidate");
    expect(refuse([], live, [["artifact", 2]])).toContain("live count is 1");
    expect(ARTIFACT_DAYS).toBe(30);
  });

  test("readback: gone, still present, unverified", () => {
    expect(readback(["a", "b"], new Set(["b"]))).toEqual([{ key: "a", verdict: "gone" }, { key: "b", verdict: "FAILED: still present" }]);
    expect(readback(["a"], { err: "boom\nmore" })).toEqual([{ key: "a", verdict: "UNVERIFIED: boom" }]);
  });
});
