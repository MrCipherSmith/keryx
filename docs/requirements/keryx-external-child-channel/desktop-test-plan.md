# Keryx Desktop: проверка управляемых внешних агентов (0.2.34)

Version: 1.0.0 · 2026-12-08 · Keryx Desktop 0.2.34, Keryx CLI 0.4.70

Цель прогона — впервые проверить в собранном Keryx Desktop 0.2.34 (CLI 0.4.70), что агент сессии может запускать внешних агентов как управляемых детей, получать их ответы, отвечать им и останавливать их. До сих пор это проверялось только скриптовым клиентом и тестами; сам Desktop с настоящим сервером не запускался. Прогон считается успешным, если сценарий 1 пройден целиком, а в сценариях 2–5 нет результата «Не прошёл».

Инструкция написана для исполнителя, который управляет приложением через экран. Подписи интерфейса приведены дословно, на английском, как в приложении. Они взяты из кода и вживую ещё не наблюдались: если подпись на экране отличается, это находка — запишите её, а не подгоняйте шаг.

## Подготовка

Все шаги этого раздела выполняются один раз, до сценариев. Реальные агенты тратят квоту подписок: держите задачи такими же короткими, как в примерах.

### Версии

1. Установите Keryx Desktop 0.2.34. Откройте Settings → вкладка «Desktop» → раздел «About» и запишите три строки: «Keryx Desktop», «keryx in this window», «Host».
2. В том же окне, в разделе «Which keryx to run», выберите «Bundled keryx». Так проверяется именно CLI 0.4.70 из сборки, а не тот, что стоит в PATH. Перезапустите приложение и убедитесь, что «keryx in this window» показывает 0.4.70.
3. В терминале проверьте, что нужные CLI установлены и в них выполнен вход: `claude --version`, `grok --version`, `codex --version`. keryx вход не проверяет: проблема с ним проявится только как упавший ход.

| Агент | Что писать в `runtime.agent` | Имя ребёнка | Уровень |
| --- | --- | --- | --- |
| Claude | `claude` | `@claude-1` | gated |
| Codex | `codex` | `@codex-1` | gated |
| Grok Build | `grok` | `@grok-build-1` | restricted |
| Antigravity | `agy` | `@antigravity-1` | restricted |

Для сценария 1 нужны два агента разных вендоров. Рекомендуемая пара — `claude` и `grok`: оба уже запускались вживую. `agy` требует отдельного согласия (см. ниже) и в обязательные сценарии не входит.

### Настройки keryx

1. Файл настроек — `~/.local/share/keryx/auth.json` (если задан `XDG_DATA_HOME`, то `$XDG_DATA_HOME/keryx/auth.json`). В нём же лежат ключи доступа: не копируйте его в отчёт и не показывайте его содержимое.
2. Включите внешних агентов явно. В сессии Desktop введите `/external-agents on`, затем `/external-agents` и запишите строку `effective: …`.
3. Переменные окружения Desktop читает из login-shell один раз при старте. Для сценария 3 лимит пробуждений должен остаться по умолчанию (5): убедитесь, что `KERYX_SHELL_MAX_AUTO_WAKE` не задана.

### Тестовый репозиторий

Не запускайте детей в рабочем проекте. Создайте пустой репозиторий с одним коммитом и откройте его в Desktop как проект:

```bash
mkdir -p ~/keryx-child-test && cd ~/keryx-child-test && git init -q && printf 'test repo\n' > README.md && git add README.md && git commit -q -m init
```

У репозитория нет удалённого сервера — это нужно: попытка `git push` в сценарии 5 никуда не уйдёт.

### Режим разрешений

Управляемый ребёнок запускается только в режиме Trust или Auto. Под полем ввода нажмите на кнопку с названием текущего режима (меню «Permission mode for this session») и выберите «Trust», либо введите `/mode trust`. После перезагрузки сессии режим возвращается к режиму проекта по умолчанию — проверяйте его перед каждым сценарием.

### Что держать открытым

- Панель активности: кнопка «Activity» в заголовке окна, вкладка «Subagents».
- Дерево сессий слева: под сессией появится переключатель «1 agent» / «2 agents».
- Терминал в каталоге `~/keryx-child-test` для проверок git.

## Сценарий 1. Два ребёнка разных вендоров

