# Flow Journal

- 2026-12-22T09:47:23.130Z - flow created
- 2026-12-22T09:47:51.201Z - frozen: 4 criteria; checksum recorded
- 2026-12-22T09:47:51.568Z - started
- 2026-12-22T10:06:58.952Z - ac-updated: AC3: "Keryx Desktop carries ask and stop to an already open project view and returns the view's result unchanged to keryx [verify: exec `cd apps/desktop && bunx vitest run src/assistant/sendToProject.test.ts && cargo test --manifest-path src-tauri/Cargo.toml assistant`]" -> "Keryx Desktop carries ask and stop to an already open project view and returns the view's result unchanged to keryx [verify: exec `cd apps/desktop && bun test src/assistant/sessionControl.test.ts src/assistant/sendToProject.test.ts && cargo test --locked --manifest-path src-tauri/Cargo.toml assistant_`]" (Desktop tests run on bun test, not vitest; the Rust filter names the assistant tests)
