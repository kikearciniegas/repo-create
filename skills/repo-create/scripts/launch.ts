// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Rafael Arciniegas
// `launch.ts <owner/name> --name <product> [--step rename|remotes|flip|extras] [--confirm <owner/name>] [--from <old-name>] [--rotated <fp>]... [--path <repo-path> [--ref <git-ref>]]`: the launch
// of a private development repo under its product name, one step per run, the state read from GitHub every time. Without
// --step it lists the state of every step (read-only). `remotes` only PRINTS commands. Writes go through `gh api -X` only.
// Exit 0 = a listing was printed, or the write read back as wanted (also "already so"); 1 = a write was attempted and failed or
// did not read back (FAILED, UNVERIFIED); 2 = nothing was written (usage, refusal, an unreadable precondition).
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { blocker, type Row } from "./lib/apply.ts";
import { ghGet, run } from "./lib/gh.ts";
import { checkRotated, scanMirror, type Finding } from "./lib/leaks.ts";
import { PREFIX, RANDOMISH } from "./lib/names.ts";
import { afterFailedWrite, apiWrite, readBack, slugGuard } from "./lib/repoid.ts";
import { remotesReport } from "./lib/clones.ts";

const STEPS = ["rename", "remotes", "flip", "extras"] as const;
type Step = (typeof STEPS)[number];
const usage = (code: number): never => {
  console.error(`usage: bun launch.ts <owner/name> --name <product>                                  # list the state of every step (read-only)
       bun launch.ts <owner/name> --name <product> --step rename [--confirm <owner/name>]  # --confirm must equal the slug (the old one)
       bun launch.ts <owner/new-name> --name <product> --step remotes --from <old-name>   # prints commands, writes nothing
       bun launch.ts <owner/product> --name <product> --step flip [--rotated <fingerprint>]... [--confirm <owner/product>]  # private -> public, one-way; no --confirm runs the gates only
       bun launch.ts <owner/product> --name <product> --step extras --path <repo-path> [--ref <git-ref>] [--confirm <owner/product>]  # public-only settings via audit -> apply.ts; no --confirm lists them`);
  process.exit(code);
};
function refuse(msg: string): never { console.error(`refused, nothing written: ${msg}`); process.exit(2); }

const argv = process.argv.slice(2);
let slug = "", name = "", step = "", from = "", path = "", ref = "", confirm: string | undefined;
const rotated: string[] = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--name") name = argv[++i] ?? usage(2);
  else if (a === "--step") step = argv[++i] ?? usage(2);
  else if (a === "--from") from = argv[++i] ?? usage(2);
  else if (a === "--path") path = argv[++i] ?? usage(2);
  else if (a === "--ref") ref = argv[++i] ?? usage(2);
  else if (a === "--confirm") confirm = argv[++i] ?? usage(2);
  else if (a === "--rotated") rotated.push(argv[++i] ?? usage(2));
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
if (rotated.length && step !== "flip") usage(2);
if ((path || ref) && step !== "extras") usage(2);
if (step === "extras" && !path) { console.error("--step extras needs --path <repo-path> (the audit reads the tree through git)"); process.exit(2); }

const owner = slug.split("/")[0], now = slug.split("/")[1];
const repo = ghGet(`repos/${slug}`);
if (!repo.ok) refuse(repo.msg.split("\n")[0]);
const d = repo.ok ? repo.data : null;
const id = d?.id;
if (typeof id !== "number") refuse(`cannot read the id of ${slug}`);
const guard = slugGuard(slug, d);
if (guard) refuse(guard);
const isNamed = d.name === name; // exact: a case-only change (Prod -> prod) is a real rename
const target = `${owner}/${name}`;

