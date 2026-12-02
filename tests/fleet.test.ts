// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Rafael Arciniegas
// `audit.ts --all`: a read-only fleet report. Tests named "CLI:" run the real CLI against the fake gh,
// which logs every call: read-only is proven from writes.log and calls.log, never from an exit code.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { harness, REPO, type Result } from "./fixture";
import { drift, stale } from "../skills/repo-create/scripts/lib/fleet.ts";

const ROOT = mkdtempSync(join(tmpdir(), "repo-create-fleet-test-"));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));
const { audit, fleet } = harness(ROOT);

const STORE = {
  cacheusage: { active_caches_size_in_bytes: 5_000_000, active_caches_count: 1, full_name: "o/x" },
  caches: { total_count: 1, actions_caches: [{ ref: "refs/heads/main", size_in_bytes: 5_000_000 }] },
  artifacts: { total_count: 0, artifacts: [] },
};
const pair = (b: Record<string, unknown> = {}) => [{ name: "a", gh: { ...STORE } }, { name: "b", gh: { ...STORE, ...b } }];
/** The cells of a repo's table row: repo, visibility, size, last push, drift, cache, artifacts, LFS, minutes. */
const row = (r: Result, name: string) => {
  const l = r.out.split("\n").find((x) => x.startsWith(`| ${name} |`));
  if (!l) throw new Error(`no row for ${name} in:\n${r.out}`);
  return l.slice(2, -2).split(" | ");
};
const DRIFT = 4, CACHE = 5, MIN = 8;
const MONTH = 30 * 86400e3;

