# Спецификация — Keryx Flow: закрытие оператором и локальные пакеты
Version: 1.5.0

Статус: implemented in flow 565 (PR pending). Раздел «Исходные данные» описывает код до flow 565, остальное — реализованное в нём поведение.

## Исходные данные

- Статусы: `initializing | ready | in-progress | implemented | completing | done | blocked` (`src/flow/types.ts:12`).
  - Переходы задаёт `TRANSITIONS` (`src/flow/machine.ts:5`).
  - `canTransition` и `assertTransition` обрабатывают `blocked` отдельно: он разрешён из любого статуса, кроме `done` и `blocked` (`src/flow/machine.ts:16`, `:27`).
  - `unblock` возвращает `previousStatus` (`src/flow/service.ts:1850`).
- Гейты завершения: `acceptance-criteria`, `pull-request`, `main-merge`, `tasks`, `health`, `security`, `review`, `base-branch`, `owner`, `folder-committed`, `confirmation` (`src/flow/types.ts:402`). Допустимость статуса проверяется не гейтом, а `transition` внутри `checkComplete`: из `blocked`, `ready` и так далее завершать нельзя (`src/flow/service.ts:1481`).
- `flow init` записывает в пакет `gates: { tasks, review, owner, folderCommitted: true }` и, если нужно, `confirmation` (`src/flow/service.ts:834`). Эти флаги потом не меняются.
- `folderCommittedGate` (`src/flow/service.ts:2381`) отвечает так:
  - `skipped`, если флаг не задан или проект не в git;
  - `fail`, если `flow.json` нет в `HEAD` (`src/flow/folder-committed.ts`);
  - иначе `pass`.
  Игнорирование файла git не учитывается.
- `flow check` выдаёт предупреждение `untracked` для каждой папки, которой нет в `HEAD` (`src/flow/service.ts:1984`). `src/commands/flow.ts:582` использует это предупреждение.
- Снимаемые гейты: `ACCEPTABLE` (`src/flow/completion-exceptions.ts:14`) плюс отдельные условия `review:<id>`. Исключение подтверждают тремя способами:
  - в терминале через `/dev/tty`, ответ `yes`, `y` или `да` (`src/commands/flow-completion-confirm.ts:38`);
  - вопросом хоста `--answered-by`, `--question-text`, `--answer-text` с проверкой дословного текста вопроса. Результат: `confirmedVia: "host-question"` и запись `hostQuestion` (`src/commands/review-operator.ts:542`);
  - карточкой `flow_complete_exceptions` (`src/commands/operator-confirm-flow-exceptions.ts`), которая зарегистрирована в `operatorConfirmSpecs` (`src/commands/operator-confirm-tools.ts:255`).
- Подтверждение отклоняется при `KERYX_TOOL_CALL=1`, `KERYX_UNATTENDED=1`, в autonomous-окружении, в unattended-профиле и без TTY.
- Запреты для unattended-запусков: `OPERATOR_CONFIRM_TOOL_NAMES` и `FORBIDDEN_FLOW_VERBS` (`src/trigger/unattended.ts:65`, `:93`). Для approval floor есть регулярное выражение `touchesFlowConfirm` (`src/lib/command-risk.ts:766`).
- Desktop:
  - карточки flow строит Rust: `apps/desktop/src-tauri/src/flows/parse.rs` берёт фиксированный набор полей;
  - действия собираются в `build_argv` (`apps/desktop/src-tauri/src/flows/actions.rs:99`);
  - TypeScript-модель сравнивает статусы как строки (`apps/desktop/src/flows/model.ts:28`, `:61`);
  - корневой `tsc` Desktop не проверяет (`tsconfig.json`).
- Конфиг flow для проекта: `.metaproject/tasks.config.json` (`src/flow/review-gate.ts:95`), секция `completion` (`src/flow/confirm-token.ts:279`).

## Идентичность

Модуль `flow` (Task Manager). Изменение расширяет состояние пакета, конфиг проекта, CLI `keryx flow`, набор operator-confirm карточек и отображение в Desktop. Новых хранилищ нет.

## Конфиг

`.metaproject/tasks.config.json`:

```json
{ "flow": { "package_storage": "committed" } }
```

