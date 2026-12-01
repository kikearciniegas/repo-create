// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Rafael Arciniegas
// `cleanup.ts <owner/name>`: lists the deletion candidates of one repo (stale branches, per-PR caches, old artifacts,
// unused environments, orphan deploy keys, unused secrets), read-only. `--delete <key>` and `--delete-all <kind>=<N>`
// name what to delete; candidates are recomputed at that moment and anything not a live candidate refuses the whole run.
// Exit 0 = a listing was printed, or every written item read back gone; 1 = a write was attempted and failed or did not
// read back gone (the rest print `not attempted`); 2 = nothing written (usage, refusal, unreadable repo).
import { spawnSync } from "node:child_process";
import { ghGet } from "./lib/gh.ts";
import { candidates, delArgv, envUse, KINDS, noPr, others, parseKey, readback, refuse, secretKey, unreadable, unusedEnvs, type Cand, type Kind, type Src } from "./lib/delete.ts";
import { inventory, list, msgOf } from "./lib/inventory.ts";

const usage = (code: number): never => {
  console.error("usage: bun cleanup.ts <owner/name>                      # list candidates (read-only)\n       bun cleanup.ts <owner/name> --delete <key> [--delete <key>]...   # keys exactly as listed, one per flag\n       bun cleanup.ts <owner/name> --delete-all <kind>=<N> # N = the live candidate count of that kind");
  process.exit(code);
};
const argv = process.argv.slice(2);
let slug = "";
const named: string[] = [], all: [Kind, number][] = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--delete") named.push(argv[++i] ?? usage(2));
  else if (a === "--delete-all") {
    const m = /^(\w+)=(\d+)$/.exec(argv[++i] ?? usage(2));
    if (!m || !KINDS.includes(m[1] as Kind)) usage(2);
    all.push([m![1] as Kind, Number(m![2])]);
  } else if (a === "-h" || a === "--help") usage(0);
  else if (!slug && !a.startsWith("-")) slug = a;
  else usage(2);
}
if (!slug) usage(2);
if (!/^[\w.-]+\/[\w.-]+$/.test(slug)) { console.error(`not an owner/name: ${slug}`); process.exit(2); }

const repo = ghGet(`repos/${slug}`);
if (!repo.ok) { console.error(repo.msg.split("\n")[0]); process.exit(2); }
const defaultBranch: string = repo.data?.default_branch ?? "";
if (!defaultBranch) { console.error(`cannot read the default branch of ${slug}`); process.exit(2); }

