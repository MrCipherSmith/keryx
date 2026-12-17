# Спецификация · Проверка изменений агента
Version: 0.2.1

Статус: implemented — §2–§7 влиты в main через PR #1596 (`298ceec87`, 2026-12-17); приёмка владельца в собранном приложении не пройдена. Решения D1–D5 приняты (§8). §1 описывает код до реализации, на коммите `340435ecf`.

## 1. Сегодня (проверено по коду)

| Что есть | Где | Чего не хватает этому пакету |
|---|---|---|
| Вкладка «Changes»: плоский список файлов и unified-дифф против `HEAD` с подсветкой, порциями по 200 файлов и 2000 строк («Show more»); замечание к строке или диапазону со стороной `old`/`new` | `apps/desktop/src/panels/ChangesPanel.tsx` | Полный экран, база, дерево, навигация, «бок о бок», blame, «Ask» |
| Команды `git_info`, `git_changes`, `git_file_diff(cwd, path)` — только рабочая копия против `HEAD`; лимиты `MAX_CHANGES` = 2000 файлов и `DIFF_CAP` = 1 MiB; для SSH-проектов обе команды уходят через `RemoteProject::panel` | `apps/desktop/src-tauri/src/gitinfo.rs` | Сравнение с merge-base и с head PR, blame |
| Замечание к строке: `{path, startLine, endLine, side, text}`, уходит текстом «Line comments:» | `apps/desktop/src/session/lineComments.ts` | Ревизия стороны для баз «Ветка» и «PR» (R4) |
| Вкладка «Files» и индикатор контекста у композера | `apps/desktop/src/panels/FilesPanel.tsx`, `apps/desktop/src/session/ContextMeter.tsx` | — (код есть, хотя workspace-panels числится «не реализовано») |
| Футер композера: ветка, worktree, число изменённых файлов, номер PR, цвет CI, «changes requested», открытые обсуждения | `apps/desktop/src/session/GitStatus.tsx`, `pullrequest.rs` (`pr_info`) | `PrInfo` не несёт head oid и base ref — их надо читать отдельно (§5.2) |
| Side-вопрос `_keryx/side_question`: до 4000 символов, только при идущем ходе, отвечает по последним 10 сообщениям без инструментов | `src/acp/side-question-contract.ts`, `src/acp/server.ts` (`handleSideQuestion`) | Ответ в простое (D1) |
| Чтение графа через `metaproject_request`. `catalog` возвращает `graph` (`ready`/`stale`/`missing`/`unknown`) и `hasSymbolLayer`. `neighbors` (`direction`: `both`/`incoming`/`outgoing`, глубина 1–2, виды рёбер включая `imports`, `defines`, `calls`) возвращает только узлы и рёбра. Узел несёт начальную строку `line`, конечной нет | `apps/desktop/src-tauri/src/metaproject.rs`, `apps/desktop/src/platform/metaproject.ts` | Конечная строка символа (D5) |
| Метки сессий: число запущенных, «Working», «Waiting for your answer», закреплено | `apps/desktop/src/session/SessionSidebar.tsx` | «Не просмотрено» |
| Статусы сессий по всем проектам в Rust (`SessionStatus`: вопрос, разрешение, ожидание, работа, фон); значок в строке меню: число сессий, `?` и `!` | `apps/desktop/src-tauri/src/projects.rs`, `apps/desktop/src-tauri/src/session_menu.rs` | — (источник для R8 до workspace-panels R1) |
| Системных уведомлений, счётчика на Dock, группы «Needs attention» нет | — (поиск по `apps/desktop` не нашёл) | Это workspace-panels R1–R4 |

В этом рабочем дереве у графа нет слоя символов: `keryx gdgraph symbol` отвечает `grammar-missing`. R7 поэтому обязан работать и на одном уровне файлов.

## 2. Идентичность модуля

- Пакет: `keryx-desktop-change-review`.
- Код: новый каталог `apps/desktop/src/changes/` (просмотр, дерево, навигация, «Ask», «Затронуто»), новые команды в `apps/desktop/src-tauri/src/gitinfo.rs` или в новом соседнем `gitcompare.rs`, метка «Не просмотрено» в `apps/desktop/src/session/`.
- `ChangesPanel.tsx` остаётся вкладкой боковой панели. Отрисовку строк диффа он делит с новым просмотром через общий компонент, а не через копию.
- В keryx изменения нужны только при решениях D1 (side-вопрос в простое) и D5 (`endLine` у символа в выдаче графа).

## 3. Хранение

Новых файлов на диске нет.

