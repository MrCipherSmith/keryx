#!/bin/sh
# Called by OpenSSH. Only answer a local private-key passphrase challenge.
test -z "${SSH_ASKPASS_PROMPT-}" || exit 1
if test -n "${KERYX_SSH_ADD_KEY-}"; then
  # ssh-add uses a different prompt than ssh. Restrict it to the approved key.
  test "$1" = "Enter passphrase for $KERYX_SSH_ADD_KEY: " || exit 1
else
  case "$1" in "Enter passphrase for key '"*) ;; *) exit 1 ;; esac
fi
dir=${KERYX_UNLOCK_STATUS_DIR:?Missing SSH unlock request directory}
test ! -e "$dir/stopped" || exit 1
: > "$dir/prompted" || exit 1
/usr/bin/osascript - "$KERYX_UNLOCK_HOST" "$1" "$dir" <<'APPLESCRIPT' 2>/dev/null || { : > "$dir/stopped"; exit 1; }
on run argv
  set hostAlias to item 1 of argv
  set promptText to item 2 of argv
  set statusDir to item 3 of argv
  try
    set reply to requestPassphrase(promptText, hostAlias)
  on error number -128
    recordOutcome(statusDir, "cancelled")
    error number -128
  end try
  if gave up of reply then
    recordOutcome(statusDir, "timed-out")
    error number -1712
  end if
  return text returned of reply
end run

on recordOutcome(statusDir, outcome)
  set statusFile to POSIX file (statusDir & "/" & outcome)
  close access (open for access statusFile with write permission)
end recordOutcome

on requestPassphrase(promptText, hostAlias)
  activate
  return display dialog promptText with title ("Keryx · SSH to " & hostAlias) default answer "" with hidden answer buttons {"Cancel", "Unlock"} default button "Unlock" cancel button "Cancel" giving up after 90
end requestPassphrase
APPLESCRIPT
