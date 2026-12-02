// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Rafael Arciniegas
// Full-history gitleaks scan of a mirror clone: the gate before a private repo is made public. Neither the exit code nor the
// report is trusted alone. gitleaks 8.30.1 exits 1 for findings AND for errors, so it runs with --exit-code 2:
// 0 = clean, 2 = findings, anything else = refuse. The report is parsed for ids only, never the Secret or Match fields.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type Finding = { fp: string; rule: string; file: string; line: number; commit: string };
export type Scan = { verdict: "clean" } | { verdict: "findings"; findings: Finding[] } | { verdict: "refused"; why: string };

export function scanMirror(mirrorDir: string): Scan {
  const tmp = mkdtempSync(join(tmpdir(), "repo-create-leaks-"));
  const report = join(tmp, "report.json");
  try {
    const r = spawnSync("gitleaks", ["git", mirrorDir, "--no-banner", "--redact", "--exit-code", "2", "--report-format", "json", "--report-path", report], { encoding: "utf8" });
    if (r.error) return { verdict: "refused", why: `gitleaks did not run: ${r.error.message}` };
    if (r.status !== 0 && r.status !== 2) return { verdict: "refused", why: `gitleaks exited ${r.status}${r.signal ? ` (${r.signal})` : ""}; the scan did not complete` };
    let rows: unknown;
    try { rows = JSON.parse(readFileSync(report, "utf8")); } catch { return { verdict: "refused", why: `gitleaks exited ${r.status} without a readable report` }; }
    if (!Array.isArray(rows)) return { verdict: "refused", why: "gitleaks report is not a JSON array" };
    if (r.status === 0) return rows.length === 0 ? { verdict: "clean" } : { verdict: "refused", why: `gitleaks exited 0 but the report lists ${rows.length} finding(s)` };
    if (rows.length === 0) return { verdict: "refused", why: "gitleaks exited 2 (findings) but the report is empty" };
    const findings: Finding[] = [];
    for (const x of rows as Record<string, unknown>[]) {
      if (typeof x?.Fingerprint !== "string" || !x.Fingerprint) return { verdict: "refused", why: "a finding in the report has no fingerprint" };
      findings.push({ fp: x.Fingerprint, rule: String(x.RuleID ?? ""), file: String(x.File ?? ""), line: Number(x.StartLine ?? 0), commit: String(x.Commit ?? "") });
    }
    return { verdict: "findings", findings };
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

/** "" only when each finding's fingerprint is named exactly once and every named fingerprint is a finding; else why. */
export function checkRotated(findings: Finding[], rotated: string[]): string {
  const known = new Set(findings.map(x => x.fp));
  const seen = new Set<string>();
  for (const fp of rotated) {
    if (!known.has(fp)) return `--rotated ${fp} is not a finding of this scan`;
    if (seen.has(fp)) return `--rotated ${fp} is given more than once`;
    seen.add(fp);
  }
  const miss = [...known].filter(fp => !seen.has(fp));
  return miss.length ? `finding(s) not covered by --rotated: ${miss.join(", ")}` : "";
}
