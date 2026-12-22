"""Stage an SSH Desktop publication payload privately for the Keryx CLI."""

import os
import pty
import sys
import tempfile


def main():
    mode, *argv = sys.argv[1:]
    if mode not in ("read", "approved"):
        raise ValueError("invalid review publication input mode")
    body = sys.stdin.buffer.read(1024 * 1024 + 1)
    if len(body) > 1024 * 1024:
        raise ValueError("review publication request is too large")
    # The anonymous file lives until the CLI exits, even on an interrupted SSH
    # connection. Neither its contents nor a named temporary file are exposed.
    with tempfile.TemporaryFile() as request:
        request.write(body)
        request.seek(0)
        fd = request.fileno()
        os.set_inheritable(fd, True)
        if mode == "approved":
            # The native Desktop confirmation already ran. Keep the master open
            # through exec so the CLI's private terminal can read that answer.
            master, slave = pty.openpty()
            os.set_inheritable(master, True)
            os.write(master, b"publish\n")
            os.dup2(slave, 0)
            os.close(slave)
        os.execvp("keryx", ["keryx", *argv, "--request-file", "/dev/fd/" + str(fd)])


if __name__ == "__main__":
    main()
