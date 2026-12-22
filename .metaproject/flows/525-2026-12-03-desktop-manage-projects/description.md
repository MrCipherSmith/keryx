# Manage local and SSH projects in Keryx Desktop

Status: draft
Source: user description (origin: human-request)

## Problem

The project bar accumulates local and SSH entries, including checkouts used once for testing. The welcome screen can hide an item from recents, while the sidebar menu can remove a different entry from the bar. The title-bar menu opens settings for the active project. There is no shared view where users can find a saved project, see whether it is open, change its configuration, and remove it from Desktop.

## Expected Outcome

Desktop has a Projects tab in Settings and a Manage Projects command in the title-bar project menu. The tab groups saved local and SSH projects and offers per-project actions to open, rename, configure, and remove them. The existing Project Settings command remains the shortcut for the current project.

## Outcome criteria

- Запрос (дословно): «Нужно реализовать страницу где можно менеджить проекты.» (source: Codex chat, 2026-12-03)
- Эффект (формализация агента): пользователь управляет локальными и SSH-проектами из одного списка, включая конфигурацию и удаление записей.
- Как наблюдать (предложение агента): открыть Projects через Settings и меню проекта, изменить имя тестового SSH-проекта, удалить запись, перезапустить Desktop и повторно добавить ту же папку.

## Out of Scope

- Deleting project folders, Git data, sessions or Flows from disk.
- Managing SSH keys, Git credentials or the server's projects outside the Desktop app.
