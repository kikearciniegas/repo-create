// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Rafael Arciniegas
// `audit.ts --all`: one read-only report over every repo of an owner. The real audit is the judge
// (one shallow temp clone per repo, deleted after); this adds storage GETs and the owner's minutes.
// Nothing here writes to GitHub. Unknown is FAIL, never 0 and never PASS.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Row } from "./apply.ts";
import { ghGet, run } from "./gh.ts";
import { LIMIT } from "./owner.ts";
import { minutesOf, planOf } from "./plans.ts";

type AuditJson = { slug: string; plan: string | null; isOrg: boolean; rows: Row[] };
export type Extra = { name: string; vis: string; archived: boolean; size: string; pushed: string; cache: string; artifacts: string; lfs: string; minutes: string };

/** Describe a clone (a depth-1 clone has one commit; its hooks are not the owner's), so they never count as repo drift. */
export const LOCAL_ONLY = new Set(["commit-email-noreply", "gitleaks-precommit"]);
/** The same on every repo of one owner: printed once under the table. */
export const OWNER_ROWS = new Set(["plan-detected", "plan-minutes", "org-baseline", "account-2fa"]);
export const STALE_MONTHS = 6; // a choice
export const CACHE_LIMIT_GB = 10; // spec §7; not re-verified

export function drift(rows: Row[]): { fail: string[]; blocked: string[] } {
  const ids = (s: Row["status"]) => rows.filter((r) => r.status === s && !LOCAL_ONLY.has(r.id) && !OWNER_ROWS.has(r.id)).map((r) => r.id);
  return { fail: ids("fail"), blocked: ids("blocked") };
}

export function stale(pushedAt: string, now: Date): boolean {
  const d = new Date(pushedAt);
  d.setUTCMonth(d.getUTCMonth() + STALE_MONTHS);
  return d <= now; // an unreadable date is NaN: not claimed stale
}

/** Per-repo minutes from the filtered `Actions Linux` rows. Unreliable when a row has no repositoryName or when one row carries everything (2026-11-08). */
export function split(items: any[], names: string[]): { reliable: boolean; why: string; byRepo: Map<string, number>; outside: number } {
  const named = items.filter((i) => i.repositoryName);
  const why = named.length < items.length ? "a usage row carries no repositoryName" : items.length === 1 ? "the report has one Actions Linux row for the whole owner" : "";
  const sum = new Map<string, number>();
  let outside = 0;
  for (const i of named) {
    const q = Number(i.quantity ?? 0);
    if (names.includes(i.repositoryName)) sum.set(i.repositoryName, (sum.get(i.repositoryName) ?? 0) + q); else outside += q;
  }
  return { reliable: !why, why, byRepo: new Map([...sum].map(([k, v]) => [k, Math.round(v)])), outside: Math.round(outside) };
}

const unreadable = (pushedAt: unknown) => pushedAt == null || Number.isNaN(new Date(String(pushedAt)).getTime());
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
const first = (s: string) => s.trim().split("\n")[0] || "failed";

export function fleetRow(a: AuditJson | { error: string }, x: Extra): string[] {
  let d: string;
  if (x.archived) d = "archived";
  else if ("error" in a) d = `FAIL: ${a.error}`;
  else { const { fail, blocked } = drift(a.rows); const all = [...fail, ...blocked.map((i) => `${i} (blocked)`)]; d = all.length ? `${all.length}: ${all.join(", ")}` : "0"; }
  return [x.name, x.vis, x.size, x.pushed, d, x.cache, x.artifacts, x.lfs, x.minutes].map(cell);
}

