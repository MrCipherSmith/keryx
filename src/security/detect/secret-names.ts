// Whether a name in code, in the environment or in a config file is the name of a secret: `DB_PASSWORD_PROD`, `userPin`,
// `encryption-key`, `dbPass`. A name is read by its pieces, so `bypass` and `compass` are not, and neither is a name that
// says something about a secret (`tokenExpiresAt`, `passwordHash`, `maxTokens`). Pure.

/** `password`: a person may have chosen the value. `key`: a program made it. `code`: often digits alone. */
export type SecretKind = "password" | "key" | "token" | "code";

const PASSWORD = /(?:passwords?|passwd|passphrases?|passwort|passwörter|kennwort|contraseñas?|contrasena|credentials?|пароль|пароля|паролем|паролю|пароли|паролей)$|^(?:pass|pw|pwd|senha|creds?)$|.(?:pwd)$/u;
const KEY = /(?:secrets?|apikey|секрет)$/u;
const TOKEN = /(?:token|токен)$/u;
const CODE = /^(?:pin|otp|totp|pincode|passcode|пин|пинкод)$|passcodes?$/u;
/** `API_KEY`, `Encryption key`; `ACCESS_CODE`, `Verification code`. */
const KEY_OF = /^(?:api|access|private|secret|auth|encryption|signing|master|recovery|jwt|session|service|deploy|webhook|доступа)$/u;
const CODE_OF = /^(?:access|verification|backup|recovery|security|auth|login|sms|confirmation|pin|код|пин)$/u;
/** Behind the secret's name these make it a name of something else. */
const ABOUT = /^(?:at|on|expir\w*|ttl|age|time|timeout|timestamp|date|created|updated|changed|issued|last|count|counts|number|limit|limits|length|len|size|max|min|total|usage|used|budget|cost|version|criteria|criterion|rate|ratio|threshold|ids?|name|names|type|kind|hash|hashed|salt|policy|reset|rule|rules|field|input|element|el|ref|label|hint|error|errors|message|msg|title|placeholder|regex|re|pattern|format|prefix|suffix|file|path|dir|url|uri|index|offset|position|pos|line|column|attempts|tries|strength|required|enabled|visible|is|manager|store|provider|service|schema|format|algorithm|rounds|iterations|хеш|политика)$/u;

/** Names written as one word: `dbpass`, `ADMINPASS`, `rootpw`; `accesskey`. Words that only end the same are none. */
const ONE_WORD = /^(?!(?:by|com|kom|encom|sur|tres|over|under|pre|sub|multi|re|render|shader)pass$)\p{Ll}{2,20}(?:pass|pw)$/u;
const ONE_WORD_KEY = /^(?:api|access|private|secret|auth|encryption|signing|master|recovery|jwt|session|service|deploy|webhook)key$/u;
/** With one of these in front a pass is a step of some work: `renderPass`, `first pass`. */
export const PASS_OF_WORK = /^(?:render|shader|shadow|depth|compiler|first|second|third|review|lint|mutate|mutation)$/u;

const piecesOf = (name: string): string[] => (name.match(/\p{Lu}?\p{Ll}+|\p{Lu}+(?!\p{Ll})|\d+/gu) ?? []).map((piece) => piece.toLowerCase());

/** What kind of secret `name` names, if any. A few words apart by spaces are read as one name: `Access code`. */
export function secretKindOf(name: string): SecretKind | undefined {
  const pieces = piecesOf(name.slice(-120));
  for (let at = pieces.length - 1; at >= 0; at -= 1) {
    const piece = pieces[at]!;
    const before = pieces[at - 1] ?? "";
    let kind: SecretKind | undefined;
    // `RENDER_PASS` of an environment is a password.
    if (piece === "pass" && PASS_OF_WORK.test(before) && /\p{Ll}/u.test(name)) return undefined;
    if (PASSWORD.test(piece) || ONE_WORD.test(piece)) kind = "password";
    else if (CODE.test(piece) || (/^(?:codes?|код)$/u.test(piece) && CODE_OF.test(before)) || (piece === "доступа" && before === "код")) kind = "code";
    else if (KEY.test(piece) || ONE_WORD_KEY.test(piece) || (/^(?:key|ключ)$/u.test(piece) && KEY_OF.test(before))) kind = "key";
    else if (TOKEN.test(piece)) kind = "token";
    if (kind !== undefined) return kind;
    if (ABOUT.test(piece)) return undefined;
  }
  return undefined;
}
