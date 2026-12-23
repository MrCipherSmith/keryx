// Whether a question is about a credential. Its answer could be a secret, so it never goes to a chat.
//
// Three outcomes. `credential`: a clear request for a secret, so the whole question stays in Desktop. `no-typed`: the
// question asks the owner to hand something over, or only may ask for a secret, so its option buttons are fine and a
// typed answer is not. `ordinary`: nothing to hold back. A wrong "no-typed" costs a walk to Desktop, a wrong
// "ordinary" puts a secret into Telegram.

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

/** Phrases with a key, a code or a token in them that name no secret. Taken out before the rest is read, except after a verb that hands something over. */
const ORDINARY = words(
  [
    "tokens? (?:limits?|counts?|budgets?|usage|windows?|costs?|prices?)",
    "keys? (?:bindings?|binds?|shortcuts?|press(?:es)?|events?|handlers?|maps?|names?|types?|differences?|questions?|ideas?|metrics?|decisions?|risks?|results?|features?|points?|requirements?)",
    "key value (?:stores?|pairs?)",
    "(?:primary|foreign|cache|sort|partition|composite|index|arrow|hot|shortcut|translation|i18n|react) keys?",
    "(?:exit|status|return|error|http|response|country|zip|postal|source|area|dial) codes?(?! (?:from|in|sent|via|of) (?:the |your |an? )?(?:sms|text|e ?mail|message|phone|app|authenticator))",
    "(?:commit|git|file|content|image|build|merge|tree|blob) hash(?:es)?",
    "password (?:hash(?:ing|ers?)|managers?|polic(?:y|ies)|strength|rules?|requirements?|librar(?:y|ies))",
    "secret (?:scann\\p{L}*|managers?|stores?|management|detection)",
    "(?:лимит|количеств|числ|бюджет|расход|стоимост)\\p{L}* токен\\p{L}*",
    "(?:первичн|внешн|составн|уникальн)\\p{L}* ключ\\p{L}*",
    "ключ\\p{L}* (?:кэша|кеша|сортировки|перевода|объекта)",
  ].join("|"),
  "giu",
);

/** A clear request for a credential. */
const CREDENTIAL = words(
  [
    "pass ?words?|passwd|pwd|pass ?phrases?|pass ?codes?|pass ?keys?|credentials?|creds|secrets?|jwt|otp|totp|[2m] ?fa|cvv|cvc",
    "(?:api|access|private|ssh|gpg|pgp|signing|encryption|decryption|license|licence|master|recovery|deploy|auth|account) ?keys?",
    "(?:api|access|auth|bearer|bot|refresh|session|id) ?tokens?|token",
    "(?:one time|verification|confirmation|security|login|sign in|auth(?:entication|orization)?|sms|backup|recovery|two factor|access|e ?mail|mail|authenticator|mfa|2fa) codes?",
    "codes? (?:from|in|sent (?:to|by|via)) (?:the |your |an? )?(?:sms|text|e ?mail|message|phone|app|authenticator)",
    "codes? (?:(?:that|which) )?(?:did )?(?:you |i |we )?(?:receive|received|get|got|came|arrived)",
    "(?:login|sign in|account) (?:details|info(?:rmation)?)",
    "pin (?:codes?|numbers?)|(?:your|my|card|sim) pin",
    "(?:seed|recovery|backup) phrases?|mnemonic",
    "connection strings?|dsn|(?:database|db|postgres|mysql|mongo|redis|webhook) (?:url|uri)|session cookies?",
    "\\.env(?!\\p{L})|\\.npmrc|\\.netrc|\\.pgpass|\\.pypirc|id (?:rsa|dsa|ecdsa|ed25519)|kubeconfig|auth\\.json|\\.?pem|authorization headers?",
    "парол\\p{L}*|секрет\\p{L}*|токен\\p{L}*|пин(?: ?код\\p{L}*)?|пасс(?:ворд\\p{L}*)?|кред(?:ы|ов|ам|ами|ах|енш\\p{L}*)",
    "(?:приватн|закрыт|секретн|api|апи|ssh)\\p{L}* ?ключ\\p{L}*|ключ\\p{L}* (?:api|апи|ssh|доступа|шифрования|подписи)",
    "(?:одноразов|проверочн|резервн)\\p{L}* код\\p{L}*|(?:смс|sms) код\\p{L}*",
    "код\\p{L}* (?:подтверждения|доступа|безопасности|авторизации|восстановления|(?:из|с|от|в) (?:смс|sms|письма|почты|приложения|сообщения|банка|телефона)|(?:пришёл|пришел|пришла|пришл\\p{L}*|прислан\\p{L}*|получил\\p{L}*))",
    "уч[её]тн\\p{L}* данн\\p{L}*|строк\\p{L}* подключения|(?:сид|seed) фраз\\p{L}*|фраз\\p{L}* восстановления",
  ].join("|"),
);
/** Only as an abbreviation: `pin` in lower case is mostly a verb. */
const PIN = words("PIN", "u");

/** A verb that asks the owner to hand something over. What follows may be a secret whatever it is called. */
const HANDOVER = words(
  [
    "paste|enter|provide|supply|submit|insert|input|send|give|share|drop|write|upload|copy|post|reply with|fill in|type (?:in|the|your)|tell (?:me|us)",
    "(?:вставь|введи|пришли|скинь|дай|отправь|напиши|скажи|подскажи|покажи|сообщи|укажи|назови|продиктуй|передай)(?:те)?",
  ].join("|"),
);

/** Only may be a secret: a key nobody listed as ordinary, a short name for a password, or a bare value asked for. */
const MAYBE_SECRET = words(
  [
    "keys?|ключ(?:а|у|ом|е|и|ей|ам|ами|ах)?|pass|pw|digits|service accounts?",
    "(?:what|which|какой|какие)? ?(?:codes?|код)\\s*[?.!]?\\s*$",
    "what(?:'s|\u2019s| is) (?:the|your)[^.?!\\n]*(?<!\\p{L})(?:codes?|tokens?|pins?|values?|hash(?:es)?|cookies?|certificates?|strings?)",
  ].join("|"),
);
/** A personal access token, only in capitals: `pat` is also a verb and a name. */
const PAT = words("PAT", "u");

export type CredentialVerdict = "credential" | "no-typed" | "ordinary";

/**
 * `question` is what is asked, `shown` the rest of the text the topic would post (the options). A credential word is
 * clear in either; a verb of handing over and the doubtful phrases are read in the question only, so an option
 * "Send now" costs nothing.
 */
export function judgeCredential(question: string, shown = ""): CredentialVerdict {
  const asked = asWords(question);
  const verb = HANDOVER.exec(asked);
  const from = verb?.index ?? asked.length;
  // After a verb of handing over an ordinary phrase hides nothing: the verb decides, not the noun.
  const read = asked.slice(0, from).replace(ORDINARY, " ") + asked.slice(from);
  const rest = asWords(shown).replace(ORDINARY, " ");
  for (const part of [read, rest]) if (CREDENTIAL.test(part) || PIN.test(part)) return "credential";
  if (verb !== null || PAT.test(read) || MAYBE_SECRET.test(read)) return "no-typed";
  return "ordinary";
}
