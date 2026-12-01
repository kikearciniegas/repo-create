// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Rafael Arciniegas
// Read-only inventory of secret NAMES: `secrets.ts <owner/name>` or `secrets.ts --all [--owner <login>]`.
// Never prints a value, a workflow line or a file line; never writes to GitHub or to disk. Unknown is FAIL
// (or `unknown (...)`), never "unused". Exit 0 = a report was printed; 2 = usage, bad slug or unreadable owner/repo.
import { ghGet, run } from "./lib/gh.ts";
import { inventory, list, msgOf, verdict, type Files } from "./lib/inventory.ts";
import { renderSecrets, type Item, type Section } from "./lib/secrets.ts";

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
const cut = repos.length >= LIMIT; // the list may be truncated: a repo past the cut could be the one that uses an org secret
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
    if (res.ok) for (const s of res.items) items.push({ scope, name: String(s.name), updated: s.updated_at, used: cut ? `unknown (list cut at ${LIMIT})` : verdict(String(s.name), f) });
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
if (cut) console.log(`\nthe list was cut at ${LIMIT}: more may exist`);