- Настройки вида — в существующем файле настроек Desktop (`settings.rs`), §4.
- Состояние просмотра (база, файл, позиция) живёт в памяти окна. При откреплении (R9) оно передаётся новому окну через аргументы окна.
- «Не просмотрено» (R8) живёт в памяти приложения и сбрасывается при перезапуске. Отметки «просмотрено» на диск не пишутся.
- Blame и списки изменений не кешируются между открытиями. Внутри одного открытия кеш хранится по ключу `(база, ревизии, путь)`.

## 4. Настройки

```json
{
  "changesReview": {
    "layout": "unified",
    "wrap": false,
    "blame": false
  }
}
```

| Ключ | Значения | По умолчанию | Смысл |
|---|---|---|---|
| `layout` | `"unified"` \| `"split"` | `"unified"` | Вид R4 |
| `wrap` | bool | `false` | Перенос строк R4 |
| `blame` | bool | `false` | Колонка «Авторы» R5 |

Порог R4: при ширине области диффа меньше 960 px вид `split` временно показывается как `unified`. Число окончательно выбирается на D4.

## 5. Поверхность

### 5.1 Сочетания и палитра

| Действие | Сочетание | Палитра | Где работает |
|---|---|---|---|
| Открыть / закрыть просмотр | ⌘⇧D | «Review changes» | Вид Sessions, фокус вне терминала |
| Закрыть просмотр | Esc | — | Просмотр, если не открыта форма замечания или вопроса |
| Следующее / предыдущее изменение | F7 / ⇧F7, ⌥⌘↓ / ⌥⌘↑ | «Next change» / «Previous change» | Просмотр |
| Сменить базу | — | «Compare with: Local / Branch / PR» | Просмотр |
| Следующее на проверку | ⌘J | «Next to check» | Всё окно, фокус вне терминала |
| Открепить / вернуть | — | «Detach changes» / «Reattach changes» | Просмотр / окно просмотра |

Окончательные сочетания — решение D3.

### 5.2 Команды Tauri (новые)

Все команды проверяют `cwd` через `PanelRoots`, как `git_changes`. Пути — только из вывода git для этой базы. Выход за корень проекта отклоняется. Для SSH-проекта каждая команда уходит через `RemoteProject::panel` с тем же именем, как `git_changes`. Это значит: в `apps/desktop/src-tauri/src/ssh_workspace/panels.rs` добавляются ветки `match` для каждой новой команды. Они запускают `git` (и `gh` для данных PR) на хосте через SSH. Удалённого компонента Desktop нет, поэтому состояния «удалённая сторона не знает команду» не бывает. Если на хосте нет `gh` или он не авторизован, база «PR» недоступна с причиной. Остальные базы от `gh` не зависят.

| Команда | Вход | Выход |
|---|---|---|
| `git_compare_bases` | `cwd` | `CompareBases` |
| `git_compare_changes` | `cwd`, `base: BaseRef` | `CompareChanges` |
| `git_compare_file_diff` | `cwd`, `base: BaseRef`, `path` | `FileDiff` (существующий тип) |
| `git_blame` | `cwd`, `rev` (ревизия или `"WORKTREE"`), `path` | `BlameLines` |
| `git_fetch_pr_head` | `cwd`, `prNumber` | `{ ok: boolean, message?: string }` |

`git_compare_bases` читает head oid и base ref привязанного PR через `gh pr view --json headRefOid,baseRefName`: `PrInfo` их не несёт. Для `WORKTREE` blame запускается без ревизии, и git сам помечает незакоммиченные строки. Если сторона — `WORKTREE` и файла нет в `HEAD` (неотслеживаемый или добавленный, но ещё не закоммиченный), blame не вызывается: все строки приходят с `committed: false`. Файл, добавленный в уже закоммиченном коммите ветки или PR, получает обычный blame своей ревизии, хотя его статус тоже `A`. `git_fetch_pr_head` выполняет `git fetch` только для head ссылки PR. Запускается лишь по нажатию пользователя.

### 5.3 ACP

- **Простой:** обычный `session/prompt` с блоком контекста изменения (§5.4) без фрагмента кода.
- **Идёт ход:** `_keryx/side_question` с вопросом, блоком контекста и фрагментом. Общая длина не больше `MAX_SIDE_QUESTION_LENGTH`. Фрагмент укорачивается первым, вопрос пользователя не укорачивается никогда. Если вопрос вместе с блоком контекста превышает лимит, «Ask» недоступен и показана причина.

### 5.4 Блок контекста изменения

```text
Change context:
- path: src/billing/invoice.ts
- lines: 40-52 (new side)
- base: branch (merge-base 1a2b3c4 → working tree)
```

Фрагмент (только side-вопрос) идёт после блока, в ограждённом блоке кода с пометкой `excerpt from diff`. Строка `Change context:` — маркер, по которому оценивается польза (PRD).

