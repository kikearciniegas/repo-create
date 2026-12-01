// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Rafael Arciniegas
// The `gh api` paths audit.ts prefetches for a repository, shared so the pre-transfer snapshot cannot drift from it.
import { budgetsPath, usagePath } from "./plans.ts";

type A = { slug: string; defaultBranch: string; ci: boolean; isPublic: boolean; isOrg: boolean; owner: string };
/** Only what the checks read for this visibility and tree: with a CI workflow the rules path is not needed. */
export const prefetchPaths = ({ slug, defaultBranch, ci, isPublic, isOrg, owner }: A): string[] => [
  `branches/${defaultBranch}/protection`, ...(ci ? [] : [`rules/branches/${defaultBranch}`]), "actions/secrets?per_page=100",
  "vulnerability-alerts", "automated-security-fixes", "actions/permissions", "actions/permissions/workflow",
  ...(isPublic ? ["actions/permissions/fork-pr-contributor-approval", "private-vulnerability-reporting"] : ["actions/permissions/fork-pr-workflows-private-repos"]),
  "actions/permissions/artifact-and-log-retention", "keys?per_page=100", "hooks?per_page=100", "environments?per_page=100",
  `collaborators?affiliation=${isOrg ? "outside" : "direct"}&per_page=100`,
].map((p) => `repos/${slug}/${p}`).concat(isOrg ? `orgs/${owner}` : "user",
  isPublic ? [] : [usagePath(owner, isOrg), ...(isOrg ? [budgetsPath(owner)] : [])]);