// Network git/gh calls never wait on a prompt and are cut off after a timeout (a timeout refuses: exit 2). REPO_CREATE_GIT_TIMEOUT_MS
// overrides both limits (the tests use it to make a hung git short).
const envMs = Number(process.env.REPO_CREATE_GIT_TIMEOUT_MS);
const CLONE_MS = envMs > 0 ? envMs : 600_000, LSREMOTE_MS = envMs > 0 ? envMs : 60_000;
const spawnGit = (cmd: string, args: string[], ms: number) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 1 << 28, timeout: ms, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: "ssh -o BatchMode=yes" } });
  const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
  return { ok: r.status === 0, out: r.stdout ?? "", err: timedOut ? `timed out after ${ms / 1000}s` : (r.stderr ?? "") + (r.error ? String(r.error) : "") };
};
const KEEP = /^refs\/(heads\/|tags\/|pull\/\d+\/head$)/;
/** Mirror-clone the repo, scan it, and (when asked) compare its heads, tags and PR heads with what the remote lists now; the temp dir
 *  is removed whatever happens. `why` = the scan did not complete; `moved` = a ref differs from the remote. */
const mirrorScan = (checkRefs: boolean): { why: string; findings: Finding[]; moved: string } => {
  let tmp = "";
  try {
    tmp = mkdtempSync(join(tmpdir(), "repo-create-launch-"));
    const m = join(tmp, "mirror");
    const c = spawnGit("gh", ["repo", "clone", slug, m, "--", "--mirror"], CLONE_MS);
    if (!c.ok) return { why: `clone failed: ${c.err.trim().split("\n")[0]}`, findings: [], moved: "" };
    const s = scanMirror(m);
    if (s.verdict === "refused") return { why: s.why, findings: [], moved: "" };
    let moved = "";
    if (checkRefs) {
      const mine = run("git", ["-C", m, "for-each-ref", "--format=%(objectname) %(refname)"]);
      // an explicit https URL, not `origin` (which follows gh's git_protocol and may be ssh): gh supplies the credential
      const theirs = spawnGit("git", ["-C", m, "-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential", "ls-remote", `https://github.com/${slug}.git`], LSREMOTE_MS);
      if (!mine.ok || !theirs.ok) moved = `cannot compare refs: ${(mine.ok ? theirs : mine).err.trim().split("\n")[0]}`;
      else {
        const norm = (t: string) => t.split("\n").map((l) => l.replace("\t", " ")).filter((l) => KEEP.test(l.split(" ")[1] ?? "") && !l.endsWith("^{}"));
        const a = new Set(norm(mine.out)), b = new Set(norm(theirs.out));
        const diff = [...new Set([...a, ...b].filter((l) => a.has(l) !== b.has(l)).map((l) => l.split(" ")[1]))];
        if (diff.length) moved = `refs moved since the scan (${diff.slice(0, 5).join(", ")}${diff.length > 5 ? ", ..." : ""}); re-run`;
      }
    }
    return { why: "", findings: s.verdict === "findings" ? s.findings : [], moved };
  } catch (e) { return { why: `scan setup failed: ${(e as Error).message}`, findings: [], moved: "" };
  } finally { try { if (tmp) rmSync(tmp, { recursive: true, force: true }); } catch { /* a temp dir that cannot be removed is not a reason to crash */ } }
};

/** "" when the product name is free under the owner; else why not. A 404 is "no repo visible to this token", which the PATCH itself re-checks. */
const targetTaken = (): string => {
  const t = ghGet(`repos/${target}`);
  return t.ok ? (t.data?.id === id ? "" : `${target} already exists`) : // this repo's own id: the name is its own (a case-only rename)
     t.kind === "missing" ? "" : `cannot read ${target}: ${t.msg.split("\n")[0]}`;
};

if (step === "remotes") {
  if (!isNamed) refuse(`${slug} is not named ${name} yet: run --step rename first`);
  console.log(remotesReport(`${d.owner.login}/${from}`, slug));
  process.exit(0);
}

