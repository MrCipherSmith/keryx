export default {
  menu: "Notifications",
  title: "Notifications",
  description:
    "The Hub can notify your device when a session waits for your approval or your answer, when a turn finishes, and when a shared shell is lost. A notification carries no text of the session.",
  sharedTitle: "A per-person sign-in is needed",
  shared:
    "Notifications go to a person's own devices, so they need a per-person sign-in. You are signed in with a shared token, so there is nothing to enable here. Sign in with your own account to get notifications.",
  thisDeviceTitle: "This device",
  unsupported:
    "This browser cannot receive push notifications. You can still see and revoke your other devices below.",
  installHint:
    "On some phones notifications work only after the application is added to the home screen.",
  unavailable: {
    disabled: "Notifications are turned off on this Hub by its administrator.",
    "no-public-origin":
      "Notifications are not available: this Hub has no public HTTPS address configured. Ask its administrator to set one.",
    unknown: "Notifications are not available on this Hub.",
  },
  configFailed: "The notification settings could not be loaded.",
  roleReceivesNone:
    "Your role on this Hub receives no notifications, so there is nothing to enable on this device.",
  noWorker:
    "The application's background worker is not installed in this browser, so notifications cannot be enabled here. Reload the page: the worker installs after the page has loaded, and this page notices when it is ready. If this message stays, the browser or its mode (a private window, for example) does not allow the worker.",
  unknown:
    "Whether notifications are on for this device is not known: the list of your devices could not be loaded.",
  recheck: "Check this device again",
  held: "This browser already holds a notification subscription that is not registered for this account. Notifications for another account, or for a registration removed elsewhere, may still arrive here.",
  heldEnable:
    "Enabling replaces that subscription with a new one for this account. The browser asks for your permission only after you press the button.",
  removeHeld: "Remove from this browser",
  removingHeld: "Removing…",
  heldRemoved: "The subscription was removed from this browser.",
  removeHeldFailed: "The browser did not remove its subscription. Try again.",
  disabling: "Turning notifications off on this device…",
  deniedNotice: "The browser blocked notifications for this site.",
  denied:
    "Notifications are blocked for this site in the browser. Allow them in the browser's settings for this site, then open this page again.",
  off: "Notifications are off on this device. The browser asks for your permission only after you press the button.",
  on: "Notifications are on for this device.",
  deviceName: "Device name",
  deviceNameHint: "Shown in the list of your devices, so you can tell them apart.",
  deviceNameRequired: "Enter a name for the device.",
  deviceNameFallback: "Browser",
  enable: "Enable notifications on this device",
  enabling: "Enabling…",
  enabledNotice: "Notifications are now on for this device.",
  permissionDismissed: "The browser did not grant the permission, so notifications stay off.",
  enableFailed: "Notifications could not be enabled. This device stays off.",
  enableBrowserFailed: "The browser could not subscribe to notifications. This device stays off.",
  limitReached:
    "You have reached the limit of devices. Revoke a device you no longer use and try again.",
  endpointRefused:
    "This Hub does not accept the push service of this browser. Ask the administrator of the Hub to allow it.",
  pushUnavailable: "Notifications are not available on this Hub right now.",
  individualRequired: "Notifications need a per-person sign-in.",
  listTitle: "Your devices",
  empty: "No device receives notifications yet.",
  loadFailed: "The devices could not be loaded.",
  thisDevice: "This device",
  added: "Added {{date}}",
  lastDelivered: "Last notification {{date}}",
  neverDelivered: "No notification delivered yet",
  disable: "Disable on this device",
  revoke: "Revoke",
  revokeFailed: "The device could not be revoked.",
  disableFailed: "Notifications could not be disabled on this device.",
  disabledNotice: "Notifications are now off on this device.",
  revokedNotice: "The device “{{name}}” no longer receives notifications.",
  browserKept:
    "Notifications are now off on this device: the Hub no longer sends to it. The browser kept its own subscription, which you can remove from this browser on this page.",
} as const;
