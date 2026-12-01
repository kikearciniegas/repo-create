#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Rafael Arciniegas
# Acceptance for plan 3b (cleanup + archive). Run from the repo root.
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

step 1
out=$(bun test tests/ 2>&1) || { echo "$out" | tail -n 20; fail 1 "bun test tests/"; }
echo "$out" | grep -q ' 0 fail' || fail 1 "no ' 0 fail' in output"

step 2
out=$(bun test tests/cleanup.test.ts 2>&1) || { echo "$out" | tail -n 20; fail 2 "cleanup.test.ts"; }
echo "$out" | check_counts 12 || fail 2 "need >=12 pass, 0 fail"

step 3
out=$(bun test tests/archive.test.ts 2>&1) || { echo "$out" | tail -n 20; fail 3 "archive.test.ts"; }
echo "$out" | check_counts 8 || fail 3 "need >=8 pass, 0 fail"

step 4
out=$(bun test tests/secrets.test.ts 2>&1) || { echo "$out" | tail -n 20; fail 4 "secrets.test.ts"; }
echo "$out" | check_counts 15 || fail 4 "need >=15 pass, 0 fail"

step 5
want_rc 5 2 bun skills/repo-create/scripts/audit.ts --all --json

step 6
want_rc 6 2 bun skills/repo-create/scripts/cleanup.ts

step 7
want_rc 7 2 bun skills/repo-create/scripts/archive.ts o/r --step nope

step 8
bun ~/.claude/scripts/render-docs.ts . --check || fail 8 "render-docs --check"

echo "ACCEPTANCE OK"
