#!/bin/zsh
# OQ-12 for codex over `codex app-server`: three turns in one thread. Usage: oq12-codex.sh <cli|prompt>
set -u
SP=<scratch>
MODE=$1; R=$SP/oq12-codex-$MODE; K=$SP/oq12; L=oq12-codex-$MODE; cd $SP/probe
SCHEMA=-; [[ $MODE == cli ]] && SCHEMA=$K/report-strict.json
timeout 1200 bun codex-app.ts $L $R $R new - $SCHEMA "$(cat $K/prompt-1.txt)" "$(cat $K/prompt-2.txt)" "$(cat $K/prompt-3.txt)" > /dev/null
n=0
for T in $(jq -r 'select(.msg.method=="turn/completed") | .msg.params.turn.id' $SP/runs/$L.wire.jsonl); do
  n=$((n+1))
  jq -r --arg t $T 'select(.msg.method=="item/completed" and .msg.params.turnId==$t and .msg.params.item.type=="agentMessage" and .msg.params.item.phase=="final_answer") | .msg.params.item.text' $SP/runs/$L.wire.jsonl > $SP/runs/$L-t$n.final.txt
  V=$(bun oq12.ts validate $SP/runs/$L-t$n.final.txt)
  echo "{\"turn\":\"$L-t$n\",\"final\":$V}" | tee -a $SP/runs/oq12-results.jsonl
done
