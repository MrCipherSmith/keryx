/** Format a private supergroup topic link for display. */
export function telegramTopicUrl(chatId: number, threadId: number): string | undefined {
  if (!Number.isSafeInteger(chatId) || !Number.isSafeInteger(threadId) || threadId <= 0) return undefined;
  const match = /^-100([1-9][0-9]*)$/.exec(String(chatId));
  return match?.[1] === undefined ? undefined : `https://t.me/c/${match[1]}/${threadId}`;
}

/** The link to a private supergroup: its General topic. A basic group has none. */
export function telegramGroupUrl(chatId: number): string | undefined {
  return telegramTopicUrl(chatId, 1);
}
