#!/bin/bash
# End-to-end run of `keryx skills overlay` on a throwaway project.
W=.
T=$(mktemp -d <tmp>/e2e.XXXX)
export GIT_TEMPLATE_DIR=
k() { bun "$W/src/cli.ts" "$@"; }
commit() { git add -A . && git -c core.hooksPath=/dev/null -c user.name=t -c user.email=t@acme.test commit -qm "$1"; }

O=$T/ov; S=$O/project-skills/review
mkdir -p "$T/app" "$S/review-acme" "$S/review-house" "$O/rules/project"
printf -- '---\nname: review-acme\ndescription: Use when reviewing acme code.\nmetadata:\n  category: review\n  paths:\n    - "src/**"\n---\n\n# Acme review\n\nCheck names.\n' > "$S/review-acme/SKILL.md"
printf -- '---\nname: review-house\ndescription: Use when reviewing house code.\n---\n\n# House review\n\nCheck layout.\n' > "$S/review-house/SKILL.md"
printf '{"a":1}\n' > "$S/review-acme/schema.json"
printf '# Acme rule\n\nUse short names.\n' > "$O/rules/project/acme.md"
cd "$O" && git init -q && commit one
cd "$T/app" && git init -q && mkdir .metaproject && printf '{}\n' > .metaproject/metaproject.json
P=.metaproject/project-skills/review

echo "## install"; k skills overlay install --from "file://$O"; echo "exit=$?"
echo "## again"; k skills overlay install --from "file://$O"; echo "exit=$?"
echo "## reviewers"; k review reviewers | tail -14
printf '\nLocal line.\n' >> $P/review-acme/SKILL.md
k skills verify review/review-house > /dev/null 2>&1; echo "verify=$?"
printf '\nMore from the team.\n' >> "$S/review-acme/SKILL.md"
printf '\nMore from the team.\n' >> "$S/review-house/SKILL.md"
rm "$O/rules/project/acme.md"
(cd "$O" && commit two)
echo "## dry"; k skills overlay update --dry-run; echo "exit=$?"
echo "## update"; k skills overlay update; echo "exit=$?"
tail -2 $P/review-acme/SKILL.md; ls .metaproject/rules/project 2>&1
echo "## json"; k review reviewers --json | python3 -c "
import json,sys
for r in json.load(sys.stdin)['project']: print(r['name'],r['copyState'],r['accepted'],r['drift'],r.get('origin','')[-60:])"
echo "## force"; k skills overlay update --force; echo "exit=$?"
echo "## bad"; k skills overlay install --from https://u:sekret@example.test/x.git; echo "exit=$?"
echo "$T"
