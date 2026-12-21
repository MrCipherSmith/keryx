# Спецификация · Навигация, правая панель и GitHub
Version: 0.3.0

Всё в разделе 2 проверено по коду ветки на коммите `925cff9fa` (Keryx 0.5.1, Desktop 0.3.0). Всё в разделах 3–9 — **planned**: ни одного из названных новых файлов, типов и функций в коде нет. Критерии AC1–AC20 и решения D1–D13 заморожены владельцем 2026-12-12: менять их можно только новым решением владельца с записью в §10.

## 1. Идентичность модуля

| Поле | Значение |
|---|---|
| Пакет | `keryx-desktop-navigation` |
| Вид | модуль приложения (интерфейс Desktop) |
| Код | `apps/desktop/src` — оболочка окна, правая панель, Pull requests, Issues; Rust-часть (`apps/desktop/src-tauri`) не меняется |
| Платформа | macOS, Tauri v2, как весь Desktop |
| Статус | spec ready — не реализовано, критерии заморожены 2026-12-12 |
| Зависит от | [Review v2](../keryx-desktop-review-v2/README.md) (R1, R3, R12), [Desktop Client D-13](../keryx-desktop-client/decisions.md), [рабочие панели](../keryx-desktop-workspace-panels/README.md) |

## 2. Текущее состояние, на которое опираемся