if (step === "flip") {
  if (d.private === false) { console.log(`already public: ${slug}; nothing written.\nNext: bun launch.ts ${slug} --name ${name} --step extras`); process.exit(0); }
  if (d.private !== true) refuse(`cannot read the visibility of ${slug}`);
  const lead = (r: { ok: boolean; why: string }) => (r.ok ? "pass" : `would refuse: ${r.why}`);
  const named = { ok: isNamed, why: `${slug} is named ${d.name}, not ${name}: run --step rename first` };
  // SECURITY.md on the default branch (the contents API answers for the default branch); its content is not read.
  let sec = { ok: false, why: "no SECURITY.md at SECURITY.md, .github/SECURITY.md or docs/SECURITY.md" }, found = "";
  for (const f of ["SECURITY.md", ".github/SECURITY.md", "docs/SECURITY.md"]) {
    const g = ghGet(`repos/${slug}/contents/${f}`);
    if (g.ok && !Array.isArray(g.data) && g.data?.type === "file") { found = f; sec = { ok: true, why: "" }; break; }
    if (!g.ok && g.kind !== "missing") { sec = { ok: false, why: `cannot read ${f}: ${g.msg.split("\n")[0]}` }; break; }
  }
  const sc = mirrorScan(confirm !== undefined);
  const rot = sc.why ? "" : checkRotated(sc.findings, rotated);
  const refsOk = confirm === undefined || sc.why ? null : { ok: !sc.moved, why: sc.moved }; // a failed scan is already its own gate
  console.log(`repo-create: launch step flip for ${slug} (private -> public is one-way; nothing is written without --confirm ${slug})\n`);
  console.log(`- private: pass`);
  console.log(`- product-named: ${lead(named)}`);
  console.log(`- security-policy: ${lead(sec)}${found ? ` (${found}; content not checked)` : ""}`);
  console.log(`- history scan (mirror clone, every ref): ${sc.why ? `would refuse: ${sc.why}` : sc.findings.length ? `${sc.findings.length} finding(s)` : "pass (clean)"}`);
  for (const f of sc.findings) console.log(`    ${f.fp} | ${f.rule} | ${f.file}:${f.line} | ${f.commit}`);
  if (!sc.why) console.log(`- rotated: ${rot ? `would refuse: ${rot}` : sc.findings.length ? "pass (every finding named by --rotated)" : "pass (nothing to rotate)"}`);
  if (refsOk) console.log(`- refs unchanged since the scan: ${lead(refsOk)}`);
  console.log(`\nNot scanned: issues, releases, artifacts, the wiki, LFS objects (a mirror clone has none of them). Rotating a leaked secret is the owner's, outside this script.`);
  const bad = [named, sec, { ok: !sc.why, why: sc.why }, { ok: !rot, why: rot }, refsOk].filter((g) => g && !g.ok).map((g) => g!.why);
  if (confirm === undefined) { console.log(bad.length ? `\nWould refuse; fix the above, then run with --confirm ${slug}.` : `\nAll gates pass. Run with --confirm ${slug} to flip.`); process.exit(0); }
  if (bad.length) refuse(bad.join("; "));
  const w = apiWrite(["api", "-X", "PATCH", `repos/${slug}`, "-f", "visibility=public"]);
  const isPublic = (x: any) => x?.private === false;
  if (!w.ok) { // read by id anyway: the PATCH may have landed
    const f = afterFailedWrite(id, isPublic, w.err, `${slug} is now public, read back by id.\nNext: bun launch.ts ${slug} --name ${name} --step extras`,
      `Read the state with \`bun launch.ts ${slug} --name ${name} --step flip\` before any retry.`);
    console.log(f.msg); process.exit(f.code);
  }
  const back = readBack(id, isPublic);
  if (back.verdict === "done") { console.log(`${slug} is now public, read back by id.\nNext: bun launch.ts ${slug} --name ${name} --step extras`); process.exit(0); }
  console.log(back.verdict === "unknown" ? `UNVERIFIED: ${back.ev}` : `FAILED: the PATCH exited 0 but ${slug} is not public (${back.ev})`);
  process.exit(1);
}

