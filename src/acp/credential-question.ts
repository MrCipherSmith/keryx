// Whether a question is about a credential. Its answer could be a secret, so it never goes to a chat.
//
// It fails closed: a phrase nobody listed as ordinary and that asks for a key, a code or a bare value counts when the
// answer may be typed. A wrong yes costs a walk to Desktop, a wrong no puts a secret into Telegram.

/** Whole words only: a letter on either side makes another word, a digit or a separator does not. */
const words = (body: string, flags = "iu"): RegExp => new RegExp(`(?<!\\p{L})(?:${body})(?!\\p{L})`, flags);

/** `DB_PASSWORD`, `dbPassword`, `APIKey` and `api-key` read as separate words. */
function asWords(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/(\p{Ll}|\d)(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2")
    .replace(/[_\-\u2010-\u2013]+/g, " ")
    .replace(/[ \t\u00a0]+/g, " ");
}

/** Phrases with a key or a token in them that name no secret. Taken out before the rest is read. */
const ORDINARY = words(
  [
    "tokens? (?:limits?|counts?|budgets?|usage|windows?|costs?|prices?)",
    "keys? (?:bindings?|binds?|shortcuts?|press(?:es)?|events?|handlers?|maps?|names?|types?|differences?|questions?|ideas?|metrics?|decisions?|risks?|results?|features?|points?)",
    "key value (?:stores?|pairs?)",
    "(?:primary|foreign|cache|sort|partition|composite|unique|index|arrow|hot|shortcut|translation|i18n|json|object|map|react) keys?",
    "(?:лимит|количеств|числ|бюджет|расход|стоимост)\\p{L}* токен\\p{L}*",
    "(?:первичн|внешн|составн|уникальн)\\p{L}* ключ\\p{L}*",
    "ключ\\p{L}* (?:кэша|кеша|сортировки|перевода|объекта)",
  ].join("|"),
  "giu",
);

const CREDENTIAL = words(
  [
    "pass ?words?|passwd|pwd|pass ?phrases?|pass ?codes?|pass ?keys?|credentials?|creds|secrets?|jwt|otp|totp|[2m] ?fa|cvv|cvc",
    "(?:api|access|private|ssh|gpg|pgp|signing|encryption|decryption|license|licence|master|recovery|deploy|auth|account) ?keys?",
    "(?:api|access|auth|bearer|bot|refresh|session|id) ?tokens?|token",
    "(?:one time|verification|confirmation|security|login|sign in|auth(?:entication|orization)?|sms|backup|recovery|two factor|access) codes?",
    "codes? (?:from|in|sent (?:to|by|via)) (?:the |your |an? )?(?:sms|text|e ?mail|message|phone|app|authenticator)",
    "pin (?:codes?|numbers?)|(?:your|my|card|sim) pin",
    "(?:seed|recovery|backup) phrases?|mnemonic",
    "connection strings?|dsn|(?:database|db|postgres|mongo|redis|webhook) (?:url|uri)|session cookies?",
    "парол\\p{L}*|секрет\\p{L}*|токен\\p{L}*|пин(?: ?код\\p{L}*)?",
    "(?:приватн|закрыт|секретн|api|апи|ssh)\\p{L}* ?ключ\\p{L}*|ключ\\p{L}* (?:api|апи|ssh|доступа|шифрования|подписи)",
    "(?:одноразов|проверочн|резервн)\\p{L}* код\\p{L}*|(?:смс|sms) код\\p{L}*",
    "код\\p{L}* (?:подтверждения|доступа|безопасности|авторизации|восстановления|(?:из|с|от|в) (?:смс|sms|письма|почты|приложения|сообщения|банка|телефона))",
    "уч[её]тн\\p{L}* данн\\p{L}*|строк\\p{L}* подключения|(?:сид|seed) фраз\\p{L}*|фраз\\p{L}* восстановления",
  ].join("|"),
);
/** Only as an abbreviation: `pin` in lower case is mostly a verb. */
const PIN = words("PIN", "u");

/** A key nobody listed as ordinary, or a request to hand over a code or a bare value. */
const ASKS_FOR_VALUE = words(
  [
    "keys?|ключ(?:а|у|ом|е|и|ей|ам|ами|ах)?",
    "(?:paste|enter|provide|supply|submit|insert|input|type (?:in|the|your)|(?:give|send|tell) (?:me|us)|share (?:the|your)|fill in|what(?:'s|\u2019s| is) (?:the|your))[^.?!\\n]*(?<!\\p{L})(?:codes?|tokens?|pins?|values?|hash(?:es)?|cookies?|certificates?|strings?)",
    "(?:введи|вставь|пришли|отправь|дай|скинь|скажи|сообщи|укажи|назови|продиктуй|передай)(?:те)?(?!\\p{L})[^.?!\\n]*(?<!\\p{L})(?:код(?:а|ы|ов)?|значени[ея]|строк[уи]|сертификат\\p{L}*|куки)",
  ].join("|"),
);

/** `typed`: the answer may be the operator's own words, so what cannot be told apart from a credential counts as one. */
export function asksForCredential(text: string, typed: boolean): boolean {
  const read = asWords(text).replace(ORDINARY, " ");
  return CREDENTIAL.test(read) || PIN.test(read) || (typed && ASKS_FOR_VALUE.test(read));
}
