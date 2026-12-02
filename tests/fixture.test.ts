// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Rafael Arciniegas
// Self-tests of the fake `gh`, `fakeGitleaks` and `harness().session` that tests/launch.test.ts and
// tests/transfer.test.ts build on. Several behaviours the fake models are ASSUMPTIONS about GitHub (plan 3c, "Unverified").
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { ENV, fakeGitleaks, harness } from "./fixture";

const ROOT = mkdtempSync(join(tmpdir(), "repo-create-fixture-test-"));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));
const { session } = harness(ROOT);

// A script the session runs: it executes its args as a command (found through the session's PATH) and forwards the result.
const PROBE = join(ROOT, "probe.ts");
writeFileSync(PROBE, `import { spawnSync } from "node:child_process";
const [c, ...a] = process.argv.slice(2);
const r = spawnSync(c, a, { stdio: ["inherit", "inherit", "inherit"] });
process.exit(r.status ?? 99);
`);
const get = (s: ReturnType<typeof session>, p: string) => s.run(["gh", "api", p]).out;
const B = (n: number) => ({ id: 1, full_name: "o/r", n });

describe("fixture: sequenced GETs", () => {
  test("F1 the nth GET answers the nth body; the last repeats", () => {
    const s = session(PROBE, { repo__seq: [B(1), B(2)] });
    expect([1, 2, 3].map((i) => JSON.parse(get(s, "repos/o/r")).n)).toEqual([1, 2, 2]);
  });
  test("F2 a second session starts its sequence at 1", () => {
    const a = session(PROBE, { repo__seq: [B(1), B(2)] }), b = session(PROBE, { repo__seq: [B(1), B(2)] });
    get(a, "repos/o/r"); get(a, "repos/o/r");
    expect(JSON.parse(get(b, "repos/o/r")).n).toBe(1);
    expect(a.dir).not.toBe(b.dir);
  });
  test("a sequenced body can be an error", () => {
    const s = session(PROBE, { repo__seq: [B(1), { __err: "gh: Boom (HTTP 500)" }] });
    get(s, "repos/o/r");
    const r = s.run(["gh", "api", "repos/o/r"]);
    expect([r.status, r.out]).toEqual([1, "gh: Boom (HTTP 500)"]);
  });
});

describe("fixture: sessions and writes", () => {
  test("F3 two runs in one session append to the same writes.log", () => {
    const s = session(PROBE, {});
    s.run(["gh", "api", "-X", "PATCH", "repos/o/r", "-f", "a=1"]);
    const r = s.run(["gh", "api", "-X", "PUT", "repos/o/r/x", "-f", "b=2"]);
    expect(r.writes.trim().split("\n")).toEqual(["WRITE PATCH repos/o/r -f a=1", "WRITE PUT repos/o/r/x -f b=2"]);
    expect(readFileSync(join(s.dir, "gh/writes.log"), "utf8")).toBe(r.writes);
  });
  test("F4 a write applies repo__after and byid__after; the alias and the id answer the new body", () => {
    const after = { id: 1, full_name: "o/prod", name: "prod" };
    const s = session(PROBE, { repo__after: after, byid: { id: 1, full_name: "o/r" }, byid__after: after }, { alias: { "o/prod": "r" } });
    const pre = s.run(["gh", "api", "repos/o/prod"]); // the new slug does not exist before the rename (changed from round 0, which served it early)
    expect([pre.status, pre.out]).toEqual([1, "gh: Not Found (HTTP 404)"]);
    s.run(["gh", "api", "-X", "PATCH", "repos/o/r", "-f", "name=prod"]);
    expect(JSON.parse(get(s, "repos/o/r")).full_name).toBe("o/prod");
    expect(JSON.parse(get(s, "repos/o/prod")).full_name).toBe("o/prod");
    expect(JSON.parse(get(s, "repositories/1")).full_name).toBe("o/prod");
  });
  test("F5 a write with no __after exits 0, is logged, and changes nothing", () => {
    const s = session(PROBE, {});
    const before = get(s, "repos/o/r");
    const r = s.run(["gh", "api", "-X", "PATCH", "repos/o/r", "-f", "visibility=public"]);
    expect(r.status).toBe(0);
    expect(r.writes).toContain("WRITE PATCH repos/o/r -f visibility=public");
    expect(get(s, "repos/o/r")).toBe(before);
  });
  test("F8 negative control: `gh repo rename` is a call, never a write, and exits 9", () => {
    const s = session(PROBE, {});
    const r = s.run(["gh", "repo", "rename", "x", "y"]);
    expect(r.status).toBe(9);
    expect(r.calls).toContain("repo rename x y");
    expect(r.writes).toBe("");
  });
});

