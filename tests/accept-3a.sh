#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Rafael Arciniegas
# Acceptance for plan 3a (fleet + secrets). Run from the repo root.
set -euo pipefail

step() { echo "== step $1"; }
fail() { echo "FAIL step $1: $2" >&2; exit 1; }

# count_pass <min>: reads bun test output on stdin, requires >= min pass and 0 fail
check_counts() {
  local out; out=$(cat); echo "$out" | tail -n 6
  local p; p=$(echo "$out" | grep -Eo '^ *[0-9]+ pass' | grep -Eo '[0-9]+' | tail -1 || true)
  [ -n "$p" ] && [ "$p" -ge "$1" ] && echo "$out" | grep -q ' 0 fail'
}

step 1
out=$(bun test tests/ 2>&1) || { echo "$out" | tail -n 20; fail 1 "bun test tests/"; }
echo "$out" | grep -q ' 0 fail' || fail 1 "no ' 0 fail' in output"

step 2
out=$(bun test tests/fleet.test.ts 2>&1) || { echo "$out" | tail -n 20; fail 2 "fleet.test.ts"; }
echo "$out" | check_counts 10 || fail 2 "need >=10 pass, 0 fail"

step 3
out=$(bun test tests/secrets.test.ts 2>&1) || { echo "$out" | tail -n 20; fail 3 "secrets.test.ts"; }
echo "$out" | check_counts 9 || fail 3 "need >=9 pass, 0 fail"

step 4
bun skills/repo-create/scripts/audit.ts --help 2>&1 | grep -q -- '--all' || fail 4 "audit.ts --help lacks --all"

step 5
rc=0; bun skills/repo-create/scripts/secrets.ts >/dev/null 2>&1 || rc=$?
[ "$rc" -eq 2 ] || fail 5 "secrets.ts with no args exited $rc, want 2"

step 6
bun ~/.claude/scripts/render-docs.ts . --check || fail 6 "render-docs --check"

echo "ACCEPTANCE OK"
