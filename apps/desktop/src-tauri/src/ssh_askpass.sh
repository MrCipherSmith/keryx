#!/bin/sh
# Called by OpenSSH. Only answer a local private-key passphrase challenge.
case "${SSH_ASKPASS_PROMPT-}:$1" in
  :"Enter passphrase for key '"*) ;;
  *) exit 1 ;;
esac
dir=${0%/*}
test ! -e "$dir/cancelled" || exit 1
: > "$dir/prompted" || exit 1
/usr/bin/osascript - "$KERYX_UNLOCK_HOST" "$1" <<'APPLESCRIPT' 2>/dev/null || { : > "$dir/cancelled"; exit 1; }
on run argv
  set promptText to (item 2 of argv) & return & return & "Unlock this key in your local SSH agent for up to one hour."
  activate
  set reply to display dialog promptText with title ("Keryx · SSH to " & item 1 of argv) default answer "" with hidden answer buttons {"Cancel", "Unlock"} default button "Unlock" cancel button "Cancel" giving up after 90
  if gave up of reply or text returned of reply is "" then error number -128
  return text returned of reply
end run
APPLESCRIPT