| Что | Где | Как сегодня |
|---|---|---|
| Основные модули | `shell/AppShell.tsx:19–34` | `View` = `session`, `flows`, `reviews`, `review` (Pull requests), `issues`, `metaproject`, `settings`. `PROJECT_VIEWS` — шесть модулей, `projectViewForKey` даёт ⌘1–⌘6 по позиции |
| Клавиши модулей | `App.tsx:620–645` | ⌘+цифра вызывает `go(projectView)`; при открытом оверлее клавиши молчат (`overlayOpen()`) |
| Палитра | `App.tsx:669–674` | «Go to …» строится из `PROJECT_VIEWS` |
| Правая панель | `panels/SidePanel.tsx:15–103` | `SIDE_TABS`: terminal, browser, changes, activity, info, files в одном `tablist`. Terminal, Browser и Files монтируются при первом показе и остаются, пока панель открыта; закрытая панель не рисуется (`SidePanel.tsx:52`), и при следующем открытии они монтируются заново. activity, changes, info — пустые слоты, которые заполняет `SessionView` через порталы (`panels/sideSlots.ts`) |
| Настройки панели | `lib/prefs.ts:58–71, 162–171` | `sidePanel: SidePanelTab \| null`; `sidePanelWidth` хранится в пределах 320–1200 (`SIDE_PANEL_MIN`, `SIDE_PANEL_MAX`); старое `infoPanel: true` переводится в `"info"`; неизвестное значение даёт `null` |
| Ширина панели | `lib/prefs.ts:75–92`, `AppShell.tsx:182` | `fitSidePanelWidth` ограничивает ширину 60% окна и местом для чата, вычитая рельс проектов (`RAIL_W` = 60), но не опускает её ниже `SIDE_PANEL_FLOOR` = 240 |
| Кто открывает вкладку панели | `panels/panelBus.ts:49, 96`, `panels/streamTabs.ts:24`, `SessionView.tsx:101, 246, 548`, `SidePanel.tsx:30, 32`, `session/GitStatus.tsx:10–20` | запуск команды в терминале, вкладка терминала, вкладка потока → `terminal`; ссылка в Keryx Browser → `browser`; `openActivity` («Show subagent») → `activity`; «Details» индикатора контекста → `info`; инструменты агента → `terminal`/`browser`; `ChangedFilesButton` → `changes`. Читают `sidePanel`: `SessionView.tsx:100, 104, 595, 597` |
| Заголовок окна | `AppShell.tsx:188–303` | слева — переключатель проекта, заголовок, ссылки, элементы сессии (слот `sessionControls`, `AppShell.tsx:282`); справа (`AppShell.tsx:284–300`) — «Open source issue», `InfoToggle` (на Sessions), `ActivityToggle` (на Sessions при сессии, со счётчиком), `SideToggles` (Terminal, Browser), меню проекта, палитра, статус |
| Нативное меню | `src-tauri/src/lib.rs:95–97, 126` | пункты Commands… (⌘K), Terminal (Ctrl+\`), Browser (⌘⇧B) шлют `menu://panel` с id; обработчик — `onMenuPanel` (`AppShell.tsx:101`) |
| Activity | `session/ActivityPanel.tsx:21–100` | вкладки Subagents, Tasks (если `supportsTasks`), Schedules и Runs (если есть `COMMAND_METHOD`); под ними — кнопка аккаунта GitHub (`ActivityPanel.tsx:82–86`) |
| Info | `session/SessionInfoPanel.tsx` | разделы Environment, Runtime, Agent, Context, Tokens, Plan, Session |
| Футер композера | `SessionView.tsx:554, 633–656`, `session/GitStatus.tsx:10–37` | кнопка аккаунта GitHub и `ChangedFilesButton` (`git.changed`) |
| Чтение рабочей копии | `SessionView.tsx:104`, `session/useCheckoutStatus.ts` | ветка и число изменённых файлов читаются, только пока виден Sessions или открыт Info |
| Аккаунт проекта | `platform/githubAccounts.ts:12–16, 115–117`, `src/commands/review-accounts.ts:26–29` | `ProjectGitHubAccount { eligible, configured, login }`; `eligible` — в git-репозитории есть хотя бы один GitHub-репозиторий; `configured` — решение о привязке записано: аккаунт или явный отказ (`bind` со `skip`), тогда `login` = `null` |
| Отключённое состояние | `App.tsx:735, 954–962` | `reviewDisconnected`: для SSH — нет `reviewViewer`, иначе `configured && !login`, то есть только после явного отказа. Локальный проект без привязки или без GitHub-репозитория рисует доску PR и Reviews как обычно. Для SSH — `SshGitHubUnavailable` и, при чтении через этот компьютер (`localBrowsing`) без `localGitHub`, `SshGitHubBrowsingUnavailable`. `offerGitHub` — предложение выбрать аккаунт при `eligible && !configured` |
| Два логина | `App.tsx:274, 285, 739–740, 954–955` | `reviewViewer` — аккаунт проекта (для SSH — аккаунт хоста): Reviews (`sshGitHubBlocked = sshGitHub && !reviewViewer`), карточки ревью сессии, issue из сессии или Flow при чтении через этот компьютер (`hostIssueOrigin = localBrowsing ? issueOrigin : null`). `boardViewer` — при `localBrowsing` логин этого компьютера, иначе `reviewViewer`: доска PR и Issues. Работа по issue — `issueViewer = hostIssueOrigin ? reviewViewer : boardViewer` |
| Pull requests | `App.tsx:1070–1082`, `review/ReviewBoard.tsx:139–758` | экран всегда смонтирован, скрыт вне модуля. `ReviewBoard` держит снимок (все страницы сразу, `nextCursor` = `null`, `platform/review.ts:68, 85`), подписки, фильтры, группировку; вид «доска/список» не сохраняется (`ReviewBoard.tsx:166`). Детали — `ReviewDetail` справа на экране, с изменяемой шириной; он отдаёт доске `onDiscussionLoaded`, `onRunSnapshot`, `onRefreshBoard`, `onAccessLost` (`ReviewBoard.tsx:749–757`). PR, которого нет в снимке, при переходе даёт уведомление на доске (`ReviewBoard.tsx:620–628`) |
| Наблюдение за PR | `review/ReviewWatcher.tsx:69–84, 122–127`, `ReviewBoard.tsx:604` | опрашивает GitHub keryx на хосте проекта по таймеру системы, в том числе при закрытом Desktop. Desktop читает состояние наблюдения раз в 60 с (15 с при открытом диалоге), и при новом `lastSuccessAt` доска перечитывает снимок |
| Индикатор Pull requests | `ReviewBoard.tsx:484, 498–513, 538–542`, `review/model.ts:42–48`, `review/ReviewDetail.tsx:91–100` | `attention`, если есть PR по `needsViewerAttention` (открытый PR, где пользователь в ревьюерах, или его PR с запрошенными изменениями, или непрочитанные ответы), в том числе перенесённые между областями доски (`carriedAttention`), иначе `watching`, если наблюдение включено. Ответы становятся прочитанными только кнопкой «Mark N as read» в деталях; доска узнаёт об этом подпиской на локальное хранилище (`subscribeReviewReads`) |
| Issues | `App.tsx:1035–1046`, `issues/IssuesBoard.tsx:265–330` | экран смонтирован, только пока Issues — текущий модуль, и размонтируется при уходе; снимок перечитывается при каждом посещении. Доска или список, статус GitHub Project перетаскиванием, «Load more» по `nextCursor` (`IssuesBoard.tsx:323`). Детали — `IssueDetail` справа на экране, с ↑/↓; `IssueOriginDetail` для issue, открытой из сессии или Flow |
| Переходы к PR и issue | `App.tsx:315, 992–1002, 1029, 1063` | `openIssueOrigin` переключает на Issues; ссылка на PR в заголовке — `go("review")` и `setReviewFocus`; «Open source issue» и `FlowsBoard.onOpenIssue` — `openIssueOrigin`; Reviews «Choose a pull request» — `go("review")` |
| Ссылки на PR в чате | `SessionView.tsx:241–249` | открываются в системном браузере или в Keryx Browser |
| Аккаунт в заголовке | `App.tsx:973, 989` | для SSH-проекта на Issues, Pull requests и Reviews в заголовке — `ProjectGitHubAccountButton` |
| Компоненты | `components/ui.tsx:104–111, 144–151`, `apps/desktop/DESIGN.md` | `Dialog` — по центру, фон не закрывает его; `Sheet` — панель у правого края, нажатие на фон закрывает. Вкладки и сегментированные переключатели в набор компонентов не вынесены (DESIGN.md, «Not yet in the kit») |

## 3. Целевая структура

### 3.1 Окно проекта

```text
┌ рельс ┬──────────────── заголовок окна ─────────────────────────────┬──────┐
│ проек-│ Sessions · Flows · Reviews · Metaproject                     │      │
│ тов   ├───────────────────────────────┬──────────────────────────────┤ по-  │
│       │ основной модуль               │ правая панель                │ лоса │
│       │                               │ [Группа · область]      [×]  │ групп│
│       │                               │ подвкладка · подвкладка      │      │
│       │                               │ содержимое                   │      │
└───────┴───────────────────────────────┴──────────────────────────────┴──────┘
```

### 3.2 Основное меню

| Позиция | Модуль | `View` | Клавиша |
|---|---|---|---|
| 1 | Sessions | `session` | ⌘1 |
| 2 | Flows | `flows` | ⌘2 |
| 3 | Reviews | `reviews` | ⌘3 |
| 4 | Metaproject | `metaproject` | ⌘4 |

`View` теряет `review` и `issues`. Пункты меню не скрываются ни при каком условии (D5).

Reviews работает от аккаунта ревью и, когда аккаунт прочитан (`account.state` = `ready`), при ложном `reviewConnected` (§7.2) показывает пустой экран по `reviewReason` (D4). Пока аккаунт читается, Reviews ничего не рисует; после ошибки чтения аккаунта рисуется как сегодня (§7.2).

| Причина | Экран |
|---|---|
| `no-repository` | «Reviews work on GitHub pull requests. This project has no GitHub repository.» Без кнопки аккаунта. Новое: сегодня Reviews здесь рисуется как обычно |
| `skipped` | «GitHub is not connected» и «Choose an account», как сегодня |
| `no-account` | «GitHub is not connected» и «Choose an account». Новое: сегодня при `!configured` Reviews рисуется как обычно |
| `ssh-host-unavailable` | сегодняшний `SshGitHubUnavailable` |

### 3.3 Полоса и группы

| Группа | Иконка | Подвкладки | Область | Счётчик | Клавиша |
|---|---|---|---|---|---|
| Session | activity | Overview · Agents · Tasks · Schedules | сессия, показанная в Sessions | работающие subagents и задачи | — |
| Code | file-diff | Changes · Files | рабочая копия проекта | изменённые файлы | — |
| Terminal | terminal | — (вкладки терминалов — содержимое) | окно | — | Ctrl+\` |
| Browser | globe | — (вкладки браузера — содержимое) | окно | — | ⌘⇧B |
| *разделитель* | | | | | |
| GitHub | brand-github | Pull requests · Issues | репозиторий проекта | индикатор Pull requests (§2) | — |

- Overview — содержимое сегодняшнего Info без изменений.
- Agents — сегодняшняя вкладка Subagents, включая детей внешних агентов. Кнопка аккаунта GitHub из Activity убирается; аккаунт остаётся в футере композера, в шапке группы GitHub и в Project Settings (D11).
- Tasks — показывается при `supportsTasks`, как сегодня.
- Schedules — показывается при `COMMAND_METHOD`. Список расписаний; выбор расписания показывает его запуски на месте списка с возвратом назад; ссылка «All runs» показывает запуски всех расписаний. Отдельной подвкладки Runs нет (D9).
- Ряды вкладок внутри содержимого (терминалы, вкладки браузера, открытые файлы в Files) — часть содержимого, а не уровень навигации.
- В группе с одной видимой подвкладкой ряд подвкладок не рисуется.
- Ряд подвкладок никогда не переносится: если ему не хватает ширины, он прокручивается по горизонтали, и выбранная подвкладка остаётся видимой.

### 3.4 Заголовок окна

Остаются: переключатель проекта, заголовок, ссылки на subject и Flow сессии, элементы сессии (`sessionControls`), «Open source issue», меню проекта, палитра, статус. Убираются: `InfoToggle`, `ActivityToggle`, `SideToggles` (D6). Кнопка аккаунта для SSH-проекта остаётся только на Reviews.

### 3.5 Модалки

- **Модалка элемента** — детали одного PR или issue поверх любого экрана (§7.7).
- **Модалка доски** — полная доска Pull requests или Issues на всё окно (§7.8).

## 4. Структура хранения

- Настройки интерфейса — тот же ключ `localStorage`, что сегодня (`lib/prefs.ts`, `KEY`). Меняются и добавляются поля панели (§5.1).
- Фильтры и группировка досок — сегодняшние хранилища (`review/reviewFilterStorage.ts`, настройки `IssuesBoard`); не меняются. Вид доски PR («доска/список») сегодня не сохраняется и сохраняться не начинает.
- Новых файлов на диске нет. Rust-часть и формат `settings.json` Desktop не меняются.

## 5. Конфигурация

### 5.1 Поля настроек

```ts
type SideGroup = "session" | "code" | "terminal" | "browser" | "github";
type SideSub = {
  session: "overview" | "agents" | "tasks" | "schedules";
  code: "changes" | "files";
  github: "pulls" | "issues";
};
interface PanelPrefs {
  sidePanel: SideGroup | null;          // открытая группа или закрытая панель
  sidePanelSub: Partial<SideSub>;        // последняя подвкладка каждой группы
  sidePanelWidth: number;                // без изменений, хранится в пределах 320–1200
  githubCollapsedSections: string[];     // свёрнутые разделы группы GitHub, например "pulls:others"
}
```

Значения по умолчанию: `sidePanel: null`, `sidePanelSub: { session: "overview", code: "changes", github: "pulls" }`, `githubCollapsedSections: ["pulls:others", "issues:others"]`. Неизвестная группа даёт `null`, неизвестная подвкладка — значение по умолчанию группы, неизвестные строки в `githubCollapsedSections` отбрасываются. Новая группа в старой сборке даёт закрытую панель — это уже сегодняшнее правило чтения (`prefs.ts:162–167`).

### 5.2 Перенос сохранённого состояния

| Было | Стало |
|---|---|
| `sidePanel: "terminal"` | `terminal` |
| `sidePanel: "browser"` | `browser` |
| `sidePanel: "changes"` | `code`, `changes` |
| `sidePanel: "files"` | `code`, `files` |
| `sidePanel: "activity"` | `session`, `agents` |
| `sidePanel: "info"` или старое `infoPanel: true` | `session`, `overview` |
| что угодно другое | `null` |

Внутренняя вкладка Activity сегодня не сохраняется; при открытии из старых мест вызова `subagents` → `agents`, `tasks` → `tasks`, `schedules` и `runs` → `schedules`.

## 6. Поверхность

### 6.1 Клавиши

| Клавиша | Действие |
|---|---|
| ⌘1–⌘4 | основной модуль по позиции (§3.2); ⌘5 и ⌘6 больше ничего не делают |
| Ctrl+\` | открыть группу Terminal или закрыть панель, если она открыта на Terminal |
| ⌘⇧B | то же для Browser |
| ⌘K | палитра, без изменений |
| Esc | закрыть модалку элемента или доски |
| ↑ / ↓ | в модалке элемента, открытой из строки списка, — соседняя строка этого списка; не работает, пока фокус в поле ввода |

Новых клавиш для Session, Code и GitHub нет (D10).

### 6.2 Палитра

| Команда | Когда есть | Действие |
|---|---|---|
| Go to Sessions / Flows / Reviews / Metaproject | всегда | `go(view)` |
| Show session panel | всегда | открыть группу Session |
| Show changed files | всегда | открыть Code, Changes |
| Open pull requests | GitHub подключён | открыть GitHub, Pull requests |
| Open issues | GitHub подключён | открыть GitHub, Issues |
| Open pull request board | GitHub подключён | модалка доски Pull requests |
| Open issue board | GitHub подключён | модалка доски Issues |

### 6.3 Нативное меню

Пункты и id не меняются. `onMenuPanel` для `terminal` и `browser` вызывает `toggleSideGroup` вместо `toggleSidePanel`.

### 6.4 Раскрытие агентом

Событие терминала агента открывает группу Terminal, событие `show` браузера — группу Browser, как сегодня, даже при закрытой панели.

## 7. Контракты данных

### 7.1 Состояние панели и её API

```ts
// apps/desktop/src/panels/sideGroups.ts (planned)
function openSideGroup(group: SideGroup, sub?: SideSub[keyof SideSub]): void;
function toggleSideGroup(group: SideGroup): void;   // открыта эта группа → закрыть панель
function closeSidePanel(): void;
```

- Слоты порталов (`sideSlots.ts`) именуются по подвкладкам: `session:overview`, `session:agents`, `session:tasks`, `session:schedules`, `code:changes`. `SessionView` по-прежнему заполняет их сам.
- Счётчики полосы публикуются через то же хранилище, что сегодняшний `setActivityRunning`: добавляется `setChangedFiles(n)`, его вызывает `SessionView` из `git.changed`.
- Чтение рабочей копии (`useCheckoutStatus`) включено, пока виден Sessions или панель открыта на Session · Overview или на Code. В остальное время счётчик Code показывает последнее прочитанное значение и обновляется при следующем чтении.
- Шапка группы Session получает от окна проекта `{ sessionId, title }` показанной сессии; ссылка «Open in Sessions» видна, когда основной модуль не `session`. Шапка Code показывает ветку из того же `git`, что футер.
- Ширина панели: `fitSidePanelWidth` вычитает, кроме рельса проектов, ширину полосы групп (44px); нижняя граница 240px не меняется.

### 7.2 Условие «GitHub подключён»

Слой вычисляет два условия в одном месте (§7.3) и только из состояния аккаунта, а не из результата чтения PR. Они различаются, потому что в SSH-проекте с чтением через этот компьютер PR и issues читаются логином этого компьютера, а ревью идут аккаунтом хоста (§2, «Два логина»):

- `connected` и `reason` — для группы GitHub, списков, открытия PR и issue (логин `viewers.board`);
- `reviewConnected` и `reviewReason` — для Reviews и issue, открытой из сессии или Flow при чтении через этот компьютер (логин `viewers.review`).

Карточки ревью в сессии и загрузка целей ревью сохраняют сегодняшнее правило (`reviewDisconnected`, `App.tsx:735, 911, 928, 951`): они скрыты или отказывают только при `reviewReason` = `skipped` или `ssh-host-unavailable`, но не при `no-repository`, `no-account` и не во время чтения аккаунта.

| Проект | `connected` / `reason` | `reviewConnected` / `reviewReason` |
|---|---|---|
| Нет GitHub-репозитория (`eligible` ложно) | ложно / `no-repository` | ложно / `no-repository` |
| Локальный, аккаунт привязан (`configured && login`) | истинно | истинно |
| Локальный, явный отказ от привязки (`configured && !login`) | ложно / `skipped` | ложно / `skipped` |
| Локальный, решения о привязке нет (`!configured`), `gh` сообщает активный аккаунт (`listGitHubAccounts`, `active: true`) | истинно (D7) | истинно (D7) |
| Локальный, решения о привязке нет, активного аккаунта `gh` нет | ложно / `no-account` | ложно / `no-account` |
| SSH, источник — аккаунт хоста | истинно, если известен `reviewViewer`, иначе ложно / `ssh-host-unavailable` | так же |
| SSH, чтение через этот компьютер, есть `localGitHub` и `reviewViewer` | истинно | истинно |
| SSH, чтение через этот компьютер, есть `localGitHub`, нет `reviewViewer` | истинно | ложно / `ssh-host-unavailable` |
| SSH, чтение через этот компьютер, нет `localGitHub`, есть `reviewViewer` | ложно / `ssh-browsing-unavailable` | истинно |

Сегодня локальный проект без привязки рисует доску и Reviews, читая без заданного аккаунта (`boardViewer` — `undefined`, `App.tsx:285, 1076`); строки `no-account` — новое поведение. Строки SSH совпадают с сегодняшними `sshGitHubBlocked` (Reviews) и `browseBlocked` (доска и Issues), `App.tsx:954–962`.

- Слой отдаёт и состояние чтения аккаунта `account.state`: `loading`, `ready` или `error`. Условия и причины вычисляются только при `ready`.
- `loading`: оба условия ложны, причин нет; группы GitHub нет, Reviews ничего не рисует — как сегодня (`App.tsx:1059–1060`).
- `error` при первом чтении: группы GitHub нет; Reviews рисуется, как сегодня после ошибки чтения аккаунта (`App.tsx:1059–1060`), то есть пустой экран §3.2 к нему не применяется.
- Ошибка повторного чтения при уже истинном `connected` не скрывает группу: группа показывает ошибку и «Choose an account».
- Ошибка чтения PR или issues не меняет `connected`; она видна в группе так же, как сегодня на экране доски.

### 7.3 Слой данных GitHub

Провайдер на окно проекта (`apps/desktop/src/github/workspace.tsx`, planned). Источники данных — те же функции, что сегодня: `fetchReviewBoard`, `fetchReviewDetail` и их варианты для чтения через этот компьютер, `requestIssues`, чтение состояния наблюдения из `ReviewWatcher`.

```ts
type GitHubReason = "no-repository" | "skipped" | "no-account" | "ssh-host-unavailable" | "ssh-browsing-unavailable";
interface GitHubWorkspace {
  connected: boolean;                          // §7.2: группа GitHub, списки, открытие PR и issue
  reason: GitHubReason | null;
  reviewConnected: boolean;                    // §7.2: Reviews, issue из сессии при чтении через этот компьютер
  reviewReason: GitHubReason | null;
  account: {                                   // то, что сегодня держит ProjectWindow
    state: "loading" | "ready" | "error";        // §7.2
    project: ProjectGitHubAccount | null;
    error: string;
    ssh?: SshGitHubAccounts;                     // для Project Settings и Settings → Integrations
    browsing?: SshGitHubBrowsing;
    reload(): void;
  };
  viewers: { board: string | null; review: string | null };   // boardViewer и reviewViewer (§2)
  source: "project" | "ssh-host" | "this-computer";
  pulls: {
    snapshot: ReviewBoardSnapshot | null; loading: boolean; error: string | null;
    refresh(): void;
    noteDiscussion(...): void;                   // из ReviewDetail.onDiscussionLoaded: какие ответы адресованы пользователю
    noteRunSnapshot(...): void;                  // из ReviewDetail.onRunSnapshot
  };
  watcher: {                                   // чтение состояния, не опрос GitHub
    status: WatcherStatus | null;
    reload(): void;
    setDialogOpen(open: boolean): void;          // открытый диалог наблюдения: чтение раз в 15 с вместо 60 с
    applyResult(status: WatcherStatus): void;    // результат включения, паузы, возобновления из диалога
  };
  pullsIndicator: ReviewTabIndicator | null;   // как сегодня (§2): с carriedAttention и подпиской на прочитанные ответы
  issues: { snapshot: IssuesSnapshot | null; loading: boolean; error: string | null; refresh(): void; loadMore(): void };
  open(item: GitHubItemRef, list?: GitHubListContext): void;   // модалка элемента
  openBoard(kind: "pulls" | "issues"): void;                    // модалка доски
}
type GitHubItemRef =
  | { kind: "pr"; repo: string; number: number }
  | { kind: "issue"; ref: IssueRef }
  | { kind: "issue-origin"; origin: IssueOriginRequest };   // { sessionId } | { flowDir }
```

- Опрос GitHub остаётся за keryx на хосте проекта; Desktop его не добавляет. В слой переезжает только сегодняшнее чтение состояния наблюдения (раз в 60 с, 15 с при открытом диалоге, а также при фокусе окна и возврате видимости) и перечитывание снимка PR при новом `lastSuccessAt`. `ReviewWatcher` остаётся переключателем и диалогом настроек в шапке Pull requests и на доске и сообщает слою об открытии диалога (`setDialogOpen`) и о результатах своих действий (`applyResult`). Чтение и перечитывание идут при закрытой панели и до первого открытия группы GitHub.
- `pullsIndicator` считается по сегодняшней формуле: слой хранит `carriedAttention` между областями доски (открытые, закрытые, слитые), чтобы иконка не мигала при смене области в модалке доски, и подписан на хранилище прочитанных ответов (`subscribeReviewReads`), как сегодня доска.
- Снимок PR читается при открытии окна, как сегодня. Снимок issues читается при каждом показе подвкладки Issues, доски Issues или модалки issue — как сегодня при каждом посещении модуля — и по «Refresh»; между показами он хранится, чтобы работали ↑/↓ и строка «Эта сессия».
- Обратные вызовы `ReviewDetail` (`onDiscussionLoaded`, `onRunSnapshot`, `onRefreshBoard`, `onAccessLost`) из модалки и с доски уходят в слой; иначе индикатор и отметки разойдутся.
- Смена аккаунта (`expectedViewer`, `accountRevision`) сбрасывает `pulls`, `issues` и закрывает открытую модалку элемента с сообщением, как сегодня при ошибке `access:`.
- Состояние аккаунта (`githubAccount`, SSH-варианты, `localGitHub`) переезжает из `ProjectWindow` в слой; его читают Reviews, карточки ревью сессии, работа по issue, Project Settings и Settings → Integrations.
- `ReviewBoard` и `IssuesBoard` получают снимок и действия из слоя, а не читают сами.

### 7.4 Переходы

| Место | Сегодня | После |
|---|---|---|
| Ссылка на PR в заголовке сессии | `go("review")`, `setReviewFocus` | `open({ kind: "pr", repo, number })` |
| Ссылка на issue в заголовке, «Open source issue» | `openIssueOrigin({ sessionId })` | `open({ kind: "issue-origin", origin: { sessionId } })` |
| Issue в карточке Flow | `openIssueOrigin({ flowDir })` | `open({ kind: "issue-origin", origin: { flowDir } })` |
| Reviews, «Choose a pull request» | `go("review")` | `openSideGroup("github", "pulls")` |
| Детали PR, «Open in Reviews» | переход в Reviews | закрыть модалку, перейти в Reviews |
| Строка в группе GitHub | — | `open(item, list)` |
| `runInTerminal`, `showTerminalTab` (`panelBus.ts:49, 96`), `openStreamTab` (`streamTabs.ts:24`) | `sidePanel: "terminal"` | `openSideGroup("terminal")` |
| Ссылка в Keryx Browser (`SessionView.tsx:246`) | `sidePanel: "browser"` | `openSideGroup("browser")` |
| `openActivity`, «Show subagent» (`SessionView.tsx:101`) | `sidePanel: "activity"` | `openSideGroup("session", "agents")` |
| «Details» индикатора контекста (`SessionView.tsx:548`) | `sidePanel: "info"` | `openSideGroup("session", "overview")` |
| Инструменты агента (`SidePanel.tsx:30, 32`) | `terminal`, `browser` | `openSideGroup("terminal")`, `openSideGroup("browser")` |
| `ChangedFilesButton` | `sidePanel: "changes"` | `openSideGroup("code", "changes")` |
| Чтение `sidePanel` (`SessionView.tsx:100, 104, 595, 597`) | сравнение с вкладкой | сравнение с группой и подвкладкой |

- Ссылки на PR в тексте чата (`SessionView.tsx:241–249`) не меняются и по-прежнему открывают браузер (D13).
- `open` для PR и issue проверяет `connected`; для `issue-origin` в SSH-проекте с чтением через этот компьютер — `reviewConnected`, как сегодня (`hostIssueOrigin`, `App.tsx:739, 1036–1040`). Если нужное условие ложно, модалка показывает экран по причине:

| Причина | Экран в модалке |
|---|---|
| `no-repository` | «This project has no GitHub repository.» и «Open on GitHub», если у ссылки есть адрес |
| `skipped`, `no-account` | «GitHub is not connected» и «Choose an account» |
| `ssh-host-unavailable` | `SshGitHubUnavailable` |
| `ssh-browsing-unavailable` | `SshGitHubBrowsingUnavailable` |
- Если открываемого PR нет в снимке (закрыт, слит, отфильтрован, в другом репозитории), модалка показывает уведомление, как сегодня доска (`ReviewBoard.tsx:620–628`), и «Open on GitHub».

### 7.5 Строки списков

**Pull request** (из `ReviewCard`, `src/review/board-types.ts`):

| Строка | Поля |
|---|---|
| 1 | иконка состояния (`state`, `draft`: open, draft, merged, closed), `#number`, `title` (обрезается) |
| 2 | `author`; `+additions −deletions` из `changeStats`, если есть; CI из `ci`; решение из `decision` (Approved, Changes requested, Review required); время из `updatedAt`; отметки Keryx: ревью (`localReview`), Flow (из индекса Flow), сессия (привязанные сессии), наблюдение (подписка), непрочитанные ответы |

**Issue** (из строки `IssuesBoard`):

| Строка | Поля |
|---|---|
| 1 | иконка состояния, номер (`issueName`), заголовок |
| 2 | до двух меток и «+N»; первый исполнитель и «+N» или «Unassigned»; стадия Keryx (`STAGES[work.stage]`); статус Project, если выбран Project |

Строка — одна кнопка с доступным именем «номер, заголовок, состояние». Цвет состояния всегда сопровождается словом в подсказке и в имени (DESIGN.md, правило 7).

### 7.6 Разделы списков

Разделы и порядок определяются только данными GitHub, чтобы сохранить правило Review v2 R1 и R3: событие ревью, Flow или сессии не меняет раздел, порядок или видимость строки. Внутри раздела — порядок снимка. Элемент попадает в первый подходящий раздел. Пустой раздел не показывается.

| Подвкладка | Раздел | Условие (только поля GitHub) |
|---|---|---|
| Pull requests | Ждут вас | открытый PR, где `viewers.board` в `reviewers`, или его PR с `decision = CHANGES_REQUESTED` — часть `needsViewerAttention` без непрочитанных ответов (D8) |
| | Ваши | `author == viewers.board` |
| | Остальные | всё прочее |
| Issues | Назначены вам | `assignees` содержит `viewers.board` |
| | Остальные | всё прочее |

- Непрочитанные ответы не переносят PR в «Ждут вас»: строка получает отметку, и индикатор горит, как сегодня.
- **Строка «Эта сессия»** закреплена над разделами: subject сессии, показанной в Sessions, если он PR (на Pull requests) или issue (на Issues). Это дубликат: элемент остаётся и в своём разделе (D12). Без subject строки нет.
- Свёрнутость разделов хранится в `githubCollapsedSections` (§5.1); «Остальные» свёрнут по умолчанию.
- Над разделами: поиск по заголовку или номеру, как сегодня; для PR — быстрые фильтры `QUICK_FILTERS` (Requested from me, Mine, CI failed), для issues — «My issues». Полные фильтры, группировка и вид доски — только в модалке доски.
- «Load more» по `nextCursor` — только у Issues; список PR, как сегодня, загружается целиком.

### 7.7 Модалка элемента

- Контейнер — `Dialog` из набора компонентов с новым вариантом `size="wide"`: по центру, ширина `min(1120px, окно − 2 × --sp-6)`, высота до `окно − 2 × --sp-6`; фон, как у всех `Dialog`, модалку не закрывает (DESIGN.md, правило 2: вариант добавляется в набор, а не в экран).
- Шапка: состояние, номер, заголовок, репозиторий; ↑/↓, только если модалка открыта из строки списка; «Open on GitHub» (системный браузер); «Copy link»; закрыть.
- Тело PR — содержимое `ReviewDetail` без его рамки, изменения ширины и кнопки закрытия; действия как сегодня: открыть сессию, создать или открыть Flow, ревью, «Open in Reviews», подписка. Обратные вызовы — в слой (§7.3).
- Тело issue — `IssueDetail` с действиями работы и статусом Project; для `issue-origin` — `IssueOriginDetail`.
- «Mention in chat» вставляет URL элемента в черновик сессии, показанной в Sessions, и закрывает модалку; без сессии кнопка недоступна с подсказкой «Open a session first».
- Одновременно открыта одна модалка элемента; новый `open` заменяет её содержимое.
- Формы, которые сегодня открываются диалогом из деталей (подписка, запуск ревью, публикация), открываются поверх модалки как сегодня. Детали другого элемента поверх не открываются.
- Запрос разрешения и обычный вопрос агента (`PermissionCard`, `AskUserCard`) показываются карточкой над полем ввода сессии, под модалкой, и фокус не забирают (#1526, #1537). Поверх модалки с фокусом открывается только вопрос о необратимом действии (`AskUserDialog`); после ответа фокус возвращается в модалку.
- Esc закрывает модалку; фокус возвращается на элемент, который её открыл, а если его нет — в основной модуль.
- Основной модуль, панель и их состояние под модалкой не меняются.

### 7.8 Модалка доски

- `Dialog` с новым вариантом `size="full"`: на всё окно с отступом `--sp-5`; внутри — `ReviewBoard` или `IssuesBoard` целиком, как сегодня на экране: доска и список, группировка, фильтры, переключатель наблюдения, подписки, перетаскивание по статусу Project.
- Детали элемента открываются внутри доски, её боковой панелью, как сегодня; модалка элемента поверх не открывается.
- Доска сегодня отключает ⌘F и возврат фокуса в поиск, когда открыт любой оверлей (`overlayOpen()`, `ReviewBoard.tsx:380, 391`). Внутри модалки доски эти проверки должны не учитывать саму модалку доски, иначе ⌘F и возврат фокуса перестанут работать.
- Закрытие возвращает фокус на «Развернуть».

### 7.9 Полоса: поведение и доступность

- `nav` с именем «Side panel groups»; кнопки групп с `aria-pressed`; порядок §3.3; ширина 44px; на Settings полосы нет.
- Счётчик — значок на иконке и текст для скринридера («2 running», «5 changed files», «Review or changes requested»).
- Шапка панели: название группы, область (§7.1), ряд подвкладок как `tablist` из нового компонента набора `Tabs`, кнопка закрытия.
- Если группа GitHub открыта и `connected` стал ложным, панель закрывается.

## 8. Точки интеграции

| Модуль | Что меняется |
|---|---|
| Desktop Client, D-13 | кнопки Terminal и Browser уходят из заголовка; клавиши и нативное меню сохраняются (D6 пересматривает часть D-13) |
| Review v2 | Pull requests и Issues остаются срезами GitHub: разделы и порядок — только по данным GitHub (R1, R3), строка «Эта сессия» — закреплённый дубликат (D12); индикатор Pull requests (R12 и сегодняшнее состояние «наблюдение включено») переезжает на иконку GitHub; индикатор Reviews остаётся на вкладке Reviews; «Open in session» — действие модалки |
| Review v3 | без изменений; меняются только переход «Choose a pull request» и пустые экраны Reviews: новые для проекта без GitHub-репозитория и для локального проекта без привязки и без активного аккаунта `gh` (D4) |
| Рабочие панели | Changes и Files становятся группой Code; `ChangedFilesButton` открывает Code |
| External Child Channel | вкладка Subagents становится подвкладкой Agents, `ChildPanel` не меняется |
| SSH-проекты | варианты аккаунта сведены в `connected` и `reviewConnected` (§7.2); оба логина — в слое (§7.3); шапка группы GitHub показывает аккаунт и «this computer» для чтения через этот компьютер |
| Набор компонентов | новые `Tabs` и варианты `Dialog size="wide"` и `size="full"`; DESIGN.md обновляет таблицу набора и «Not yet in the kit» |
| Тесты | обновляются `App.dom.test.tsx`, `shell/ProjectNavigation.dom.test.tsx`, `panels/SidePanels.dom.test.tsx`, `panels/SideTabs.dom.test.tsx`, `session/ActivityPanel.dom.test.tsx`, `reviews/ReviewsView.dom.test.tsx`, `lib/prefs.test.ts`, фикстуры `test/app-navigation.fixture.tsx`, `test/ssh-project.fixture.tsx`, `test/window-title.fixture.tsx`; новые (planned) — `src/github/*.test.ts(x)`, в том числе `src/github/workspace.test.ts` |
| Telegram, Hub | без изменений |

## 9. Критерии приёмки

| № | Критерий | Требование |
|---|---|---|
| AC1 | Меню окна проекта — ровно Sessions, Flows, Reviews, Metaproject; ⌘4 открывает Metaproject; ⌘5 ничего не делает | R1 |
| AC2 | Палитра содержит «Go to» для четырёх модулей и не содержит «Go to Pull requests» и «Go to Issues» | R1 |
| AC3 | Reviews в проекте без GitHub-репозитория объясняет причину без кнопки аккаунта; после явного отказа от привязки и в локальном проекте без привязки и без активного аккаунта `gh` — «GitHub is not connected» с «Choose an account»; в SSH-проекте с чтением через этот компьютер Reviews работает, пока есть аккаунт хоста, даже без `localGitHub`; при подключении «Choose a pull request» открывает группу GitHub на Pull requests, основной модуль остаётся Reviews | R2 |
| AC4 | Полоса видна при закрытой панели; нажатие на иконку открывает группу, повторное — закрывает панель; на Settings полосы нет | R3 |
| AC5 | При ширине панели 240px ряд подвкладок Session не переносится и прокручивается, выбранная подвкладка видна; Overview показывает разделы Info; запуски доступны из Schedules | R4 |
| AC6 | На Flows шапка Session называет сессию и даёт «Open in Sessions»; без сессии — пустой экран | R5 |
| AC7 | В заголовке нет кнопок Info, Activity, Terminal, Browser; Ctrl+\` и пункт меню Terminal переключают группу Terminal; команда терминала агента и `runInTerminal` открывают её при закрытой панели; «Details» индикатора контекста открывает Session · Overview | R6 |
| AC8 | При двух работающих subagents на иконке Session «2»; при пяти изменённых файлах на иконке Code «5», и на Flows значение сохраняется до следующего чтения; при запросе ревью на пользователя — отметка на иконке GitHub; у каждого счётчика есть текст для скринридера | R7 |
| AC9 | Каждая строка таблицы §7.2 проверена тестом для обоих условий: группа GitHub есть или нет, `reason` и `reviewReason` верны, включая две строки SSH с чтением через этот компьютер, где условия расходятся; при открытой группе потеря подключения закрывает панель | R8 |
| AC10 | PR попадает ровно в один раздел по §7.6; непрочитанный ответ не переносит PR в «Ждут вас»; subject сессии виден в строке «Эта сессия» и в своём разделе; «Остальные» свёрнут; у списка PR нет «Load more» | R9 |
| AC11 | Ссылка на PR в заголовке сессии открывает модалку без ↑/↓, модуль остаётся Sessions; Esc возвращает фокус на ссылку; запрос разрешения во время модалки виден поверх | R10 |
| AC12 | Issue из карточки Flow открывается модалкой с `IssueOriginDetail`, модуль остаётся Flows | R10 |
| AC13 | «Развернуть» на Issues с Project: перетаскивание меняет статус Project; выбор карточки открывает детали внутри доски, вторая модалка не появляется; ⌘F внутри модалки доски Pull requests фокусирует поиск | R11 |
| AC14 | Панель закрыта, группа GitHub не открывалась: чтение состояния наблюдения возвращает новый `lastSuccessAt`, снимок PR перечитывается, индикатор на иконке GitHub загорается | R12 |
| AC15 | Смена аккаунта проекта сбрасывает списки PR и issues и закрывает модалку элемента | R12 |
| AC16 | Каждая строка таблицы §5.2 переносится как указано; ширина панели сохраняется | R13 |
| AC17 | «Mention in chat» добавляет URL PR в черновик и закрывает модалку; без сессии кнопка недоступна с подсказкой | R14 |
| AC18 | Модалка, открытая из строки Pull requests, по ↓ показывает следующую строку того же списка | R10 |
| AC19 | Открытие PR, которого нет в снимке, показывает уведомление и «Open on GitHub» | R10 |
| AC20 | «Mark N as read» в модалке снимает отметку непрочитанных ответов в строке и гасит индикатор, если других причин нет | R12 |

## 10. Решения

| № | Решение | Статус |
|---|---|---|
| D1 | Верхний уровень панели — вертикальная полоса групп у правого края | принято владельцем 2026-12-12 |
| D2 | Полные доски Pull requests и Issues остаются в модалке «Развернуть» | принято владельцем 2026-12-12 |
| D3 | Группа GitHub скрыта полностью, пока GitHub не подключён | принято владельцем 2026-12-12 |
| D4 | Reviews остаётся в основном меню всегда, работает от `reviewConnected` и при ложном значении показывает пустой экран по `reviewReason` (§3.2); без GitHub-репозитория — без предложения выбрать аккаунт | принято владельцем 2026-12-12 |
| D5 | Пункты основного меню не скрываются по условию; клавиши ⌘1–⌘4 по позиции | принято владельцем 2026-12-12 |
| D6 | Кнопки Info, Activity, Terminal и Browser уходят из заголовка (пересматривает часть D-13 Desktop Client) | принято владельцем 2026-12-12 |
| D7 | Локальный проект без решения о привязке считается подключённым, если у `gh` есть активный аккаунт | принято владельцем 2026-12-12 |
| D8 | Раздел «Ждут вас» — только поля GitHub из `needsViewerAttention`; непрочитанные ответы — отметка строки и индикатор | принято владельцем 2026-12-12 |
| D9 | Запуски — внутри Schedules, без отдельной подвкладки Runs | принято владельцем 2026-12-12 |
| D10 | Новых клавиш для Session, Code и GitHub нет; переход через полосу и палитру | принято владельцем 2026-12-12 |
| D11 | Кнопка аккаунта GitHub уходит из Activity; аккаунт виден в футере композера, в шапке группы GitHub и в Project Settings | принято владельцем 2026-12-12 |
| D12 | Строка «Эта сессия» — закреплённый дубликат над разделами, а не раздел | принято владельцем 2026-12-12 вместе с трактовкой Review v2 R1: разделы и их порядок строятся только по полям GitHub, а закреплённая строка — копия, которая ничего не переставляет и не добавляет новый раздел |
| D13 | Ссылки на PR в тексте чата не меняются и открывают браузер | принято владельцем 2026-12-12 |

## 11. Требования ↔ разделы

| Требование | Разделы | Критерии |
|---|---|---|
| R1 | 3.2, 6.1, 6.2 | AC1, AC2 |
| R2 | 3.2, 7.2, 7.4 | AC3 |
| R3 | 3.3, 7.9 | AC4 |
| R4 | 3.3 | AC5 |
| R5 | 7.1 | AC6 |
| R6 | 3.4, 6.1, 6.3, 6.4, 7.4 | AC7 |
| R7 | 3.3, 7.1, 7.9 | AC8 |
| R8 | 7.2, 7.9 | AC9 |
| R9 | 7.5, 7.6 | AC10 |
| R10 | 7.4, 7.7 | AC11, AC12, AC18, AC19 |
| R11 | 7.8 | AC13 |
| R12 | 7.3 | AC14, AC15, AC20 |
| R13 | 5.1, 5.2 | AC16 |
| R14 | 7.7 | AC17 |
