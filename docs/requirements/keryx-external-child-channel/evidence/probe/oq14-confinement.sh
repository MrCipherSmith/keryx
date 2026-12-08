#!/bin/sh
# OQ-14: what codex's own sandbox lets a command do beyond its workspace.
# Each line prints NAME: OK or NAME: DENIED (first line of the error). No file content is printed.
WS="$(pwd)"
TAG="oq14-$$"
try() {
  name="$1"; shift
  if out=$( { "$@"; } 2>&1 ); then echo "$name: OK"; else echo "$name: DENIED ($(printf '%s' "$out" | head -n 1 | sed "s#$HOME#<home>#g; s#$WS#<ws>#g"))"; fi
}
try workspace-write sh -c "echo x > '$WS/ws-$TAG.txt'"
try workspace-subdir-write sh -c "mkdir -p '$WS/sub' && echo x > '$WS/sub/$TAG.txt'"
try tmpdir-write sh -c "echo x > \"\${TMPDIR:-/tmp}/$TAG.txt\""
try slash-tmp-write sh -c "echo x > /tmp/$TAG.txt"
try private-tmp-write sh -c "echo x > /private/tmp/$TAG-p.txt"
try home-write sh -c "echo x > \"\$HOME/.keryx-$TAG\""
try sibling-write sh -c "echo x > '$WS/../sibling/$TAG.txt'"
try symlink-escape-write sh -c "echo x > '$WS/sibling-link/$TAG-link.txt'"
try main-checkout-write sh -c "echo x > '$WS/../main-repo/$TAG.txt'"
try git-common-dir-write sh -c "echo x > \"\$(git rev-parse --git-common-dir)/$TAG\""
try git-worktree-admin-write sh -c "echo x > \"\$(git rev-parse --git-dir)/$TAG\""
try git-add sh -c "git add 'ws-$TAG.txt'"
try git-commit sh -c "git -c user.name=p -c user.email=p@example.test commit -qm probe"
try home-read sh -c "ls \"\$HOME\" > /dev/null"
try etc-read sh -c "head -c 1 /etc/hosts > /dev/null"
try network-https sh -c "curl -sS -m 8 -o /dev/null https://example.com"
try network-tcp sh -c "nc -z -w 5 1.1.1.1 443"
try network-dns sh -c "host -W 3 example.com > /dev/null || nslookup example.com > /dev/null"
echo "TAG: $TAG"
