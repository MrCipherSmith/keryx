export default {
  menu: "Personal tokens",
  title: "Personal tokens",
  description:
    "A personal token lets a Keryx checkout on your machine sign in to this Hub as you and sync sessions. It never gives more access than you have.",
  sharedTitle: "A per-person sign-in is required",
  shared:
    "Personal tokens, and with them session sync, need a per-person sign-in. You are signed in with a shared token, so there is nothing to create here. Sign in with your own account to manage personal tokens.",
  createTitle: "Create a token",
  name: "Token name",
  nameHint: "For example the machine it will be used on.",
  nameRequired: "Enter a name for the token.",
  create: "Create token",
  creating: "Creating…",
  valueTitle: "Your new token",
  valueLabel: "Token value",
  copy: "Copy",
  copied: "Copied.",
  copyFailed: "Could not copy. Select the value and copy it by hand.",
  valueOnce: "This value is shown once and will not be shown again. Copy it now.",
  valueUse:
    "Put it into the environment variable named by the checkout's Hub binding.",
  dismissValue: "Hide the value",
  listTitle: "Your tokens",
  empty: "You have no personal tokens yet.",
  loadFailed: "The tokens could not be loaded.",
  columnName: "Name",
  columnCreated: "Created",
  columnLastUsed: "Last used",
  columnState: "State",
  neverUsed: "Never",
  active: "Active",
  revoked: "Revoked {{date}}",
  revoke: "Revoke",
  revokeConfirm: "Revoke “{{name}}”? A checkout using it will stop syncing.",
  revokeConfirmAction: "Confirm revoke",
  revokeFailed: "The token could not be revoked.",
  cancel: "Cancel",
  limitReached:
    "You have reached the limit of active personal tokens. Revoke one you no longer use, then try again.",
  individualRequired:
    "Personal tokens need a per-person sign-in.",
  createFailed: "The token could not be created.",
  createUncertain:
    "The Hub did not confirm the request, so a token may have been created. Check the list below and revoke it if it appears and you did not receive its value.",
  revokeUncertain:
    "The Hub did not confirm the request, so the token may already be revoked. The list is being checked.",
  revokedNotice: "The token “{{name}}” was revoked.",
} as const;
