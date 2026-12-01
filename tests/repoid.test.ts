// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Rafael Arciniegas
// lib/repoid.ts (read-back by repository id) and lib/names.ts. The functions spawn `gh` themselves, so the tests run them in a
// session whose PATH holds only the fake gh; a small probe script prints each answer as JSON, and calls.log proves the route.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { harness } from "./fixture";
const ROOT = mkdtempSync(join(tmpdir(), "repo-create-repoid-test-"));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));
const { session } = harness(ROOT);
// names.ts reads the prefixes file when it loads: point it at the fixture's before importing.
process.env.REPO_CREATE_PREFIXES_FILE = join(ROOT, "prefixes");
const { slugGuard } = await import("../skills/repo-create/scripts/lib/repoid.ts");
const { PREFIX, PREFIX_WORDS, RANDOMISH } = await import("../skills/repo-create/scripts/lib/names.ts");

const LIB = join(import.meta.dir, "../skills/repo-create/scripts/lib/repoid.ts");
// argv: <fn> <json args>; prints the answer as JSON. `want` for readBack is the source of a predicate over the body.
const PROBE = join(ROOT, "probe.ts");
writeFileSync(PROBE, `import * as m from ${JSON.stringify(LIB)};
const [fn, a] = process.argv.slice(2), args = JSON.parse(a);
if (fn === "readBack") args[1] = new Function("d", "return " + args[1]);
console.log(JSON.stringify((m as any)[fn](...args)));
`);
const call = (gh: Record<string, unknown>, fn: string, ...args: unknown[]) => {
  const s = session(PROBE, gh), r = s.run([fn, JSON.stringify(args)]);
  return { ans: JSON.parse(r.out.trim().split("\n").pop()!), calls: r.calls, writes: r.writes };
};
const E = (t: string) => ({ __err: t });

describe("lib/repoid.ts", () => {
  test("R1 slugGuard compares ignoring case and names the current slug", () => {
    expect(slugGuard("O/R", { full_name: "o/r" })).toBe("");
    expect(slugGuard("o/old", { full_name: "o/prod" })).toContain("o/prod");
    expect(slugGuard("o/r", {})).not.toBe("");
    expect(slugGuard("o/r", null)).not.toBe("");
  });
  test("R2 oldSlug: gone on 404, same on the same id, other on a different id, unknown on 500", () => {
    const seen = (repo: unknown) => call({ repo }, "oldSlug", "o/r", 1).ans;
    expect(seen(E("gh: Not Found (HTTP 404)"))).toBe("gone");
    expect(seen({ id: 1, full_name: "o/r" })).toBe("same");
    expect(seen({ id: 2, full_name: "o/r" })).toBe("other");
    expect(seen(E("gh: Server Error (HTTP 500)"))).toBe("unknown");
  });
  test("R3 readBack: done, not yet, and unknown with GitHub's reason", () => {
    const rb = (byid: unknown) => call({ byid }, "readBack", 1, "d.name === 'new'").ans;
    expect(rb({ id: 1, name: "new" })).toMatchObject({ verdict: "done" });
    expect(rb({ id: 1, name: "old" })).toMatchObject({ verdict: "not yet" });
    const u = rb(E("gh: Boom (HTTP 500)"));
    expect(u.verdict).toBe("unknown");
    expect(u.ev).toContain("gh: Boom (HTTP 500)");
  });
  test("R4 apiWrite: ok on exit 0, the HTTP 422 line verbatim on exit 1", () => {
    const ok = call({}, "apiWrite", ["api", "-X", "PATCH", "repos/o/r"]);
    expect(ok.ans).toEqual({ ok: true, err: "" });
    expect(ok.writes).toContain("WRITE PATCH repos/o/r");
    const bad = call({ repo: { id: 1, full_name: "o/r", __wfail: "gh: Validation Failed (HTTP 422)\nsecond line" } }, "apiWrite", ["api", "-X", "PATCH", "repos/o/r"]);
    expect(bad.ans).toEqual({ ok: false, err: "gh: Validation Failed (HTTP 422)" });
  });
  test("R5 byId asks repositories/<id>, never repos/", () => {
    const r = call({}, "byId", 1);
    expect(r.ans.ok).toBe(true);
    expect(r.calls.trim().split("\n")).toEqual(["api repositories/1"]);
  });
});

describe("lib/names.ts", () => {
  test("R6 RANDOMISH accepts a development name and rejects a product name", () => {
    expect(RANDOMISH.test("amber-falcon-123")).toBe(true);
    expect(RANDOMISH.test("acme")).toBe(false);
  });
  test("R7 PREFIX is built from the prefixes file: matches acme_x, not other", () => {
    expect(PREFIX_WORDS).toContain("acme");
    expect(PREFIX.test("acme_x")).toBe(true);
    expect(PREFIX.test("other")).toBe(false);
  });
});
