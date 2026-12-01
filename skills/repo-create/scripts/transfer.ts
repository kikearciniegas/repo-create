// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Rafael Arciniegas
// `transfer.ts <owner/name> --to <org> [--step transfer [--confirm <owner/name>]]`: the move of a personal repo into an org. Without
// --step it lists the pre-checks and warnings (read-only). `transfer` snapshots the settings, POSTs `new_owner` only, and reads the
// repo back BY ID: a 202 is not success. Writes go through `gh api -X` only.
// Exit 0 = a listing was printed, or the repo reads as in the org (also "already so"); 1 = the POST failed or did not read back
// (FAILED, UNVERIFIED); 2 = nothing was written (usage, refusal, an unreadable precondition, a failed snapshot);
// 3 = pending (accepted, the repo is not yet in the org).
import { ghGet } from "./lib/gh.ts";
import { minutesOf, planOf } from "./lib/plans.ts";
import { apiWrite, readBack, slugGuard } from "./lib/repoid.ts";
import { backupsDir, takeSnapshot } from "./lib/snapshot.ts";

const STEPS = ["transfer", "verify", "remotes"];
const usage = (code: number): never => {
  console.error(`usage: bun transfer.ts <owner/name> --to <org>                                           # pre-checks and warnings (read-only)
       bun transfer.ts <owner/name> --to <org> --step transfer [--confirm <owner/name>]      # --confirm must equal the slug; none = the listing
       bun transfer.ts <owner/name> --to <org> --step verify --id <n>                        # read-only, re-runnable
       bun transfer.ts <owner/name> --to <org> --step remotes --id <n>                       # prints commands, writes nothing`);
  process.exit(code);
};
const refuse = (msg: string): never => { console.error(`refused, nothing written: ${msg}`); process.exit(2); };

const argv = process.argv.slice(2);
let slug = "", org = "", step = "", idArg = "", confirm: string | undefined;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--to") org = argv[++i] ?? usage(2);
  else if (a === "--step") step = argv[++i] ?? usage(2);
  else if (a === "--id") idArg = argv[++i] ?? usage(2);
  else if (a === "--confirm") confirm = argv[++i] ?? usage(2);
  else if (a === "-h" || a === "--help") usage(0);
  else if (!slug && !a.startsWith("-")) slug = a;
  else usage(2);
}
if (!slug || !org || (step && !STEPS.includes(step))) usage(2);
if (!/^[\w.-]+\/[\w.-]+$/.test(slug)) { console.error(`not an owner/name: ${slug}`); process.exit(2); }
if (!/^[\w.-]+$/.test(org)) { console.error(`--to is not an org login: ${org}`); process.exit(2); }
if ((step === "verify" || step === "remotes") !== (idArg !== "") || (idArg !== "" && !/^\d+$/.test(idArg))) usage(2);
if (confirm !== undefined && (step !== "transfer" || confirm !== slug)) refuse(step === "transfer" ? `--confirm ${confirm} is not ${slug}` : "--confirm needs --step transfer");
if (step === "verify" || step === "remotes") refuse(`--step ${step} is not available in this version`);

const [owner, name] = slug.split("/");
const first = (m: string) => m.split("\n")[0];
const repo = ghGet(`repos/${slug}`);
if (!repo.ok) refuse(first(repo.msg));
const d = repo.ok ? repo.data : null;
const id = d?.id;
if (typeof id !== "number") refuse(`cannot read the id of ${slug}`);
console.log(`repo-create: transfer of ${slug} to ${org} (repository id ${id})${confirm === undefined ? "; read-only, nothing written without --confirm" : ""}\n`);

const login = String(d?.owner?.login ?? "").toLowerCase();
if (login === org.toLowerCase()) { console.log(`already in ${org}: ${d.full_name} (id ${id}); nothing written.\nNext: bun transfer.ts ${slug} --to ${org} --step remotes --id ${id}`); process.exit(0); }
const guard = slugGuard(slug, d);
if (guard) refuse(guard);

