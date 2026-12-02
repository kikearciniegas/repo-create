// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Rafael Arciniegas
// Read-back by repository id: a rename or a transfer changes the slug, never the id, so launch.ts and transfer.ts ask
// `repositories/<id>` for what they wrote. Every write here is `gh api -X`; nothing calls `gh repo <verb>`.
import { spawnSync } from "node:child_process";
import { ghGet, type GhRes } from "./gh.ts";

export const byId = (id: number): GhRes => ghGet(`repositories/${id}`);

/** "" when `data.full_name` is the slug typed (case ignored); else why not, naming the current slug. */
export const slugGuard = (arg: string, data: any): string => {
  const cur = data?.full_name;
  if (typeof cur !== "string" || !cur) return `cannot read the repository's current name, so ${arg} is not confirmed`;
  return cur.toLowerCase() === arg.toLowerCase() ? "" : `${arg} is not the current name; the repository is now ${cur}`;
};

export type Seen = "same" | "gone" | "other" | "unknown";
/** What the old slug answers now: the same repo, nothing (404), another repo (a takeover), or no readable answer. */
export const oldSlug = (slug: string, id: number): Seen => {
  const r = ghGet(`repos/${slug}`);
  if (!r.ok) return r.kind === "missing" ? "gone" : "unknown";
  const got = r.data?.id;
  return typeof got !== "number" ? "unknown" : got === id ? "same" : "other";
};

/** One `gh` write; `err` is the first stderr line of a failure, unchanged (it carries GitHub's HTTP status and sentence). */
export const apiWrite = (argv: string[]): { ok: boolean; err: string } => {
  const r = spawnSync("gh", argv, { encoding: "utf8" });
  return r.status === 0 ? { ok: true, err: "" } : { ok: false, err: (r.stderr || String(r.error ?? "failed")).trim().split("\n")[0] };
};

export type Back = { verdict: "done" | "not yet" | "unknown"; ev: string };
/** Reads the repo by id once: done = `want` holds; not yet = readable but not as wanted; unknown = the GET failed (ev = why). */
export const readBack = (id: number, want: (d: any) => boolean): Back => {
  const r = byId(id);
  if (!r.ok) return { verdict: "unknown", ev: r.msg };
  return want(r.data) ? { verdict: "done", ev: "" } : { verdict: "not yet", ev: "readable, not as wanted" };
};

/** After a write that FAILED, read by id once (it may have landed anyway). done = success plus the write's error, exit 0; readable, not
 *  as wanted, and the error has an HTTP 4xx = GitHub refused: FAILED; otherwise (5xx, a timeout, an unreadable read-back) the outcome is
 *  not known: UNVERIFIED, exit 1, and `next` says what to run. */
export const afterFailedWrite = (id: number, want: (d: any) => boolean, err: string, success: string, next: string): { code: number; msg: string } => {
  const back = readBack(id, want);
  if (back.verdict === "done") return { code: 0, msg: `${success}\n(the write reported: ${err})` };
  if (back.verdict === "not yet" && /HTTP 4\d\d/.test(err)) return { code: 1, msg: `FAILED: ${err}` };
  return { code: 1, msg: `UNVERIFIED: the write failed (${err}) and ${back.verdict === "unknown" ? `the state is unreadable: ${back.ev}` : "the repository does not read as wanted yet, but the write may still land"}. ${next}` };
};
