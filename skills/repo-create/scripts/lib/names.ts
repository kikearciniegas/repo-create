// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Rafael Arciniegas
// Name rules audit.ts and launch.ts share: the owner's private folder labels, the development-name shape, shell quoting.
import { readFileSync } from "node:fs";

// Values from the tree or the API go into printed commands the owner may paste: quote them.
export const shq = (s: string) => /^[\w.\/-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
// The owner's private folder labels (POLICY.md §1), one per line, kept outside any repo. No file: nothing matches.
export const PREFIX_WORDS: string[] = (() => {
  try {
    return readFileSync(process.env.REPO_CREATE_PREFIXES_FILE ?? `${process.env.HOME}/.config/ci-flow/private-prefixes`, "utf8").split("\n").map((s) => s.trim().replace(/[-_]$/, "")).filter(Boolean);
  } catch {
    return [];
  }
})();
export const PREFIX = PREFIX_WORDS.length ? new RegExp(`^(${PREFIX_WORDS.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})[-_]`, "i") : /(?!)/;
// shortcut: a name is "random-looking" by shape only (adjective-noun-digits, or a
// letters-hex id); a meaningful private name that is not a folder label passes —
// whether it leaks the product is the owner's call, not a regex's.
export const RANDOMISH = /^[a-z]+-[a-z]+-\d{2,4}$|^[a-z]{1,4}-[0-9a-f]{6,}$/i;