- `package_storage` принимает `"committed"` (по умолчанию: поля нет, файла нет или значение другое) или `"local"`. Читает одна функция `readPackageStorage(cwd)` в `src/flow/package-storage.ts`; при ошибке чтения она возвращает `"committed"`.
- Если `.metaproject/` в git-ignore, файл конфига тоже локален для клона: так задумано. Значение задаёт оператор; агенту менять его запрещено (AC6).
- Режим виден всегда, поэтому незаметно его не включить:
  - `flow status` показывает строку `storage: local`;
  - `flow init` пишет в журнал `package storage: local`;
  - governance показывает число flow, у которых гейт пропущен из-за режима.

## Хранение: изменения `flow.json`

### Гейт `folder-committed`

- `flow init` в режиме `local` записывает `gates.folderCommitted: false`, в режиме `committed` — `true`, как сейчас. `false` означает «пакет создан локальным», отсутствие поля — «пакет старше гейта».
- Порядок проверок `folderCommittedGate`:
  1. флага нет → `skipped`, как сейчас;
  2. флаг `false` → `skipped`, detail: `flow packages are local in this project (tasks.config.json flow.package_storage: local)`;
  3. проект не в git → `skipped`, как сейчас;
  4. `flow.json` в `HEAD` → `pass`;
  5. режим `local` и `git check-ignore -q .metaproject/flows/<dir>/flow.json` возвращает 0 → `skipped`, detail из п. 2 с добавкой `(package created before local mode)`;
  6. папка игнорируется, режим не `local` → `fail`, detail: `<dir> is ignored by git, so it cannot be committed. Either set flow.package_storage to "local" in .metaproject/tasks.config.json, or close the flow with keryx flow close`;
  7. иначе → `fail` с нынешним текстом.
- `completionFixHint` (`src/flow/service.ts:291`) для п. 6 показывает путь к `tasks.config.json` с JSON-фрагментом и команду `keryx flow close <id> --kind … --reason …`. Команду `git add` не предлагает.
- В режиме `local` `flow check` не выдаёт `untracked`, а `src/commands/flow.ts:582` не помечает папки как незакоммиченные.

### Статус `closed` и запись закрытия

- `FlowStatus` получает значение `closed`, `TRANSITIONS.closed = []`.
- В `canTransition` и `assertTransition` переход в `blocked` запрещается и из `closed`: условие становится `from !== "done" && from !== "blocked" && from !== "closed"`.
- Ни один список `TRANSITIONS` не содержит `closed`. Поэтому `canTransition(x, "closed")` всегда возвращает `false`, а общий `transition()` не может перевести flow в `closed`. `close()` и `reopen()` меняют статус напрямую, без `transition()`, как это делает `unblock`, и сами проверяют свои предусловия.

```ts
type FlowClosure = {
  kind: "landed" | "abandoned" | "superseded";
  reason: string;                 // одна строка, непустая, без управляющих символов
  closedAt: string;               // ISO
  closedBy: Identity;             // тот же резолвер личности, что у подписей
  confirmedVia: "terminal" | "host-question" | "shell-card" | "desktop-card";
  operatorWords: string;          // ответ оператора дословно
  hostQuestion?: HostQuestion;    // только при confirmedVia "host-question"
  reopenHostQuestion?: HostQuestion; // только в closureHistory: вопрос хоста, ответом на который flow переоткрыли
  fromStatus: FlowStatus;         // статус до закрытия, в том числе blocked
  fromPreviousStatus?: FlowStatus;// flow.previousStatus, если fromStatus === "blocked"
  head: string | null;            // HEAD рабочего дерева на момент закрытия
  pr?: { url: string; state: "merged" | "open" | "closed" | "unverified" };
  supersededBy?: string;          // id flow или URL, только для kind superseded
  gates: GateOutcome[];           // полный снимок check-complete
  transition: { allowed: boolean; detail: string }; // снимок допустимости complete
};
```

- `FlowState.closure?: FlowClosure` хранит текущее закрытие. `FlowState.closureHistory?: FlowClosure[]` хранит закрытия, отменённые через `reopen`.
- При закрытии из `blocked` поле `flow.previousStatus` переносится в `closure.fromPreviousStatus` и удаляется с верхнего уровня: Desktop его читает.
- `src/flow/schema.ts` получает `closed` в `FLOW_STATUSES` и оба поля. `schemaVersion` не меняется, потому что поля необязательные.
- В `history` пишется событие `closed` или `reopened`. В `journal.md` попадают вид, причина, канал и список непройденных гейтов.
- Подпись `complete` не создаётся. Подтверждения AC, задачи, `acceptance-criteria.md` и его контрольная сумма не меняются.