/** Everything is fetched fresh on every run: a delete never trusts an earlier listing. */
const fails: string[] = [];
const get = (label: string, path: string, key: string): Src<any> => {
  const r = list(`repos/${slug}/${path}`, key);
  if (r.ok) return r.items;
  fails.push(`${label}: ${msgOf(r)}`);
  return { err: msgOf(r) };
};
const inv = inventory(slug, repo.data?.owner?.type === "Organization", defaultBranch);
const secretFails = inv.section.notes.filter((n) => !n.startsWith("organization secrets") && /FAIL:|blocked by plan/.test(n));
const input = {
  slug, defaultBranch, now: new Date(),
  branches: get("branches", "branches", ""), pulls: get("pull requests", "pulls?state=all", ""),
  caches: get("caches", "actions/caches", "actions_caches"), artifacts: get("artifacts", "actions/artifacts", "artifacts"),
  envs: get("environments", "environments", "environments"), keys: get("deploy keys", "keys", ""),
  secrets: secretFails.length ? { err: secretFails.join("; ") } : inv.section.items, wf: inv.wf,
};
// one read per PR-less branch (D2 `review`): its last-commit date; unreadable stays undefined = unknown
const dates: Record<string, string | undefined> = {};
for (const n of noPr(input)) {
  const r = ghGet(`repos/${slug}/branches/${n.split("/").map(encodeURIComponent).join("/")}`);
  const d = r.ok ? r.data?.commit?.commit?.committer?.date : undefined;
  dates[n] = typeof d === "string" ? d : undefined;
}
// one read per environment no workflow names (D5 deploy guard): its newest deployment; null = none, undefined = unknown
const deploys: Record<string, string | null | undefined> = {};
for (const n of unusedEnvs(input)) {
  const r = ghGet(`repos/${slug}/deployments?environment=${encodeURIComponent(n)}&per_page=1`);
  const d = r.ok && Array.isArray(r.data) ? (r.data.length ? r.data[0]?.created_at : null) : undefined;
  deploys[n] = d === null || typeof d === "string" ? d : undefined;
}
const live: Cand[] = candidates({ ...input, dates, deploys });
const rest = others({ ...input, dates, deploys });

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
if (named.length || all.length) {
  const why = refuse(named, live, all, unreadable(input));
  if (why) { console.error(`refused, nothing written: ${why}`); process.exit(2); }
  const todo = [...new Set([...named, ...all.flatMap(([k]) => live.filter((c) => c.kind === k).map((c) => c.key))])];
  // every argv is built before the first write: a malformed key or id throws here, with nothing written
  const argvs = new Map<string, string[]>();
  try { for (const k of todo) argvs.set(k, delArgv(slug, k)); } catch (e) { console.error(`refused, nothing written: ${(e as Error).message}`); process.exit(2); }
  // secrets before environments: deleting an environment deletes its secrets, so a later secret DELETE would fail
  const ORDER: Kind[] = ["branch", "cache", "artifact", "secret", "env", "key"];
  // a kind missing from ORDER would drop its keys silently: refuse instead
  if (todo.some((k) => !ORDER.includes(parseKey(k)!.kind)) || KINDS.some((k) => !ORDER.includes(k))) { console.error("refused, nothing written: a kind has no delete order"); process.exit(2); }
  // From here on something may be written: every outcome exits 0 or 1, never 2.
  /** D9: the keys of one kind still listed on a fresh, fully paged read, or why it could not be read. */
  const present = (kind: Kind): Set<string> | { err: string } => {
    if (kind === "secret") {
      const again = inventory(slug, repo.data?.owner?.type === "Organization", defaultBranch);
      const bad = again.section.notes.filter((n) => !n.startsWith("organization secrets") && /FAIL:|blocked by plan/.test(n));
      return bad.length ? { err: bad.join("; ") } : new Set(again.section.items.flatMap((s) => secretKey(s) ?? []));
    }
    const [path, key, id] = { branch: ["branches", "", "name"], cache: ["actions/caches", "actions_caches", "id"], artifact: ["actions/artifacts", "artifacts", "id"], env: ["environments", "environments", "name"], key: ["keys", "", "id"] }[kind as Exclude<Kind, "secret">];
    const r = list(`repos/${slug}/${path}`, key);
    return r.ok ? new Set(r.items.map((x) => `${kind}:${x?.[id]}`)) : { err: msgOf(r) };
  };
  console.log(`repo-create: cleanup of ${slug}\n\n| key | result |\n|---|---|`);
  let bad = false;
  const left = ORDER.flatMap((kind) => todo.filter((k) => parseKey(k)!.kind === kind));
  for (const kind of ORDER) {
    const written: string[] = [];
    let failed = "";
    while (left.length && parseKey(left[0])!.kind === kind) {
      const key = left.shift()!;
      const r = spawnSync("gh", argvs.get(key)!,{ encoding: "utf8" });
      if (r.status !== 0) { failed = `| ${cell(key)} | FAILED: ${cell((r.stderr || String(r.error ?? "failed")).trim().split("\n")[0])} |`; break; }
      written.push(key);
    }
    for (const { key, verdict } of written.length ? readback(written, present(kind)) : []) { console.log(`| ${cell(key)} | ${cell(verdict)} |`); bad ||= verdict !== "gone"; }
    if (failed) { console.log(failed); bad = true; }
    if (bad) break; // stop at the first failure: nothing later is attempted
  }
  for (const k of left) console.log(`| ${cell(k)} | not attempted |`);
  process.exit(bad ? 1 : 0);
}

console.log(`repo-create: cleanup candidates for ${slug} (read-only; nothing written)\n`);
console.log("| key | why | evidence |\n|---|---|---|");
for (const c of live) console.log(`| ${[c.key, c.reason, c.ev].map(cell).join(" | ")} |`);
if (!live.length) console.log("(no candidates)");
console.log("");
for (const k of KINDS) console.log(`- ${k}: ${live.filter((c) => c.kind === k).length}`);
if (rest.length) {
  console.log("\nListed, never candidates (review = a human decides; unknown = could not be judged):\n\n| key | state | evidence |\n|---|---|---|");
  for (const r of rest) console.log(`| ${[r.key, r.state, r.ev].map(cell).join(" | ")} |`);
}
const org = inv.section.items.filter((x) => x.scope.startsWith("org")).map((x) => x.name);
if (org.length) console.log(`\n- organization secrets (never candidates): ${org.map(cell).join(", ")}`);
// an unreadable org-secrets list never blocks repo candidates, but it is reported, not dropped
const notes = [...fails, ...secretFails.map((n) => `secrets: ${n}`), ...inv.section.notes.filter((n) => n.startsWith("organization secrets"))];
const eu = envUse(input.wf);
if ("unknown" in eu) notes.push(`environments: unknown (${eu.unknown}), none is a candidate`);
for (const n of notes) console.log(`\n- FAIL/unknown: ${cell(n)}`);
console.log(`
Candidates are never a verdict: unknown items are listed above as FAIL or unknown and are never candidates.
- Branches: a closed PR whose head is the branch's head, and no open PR. A branch with no PR is only ever listed as review (stale) or unknown.
- Environments: deleting one also deletes its secrets and protection rules.
Delete with --delete <key> [--delete <key>]... (keys as printed) or --delete-all <kind>=<N> (N = the count above); anything that is no longer a candidate refuses the whole run.`);