describe("fixture: round 1 (writes end sequences, 404s, write responses)", () => {
  test("I1 a write that applies __after ends the key's sequence (and byid's): the next GET is the written body", () => {
    const s = session(PROBE, { repo__seq: [B(1), B(2)], repo__after: B(9), byid__seq: [B(1), B(2)], byid__after: B(9) });
    expect(JSON.parse(get(s, "repos/o/r")).n).toBe(1);
    s.run(["gh", "api", "-X", "PATCH", "repos/o/r", "-f", "x=1"]);
    expect(JSON.parse(get(s, "repos/o/r")).n).toBe(9);
    expect(JSON.parse(get(s, "repositories/1")).n).toBe(9);
  });
  test("I1 without a write the sequence still advances; a write with no __after leaves it alone", () => {
    const s = session(PROBE, { repo__seq: [B(1), B(2)] });
    get(s, "repos/o/r");
    s.run(["gh", "api", "-X", "PATCH", "repos/o/r", "-f", "x=1"]);
    expect(JSON.parse(get(s, "repos/o/r")).n).toBe(2);
  });
  test("I2 a missing route or file fails like gh: exit 1, stderr says HTTP 404", () => {
    const s = session(PROBE, {});
    for (const p of ["repos/o/nope", "repos/o/r/no-such-route", "repos/o/r/actions/runs"]) {
      const r = s.run(["gh", "api", p]);
      expect([r.status, r.out]).toEqual([1, "gh: Not Found (HTTP 404)"]);
    }
  });
  test("I2 the alias is off until the rename write is applied, then both slugs answer", () => {
    const s = session(PROBE, { repo__after: { id: 1, full_name: "o/prod" } }, { alias: { "o/prod": "r" } });
    expect(s.run(["gh", "api", "repos/o/prod"]).status).toBe(1);
    s.run(["gh", "api", "-X", "PATCH", "repos/o/r", "-f", "name=prod"]);
    expect(s.run(["gh", "api", "repos/o/prod"]).status).toBe(0);
  });
  test("a write prints its `<key>__resp` body (a 202 transfer body), nothing when none is given", () => {
    const s = session(PROBE, { transfer__resp: { id: 7, full_name: "o/r" } });
    expect(JSON.parse(s.run(["gh", "api", "-X", "POST", "repos/o/r/transfer", "-f", "new_owner=acme"]).out).id).toBe(7);
    expect(s.run(["gh", "api", "-X", "PATCH", "repos/o/r", "-f", "a=1"]).out).toBe("");
  });
});

describe("fixture: routes", () => {
  test("defaults: forks_count and permissions on REPO, byid is REPO, other-owner repos are 404", () => {
    const s = session(PROBE, {});
    const r = JSON.parse(get(s, "repos/o/r"));
    expect([r.forks_count, r.permissions]).toEqual([0, { admin: true }]);
    expect(JSON.parse(get(s, "repositories/1")).full_name).toBe("o/r");
    const d = s.run(["gh", "api", "repos/acme/r"]);
    expect([d.status, d.out]).toEqual([1, "gh: Not Found (HTTP 404)"]);
  });
  test("membership, runs, transfer and dest answer what the test gave", () => {
    const s = session(PROBE, { membership: { state: "active" }, runs: { total_count: 0, workflow_runs: [] }, transfer: { id: 5 }, dest: { full_name: "acme/r" } });
    expect(JSON.parse(get(s, "user/memberships/orgs/acme")).state).toBe("active");
    expect(JSON.parse(get(s, "repos/o/r/actions/runs?status=queued")).total_count).toBe(0);
    expect(JSON.parse(get(s, "repos/o/r/transfer")).id).toBe(5);
    expect(JSON.parse(get(s, "repos/acme/r")).full_name).toBe("acme/r");
  });
});

