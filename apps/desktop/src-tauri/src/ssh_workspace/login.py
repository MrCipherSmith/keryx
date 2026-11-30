"""Run a workspace command with the remote login environment and clean I/O."""
import json
import os
import shlex
import subprocess
import sys

# Startup scripts may read stdin, print banners and start long-lived background
# processes. No SSH descriptors are passed to the shell or its descendants.
# Environment values stay on this machine, inside a private pipe.
marker = b"\x00KERYX_LOGIN_ENV\x00"
dump = "import json,os,sys; sys.stdout.buffer.write(" + repr(marker) + " + json.dumps(dict(os.environ)).encode())"
command = "exec " + shlex.quote(sys.executable) + " -I -c " + shlex.quote(dump)
try:
    login = subprocess.run(
        [os.environ.get("SHELL") or "/bin/sh", "-ilc", command],
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        timeout=12, check=True, close_fds=True,
    )
    before, found, payload = login.stdout.rpartition(marker)
    if not found:
        raise ValueError("missing login environment")
    environment = json.loads(payload)
except (OSError, ValueError, subprocess.SubprocessError):
    sys.exit("Could not load the remote login environment for this workspace.")
try:
    os.chdir(sys.argv[1])
    os.execvpe(sys.argv[2], sys.argv[2:], environment)
except OSError as error:
    sys.exit(f"Could not start {sys.argv[2]} in the selected SSH folder: {error.strerror}")