// each pre-check: ok = passes; why = what refuses (GitHub's own words where it spoke)
type Check = { label: string; ok: boolean; why: string };
const checks: Check[] = [];
const add = (label: string, ok: boolean, why = "") => checks.push({ label, ok, why });
add("owner is the slug's owner and not the target", login === owner.toLowerCase() && login !== org.toLowerCase(), `the owner is ${d.owner?.login ?? "unreadable"}, not ${owner}`);
add("you are an admin of the repo", d.permissions?.admin === true, d.permissions?.admin === false ? "permissions.admin is false" : "cannot read permissions.admin");
const m = ghGet(`user/memberships/orgs/${org}`);
add(`active member of ${org}`, m.ok && m.data?.state === "active", m.ok ? `membership state is ${m.data?.state ?? "unreadable"}, not active` : first(m.msg));
const t = ghGet(`repos/${org}/${name}`);
// a 404 is only "no repo this token can see": GitHub's 422 on the POST is the backstop and is printed verbatim
add(`${org}/${name} is free`, !t.ok && t.kind === "missing", t.ok ? `GitHub answers for ${org}/${name}: id ${t.data?.id}, ${t.data?.full_name}` : first(t.msg));
const pr = ghGet(`repos/${slug}/pulls?state=open&per_page=1`);
add("no open pull request", pr.ok && Array.isArray(pr.data) && pr.data.length === 0, pr.ok ? "an open pull request exists" : first(pr.msg));
for (const s of ["queued", "in_progress"]) {
  const r = ghGet(`repos/${slug}/actions/runs?status=${s}&per_page=1`);
  add(`no ${s.replace("_", " ")} workflow run`, r.ok && Number(r.data?.total_count) === 0 && !(r.data?.workflow_runs ?? []).length, r.ok ? `a ${s.replace("_", " ")} run exists` : first(r.msg));
}

// warnings: printed, never refusing (--confirm is the decision point)
const warns: string[] = [];
if (typeof d.forks_count !== "number") warns.push("forks: unknown");
else if (d.forks_count > 0) warns.push(`forks: ${d.forks_count} fork(s); a fork keeps pointing at the old network`);
const o = ghGet(`orgs/${org}`), plan = o.ok ? planOf(o.data?.plan?.name) : undefined;
if (!plan) warns.push(`budget: unknown (${o.ok ? `the plan of ${org} is not readable` : first(o.msg)})`);
else try { const w = minutesOf(org, true, plan).warn; if (w) warns.push(w); } catch (e) { warns.push(`budget: unknown (${first((e as Error).message)})`); }

for (const c of checks) console.log(`- ${c.label}: ${c.ok ? "pass" : `would refuse: ${c.why}`}`);
for (const w of warns) console.log(`WARN ${w}`);
const bad = checks.filter((c) => !c.ok);
if (confirm === undefined) {
  console.log(bad.length ? `\nWould refuse; fix the above, then run with --step transfer --confirm ${slug}.`
    : `\nAll pre-checks pass. Next: bun transfer.ts ${slug} --to ${org} --step transfer --confirm ${slug}`);
  process.exit(0);
}
if (bad.length) refuse(bad.map((c) => c.why).join("; "));

// the snapshot comes BEFORE the POST: a failed snapshot is a refusal with nothing written
const snap = takeSnapshot(slug, d, backupsDir());
if (!snap.ok) refuse(`snapshot failed: ${snap.why}`);
console.log(`\nsnapshot: ${snap.file} (${snap.bytes} bytes, ${snap.paths} settings read; not captured: Actions variables, environment secrets, Dependabot secrets, Pages)`);
const w = apiWrite(["api", "-X", "POST", `repos/${slug}/transfer`, "-f", `new_owner=${org}`]);
if (!w.ok) { console.log(`FAILED: ${w.err}`); process.exit(1); }
const back = readBack(id, (x) => String(x?.owner?.login ?? "").toLowerCase() === org.toLowerCase());
if (back.verdict === "done") { console.log(`${slug} is now in ${org}, read back by id ${id}.\nNext: bun transfer.ts ${slug} --to ${org} --step remotes --id ${id}`); process.exit(0); }
if (back.verdict === "not yet") { console.log(`accepted, not complete: id ${id}; run \`bun transfer.ts ${slug} --to ${org} --step verify --id ${id}\``); process.exit(3); }
console.log(`UNVERIFIED: the POST was accepted but the state is unreadable: ${back.ev} (id ${id})`);
process.exit(1);
