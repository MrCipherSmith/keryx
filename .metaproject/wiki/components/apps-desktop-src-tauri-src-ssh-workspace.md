# Module apps/desktop/src-tauri/src/ssh_workspace

Version: 0.1.0
Type: component
Status: draft

## Summary

`apps/desktop/src-tauri/src/ssh_workspace` groups 4 file(s).

## Overview

This module lets the desktop app work on a project that lives on a remote host over SSH. The Rust side builds the SSH commands and accepts only typed operations. Small helper scripts run on the remote host: Python for the login environment, command execution, publication and GitHub remote lookup, and Node for reading files and flow packages.

## How it works

`mod.rs` defines `RemoteProject` (host, path and app). `for_view` takes the project from the window's cwd through `ProjectWindows::cwd_for`, and `split_target` parses `ssh:<alias>:<path>`, validating the alias and the path. `require_cwd` rejects a requested directory that is not this project. `run_with_exit_codes` sends stdin through an anonymous tempfile, runs `ssh` with the arguments from `ssh::command_args`, and caps output at `MAX_OUTPUT` (32 MiB). `login_command` runs `login.py` under `python3 -I` and then the requested program.

`panels.rs` `request()` dispatches the git commands (`git_repository`, `git_info`, `git_changes`, `git_file_diff`) and the file commands (`project_files`, `project_file_read`). Git calls use `--no-optional-locks` and an 18 second timeout. File commands run `files.cjs` with `node -e` on the remote host. `project_file_read` gets base64 back and decodes it, and reports whether the content is binary.

`flows.rs` runs `read-flows.cjs` with `node -e` to list and read the flow packages under `.metaproject/flows`. `cards()` and `detail()` turn its output into flow cards and flow details. `flow_action` builds its argv with `actions::build_argv`, and for `FlowAction::CheckComplete` exit codes 1 and 2 count as success.

`files.cjs` resolves each requested path with `realpathSync`, rejects anything that resolves outside the project, opens the resolved file with `O_NOFOLLOW`, and enforces a size limit. Its `files` operation lists tracked and untracked files with `git ls-files`, falling back to a directory walk.

`login.py` captures the remote login environment by running `$SHELL -ilc` and reading the output after a marker, then changes to the target directory and replaces itself with the target command through `os.execvpe`.

`project_exec.py` runs a shell, a command, an argv, or a read-only `gh` call. On `gh auth login` it removes the GitHub token variables. In other modes it loads `GH_TOKEN` from `keryx review accounts env --json`.

`publication.py` has two modes, `read` and `approved`. It reads the body from stdin, limited to 1 MiB, into an anonymous temporary file. In `approved` mode it writes `publish` to a pty that becomes the CLI's stdin, then runs `keryx <argv> --request-file /dev/fd/N`.

`github_repositories.py` `repositories(remotes, resolve)` reads the fetch lines of `git remote -v` and keeps the github.com repositories as `owner/repo`. Hosts reached over SSH are resolved with `ssh_hostname` (`ssh -G`). Repositories are listed with `origin` first.

Callers outside this module embed the Python helpers with `include_str!`: `review.rs` for `publication.py` and `github_repositories.py`, and `panels.rs` and `pullrequest.rs` for `project_exec.py`.

## Key concepts

- **Remote project identity**: a project is addressed as `ssh:<alias>:<path>`. An identity without the `ssh:` prefix is not a remote project, and an `ssh:` identity with an invalid alias or path is an error.
- **Login environment**: the environment of the remote user's login shell, captured by `login.py` so that commands run as that user would.
- **Confined reads**: `files.cjs` resolves symlinks with `realpathSync` before its containment check, so only files that resolve inside the project root are returned. The resolved file is then opened with `O_NOFOLLOW`.
- **Approved publication**: `publication.py` hands the body to the `keryx` CLI in `approved` mode only, where it answers the CLI's prompt with `publish`. The Desktop confirmation runs before that.

## Main flows

1. **Opening a remote project.** `for_view` resolves the project from the view's cwd and `split_target` validates it. `panel()` checks the requested cwd with `require_cwd`, and `panels::request` routes git and file requests to the remote helpers. Git reads run with `--no-optional-locks`, and file reads go through `files.cjs`.
2. **Running a command.** `login_command` wraps the program in `login.py`, which restores the login environment and replaces itself with the program in the project directory. Commands that embed `project_exec.py` (from `panels.rs` and `pullrequest.rs`) run the requested shell, command or argv on the host, and the GitHub token is loaded first except for `gh auth login`.
3. **Publishing a body.** `publication.py` reads the body from stdin into an anonymous temporary file. In `approved` mode it writes `publish` to a pty and hands the file to `keryx` as `--request-file /dev/fd/N`.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Key files

- `apps/desktop/src-tauri/src/ssh_workspace/github_repositories.py` - imported by 0, imports 0
- `apps/desktop/src-tauri/src/ssh_workspace/login.py` - imported by 0, imports 0
- `apps/desktop/src-tauri/src/ssh_workspace/project_exec.py` - imported by 0, imports 0
- `apps/desktop/src-tauri/src/ssh_workspace/publication.py` - imported by 0, imports 0

### Graph signals

- Files: 4
- Cross-module imports: 0

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)


## Changelog

- 0.1.0 - Generated by `keryx wiki collect` at 2026-12-14T15:50:25.782Z. Prose sections are drafts for the gdwiki enrich workflow.