export function renderFleet(p: { owner: string; isOrg: boolean | undefined; rows: string[][]; ownerRows: Row[]; ownerFrom: string; minutes: string; splitNote: string; stale: string[]; truncated: boolean }): string {
  const L = [`repo-create fleet: ${p.owner}${p.isOrg === undefined ? "" : p.isOrg ? " (organization)" : " (user)"}, ${p.rows.length} repositories${p.truncated ? ` (the list was cut at ${LIMIT}: more may exist)` : ""}`, "",
    "| repo | visibility | size MB | last push | drift | cache | artifacts | LFS | minutes |", "|---|---|---|---|---|---|---|---|---|",
    ...p.rows.map((r) => `| ${r.join(" | ")} |`), ""];
  L.push(p.ownerRows.length ? `Owner-level rows (the same on every repo; read from ${p.ownerFrom}):` : "Owner-level rows: FAIL: no audit was readable",
    ...p.ownerRows.map((r) => `- ${r.id} (${r.status}): ${cell(r.ev)}`), "", p.minutes);
  if (p.splitNote) L.push(p.splitNote);
  L.push(`stale (no push ≥ ${STALE_MONTHS} months, a choice): ${p.stale.length ? p.stale.join(", ") : "none"}`, "",
    `Drift = the audit's fail and blocked rows, without the owner-level rows above and without the two that describe a clone (commit email, gitleaks hook). ` +
    `Cache limit ${CACHE_LIMIT_GB} GB is spec §7, not re-verified. LFS storage: not reported (GitHub gives no per-repo figure); the LFS column says only whether the root .gitattributes uses it.`);
  return L.join("\n");
}

type Paged = { ok: true; items: any[] } | { ok: false; msg: string };
/** Every item of a paged `actions/<what>` list; an unknown total is an error, not a short list. */
function pages(slug: string, what: string, key: string): Paged {
  const items: any[] = [];
  for (let n = 1; ; n++) {
    const r = ghGet(`repos/${slug}/actions/${what}?per_page=100&page=${n}`);
    if (!r.ok) return { ok: false, msg: r.msg };
    if (typeof r.data?.total_count !== "number") return { ok: false, msg: `${what}: no total_count in the answer` };
    const got: any[] = r.data[key] ?? [];
    items.push(...got);
    if (!got.length || items.length >= r.data.total_count) return { ok: true, items };
  }
}
const mb = (bytes: number) => Math.round(bytes / 1e6);
const sum = (xs: any[]) => xs.reduce((s, i) => s + Number(i.size_in_bytes ?? 0), 0);

function storage(slug: string): { cache: string; artifacts: string } {
  const u = ghGet(`repos/${slug}/actions/cache/usage`), c = u.ok ? pages(slug, "caches", "actions_caches") : undefined;
  let cache: string;
  if (!u.ok) cache = `FAIL: ${u.msg}`;
  else if (!c!.ok) cache = `FAIL: ${c!.msg}`;
  else {
    const bytes = Number(u.data?.active_caches_size_in_bytes), pr = (c as { items: any[] }).items.filter((i) => String(i.ref).startsWith("refs/pull/"));
    cache = Number.isFinite(bytes) ? `${mb(bytes)} MB of ${CACHE_LIMIT_GB} GB (${Math.round((100 * bytes) / (CACHE_LIMIT_GB * 1e9))}%)${pr.length ? `, ${pr.length} PR copies (${mb(sum(pr))} MB)` : ""}` : "FAIL: cache usage unreadable";
  }
  const a = pages(slug, "artifacts", "artifacts");
  const live = a.ok ? a.items.filter((i) => !i.expired) : [];
  return { cache, artifacts: a.ok ? `${live.length} artifacts, ${mb(sum(live))} MB` : `FAIL: ${a.msg}` };
}

/** Whether the clone's root .gitattributes routes files through LFS. */
function lfsOf(dir: string): string {
  const t = run("git", ["-C", dir, "ls-tree", "--name-only", "HEAD", ".gitattributes"]);
  if (!t.ok) return "?";
  if (!t.out.trim()) return "no";
  const s = run("git", ["-C", dir, "show", "HEAD:.gitattributes"]);
  if (!s.ok) return "?";
  const n = s.out.split("\n").filter((l) => l.includes("filter=lfs")).length;
  return n ? `yes (${n} patterns)` : "no";
}

