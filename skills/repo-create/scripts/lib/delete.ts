// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Rafael Arciniegas
// Pure deletion decisions for cleanup.ts: which already-fetched items are candidates (D2-D7), whether a delete request
// names only live candidates, and the gh argv for one key. No I/O. Rule: when unsure, it is not a candidate.
import { STALE_MONTHS, stale } from "./fleet.ts";
import type { Files } from "./inventory.ts";
import type { Item } from "./secrets.ts";

export const ARTIFACT_DAYS = 30; // a choice (owner, 2026-11-30)
// In delete order: secrets before environments, because deleting an environment deletes its secrets (a later secret DELETE would fail).
export const KINDS = ["branch", "cache", "artifact", "secret", "env", "key"] as const;
export type Kind = (typeof KINDS)[number];
export type Cand = { key: string; kind: Kind; ev: string; reason: string };
/** A fetched list, or the reason it could not be read: an unreadable source yields no candidate of its kind. */
export type Src<T> = T[] | { err: string };
export type Input = {
  slug: string; /** the repo's numeric id: a PR is judged by its head repo id, which survives a rename */ repoId: number; defaultBranch: string; now: Date;
  branches: Src<any>; pulls: Src<any>; caches: Src<any>; artifacts: Src<any>; envs: Src<any>; keys: Src<any>;
  secrets: Src<Item>; wf: Files;
  /** last-commit date of a PR-less branch (see `noPr`); absent or unreadable = unknown */
  dates?: Record<string, string | undefined>;
  /** newest deployment date per environment of `unusedEnvs`: null = none; absent or unreadable = unknown */
  deploys?: Record<string, string | null | undefined>;
};
/** A listed item that is NOT a candidate and can never be deleted: `review` (a human decides) or `unknown` (could not be judged). */
export type Row = { key: string; kind: Kind; state: "review" | "unknown"; ev: string };

const NUM = /^\d+$/;
/** `<kind>:<id>` exactly as the listing prints it (D1). Null = not a key. */
export function parseKey(s: string): { kind: Kind; id: string } | null {
  const i = s.indexOf(":");
  if (i < 1) return null;
  const kind = s.slice(0, i) as Kind, id = s.slice(i + 1);
  if (!KINDS.includes(kind) || !id) return null;
  if ((kind === "cache" || kind === "artifact" || kind === "key") && !NUM.test(id)) return null;
  if (kind === "secret" && !/^(repo|dependabot|env:.+)\/[^/]+$/.test(id)) return null;
  return { kind, id };
}

/** Environment names the workflow files use, or why that cannot be known (a `${{` name, an unparseable file, unreadable files). */
export function envUse(wf: Files): { names: Set<string> } | { unknown: string } {
  if ("err" in wf) return { unknown: "workflows unreadable" };
  const names = new Set<string>();
  for (const { path, text } of wf) {
    let doc: any;
    try { doc = Bun.YAML.parse(text); } catch { return { unknown: `${path} unparseable` }; }
    const jobs = doc && typeof doc === "object" ? doc.jobs : undefined;
    if (!jobs || typeof jobs !== "object") continue;
    for (const j of Object.values(jobs) as any[]) {
      const e = j?.environment;
      if (e == null) continue;
      const n = typeof e === "string" ? e : typeof e?.name === "string" ? e.name : null;
      if (n === null || n.includes("${{")) return { unknown: `${path} builds an environment name dynamically` };
      names.add(n.toLowerCase()); // GitHub ignores case in environment names
    }
  }
  return { names };
}

const ENV_PREFIX = "environment "; // how secrets.ts words an environment scope
/** The D1 key of a secret in a deletable scope (repo, Dependabot, environment); null for org and anything else. */
function secretId(s: Item): string | null {
  const sc = s.scope === "repo" || s.scope === "dependabot" ? s.scope : /^environment .+/.test(s.scope) ? `env:${s.scope.slice(ENV_PREFIX.length)}` : null;
  return sc && `${sc}/${s.name}`;
}
export function secretKey(s: Item): string | null {
  const id = secretId(s);
  return id && `secret:${id}`;
}
const days = (iso: string, now: Date) => (now.getTime() - new Date(iso).getTime()) / 86400e3;
const ok = <T>(s: Src<T>): s is T[] => Array.isArray(s);
const ymd = (iso: string) => iso.slice(0, 10);

/** Branches that have no PR at all (open or closed), are not the default and not protected: the ones whose age D2 wants. */
export function noPr(i: Input): string[] {
  if (!ok(i.branches) || !ok(i.pulls)) return [];
  return i.branches.filter((b) => b?.name && b.name !== i.defaultBranch && b.protected === false && !i.pulls.some((p: any) => p?.head?.ref === b.name)).map((b) => String(b.name));
}

