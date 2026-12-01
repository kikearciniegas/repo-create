// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Rafael Arciniegas
// Read-only listing helpers shared by secrets.ts, cleanup.ts and archive.ts: paged GETs, workflow files, the secret inventory.
import { ghGet, type GhRes } from "./gh.ts";
import { judge, refs, type Item, type Section } from "./secrets.ts";

export const msgOf = (r: Extract<GhRes, { ok: false }>) => r.kind === "blocked" ? "blocked by plan" : `FAIL: ${r.msg}`;
const MAX_PAGES = 200; // 20,000 items: past it the answer is an error, never a silently truncated list
/** A paged list endpoint: every item of `key` (`""` = the answer is the array itself), or the refusal.
 *  Stops on an empty page, or at `total_count` when the endpoint gives one; never runs past MAX_PAGES. */
export function list(path: string, key: string): { ok: true; items: any[] } | Extract<GhRes, { ok: false }> {
  const items: any[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const r = ghGet(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
    if (!r.ok) return r;
    const a = key ? r.data?.[key] : r.data;
    if (!Array.isArray(a)) return { ok: false, kind: "error", msg: `gh api ${path}: unexpected answer` };
    items.push(...a);
    const total = key ? r.data.total_count : undefined;
    if (!a.length || (typeof total === "number" && items.length >= total)) return { ok: true, items };
  }
  return { ok: false, kind: "error", msg: `gh api ${path}: more than ${MAX_PAGES} pages` };
}
/** A file's text through the contents API; null = 404 (absent), a string error otherwise. */
export function file(slug: string, path: string, q: string): { text: string } | null | { err: string } {
  const r = ghGet(`repos/${slug}/contents/${path}${q}`);
  if (!r.ok) return r.kind === "missing" ? null : { err: r.msg };
  if (typeof r.data?.content !== "string") return { err: `gh api repos/${slug}/contents/${path}: unexpected answer` };
  return { text: Buffer.from(r.data.content, "base64").toString("utf8") };
}
export type Files = { path: string; text: string }[] | { err: string };
export function workflows(slug: string, q: string): Files {
  const dir = ghGet(`repos/${slug}/contents/.github/workflows${q}`);
  if (!dir.ok) return dir.kind === "missing" ? [] : { err: dir.msg };
  if (!Array.isArray(dir.data)) return { err: `gh api repos/${slug}/contents/.github/workflows: unexpected answer` };
  const out: { path: string; text: string }[] = [];
  for (const e of dir.data) {
    if (e?.type !== "file" || !/\.ya?ml$/i.test(String(e.name))) continue;
    const f = file(slug, `.github/workflows/${e.name}`, q);
    if (!f) continue;
    if ("err" in f) return f;
    out.push({ path: `.github/workflows/${e.name}`, text: f.text });
  }
  return out;
}
/** GitHub accepts .github/dependabot.yml or .yaml: .yaml is tried only when .yml is a 404. */
export const dependabot = (slug: string, q: string): Files => {
  for (const n of ["yml", "yaml"]) {
    const f = file(slug, `.github/dependabot.${n}`, q);
    if (f) return "err" in f ? f : [{ path: `.github/dependabot.${n}`, text: f.text }];
  }
  return [];
};
/** The verdict of one name against a file set that may itself be unreadable. */
export const verdict = (name: string, f: Files) => "err" in f ? "unknown (files unreadable)" : judge(name, refs(f));

export type Inv = { section: Section; wf: Files; dep: Files };
export function inventory(slug: string, isOrg: boolean, branch: string | undefined): Inv {
  const q = branch ? `?ref=${encodeURIComponent(branch)}` : "";
  const wf = workflows(slug, q), dep = dependabot(slug, q);
  const items: Item[] = [], notes: string[] = [];
  const add = (scope: string, rows: any[], f: Files) => { for (const s of rows) items.push({ scope, name: String(s.name), updated: s.updated_at, used: verdict(String(s.name), f) }); };
  const get = (label: string, path: string, key: string, scope: string, f: Files) => {
    const r = list(`repos/${slug}/${path}`, key);
    if (r.ok) add(scope, r.items, f); else notes.push(`${label}: ${msgOf(r)}`);
    return r;
  };
  get("repo secrets", "actions/secrets", "secrets", "repo", wf);
  // Dependabot secrets are also exposed to Dependabot-triggered workflows: judge against both file sets.
  get("dependabot secrets", "dependabot/secrets", "secrets", "dependabot", "err" in wf ? wf : "err" in dep ? dep : [...wf, ...dep]);
  if (isOrg) {
    // Not for user repos: the endpoint answers 422 there.
    const r = list(`repos/${slug}/actions/organization-secrets`, "secrets");
    if (r.ok) for (const s of r.items) { const v = verdict(String(s.name), wf); items.push({ scope: "org (visible here)", name: String(s.name), updated: s.updated_at, used: v === "unused" ? "not referenced here" : v }); }
    else notes.push(`organization secrets: ${msgOf(r)}`);
  }
  const envs = list(`repos/${slug}/environments`, "environments");
  if (!envs.ok) notes.push(`environments: ${msgOf(envs)}`);
  else for (const e of envs.items) get(`environment ${e.name} secrets`, `environments/${encodeURIComponent(e.name)}/secrets`, "secrets", `environment ${e.name}`, wf);
  if ("err" in wf) notes.push(`workflows unreadable, so every used/unused is unknown: FAIL: ${wf.err}`);
  if ("err" in dep) notes.push(`dependabot file unreadable, so Dependabot used/unused is unknown: FAIL: ${dep.err}`);
  return { section: { title: slug, items, notes }, wf, dep };
}
