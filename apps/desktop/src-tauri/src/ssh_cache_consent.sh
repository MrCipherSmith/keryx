#!/bin/sh
# OpenSSH is probing with AddKeysToAgent=no. Never return a passphrase to this
# probe: ssh-add owns its separate askpass pipe and applies the lifetime itself.
test -z "${SSH_ASKPASS_PROMPT-}" || exit 1
prefix="Enter passphrase for key '"
suffix="': "
case "$1" in "$prefix"?*"$suffix") ;; *) exit 1 ;; esac
key=${1#"$prefix"}
key=${key%"$suffix"}
case "$key" in /*) ;; *) key="$PWD/$key" ;; esac
dir=${KERYX_UNLOCK_STATUS_DIR:?Missing SSH unlock request directory}
# One approval per unlock attempt, including when ssh probes multiple identities.
/bin/mkdir "$dir/consent-started" 2>/dev/null || exit 1
decision=$(/usr/bin/osascript - "$KERYX_UNLOCK_HOST" "$key" <<'APPLESCRIPT' 2>/dev/null
on run argv
  try
    set reply to requestApproval(item 1 of argv, item 2 of argv)
  on error number -128
    return "cancelled"
  end try
  if gave up of reply then return "timed-out"
  if button returned of reply is "Add Key" then return "allow"
  return "declined"
end run

on requestApproval(hostAlias, keyPath)
  activate
  return display dialog ("Add this SSH key to your local agent for up to one hour?" & return & return & keyPath) with title ("Keryx · SSH to " & hostAlias) buttons {"Cancel", "Don’t Add", "Add Key"} default button "Add Key" cancel button "Cancel" giving up after 90
end requestApproval
APPLESCRIPT
) || decision=consent-error
case "$decision" in
  allow) ;;
  declined|cancelled|timed-out) : > "$dir/$decision"; exit 1 ;;
  *) : > "$dir/consent-error"; exit 1 ;;
esac
if SSH_AUTH_SOCK="$KERYX_UNLOCK_AGENT" SSH_ASKPASS="${0%/*}/ssh_askpass.sh" KERYX_SSH_ADD_KEY="$key" \
    /usr/bin/ssh-add -t 3600 -- "$key" </dev/null >/dev/null 2>&1; then
  : > "$dir/added"
else
  # The passphrase helper records cancellation, timeout or dialog failure itself.
  test -e "$dir/stopped" || : > "$dir/add-failed"
fi
exit 1
