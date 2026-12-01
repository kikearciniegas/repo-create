// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Rafael Arciniegas
// Pure parts of `secrets.ts`: which secret NAMES a set of files references, the verdict, rotation age and the report.
// Names only: nothing here ever receives a secret value, and no file text is printed.

export const ROTATE_DAYS = 365; // a choice

type Refs = { names: Set<string>; dynamic: string[] };
export type Item = { scope: string; name: string; updated: string | undefined; used: string };
export type Section = { title: string; items: Item[]; notes: string[] };

/** Secret names referenced as `secrets.NAME`, `secrets['NAME']` or `secrets["NAME"]` (upper-cased: GitHub ignores case),
 *  and the files whose references cannot be read statically: `toJSON(secrets)`, a non-literal `secrets[…]`, or a job
 *  passing `secrets: inherit` to a reusable workflow that is not local (`./…`). Comments count as references: a false "used" is the safe error. */
export function refs(files: { path: string; text: string }[]): Refs {
  const names = new Set<string>(), dynamic: string[] = [];
  for (const { path, text } of files) {
    for (const m of text.matchAll(/\bsecrets\s*\.\s*([A-Za-z_][\w-]*)/gi)) names.add(m[1].toUpperCase());
    for (const m of text.matchAll(/\bsecrets\s*\[\s*(['"])([^'"]+)\1\s*\]/gi)) names.add(m[2].toUpperCase());
    const dyn = /toJSON\s*\(\s*secrets\s*\)/i.test(text) || /\bsecrets\s*\[(?!\s*(['"])[^'"]+\1\s*\])/i.test(text) || inherits(text);
    if (dyn) dynamic.push(path);
  }
  return { names, dynamic };
}

function inherits(text: string): boolean {
  let doc: any;
  try { doc = Bun.YAML.parse(text); } catch { return /\bsecrets\s*:\s*inherit\b/.test(text); } // unparseable: cannot clear it
  const jobs = doc && typeof doc === "object" ? doc.jobs : undefined;
  if (!jobs || typeof jobs !== "object") return false;
  return Object.values(jobs).some((j: any) => j?.secrets === "inherit" && !(typeof j.uses === "string" && j.uses.startsWith("./")));
}

export function judge(name: string, r: Refs): "used" | "unused" | `unknown (${string})` {
  if (r.names.has(name.toUpperCase())) return "used";
  return r.dynamic.length ? `unknown (dynamic: ${r.dynamic.join(", ")})` : "unused";
}

export const ageDays = (updatedAt: string, now: Date) => Math.floor((now.getTime() - new Date(updatedAt).getTime()) / 86400e3);
/** Older than ROTATE_DAYS. An unreadable date is not claimed fresh: the report shows it as FAIL. */
export const rotate = (updatedAt: string, now: Date): boolean => ageDays(updatedAt, now) > ROTATE_DAYS;

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

export function renderSecrets(p: { heading: string; sections: Section[]; now: Date; footer: string[] }): string {
  const out = [p.heading, ""];
  for (const s of p.sections) {
    out.push(`## ${s.title}`, "");
    if (s.items.length) {
      out.push("| scope | name | updated | age d | used | rotate? |", "|---|---|---|---|---|---|");
      for (const i of s.items) {
        const bad = !i.updated || Number.isNaN(new Date(i.updated).getTime());
        const row = bad ? ["FAIL: updated_at unreadable", "", ""] : [i.updated!.slice(0, 10), String(ageDays(i.updated!, p.now)), rotate(i.updated!, p.now) ? "rotate?" : ""];
        out.push(`| ${[i.scope, i.name, row[0], row[1], i.used, row[2]].map(cell).join(" | ")} |`);
      }
    } else out.push("(no secrets listed)");
    for (const n of s.notes) out.push("", `- ${cell(n)}`);
    out.push("");
  }
  out.push(...p.footer);
  return out.join("\n");
}
