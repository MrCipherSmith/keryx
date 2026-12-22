import sys

root = sys.argv[1]
prd = open(root + "/docs/requirements/keryx-operator-assistant/prd.md").read()
spec = open(root + "/docs/requirements/keryx-operator-assistant/specification.md").read()
cli = open(root + "/docs/docs/cli-reference.md").read()
tools = open(root + "/src/acp/assistant-tools.ts").read()
r21 = [l for l in prd.splitlines() if "R21" in l]
checks = {
    "F-005: PRD and spec describe cancelled and the -32000 unknown-outcome answer; spec no longer says 'The client answers'":
        all(w in prd + spec for w in ["cancelled", "-32000"]) and "The client answers" not in spec,
    "F-010: spec/PRD/cli-reference carry cancelled, -32000, 45 s and 120 s; the tools note no longer says 'queued behind the running turn'":
        all(w in spec + prd + cli for w in ["cancelled", "-32000", "120 s", "45 s"]) and "queued behind the running turn" not in tools,
    "F-031: a PRD R21 line lists invalid, path-missing, open-failed, queue-full, not-ready, cancelled, closed, timeout and -32000":
        any(all(w in l for w in ["invalid", "path-missing", "open-failed", "queue-full", "not-ready", "cancelled", "closed", "timeout", "-32000"]) for l in r21),
}
ok = True
for name, passed in checks.items():
    print(("PASS " if passed else "FAIL ") + name)
    ok &= passed
sys.exit(0 if ok else 1)