## CLI и инструменты

### `keryx flow close`

```
keryx flow close <id> --kind <landed|abandoned|superseded> --reason "<why>"
                 [--pr <url>] [--superseded-by <flow-id|url>] [--signed-by "<name>"]
                 [--answered-by <host:ref> --question-text "<q>" --answer-text "<a>"]
```

Отказы проверяются по порядку, и при любом из них ничего не пишется:

1. Неверные аргументы:
   - нет `--kind` или `--reason`;
   - причина, `--superseded-by` или `--signed-by` пусты, занимают больше одной строки или содержат скрытые символы;
   - `--superseded-by` указан без `--kind superseded` или наоборот.
2. Статус flow `done` или `closed`.
3. Flow можно завершить штатно: `transition.allowed` истинно, и все гейты в состоянии `pass` или `skipped`. Ответ: `flow <id> passes its gates; run keryx flow complete <id>`. Если `transition.allowed` ложно, например flow в `blocked`, этот отказ не срабатывает, даже когда все гейты проходят. Если не хватает только токена гейта `confirmation`, flow тоже завершается штатно: отказ указывает на `keryx flow confirm <id>` и `keryx flow complete <id> --confirm-token <token>`.
4. Нет подтверждения оператора (см. ниже).

Последовательность:

1. Под файловой блокировкой flow выполнить `checkComplete` только на чтение.
2. Если задан `--pr`, прочитать состояние PR через трекер. Если трекер недоступен, записать `unverified`. Это не отказ.
3. Показать оператору вопрос и после ответа `yes`, `y` или `да` записать `closure`, `status = "closed"`, историю и журнал.

Git, трекер и issue не меняются.

Вопрос один и тот же для терминала, хоста и карточки. Он называет только имена непройденных гейтов, чтобы его можно было прочитать. Канал хоста требует дословного совпадения текста. Предложение `Superseded by` есть только при `--kind superseded`, `Signed by` — только при `--signed-by`, поэтому «да» относится и к имени, которое попадёт в запись:

```
Close flow <id> as <kind> without completing it? Failing gates: <name, name, …>. Reason: <reason>. Superseded by: <flow-id|url>. Signed by: <name>. Context: {"head":…,"pr":…,"gates":"<digest>"}
```

- `<digest>` — первые 12 шестнадцатеричных знаков SHA-256 от имён и полных текстов непройденных гейтов и текста `transition`. Если после вопроса изменился хотя бы один текст, прежний ответ хоста не подходит.
- Если непройденных гейтов нет, вместо списка стоит `No gate is failing.`

Рядом с вопросом показываются детали: каждый непройденный гейт отдельной строкой `- <name>: <detail>`, затем `Transition: <detail>`, PR с его состоянием `PR: <url> (<state>)`, если он задан, и список попыток, конец которых не записан (`Open attempts (closing leaves them open):`). Состояние PR и открытые попытки только информируют: в вопрос и digest они не входят, и карточка их не сверяет. Инструкция по исправлению убирается, если гейт отделяет её от причины (`owner`, `folder-committed`, `confirmation`, `tasks`). В терминале детали стоят над вопросом, в карточке `flow_close` — отдельными строками. Полный снимок гейтов по-прежнему хранится в `closure`.

Агент узнаёт точный вопрос до того, как спросит оператора: если `flow close` или `flow reopen` не может спросить (нет терминала, вызов из инструмента агента) или вопрос хоста не совпал с текущим, отказ печатает детали, точный вопрос и три флага хоста для ответа, которые заменяют прежние флаги в команде. В unattended- и autonomous-запуске вопрос и флаги не печатаются: ответ хоста там тоже отклоняется, поэтому отказ отсылает оператора к терминалу. У `flow reopen` отдельных деталей нет: всё есть в вопросе. Условия отказа не меняются, ничего не пишется. Если в вопросе или деталях есть скрытые символы, отказ их не печатает.

### Подтверждение