/** Environments no workflow names (D5): the ones whose newest deployment decides. */
export function unusedEnvs(i: Input): string[] {
  const use = envUse(i.wf);
  if (!ok(i.envs) || !("names" in use)) return [];
  return i.envs.flatMap((e) => (typeof e?.name === "string" && !use.names.has(e.name.toLowerCase()) ? [e.name] : []));
}
/** Deploy guard: `old` = no deployment or none in STALE_MONTHS; `recent` = one inside it; `unknown` = unreadable or unparseable. */
function deployState(i: Input, name: string): "old" | "recent" | "unknown" {
  const d = i.deploys?.[name];
  if (d === null) return "old";
  if (typeof d !== "string" || Number.isNaN(new Date(d).getTime())) return "unknown";
  return stale(d, i.now) ? "old" : "recent";
}

/** Items listed beside the candidates and never deletable: stale PR-less branches (`review`), and what could not be judged (`unknown`). */
export function others(i: Input): Row[] {
  const out: Row[] = [];
  for (const n of noPr(i)) {
    const d = i.dates?.[n];
    if (!d || Number.isNaN(new Date(d).getTime())) out.push({ key: `branch:${n}`, kind: "branch", state: "unknown", ev: "no PR; last commit date unreadable" });
    else if (stale(d, i.now)) out.push({ key: `branch:${n}`, kind: "branch", state: "review", ev: `no PR, last commit ${ymd(d)} (>= ${STALE_MONTHS} months)` });
  }
  for (const n of unusedEnvs(i)) {
    const s = deployState(i, n), d = i.deploys?.[n];
    if (s === "recent") out.push({ key: `env:${n}`, kind: "env", state: "review", ev: `deployed ${ymd(String(d))} (< ${STALE_MONTHS} months)` });
    else if (s === "unknown") out.push({ key: `env:${n}`, kind: "env", state: "unknown", ev: "latest deployment unreadable or undated" });
  }
  if (ok(i.keys)) for (const k of i.keys) if (Number.isInteger(k?.id) && !("last_used" in k)) out.push({ key: `key:${k.id}`, kind: "key", state: "unknown", ev: `${k.title ?? ""}, no last_used field` });
  if (ok(i.secrets)) for (const s of i.secrets) {
    if (!s.used.startsWith("unknown")) continue;
    const key = secretKey(s);
    if (key) out.push({ key, kind: "secret", state: "unknown", ev: s.used });
  }
  return out;
}

export function candidates(i: Input): Cand[] {
  const out: Cand[] = [];
  const add = (kind: Kind, id: string | number, ev: string, reason: string) => out.push({ key: `${kind}:${id}`, kind, ev, reason });
  const pulls = ok(i.pulls) ? i.pulls : null;
  const own = (p: any) => Number.isFinite(i.repoId) && p.head?.repo?.id === i.repoId; // a fork's PR (or one whose head repo is gone) is no evidence about this repo's branch

  if (ok(i.branches) && pulls) for (const b of i.branches) {
    const name = String(b?.name ?? ""), sha = b?.commit?.sha;
    if (!name || !sha || name === i.defaultBranch || b.protected !== false) continue;
    const mine = pulls.filter((p) => p?.head?.ref === name);
    if (mine.some((p) => p.state === "open")) continue;
    if (pulls.some((p) => p?.state === "open" && p.base?.ref === name)) continue; // deleting a base closes the stacked PR
    const done = mine.find((p) => p.state === "closed" && own(p) && p.head?.sha === sha);
    if (done) add("branch", name, `PR #${done.number} closed, same head ${String(sha).slice(0, 7)}`, "closed PR, no new commits");
  }
  if (ok(i.caches) && pulls) for (const c of i.caches) {
    const m = /^refs\/pull\/(\d+)\//.exec(String(c?.ref ?? ""));
    if (!m || !Number.isInteger(c.id)) continue;
    const pr = pulls.find((p) => String(p.number) === m[1]);
    if (pr?.state === "closed") add("cache", c.id, `${c.ref}, ${c.size_in_bytes ?? "?"} B`, `PR #${m[1]} is closed`);
  }
  if (ok(i.artifacts)) {
    const newest = new Map<string, number>();
    for (const a of i.artifacts) if (a?.expired === false) newest.set(a.name, Math.max(newest.get(a.name) ?? -Infinity, new Date(a.created_at).getTime() || 0));
    for (const a of i.artifacts) {
      const t = new Date(a?.created_at).getTime();
      if (a?.expired !== false || Number.isNaN(t) || !Number.isInteger(a.id) || days(a.created_at, i.now) < ARTIFACT_DAYS) continue;
      if (t >= newest.get(a.name)!) continue; // the newest of its name (a tie keeps both)
      add("artifact", a.id, `${a.name}, ${ymd(a.created_at)}, ${a.size_in_bytes ?? "?"} B`, `older than ${ARTIFACT_DAYS} days, not the newest of its name`);
    }
  }
  const use = envUse(i.wf);
  if (ok(i.envs) && "names" in use) for (const e of i.envs) {
    if (typeof e?.name === "string" && !use.names.has(e.name.toLowerCase()) && deployState(i, e.name) === "old") add("env", e.name, `no \`environment:\` names it, no deployment in ${STALE_MONTHS} months`, "not used by the default branch's workflows");
  }
  if (ok(i.keys)) for (const k of i.keys) {
    if (!Number.isInteger(k?.id) || !("last_used" in k)) continue; // a missing field is unknown
    if (k.last_used === null) add("key", k.id, `${k.title ?? ""}, never used`, "never used");
    else if (typeof k.last_used === "string" && stale(k.last_used, i.now)) add("key", k.id, `${k.title ?? ""}, last used ${ymd(k.last_used)}`, `unused for ${STALE_MONTHS} months`);
  }
  if (ok(i.secrets)) for (const s of i.secrets) {
    if (s.used !== "unused") continue; // unknown (...) and org scopes are never candidates
    const id = secretId(s);
    if (id) add("secret", id, `updated ${s.updated ? ymd(s.updated) : "?"}`, "not referenced by the default branch's workflows");
  }
  return out;
}

