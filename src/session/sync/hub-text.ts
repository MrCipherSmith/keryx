// Text another machine wrote and the Team Hub stored, as this machine keeps and states it.
//
// The Hub accepts a title, a machine label, a path or a branch name by length
// only. Such a value ends up in a session summary, in a line a shell prints and
// in a note the model reads, so it is reduced to one line of printable text
// before it goes anywhere.
//
// The helpers live in `src/lib/printable-text.ts`; this module is the name the
// Hub code imports them by.

export { oneLineText, printableLine, printableTitleLine } from "../../lib/printable-text";
