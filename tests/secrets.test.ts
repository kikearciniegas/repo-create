// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Rafael Arciniegas
// `secrets.ts`: a read-only, names-only secret inventory. Tests named "CLI:" run the real CLI against the
// fake gh, which logs every call: read-only is proven from writes.log and calls.log, never from an exit code.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { harness } from "./fixture";
import { judge, refs, rotate } from "../skills/repo-create/scripts/lib/secrets.ts";

const ROOT = mkdtempSync(join(tmpdir(), "repo-create-secrets-test-"));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));
const { secretsRun } = harness(ROOT);

const DAY = 86400e3;
const ago = (d: number) => new Date(Date.now() - d * DAY).toISOString();
const b64 = (s: string) => ({ content: Buffer.from(s).toString("base64"), encoding: "base64" });
const NOT_FOUND = { __err: "gh: Not Found (HTTP 404)" };
const wfDir = (...names: string[]) => names.map((n) => ({ name: n, type: "file", path: `.github/workflows/${n}` }));
/** Everything the inventory reads, all empty: a test overrides what it exercises. */
const EMPTY = {
  secrets: { total_count: 0, secrets: [] }, depsecrets: { total_count: 0, secrets: [] }, orgsecrets: { total_count: 0, secrets: [] },
  envs: { total_count: 0, environments: [] }, envsecrets: { total_count: 0, secrets: [] },
  contents__github_workflows: [], contents__github_dependabot_yml: NOT_FOUND, contents__github_dependabot_yaml: NOT_FOUND,
};
const sec = (name: string, days = 10, extra: Record<string, unknown> = {}) => ({ name, created_at: ago(days), updated_at: ago(days), ...extra });
const wf = (body: string) => `name: x\non: push\njobs:\n  j:\n    runs-on: ubuntu-latest\n${body}`;
const step = (e: string) => `    steps:\n      - run: echo \${{ ${e} }}\n`;
const lineOf = (out: string, name: string) => out.split("\n").find((l) => l.includes(name)) ?? "";

