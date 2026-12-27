export default {
 interfaceSettings: "Interface settings",
 dataAccess: {
  open: "Who can read session data",
  title: "Who can read session data",
  lead: "This is about the sessions listed under “Sessions”, the running shells shared with a project, the session library of synced sessions, and the notifications the Hub sends to your devices.",
  close: "Close",
  statements: {
   stored: "For each session listed under “Sessions” the Hub stores, in its own database, the session record, the message history, run events and approvals.",
   queued: "The Hub also stores messages that wait in the queue, and the records of operations and of commands sent to the machine; these records contain the text of messages.",
   shells: "A running shell shared with a project is held in the memory of the Hub server while it is shared, not in its database.",
   readers: "Anyone signed in to this Hub as a person, with the operator or reviewer role, can read the sessions and the shared running shells of the projects they can open.",
   shared: "A shared access token is one identity for everyone who holds it: the Hub cannot tell those people apart, and each of them can read what any signed-in person can read.",
   machines: "The credential of an enrolled machine can read the session record and the operation receipts of the sessions that machine hosts. It cannot read their message history from the Hub, nor the sessions of other machines.",
   agents: "An agent credential cannot read the sessions listed under “Sessions” or the shared running shells. It can read a stored session in the session library that is visible to the project.",
   host: "Whoever runs the Hub server, the person or organisation that can reach its database and backups, can read everything it stores, with or without a Hub account.",
   syncedStored: "A synced session in the session library is stored by the Hub as its message history and context, without application-level encryption.",
   syncedPrivate: "A private synced session can be read only by its owner. Another person of the project, a shared access token and an agent credential cannot read it.",
   syncedProject: "A synced session visible to the project can be read by everyone who can open the project, a shared access token and an agent credential included.",
   syncedHost: "Whoever runs the Hub server can read all synced sessions, private ones too.",
   notifications: "A notification sent to your device carries only the kind of event and the identifiers of the project and the session, never a title or any content. It is encrypted for that device and relayed by the push service of the browser’s vendor, which sees when and to which device a notification goes. The Hub keeps the device’s push address until the device is revoked.",
  },
 },
 draftPreserved:'Saved the submitted version. Your newer draft has been kept.',appName:'Team Hub',projects:'Projects',project:'Project',loading:'Loading…',retry:'Retry',refresh:'Refresh',save:'Save',cancel:'Cancel',error:'Error',empty:'Nothing here yet',required:'Complete all required fields.',close:'Close',search:'Search',unknown:'Unknown',signOut:'Sign out',language:'Interface language',tokenIdentity:'Token access · shared principal',verifiedIdentity:'Verified identity',human:'Human',agent:'Agent',operator:'Operator',reviewer:'Reviewer',back:'Back',details:'Details',version:'Version',source:'Source',
 nav:{overview:'Overview',flows:'Flows',documents:'Documents',proposals:'Proposals',code:'Code',delivery:'Delivery',history:'History'},
 auth:{title:'Sign in to Keryx Hub',subtitle:'Secure access to shared project knowledge and decisions.',checking:'Checking your sign-in…',access:'Continue with Cloudflare',denied:'Sign-in could not be completed.',token:'Human access token',tokenHelp:'Use an operator or reviewer token. Agents connect through the API.',signIn:'Sign in',recovery:'For recovery, use the local or SSH-tunneled Bearer API. Public sign-in is protected by Cloudflare Access.',reload:'Open the sign-in page',expired:'Your session ended. Sign in again to continue.',safeLogout:'The server returned an unsafe logout destination.'},
 errors:{'invalid-body':'The Hub refused this request: it is malformed or too large.','pending-operation-limit':'Too many unresolved operations. Reconcile an earlier operation before creating another.',unknown:'The request could not be completed.','network-error':'Connection interrupted. Retry an unchanged operation to reconcile its result.','invalid-response':'Unexpected server response. Refresh your sign-in if needed.','access-login-required':'Cloudflare sign-in is required.','unauthorized':'Your session has expired.','access-denied':'This identity no longer has access.','human-required':'A human decision is required.','origin-denied':'The request origin is not allowed.','version-conflict':'This item changed. Your draft is preserved; review the latest version.','idempotency-conflict':'This operation key belongs to a different request.','review-bundle-not-deliverable':'This package is for review only and cannot be integrated.','spec-changed':'The pinned specification changed. Review it before continuing.','not-found':'The requested item was not found.','quota-exceeded':'This request exceeds the allowed size.'},
 status:{initializing:'Draft',ready:'Ready','in-progress':'In progress',implemented:'Awaiting acceptance',completing:'Completing',done:'Done',closed:'Closed',pending:'Pending',accepted:'Accepted',rejected:'Rejected',published:'Published',conflict:'Conflict',failed:'Failed',unreviewed:'Unreviewed',snapshot:'Snapshot','review-bundle':'Review bundle',wiki:'Wiki',spec:'Specification'}
};