if (step === "extras") {
  if (d.private !== false) refuse(`${slug} is not public: run --step flip first`);
  const EXTRA_IDS = ["fork-pr-policy", "secret-scanning", "private-vuln-reporting", "security-policy"];
  const here = dirname(fileURLToPath(import.meta.url)), refArg = ref ? ["--ref", ref] : [];
  const audit = (): { rows: Row[]; ci: string | null } | string => {
    const r = spawnSync(process.execPath, [join(here, "audit.ts"), path, "--repo", slug, ...refArg, "--json"], { encoding: "utf8", maxBuffer: 1 << 28 });
    if (r.status !== 0) return (r.stderr || `audit exited ${r.status}`).trim().split("\n")[0];
    try { return JSON.parse(r.stdout); } catch { return "audit --json output not readable"; }
  };
  const show = (a: { rows: Row[] }) => EXTRA_IDS.map((x) => a.rows.find((r) => r.id === x)).map((r, i) => `- ${EXTRA_IDS[i]}: ${r ? `${r.status} (${r.ev})` : "not in the audit"}`).join("\n");
  const before = audit();
  if (typeof before === "string") refuse(`the audit cannot be read: ${before}`);
  const b = before as { rows: Row[]; ci: string | null };
  console.log(`repo-create: launch step extras for ${slug} (public-only settings; the audit reads the LOCAL ref ${ref || "of --path"} as it is: fetch the clone first; nothing is written without --confirm ${slug})\n`);
  console.log(show(b));
  // the failing rows apply.ts can run: never security-policy (a by-hand row), and none its own gates refuse (one refusal refuses the whole set)
  const ids = EXTRA_IDS.filter((x) => { const r = b.rows.find((y) => y.id === x); return r && r.status === "fail" && !blocker(r, slug, b.ci); });
  if (confirm === undefined) { console.log(ids.length ? `\nWould run apply.ts for: ${ids.join(", ")}. Run with --confirm ${slug}.` : "\nNothing apply.ts can run."); process.exit(0); }
  if (ids.length) {
    const r = spawnSync(process.execPath, [join(here, "apply.ts"), path, "--repo", slug, ...refArg, "--rows", ids.join(",")], { encoding: "utf8", maxBuffer: 1 << 28 });
    process.stdout.write(`\n${r.stdout}`);
    if (r.status === 2) { process.stderr.write(r.stderr); process.exit(2); } // apply refused or could not read: nothing was written
  }
  const after = audit();
  if (typeof after === "string") { console.log(`UNVERIFIED: the second audit cannot be read: ${after}`); process.exit(1); }
  const bad = EXTRA_IDS.map((x) => after.rows.find((r) => r.id === x) ?? { id: x, status: "missing", ev: "not in the audit" }).filter((r) => r.status !== "pass");
  if (bad.length) { console.log(`\nPUBLIC BUT INCOMPLETE: ${bad.map((r) => `${r.id}: ${r.ev}`).join("; ")}\n${slug} stays public (never reverted). Fix by hand, then run this step again.`); process.exit(1); }
  console.log(`\nall four extras read back as pass.`);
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
  const renamedTo = (x: any) => x?.name === name;
  if (!w.ok) { // read by id anyway: the PATCH may have landed
    const f = afterFailedWrite(id, renamedTo, w.err, `renamed ${slug} to ${target}, read back by id.\nNext: bun launch.ts ${target} --name ${name} --step remotes --from ${now}`,
      `Read the state with \`bun launch.ts ${slug} --name ${name}\` before any retry.`);
    console.log(f.msg); process.exit(f.code);
  }
  const back = readBack(id, renamedTo);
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
console.log(`- flip: ${d.private === false ? "done (public)" : `pending (private); after rename, run ${target} --step flip (runs the gates), then --confirm ${target}`}`);
console.log(`- extras: after flip; then run ${target} --step extras --path <repo-path> (public-only settings)`);