/** Per kind, why its candidates cannot be known (an unreadable source), so "0 candidates" there means nothing. */
export function unreadable(i: Input): Partial<Record<Kind, string>> {
  const out: Partial<Record<Kind, string>> = {};
  const why = (...s: Src<any>[]) => s.map((x) => (ok(x) ? "" : x.err)).find(Boolean);
  const wf = "err" in i.wf ? `workflows: ${i.wf.err}` : "";
  const set = (k: Kind, w: string | undefined) => { if (w) out[k] = w; };
  set("branch", why(i.branches, i.pulls)); set("cache", why(i.caches, i.pulls)); set("artifact", why(i.artifacts));
  set("env", why(i.envs) || wf || (() => { const u = envUse(i.wf); return "unknown" in u ? u.unknown : ""; })());
  set("key", why(i.keys)); set("secret", why(i.secrets) || wf);
  return out;
}

/** "" when every named key is a live candidate and every `kind=N` count equals the live count of that kind; else why not.
 *  A kind in `blind` (unreadable source) refuses every request that names it, `kind=0` included. */
export function refuse(named: string[], live: Cand[], all: [Kind, number][] = [], blind: Partial<Record<Kind, string>> = {}): string {
  const keys = new Set(live.map((c) => c.key)), bad: string[] = [];
  for (const n of named) {
    const k = parseKey(n);
    if (!k) bad.push(`${n} (not a key)`);
    else if (blind[k.kind]) bad.push(`${n} (${k.kind} source unreadable: ${blind[k.kind]})`);
    else if (!keys.has(n)) bad.push(`${n} (not a current candidate)`);
  }
  for (const [k, n] of all) {
    const have = live.filter((c) => c.kind === k).length;
    if (blind[k]) bad.push(`${k}=${n} (${k} source unreadable: ${blind[k]})`);
    else if (n !== have) bad.push(`${k}=${n} (live count is ${have})`);
  }
  return bad.join(", ");
}

const seg = (s: string) => {
  const parts = s.split("/").map(encodeURIComponent);
  if (parts.some((p) => p === "" || p === "." || p === "..")) throw new Error(`unsafe path segment in ${s}`);
  return parts.join("/");
};
/** An environment name is ONE path segment: GitHub wants every `/` as %2F (else `a/secrets/B` would address a secret). */
const envSeg = (s: string) => {
  if (s === "" || s === "." || s === "..") throw new Error(`unsafe path segment in ${s}`);
  return encodeURIComponent(s);
};
/** The `gh` argv that deletes one key (D1 ids; branch names URI-encoded per segment, environment names whole). */
export function delArgv(slug: string, key: string): string[] {
  const k = parseKey(key);
  if (!k) throw new Error(`not a key: ${key}`);
  const r = `repos/${slug}`;
  const path = {
    branch: () => `${r}/git/refs/heads/${seg(k.id)}`,
    cache: () => `${r}/actions/caches/${k.id}`,
    artifact: () => `${r}/actions/artifacts/${k.id}`,
    env: () => `${r}/environments/${envSeg(k.id)}`,
    key: () => `${r}/keys/${k.id}`,
    secret: () => {
      const j = k.id.lastIndexOf("/"), scope = k.id.slice(0, j), name = seg(k.id.slice(j + 1));
      return scope === "repo" ? `${r}/actions/secrets/${name}` : scope === "dependabot" ? `${r}/dependabot/secrets/${name}` : `${r}/environments/${envSeg(scope.slice(4))}/secrets/${name}`;
    },
  }[k.kind]();
  return ["api", "-X", "DELETE", path];
}

/** D9: what a re-read of the collection says about each written key. `after` = the keys still listed, or why the read failed. */
export function readback(written: string[], after: Set<string> | { err: string }): { key: string; verdict: string }[] {
  return written.map((key) => ({ key, verdict: "err" in after ? `UNVERIFIED: ${after.err.trim().split("\n")[0] || "failed"}` : after.has(key) ? "FAILED: still present" : "gone" }));
}
