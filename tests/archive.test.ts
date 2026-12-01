// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Rafael Arciniegas
// `archive.ts`: one step at a time, each refused while an earlier step's collection is not empty. Tests run the real CLI
// against the fake gh, which logs every call: "nothing written" is proven from writes.log, never from an exit code.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { harness, REPO } from "./fixture";

const ROOT = mkdtempSync(join(tmpdir(), "repo-create-archive-test-"));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));
const { archiveRun } = harness(ROOT);

const NOT_FOUND = { __err: "gh: Not Found (HTTP 404)" };
/** Everything archive reads, all empty and Actions off: a test overrides what it exercises. */
const CLEAN = {
  repo: { ...REPO, archived: false }, actperm: { enabled: false },
  keys: [], hooks: [], envs: { total_count: 0, environments: [] }, envsecrets: { total_count: 0, secrets: [] },
  secrets: { total_count: 0, secrets: [] }, depsecrets: { total_count: 0, secrets: [] }, orgsecrets: { total_count: 0, secrets: [] },
  contents__github_workflows: [], contents__github_dependabot_yml: NOT_FOUND, contents__github_dependabot_yaml: NOT_FOUND,
};
const key = (id: number) => ({ id, title: `k${id}`, read_only: true });
const hook = (id: number) => ({ id, config: { url: "https://h.invalid/x" } });
const STEPS = ["keys", "secrets", "envs", "hooks", "actions", "archive"];
const CALL = /^(api [^ ]+|repo list .*)$/;

