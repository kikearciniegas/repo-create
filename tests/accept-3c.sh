#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Rafael Arciniegas
# Acceptance for plan 3c (launch + transfer + four parked fixes). Run from the repo root.
set -euo pipefail

step() { echo "== step $1"; }
fail() { echo "FAIL step $1: $2" >&2; exit 1; }

# check_counts <min>: reads bun test output on stdin, requires >= min pass and 0 fail
check_counts() {
  local out; out=$(cat); echo "$out" | tail -n 6
  local p; p=$(echo "$out" | grep -Eo '^ *[0-9]+ pass' | grep -Eo '[0-9]+' | tail -1 || true)
  [ -n "$p" ] && [ "$p" -ge "$1" ] && echo "$out" | grep -q ' 0 fail'
}

# want_rc <step> <want> <cmd...>: runs cmd, requires exit code == want
want_rc() {
  local s=$1 want=$2; shift 2
  local rc=0; "$@" >/dev/null 2>&1 || rc=$?
  [ "$rc" -eq "$want" ] || fail "$s" "$* exited $rc, want $want"
}

# file_counts <step> <file> <min>: the file's own tests, >= min pass and 0 fail
file_counts() {
  local out; out=$(bun test "tests/$2" 2>&1) || { echo "$out" | tail -n 20; fail "$1" "$2"; }
  echo "$out" | check_counts "$3" || fail "$1" "$2: need >=$3 pass, 0 fail"
}

S=skills/repo-create/scripts

step 1
file_counts 1 fixture.test.ts 8
file_counts 1 repoid.test.ts 7
file_counts 1 clones.test.ts 8

step 2
file_counts 2 leaks.test.ts 8
# the one test that runs the real gitleaks needs the binary; without it the step says so instead of passing quietly
if command -v gitleaks >/dev/null 2>&1; then
  bun test tests/leaks.test.ts -t "real gitleaks" 2>&1 | check_counts 1 || fail 2 "the real-gitleaks test did not pass"
else
  echo "NOT RUN: gitleaks is not installed, so the real-gitleaks test was skipped" >&2
fi

step 3
file_counts 3 launch.test.ts 26

step 4
file_counts 4 audit-paths.test.ts 3
file_counts 4 transfer.test.ts 25

step 5
file_counts 5 cleanup.test.ts 40
file_counts 5 fleet.test.ts 16

step 6
want_rc 6 2 bun $S/launch.ts
want_rc 6 2 bun $S/launch.ts o/r --name product --step nope
want_rc 6 2 bun $S/transfer.ts
want_rc 6 2 bun $S/transfer.ts o/r --to org --step nope
want_rc 6 2 bun $S/audit.ts --all --json
want_rc 6 2 bun $S/audit.ts --all --repo ""

step 7
# the new scripts and their libs write through `gh api -X`, never through a gh repo verb (the fake gh only records `api -X`)
for f in launch.ts transfer.ts lib/repoid.ts lib/clones.ts lib/leaks.ts lib/snapshot.ts lib/audit-paths.ts; do [ -f "$S/$f" ] || fail 7 "$S/$f does not exist (the grep below would pass on a missing file)"; done
if grep -nE '"repo"[^]]*"(rename|edit|transfer|delete|create|archive)"' $S/launch.ts $S/transfer.ts $S/lib/repoid.ts $S/lib/clones.ts $S/lib/leaks.ts $S/lib/snapshot.ts $S/lib/audit-paths.ts; then
  fail 7 "a gh repo write verb in a new script"
fi
# apply.ts keeps refusing every one-way call: it must stay byte-identical to the commit the plan was measured at
git cat-file -e 19ad779 || fail 7 "commit 19ad779 is not in this clone"
git diff --quiet 19ad779 -- $S/apply.ts $S/lib/apply.ts || fail 7 "apply.ts or lib/apply.ts changed since 19ad779"

step 8
out=$(bun test tests/ 2>&1) || { echo "$out" | tail -n 20; fail 8 "bun test tests/"; }
echo "$out" | grep -q ' 0 fail' || fail 8 "no ' 0 fail' in output"

step 9
bun ~/.claude/scripts/render-docs.ts . --check || fail 9 "render-docs --check"

echo "ACCEPTANCE OK"
