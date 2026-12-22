/** Who can read synced session history, stated once for the Hub client. The web texts (`access` in apps/hub-web/src/i18n/library.en.ts,
 * `dataAccess.statements` in common.en.ts) say the same facts; src/hub/data-access-statement.test.ts pins the behaviour they rest on. */
export const HISTORY_PRIVATE_TO_AUTHOR = "private to its author by default";
export const HISTORY_STORED_UNENCRYPTED = "stored on the Hub without application-level encryption";
/** Printed by `keryx hub status` for a connected checkout, whatever the session sync mode. */
export const SYNCED_HISTORY_STATEMENT =
    `Synced session history is ${HISTORY_PRIVATE_TO_AUTHOR}; a session shared with the project can be read by everyone with access to the project, agents and shared tokens included; ` +
    `it is ${HISTORY_STORED_UNENCRYPTED}, and whoever runs the Hub can read all of it.`;
