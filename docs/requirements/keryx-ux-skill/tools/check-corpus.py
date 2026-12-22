#!/usr/bin/env python3
"""Structural check of the UX guidelines corpus (docs/requirements/keryx-ux-skill/references).

Usage: python3 -I docs/requirements/keryx-ux-skill/tools/check-corpus.py [package_dir]
Exit 0 when every guideline has the record fields of specification §3, IDs are unique,
each guideline cites nngroup.com (or is marked nngroup-absent in its Confidence line) and
carries an impact hint, and every consensus guideline cites a non-NN/g URL; exit 1 otherwise. Version 0.1.0.
"""
import collections
import glob
import os
import re
import sys

PREFIXES = {"FND", "NAV", "CNT", "VIS", "FRM", "CMP", "FBK", "DATA", "MOB", "A11Y", "ETH", "ONB", "AI", "EVAL"}
FIELDS = ["**Rule:**", "**Why:**", "**Build:**", "**Review check:**", "**Evidence:**", "**Confidence:**"]
CONFIDENCE = {"consensus", "nngroup-only", "contested", "no-nngroup"}


def main() -> int:
    root = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), "..")
    files = sorted(glob.glob(os.path.join(root, "references", "0*.md")))
    if len(files) != 6:
        print(f"expected 6 reference files, found {len(files)}")
        return 1
    ids = collections.Counter()
    confidence = collections.Counter()
    problems = []
    for path in files:
        text = open(path, encoding="utf-8").read()
        lines = text.split("\n")
        name = os.path.basename(path)
        if len(lines) < 2 or not lines[1].startswith("Version:"):
            problems.append(f"{name}: no Version line directly under the H1")
        count = 0
        for block in re.split(r"\n(?=### )", text):
            match = re.match(r"### ([A-Z0-9]+)-(\d{2}) ", block)
            if not match:
                continue
            count += 1
            prefix, gid = match.group(1), f"{match.group(1)}-{match.group(2)}"
            ids[gid] += 1
            body = block.split("\n## ")[0]
            if prefix not in PREFIXES:
                problems.append(f"{gid}: unknown prefix")
            for field in FIELDS:
                if field not in body:
                    problems.append(f"{gid}: missing {field}")
            conf = re.search(r"\*\*Confidence:\*\*\s*`?([a-z-]+)", body)
            value = conf.group(1) if conf else "NONE"
            confidence[value] += 1
            if value not in CONFIDENCE:
                problems.append(f"{gid}: confidence '{value}' not in {sorted(CONFIDENCE)}")
            if "nngroup.com" not in body and value != "no-nngroup":
                problems.append(f"{gid}: no nngroup.com URL and not marked no-nngroup")
            if value == "consensus" and not re.search(r"https?://(?!(www\.)?nngroup\.com)", body):
                problems.append(f"{gid}: consensus without a non-NN/g URL")
            if not re.search(r"Impact\s+hint:?\**\s*`?(critical|major|minor)", body):
                problems.append(f"{gid}: no impact hint")
        print(f"{name}: {count} guidelines, {len(lines)} lines")
    dupes = sorted(k for k, v in ids.items() if v > 1)
    if dupes:
        problems.append(f"duplicate IDs: {dupes}")
    print(f"total: {sum(ids.values())} guidelines; confidence: {dict(confidence)}")
    for problem in problems:
        print("FAIL", problem)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