## 6. Контракты данных

```ts
type BaseKind = "local" | "branch" | "pr";

interface BaseRef {
  kind: BaseKind;
  /** Старая сторона: HEAD для local, merge-base для branch и pr. */
  fromRev: string;
  /** Новая сторона: "WORKTREE" для local и branch, head PR для pr. */
  toRev: string | "WORKTREE";
}

interface CompareBases {
  /** Выбор по правилу R2: local → branch → pr → null. */
  suggested: BaseKind | null;
  local: { available: boolean; changed: number };
  branch: { available: boolean; upstream: string | null; ahead: number; mergeBase: string | null };
  pr: {
    available: boolean;
    number?: number;
    headRev?: string;
    baseRef?: string;
    /** Коммита head PR нет локально: дифф не показывается, предлагается fetch. */
    headMissingLocally?: boolean;
    /** Коммит есть, но локальный HEAD другой: дифф показывается с меткой расхождения. */
    differsFromLocalHead?: boolean;
  };
}

interface CompareChanges {
  base: BaseRef;
  files: Array<{
    path: string;
    origPath?: string;
    status: "M" | "A" | "D" | "R" | "?";
    added: number;
    removed: number;
    binary: boolean;
  }>;
  truncated: boolean;
}

interface BlameLines {
  /** Старая сторона — fromRev, новая — toRev или "WORKTREE". */
  rev: string | "WORKTREE";
  /** По номеру строки этой стороны; committed: false — «не закоммичено». */
  lines: Record<number, { author: string; date: string; commit: string; committed: boolean }>;
  timedOut: boolean;
}

/** Расширение существующего LineComment (lineComments.ts) для баз «Ветка» и «PR». */
interface LineComment {
  path: string;
  startLine: number;
  endLine: number;
  side: "new" | "old";
  text: string;
  /** Короткий id ревизии стороны (например `1a2b3c4`), если сторона не рабочая копия и не HEAD.
   *  formatLineComments в lineComments.ts выводит такое замечание как `path:9 (old @ 1a2b3c4)`. */
  rev?: string;
}

/** Модель навигации R3: плоский список хунков по порядку дерева. */
interface HunkCursor { fileIndex: number; hunkIndex: number; total: number; position: number }
```

«Затронуто» (R7) собирается из двух существующих запросов без нового контракта:

1. `catalog` — один раз за открытие просмотра: `graph`, `graphReason`, `hasSymbolLayer`. Состояние `graph` показывается как есть.
2. `neighbors` с `id` файла, `direction: "incoming"`, `kinds: ["imports"]`, `depth: 1` (2 — по кнопке) — импортёры.
3. Если `hasSymbolLayer`: `neighbors` с `id` файла, `direction: "outgoing"`, `kinds: ["defines"]` — символы файла. Затем для каждого `neighbors` с `direction: "incoming"`, `kinds: ["calls"]` — вызывающие. Символ помечается «изменён», если его `line` попадает в изменённый хунк новой стороны.

Точное пересечение функции с изменёнными строками требует поля `endLine` у узла символа в `metaproject-explorer-contract` и в выдаче keryx — решение D5. Число запросов `neighbors` на файл ограничено 20. Если символов больше, вызывающие показываются только для помеченных «изменён» и по кнопке.

## 7. Интеграции

| С чем | Как | Ограничение |
|---|---|---|
| Статусы сессий в Rust (`projects.rs`, `SessionStatus`) | R8 берёт ждущие сессии всех проектов из тех же статусов, что значок в строке меню. «Не просмотрено» — новое состояние рядом с ними | Работает до workspace-panels R1 |
| workspace-panels R1–R4 | После выпуска R8 берёт ожидания из его учёта | Не дублировать учёт: один источник ожиданий |
| workspace-panels R6 (замечания) | Тот же `LineComment`, тот же путь в композер; необязательное поле `rev` (§6) | В виде «бок о бок» сторона берётся из колонки |
| `pullrequest.rs` | Номер PR и URL для базы «PR»; head oid и base ref — отдельным чтением в `git_compare_bases` | Head и base читаются заново перед показом |
| Review v2 R9 | Образец метки расхождения для базы «PR» | Просмотр не пишет состояние ревью и не запускает раунды |
| `metaproject.rs` | `catalog` и `neighbors` (`incoming`/`outgoing`) по §6 | Глубина 1–2, как сегодня разрешено |
| SSH-проекты (`ssh_workspace/panels.rs`) | Новые git-команды — новые ветки `match` в `panels::request`, как `git_changes` | Для базы «PR» на хосте нужен `gh` |
| keryx ACP | `session/prompt`, `_keryx/side_question` | В простое side-вопрос сегодня отклоняется (D1) |
| Окна Tauri | Окно просмотра принадлежит проекту, как его главное окно | Закрытие проекта закрывает окна просмотра |

