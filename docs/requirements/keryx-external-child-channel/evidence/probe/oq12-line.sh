#!/bin/zsh
# OQ-12 for a line-stream agent: three turns (brief, continue, wrap_up), launch then resume twice.
# Usage: oq12-line.sh <claude|agy> <cli|prompt>
set -u
SP=<scratch>
AG=$1; MODE=$2; R=$SP/oq12-$AG-$MODE; K=$SP/oq12; cd $SP/probe
INLINE=$(cat $K/report-inline.json)
base() {
  if [[ $AG == claude ]]; then
    if [[ $MODE == cli ]]; then jq -n --arg c "$R" --arg s "$INLINE" '{prompt:"",cwd:$c,sandbox:"worktree-write",resultSchema:$s}'
    else jq -n --arg c "$R" '{prompt:"",cwd:$c,sandbox:"worktree-write"}'; fi
  else jq -n --arg c "$R" '{prompt:"",cwd:$c,sandbox:"worktree-write",printTimeoutSeconds:240}'; fi
}
extra() { if [[ $AG == agy && $MODE == cli ]]; then jq -c --arg s "$INLINE" '. + ["--json-schema",$s]'; else cat; fi; }
REF=""
for n in 1 2 3; do
  L=oq12-$AG-$MODE-t$n; P=$(cat $K/prompt-$n.txt)
  if [[ $n == 1 ]]; then
    if [[ $AG == claude ]]; then REF=$(uuidgen | tr A-Z a-z); IN=$(base | jq -c --arg p "$P" --arg s "$REF" '.prompt=$p | .sessionId=$s'); A=$(bun argv.ts claude launch "$IN")
    else IN=$(base | jq -c --arg p "$P" '.prompt=$p'); A=$(bun argv.ts agy launch "$IN" | extra); fi
  else
    A=$(bun argv.ts $AG resume "$(base)" "$REF" "$P" | extra)
  fi
  bun run.ts $L $R "$A" 300 >/dev/null
  if [[ $AG == claude ]]; then
    jq -r 'select(.type=="result") | .result // ""' $SP/runs/$L.stdout > $SP/runs/$L.final.txt
    jq -c 'select(.type=="result") | .structured_output // empty' $SP/runs/$L.stdout > $SP/runs/$L.structured.json
  else
    [[ $n == 1 ]] && REF=$(jq -r 'select(.event=="init").conversation_id' $SP/runs/$L.stdout)
    jq -r 'select(.event=="result") | .result.response // ""' $SP/runs/$L.stdout > $SP/runs/$L.final.txt
    jq -c 'select(.event=="result") | .result.structured_output // .result.structured_response // empty' $SP/runs/$L.stdout > $SP/runs/$L.structured.json
  fi
  V=$(bun oq12.ts validate $SP/runs/$L.final.txt)
  VS='null'; [[ -s $SP/runs/$L.structured.json ]] && VS=$(bun oq12.ts validate $SP/runs/$L.structured.json)
  echo "{\"turn\":\"$L\",\"exit\":$(jq .exit $SP/runs/$L.exit.json),\"final\":$V,\"structured\":$VS}" | tee -a $SP/runs/oq12-results.jsonl
done