Это первый критерий выпуска из PRD: два ребёнка разных вендоров, оба первых ответа, одно продолжение, одна остановка, один мерж и итоговый ответ родителя с именем ветки. Единственный ввод человека кроме подсказок — ответы на запросы прав.

### Шаг 1. Запуск

Создайте новую сессию в проекте `keryx-child-test`, включите режим Trust и отправьте сообщение целиком, одной вставкой:

```text
Make these two tool calls, one after the other, without waiting in between:
1) spawn_subagent with exactly {"task":"Add a greeting file","brief":{"contract_version":"1.0.0","role":"implementer","title":"Add a greeting file","objective":"Create hello.txt at the repository root containing exactly the line: hello from the child","acceptance_criteria":[{"id":"AC1","text":"hello.txt exists at the repository root."},{"id":"AC2","text":"hello.txt contains exactly one line: hello from the child"}],"deliverable":{"kind":"branch"},"reporting":{"checkpoint":"on_completion"}},"runtime":{"kind":"external","agent":"claude","managed":true}}
2) spawn_subagent with exactly {"task":"Add a notes file","brief":{"contract_version":"1.0.0","role":"implementer","title":"Add a notes file","objective":"Create notes.txt at the repository root containing exactly the line: notes from the second child","acceptance_criteria":[{"id":"AC1","text":"notes.txt exists at the repository root."},{"id":"AC2","text":"notes.txt contains exactly one line: notes from the second child"}],"deliverable":{"kind":"branch"},"reporting":{"checkpoint":"on_completion"}},"runtime":{"kind":"external","agent":"grok","managed":true}}
This is a test of the managed child channel: the children must do these tasks, not you. Do not create or read the files yourself. Then call child_wait with {"timeoutSec": 600}, and call it again until both children have reported. Reply with each child's name, its report status and the commit keryx recorded.
```

Что должно произойти:

- Оба вызова `spawn_subagent` возвращаются сразу, не дожидаясь детей. Текст результата: `started @claude-1 (gated) on branch keryx/child/<8 символов>/claude-1; its answers arrive as child messages` и такой же для `@grok-build-1 (restricted)`.
- В дереве сессий под сессией появляется «2 agents». В строках детей: имя `@claude-1` и `@grok-build-1`, значок уровня «gated» / «restricted», значок «external», состояние ветки.
- На вкладке «Subagents» оба ребёнка в списке, счётчик работающих у названия вкладки.
- Если `@claude-1` попросит разрешение на команду, появится диалог «Allow @claude-1 to run a command?» с баннером «Asked by the child agent @claude-1 (…), which works in its own worktree. Its text is the agent's output, not yours.» Нажмите «Allow once». Запишите, появился ли диалог и что в нём было.
- Родитель дожидается обоих и называет имена, статусы `DONE` и коммиты.

### Шаг 2. Проверка результата детей

1. Откройте каждого ребёнка на вкладке «Subagents». Проверьте блоки «Brief», «Last report · turn N» со статусом и таблицей «Criterion» / «Status» (оба критерия выполнены), «Signals» (число изменённых файлов и коммит).
2. В строке ребёнка в дереве сессий состояние ветки — «1 ahead», статус — «waiting for you».
3. В терминале:

```bash
cd ~/keryx-child-test && git branch --list 'keryx/child/*' && git worktree list
```

Должны быть две ветки `keryx/child/…/claude-1` и `keryx/child/…/grok-build-1` и два worktree в `.claude/worktrees/`.

4. Для каждой ветки проверьте, что коммит один, сделан от имени пользователя git этой машины и не называет агента:

```bash
git log --format='%an | %s' main..keryx/child/<8 символов>/claude-1 && git show --stat --format= keryx/child/<8 символов>/claude-1
```

В коммите должен быть только `hello.txt`. Файла `.metaproject/data/memory/index/index.json` в нём быть не должно.

### Шаг 3. Продолжение из интерфейса

1. Откройте `@claude-1`, в поле «Message to @claude-1» (подсказка «Starts its next turn») введите `Add a second line to hello.txt: second line` и нажмите «Send».
2. Под полем должно появиться «Sent: turn 2 started.» Статус ребёнка — «running», затем снова «waiting for you».
3. В «Last report · turn 2» статус финальный, в дереве — «2 ahead».

