"""Find GitHub fetch remotes using the SSH checkout's own Git and OpenSSH config."""

import json
import os
import re
import subprocess
from urllib.parse import urlsplit


def repositories(remotes, resolve):
    hosts = {}
    found = {}
    for line in remotes.splitlines():
        row = re.fullmatch(r"(\S+)\s+(\S+)\s+\(fetch\)", line.strip())
        if not row:
            continue
        name, address = row.groups()
        if '://' in address:
            try:
                url = urlsplit(address)
                host, path, transport = url.hostname, url.path, url.scheme
            except ValueError:
                continue
            if transport not in ('ssh', 'http', 'https', 'git'):
                continue
        else:
            target = re.fullmatch(r"(?:[\w.-]+@)?([\w.-]+):(/?[^:]+)", address, re.ASCII)
            if not target:
                continue
            host, path = target.groups()
            transport = 'ssh'
        if not host or not re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,252}", host):
            continue
        repo = path.strip('/')
        if repo.lower().endswith('.git'):
            repo = repo[:-4]
        if not re.fullmatch(r"[a-zA-Z0-9-]+/[a-zA-Z0-9_.-]+", repo) or repo.split('/')[1].strip('.') == '':
            continue
        canonical = host.lower()
        if transport == 'ssh' and canonical not in ('github.com', 'ssh.github.com'):
            if host not in hosts and len(hosts) < 8:
                hosts[host] = resolve(host)
            canonical = hosts.get(host)
        if canonical == 'github.com' or (transport == 'ssh' and canonical == 'ssh.github.com'):
            found[name] = repo
    chosen = {}
    for name in sorted(found, key=lambda name: name != 'origin'):
        repo = found[name]
        chosen.setdefault(repo.lower(), repo)
    return list(chosen.values())


def ssh_hostname(host):
    try:
        config = subprocess.run(['ssh', '-G', '--', host], capture_output=True, text=True, timeout=2, check=True)
    except (OSError, subprocess.SubprocessError):
        return None
    return next((line[9:].lower() for line in config.stdout.splitlines() if line.startswith('hostname ')), None)


def main():
    env = {key: value for key, value in os.environ.items() if key not in (
        'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_PARAMETERS')}
    try:
        output = subprocess.run(['git', 'remote', '-v'], env=env, capture_output=True, text=True, timeout=5, check=True)
    except (OSError, subprocess.SubprocessError):
        print('[]')
        return
    print(json.dumps(repositories(output.stdout, ssh_hostname)))


if __name__ == '__main__':
    main()