describe("--all (fleet)", () => {
  test("CLI: writes nothing", () => {
    const r = fleet(pair());
    expect(r.status).toBe(0);
    expect(r.writes).toBe("");
    const lines = r.calls.trim().split("\n");
    expect(lines.length).toBeGreaterThan(10); // the audits really ran
    for (const l of lines) expect(l).toMatch(/^(api [^ ]+|repo list .*|repo clone o\/[\w.-]+ .*)$/);
  });
  test("CLI: --json, --strict and --ref are usage errors with --all, before any gh call", () => {
    for (const extra of [["--json"], ["--strict"], ["--ref", "main"], ["--repo", "o/x"]]) {
      const r = fleet(pair(), {}, extra);
      expect(r.status).toBe(2);
      expect(r.out).toContain("usage:");
      expect(r.calls.trim()).toBe("");
    }
  });
  test("CLI: an empty --repo with --all is a usage error, not a silent fleet run", () => {
    const r = fleet(pair(), {}, ["--repo", ""]);
    expect(r.status).toBe(2);
    expect(r.out).toContain("usage:");
    expect(r.out).not.toContain("fleet");
    expect(r.calls.trim()).toBe("");
  });
  test("CLI: temp clones removed", () => {
    const r = fleet(pair());
    expect(r.calls).toContain("repo clone o/a"); // clones were made...
    expect(readdirSync(dirname(r.path)).filter((f) => f.startsWith("repo-create-fleet-"))).toEqual([]); // ...and removed
  });
  test("CLI: drift from the real audit", () => {
    const r = fleet(pair({ retention: { days: 90 } }));
    expect(row(r, "b")[DRIFT]).toContain("log-retention");
    expect(row(r, "a")[DRIFT]).toBe("0");
  });
  test("CLI: clone-local and owner rows excluded", () => {
    const r = fleet(pair());
    for (const n of ["a", "b"]) for (const id of ["gitleaks-precommit", "commit-email-noreply", "plan-detected", "plan-minutes", "org-baseline", "account-2fa"]) expect(row(r, n)[DRIFT]).not.toContain(id);
    expect(r.out.match(/plan-detected/g)?.length).toBe(1);
    // the fleet's clones carry no hook, so the audit does fail gitleaks-precommit: the exclusion is not vacuous
    expect(JSON.parse(audit({}, {}, ["--json"], { hook: null }).out).rows.find((x: any) => x.id === "gitleaks-precommit").status).toBe("fail");
  });
  test("CLI: unreadable repo is FAIL", () => {
    const r = fleet(pair(), { repolist: ["a", "b", "c"].map((name) => ({ name, visibility: "PRIVATE", isArchived: false, defaultBranchRef: { name: "main" } })) });
    expect(r.status).toBe(0);
    expect(row(r, "c")[DRIFT]).toMatch(/^FAIL: /); // the drift cell itself, not the storage cells
    expect(row(r, "c")[2]).toMatch(/^FAIL/); // the repolist here has no diskUsage: unknown size is not 0
    expect(row(r, "a")[DRIFT]).toBe("0"); // the others are still judged
  });
  test("CLI: a repo without pushedAt is FAIL, not silently not-stale and not dropped", () => {
    const r = fleet(pair(), { repolist: [{ name: "a", visibility: "PRIVATE", isArchived: false, diskUsage: 100, pushedAt: new Date().toISOString() },
      { name: "b", visibility: "PRIVATE", isArchived: false, diskUsage: 100 }] });
    expect(row(r, "b")[3]).toMatch(/^FAIL/);
    expect(r.out).toContain("FAIL: no pushedAt b");
    expect(r.out).toMatch(/stale \(no push[^\n]*FAIL: no pushedAt b/);
    expect(row(r, "a")[3]).not.toMatch(/^FAIL/);
  });
  test("CLI: unknown cache is FAIL, not 0", () => {
    const r = fleet(pair({ cacheusage: { __err: "gh: boom (HTTP 500)" } }));
    expect(row(r, "b")[CACHE]).toMatch(/^FAIL/);
    expect(row(r, "a")[CACHE]).toMatch(/^5 MB of 10 GB/);
  });
  test("CLI: per-PR cache copies", () => {
    const refs = ["refs/heads/main", "refs/pull/7/merge", "refs/pull/7/merge"];
    const r = fleet(pair({ caches: { total_count: 3, actions_caches: refs.map((ref) => ({ ref, size_in_bytes: 1_000_000 })) } }));
    expect(row(r, "b")[CACHE]).toContain("2 PR copies");
    expect(row(r, "a")[CACHE]).not.toContain("PR copies");
  });
  test("CLI: unreliable split", () => {
    const lin = (extra: object) => ({ sku: "Actions Linux", netAmount: 0, ...extra });
    const bad = fleet(pair(), { usage: { usageItems: [lin({ quantity: 600 }), lin({ quantity: 5, repositoryName: "a" })] } });
    expect(row(bad, "a")[MIN]).toBe("?");
    expect(bad.out).toContain("per-repo split unreliable");
    // negative control: every row named, more than one row -> the split is trusted and the numbers show
    const ok = fleet(pair(), { usage: { usageItems: [lin({ quantity: 600, repositoryName: "a" }), lin({ quantity: 100, repositoryName: "b" }), lin({ quantity: 40, repositoryName: "gone" })] } });
    expect(row(ok, "a")[MIN]).toBe("600");
    expect(row(ok, "b")[MIN]).toBe("100");
    expect(ok.out).not.toContain("per-repo split unreliable");
    expect(ok.out).toContain("40 min outside the listed repos");
    // exactly one Actions Linux row is the 2026-11-08 shape: unreliable even though it is named
    expect(row(fleet(pair()), "a")[MIN]).toBe("?");
  });
  test("CLI: plan comes from the first audit that has one, not the first readable", () => {
    // the owner's plan is unreadable; a is public (no plan inferred there); b is private, so b's audit infers it
    const r = fleet([{ name: "a", gh: { ...STORE, repo: { ...REPO, name: "a", private: false } } }, { name: "b", gh: { ...STORE } }],
      { org: { __err: "gh: Not Found (HTTP 404)" } });
    expect(r.status).toBe(0);
    expect(r.out).not.toContain("plan unknown");
    expect(row(r, "a")[MIN]).not.toMatch(/^FAIL/);
  });
  test("CLI: an unsafe repo name is FAIL, never cloned, never removed outside the temp dir", () => {
    const r = fleet(pair(), { repolist: ["a", "b", ".."].map((name) => ({ name, visibility: "PRIVATE", isArchived: false, defaultBranchRef: { name: "main" }, pushedAt: new Date().toISOString(), diskUsage: 100 })) });
    expect(r.status).toBe(0);
    expect(row(r, "..").join("|")).toContain("FAIL: invalid repo name");
    expect(r.calls).not.toContain("repo clone o/..");
    expect(existsSync(dirname(r.path))).toBe(true); // TMPDIR (the parent of the fleet temp dir) survived
    expect(row(r, "a")[DRIFT]).toBe("0");
  });
  test("stale: 6 months without a push", () => {
    const now = new Date();
    expect(stale(new Date(+now - 7 * MONTH).toISOString(), now)).toBe(true);
    expect(stale(new Date(+now - 5 * MONTH).toISOString(), now)).toBe(false);
  });
  test("seam: drift() reads the real audit --json", () => {
    const j = JSON.parse(audit({}, { retention: { days: 90 } }, ["--json"], { hook: null }).out);
    const d = drift(j.rows);
    expect(d.fail).toContain("log-retention");
    expect(d.fail).not.toContain("gitleaks-precommit");
    // a clone-local row that does fail is dropped; a real one is kept (commit-email is noreply in every fixture)
    const x = drift([{ id: "commit-email-noreply", status: "fail", ev: "" }, { id: "plan-minutes", status: "blocked", ev: "" }, { id: "merge-hygiene", status: "blocked", ev: "" }]);
    expect(x).toEqual({ fail: [], blocked: ["merge-hygiene"] });
  });
  test("CLI: --all with a path", () => {
    const r = fleet([], {}, ["/some/repo"]);
    expect(r.status).toBe(2);
    expect(r.calls).toBe("");
  });
});