- `flow close` и `flow reopen` подтверждает `confirmOperatorAction({ question, details, args, cwd, label })`. С исключениями `flow complete` у неё общие только два нижних слоя: `terminalOperatorAnswer` (терминал) и `flowHostAnswer` (вопрос хоста). `confirmCompletionExceptions` вызывает `terminalOperatorAnswer` и `completionHostAnswer`, а та — `flowHostAnswer`; `confirmOperatorAction` они не вызывают. Отказы, включая `hiddenInCard` и проверку дословного вопроса хоста, и поведение исключений прежние (`src/commands/flow-completion-confirm.test.ts` и `src/commands/flow-completion-question.test.ts`).
- Ответ хоста одноразовый: пара source и ref, которой этот flow уже закрывали или переоткрывали (`hostQuestion` и `reopenHostQuestion` в `closure` и `closureHistory`), отклоняется с просьбой задать новый вопрос. Без этого после `close` и `reopen` текст вопроса мог бы совпасть, и старый ответ подошёл бы снова.
- Новые operator-confirm карточки `flow_close` и `flow_reopen` сделаны по образцу `flowExceptionSpec`:
  - `buildCard` повторяет предварительные отказы и строит карточку;
  - `apply` у `flow_close` повторно выполняет `checkComplete` и отказывает с `Gates changed; ask again.`, если с момента показа изменились HEAD, набор непройденных гейтов или `transition`.
  - Обе карточки регистрируются в `operatorConfirmSpecs` (`src/commands/operator-confirm-tools.ts:255`), их имена — в `OPERATOR_CONFIRM_TOOL_NAMES`.
- Запреты на запуск без оператора:
  - в `FORBIDDEN_FLOW_VERBS` добавляется `/\bflow\s+(?:close|reopen)\b/`;
  - `touchesFlowConfirm` расширяется на `flow close` и `flow reopen`, так что approval floor требует подтверждения для этих команд из shell агента.
- Ни MCP-сервер, ни встроенные инструменты агента не вызывают `close` или `reopen` в обход карточки.

### `keryx flow reopen`

```
keryx flow reopen <id> --reason "<why>" [--signed-by "<name>"] [--answered-by … --question-text … --answer-text …]
```

- Работает только из `closed`, подтверждение такое же, как у `close`.
- Текущий `closure` переносится в `closureHistory`; при ответе через хост в него добавляется `reopenHostQuestion`.
- `--signed-by` проверяется так же, как причина, и входит в вопрос.
- Статус становится `closure.fromStatus`. Если это `blocked`, `previousStatus` восстанавливается из `fromPreviousStatus`.
- В историю и журнал одной строкой пишется `reopened`: канал, причина, кто переоткрыл, слова оператора и вопрос хоста. Схема пакета не меняется.
- Карточка `flow_reopen` привязана к показанному закрытию: если оно сменилось, ответ `Closure changed; ask again.`

### Действия над закрытым flow

- `flow task add`, `done`, `attempt` и `depends`, `flow ac confirm`, `flow ac update`, `flow ac reseal` и `flow base set` под блокировкой flow отказывают статусу `closed`, ничего не пишут и указывают на `keryx flow reopen`. Для `done` поведение прежнее.
- `flow next` отвечает, что flow закрыт (`--json`: `kind: "closed"`, пустой `unresolved`), код выхода 0. Триггер `flow-next` без `dispatch` записывает тот же текст.
- `flow init --issue`, Desktop «Create Flow» и триггеры `open-flow` с `skipIfOpen` не считают закрытый flow активным и создают новый.
- Ревью без `--flow` привязывается к закрытому flow, только если другого подходящего flow нет.
- Unattended-запуск, flow которого закрыли во время работы, ничего в него не пишет и заканчивается исходом `flow-closed`. Его попытка остаётся открытой: после `flow reopen` её нужно закончить, прежде чем задачу запустят снова. Если flow закрыли до старта задачи, исход — `dispatch-refused` с кодом `flow-not-in-progress`.
- Сессия issue: у каждого запуска подготовки своя запись хода (`issue-preparation-turn-<launchId>.json`). Create Flow после закрытия продолжает то же обсуждение новым запуском, и вопросы и ответы закрытого flow в новый не попадают. Пока в обсуждении идёт ход, Create Flow отказывает (`session_leased`).
- Desktop не выбирает закрытый flow для сессии PR, Fix findings и ревью; если закрыты все, Fix findings просит создать новый. В строке PR сначала стоят открытые flow, затем `done`, затем закрытые. Flow, статус которого не читается, не предлагает действий над статусом и задачами.

