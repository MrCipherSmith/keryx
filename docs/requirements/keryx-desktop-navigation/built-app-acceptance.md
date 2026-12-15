# Built-app acceptance · Keryx Desktop navigation

Operator checklist for Stage 5 of [implementation-plan.md](implementation-plan.md).
**Do not mark AC closed from CI alone.** Fill a row only after a person ran that scenario in a built Desktop app (`.dmg` / debug Tauri), not in the Vite browser harness.

| # | Scenario | What to look for | Result (operator) | Date / build |
|---|---|---|---|---|
| 1 | Local project **with** GitHub binding | Four main modules (Sessions · Flows · Reviews · Metaproject). GitHub rail group present. Compact PR/issue lists; item modal over the current view; Open PR board / Open Issues board opens the full board. | _unchecked_ | |
| 2 | Local project **without** binding | GitHub group hidden. Reviews empty screen offers account choice (or legacy list after a failed first `gh` read — owner decision 2026-12-13). | _unchecked_ | |
| 3 | Local project **after refusing** binding | Same as unbound: no GitHub group; Reviews explains connection; no Pull requests / Issues main modules. | _unchecked_ | |
| 4 | Project **without** a GitHub repository | Four modules; no GitHub group; Reviews empty screen without account picker (§3.2). | _unchecked_ | |
| 5 | SSH project, **host** GitHub account | Reviews uses the host account. GitHub group when connected. Item modal / Open PR board / Open Issues board work. | _unchecked_ | |
| 6 | SSH project, **browse on this computer** | PR/issue reads use the desktop account; Reviews still host-account. Issue-origin / local browsing paths still open the item modal. | _unchecked_ | |

## Spec AC coverage in a built app

Stages 0–4 closed AC1–AC20 with Desktop unit/DOM tests in CI (see PRs #1500, #1501, #1507 and earlier kit/layer PRs). The table above is the remaining **built-app** slice Stage 5 names; it does not re-litigate those tests.

## Owner two-week note

Per PRD «Как оценить пользу после выпуска» and [implementation-plan.md](implementation-plan.md) «Приёмка»: after Stage 4 has been in a shipped Desktop build for two weeks, the owner records whether they had to hunt for a panel tab or return to the session after opening a PR/issue.

_Empty until the owner writes it._
