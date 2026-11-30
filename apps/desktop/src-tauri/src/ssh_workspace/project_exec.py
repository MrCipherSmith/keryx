"""Start a project process on the SSH host, where the GitHub binding belongs."""

import json
import os
import subprocess
import sys


def main():
    mode, *args = sys.argv[1:]
    shell = os.environ.get("SHELL") or "/bin/sh"
    if mode == "shell" and not args:
        argv = [shell, "-i"]
    elif mode == "command" and len(args) == 1:
        argv = [shell, "-c", args[0]]
    elif mode == "argv" and args:
        argv = args
    elif mode == "read-gh":
        argv = ["gh", *args]
    else:
        sys.exit("Invalid project command.")

    env = os.environ.copy()
    env.pop("GH_DEBUG", None)
    if mode == "argv" and argv[:3] == ["gh", "auth", "login"]:
        # The sign-in terminal also repairs expired bindings. No existing account
        # or token may be required to open the device authorization flow.
        for key in ("GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"):
            env.pop(key, None)
        os.execvpe("gh", argv, env)
    # Never forward auth output or include its contents in errors. The project
    # binding is resolved in this cwd and only consumed by the child on this host.
    try:
        binding = subprocess.run(
            ["keryx", "review", "accounts", "env", "--json"],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            check=True,
            env=env,
            timeout=18,
        )
        data = json.loads(binding.stdout)
        if data["login"] is not None:
            token = data["env"]["GH_TOKEN"]
            if not isinstance(token, str) or not token:
                raise ValueError()
            env["GH_TOKEN"] = token
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
        sys.exit("Could not load the remote project's GitHub account. Check Project Settings.")

    if mode == "read-gh":
        env.update(GH_PROMPT_DISABLED="1", GH_NO_UPDATE_NOTIFIER="1", NO_COLOR="1")
    os.execvpe(argv[0], argv, env)


if __name__ == "__main__":
    main()
