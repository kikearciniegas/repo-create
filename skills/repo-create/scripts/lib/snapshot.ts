// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Rafael Arciniegas
// Pre-transfer snapshot: the raw GET JSON of a repository's settings, saved outside any repo with mode 0600 (webhook URLs may
// embed tokens). Secrets are names only, because that is all the API returns.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { prefetchPaths } from "./audit-paths.ts";
import { run } from "./gh.ts";

export const backupsDir = () => process.env.REPO_CREATE_BACKUPS_DIR || join(homedir(), ".claude-backups");

const two = (n: number) => String(n).padStart(2, "0");
type Snap = { ok: true; file: string; bytes: number; paths: number } | { ok: false; why: string };

export function takeSnapshot(slug: string, repoJson: any, dir: string): Snap {
  let up = dir;
  while (!existsSync(up) && dirname(up) !== up) up = dirname(up);
  const g = run("git", ["-C", up, "rev-parse", "--is-inside-work-tree"]);
  if (g.ok && g.out.trim() === "true") return { ok: false, why: `${dir} is inside a git work tree; a snapshot with webhook URLs must stay out of any repository` };
  const id = repoJson?.id;
  if (id == null) return { ok: false, why: `no repository id in the repos/${slug} answer` };
  const snap: Record<string, unknown> = { [`repos/${slug}`]: repoJson };
  for (const p of prefetchPaths({ slug, defaultBranch: repoJson.default_branch ?? "main", ci: false, isPublic: repoJson.private === false,
    isOrg: repoJson.owner?.type === "Organization", owner: repoJson.owner?.login ?? slug.split("/")[0] })) {
    const r = run("gh", ["api", p]);
    let v: unknown;
    try { v = r.ok ? (r.out.trim() ? JSON.parse(r.out) : null) : { error: r.err.trim().split("\n")[0] || "failed" }; } catch { v = r.out; }
    snap[p] = v;
  }
  const d = new Date(), name = slug.split("/")[1];
  const file = join(dir, `${name}-transfer-${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}.json`);
  const text = JSON.stringify(snap, null, 2);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const fd = openSync(file, "wx", 0o600);
    try { writeSync(fd, text); } finally { closeSync(fd); }
    if (JSON.parse(readFileSync(file, "utf8"))[`repos/${slug}`]?.id !== id) return { ok: false, why: `${file} did not read back with repository id ${id}` };
  } catch (e) { return { ok: false, why: `${file}: ${(e as Error).message}` }; }
  return { ok: true, file, bytes: Buffer.byteLength(text), paths: Object.keys(snap).length - 1 };
}
