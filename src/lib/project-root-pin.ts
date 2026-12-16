/**
 * A file that makes its directory a project root even inside a git work tree
 * above it. Flow 541: the assistant workspace (`~/.keryx/assistant`) holds one,
 * so a home directory that is a git repository never captures the assistant's
 * sessions, hooks or store key. Nothing else writes it.
 *
 * Both project-root resolvers (`session/paths.ts` and `lib/contained-path.ts`)
 * stop at a directory that holds it; this leaf module keeps them agreeing.
 */
export const PROJECT_ROOT_PIN_FILE = ".keryx-root";
