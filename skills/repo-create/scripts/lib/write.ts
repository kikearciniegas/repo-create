// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Rafael Arciniegas
// The write loop cleanup.ts and archive.ts share (D9): run each argv with `gh` until one fails, read the collection back
// once, print one table row per item. It does I/O (spawn, stdout); the decisions stay in delete.ts.
import { spawnSync } from "node:child_process";
import { readback } from "./delete.ts";
import { cell } from "./proposal.ts";

/** Writes `keys` in order and stops at the first failed write; then `present()` (a fresh, fully paged read) judges every key
 *  written. Prints `| key | verdict |` rows, the failed write last. `bad` = a failure or a read-back that is not `gone`;
 *  `rest` = the keys never attempted. */
export function writeGroup(keys: string[], argvOf: (key: string) => string[], present: () => Set<string> | { err: string }): { bad: boolean; rest: string[] } {
  const written: string[] = [];
  let failed = "", n = 0;
  for (; n < keys.length; n++) {
    const r = spawnSync("gh", argvOf(keys[n]), { encoding: "utf8" });
    if (r.status !== 0) { failed = `| ${cell(keys[n])} | FAILED: ${cell((r.stderr || String(r.error ?? "failed")).trim().split("\n")[0])} |`; n++; break; }
    written.push(keys[n]);
  }
  let bad = false;
  for (const { key, verdict } of written.length ? readback(written, present()) : []) { console.log(`| ${cell(key)} | ${cell(verdict)} |`); bad ||= verdict !== "gone"; }
  if (failed) { console.log(failed); bad = true; }
  return { bad, rest: keys.slice(n) };
}
