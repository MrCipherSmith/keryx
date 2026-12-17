// The permission mode the assistant chat starts in. The server opens every session in the project's default mode
// (the chip read "Auto" for the assistant); the assistant is meant to run in `trust` unless the operator picked
// another mode, which is remembered here and wins on the next session or launch.

export const ASSISTANT_DEFAULT_MODE = "trust";
const STORAGE_KEY = "keryx.assistant.mode";

export function readChosenAssistantMode(storage: Pick<Storage, "getItem"> | undefined = safeStorage()): string | undefined {
  try {
    const value = storage?.getItem(STORAGE_KEY);
    return typeof value === "string" && value !== "" ? value : undefined;
  } catch {
    return undefined;
  }
}

export function rememberAssistantMode(modeId: string, storage: Pick<Storage, "setItem"> | undefined = safeStorage()): void {
  try {
    storage?.setItem(STORAGE_KEY, modeId);
  } catch {
    // Only the preference is lost.
  }
}

/** The mode to move a session to, or undefined when it is already there or the server does not offer it. */
export function assistantModeToApply(modes: { currentModeId?: string; availableModes?: Array<{ id: string }> } | null | undefined, chosen: string | undefined = readChosenAssistantMode()): string | undefined {
  if (modes === undefined || modes === null) return undefined;
  const wanted = chosen ?? ASSISTANT_DEFAULT_MODE;
  if (modes.currentModeId === wanted) return undefined;
  return modes.availableModes?.some((mode) => mode.id === wanted) === true ? wanted : undefined;
}

function safeStorage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}