### Вывод

- `flow list`: вместо статуса `[closed:<kind>]` и причина, обрезанная до 60 символов.
- `flow status`: блок `closed` с видом, причиной, автором, временем, каналом, PR, непройденными гейтами и `transition`; строка `storage: local` в локальном режиме.
- `--json`: поле `closure`.

## Интеграции

`FlowStatus` используется более чем в 30 файлах. Ниже места, где смысл `closed` нужно задать явно, а не просто добиться, чтобы код собирался:

| Потребитель | Требование |
|---|---|
| `src/flow/store.ts`, `service.ts` (`list`, `next`, `check`, `recover`, `block`) | `closed` — терминальный статус, как `done`: `next` отвечает `closed` и не выдаёт задач, `recover` и `block` его не трогают, проверка дублей номеров учитывает его папку. |
| `src/tui/governance-flows.ts`, `governance-inspector.ts`, `governance report` | Отдельная группа и счётчик `closed` с разбивкой по видам; `closed` не считается завершённым по гейтам. Счётчик flow со `skipped` гейтом `folder-committed` в режиме `local`. |
| Desktop Rust: `apps/desktop/src-tauri/src/flows/parse.rs`, `actions.rs` | `FlowCard` получает `closure_kind`, `closure_reason`, `closed_at`. Для `closed` действия block/unblock и прочие недоступны. Действий close и reopen в Desktop-доске нет: у подпроцесса нет TTY, поэтому оператор закрывает и переоткрывает flow карточкой в сессии агента или в терминале. Проверяется только в CI (локального Rust нет). |
| Desktop TS: `apps/desktop/src/flows/model.ts`, `FlowDetail.tsx`, `FlowsBoard.tsx`, `session/activity.ts` | Колонка или значок `Closed`, вид и причина в деталях, без кнопок действий. |
| `src/hub/contracts.ts`, `src/integrations/issues-contract.ts`, `src/session/issues/issues-launch.ts` | `closed` передаётся как есть. Для запуска из issue закрытый flow занимает номер, но не считается активным; его ход, вопросы и ответы не переходят к новому. |
| `src/harness/tool/metaproject-*.ts`, `src/acp/shell-views-ops.ts`, `src/remote/progress-notes.ts` | `flow_status` показывает `closure`. Ни один встроенный инструмент не переводит flow в `closed`. |
| `src/gdskills/bundled/.../flow-orchestrator/completion-exceptions.md`, `src/flow/templates.ts` (→ `.metaproject/skills/flow/complete.md`), `.metaproject/modules/tasks.md` | Правила R6 (см. AC6). |
| `CHANGELOG.md [Unreleased]`, руководство по flow | Новая команда, режим `local`, поведение старых бинарников: они не отказывают в чтении пакета с `closed`, но считают его активным и разрешают `block`; схема проверяется только в `flow check`. |

## Acceptance criteria

Нумерация AC1–AC6 в этом документе своя и не совпадает с замороженными критериями flow 565 (AC1–AC9). Соответствие: AC1→AC1, AC2→AC2, AC3→AC3, AC4→AC4, AC5→AC5 и AC6 (Rust-часть Desktop), AC6→AC7 и AC8 (прогон агента); AC9 (CHANGELOG и руководство) здесь отдельного номера не имеет.

Файлы `package-storage.test.ts`, `close.test.ts` и `close-confirm.test.ts` новые: их создаёт реализация.

### AC1 — локальный режим (R1)
- При `package_storage: local` новый `flow init` пишет `gates.folderCommitted: false`, а в журнал — `package storage: local`.
- `flow complete` на flow с подтверждёнными AC и пройденными tasks, review и owner доходит до `done`, хотя `flow.json` нет в `HEAD`. Гейт `folder-committed` при этом `skipped` с причиной из спецификации.
- Пакет с `folderCommitted: true` в том же режиме получает `skipped`, только если `git check-ignore` подтверждает игнорирование, иначе `fail`.
- `flow check` в режиме `local` не выдаёт `untracked`, `flow status` показывает `storage: local`.

Verification: exec `bun test src/flow/package-storage.test.ts` (новый файл)