describe("archive.ts", () => {
  test("CLI: every step without --confirm is a listing: nothing written, every call a read", () => {
    for (const s of STEPS) {
      const r = archiveRun(["o/r", "--step", s], { ...CLEAN, keys: [key(1)] });
      expect(r.writes).toBe("");
      expect(r.status).toBe(0);
      expect(r.calls.trim().split("\n").every((l) => CALL.test(l))).toBe(true);
      expect(r.out).toContain(s);
    }
  });

  test("CLI: --confirm that is not the slug byte for byte: exit 2, nothing written", () => {
    const r = archiveRun(["o/r", "--step", "keys", "--confirm", "o/x"], { ...CLEAN, keys: [key(1)] });
    expect(r.status).toBe(2);
    expect(r.writes).toBe("");
  });

  test("CLI: an unknown --step, or none: exit 2, nothing written", () => {
    for (const args of [["o/r", "--step", "nope"], ["o/r", "--confirm", "o/r"], ["o/r", "--step", "keys", "--step"]]) {
      const r = archiveRun(args, { ...CLEAN, keys: [key(1)] });
      expect(r.status).toBe(2);
      expect(r.writes).toBe("");
    }
  });

  test("CLI: --step secrets while a deploy key exists is refused: an earlier step is not empty", () => {
    const r = archiveRun(["o/r", "--step", "secrets", "--confirm", "o/r"], { ...CLEAN, keys: [key(1)], secrets: { total_count: 1, secrets: [{ name: "A", updated_at: "2026-01-01T00:00:00Z" }] } });
    expect(r.status).toBe(2);
    expect(r.writes).toBe("");
    expect(r.out).toContain("keys");
  });

  test("CLI: --step archive while Actions is enabled is refused", () => {
    const r = archiveRun(["o/r", "--step", "archive", "--confirm", "o/r"], { ...CLEAN, actperm: { enabled: true } });
    expect(r.status).toBe(2);
    expect(r.writes).toBe("");
    expect(r.out).toContain("actions");
  });

  test("CLI: an unreadable earlier collection refuses the step (unknown is not empty)", () => {
    const r = archiveRun(["o/r", "--step", "hooks", "--confirm", "o/r"], { ...CLEAN, keys: { __err: "gh: Server Error (HTTP 500)" } });
    expect(r.status).toBe(2);
    expect(r.writes).toBe("");
  });

  test("CLI: --step keys --confirm deletes every key and reads each back as gone", () => {
    const r = archiveRun(["o/r", "--step", "keys", "--confirm", "o/r"], { ...CLEAN, keys: [key(1), key(2)], keys__after: [] });
    expect(r.status).toBe(0);
    expect(r.writes).toContain("WRITE DELETE repos/o/r/keys/1");
    expect(r.writes).toContain("WRITE DELETE repos/o/r/keys/2");
    expect(r.out).toMatch(/key:1 \| gone/);
    expect(r.out).toMatch(/key:2 \| gone/);
  });

  test("CLI: --step actions --confirm PUTs enabled=false and reads enabled == false back", () => {
    const r = archiveRun(["o/r", "--step", "actions", "--confirm", "o/r"], { ...CLEAN, actperm: { enabled: true, __after: { enabled: false } } });
    expect(r.status).toBe(0);
    expect(r.writes).toContain("WRITE PUT repos/o/r/actions/permissions -F enabled=false");
    expect(r.out).toContain("gone");
  });

  test("CLI: --step actions whose PUT exits 0 but Actions stays enabled: FAILED, exit 1", () => {
    const r = archiveRun(["o/r", "--step", "actions", "--confirm", "o/r"], { ...CLEAN, actperm: { enabled: true } });
    expect(r.status).toBe(1);
    expect(r.out).toContain("FAILED: still present");
  });

  test("CLI: --step archive --confirm after every earlier step is empty PATCHes archived=true and reads true back", () => {
    const r = archiveRun(["o/r", "--step", "archive", "--confirm", "o/r"], { ...CLEAN, repo: { ...REPO, archived: false, __after: { ...REPO, archived: true } } });
    expect(r.status).toBe(0);
    expect(r.writes).toContain("WRITE PATCH repos/o/r -F archived=true");
    expect(r.out).toContain("gone");
  });

  test("CLI: --step secrets deletes a used secret and an environment secret (environments/a%2Fb/secrets/S), and never writes an org secret", () => {
    const wf = { contents__github_workflows: [{ name: "d.yml", type: "file", path: ".github/workflows/d.yml" }],
      contents__github_workflows_d_yml: { content: Buffer.from("name: d\non: push\njobs:\n  j:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ${{ secrets.USED }}\n").toString("base64"), encoding: "base64" } };
    const gone = { total_count: 0, secrets: [] };
    const r = archiveRun(["o/r", "--step", "secrets", "--confirm", "o/r"], { ...CLEAN, ...wf,
      secrets: { total_count: 1, secrets: [{ name: "USED", updated_at: "2026-01-01T00:00:00Z" }], __after: gone },
      envs: { total_count: 1, environments: [{ name: "a/b" }] },
      envsecrets: { total_count: 1, secrets: [{ name: "S", updated_at: "2026-01-01T00:00:00Z" }], __after: gone },
      orgsecrets: { total_count: 1, secrets: [{ name: "ORG_ONE", updated_at: "2026-01-01T00:00:00Z" }] } });
    expect(r.status).toBe(0);
    expect(r.writes).toContain("WRITE DELETE repos/o/r/actions/secrets/USED");
    expect(r.writes).toContain("WRITE DELETE repos/o/r/environments/a%2Fb/secrets/S");
    expect(r.writes).not.toContain("ORG_ONE");
    expect(r.writes.trim().split("\n").length).toBe(2);
  });

  test("CLI: --step envs writes environments/a%2Fb (the name is one path segment)", () => {
    const r = archiveRun(["o/r", "--step", "envs", "--confirm", "o/r"], { ...CLEAN, envs: { total_count: 1, environments: [{ name: "a/b" }], __after: { total_count: 0, environments: [] } } });
    expect(r.status).toBe(0);
    expect(r.writes.trim()).toBe("WRITE DELETE repos/o/r/environments/a%2Fb");
  });

  test("CLI: --step archive whose PATCH exits 0 but the repo stays unarchived: FAILED, exit 1", () => {
    const r = archiveRun(["o/r", "--step", "archive", "--confirm", "o/r"], CLEAN);
    expect(r.writes).toContain("WRITE PATCH repos/o/r -F archived=true");
    expect(r.status).toBe(1);
    expect(r.out).toContain("FAILED: still present");
  });

  test("CLI: a hook with a non-numeric or missing id refuses the step, nothing written; so does an unbuildable argv", () => {
    for (const hooks of [[hook(1), { id: "../x" }], [{ config: {} }]]) {
      const r = archiveRun(["o/r", "--step", "hooks", "--confirm", "o/r"], { ...CLEAN, hooks });
      expect(r.status).toBe(2);
      expect(r.writes).toBe("");
    }
    // an environment named "." cannot be addressed: no DELETE argv, so the first item is not written either
    const e = archiveRun(["o/r", "--step", "envs", "--confirm", "o/r"], { ...CLEAN, envs: { total_count: 2, environments: [{ name: "ok" }, { name: "." }] } });
    expect(e.status).toBe(2);
    expect(e.writes).toBe("");
  });

  test("CLI: a DELETE that fails stops the step: earlier items read back, the failure is shown, the rest not attempted, exit 1", () => {
    const r = archiveRun(["o/r", "--step", "hooks", "--confirm", "o/r"], { ...CLEAN, hooks: [hook(1), hook(2), hook(3)], hooks__after: [hook(2), hook(3)], hooks__wfail_2: "gh: Forbidden (HTTP 403)" });
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/hook:1 \| gone/);
    expect(r.out).toMatch(/hook:2 \| FAILED: gh: Forbidden/);
    expect(r.out).toMatch(/hook:3 \| not attempted/);
    expect(r.writes).not.toContain("hooks/3");
  });
});
