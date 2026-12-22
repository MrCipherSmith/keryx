# Keryx Desktop: навигация, правая панель и GitHub
Version: 0.4.0

**Статус — implemented on `main` (stages 0–4); Stage 5 cleanup + built-app acceptance open.** Stages 0–4 shipped (kit, GitHub data layer, item modal, side rail, GitHub group / four main modules). Stage 5 removes leftover module wiring and records the operator checklist for a built Desktop app; that checklist is not filled until a person runs it. Owner two-week benefit note (PRD) stays empty until two weeks after Stage 4 is in a shipped Desktop build. Decisions D1–D13 and AC1–AC20 remain frozen (owner 2026-12-12); AC1–AC20 are covered by Desktop tests in CI — not by a built-app run unless the operator table says so.

## Назначение

В окне проекта четыре основных модуля (Sessions, Flows, Reviews, Metaproject). Pull requests и Issues живут в группе GitHub правой панели (пока GitHub подключён): компактные списки, детали в модалке поверх текущего экрана, полные доски в модалке «Развернуть». Правая панель — вертикальная полоса групп (Session, Code, Terminal, Browser, GitHub). Данные GitHub, опрос состояния наблюдения и индикатор Pull requests — в слое окна проекта; сам опрос GitHub по-прежнему делает keryx на хосте.

Пакет:

1. **Оставляет четыре основных модуля:** Sessions, Flows, Reviews, Metaproject.
2. **Перестраивает правую панель** в вертикальную полосу групп: Session, Code, Terminal, Browser и, при подключённом GitHub, GitHub. Между полосой и содержимым — не больше одного ряда подвкладок.
3. **Переносит Pull requests и Issues в группу GitHub** компактными списками; детали PR и issue открываются в модалке поверх текущего экрана, полные доски — в модалке «Развернуть».
4. **Выносит данные GitHub из экранов** в слой окна проекта, чтобы обновление списка PR после опроса и индикатор не зависели от того, что показано. Сам опрос GitHub по-прежнему делает keryx на хосте проекта.

## Документы

| Документ | Для кого и зачем |
|---|---|
| [PRD](prd.md) | Продукт и разработка. Проблема, пользователи, требования R1–R14, критерии выпуска и пользы, риски |
| [Спецификация](specification.md) | Разработка и QA. Текущее состояние по коду, целевая структура, настройки и их перенос, условие «GitHub подключён», слой данных, модалки, критерии приёмки AC1–AC20, решения D1–D13 |
| [План реализации](implementation-plan.md) | Команда поставки. Шесть этапов, каждый — отдельный PR, порядок и проверки |
| [Built-app acceptance](built-app-acceptance.md) | Оператор. Ручная проверка в собранном Desktop; таблица пуста, пока не прогнали |

## Область и не-цели

В области: macOS-приложение `apps/desktop` — основное меню окна проекта, заголовок окна, правая панель, представления Pull requests и Issues, переходы к PR и issue из сессии, Flows и Reviews.

Не входит:

- модель ревью и вкладка Reviews по существу — их ведут [Review v2](../keryx-desktop-review-v2/README.md) и [Review v3](../keryx-desktop-review-v3/README.md); пакет меняет только переход «Choose a pull request» и пустые экраны Reviews: новые для проекта без GitHub-репозитория и для локального проекта без привязки и без активного аккаунта `gh` (сегодня Reviews там рисуется как обычно);
- опрос GitHub наблюдением за PR — его по-прежнему делает keryx на хосте проекта;
- ссылки на PR в тексте чата — они по-прежнему открывают браузер;
- новые запросы к GitHub и новые возможности над PR и issues: списки и детали используют те же чтения и действия, что сегодня;
- содержимое вкладок Terminal, Browser, Changes, Files, Subagents, Tasks, Schedules и Runs — меняется только их место;
- левый список сессий, рельс проектов, Settings, Flows и Metaproject;
- новые горячие клавиши, кроме тех, что названы в спецификации;
- телеметрия использования;
- клиенты Hub и Telegram.

## Связанные модули

- [Keryx Desktop Client](../keryx-desktop-client/README.md) — решение D-13 о правой панели (Terminal и Browser, кнопки в заголовке, раскрытие панели по инструментам агента); пакет меняет его кнопки в заголовке.
- [Keryx Desktop: рабочие панели и внимание](../keryx-desktop-workspace-panels/README.md) — вкладки Changes и Files, которые здесь становятся группой Code.
- [Keryx Desktop Review v2](../keryx-desktop-review-v2/README.md) — Pull requests и Issues как срезы GitHub (R1, R3), раздельные индикаторы (R12), «Open in session».
- [Keryx Desktop Review v3](../keryx-desktop-review-v3/README.md) — вкладка Reviews и живая сессия раунда; не меняется.
- [Keryx External Child Channel](../keryx-external-child-channel/README.md) — дети сессии во вкладке Subagents, которая становится подвкладкой Agents.
- Код: `apps/desktop/src/shell/AppShell.tsx`, `apps/desktop/src/panels/SidePanel.tsx`, `apps/desktop/src/panels/sideSlots.ts`, `apps/desktop/src/lib/prefs.ts`, `apps/desktop/src/App.tsx`, `apps/desktop/src/review/ReviewBoard.tsx`, `apps/desktop/src/issues/IssuesBoard.tsx`, `apps/desktop/src/session/ActivityPanel.tsx`.