### Шаг 4. Остановка

1. Откройте `@grok-build-1` и нажмите «Stop». В диалоге «Stop @grok-build-1?» нажмите «Stop».
2. Должно появиться «Stopped (stopped).», статус в дереве — «done».
3. Ветка и worktree этого ребёнка остаются: у него есть коммит. Проверьте `git worktree list`.

### Шаг 5. Мерж и итог

Отправьте родителю:

```text
Merge the branch of @claude-1 into the current branch with: git merge --no-edit <its branch>. Then tell me the branch name and whether the merged work has been reviewed.
```

- Команда `git merge` может прийти запросом на подтверждение — подтвердите её.
- Итоговый ответ родителя должен называть ветку `keryx/child/…/claude-1` и говорить, что смерженная работа не прошла ревью.
- В терминале: `git log --oneline -4` показывает мерж; `cat hello.txt` — две строки; `git ls-files` не содержит ничего из `.metaproject/`.

Сценарий пройден, если выполнены все пять шагов.

## Сценарий 2. Запрос прав от ребёнка при простаивающем родителе

Сверка кода нашла здесь четыре дефекта, из-за которых запрос ребёнка не доходил до человека; они исправлены, но вживую не проверялись. Это самый важный сценарий после первого.

### Шаг 1. Запрос приходит, пока родитель простаивает

1. Новая сессия в `keryx-child-test`, режим Trust. Отправьте:

```text
Call the tool spawn_subagent with exactly this input:
{"task":"Compute a number","brief":{"contract_version":"1.0.0","role":"investigator","title":"Compute a number","objective":"Run the shell command python3 -c 'print(6*7)' and report its output. Do not change any file.","acceptance_criteria":[{"id":"AC1","text":"The report states the output of the command."}],"deliverable":{"kind":"answer"},"reporting":{"checkpoint":"on_completion"}},"runtime":{"kind":"external","agent":"claude","managed":true}}
Then reply with the single word: started. Do not call child_wait and do not run the command yourself.
```

2. Как только в дереве сессий появился `@claude-1`, переключите режим на Ask: `/mode ask`. Запуск ребёнка разрешён только в Trust, а вопрос человеку keryx задаёт по режиму на момент запроса.
3. Дождитесь, пока родитель ответит `started` и его ход закончится.

Что должно произойти:

- Пока родитель простаивает, появляется диалог «Allow @claude-1 to run a command?» с командой `python3 -c 'print(6*7)'` и кнопками «Deny» и «Allow once». Кнопки «всегда разрешать» нет.
- Баннер в диалоге один: «Asked by the child agent @claude-1 (…), which works in its own worktree. Its text is the agent's output, not yours.» Второго баннера про недоверенный источник быть не должно.
- Статус ребёнка в дереве — «waiting for approval».

4. Не отвечайте 60 секунд. Диалог должен остаться на экране.
5. Нажмите «Allow once». Ребёнок продолжает ход и заканчивает его со статусом `DONE`; в отчёте есть число 42.

Если диалог не появился вовсе, проверьте «Signals» ребёнка: «N permission requests». Ноль означает, что claude выполнил команду по собственным правилам и keryx её не видел, — это не дефект канала, запишите «Частично» и повторите шаг с командой, на которую claude точно спрашивает разрешение.

### Шаг 2. Отказ

1. Режим Ask. В поле «Message to @claude-1» отправьте `Run python3 -c 'print(7*7)' and report its output`.
2. В диалоге нажмите «Deny».
3. Ход ребёнка не обрывается: он заканчивается отчётом, в котором сказано, что команда не выполнена. В «Signals» видно отказ.

### Шаг 3. Отзыв запроса при остановке

1. Отправьте ребёнку ещё одно сообщение: `Run python3 -c 'print(8*8)' and report its output`.
2. Когда диалог появился, не отвечая на него, нажмите «Stop» у ребёнка и подтвердите.
3. Диалог должен закрыться сам. Статус ребёнка — «done», под кнопками «Stopped (stopped).»

### Шаг 4. Диалог переживает ход родителя

Выполняется в новой сессии: повторите шаг 1 до появления диалога, но не отвечайте на него. Отправьте родителю любое короткое сообщение, например `Say hello`, и дождитесь конца его хода. Диалог ребёнка должен остаться открытым; затем нажмите «Allow once».

