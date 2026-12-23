// Which paths and commands reach somebody's credentials: key files, tokens, password stores, and the environment that
// holds them. Read by the owner's risk rule (`assistant/owner-risk.ts`).
//
// It recognises known forms, and is no barrier: a credential under an ordinary name, a script that reads one, and a
// search over a whole folder are not seen. A false match costs one question. Pure.

/** A path whose last parts name a credential file. Matched on the lower-cased path, `/` separated. */
const CREDENTIAL_PATHS: readonly RegExp[] = [
  /(^|\/)\.env(\.[\w-]+)*$/,
  /(^|\/)(?!process\.env$|import\.meta\.env$|bun\.env$|deno\.env$)[\w.-]+\.env$/,
  /(^|\/)\.aws(\/(credentials|config|sso|cli)(\/.*)?)?$/,
  /(^|\/)\.ssh(\/(?![^/]*\.pub$)(?!known_hosts$).*)?$/,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)(_sk)?$/,
  /\.(pem|p12|pfx|jks|keystore|kdbx|ppk)$/,
  /(^|\/)[\w.-]*(private|secret|server|client)[\w.-]*\.key$/,
  /(^|\/)[._]netrc$/,
  /(^|\/)\.npmrc$/,
  /(^|\/)\.pypirc$/,
  /(^|\/)\.pgpass$/,
  /(^|\/)\.my\.cnf$/,
  /(^|\/)\.git-credentials$/,
  /(^|\/)\.vault-token$/,
  /(^|\/)\.htpasswd$/,
  /(^|\/)\.gnupg(\/.*)?$/,
  /(^|\/)\.docker\/config\.json$/,
  /(^|\/)\.kube(\/.*)?$/,
  /(^|\/)\.azure(\/.*)?$/,
  /(^|\/)\.config\/gcloud(\/.*)?$/,
  /(^|\/)\.config\/gh[\w-]*(\/(hosts\.yml)?)?$/,
  /(^|\/)gh[\w-]*\/hosts\.yml$/,
  /(^|\/)\.?credentials(\.(json|ya?ml|toml|ini|txt|csv))?$/,
  /(^|\/)(client_)?secrets?\.(json|ya?ml|toml|env|txt)$/,
  /(^|\/)service[-_]?account[\w-]*\.json$/,
  /(^|\/)\.codex\/auth\.json$/,
  /(^|\/)library\/keychains(\/.*)?$/,
  /\.keychain(-db)?$/,
  /^\/etc\/(shadow|sudoers|master\.passwd)$/,
  /^\/proc\/[^/]+\/environ$/,
];

/**
 * The owner's mail and messages, which hold one-time codes and reset links: `~/Library/Messages`, `$HOME/Library/Mail`,
 * `/Users/x/Library/Mail/V10`. Only from a home folder or as the start of a path: `src/library/messages` is source code.
 */
const MAILBOX = /^(?:(?:\.\.?\/)*|\/|(?:.*\/)?(?:~[\w.-]*|\$home|\$?\{[^{}]*\}|users\/[^/]+)\/)library\/([^/]+)(?:\/.*)?$/;
const MAILBOX_NAMES: readonly string[] = ["messages", "mail"];

/** Example files that sit beside the real one and hold no secret. */
const EXAMPLE = /\.(example|sample|template|dist|defaults?)$/;

/** Names a glob is tried against: `cat .e*` reaches `.env` though it does not say so. */
const GLOB_SAMPLES: readonly string[] = [".env", ".env.local", ".env.production", "id_rsa", "id_ed25519", "credentials", "credentials.json", "secrets.json", ".netrc", ".npmrc", ".pypirc", ".git-credentials", ".ssh", ".aws", "key.pem"];

const BRACES_MAX = 256;