describe("secrets.ts", () => {
  test("CLI: writes nothing", () => {
    for (const args of [["o/r"], ["--all", "--owner", "o"]]) {
      const r = secretsRun(args, { ...EMPTY, secrets: { secrets: [sec("NPM_TOKEN")] }, whois: { type: "Organization" },
        repolist: [{ name: "r", isArchived: false, defaultBranchRef: { name: "main" } }], orgactsecrets: { secrets: [] }, orgdepsecrets: { secrets: [] } });
      expect(r.status).toBe(0);
      expect(r.writes).toBe("");
      const lines = r.calls.trim().split("\n");
      expect(lines.length).toBeGreaterThan(3); // the inventory really ran
      for (const l of lines) expect(l).toMatch(/^(api [^ ]+|repo list .*)$/);
    }
  });
  test("CLI: names, scopes, dates", () => {
    const r = secretsRun(["o/r"], { ...EMPTY, secrets: { secrets: [sec("NPM_TOKEN", 10)] },
      envs: { environments: [{ name: "production" }] }, envsecrets: { secrets: [sec("VERCEL_TOKEN", 20)] } });
    expect(r.status).toBe(0);
    expect(lineOf(r.out, "NPM_TOKEN")).toMatch(/\| repo \| NPM_TOKEN \| \d{4}-\d\d-\d\d \| 10 \|/);
    expect(lineOf(r.out, "VERCEL_TOKEN")).toMatch(/\| environment production \| VERCEL_TOKEN \| \d{4}-\d\d-\d\d \| 20 \|/);
  });
  test("CLI: used / unused, case-insensitive", () => {
    const r = secretsRun(["o/r"], { ...EMPTY, secrets: { secrets: [sec("NPM_TOKEN"), sec("ORPHAN")] },
      contents__github_workflows: wfDir("x.yml"), contents__github_workflows_x_yml: b64(wf(step("secrets.npm_token"))) });
    expect(lineOf(r.out, "NPM_TOKEN")).toContain("| used |");
    expect(lineOf(r.out, "ORPHAN")).toContain("| unused |");
  });
  test("dynamic reads: unknown, never unused", () => {
    const toJson = refs([{ path: ".github/workflows/x.yml", text: wf(step("toJSON(secrets)")) }]);
    expect(judge("ANY", toJson)).toBe("unknown (dynamic: .github/workflows/x.yml)");
    expect(judge("ANY", refs([{ path: "w.yml", text: wf(step("secrets[format('{0}', matrix.k)]")) }]))).toBe("unknown (dynamic: w.yml)");
    const call = (uses: string) => ({ path: ".github/workflows/z.yml", text: `name: z\non: push\njobs:\n  c:\n    uses: ${uses}\n    secrets: inherit\n` });
    expect(judge("ANY", refs([call("o/x/.github/workflows/y.yml@" + "a".repeat(40))]))).toMatch(/^unknown \(/);
    expect(judge("ANY", refs([call("./.github/workflows/y.yml")]))).toBe("unused");
    expect(judge("NPM_TOKEN", refs([{ path: "w.yml", text: wf(step("secrets['npm_token']")) }]))).toBe("used");
    expect(refs([{ path: "w.yml", text: wf(step("secrets.a_b")) }]).names.has("A_B")).toBe(true);
  });
  test("rotation: 366 days flagged, 364 not", () => {
    const now = new Date();
    expect(rotate(ago(366), now)).toBe(true);
    expect(rotate(ago(364), now)).toBe(false);
    const r = secretsRun(["o/r"], { ...EMPTY, secrets: { secrets: [sec("OLD", 366), sec("NEW", 364)] } });
    expect(lineOf(r.out, "OLD")).toContain("rotate?");
    expect(lineOf(r.out, "NEW")).not.toContain("rotate?");
  });
  test("CLI: user-owned repo never asks for organization secrets", () => {
    const r = secretsRun(["o/r"], { ...EMPTY, repo: { default_branch: "main", name: "r", owner: { login: "o", type: "User" } } });
    expect(r.status).toBe(0);
    expect(r.calls).not.toContain("organization-secrets");
    expect(secretsRun(["o/r"], EMPTY).calls).toContain("organization-secrets"); // the control: an org repo asks
  });
  test("CLI: an unreadable GET is FAIL in its cell, exit 0", () => {
    const r = secretsRun(["o/r"], { ...EMPTY, secrets: { __err: "gh: boom (HTTP 500)" }, depsecrets: { secrets: [sec("DEP_ONE")] } });
    expect(r.status).toBe(0);
    expect(r.out).toContain("FAIL: gh api repos/o/r/actions/secrets");
    expect(r.out).toContain("DEP_ONE"); // the other scopes still print
  });
  test("CLI: a Dependabot secret read only in a workflow is used", () => {
    const r = secretsRun(["o/r"], { ...EMPTY, depsecrets: { secrets: [sec("DEP_WF"), sec("DEP_YML"), sec("DEP_NONE")] },
      contents__github_workflows: wfDir("x.yml"), contents__github_workflows_x_yml: b64(wf(step("secrets.dep_wf"))),
      contents__github_dependabot_yml: b64("version: 2\nregistries:\n  r:\n    token: ${{secrets.DEP_YML}}\n") });
    expect(lineOf(r.out, "DEP_WF")).toContain("| used |");
    expect(lineOf(r.out, "DEP_YML")).toContain("| used |");
    expect(lineOf(r.out, "DEP_NONE")).toContain("| unused |");
  });
  test("CLI: a Dependabot secret read only in dependabot.yaml is used", () => {
    const r = secretsRun(["o/r"], { ...EMPTY, depsecrets: { secrets: [sec("DEP_YAML"), sec("DEP_NONE")] },
      contents__github_dependabot_yaml: b64("version: 2\nregistries:\n  r:\n    token: ${{secrets.DEP_YAML}}\n") });
    expect(lineOf(r.out, "DEP_YAML")).toContain("| used |");
    expect(lineOf(r.out, "DEP_NONE")).toContain("| unused |");
  });
  test("CLI: 404 on both dependabot files means no file: unused, no unreadable note", () => {
    const r = secretsRun(["o/r"], { ...EMPTY, depsecrets: { secrets: [sec("DEP_NONE")] } });
    expect(lineOf(r.out, "DEP_NONE")).toContain("| unused |");
    expect(r.out).not.toContain("dependabot file unreadable");
  });
  test("CLI: no secret value or file content reaches the output (sentinel)", () => {
    const gh = { ...EMPTY,
      secrets: { secrets: [sec("NPM_TOKEN", 10, { value: "SENTINEL-1" })] },
      envs: { environments: [{ name: "production" }] },
      envsecrets: { secrets: [sec("VERCEL_TOKEN", 10, { encrypted_value: "SENTINEL-2" })] },
      contents__github_workflows: [...wfDir("x.yml"), { name: ".env", type: "file", path: ".github/workflows/.env" }],
      contents__github_workflows_x_yml: b64(wf(`    # SENTINEL-3\n${step("secrets.NPM_TOKEN")}`)),
      contents__github_workflows__env: b64("TOKEN=SENTINEL-5\n"),
      contents__github_dependabot_yml: b64("version: 2\nregistries:\n  r:\n    type: npm-registry\n    password: SENTINEL-4\n"),
      whois: { type: "Organization" }, repolist: [{ name: "r", isArchived: false, defaultBranchRef: { name: "main" } }],
      orgactsecrets: { secrets: [] }, orgdepsecrets: { secrets: [] } };
    for (const args of [["o/r"], ["--all", "--owner", "o"]]) {
      const r = secretsRun(args, gh);
      expect(r.status).toBe(0);
      expect(r.out).not.toContain("SENTINEL");
      expect(r.out).toContain("NPM_TOKEN"); // the control: the same fixture still lists its names
      expect(r.out).toContain("VERCEL_TOKEN");
    }
  });
  describe("--all on an organization", () => {
    const repolist = [{ name: "r", isArchived: false, defaultBranchRef: { name: "main" } }];
    const orgGh = (extra: Record<string, unknown> = {}) => ({ ...EMPTY, whois: { type: "Organization" }, repolist,
      orgactsecrets: { secrets: [sec("ORG_USED"), sec("ORG_NONE")] }, orgdepsecrets: { secrets: [] },
      contents__github_workflows: wfDir("x.yml"), contents__github_workflows_x_yml: b64(wf(step("secrets.ORG_USED"))), ...extra });
    const noOrgFetch = (calls: string) => expect(calls).not.toContain("repos/o/r/actions/organization-secrets"); // 3a Ruling 13
    test("CLI: an org secret referenced in a repo is used; one referenced nowhere is unused (every repo readable)", () => {
      const r = secretsRun(["--all", "--owner", "o"], orgGh());
      expect(r.status).toBe(0);
      expect(lineOf(r.out, "ORG_USED")).toContain("| used |");
      expect(lineOf(r.out, "ORG_NONE")).toContain("| unused |");
      noOrgFetch(r.calls);
    });
    test("CLI: an unreadable repo's workflows make every org verdict unknown, with the note", () => {
      const r = secretsRun(["--all", "--owner", "o"], orgGh({ contents__github_workflows: { __err: "gh: boom (HTTP 500)" } }));
      expect(r.status).toBe(0);
      for (const n of ["ORG_USED", "ORG_NONE"]) expect(lineOf(r.out, n)).toContain("| unknown (files unreadable) |");
      expect(r.out).toContain("workflows unreadable in: r; org secret use is unknown");
      noOrgFetch(r.calls);
    });
    test("CLI: a repo list cut at 1000 makes every org verdict unknown, never unused", () => {
      // every entry is "r": the fake serves only that name, so all 1000 stay readable (the verdict must come from the cut)
      const many = Array.from({ length: 1000 }, () => ({ name: "r", isArchived: false, defaultBranchRef: { name: "main" } }));
      const r = secretsRun(["--all", "--owner", "o"], orgGh({ repolist: many }));
      expect(r.status).toBe(0);
      expect(r.out).toContain("the list was cut at 1000: more may exist");
      for (const n of ["ORG_USED", "ORG_NONE"]) expect(lineOf(r.out, n)).toContain("unknown (list cut at 1000)");
      expect(r.out).not.toContain("| unused |");
    }, 120_000);
  });
  test("CLI: no arguments, a bad slug, --all with a repo: exit 2", () => {
    expect(secretsRun([]).status).toBe(2);
    expect(secretsRun(["not a slug"]).status).toBe(2);
    expect(secretsRun(["--all", "o/r"]).status).toBe(2);
  });
});