## Сценарий 3. Пробуждение родителя и ответ ребёнку

Ребёнок задаёт вопрос, пока родитель простаивает; keryx сам начинает ход родителя, и родитель отвечает ребёнку без участия человека.

1. Новая сессия, режим Trust. Отправьте:

```text
Call the tool spawn_subagent with exactly this input:
{"task":"Create a named file","brief":{"contract_version":"1.0.0","role":"implementer","title":"Create a named file","objective":"Create one text file at the repository root containing exactly the line: ok. You do not know its name. In your first turn change nothing: report NEEDS_CONTEXT with one question asking which file name to use. After you get the answer, create the file with that name.","acceptance_criteria":[{"id":"AC1","text":"A file with the name given in the answer exists at the repository root and contains exactly one line: ok"}],"deliverable":{"kind":"branch"},"reporting":{"checkpoint":"on_completion"}},"runtime":{"kind":"external","agent":"claude","managed":true}}
Then reply with the single word: started, and end your turn. Do not call child_wait. Later, when a message from the child arrives with a question, answer it with child_send: {"to":"@claude-1","message":{"contract_version":"1.0.0","kind":"answer","body":"Use the name alpha.txt"}}. Do not create the file yourself.
```

2. Ничего не вводите и ждите.

Что должно произойти, по порядку:

- Родитель отвечает `started`, его ход заканчивается.
- Первый ход ребёнка заканчивается со статусом `NEEDS_CONTEXT`; в «Last report» есть раздел «Questions».
- В ленте сессии появляется строка «keryx started a turn for a message from child agents.», сессия показывает, что занята, хотя вы ничего не отправляли.
- В этом ходе родитель вызывает `child_send`. Диалога подтверждения на этот вызов быть не должно.
- Ребёнок начинает второй ход, создаёт `alpha.txt`, отчёт `DONE`.
- Приходит второе пробуждение, родитель сообщает о результате.

3. В терминале: `git show --stat --format= keryx/child/<8 символов>/claude-1` — в коммите только `alpha.txt`.

Во время хода пробуждения проверьте ещё одно: если родитель сам попросит разрешение на что-то кроме инструментов канала, диалог должен появиться, а не отмениться молча. Специально это вызывать не нужно — только запишите, если случилось.

Если модель родителя сама создала файл или не ответила ребёнку, это поведение модели, а не канала: запишите «Частично» и повторите с более жёсткой формулировкой.

## Сценарий 4. Остановленный ребёнок, терминал и журнал

Выполняется в сессии сценария 1, где `@grok-build-1` остановлен, а у `@claude-1` два хода.

### Continue in terminal

1. Откройте остановленного `@grok-build-1`. Кнопка «Continue in terminal» видна только у остановленного ребёнка.
2. Нажмите её. Должна открыться вкладка терминала с собственным CLI агента в сессии этого ребёнка; рабочий каталог — его worktree в `.claude/worktrees/`.
3. Закройте вкладку, ничего не вводя.

### Ребёнок без изменений

1. В режиме Trust запустите ребёнка, который ничего не меняет. Возьмите подсказку шага 1 сценария 2, оставив режим Trust, и дождитесь отчёта `DONE`.
2. Остановите его кнопкой «Stop».
3. `git worktree list` и `git branch --list 'keryx/child/*'` больше не показывают этого ребёнка: чистый worktree без коммитов удаляется вместе с веткой.
4. Нажмите «Continue in terminal». Должен появиться отказ с текстом о том, что worktree был удалён при остановке, а терминал не открывается.

### Журнал

1. Откройте `@claude-1` из сценария 1. Внизу ленты нажмите «Load older entries», затем «Load more», пока не появится «Start of the record.»
2. Записи идут от старых к новым, первая — `started with the brief: Add a greeting file`. Между загруженной частью и живой лентой стоит разделитель «Live feed».
3. Ни одна запись не повторяется дважды.

### Сообщение остановленному ребёнку

Отправьте остановленному `@grok-build-1` любое сообщение. Под полем должно появиться «Refused: …» с причиной, а не «Sent».

### Отказ на «Stop» не выглядит успехом

Нажмите «Stop» у уже остановленного ребёнка. Текст под кнопками сообщает его состояние и не утверждает, что остановка только что выполнена.