export function fleetReport(ownerArg: string): never {
  let owner = ownerArg;
  if (!owner) {
    const u = ghGet("user");
    if (!u.ok || !u.data?.login) { console.error(u.ok ? "gh api user: no login in the answer" : u.msg); process.exit(2); }
    owner = u.data.login;
  }
  if (!/^[\w.-]+$/.test(owner)) { console.error(`--owner must be a GitHub login: ${owner}`); process.exit(2); }
  const list = run("gh", ["repo", "list", owner, "--limit", String(LIMIT), "--json", "name,visibility,isArchived,pushedAt,diskUsage"]);
  let repos: any[] = [];
  try { if (list.ok) repos = JSON.parse(list.out); else throw new Error(first(list.err)); } catch (e) { console.error(`cannot list ${owner}: ${(e as Error).message}`); process.exit(2); }

  const audits: (AuditJson | { error: string })[] = [], lfs: string[] = [], store: { cache: string; artifacts: string }[] = [];
  const tmp = mkdtempSync(join(tmpdir(), "repo-create-fleet-"));
  try {
    for (const r of repos) {
      const slug = `${owner}/${r.name}`, dest = join(tmp, r.name);
      // dest is removed below: a name like `..` must never reach join()/rmSync
      if (!/^[\w.-]+$/.test(String(r.name)) || /^\.+$/.test(String(r.name))) { audits.push({ error: "FAIL: invalid repo name" }); lfs.push("FAIL: invalid repo name"); store.push({ cache: "FAIL: invalid repo name", artifacts: "FAIL: invalid repo name" }); continue; }
      if (r.isArchived) { audits.push({ error: "archived" }); lfs.push("-"); store.push({ cache: "-", artifacts: "-" }); continue; }
      store.push(storage(slug));
      try {
        const c = run("gh", ["repo", "clone", slug, dest, "--", "--depth", "1", "--no-checkout", "-q"]);
        if (!c.ok) { audits.push({ error: first(c.err) }); lfs.push("?"); continue; }
        const au = run(process.execPath, [join(import.meta.dir, "../audit.ts"), dest, "--ref", "HEAD", "--repo", slug, "--json"]);
        let j: AuditJson | undefined;
        if (au.ok) try { j = JSON.parse(au.out); } catch { /* reported below */ }
        audits.push(j ?? { error: au.ok ? "audit --json output not readable" : first(au.err) });
        lfs.push(lfsOf(dest));
      } finally { rmSync(dest, { recursive: true, force: true }); }
    }
  } finally { rmSync(tmp, { recursive: true, force: true }); }

  const names: string[] = repos.map((r) => r.name);
  // audit.ts infers a plan only on private repos, so prefer the first readable audit that has one
  const readable = audits.filter((a): a is AuditJson => !("error" in a));
  const ok = readable.find((a) => a.plan) ?? readable[0];
  const plan = planOf(ok?.plan);
  let minutes = "", warn = "", sp: ReturnType<typeof split> | undefined, fail = "";
  if (!plan) fail = "FAIL: plan unknown";
  else try {
    const u = minutesOf(owner, ok!.isOrg, plan);
    sp = split(u.items, names); minutes = `Actions this month (${u.month}): ${u.line}`; warn = u.warn;
  } catch (e) { fail = `FAIL: ${(e as Error).message}`; }
  if (fail) minutes = `Actions minutes: ${fail}`;
  const now = new Date();
  const rows = repos.map((r, i) => fleetRow(audits[i], { name: r.name, vis: String(r.visibility ?? "?").toLowerCase(), archived: !!r.isArchived,
    size: r.diskUsage == null || !Number.isFinite(Number(r.diskUsage)) ? "FAIL: no diskUsage" : String(Math.round(Number(r.diskUsage) / 1024)),
    pushed: unreadable(r.pushedAt) ? "FAIL: no pushedAt" : String(r.pushedAt).slice(0, 10), ...store[i], lfs: lfs[i],
    minutes: r.isArchived ? "-" : fail ? fail : !sp!.reliable ? "?" : String(sp!.byRepo.get(r.name) ?? 0) }));
  const splitNote = sp ? (sp.reliable ? (sp.outside ? `${sp.outside} min outside the listed repos (deleted or renamed?)` : "")
    : `per-repo split unreliable: ${sp.why}; the per-repo minutes show ?`) : "";
  console.log(renderFleet({ owner, isOrg: ok?.isOrg, rows, ownerRows: ok?.rows.filter((r) => OWNER_ROWS.has(r.id)) ?? [], ownerFrom: ok?.slug ?? "", minutes: warn ? `${minutes}\n\n**${warn}**` : minutes,
    splitNote, stale: repos.filter((r) => !r.isArchived).flatMap((r) => unreadable(r.pushedAt) ? [`FAIL: no pushedAt ${r.name}`] : stale(String(r.pushedAt), now) ? [r.name] : []), truncated: repos.length >= LIMIT }));
  process.exit(0);
}