describe("fixture: fakeGitleaks", () => {
  test("F6 exits as told, writes the report, and is absent from PATH when not installed", () => {
    const bin = join(ROOT, "gl-bin"); mkdirSync(bin, { recursive: true });
    const run = (spec: Parameters<typeof fakeGitleaks>[1]) => {
      fakeGitleaks(bin, spec);
      const out = join(ROOT, `gl-${Math.random()}.json`);
      const r = spawnSync(join(bin, "gitleaks"), ["git", "--report-path", out, "--exit-code", "2", "."], { env: ENV, encoding: "utf8" });
      return { status: r.status, report: existsSync(out) ? readFileSync(out, "utf8") : null, stdout: r.stdout };
    };
    expect(run({ exit: 0, report: "[]" })).toMatchObject({ status: 0, report: "[]" });
    expect(run({ exit: 2, report: [{ RuleID: "x", Fingerprint: "f:1" }] })).toMatchObject({ status: 2, report: '[{"RuleID":"x","Fingerprint":"f:1"}]' });
    expect(run({ exit: 1 })).toMatchObject({ status: 1, report: null }); // an error: no report written
    expect(run({ exit: 126 })).toMatchObject({ status: 126 });
    expect(run({ exit: 0, report: "[]", before: "echo ran-before" }).stdout).toBe("ran-before\n");
    // in a session: present on PATH only when asked for, and the host's own gitleaks is never reachable
    const found = (o?: Parameters<typeof session>[2]) => session(PROBE, {}, o).run(["sh", "-c", "command -v gitleaks"]); // resolved through the PATH the run really had
    const absent = found(); // `command -v` misses with 1 in bash, 127 in dash (Linux /bin/sh)
    expect(absent.status).not.toBe(0);
    expect(absent.out.trim()).toBe("");
    expect(found({ gitleaks: { exit: 0, report: "[]" } }).status).toBe(0);
  });
});

describe("fixture: mirror clone, source, roots, backups, localRepo", () => {
  test("F7 `repo clone … -- --mirror` gives a bare repo with the refs/pull/7/head the source had", () => {
    const s = session(PROBE, {}, { source: { name: "r", files: { "a.txt": "x" }, refs: { "refs/pull/7/head": { "leak.txt": "s3cret" } } } });
    const dest = join(s.dir, "mirror");
    expect(s.run(["gh", "repo", "clone", "o/r", dest, "--", "--mirror"]).status).toBe(0);
    const g = (...a: string[]) => spawnSync("git", ["-C", dest, ...a], { env: ENV, encoding: "utf8" }).stdout.trim();
    expect(g("rev-parse", "--is-bare-repository")).toBe("true");
    const pull = g("rev-parse", "refs/pull/7/head");
    expect(pull).toMatch(/^[0-9a-f]{40}$/);
    expect(pull).not.toBe(g("rev-parse", "refs/heads/main"));
    expect(g("branch", "--contains", pull)).toBe(""); // reachable from no branch: only the pull ref has it
  });
  test("a plain clone is still not a mirror (the existing contract)", () => {
    const s = session(PROBE, {}, { source: { name: "r" } });
    const dest = join(s.dir, "plain");
    expect(s.run(["gh", "repo", "clone", "o/r", dest]).status).toBe(0);
    expect(spawnSync("git", ["-C", dest, "rev-parse", "--is-bare-repository"], { env: ENV, encoding: "utf8" }).stdout.trim()).toBe("false");
  });
  test("opts set the env and @REPO@ / @DIR@ in the args", () => {
    const s = session(PROBE, {}, { roots: ["@DIR@/x", "# c"], backups: true, localRepo: true });
    const sh = (cmd: string) => s.run(["sh", "-c", cmd]).out.trim();
    expect(sh('cat "$REPO_CREATE_ROOTS_FILE"')).toBe(`${s.dir}/x\n# c`);
    expect(sh('test -d "$REPO_CREATE_BACKUPS_DIR" && echo "$REPO_CREATE_BACKUPS_DIR"')).toBe(join(s.dir, "backups"));
    expect(sh("git -C @REPO@ rev-parse --is-inside-work-tree")).toBe("true");
    expect(sh("echo @DIR@")).toBe(s.dir);
    expect(sh('echo "$TMPDIR"')).toBe(s.dir);
  });
});
