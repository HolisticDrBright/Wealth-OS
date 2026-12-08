#!/usr/bin/env bash
# Claude Code guard (PreToolUse on Edit/Write) — turns two project rules into
# code, because an instruction can be ignored and a hook cannot:
#   1. Applied migrations are never edited: new schema goes in a NEW file
#      under supabase/migrations/ (writing a new migration is allowed).
#   2. Secrets files (.env, .env.local, …) are never written; *.example
#      templates are fine.
# Exit code 2 blocks the tool call and shows the message to Claude.
# To change an old migration on purpose, edit it yourself outside Claude.
input=$(cat)
f=$(printf '%s' "$input" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);const t=j.tool_input||{};process.stdout.write(String(t.file_path||t.notebook_path||""))}catch{}})' 2>/dev/null)
[ -z "$f" ] && exit 0
root="${CLAUDE_PROJECT_DIR:-$(pwd)}"
rel="${f#"$root"/}"
base=$(basename "$f")
case "$base" in
  *.example) ;;
  .env|.env.*)
    echo "blocked: $rel is a secrets file — keep secrets in the environment, never in the repo or a chat." >&2
    exit 2 ;;
esac
case "$rel" in
  supabase/migrations/*)
    if [ -e "$f" ]; then
      echo "blocked: $rel is an existing migration — put schema changes in a NEW file under supabase/migrations/." >&2
      exit 2
    fi ;;
esac
exit 0