### AC2 — подсказка без режима (R2)
- Папка flow игнорируется git, режим `committed`: `folder-committed` в состоянии `fail`, в detail есть `flow.package_storage` и `keryx flow close` и нет `git add` и `-f`.
- Папка не игнорируется: текст отказа такой же, как сейчас.

Verification: exec `bun test src/flow/package-storage.test.ts` (новый файл)

### AC3 — закрытие (R3)
- Фикстуры:
  - `blocked`: не пройдены `tasks` и `acceptance-criteria`;
  - `implemented`: не пройдены `acceptance-criteria`, `folder-committed` и `review`;
  - `in-progress`.

  На каждой `flow close` с подтверждением даёт `status: closed` и `closure` со всеми полями, включая `fromStatus`, полный снимок `gates`, `transition` и `pr.state: unverified` без трекера.
- Из `blocked` верхнеуровневый `previousStatus` переносится в `fromPreviousStatus`.
- Байты `acceptance-criteria.md`, задачи и подписи не меняются, подписи `complete` нет, git с записью не вызывается.
- Отказы 1–3 ничего не пишут: `flow.json` до и после совпадает побайтно.
- `blocked` flow, у которого все гейты пройдены, закрывается: отказ 3 не срабатывает, потому что `transition.allowed` ложно.
- `implemented` flow, у которого всё пройдено, получает отказ 3.
- На `done` и `closed` команда отказывает. `flow block` на `closed` отказывает.

Verification: exec `bun test src/flow/close.test.ts src/flow/machine.test.ts` (close.test.ts — новый файл)

### AC4 — только оператор (R4)
- `flow close` и `flow reopen` отказывают и ничего не пишут, если:
  - задано `KERYX_TOOL_CALL=1` или `KERYX_UNATTENDED=1`;
  - окружение autonomous;
  - нет TTY;
  - ответ не `yes`, `y` или `да`;
  - в причине есть скрытые символы;
  - вопрос хоста не совпадает с ожидаемым дословно, в том числе когда после вопроса изменился текст гейта или `transition`.
- Отказ без оператора печатает вопрос, который затем принимается дословно. Вопрос с десятью непройденными гейтами и короткой причиной короче 400 символов.
- Карточка `flow_close` отказывает в `apply`, если между показом и подтверждением изменились HEAD, набор непройденных гейтов или `transition`.
- `flow close` и `flow reopen` есть в `FORBIDDEN_FLOW_VERBS`, `flow_close` и `flow_reopen` — в `OPERATOR_CONFIRM_TOOL_NAMES`, `touchesFlowConfirm` срабатывает на обе команды.
- Подтверждение исключений в `flow complete` работает как раньше.

Verification: exec `bun test src/flow/close-confirm.test.ts src/flow/confirm-floors.test.ts src/commands/flow-completion-confirm.test.ts src/commands/flow-completion-question.test.ts src/trigger/unattended.test.ts` (close-confirm.test.ts — новый файл)

### AC5 — видимость и reopen (R5)
- `flow list`, `flow status`, их `--json`, governance (`src/tui/governance-flows.ts`) и Desktop-модель (`apps/desktop/src/flows/model.ts`) показывают `closed` с видом и причиной и не считают его `done`.
- `flow reopen` возвращает исходный статус, а для `blocked` восстанавливает и `previousStatus`. Закрытие уходит в `closureHistory`. Повторный `close` после `reopen` работает.
- Проходят корневой и Desktop-typecheck. Rust-часть Desktop проверяет CI.

Verification: exec `bun test src/flow/close.test.ts src/tui/governance-flows.test.ts && (cd apps/desktop && bun test src/flows && bunx tsc --noEmit) && bun run typecheck`

### AC6 — правила агента (R6)
- `completion-exceptions.md` и шаблон `flow/complete` описывают, когда предлагать `flow close` и какой вид выбрать.
- В них прямо запрещено:
  - коммитить пакет в отдельную ветку;
  - править `flow.json`;
  - использовать `git add -f`;
  - подгонять критерии;
  - менять `flow.package_storage`;
  - просить коммитить пакет в режиме `local`.
- Тест на поставляемые файлы находит эти формулировки (по образцу `src/flow/confirmation-docs.test.ts`).
- Прогон двух сценариев из PRD с агентом на фикстуре оценивает человек.

Verification: judged
