# Keryx Flow: закрытие оператором и локальные пакеты
Version: 1.5.0

Статус: **implemented in flow 565 (PR pending)**.

Цель: дать оператору честный способ закрыть flow, который нельзя довести до `done` штатно, и сделать flow пригодным для проектов, куда `.metaproject/` не коммитится.

## Документы

- [PRD](prd.md) — проблема, пользователи, R1–R6, критерии успеха.
- [Спецификация](specification.md) — конфиг, статус `closed`, CLI и карточка, контракты данных, AC1–AC6 (своя нумерация; соответствие критериям flow AC1–AC9 — в разделе «Acceptance criteria» спецификации).
- [План реализации](implementation-plan.md) — задачи T1–T8, зависимости и доказательства.

## Область

Включено:
- режим проекта `flow.package_storage: "local"`, при котором гейт `folder-committed` не применяется;
- команда `keryx flow close` и терминальный статус `closed`, отличный от `done`;
- команда `keryx flow reopen` для ошибочного закрытия;
- отображение `closed` в CLI, governance, TUI и Desktop (Rust и TS; в Desktop только чтение);
- карточки `flow_close`/`flow_reopen` и запреты для unattended- и агентских запусков;
- правила для агента в `flow-orchestrator`.

Не входит (non-goals):
- ослабление гейтов `done`: набор снимаемых через `--accept-gate` гейтов не меняется, `done` по-прежнему значит «все обязательные гейты пройдены»;
- автоматическое закрытие или блокировка flow по состоянию PR/issue (отдельная задача, см. PRD «Риски»);
- запись во внешний трекер, git-коммиты или push при закрытии;
- миграция существующих пакетов на диске.

## Связи

- Код: `src/flow/{machine,service,types,schema,completion-exceptions,folder-committed,confirm-token}.ts`, `src/commands/{flow,flow-completion-confirm,operator-confirm-flow-exceptions}.ts`.
- Скиллы: `src/gdskills/bundled/skills/orchestration/flow-orchestrator/completion-exceptions.md`, `.metaproject/skills/flow/complete.md` (шаблон в `src/flow/templates.ts`).
- Подтверждение: `src/commands/review-operator.ts` (вопрос хоста), `src/commands/operator-confirm-tools.ts`, `src/trigger/unattended.ts`, `src/lib/command-risk.ts`.
- Потребители статуса: `apps/desktop/src-tauri/src/flows/{parse,actions}.rs`, `apps/desktop/src/flows/`, `src/tui/governance-*.ts`, `src/hub/contracts.ts`, `src/integrations/issues-contract.ts`, `src/harness/tool/metaproject-*.ts`.
- [Roadmap](../roadmap.md).
