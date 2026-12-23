// The programs whose password option is their own, each beside a near neighbour that stays as it is.

import { describe, expect, test } from "bun:test";
import { redactSensitiveText } from "../service";

/** Made up, and put together here so that no scanner reads one in the file. */
const PW = ["Zq8", "vLm2", "Rt"].join("");

const MASKED: string[] = [
  `mongosh -u app -p ${PW}`,
  `mongo --host db -p${PW}`,
  `mongosh --password '${PW}'`,
  `htpasswd -b users.txt ann ${PW}`,
  `htpasswd -cbB -C 10 users.txt ann '${PW}'`,
  `htpasswd -nb ann ${PW}`,
  `ldapsearch -x -D cn=admin -w ${PW} -b dc=example`,
  `zip -P ${PW} out.zip a.txt`,
  `zip -rP${PW} out.zip dir`,
  `openssl enc -aes-256-cbc -k ${PW} -in a -out b`,
  `openssl enc -aes-256-cbc -pass pass:${PW} -in a`,
  `curl -d password=${PW} https://x.dev/login`,
  `curl -d 'user=ann&password=${PW}' https://x.dev/login`,
  `curl --data-raw '{"user":"ann","password":"${PW}"}' https://x.dev/login`,
  `curl --data-urlencode "client_secret=${PW}" https://x.dev/token`,
  `curl --data="user[password]=${PW}" https://x.dev/login`,
  `wget --post-data 'passwd=${PW}' https://x.dev/login`,
];

const UNTOUCHED: string[] = [
  "mongosh --port 27017 db",
  "docker run -p 27017:27017 mongo",
  "htpasswd -c users.txt ann",
  "htpasswd -D users.txt ann",
  "ldapsearch -x -W -b dc=example",
  "zip -r out.zip dir",
  "unzip -p out.zip a.txt",
  "openssl enc -aes-256-cbc -kfile key.txt -in a",
  "curl -d name=x https://x.dev/a",
  "curl -d password=$PASSWORD https://x.dev/a",
  "curl -d password=<password> https://x.dev/a",
  "curl --data-binary @password.json https://x.dev/a",
  "grep -d skip password=abc file",
];

describe("a password on a command line", () => {
  test.each(MASKED)("is masked: %s", (command) => {
    const shown = redactSensitiveText(command);
    expect(shown).not.toContain(PW);
    expect(shown).toContain("[REDACTED");
  });

  test.each(UNTOUCHED)("is not seen where there is none: %s", (command) => {
    expect(redactSensitiveText(command)).toBe(command);
  });
});