## 8. Решения

Владелец принял все предложения 2026-12-16. Объём первого flow — R1–R9 без изменений в ядре keryx. F1 не делается по D1; F2 выносится в отдельный flow.

| # | Вопрос | Решение |
|---|---|---|
| D1 | Разрешить side-вопрос в простое (изменение `handleSideQuestion` в keryx)? | Нет в первом выпуске: в простое — обычное сообщение. Пересмотреть по наблюдениям |
| D2 | База «Ветка» без upstream: с чем сравнивать? | С `origin/HEAD`. Если его нет, база «Ветка» недоступна |
| D3 | Сочетания: ⌘⇧D, ⌘J, F7 | Оставить; перехват — только вне терминала. Конфликты со встроенным браузером проверяет задача T0.2 плана |
| D4 | Порог ширины для «бок о бок» | 960 px |
| D5 | Добавить `endLine` к узлу символа в контракте Metaproject Explorer и в выдаче графа keryx? | Да, вторым шагом R7, отдельным flow. До этого — приблизительная пометка по начальной строке |

## 9. Критерии приёмки

- **AC1 (R1).** ⌘⇧D в сессии с изменениями открывает просмотр во всю ширину. Esc возвращает транскрипт: прокрутка и черновик композера те же. Кнопка в заголовке вкладки «Changes» открывает просмотр на выбранном в ней файле.
- **AC2 (R2).** На фикстуре «правки + два коммита впереди upstream» `git_compare_bases` предлагает `local`, а `branch.ahead == 2`. После коммита правок предлагается `branch`. Без upstream и без `origin/HEAD` база `branch` недоступна.
- **AC3 (R2).** Если коммита head PR нет локально, `pr.headMissingLocally == true`. Просмотр показывает предупреждение и кнопку fetch, дифф не показывает. Если коммит есть, а локальный HEAD другой, `pr.differsFromLocalHead == true`. Дифф head PR показан с меткой расхождения.
- **AC3a (R2, R5).** В SSH-проекте `git_compare_bases`, `git_compare_changes`, `git_compare_file_diff`, `git_blame` и `git_fetch_pr_head` обслуживаются ветками `ssh_workspace/panels.rs` и запускают `git` на хосте. Если на хосте нет `gh`, база «PR» недоступна с причиной, а «Локальные» и «Ветка» работают.
- **AC4 (R3).** На трёх файлах с 2, 1 и 3 хунками F7 проходит позиции 1…6 по порядку дерева, ⇧F7 — обратно. На последней позиции F7 остаётся на месте и показывает «6 из 6».
- **AC5 (R4).** В виде «бок о бок» добавленная строка 12 и удалённая строка 9 стоят в одной паре. Замечание к удалённой строке уходит с `side: "old", startLine: 9`: в базе «Локальные» без `rev`, в базе «Ветка» с `rev` = merge-base. При ширине ниже порога переключатель показывает, что вид временно unified.
- **AC6 (R5).** `git_blame` на файле с известной историей возвращает автора и дату для каждой строки старой стороны. На `WORKTREE` незакоммиченные добавленные строки приходят с `committed: false`, закоммиченные — с хешем. Неотслеживаемый и новый незакоммиченный файл дают все строки с `committed: false` без вызова `git blame`. При тайм-ауте возвращается `timedOut: true`, а интерфейс показывает причину.
- **AC7 (R6).** «Ask» во время хода вызывает `_keryx/side_question`. Длина не больше 4000, вопрос пользователя целиком, фрагмент укорочен. В простое кнопка называется «Ask (new turn)» и отправляет `session/prompt` с блоком §5.4 без фрагмента.
- **AC8 (R7).** При `graph: "stale"` из `catalog` панель показывает предупреждение и не выдаёт список за текущий. При `hasSymbolLayer: false` показаны только импортёры (`neighbors`, `incoming`, `imports`). При `true` показаны символы файла с вызывающими. Символ, чья `line` лежит в изменённом хунке, идёт первым с пометкой «изменён».
- **AC9 (R8).** Сессия, закончившая ход в невидимом проекте, получает «Не просмотрено». Показ сессии метку снимает. Порядок ⌘J: ждущие, затем «Не просмотрено» от старших. Сессия в другом окне открывается в нём, и окно выходит вперёд. На пустом списке — «Нечего проверять».
- **AC10 (R9).** Открепление сохраняет базу, файл и позицию. «Вернуть» открывает просмотр в главном окне на том же месте. Закрытие проекта закрывает окно просмотра.
