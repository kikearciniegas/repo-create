// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Rafael Arciniegas
// Local clones of a repo whose slug changed, found under the owner's configured roots. This module only READS: it prints
// `git remote set-url` commands for the owner to run; it never runs set-url, fetch or any git write in another checkout.
import { readdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

export const DEPTH = 6;
// Same rule as names.ts shq, copied: importing names.ts runs its load-time prefixes-file read, which a test file sharing the process
// would freeze before tests/repoid.test.ts points it at its own file.
const shq = (s: string) => /^[\w.\/-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;

/** One directory per line from $REPO_CREATE_ROOTS_FILE or ~/.config/repo-create/clone-roots; "~/" expanded; no file = []. */
export const configuredRoots = (): string[] => {
  const home = process.env.HOME ?? "";
  try {
    return readFileSync(process.env.REPO_CREATE_ROOTS_FILE ?? `${home}/.config/repo-create/clone-roots`, "utf8")
      .split("\n").map((s) => s.trim()).filter((s) => s && !s.startsWith("#"))
      .map((s) => (s === "~" ? home : s.startsWith("~/") ? home + s.slice(1) : s));
  } catch {
    return [];
  }
};

const git = (args: string[]) => spawnSync("git", args, { encoding: "utf8" });

/** Absolute common git dirs of every checkout (a `.git` dir or file) within DEPTH levels of a root, deduped; node_modules skipped. */
export const findClones = (roots: string[]): { gitDirs: string[]; searched: string[]; unreadable: string[] } => {
  const gitDirs = new Set<string>(), unreadable: string[] = [];
  const walk = (dir: string, depth: number) => {
    let ents;
    try { ents = readdirSync(dir, { withFileTypes: true }); } catch { unreadable.push(dir); return; }
    if (ents.some((e) => e.name === ".git")) {
      const r = git(["-C", dir, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
      if (r.status === 0 && r.stdout.trim()) gitDirs.add(r.stdout.trim()); else unreadable.push(dir);
    }
    if (depth >= DEPTH) return;
    for (const e of ents) if (e.isDirectory() && e.name !== ".git" && e.name !== "node_modules") walk(`${dir}/${e.name}`, depth + 1);
  };
  for (const r of roots) walk(r.replace(/\/+$/, "") || "/", 0);
  return { gitDirs: [...gitDirs], searched: roots, unreadable };
};

// The old forms, as [prefix, suffix] around the slug; the new URL keeps the form. The slug is matched case-insensitively (GitHub does).
const FORMS: [string, string][] = [["https://github.com/", ""], ["https://github.com/", ".git"], ["git@github.com:", ""], ["git@github.com:", ".git"], ["ssh://git@github.com/", ".git"]];

/** `git remote set-url` lines for every remote URL / pushurl that is exactly the old slug in one of the five forms. */
export const remoteCommands = (gitDirs: string[], oldSlug: string, newSlug: string): { lines: string[] } => {
  const lines: string[] = [];
  for (const g of gitDirs) {
    const r = git([`--git-dir=${g}`, "config", "--get-regexp", "^remote\\..*\\.(url|pushurl)$"]);
    if (r.status !== 0) continue;
    const rows: [string, string, string][] = [];
    for (const row of r.stdout.split("\n")) {
      const sp = row.indexOf(" ");
      const m = sp > 0 && /^remote\.(.+)\.(url|pushurl)$/.exec(row.slice(0, sp));
      if (m) rows.push([m[1], m[2], row.slice(sp + 1)]);
    }
    for (const [name, kind, url] of rows) {
      const f = FORMS.find(([p, s]) => url.toLowerCase() === (p + oldSlug + s).toLowerCase());
      if (!f) continue;
      // set-url without an old-url argument rewrites the FIRST url; with several of one kind, name the one to change (an ERE).
      const several = rows.filter((x) => x[0] === name && x[1] === kind).length > 1;
      const anchor = several ? ` ${shq(`^${url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`)}` : "";
      lines.push(`git --git-dir=${shq(g)} remote set-url${kind === "pushurl" ? " --push" : ""} ${shq(name)} ${f[0] + newSlug + f[1]}${anchor}`);
    }
  }
  return { lines };
};

/** What launch.ts and transfer.ts print: the commands (never run), the roots searched, the depth, and what was not checked. */
export const remotesReport = (oldSlug: string, newSlug: string): string => {
  const roots = configuredRoots();
  const { gitDirs, searched, unreadable } = findClones(roots);
  const { lines } = remoteCommands(gitDirs, oldSlug, newSlug);
  const out = lines.length
    ? [`Local clones still pointing at ${oldSlug}; these commands are printed, not run. Run them yourself:`, ...lines.map((l) => `  ${l}`)]
    : [`No local clone found pointing at ${oldSlug}.`];
  out.push(searched.length ? `Roots searched (depth ${DEPTH}, node_modules skipped): ${searched.join(", ")}` : `No clone roots are configured ($REPO_CREATE_ROOTS_FILE or ~/.config/repo-create/clone-roots), so no clone was searched.`);
  if (unreadable.length) out.push(`Unreadable, not searched: ${unreadable.join(", ")}`);
  out.push("other machines: not checked");
  return out.join("\n");
};