/** `text` with its brace lists written out as the shell does: `.{env,npmrc}` is two names. `{print $1}` and `@{1}` are no lists. */
function withoutBraces(text: string): string[] {
  let done: string[] = [text];
  for (let pass = 0; pass < 8; pass += 1) {
    const next = done.flatMap((one) => {
      const list = /\{([^{},]*(?:,[^{},]*)+)\}/.exec(one);
      return list === null ? [one] : list[1]!.split(",").map((part) => one.slice(0, list.index) + part + one.slice(list.index + list[0].length));
    });
    if (next.length === done.length || next.length > BRACES_MAX) return done;
    done = next;
  }
  return done;
}

function globReaches(name: string, samples: readonly string[] = GLOB_SAMPLES): boolean {
  if (!/[*?[]/.test(name) || !/[a-z0-9]/.test(name.replace(/\[[^\]]*\]/g, ""))) return false;
  const source = name.replace(/\[[^\]]*\]|\*+|[\\^$.|+()?[\]{}]/g, (part) => {
    if (part.startsWith("*")) return ".*";
    return part === "?" || part.length > 1 ? "." : `\\${part}`;
  });
  const pattern = new RegExp(`^${source}$`);
  // `*.json` and `*.txt` are ordinary: the glob must say something of the credential's own name.
  return !/^\*+\.\w+$/.test(name) && samples.some((sample) => pattern.test(sample));
}

/** Whether `target` names a credential file or folder. */
export function isCredentialPath(target: string): boolean {
  const written = target.trim().toLowerCase().replace(/\\/g, "/").replace(/\/+/g, "/").replace(/(?<=.)\/$/, "");
  // On its own `library/mail` is a folder of the project; the owner's is written `Library`.
  const projectLibrary = /^(?:\.{1,2}\/+)*library\//.test(target.trim());
  return withoutBraces(written).some((path) => {
    if (path.length === 0 || EXAMPLE.test(path)) return false;
    const mailbox = projectLibrary ? undefined : MAILBOX.exec(path)?.[1];
    if (mailbox !== undefined && (MAILBOX_NAMES.includes(mailbox) || globReaches(mailbox, MAILBOX_NAMES))) return true;
    return CREDENTIAL_PATHS.some((pattern) => pattern.test(path)) || path.split("/").some((part) => globReaches(part));
  });
}

/** The paths one shell word may hold: itself, and what follows a `=`, `:`, `,` or `@` (`HEAD:.env`, `--file=.env`, `@.env`). */
function pathsInWord(word: string): string[] {
  return [word, ...word.split(/[=:,@]/), ...(/^-[A-Za-z]./.test(word) ? [word.slice(2)] : [])];
}

export function wordNamesCredential(word: string): boolean {
  return pathsInWord(word).some(isCredentialPath);
}

/** A variable whose name says it holds a secret. */
const SECRET_NAME = /(?:^|_)(?:API_?KEY|KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASS|PWD|CREDENTIALS?|PRIVATE_?KEY)S?(?:_|$)/i;
const NOT_SECRET = /^(?:PWD|OLDPWD)$/;

export function isSecretVariable(name: string): boolean {
  return !NOT_SECRET.test(name) && SECRET_NAME.test(name);
}

/** An option that takes a password, token or key on the command line. */
const SECRET_OPTION = /^--?(?:password|passwd|passphrase|passin|passout|token|auth-token|secret|client-secret|api-?key|access-token|with-token)(?:=|$)/i;

const base = (word: string | undefined): string => ((word ?? "").split("/").pop() ?? "").toLowerCase();

