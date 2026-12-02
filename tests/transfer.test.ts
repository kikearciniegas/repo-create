// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Rafael Arciniegas
// `transfer.ts`: pre-checks, listing and the `transfer` step. Tests run the real CLI against the fake gh, which logs every call:
// "nothing written" is proven from writes.log, never from an exit code.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readdirSync, readFileSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { harness, REPO, TRANSFER } from "./fixture";
import { prefetchPaths } from "../skills/repo-create/scripts/lib/audit-paths.ts";

const ROOT = mkdtempSync(join(tmpdir(), "repo-create-transfer-test-"));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));
const { session } = harness(ROOT);

const CALL = /^(api [^ ]+|repo (list|clone) .*)$/;
const lines = (s: string) => s.trim().split("\n").filter(Boolean);
/** Everything the pre-checks read, all passing; a test overrides what it exercises. */
const OK = { membership: { state: "active", role: "admin" }, pulls: [], runs: { total_count: 0, workflow_runs: [] } };
const GO = ["o/r", "--to", "org1", "--step", "transfer", "--confirm", "o/r"];
const ACCEPTED = { transfer__resp: { id: 1, full_name: "o/r" } };
const IN_ORG = { ...REPO, owner: { login: "org1", type: "Organization" }, full_name: "org1/r" };
const run = (args: string[], gh: Record<string, unknown> = {}, opts: Parameters<typeof session>[2] = {}) => session(TRANSFER, { ...OK, ...gh }, opts).run(args);
const nothing = (r: { writes: string; calls: string }, why = "") => {
  expect(r.writes, why).toBe("");
  expect(lines(r.calls).every((l) => CALL.test(l)), why).toBe(true);
};

