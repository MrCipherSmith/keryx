# План реализации — Keryx Flow: закрытие оператором и локальные пакеты
Version: 1.2.0

Статус: implemented in flow 565 (PR pending). Задачи этого Flow. По правилам репозитория полные наборы тестов прогоняет CI, локально запускаются только перечисленные файлы. Rust-часть Desktop проверяется только в CI, потому что локального тулчейна нет.

Колонка AC ссылается на нумерацию спецификации. Нумерация AC1–AC6 здесь своя и не совпадает с замороженными критериями flow 565 (AC1–AC9). Соответствие: AC1→AC1, AC2→AC2, AC3→AC3, AC4→AC4, AC5→AC5 и AC6 (Rust-часть Desktop), AC6→AC7 и AC8 (прогон агента); AC9 (CHANGELOG и руководство) здесь отдельного номера не имеет.

## Порядок

Работа делится на две независимые части, их можно вести параллельно: локальный режим (T1–T2) и закрытие (T3–T7). T8 выполняется последней.

| ID | Kind | After | Результат | AC |
|----|------|-------|-----------|----|
| T1 | test | — | `src/flow/package-storage.test.ts`: фикстуры git-репозитория с `.metaproject/` в `.gitignore`, режимы `local`/`committed`, пакеты с `folderCommitted` `true`/`false`/без поля. До T2 тесты падают | AC1, AC2 |
| T2 | implement | T1 | `src/flow/package-storage.ts` (`readPackageStorage`, `isFlowFolderIgnored` через `git check-ignore -q`). `flow init` пишет `false` и строку в журнал. Новый порядок исходов в `folderCommittedGate`, `completionFixHint`. `storage: local` в `flow status`. `untracked` подавлен в `check` и в `src/commands/flow.ts:582` | AC1, AC2 |
| T3 | test | — | `src/flow/close.test.ts`, `src/flow/close-confirm.test.ts`, дополнения в `machine.test.ts`: переходы, `block` на `closed`, снимок гейтов и `transition`, побайтная неизменность при отказах, reopen с `previousStatus`, отказы подтверждения. До T4 тесты падают | AC3, AC4, AC5 |
| T4 | implement | T3 | `closed` в `types.ts`, `schema.ts`, `machine.ts` (включая исключение для `blocked` в `canTransition`/`assertTransition`). `FlowClosure`. `service.close()`/`service.reopen()` под файловой блокировкой, без `transition()`. История и журнал | AC3, AC5 |
| T5 | implement | T4 | CLI `flow close`/`flow reopen`. Общий `confirmOperatorAction` вынести из `flow-completion-confirm.ts` и `completionHostAnswer` (`review-operator.ts`). Карточки `flow_close`/`flow_reopen` и их регистрация в `operatorConfirmSpecs`. Дополнить `OPERATOR_CONFIRM_TOOL_NAMES`, `FORBIDDEN_FLOW_VERBS`, `touchesFlowConfirm` | AC4 |
| T6 | implement | T4 | Потребители статуса из таблицы «Интеграции»: list/status/json, governance, TUI, hub/issues-контракты, metaproject-инструменты. Desktop Rust: поля `closure_*` в `parse.rs`, запрет действий для `closed` в `actions.rs`. Desktop TS: модель и UI только для чтения | AC5 |
| T7 | docs | T2, T5 | `completion-exceptions.md`, шаблон `flow/complete` в `src/flow/templates.ts`, `.metaproject/modules/tasks.md`, руководство по flow, тест формулировок, строка в `CHANGELOG.md [Unreleased]` с поведением старых бинарников | AC6 |
| T8 | verify | T2, T5, T6, T7 | Зелёный CI (корень, Desktop TS, Rust). Сценарии 042 и 045 из PRD на фикстурах. Оценка AC6 человеком. Независимое ревью PR | AC1–AC6 |

## Доказательства для Flow

- AC1–AC5: зелёные запуски файлов из `Verification` на одном HEAD и ссылка на CI.
- AC3, AC4: дополнительно для каждого отказа sha256 `flow.json` и `acceptance-criteria.md` до и после.
- AC6: diff скиллов и короткий протокол двух прогонов агента — что агент предложил в сценариях 042 и 045.

## Риски выполнения

- T5 меняет общий путь подтверждения исключений. Регрессию ловит существующий `src/commands/flow-completion-confirm.test.ts` и `src/commands/flow-completion-question.test.ts`, и он должен остаться зелёным без правок.
- T6 затрагивает Rust-часть Desktop, а её можно проверить только в CI. Ошибки сериализации всплывут не раньше push.
