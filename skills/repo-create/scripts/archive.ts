// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Rafael Arciniegas
// `archive.ts <owner/name> --step <keys|secrets|envs|hooks|actions|archive> [--confirm <owner/name>]`: empties and then
// archives one repo, one step at a time. Without --confirm a step is a listing (read-only). A step refuses (exit 2, nothing
// written) while any EARLIER step's collection is non-empty or unreadable. The repo is retired, so items are deleted
// regardless of use: the secret values live in 1Password.
// Exit 0 = a listing was printed, or every written item read back as gone; 1 = a write was attempted and failed or did
// not read back gone (FAILED or UNVERIFIED); 2 = nothing was written (usage, refusal, unreadable).
import { spawnSync } from "node:child_process";
import { ghGet } from "./lib/gh.ts";
import { delArgv, readback, secretKey } from "./lib/delete.ts";
import { inventory, list, msgOf } from "./lib/inventory.ts";

const STEPS = ["keys", "secrets", "envs", "hooks", "actions", "archive"] as const;
type Step = (typeof STEPS)[number];
const usage = (code: number): never => {
  console.error(`usage: bun archive.ts <owner/name> --step <${STEPS.join("|")}>                    # list what the step would do (read-only)\n       bun archive.ts <owner/name> --step <step> --confirm <owner/name>  # do it; --confirm must equal the slug`);
  process.exit(code);
};
const argv = process.argv.slice(2);
let slug = "", step = "", confirm: string | undefined;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--step") step = argv[++i] ?? usage(2);
  else if (a === "--confirm") confirm = argv[++i] ?? usage(2);
  else if (a === "-h" || a === "--help") usage(0);
  else if (!slug && !a.startsWith("-")) slug = a;
  else usage(2);
}
if (!slug || !STEPS.includes(step as Step)) usage(2);
if (!/^[\w.-]+\/[\w.-]+$/.test(slug)) { console.error(`not an owner/name: ${slug}`); process.exit(2); }
if (confirm !== undefined && confirm !== slug) { console.error(`refused, nothing written: --confirm ${confirm} is not ${slug}`); process.exit(2); }

const repo = ghGet(`repos/${slug}`);
if (!repo.ok) { console.error(repo.msg.split("\n")[0]); process.exit(2); }
const defaultBranch: string = repo.data?.default_branch ?? "";
if (!defaultBranch) { console.error(`cannot read the default branch of ${slug}`); process.exit(2); }

type Coll = string[] | { err: string };
const ids = (path: string, key: string, kind: string, id: string): Coll => {
  const r = list(`repos/${slug}/${path}`, key);
  if (!r.ok) return { err: msgOf(r) };
  // a hook id becomes a URL segment: anything but digits is unknown, never written
  if (kind === "hook" && r.items.some((x) => !/^\d+$/.test(String(x?.[id])))) return { err: "a webhook has a missing or non-numeric id" };
  return r.items.map((x) => `${kind}:${x?.[id]}`);
};
/** What one step still has to do, read fresh: the keys of the items present, or why that cannot be read. */
const read: Record<Step, () => Coll> = {
  keys: () => ids("keys", "", "key", "id"),
  secrets: () => {
    const inv = inventory(slug, repo.data?.owner?.type === "Organization", defaultBranch);
    const bad = inv.section.notes.filter((n) => !n.startsWith("organization secrets") && /FAIL:|blocked by plan/.test(n));
    return bad.length ? { err: bad.join("; ") } : inv.section.items.flatMap((s) => secretKey(s) ?? []);
  },
  envs: () => ids("environments", "environments", "env", "name"),
  hooks: () => ids("hooks", "", "hook", "id"),
  actions: () => {
    const r = ghGet(`repos/${slug}/actions/permissions`);
    if (!r.ok) return { err: r.msg.split("\n")[0] };
    return typeof r.data?.enabled === "boolean" ? (r.data.enabled ? ["actions:enabled"] : []) : { err: "unexpected answer from actions/permissions" };
  },
  archive: () => {
    const r = ghGet(`repos/${slug}`);
    if (!r.ok) return { err: r.msg.split("\n")[0] };
    return typeof r.data?.archived === "boolean" ? (r.data.archived ? [] : ["archive:repo"]) : { err: "unexpected answer from repos/" + slug };
  },
};
const argvOf = (k: string): string[] =>
  k === "actions:enabled" ? ["api", "-X", "PUT", `repos/${slug}/actions/permissions`, "-F", "enabled=false"]
  : k === "archive:repo" ? ["api", "-X", "PATCH", `repos/${slug}`, "-F", "archived=true"]
  : k.startsWith("hook:") ? ["api", "-X", "DELETE", `repos/${slug}/hooks/${k.slice(5)}`]
  : delArgv(slug, k);

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
const upTo = STEPS.slice(0, STEPS.indexOf(step as Step) + 1);
const state = upTo.map((s) => [s, read[s]()] as const);
const mine = state[state.length - 1][1];
const blockers = state.slice(0, -1).flatMap(([s, c]) => "err" in c ? [`${s} unreadable: ${c.err}`] : c.length ? [`${s} not empty (${c.length})`] : []);

if (!Array.isArray(mine)) { console.error(`refused, nothing written: ${step} unreadable: ${mine.err}`); process.exit(2); }

if (confirm === undefined) {
  console.log(`repo-create: archive step ${step} for ${slug} (read-only; nothing written)\n`);
  console.log(mine.length ? mine.map((k) => `- ${cell(k)}`).join("\n") : `(${step}: nothing to do)`);
  if (blockers.length) console.log(`\nBlocked now: ${blockers.join("; ")}. Run the earlier steps first.`);
  console.log(`\nThe repo is being retired: items are deleted regardless of use; the secret values live in 1Password.\nRun with --confirm ${slug} to do this step.`);
  process.exit(0);
}
if (blockers.length) { console.error(`refused, nothing written: ${blockers.join("; ")}`); process.exit(2); }

// every argv is built before the first write: a malformed key throws here, with nothing written
let argvs: string[][] = [];
try { argvs = mine.map(argvOf); } catch (e) { console.error(`refused, nothing written: ${(e as Error).message}`); process.exit(2); }
// From here on something may be written: every outcome exits 0 or 1, never 2.
console.log(`repo-create: archive step ${step} for ${slug}\n\n| item | result |\n|---|---|`);
const written: string[] = [];
let failed = "", i = 0;
for (; i < mine.length; i++) {
  const r = spawnSync("gh", argvs[i],{ encoding: "utf8" });
  if (r.status !== 0) { failed = `| ${cell(mine[i])} | FAILED: ${cell((r.stderr || String(r.error ?? "failed")).trim().split("\n")[0])} |`; i++; break; }
  written.push(mine[i]);
}
let bad = false;
if (written.length) {
  const after = read[step as Step]();
  for (const { key, verdict } of readback(written, Array.isArray(after) ? new Set(after) : after)) { console.log(`| ${cell(key)} | ${cell(verdict)} |`); bad ||= verdict !== "gone"; }
}
if (failed) { console.log(failed); bad = true; }
for (const k of mine.slice(i)) console.log(`| ${cell(k)} | not attempted |`);
process.exit(bad ? 1 : 0);
