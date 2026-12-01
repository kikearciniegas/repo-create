// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Rafael Arciniegas
// `launch.ts <owner/name> --name <product> [--step rename|remotes] [--confirm <owner/name>] [--from <old-name>]`: the launch
// of a private development repo under its product name, one step per run, the state read from GitHub every time. Without
// --step it lists the state of every step (read-only). `remotes` only PRINTS commands. Writes go through `gh api -X` only.
// Exit 0 = a listing was printed, or the write read back as wanted (also "already so"); 1 = a write was attempted and failed or
// did not read back (FAILED, UNVERIFIED); 2 = nothing was written (usage, refusal, an unreadable precondition).
import { ghGet } from "./lib/gh.ts";
import { PREFIX, RANDOMISH } from "./lib/names.ts";
import { apiWrite, readBack, slugGuard } from "./lib/repoid.ts";
import { remotesReport } from "./lib/clones.ts";

const STEPS = ["rename", "remotes"] as const;
type Step = (typeof STEPS)[number];
const usage = (code: number): never => {
  console.error(`usage: bun launch.ts <owner/name> --name <product>                                  # list the state of every step (read-only)
       bun launch.ts <owner/name> --name <product> --step rename [--confirm <owner/name>]  # --confirm must equal the slug (the old one)
       bun launch.ts <owner/new-name> --name <product> --step remotes --from <old-name>   # prints commands, writes nothing`);
  process.exit(code);
};
const refuse = (msg: string): never => { console.error(`refused, nothing written: ${msg}`); process.exit(2); };

const argv = process.argv.slice(2);
let slug = "", name = "", step = "", from = "", confirm: string | undefined;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--name") name = argv[++i] ?? usage(2);
  else if (a === "--step") step = argv[++i] ?? usage(2);
  else if (a === "--from") from = argv[++i] ?? usage(2);
  else if (a === "--confirm") confirm = argv[++i] ?? usage(2);
  else if (a === "-h" || a === "--help") usage(0);
  else if (!slug && !a.startsWith("-")) slug = a;
  else usage(2);
}
const nameOk = (n: string) => /^[A-Za-z0-9._-]{1,100}$/.test(n) && n !== "." && n !== ".." && !n.endsWith(".git");
if (!slug || (step && !STEPS.includes(step as Step))) usage(2);
if (!/^[\w.-]+\/[\w.-]+$/.test(slug)) { console.error(`not an owner/name: ${slug}`); process.exit(2); }
if (!nameOk(name)) { console.error(`--name must be 1-100 of A-Z a-z 0-9 . _ -, not . or .. and not ending .git: ${name || "(missing)"}`); process.exit(2); }
if (RANDOMISH.test(name) || PREFIX.test(name)) { console.error(`--name ${name} is a development name or starts with a private folder label, not a product name`); process.exit(2); }
if (confirm !== undefined && (!step || confirm !== slug)) refuse(confirm === slug ? "--confirm needs --step" : `--confirm ${confirm} is not ${slug}`);
if (step === "remotes" && !nameOk(from)) usage(2);

const owner = slug.split("/")[0], now = slug.split("/")[1];
const repo = ghGet(`repos/${slug}`);
if (!repo.ok) refuse(repo.msg.split("\n")[0]);
const d = repo.ok ? repo.data : null;
const id = d?.id;
if (typeof id !== "number") refuse(`cannot read the id of ${slug}`);
const guard = slugGuard(slug, d);
if (guard) refuse(guard);
const isNamed = String(d.name).toLowerCase() === name.toLowerCase();
const target = `${owner}/${name}`;

/** "" when the product name is free under the owner; else why not. A 404 is "no repo visible to this token", which the PATCH itself re-checks. */
const targetTaken = (): string => {
  const t = ghGet(`repos/${target}`);
  return t.ok ? `${target} already exists` : t.kind === "missing" ? "" : `cannot read ${target}: ${t.msg.split("\n")[0]}`;
};

if (step === "remotes") {
  if (!isNamed) refuse(`${slug} is not named ${name} yet: run --step rename first`);
  console.log(remotesReport(`${owner}/${from}`, slug));
  process.exit(0);
}

const taken = isNamed ? "" : targetTaken();
if (step === "rename") {
  if (isNamed) { console.log(`already renamed: ${slug} is named ${name}; nothing written.\nNext: bun launch.ts ${slug} --name ${name} --step remotes --from <old-name>`); process.exit(0); }
  if (taken) refuse(taken);
  if (confirm === undefined) {
    console.log(`repo-create: launch step rename for ${slug} (read-only; nothing written)\n\nwould rename ${slug} to ${target}\nRun with --confirm ${slug} to do it.`);
    process.exit(0);
  }
  const argvW = ["api", "-X", "PATCH", `repos/${slug}`, "-f", `name=${name}`];
  const w = apiWrite(argvW);
  if (!w.ok) { console.log(`FAILED: ${w.err}`); process.exit(1); }
  const back = readBack(id, (x) => String(x?.full_name).toLowerCase() === target.toLowerCase());
  if (back.verdict === "done") {
    console.log(`renamed ${slug} to ${target}, read back by id.\nNext: bun launch.ts ${target} --name ${name} --step remotes --from ${now}`);
    process.exit(0);
  }
  console.log(back.verdict === "unknown" ? `UNVERIFIED: ${back.ev}` : `FAILED: the PATCH exited 0 but the repository is not named ${target} (${back.ev})`);
  process.exit(1);
}

// listing: the state of every step, read-only
console.log(`repo-create: launch state of ${slug} for the product name ${name} (read-only; nothing written)\n`);
console.log(isNamed ? "- rename: done (already named " + name + ")" : taken ? `- rename: blocked (${taken})` : `- rename: pending (${slug} -> ${target}); run --step rename --confirm ${slug}`);
console.log(isNamed ? `- remotes: ready; run --step remotes --from <old-name> (prints commands, writes nothing)` : "- remotes: after rename");
console.log(`- flip: ${d.private === false ? "done (public)" : "pending (private); available after rename"}`);
console.log(`- extras: after flip`);