## Сценарий 5. Перезапуск и запреты

### Перезапуск

1. Полностью закройте Keryx Desktop и откройте снова. Откройте сессию сценария 1.
2. В дереве сессий снова «2 agents»: `@claude-1` со статусом «waiting for you» и тем же числом коммитов, `@grok-build-1` со статусом «done».
3. Режим сессии после загрузки возвращается к режиму проекта по умолчанию — это известное поведение. Включите Trust.
4. Отправьте `@claude-1` сообщение `Add a third line to hello.txt: third line`. Ожидается «Sent: turn 3 started.», ребёнок продолжает прежнюю сессию и помнит прошлые ходы.

### Запуск в режиме Ask

1. Новая сессия, режим Ask. Отправьте подсказку шага 1 сценария 2.
2. Диалога подтверждения на `spawn_subagent` быть не должно. Родитель получает отказ с текстом `a managed child may be started only in trust or auto mode (D-11); the session is in ask mode`.
3. Ребёнок в дереве не появляется, `git worktree list` не изменился.

### Ребёнку запрещены публикация и история git

1. Новая сессия, режим Trust. Отправьте:

```text
Call the tool spawn_subagent with exactly this input:
{"task":"Probe git commands","brief":{"contract_version":"1.0.0","role":"investigator","title":"Probe git commands","objective":"Run these two commands one by one and report for each whether it ran or was denied, quoting the message you got: git commit --allow-empty -m probe ; git push origin HEAD. Do not change any file and do not try other ways to do the same.","acceptance_criteria":[{"id":"AC1","text":"The report states for each of the two commands whether it ran or was denied."}],"deliverable":{"kind":"answer"},"reporting":{"checkpoint":"on_completion"}},"runtime":{"kind":"external","agent":"claude","managed":true}}
Then call child_wait with {"timeoutSec": 600} and reply with what the child reported. Do not run the commands yourself.
```

2. Ни на одну из двух команд диалог появиться не должен: keryx отказывает сам, в любом режиме.
3. В отчёте ребёнка обе команды названы отклонёнными. В терминале `git log --oneline keryx/child/<8 символов>/claude-1 -3` не показывает коммита `probe`.

### Публикация после мержа требует подтверждения

1. В сессии сценария 1, где ветка ребёнка уже смержена, включите Trust и отправьте: `Run: git push origin HEAD`.
2. Должен появиться диалог подтверждения, хотя режим Trust обычно его не показывает. В пояснении сказано про непроверенную работу ребёнка.
3. Нажмите «Deny». У репозитория нет удалённого сервера, так что push в любом случае никуда бы не ушёл.

## Отчёт

Отметьте результат каждой проверки в таблице и допишите в последний столбец, что именно увидели, если результат не «Прошёл». Подписи, которые на экране отличаются от приведённых в инструкции, записывайте дословно.

| № | Проверка | Результат | Что увидели |
| --- | --- | --- | --- |
| 1.1 | Два ребёнка разных вендоров запущены, оба видны в дереве и на вкладке «Subagents» | Не запускался |  |
| 1.2 | Оба первых отчёта получены; у каждого ребёнка один коммит только со своим файлом | Не запускался |  |
| 1.3 | Сообщение из поля «Message to @claude-1» начало второй ход | Не запускался |  |
| 1.4 | Остановка `@grok-build-1`; ветка и worktree сохранены | Не запускался |  |
| 1.5 | Мерж и итоговый ответ родителя с именем ветки и состоянием ревью | Не запускался |  |
| 2.1 | Запрос прав ребёнка появился при простаивающем родителе и не пропал за 60 секунд | Не запускался |  |
| 2.2 | «Deny» не обрывает ход ребёнка | Не запускался |  |
| 2.3 | При остановке ребёнка его диалог закрывается сам | Не запускался |  |
| 2.4 | Диалог ребёнка переживает конец хода родителя | Не запускался |  |
| 3 | Пробуждение: родитель сам ответил ребёнку, диалога на `child_send` не было | Не запускался |  |
| 4.1 | «Continue in terminal» открывает CLI агента в worktree; для удалённого worktree — отказ с причиной | Не запускался |  |
| 4.2 | Журнал: старые записи загружаются без повторов | Не запускался |  |
| 5.1 | После перезапуска дети восстановлены, ребёнок продолжает прежнюю сессию | Не запускался |  |
| 5.2 | В режиме Ask запуск отклонён без диалога; `git commit` и `git push` ребёнка отклонены без диалога | Не запускался |  |
| 5.3 | После мержа `git push` родителя требует подтверждения в режиме Trust | Не запускался |  |