describe("transfer.ts: pre-checks, listing, transfer", () => {
  test("1 usage: no --to, a bad slug, an unknown step, verify/remotes without --id, confirm without a step: exit 2, no call", () => {
    for (const args of [["o/r"], ["bad", "--to", "org1"], ["o/r", "--to", "bad org"], ["o/r", "--to", "org1", "--step", "nope"],
      ["o/r", "--to", "org1", "--step", "verify"], ["o/r", "--to", "org1", "--step", "remotes"], ["o/r", "--to", "org1", "--confirm", "o/r"], ["o/r", "--to", "org1", "--bogus"], []]) {
      const r = run(args, {}, { backups: true });
      expect(r.status, args.join(" ")).toBe(2);
      expect(r.calls, args.join(" ")).toBe("");
      expect(r.writes).toBe("");
    }
  });

  test("2 the listing: nothing written, reads only, the id and every pre-check printed", () => {
    const r = run(["o/r", "--to", "org1"], { repo: { ...REPO, id: 4242 } });
    expect(r.status).toBe(0);
    nothing(r);
    expect(lines(r.calls).length).toBeGreaterThan(5);
    expect(r.out).toContain("4242");
    for (const c of ["admin", "member", "org1/r", "pull request", "queued", "in progress"]) expect(r.out.toLowerCase(), c).toContain(c);
    expect(r.out).not.toMatch(/refuse/i);
  });

  /** The stderr refusal line: the reason must be in IT, not only in the listing the pre-checks print. */
  const refusal = (out: string) => out.split("\n").find((l) => l.startsWith("refused, nothing written:")) ?? "";
  const refused = (name: string, gh: Record<string, unknown>, why: string) => test(name, () => {
    const r = run(GO, gh, { backups: true });
    expect(r.status).toBe(2);
    expect(refusal(r.out)).toContain(why);
    nothing(r);
  });
  refused("3 not admin: refused, nothing written", { repo: { ...REPO, permissions: { admin: false } } }, "permissions.admin is false");
  refused("4 not an active member (pending): refused", { membership: { state: "pending" } }, "membership state is pending");
  test("4b membership 404 keeps GitHub's reason", () => {
    const r = run(GO, { membership: { __err: "gh: Not Found (HTTP 404)" } }, { backups: true });
    expect(r.status).toBe(2);
    expect(refusal(r.out)).toContain("HTTP 404");
    nothing(r);
  });
  refused("5 org1/r exists: refused, GitHub's answer shown", { dest: { id: 99, full_name: "org1/r", private: true } }, "GitHub answers for org1/r: id 99, org1/r");
  refused("6 an open pull request: refused", { pulls: [{ number: 7 }] }, "an open pull request exists");
  test("7 a queued run, then an in-progress run: refused each time, naming which", () => {
    for (const [seq, why] of [[[{ total_count: 1, workflow_runs: [{ id: 1 }] }, { total_count: 0, workflow_runs: [] }], "a queued run exists"],
      [[{ total_count: 0, workflow_runs: [] }, { total_count: 1, workflow_runs: [{ id: 2 }] }], "a in progress run exists"]] as const) {
      const r = run(GO, { runs__seq: seq as any }, { backups: true });
      expect(r.status).toBe(2);
      expect(refusal(r.out)).toContain(why);
      nothing(r);
    }
  });

  test("7b a pre-check that cannot be read refuses with GitHub's own words: pulls 500, runs 500, permissions missing, destination 403", () => {
    const cases: [string, Record<string, unknown>, string][] = [
      ["pulls", { pulls: { __err: "gh: Internal Server Error (HTTP 500)" } }, "gh: Internal Server Error (HTTP 500)"],
      ["runs", { runs: { __err: "gh: Bad Gateway (HTTP 502)" } }, "gh: Bad Gateway (HTTP 502)"],
      ["permissions", { repo: { ...REPO, permissions: undefined } }, "cannot read permissions.admin"],
      ["destination", { dest: { __err: "gh: Forbidden (HTTP 403)" } }, "gh: Forbidden (HTTP 403)"],
    ];
    for (const [label, gh, why] of cases) {
      const r = run(GO, gh, { backups: true });
      expect(r.status, label).toBe(2);
      expect(refusal(r.out), label).toContain(why);
      nothing(r, label);
    }
  });

  test("8 forks warn and the listing is not refused; with --confirm it proceeds", () => {
    const gh = { repo: { ...REPO, forks_count: 3 }, ...ACCEPTED, byid: { ...IN_ORG } };
    const l = run(["o/r", "--to", "org1"], gh);
    expect(l.status).toBe(0);
    expect(l.out).toMatch(/forks.*3|3.*fork/i);
    expect(l.writes).toBe("");
    const r = run(GO, gh, { backups: true });
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/fork/i);
    expect(lines(r.writes)).toHaveLength(1);
    const unknown = run(["o/r", "--to", "org1"], { repo: { ...REPO, forks_count: undefined } });
    expect(unknown.out).toContain("forks: unknown");
  });

  test("9 budget: 80% of the minutes used warns; billing unreadable prints `budget: unknown`; both proceed", () => {
    const busy = run(["o/r", "--to", "org1"], { usage: { usageItems: [{ sku: "Actions Linux", quantity: 2900, repositoryName: "r", netAmount: 0 }] } });
    expect(busy.status).toBe(0);
    expect(busy.out).toMatch(/Actions minutes 9\d% used/);
    const quiet = run(["o/r", "--to", "org1"], {});
    expect(quiet.out).not.toMatch(/Actions minutes \d+% used/);
    expect(quiet.out).not.toContain("budget: unknown");
    const bad = run(["o/r", "--to", "org1"], { usage: { __err: "gh: Resource not accessible (HTTP 403)" } });
    expect(bad.status).toBe(0);
    expect(bad.out).toContain("budget: unknown");
    const go = run(GO, { usage: { __err: "gh: Resource not accessible (HTTP 403)" }, ...ACCEPTED, byid: { ...IN_ORG } }, { backups: true });
    expect(go.status).toBe(0);
    expect(lines(go.writes)).toHaveLength(1);
  });

  test("10 --confirm that is not the slug byte for byte: exit 2, no call", () => {
    for (const c of ["o/x", "O/R", "o/r "]) {
      const r = run(["o/r", "--to", "org1", "--step", "transfer", "--confirm", c], {}, { backups: true });
      expect(r.status, c).toBe(2);
      expect(r.writes).toBe("");
    }
  });

  test("11 the backups directory is not writable: exit 2 and no POST (the snapshot comes first)", () => {
    const s = session(TRANSFER, { ...OK, ...ACCEPTED }, { backups: true });
    const bk = join(s.dir, "backups");
    chmodSync(bk, 0o500);
    try {
      const r = s.run(GO);
      expect(r.status).toBe(2);
      expect(r.writes).not.toContain("POST");
      expect(r.writes).toBe("");
    } finally { chmodSync(bk, 0o700); }
  });

  test("12 the backups directory inside a git work tree: refused before anything is created", () => {
    const s = session(TRANSFER, { ...OK, ...ACCEPTED }, { localRepo: true, backups: "@DIR@/repo/bk" });
    const r = s.run(GO);
    expect(r.status).toBe(2);
    expect(r.out).toMatch(/git work tree/);
    expect(r.writes).toBe("");
    expect(readdirSync(join(s.dir, "repo", "bk"))).toEqual([]);
  });

  test("13 the snapshot: 0600, outside the tree, the repo and every prefetch path, a 404 recorded, secret names only, non-empty", () => {
    const s = session(TRANSFER, { ...OK, ...ACCEPTED, byid: { ...IN_ORG }, hooks: { __err: "gh: Not Found (HTTP 404)" },
      secrets: { secrets: [{ name: "NPM_TOKEN" }] } }, { backups: true, env: { GH_TOKEN: "SENTINEL-token-value" } });
    const r = s.run(GO);
    expect(r.status).toBe(0);
    const bk = join(s.dir, "backups"), files = readdirSync(bk);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^r-transfer-\d{8}-\d{6}\.json$/);
    const f = join(bk, files[0]);
    expect(statSync(f).mode & 0o777).toBe(0o600);
    expect(statSync(f).size).toBeGreaterThan(100);
    expect(r.out).toContain(f);
    const text = readFileSync(f, "utf8"), snap = JSON.parse(text);
    expect(Object.keys(snap)).toContain("repos/o/r");
    for (const p of prefetchPaths({ slug: "o/r", defaultBranch: "main", ci: false, isPublic: false, isOrg: true, owner: "o" })) expect(Object.keys(snap), p).toContain(p);
    expect(JSON.stringify(snap["repos/o/r/hooks?per_page=100"])).toContain("HTTP 404");
    expect(text).toContain("NPM_TOKEN");
    expect(text).not.toContain("SENTINEL");
  });

  test("14 writes.log holds exactly one POST repos/o/r/transfer, with new_owner=org1 and nothing else", () => {
    const r = run(GO, { ...ACCEPTED, byid: { ...IN_ORG } }, { backups: true });
    expect(r.status).toBe(0);
    expect(lines(r.writes)).toEqual(["WRITE POST repos/o/r/transfer -f new_owner=org1"]);
  });

  test("15 the POST succeeds, the by-id answer still shows the old owner: exit 3, `not complete`, never `transferred`", () => {
    const r = run(GO, { ...ACCEPTED }, { backups: true });
    expect(r.status).toBe(3);
    expect(r.out).toContain("not complete");
    expect(r.out).toContain("--step verify --id 1");
    expect(r.out).toContain("do not re-run --step transfer");
    expect(r.out).not.toMatch(/transferred/i);
    expect(lines(r.writes)).toHaveLength(1);
  });

  test("16 the by-id answer already shows the org: exit 0, read back by id", () => {
    const r = run(GO, { ...ACCEPTED, byid: { ...IN_ORG } }, { backups: true });
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/org1/);
    expect(r.out).toMatch(/read back by id/);
  });

  test("17 the POST fails with HTTP 422: GitHub's text verbatim, exit 1", () => {
    const r = run(GO, { transfer: { __wfail: "gh: Validation Failed: name already exists on org1 (HTTP 422)" } }, { backups: true });
    expect(r.status).toBe(1);
    expect(r.out).toContain("gh: Validation Failed: name already exists on org1 (HTTP 422)");
    expect(r.out).toContain("FAILED");
    expect(r.out).not.toMatch(/transferred/i);
  });

  test("17b the POST fails but the repo reads back in the org: success line plus GitHub's error, exit 0", () => {
    const r = run(GO, { transfer: { __wfail: "gh: Bad Gateway (HTTP 502)" }, byid: { ...IN_ORG } }, { backups: true });
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/read back by id/);
    expect(r.out).toContain("HTTP 502");
    expect(r.out).not.toMatch(/FAILED/);
  });

  test("17c the POST fails without an HTTP 4xx and the repo is not yet in the org: UNVERIFIED (exit 1) pointing to --step verify; an unreadable read-back too", () => {
    const a = run(GO, { transfer: { __wfail: "gh: Bad Gateway (HTTP 502)" } }, { backups: true });
    expect(a.status).toBe(1);
    expect(a.out).toContain("UNVERIFIED");
    expect(a.out).toContain("HTTP 502");
    expect(a.out).toContain("--step verify --id 1");
    expect(a.out).not.toContain("FAILED");
    const b = run(GO, { transfer: { __wfail: "gh: timeout" }, byid: { __err: "gh: Bad Gateway (HTTP 502)" } }, { backups: true });
    expect(b.status).toBe(1);
    expect(b.out).toContain("UNVERIFIED");
    expect(b.out).toContain("--step verify --id 1");
  });

  test("17d the POST fails with HTTP 422 and the read-back is unreadable: UNVERIFIED, never FAILED (the write may have landed)", () => {
    const r = run(GO, { transfer: { __wfail: "gh: Validation Failed (HTTP 422)" }, byid: { __err: "gh: Bad Gateway (HTTP 502)" } }, { backups: true });
    expect(r.status).toBe(1);
    expect(r.out).toContain("UNVERIFIED");
    expect(r.out).toContain("HTTP 422");
    expect(r.out).not.toContain("FAILED");
  });

  test("18 a repo already in the org (by its own answer): already transferred, exit 0, nothing written", () => {
    const r = run(GO, { repo: { ...IN_ORG } }, { backups: true });
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/already/i);
    expect(r.writes).toBe("");
  });
  const VERIFY = ["o/r", "--to", "org1", "--step", "verify", "--id", String(REPO.id)];
  const OLD = { ...REPO, owner: { login: "o" } };

  test("18 verify in one session: pending (3), pending (3), then the org (0): re-runnable, nothing written in any run", () => {
    const s = session(TRANSFER, { ...OK, byid__seq: [OLD, OLD, IN_ORG], repo: { ...IN_ORG } }, {});
    const a = s.run(VERIFY), b = s.run(VERIFY), c = s.run(VERIFY);
    expect([a.status, b.status, c.status]).toEqual([3, 3, 0]);
    expect(a.out).toMatch(/pending/i);
    expect(a.out).not.toMatch(/verified/i);
    expect(c.out).toMatch(/verified/i);
    expect(c.writes).toBe("");
    expect(readFileSync(join(s.dir, "gh", "writes.log"), "utf8")).toBe("");
  });

  test("19 verified while the old slug redirects to the same id: exit 0 and the by-hand next steps", () => {
    const r = run(VERIFY, { byid: { ...IN_ORG }, repo: { ...IN_ORG } });
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/verified/i);
    for (const t of ["audit.ts", "--repo org1/r", "apply.ts", "--propose", "--rows", "branch protection is written by its own writer"]) expect(r.out, t).toContain(t);
    nothing(r);
  });

  test("20 the old slug answers a different id: TAKEOVER, exit 1", () => {
    const r = run(VERIFY, { byid: { ...IN_ORG }, repo: { ...REPO, id: REPO.id + 1 } });
    expect(r.status).toBe(1);
    expect(r.out).toContain("TAKEOVER");
    expect(r.out).not.toMatch(/verified/i);
    nothing(r);
  });

  test("21 repositories/<id> is a 404: exit 1, the reason verbatim", () => {
    const r = run(VERIFY, { byid: { __err: "gh: Not Found (HTTP 404)" } });
    expect(r.status).toBe(1);
    expect(r.out + r.err).toContain("gh: Not Found (HTTP 404)");
    nothing(r);
  });

  test("22 the owner is a third party: exit 1", () => {
    const r = run(VERIFY, { byid: { ...REPO, owner: { login: "stranger" } } });
    expect(r.status).toBe(1);
    expect(r.out + r.err).toContain("stranger");
    expect(r.out).not.toMatch(/verified/i);
    nothing(r);
  });

  test("22b --id names another repo of the org (full_name org1/other, not org1/r): exit 1, never verified, and remotes prints nothing", () => {
    const other = { ...IN_ORG, full_name: "org1/other", name: "other" };
    const v = run(VERIFY, { byid: other, repo: { __err: "gh: Not Found (HTTP 404)" } });
    expect(v.status).toBe(1);
    expect(v.out).not.toMatch(/verified/i);
    expect(v.out).toContain("org1/other");
    nothing(v);
    const m = run(["o/r", "--to", "org1", "--step", "remotes", "--id", String(REPO.id)], { byid: other, repo: { __err: "gh: Not Found (HTTP 404)" } });
    expect(m.status).toBe(2);
    expect(m.out).not.toContain("set-url");
    // the same name in another case is the same repo
    expect(run(VERIFY, { byid: { ...IN_ORG, full_name: "ORG1/R" }, repo: { __err: "gh: Not Found (HTTP 404)" } }).status).toBe(0);
  });

  test("22c the old slug answers HTTP 404: verified, exit 0; HTTP 500: exit 1, never verified, and remotes exits 2 with empty stdout", () => {
    const ok = run(VERIFY, { byid: { ...IN_ORG }, repo: { __err: "gh: Not Found (HTTP 404)" } });
    expect(ok.status).toBe(0);
    expect(ok.out).toMatch(/verified/i);
    expect(ok.out).toContain("answers 404");
    const gh = { byid: { ...IN_ORG }, repo: { __err: "gh: Internal Server Error (HTTP 500)" } };
    const v = run(VERIFY, gh);
    expect(v.status).toBe(1);
    expect(v.out).not.toMatch(/verified/i);
    const m = run(["o/r", "--to", "org1", "--step", "remotes", "--id", String(REPO.id)], gh);
    expect(m.status).toBe(2);
    expect(lines(m.out)).toHaveLength(1); // only the refusal line: nothing on stdout
    expect(m.out).toMatch(/^refused, nothing printed/);
    nothing(m);
  });

  const REMOTES = ["o/r", "--to", "org1", "--step", "remotes", "--id", String(REPO.id)];
  test("23 remotes before the move is verified: exit 2, no command printed", () => {
    const r = run(REMOTES, { byid: { ...OLD } });
    expect(r.status).toBe(2);
    expect(r.out).not.toContain("set-url");
    nothing(r);
  });

  test("24 remotes after the move: the exact old-to-new commands for a real clone, and no checkout changes", () => {
    const s = session(TRANSFER, { ...OK, byid: { ...IN_ORG }, repo: { ...IN_ORG } }, { roots: ["@DIR@/code"] });
    const d0 = join(s.dir, "code", "c");
    mkdirSync(d0, { recursive: true });
    const d = realpathSync(d0); // git prints the resolved path
    const git = (...a: string[]) => spawnSync("git", ["-C", d, ...a], { encoding: "utf8" }).stdout;
    git("init", "-q"); git("remote", "add", "origin", "git@github.com:o/r.git");
    const cfg = () => readFileSync(join(d, ".git", "config"), "utf8");
    const before = cfg();
    const r = s.run(REMOTES);
    expect(r.status).toBe(0);
    expect(lines(r.out).filter((l) => l.includes("set-url")).map((l) => l.trim())).toEqual([`git --git-dir=${d}/.git remote set-url origin git@github.com:org1/r.git`]);
    expect(r.out).toContain("other machines: not checked");
    expect(r.writes).toBe("");
    expect(cfg()).toBe(before);
  });

  test("24b the slug typed in another case (O/r for o/r) still finds the clone whose remote is o/r", () => {
    const s = session(TRANSFER, { ...OK, byid: { ...IN_ORG }, repo: { ...IN_ORG } }, { roots: ["@DIR@/code"] });
    const d0 = join(s.dir, "code", "c");
    mkdirSync(d0, { recursive: true });
    const d = realpathSync(d0);
    spawnSync("git", ["-C", d, "init", "-q"]); spawnSync("git", ["-C", d, "remote", "add", "origin", "git@github.com:o/r.git"]);
    const r = s.run(["O/r", "--to", "org1", "--step", "remotes", "--id", String(REPO.id)]);
    expect(r.status).toBe(0);
    expect(lines(r.out).filter((l) => l.includes("set-url")).map((l) => l.trim())).toEqual([`git --git-dir=${d}/.git remote set-url origin git@github.com:org1/r.git`]);
  });

  test("25 --step transfer --confirm again after success: already in the org, no second POST", () => {
    const s = session(TRANSFER, { ...OK, ...ACCEPTED, byid: { ...IN_ORG } }, { backups: true });
    expect(s.run(GO).status).toBe(0);
    writeFileSync(join(s.dir, "gh", "repo.json"), JSON.stringify(IN_ORG));
    const r = s.run(GO);
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/already/i);
    expect(lines(readFileSync(join(s.dir, "gh", "writes.log"), "utf8"))).toHaveLength(1);
  });
});
