// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Rafael Arciniegas
// Read-only inventory of secret NAMES: `secrets.ts <owner/name>` or `secrets.ts --all [--owner <login>]`.
// Never prints a value, a workflow line or a file line; never writes to GitHub or to disk. Unknown is FAIL
// (or `unknown (...)`), never "unused". Exit 0 = a report was printed; 2 = usage, bad slug or unreadable owner/repo.
import { ghGet, run, type GhRes } from "./lib/gh.ts";
import { judge, refs, renderSecrets, type Item, type Section } from "./lib/secrets.ts";

const LIMIT = 1000;
const usage = (code: number): never => {
  console.error("usage: bun secrets.ts <owner/name>\n       bun secrets.ts --all [--owner <login>]   # every repo of the owner (read-only, names only)");
  process.exit(code);
};
const argv = process.argv.slice(2);
let slugArg = "", ownerArg = "", all = false;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--all") all = true;
  else if (a === "--owner") ownerArg = argv[++i] ?? usage(2);
  else if (a === "-h" || a === "--help") usage(0);
  else if (!slugArg) slugArg = a;
  else usage(2);
}
if (all ? !!slugArg : !slugArg) usage(2);
if (slugArg && !/^[\w.-]+\/[\w.-]+$/.test(slugArg)) { console.error(`not an owner/name: ${slugArg}`); process.exit(2); }

const msgOf = (r: Extract<GhRes, { ok: false }>) => r.kind === "blocked" ? "blocked by plan" : `FAIL: ${r.msg}`;
/** A paged list endpoint: every item of `key`, or the refusal. */
function list(path: string, key: string): { ok: true; items: any[] } | Extract<GhRes, { ok: false }> {
  const items: any[] = [];
  for (let page = 1; ; page++) {
    const r = ghGet(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
    if (!r.ok) return r;
    const a = r.data?.[key];
    if (!Array.isArray(a)) return { ok: false, kind: "error", msg: `gh api ${path}: unexpected answer` };
    items.push(...a);
    if (!a.length || items.length >= (r.data.total_count ?? items.length)) return { ok: true, items };
  }
}
/** A file's text through the contents API; null = 404 (absent), a string error otherwise. */
function file(slug: string, path: string, q: string): { text: string } | null | { err: string } {
  const r = ghGet(`repos/${slug}/contents/${path}${q}`);
  if (!r.ok) return r.kind === "missing" ? null : { err: r.msg };
  if (typeof r.data?.content !== "string") return { err: `gh api repos/${slug}/contents/${path}: unexpected answer` };
  return { text: Buffer.from(r.data.content, "base64").toString("utf8") };
}
type Files = { path: string; text: string }[] | { err: string };
function workflows(slug: string, q: string): Files {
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
const dependabot = (slug: string, q: string): Files => {
  for (const n of ["yml", "yaml"]) {
    const f = file(slug, `.github/dependabot.${n}`, q);
    if (f) return "err" in f ? f : [{ path: `.github/dependabot.${n}`, text: f.text }];
  }
  return [];
};
/** The verdict of one name against a file set that may itself be unreadable. */
const verdict = (name: string, f: Files) => "err" in f ? "unknown (files unreadable)" : judge(name, refs(f));

type Inv = { section: Section; wf: Files; dep: Files };
function inventory(slug: string, isOrg: boolean, branch: string | undefined): Inv {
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

const first = (s: string) => s.trim().split("\n")[0] || "failed";
const FOOTER = [
  "Names only: no value was read or printed.",
  "used = `secrets.NAME` appears in the default branch's workflow files (Dependabot secrets: also in dependabot.yml or .yaml). Misses: other branches, consumers outside Actions, environment scoping.",
  "unknown = a file reads secrets dynamically (`toJSON(secrets)`, `secrets[expr]`, `secrets: inherit` to a remote reusable workflow); never read as unused.",
  "Not inventoried: Codespaces secrets (0 measured; the user-level endpoint is refused with this token).",
  "1Password: every name listed must have its value in 1Password (spec §9). Owner check; not verified here.",
];
const now = new Date();

if (!all) {
  const repo = ghGet(`repos/${slugArg}`);
  if (!repo.ok) { console.error(first(repo.msg)); process.exit(2); }
  const inv = inventory(slugArg, (repo.data?.owner?.type ?? "") === "Organization", repo.data?.default_branch);
  console.log(renderSecrets({ heading: `repo-create: secret inventory for ${slugArg} (read-only, names only)`, sections: [inv.section], now, footer: FOOTER }));
  process.exit(0);
}

let owner = ownerArg;
if (!owner) {
  const me = ghGet("user");
  if (!me.ok || !me.data?.login) { console.error("cannot read the owner: pass --owner <login>"); process.exit(2); }
  owner = me.data.login;
}
const who = ghGet(`users/${owner}`);
if (!who.ok) { console.error(first(who.msg)); process.exit(2); }
const isOrg = who.data?.type === "Organization";
const listed = run("gh", ["repo", "list", owner, "--limit", String(LIMIT), "--json", "name,isArchived,defaultBranchRef"]);
if (!listed.ok) { console.error(first(listed.err)); process.exit(2); }
const repos: { name: string; defaultBranchRef?: { name: string } }[] = JSON.parse(listed.out);
const sections: Section[] = [], allWf: { path: string; text: string }[] = [], allDep: { path: string; text: string }[] = [];
const unreadable: string[] = [];
for (const r of repos) {
  const inv = inventory(`${owner}/${r.name}`, false, r.defaultBranchRef?.name);
  sections.push(inv.section);
  const tag = (f: { path: string; text: string }) => ({ path: `${r.name}:${f.path}`, text: f.text });
  if ("err" in inv.wf || "err" in inv.dep) unreadable.push(r.name); else { allWf.push(...inv.wf.map(tag)); allDep.push(...inv.dep.map(tag)); }
}
if (isOrg) {
  // Used = referenced in any listed repo; "unused" only when every repo's workflows were readable.
  const org = (path: string, key: string, scope: string, f: Files): Section => {
    const res = list(path, key), items: Item[] = [], notes: string[] = [];
    if (res.ok) for (const s of res.items) items.push({ scope, name: String(s.name), updated: s.updated_at, used: verdict(String(s.name), f) });
    else notes.push(`${scope}: ${msgOf(res)}`);
    return { title: `${owner} (organization)`, items, notes };
  };
  const bad: Files = { err: unreadable.join(", ") };
  const a = org(`orgs/${owner}/actions/secrets`, "secrets", "org", unreadable.length ? bad : allWf), d = org(`orgs/${owner}/dependabot/secrets`, "secrets", "org dependabot", unreadable.length ? bad : [...allWf, ...allDep]);
  const sec: Section = { title: a.title, items: [...a.items, ...d.items], notes: [...a.notes, ...d.notes] };
  if (unreadable.length) sec.notes.push(`workflows unreadable in: ${unreadable.join(", ")}; org secret use is unknown`);
  sections.push(sec);
}
console.log(renderSecrets({ heading: `repo-create: secret inventory for ${owner} (${repos.length} repos, read-only, names only)`, sections, now, footer: FOOTER }));
