# Implementation Plan

Status: ready

## Approach

The setting lives in Desktop's `settings.json` (`assistantAutostart`, default false) with its own narrow setter, like the change review's options, so the Settings form never reverts it. The launch runs in the Rust host's `setup`, which runs once per process whatever the number of windows: it reads the setting and, when on, runs the existing `SettingsAction::Start` through the same `run_action` the Start button uses, on a background thread. Failures are logged to stderr. A toggle in Settings -> Assistant (own section, below the relay switch) saves through the narrow setter.

## Steps

1. settings.rs: `assistant_autostart` field, preserved by `set_settings`, `settings_set_assistant_autostart` command.
2. assistant.rs: extract `run_action`, add `autostart_action` (the gate) and `autostart`; call it from lib.rs setup.
3. Frontend: `settingsSetAssistantAutostart`, `AssistantSettingsApi.autostart/setAutostart`, `AutostartSection`.
4. Tests (Rust gate and persistence, DOM toggle), CHANGELOG line.

## Risks

- A slow `assistant start` (30 s timeout) runs on its own thread, so it cannot delay start-up.
- Not verified in a real launched app.