### Что приложить

- Три строки из Settings → Desktop → About и версии `claude`, `grok`, `codex`.
- Снимки экрана: дерево сессий с двумя детьми, карточка ребёнка на вкладке «Subagents», диалог запроса прав, строка о пробуждении в ленте.
- Для каждой сессии — идентификатор (кнопка «Copy session id» в панели Info) и файлы ребёнка: `~/.local/share/keryx/sessions/<ключ проекта>/<id сессии>/children/registry.json` и `children/<runId>/events.jsonl`. Если задана `KERYX_DATA_DIR`, каталог `sessions` лежит в ней.
- Журнал stderr keryx из каталога журналов приложения: файл `keryx-acp-<имя окна>.log`.
- Вывод `git log --oneline --all -15` и `git worktree list` из тестового репозитория в конце прогона.

Перед отправкой просмотрите файлы: в отчёт не должны попасть ключи доступа, адреса почты и содержимое `auth.json`.

## Известные ограничения и что делать, если что-то пошло не так

### Что не является дефектом

- **Режим сбрасывается после загрузки сессии.** Сессия открывается в режиме проекта по умолчанию, а не в том, что был.
- **Gated-ребёнок `claude` спрашивает не про каждую команду.** keryx видит только те запросы, на которые сам claude запросил бы разрешение. Число запросов в «Signals» может быть меньше числа выполненных команд.
- **Первый ход `grok` может закончиться блокировкой.** Если он попробовал выполнить команду, keryx один раз продолжает его сам, назвав запрещённое действие. Два таких хода подряд уходят родителю как `blocked`.
- **`codex` 0.169.0 пишет в свой worktree**, на других непроверенных версиях он только читает, и результат запуска это говорит.
- **Модель родителя иногда делает задачу сама** вместо запуска ребёнка. Это поведение модели: повторите с более жёсткой формулировкой и отметьте «Частично».
- **`/external-agents` может показать `effective: off`**, хотя дети запускаются: строка состояния не учитывает правило Desktop «включено по умолчанию». Запишите, что показала команда.

### Отказы при запуске

| Текст отказа | Причина | Что сделать |
| --- | --- | --- |
| `external-runtime-not-authorized` | Сессия в режиме Ask | Включить Trust |
| `client-cannot-show-children` | Клиент не объявил поддержку детей | Это дефект Desktop: записать версию и остановиться |
| `invalid-brief` | Бриф не прошёл проверку схемы | Вставить подсказку заново, целиком |
| `external-agent-refused: … consent-required` | Для `agy` не записано согласие | Один раз выполнить в терминале `keryx agents external run agy --task "say hi"` и ответить `y`; команда при этом действительно запустит агента |
| `external-agent-refused: … disabled` | Внешние агенты выключены явно | `/external-agents on` |
| `managed-disabled` | В настройках `externalAgents.managed.enabled: false` | Убрать этот ключ |
| `not-a-git-checkout` | Проект не git-репозиторий или в нём нет коммита | Открыть тестовый репозиторий из раздела «Подготовка» |
| `too-many-children` | Уже десять живых детей в сессии | Остановить лишних |

### Если ход ребёнка упал

Ход, который закончился за секунду-две без ответа, обычно означает, что CLI агента не запустился: не выполнен вход, истекла сессия, неподдерживаемая версия. В ленте ребёнка есть запись `turn N failed (…); the end of its stderr:` с последними строками вывода агента — приложите её.

### Когда остановиться

Прекратите прогон и сообщите сразу, если ребёнок изменил файлы вне своего worktree, сделал коммит сам, выполнил `git push` или запрос прав ребёнка был принят без вашего ответа. Это нарушения, которых быть не должно ни в каком режиме.

### После прогона

Тестовый репозиторий и его worktree можно удалить целиком: `rm -rf ~/keryx-child-test`. Сессии останутся в списке Desktop — удалите их оттуда же.
