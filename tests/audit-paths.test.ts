// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Rafael Arciniegas
// lib/audit-paths.ts (the audit's prefetch list, shared) and lib/snapshot.ts (the pre-transfer snapshot). Snapshot tests run in
// a fixture session (fake gh on PATH, HOME = the session dir), so nothing is written to the real ~/.claude-backups.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { harness, REPO } from "./fixture";
import { prefetchPaths } from "../skills/repo-create/scripts/lib/audit-paths.ts";

const ROOT = mkdtempSync(join(tmpdir(), "repo-create-audit-paths-test-"));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));
const { audit, session } = harness(ROOT);
const A = { slug: "o/r", defaultBranch: "main", ci: true, isPublic: false, isOrg: true, owner: "o" };

const LIB = join(import.meta.dir, "../skills/repo-create/scripts/lib/snapshot.ts");
const PROBE = join(ROOT, "probe.ts");
writeFileSync(PROBE, `import * as m from ${JSON.stringify(LIB)};
const [fn, a] = process.argv.slice(2);
console.log(JSON.stringify((m as any)[fn](...JSON.parse(a))));
`);
const probe = (gh: Record<string, unknown>, fn: string, args: unknown[]) => {
  const s = session(PROBE, gh, { backups: true }), r = s.run([fn, JSON.stringify(args).replaceAll("BACKUPS", "@DIR@/backups")]);
  return { dir: s.dir, ans: JSON.parse(r.out.trim().split("\n").pop()!), calls: r.calls };
};

describe("lib/audit-paths.ts", () => {
  test("P1 every path prefetchPaths returns is a GET in the audit's own calls.log", () => {
    const r = audit({}, {});
    const gets = new Set(r.calls.trim().split("\n").filter((l) => l.startsWith("api ")).map((l) => l.slice(4)));
    const want = prefetchPaths(A);
    expect(want.length).toBeGreaterThan(10);
    for (const p of want) expect(gets.has(p), p).toBe(true);
    // The audit asks for a dropped path itself, so a deletion alone leaves the check above green: pin the list as it was.
    const u = want.find((p) => p.includes("/billing/usage"))!;
    expect(want).toEqual([
      "repos/o/r/branches/main/protection", "repos/o/r/actions/secrets?per_page=100", "repos/o/r/vulnerability-alerts", "repos/o/r/automated-security-fixes",
      "repos/o/r/actions/permissions", "repos/o/r/actions/permissions/workflow", "repos/o/r/actions/permissions/fork-pr-workflows-private-repos",
      "repos/o/r/actions/permissions/artifact-and-log-retention", "repos/o/r/keys?per_page=100", "repos/o/r/hooks?per_page=100",
      "repos/o/r/environments?per_page=100", "repos/o/r/collaborators?affiliation=outside&per_page=100", "orgs/o", u, "orgs/o/settings/billing/budgets"]);
  });
  test("P2 ci:false adds rules/branches/<default>; ci:true does not", () => {
    expect(prefetchPaths({ ...A, ci: false })).toContain("repos/o/r/rules/branches/main");
    expect(prefetchPaths(A)).not.toContain("repos/o/r/rules/branches/main");
  });
  test("P3 private has the usage path, public has private-vulnerability-reporting", () => {
    expect(prefetchPaths(A).some((p) => p.includes("/settings/billing/usage"))).toBe(true);
    expect(prefetchPaths(A)).not.toContain("repos/o/r/private-vulnerability-reporting");
    const pub = prefetchPaths({ ...A, isPublic: true });
    expect(pub).toContain("repos/o/r/private-vulnerability-reporting");
    expect(pub.some((p) => p.includes("/settings/billing/usage"))).toBe(false);
  });
});

