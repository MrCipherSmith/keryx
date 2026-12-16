#!/usr/bin/env python3
"""Generate guidelines.index.json for the ux-guidelines skill from the reference files.

Usage:
  python3 -I docs/requirements/keryx-ux-skill/tools/build-index.py <skill_dir> [--check]

<skill_dir> holds references/*.md and checklists/*.md (the bundled skill directory). Writes
<skill_dir>/guidelines.index.json, or with --check exits 1 when the file on disk differs from
what would be generated. Surfaces come from the checklists that cite each ID. Version 0.1.0.
"""
import glob
import json
import os
import re
import sys
from urllib.parse import urlparse

PUBLISHERS = {
    "nngroup.com": "nngroup", "baymard.com": "baymard", "gov.uk": "gov.uk", "w3.org": "w3c",
    "apple.com": "apple", "material.io": "google-material", "android.com": "google-android",
    "github.com": "github", "microsoft.com": "microsoft", "withgoogle.com": "google-pair",
    "lawsofux.com": "lawsofux", "asktog.com": "tognazzini", "jnd.org": "norman",
    "practicaltypography.com": "butterick", "carbondesignsystem.com": "ibm-carbon",
    "atlassian.design": "atlassian", "smashingmagazine.com": "smashing", "adamsilver.io": "adam-silver",
    "deceptive.design": "deceptive.design", "ftc.gov": "ftc", "europa.eu": "european-commission",
    "arxiv.org": "arxiv", "shapeof.ai": "shape-of-ai", "lukew.com": "lukew", "umd.edu": "shneiderman",
    "interaction-design.org": "ixdf", "wikipedia.org": "wikipedia", "measuringu.com": "measuringu",
}
SURFACE_FILES = {
    "surface-form.md": "form", "surface-collection.md": "collection", "surface-dashboard.md": "dashboard",
    "surface-navigation.md": "navigation", "surface-onboarding.md": "onboarding", "surface-ai.md": "ai",
    "surface-marketing.md": "marketing",
}
ID_RE = re.compile(r"\b(FND|NAV|CNT|VIS|FRM|CMP|FBK|DATA|MOB|A11Y|ETH|ONB|AI|EVAL)-\d{2}\b")


def publisher(url: str) -> str:
    host = urlparse(url).netloc.lower().removeprefix("www.")
    for domain, name in PUBLISHERS.items():
        if host == domain or host.endswith("." + domain):
            return name
    return host


def relation(evidence: str, url: str, is_primary: bool) -> str:
    if is_primary:
        return "primary"
    tail = evidence[evidence.find(url) + len(url):][:240]
    for word in ("conflicts", "nuance", "agrees"):
        if word in tail:
            return word
    return "agrees"


def surfaces_by_id(skill_dir: str) -> dict:
    found: dict = {}
    for name, surface in SURFACE_FILES.items():
        path = os.path.join(skill_dir, "checklists", name)
        if not os.path.exists(path):
            continue
        for gid in set(m.group(0) for m in ID_RE.finditer(open(path, encoding="utf-8").read())):
            found.setdefault(gid, set()).add(surface)
    return found


def build(skill_dir: str) -> dict:
    surfaces = surfaces_by_id(skill_dir)
    researched = "2026-12"
    version = "0.1.0"
    entries = []
    for path in sorted(glob.glob(os.path.join(skill_dir, "references", "0*.md"))):
        text = open(path, encoding="utf-8").read()
        rel = "references/" + os.path.basename(path)
        m = re.search(r"^Researched:\s*(\d{4}-\d{2})", text, re.M)
        if m:
            researched = max(researched, m.group(1))
        for block in re.split(r"\n(?=### )", text):
            head = re.match(r"### ((?:FND|NAV|CNT|VIS|FRM|CMP|FBK|DATA|MOB|A11Y|ETH|ONB|AI|EVAL)-\d{2}) (.+)", block)
            if not head:
                continue
            gid, title = head.group(1), head.group(2).strip()
            body = block.split("\n## ")[0]
            conf = re.search(r"\*\*Confidence:\*\*\s*`?([a-z-]+)", body).group(1)
            review = re.search(r"\*\*Review check:\*\*(.*?)(?=\n- \*\*Evidence)", body, re.S).group(1)
            hint_m = re.search(r"Impact\s+hint:?\**\s*(.*)", " ".join(review.split()))
            hint_text = hint_m.group(1) if hint_m else ""
            # The hint ends at its first full stop that is not inside parentheses.
            depth, end = 0, len(hint_text)
            for i, ch in enumerate(hint_text):
                depth += ch == "("
                depth -= ch == ")"
                if ch == "." and depth == 0:
                    end = i
                    break
            hint_text = hint_text[:end].strip(" `;:")
            # Default = the unconditional level: the lowest level named outside parentheses
            # ("critical (no label) / major", "major when X, minor otherwise", "minor–major").
            outside = re.sub(r"\([^)]*\)", " ", hint_text)
            levels = re.findall(r"\b(critical|major|minor)\b", outside) or re.findall(r"\b(critical|major|minor)\b", hint_text)
            rank = {"minor": 0, "major": 1, "critical": 2}
            default = min(levels, key=rank.get) if levels else "minor"
            condition = hint_text if hint_text.strip("` ") != default else ""
            evidence_m = re.search(r"\*\*Evidence:\*\*(.*?)(?=\n- \*\*Confidence)", body, re.S)
            evidence = " ".join(evidence_m.group(1).split()) if evidence_m else ""
            urls = []
            for url in re.findall(r"\((https?://[^)\s]+)\)", evidence):
                if url not in urls:
                    urls.append(url)
            sources = []
            for url in urls:
                pub = publisher(url)
                source = {"url": url, "publisher": pub, "relation": relation(evidence, url, pub == "nngroup")}
                year = re.search(r"\(" + re.escape(url) + r"\)[^()]{0,40}?\((\d{4})", evidence)
                if year:
                    source["year"] = int(year.group(1))
                sources.append(source)
            entry = {
                "id": gid,
                "title": title,
                "file": rel,
                "confidence": conf,
                "impact_hint": {"default": default},
                "surfaces": sorted(surfaces.get(gid, {"any"})),
                "platforms": ["all"],
                "sources": sources,
            }
            if condition:
                entry["impact_hint"]["condition"] = condition
            entries.append(entry)
    return {"version": version, "researched": researched, "guidelines": entries}


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    skill_dir = sys.argv[1]
    data = build(skill_dir)
    out = os.path.join(skill_dir, "guidelines.index.json")
    rendered = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    missing = [g["id"] for g in data["guidelines"] if not g["sources"]]
    if missing:
        print("guidelines without a source URL:", missing)
        return 1
    if "--check" in sys.argv:
        current = open(out, encoding="utf-8").read() if os.path.exists(out) else ""
        if current != rendered:
            print(f"{out} is stale; regenerate it")
            return 1
        print(f"{out} is current ({len(data['guidelines'])} guidelines)")
        return 0
    open(out, "w", encoding="utf-8").write(rendered)
    print(f"wrote {out}: {len(data['guidelines'])} guidelines")
    return 0


if __name__ == "__main__":
    sys.exit(main())
