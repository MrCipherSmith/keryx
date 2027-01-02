#!/bin/bash
# bash setup.sh <new project folder>: downloads the public test suites and makes the project. Needs KERYX (a keryx checkout), bun and git.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd -P); dl=$here/downloads; mkdir -p "$dl/ref"
get() { curl -fsSL --retry 3 -o "$1" "$2"; }
get "$dl/spec.json" https://spec.commonmark.org/0.31.2/spec.json
get "$dl/gfm.txt" https://raw.githubusercontent.com/github/cmark-gfm/master/test/spec.txt
echo '{"private":true}' > "$dl/ref/package.json"
(cd "$dl/ref" && bun add --ignore-scripts markdown-it@14 > /dev/null)
bun "$here/make.ts" "$dl" "$1"