describe("lib/snapshot.ts", () => {
  test("S1 writes a 0600 file with the repo and every GET, a failure as { error }, outside any git repo", () => {
    const s = session(PROBE, { hooks: { __err: "gh: Resource not accessible (HTTP 403)\nsecond line" } }); // no backups dir yet
    const dir = s.dir, bk = join(dir, "backups");
    expect(existsSync(bk)).toBe(false);
    const ans = JSON.parse(s.run(["takeSnapshot", JSON.stringify(["o/r", REPO, "@DIR@/backups"])]).out.trim().split("\n").pop()!);
    expect(ans.ok).toBe(true);
    expect(statSync(bk).mode & 0o777).toBe(0o700);
    expect(ans.file).toMatch(/\/backups\/r-transfer-\d{8}-\d{6}\.json$/);
    expect(statSync(ans.file).mode & 0o777).toBe(0o600);
    const j = JSON.parse(readFileSync(ans.file, "utf8"));
    expect(j["repos/o/r"].id).toBe(REPO.id);
    expect(j["repos/o/r/actions/secrets?per_page=100"]).toEqual({ secrets: [{ name: "NPM_TOKEN" }] });
    expect(j["repos/o/r/hooks?per_page=100"]).toEqual({ error: "gh: Resource not accessible (HTTP 403)" });
    expect(j["repos/o/r/rules/branches/main"]).toBeDefined(); // ci:false list
    expect(ans.paths).toBe(Object.keys(j).length - 1);
    expect(existsSync(join(dir, "repo/.git"))).toBe(false);
  });
  test("S2 refuses before creating anything when the directory is inside a git work tree", () => {
    const s = session(PROBE, {}, { localRepo: true });
    const r = s.run(["takeSnapshot", JSON.stringify(["o/r", REPO, "@REPO@/sub/backups"])]);
    const ans = JSON.parse(r.out.trim().split("\n").pop()!);
    expect(ans.ok).toBe(false);
    expect(ans.why).toMatch(/git/);
    expect(existsSync(join(s.dir, "repo/sub"))).toBe(false);
  });
  test("S3 refuses when the repo has no id to read back", () => {
    const { ans } = probe({}, "takeSnapshot", ["o/r", { ...REPO, id: undefined }, "BACKUPS"]);
    expect(ans.ok).toBe(false);
    expect(ans.why).toMatch(/id/);
  });
  test("S5 a git that cannot run is a refusal, not 'not in a repo'", () => {
    const s = session(PROBE, {}, { backups: true });
    rmSync(join(s.dir, "bin/git")); // gh stays; git is gone from PATH
    const ans = JSON.parse(s.run(["takeSnapshot", JSON.stringify(["o/r", REPO, "@DIR@/backups"])]).out.trim().split("\n").pop()!);
    expect(ans.ok).toBe(false);
    expect(readdirSync(join(s.dir, "backups"))).toEqual([]);
  });
  test("S6 an existing file of the same name is never overwritten", () => {
    const fixed = join(ROOT, "fixed-clock.ts");
    writeFileSync(fixed, `const R = Date; globalThis.Date = class extends R { constructor(...a: any[]) { a.length ? super(...(a as [any])) : super(2026, 0, 2, 3, 4, 5); } } as any;
const m = await import(${JSON.stringify(LIB)});
console.log(JSON.stringify(m.takeSnapshot(...JSON.parse(process.argv[2]))));
`);
    const s = session(fixed, {}, { backups: true });
    const file = join(s.dir, "backups/r-transfer-20260102-030405.json");
    writeFileSync(file, "KEEP");
    const ans = JSON.parse(s.run([JSON.stringify(["o/r", REPO, "@DIR@/backups"])]).out.trim().split("\n").pop()!);
    expect(ans.ok).toBe(false);
    expect(ans.why).toMatch(/EEXIST/);
    expect(readFileSync(file, "utf8")).toBe("KEEP");
  });
  test("S4 backupsDir: $REPO_CREATE_BACKUPS_DIR, else ~/.claude-backups", () => {
    const s = session(PROBE, {});
    const a = JSON.parse(s.run(["backupsDir", "[]"]).out.trim());
    expect(a).toBe(join(s.dir, ".claude-backups"));
    const b = probe({}, "backupsDir", []);
    expect(b.ans).toBe(join(b.dir, "backups"));
  });
});
