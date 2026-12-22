# План реализации · Навигация, правая панель и GitHub
Version: 0.4.0

**Статус — stages 0–4 on `main`; Stage 5 cleanup in progress.** Этапы 0–4 слиты (kit, слой GitHub, модалка элемента, полоса групп, группа GitHub / четыре модуля). Этап 5: уборка мёртвого wiring после этапа 4, чеклист ручной приёмки в собранном приложении ([built-app-acceptance.md](built-app-acceptance.md)), обновление статуса пакета. Решения D1–D13 ([спецификация §10](specification.md#10-решения)) и критерии AC1–AC20 заморожены владельцем 2026-12-12; этап, которому понадобится другое решение, сначала получает новое решение владельца в §10.

## Порядок и зависимости

```text
Этап 0  Набор компонентов ─┐
Этап 1  Слой данных GitHub ─┼─> Этап 2  Модалка элемента ─┐
                            └─> Этап 3  Полоса групп ─────┴─> Этап 4  Группа GitHub, 4 модуля ─> Этап 5  Уборка и приёмка
```

- Этапы 0 и 1 независимы и могут идти параллельно.
- Этап 2 зависит от 0 (`Dialog size="wide"`) и 1 (`open`, обратные вызовы деталей).
- Этап 3 зависит от 0 (`Tabs`); от этапов 1 и 2 не зависит.
- Этап 4 зависит от 1, 2 и 3: только после него Pull requests и Issues уходят из меню. До этапа 4 пользователь не теряет ни одного пути к PR и issue.
- Каждый этап — отдельный PR в `main`, каждый оставляет приложение рабочим.

## Этап 0 — Набор компонентов

- `Tabs` в `src/components/` и блок в `styles/components.css`; выбранная вкладка по `aria-selected` (DESIGN.md, правило 4); ряд не переносится и прокручивается по горизонтали, выбранная вкладка остаётся видимой.
- Варианты `Dialog size="wide"` и `size="full"` (§7.7, §7.8).
- Раздел в `kit.gallery.tsx` для каждого, в двух темах; DESIGN.md: таблица набора и «Not yet in the kit».
- Существующие экраны на `Tabs` не переводятся — это не цель пакета.

Требования: опора для R4, R10, R11.

## Этап 1 — Слой данных GitHub (R12)

- `src/github/workspace.tsx`: провайдер окна проекта с `connected`, `reason`, `reviewConnected`, `reviewReason` (§7.2), `account`, обоими логинами (`viewers.board`, `viewers.review`), `pulls`, `issues`, `watcher`, `pullsIndicator`; `open` и `openBoard` пока переключают на сегодняшние экраны.
- Чтение состояния наблюдения (60 с, 15 с при открытом диалоге, при фокусе и возврате видимости) и перечитывание снимка при новом `lastSuccessAt` переезжают из `review/ReviewWatcher.tsx` и `ReviewBoard` в слой; `ReviewWatcher` остаётся переключателем и диалогом и сообщает слою `setDialogOpen` и `applyResult`. Опрос GitHub в Desktop не добавляется — его по-прежнему делает keryx на хосте.
- Индикатор Pull requests считается в слое по сегодняшней формуле (`ReviewBoard.tsx:484, 498–542`), с `carriedAttention` и подпиской на прочитанные ответы.
- Обратные вызовы `ReviewDetail` (`onDiscussionLoaded`, `onRunSnapshot`, `onRefreshBoard`, `onAccessLost`) идут в слой.
- `ReviewBoard` и `IssuesBoard` получают данные из слоя; снимок issues хранится между посещениями и перечитывается при каждом показе, как сегодня.
- Состояние аккаунта (`githubAccount`, SSH-варианты, `localGitHub`) переезжает из `ProjectWindow` в слой; Reviews, карточки ревью сессии, работа по issue, Project Settings и Settings → Integrations читают его из слоя.
- Интерфейс не меняется.

Проверка: `cd apps/desktop && bun test src/github src/review src/issues src/App.dom.test.tsx` в CI; тесты уровня слоя, без интерфейса: обе таблицы условий §7.2; индикатор слоя загорается после перечитывания снимка без смонтированной доски; смена аккаунта сбрасывает снимки слоя; отметка ответов прочитанными в хранилище гасит индикатор слоя. Критерии AC14, AC15 и AC20 наблюдаемы позже — на этапах 4, 2 и 4.

## Этап 2 — Модалка элемента и переходы (R10, R14)

- `src/github/GitHubItemModal.tsx`: PR (содержимое `ReviewDetail`), issue (`IssueDetail`), origin (`IssueOriginDetail`); ↑/↓ только из строки списка, Esc, возврат фокуса, порядок с `PermissionDialog` и `AskUserDialog`; уведомление для PR, которого нет в снимке.
- `ReviewDetail` и `IssueDetail` получают режим без собственной рамки.
- Места вызова из таблицы §7.4 для PR и issue переводятся на `open`, кроме «Choose a pull request» (до этапа 4 оно ведёт на экран Pull requests).
- «Mention in chat».
- Экраны Pull requests и Issues остаются; детали на них открываются, как сегодня.

Проверка: `cd apps/desktop && bun test src/github src/App.dom.test.tsx` в CI; AC11, AC12, AC15, AC17, AC19.

## Этап 3 — Полоса групп (R3–R7, R13)

- `src/panels/SideRail.tsx`, `src/panels/sideGroups.ts`; `SidePanel.tsx` рисует шапку группы и `Tabs`.
- `ActivityPanel` делится на подвкладки Agents, Tasks, Schedules (запуски внутри Schedules); Info становится Overview; кнопка аккаунта GitHub уходит из Activity (D11).
- `sideSlots.ts`: слоты по подвкладкам, `setChangedFiles`; условие чтения рабочей копии (`useCheckoutStatus`) расширяется на открытые Session · Overview и Code (§7.1).
- Все места, которые пишут или читают `sidePanel` (таблица §7.4: `panelBus.ts`, `streamTabs.ts`, `SessionView.tsx`, `SidePanel.tsx`, `GitStatus.tsx`), переходят на `openSideGroup` и сравнение группы с подвкладкой.
- `prefs.ts`: поля §5.1 и перенос §5.2.
- `AppShell.tsx`: убрать `InfoToggle`, `ActivityToggle`, `SideToggles`; `onMenuPanel` и `sidePanelShortcut` вызывают `toggleSideGroup`; `fitSidePanelWidth` вычитает полосу групп.
- Группа GitHub на этом этапе не показывается.

Проверка: `cd apps/desktop && bun test src/panels src/session src/lib/prefs.test.ts src/shell src/App.dom.test.tsx` в CI; AC4–AC8, AC16.

## Этап 4 — Группа GitHub и четыре модуля (R1, R2, R8, R9, R11)

- `src/github/GitHubPanel.tsx`, строки PR и issue, разделы и строка «Эта сессия» по §7.6, шапка с аккаунтом и «Развернуть».
- `src/github/GitHubBoardModal.tsx` с `ReviewBoard` и `IssuesBoard`; проверки `overlayOpen()` доски не учитывают саму модалку доски (§7.8).
- Иконка GitHub на полосе по `connected`; индикатор Pull requests — на ней.
- Пустые экраны Reviews по `reviewReason` (§3.2); `issue-origin` при чтении через этот компьютер проверяет `reviewConnected` (§7.4).
- `PROJECT_VIEWS` и `View` без `review` и `issues`; палитра §6.2; «Choose a pull request» → `openSideGroup("github", "pulls")`; кнопка аккаунта в заголовке — только на Reviews.
- Экраны Pull requests и Issues удаляются из `App.tsx`.
- CHANGELOG: ⌘4 теперь Metaproject, ⌘5 и ⌘6 свободны, где теперь Pull requests и Issues.

Проверка: `cd apps/desktop && bun test src` в CI; AC1–AC3, AC9, AC10, AC13, AC14, AC18, AC20.

## Этап 5 — Уборка и приёмка

- Удалить неиспользуемые состояния `App.tsx` (`workView` для `review` и `issues`, `reviewFocus`, `issueOrigin` как основной модуль). После этапа 4 эти поля в `App.tsx` уже сняты; остаток — мёртвый `origin` / `onCloseOrigin` в `IssuesView` (origin ушёл в `GitHubItemModal`).
- Проверить вручную в собранном приложении (чеклист: [built-app-acceptance.md](built-app-acceptance.md)): локальный проект с привязкой, без привязки, после отказа от привязки, проект без GitHub-репозитория, SSH-проект с аккаунтом на хосте, SSH-проект с чтением через этот компьютер. Строки чеклиста заполняет оператор; агент не отмечает AC по CI.
- Обновить статус пакета и roadmap по факту.

## Проверки каждого этапа

- Тесты Desktop — в CI (`cd apps/desktop && bun test src`), сборка с проверкой типов — `cd apps/desktop && bun run build`.
- Каждый PR перечисляет, какие AC он закрывает, и что не проверено в собранном приложении.

## Приёмка

Запись владельца через две недели после выпуска этапа 4 (PRD, «Как оценить пользу после выпуска»): приходилось ли искать вкладку панели; приходилось ли возвращаться в сессию после перехода к PR или issue. Пока пусто — см. раздел Owner two-week note в [built-app-acceptance.md](built-app-acceptance.md).