/** Command, and the first operands that make it a credential one; no operands: the command always is. */
const CREDENTIAL_COMMANDS: readonly (readonly [command: string, ...operands: readonly RegExp[]])[] = [
  ["security", /^(find|dump|export|add|delete|set|unlock|show|import)-?.*/],
  ["sshpass"],
  ["ssh-keygen"],
  ["ssh-add"],
  ["keyctl"],
  ["secret-tool"],
  ["pass"],
  ["bw"],
  ["op"],
  ["lpass"],
  ["doppler"],
  ["chamber"],
  ["aws-vault"],
  ["sops"],
  ["age"],
  ["gpg", /^$/],
  ["vault", /^(read|kv|login|token|write|print|list)$/],
  ["gh", /^(auth|secret|ssh-key|gpg-key)$/],
  ["glab", /^auth$/],
  ["gcloud", /^(auth|secrets)$/],
  ["az", /^(login|keyvault|account)$/],
  ["aws", /^(configure|secretsmanager|sso|kms|iam|sts)$/],
  ["heroku", /^(auth(:.*)?|config(:.*)?|authorizations(:.*)?)$/],
  ["vercel", /^(login|env)$/],
  ["netlify", /^(login|env:.*)$/],
  ["wrangler", /^(login|secret)$/],
  ["fly", /^(auth|secrets|tokens)$/],
  ["flyctl", /^(auth|secrets|tokens)$/],
  ["docker", /^(login|logout)$/],
  ["podman", /^(login|logout)$/],
  ["helm", /^registry$/],
  ["npm", /^(login|adduser|token|logout)$/],
  ["yarn", /^(login|logout)$/],
  ["pnpm", /^(login|adduser|logout)$/],
  ["cargo", /^(login|logout)$/],
  ["gem", /^signin$/],
  ["git", /^credential(-.*)?$/],
  ["keryx", /^auth$/],
];

/** What `words`, one simple command with its wrappers off, does with credentials, or undefined. `rawWords` keeps the wrappers. */
export function credentialUse(words: readonly string[], rawWords: readonly string[] = words): string | undefined {
  const command = base(words[0]);
  const args = words.slice(1);
  if (words.length === 0) {
    // `env` with nothing to run prints the whole environment, where API keys are kept.
    return rawWords.some((word) => base(word) === "env") ? "prints the environment, which can hold keys" : undefined;
  }
  if (command === "printenv" && (args.every((word) => word.startsWith("-")) || args.some(isSecretVariable))) return "prints the environment, which can hold keys";
  if ((command === "set" && args.length === 0) || (/^(export|declare|typeset)$/.test(command) && args.every((word) => /^-[px]+$/.test(word)))) return "prints the environment, which can hold keys";
  // `test -f .env` learns only that the file is there.
  if (!/^(test|\[|\[\[)$/.test(command) && words.some(wordNamesCredential)) return "touches credentials";
  const operands = args.filter((word) => !word.startsWith("-"));
  for (const [name, ...patterns] of CREDENTIAL_COMMANDS) {
    if (command !== name) continue;
    if (patterns.length === 0) {
      if (args.length > 0) return "touches credentials";
    } else if (command === "gpg") {
      if (args.some((word) => /^--(export-secret|import|decrypt|delete|gen-key|full-gen|edit-key)/.test(word) || word === "-d")) return "touches credentials";
    } else if (patterns.some((pattern) => pattern.test(operands[0] ?? ""))) return "touches credentials";
  }
  if (args.some((word) => SECRET_OPTION.test(word))) return "passes a password or token";
  if (/^(mysql|mysqldump|mysqladmin|mariadb)$/.test(command) && args.some((word) => /^-p./.test(word))) return "passes a password or token";
  if (command === "curl" && args.some((word) => /^(-u|--user|--proxy-user|-n|--netrc.*)/.test(word))) return "passes a password or token";
  if (command === "npm" && operands[0] === "config" && args.some((word) => /token|_auth|password/i.test(word))) return "touches credentials";
  if ((command === "kubectl" || command === "oc") && (args.some((word) => /^secrets?(\/.*)?$/i.test(word)) || (operands[0] === "config" && args.includes("--raw")))) return "touches credentials";
  return undefined;
}

/** Whether `text`, one simple command, expands a variable that holds a secret (`echo $GITHUB_TOKEN`). */
export function expandsSecret(text: string): boolean {
  return [...text.matchAll(/\$\{?([A-Za-z_]\w*)/g)].some((match) => isSecretVariable(match[1] ?? ""));
}
