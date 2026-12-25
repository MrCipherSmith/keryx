// The programs whose password option is their own, each beside a near neighbour that stays as it is.

import { describe, expect, test } from "bun:test";
import { redactSensitiveText } from "../service";

/** Made up, and put together here so that no scanner reads one in the file. */
const PW = ["Zq8", "vLm2", "Rt"].join("");

const MASKED: string[] = [
  `gh secret set NAME --body ${PW}`,
  `gh secret set NAME --body="${PW}" --repo o/r`,
  `gh secret set -R o/r NAME -b'${PW}'`,
  `echo ${PW} | docker login ghcr.io -u me --password-stdin`,
  `echo -n '${PW}' | docker login --password-stdin`,
  `echo "${PW}" \\\n  | sudo docker login --password-stdin`,
  `printf ${PW}|docker login --password-stdin`,
  `printf '%s\\n' "${PW}" | docker login --password-stdin`,
  `echo ${PW} | gh secret set NAME`,
  `printf '%s' '${PW}' | gh secret set NAME --repo o/r`,
  `echo "${PW}" | gh -R o/r secret set NAME`,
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
  `curl -sSd 'password=${PW}' https://x.dev/login`,
  `curl -sd password=${PW} https://x.dev/login`,
  `ldapsearch -xw ${PW} -b dc=example`,
  `openssl enc -aes-256-cbc -pass "pass:${PW}" -in a`,
  `openssl enc -aes-256-cbc -pass 'pass:${PW}' -in a`,
  `mongosh "mongodb://h/db?a=1&b=2" -u me -p ${PW}`,
  `ldapsearch -D "cn=a;b" -w ${PW}`,
  `curl -d '{"password":"ab\\"${PW}"}' https://x.dev/login`,
  `curl -d "{\\"password\\":\\"${PW}\\"}" https://x.dev/login`,
  `cd /tmp && zip -P ${PW} out.zip a`,
  `/usr/bin/zip -P ${PW} out.zip a`,
  `sudo zip -P ${PW} out.zip a`,
  `bash -c 'zip -P ${PW} out.zip a'`,
  `(mongosh -p ${PW})`,
  `docker exec -it db mongosh -u root -p ${PW}`,
  `docker compose exec db mongo -p ${PW}`,
  `docker run -it --rm mongo:7 mongosh -h x -p ${PW}`,
  `docker exec -u root db mongosh -p ${PW}`,
  `docker exec -e A=b db mongodump -p ${PW}`,
  `docker compose -f a.yml exec db mongosh -p ${PW}`,
  `kubectl exec -n ns pod -- mongosh -p ${PW}`,
  `ssh host mongosh -p ${PW}`,
  `timeout 5 mongosh -p ${PW}`,
  `npx mongosh -p ${PW}`,
  `find . | xargs zip -P ${PW} a`,
  `find . -print0 | xargs -0 -n 1 zip -P ${PW} a`,
  `timeout -k 1 5s zip -P ${PW} out.zip a`,
  `nice -n 10 zip -P ${PW} out.zip a`,
  `7z a -p${PW} out.7z dir`,
  `curl -d 'user=ann&pass=${PW}' https://x.dev/login`,
  // Short options written together, with the user option last.
  `curl -su deploy:${PW} https://x.dev/v1`,
  `curl -sSu deploy:${PW} https://x.dev/v1`,
  `curl -fsSLu deploy:${PW} https://x.dev/v1`,
  `curl -fsSLudeploy:${PW} https://x.dev/v1`,
  `curl -sSu 'deploy:${PW}' https://x.dev/v1`,
  // The value joined to the option, and one with spaces in quotes.
  `curl -dpassword=${PW} https://x.dev/login`,
  `curl -sSdpassword=${PW} https://x.dev/login`,
  `curl -u "deploy:two words ${PW}" https://x.dev/v1`,
  `curl --user 'deploy:two words ${PW}' https://x.dev/v1`,
  `mysql -u root --password="two words ${PW}" db`,
  // An option on the next line of the same command.
  `curl -s \\\n  -u deploy:${PW} \\\n  https://x.dev/v1`,
  `curl https://x.dev/login \\\r\n  -d password=${PW}`,
  `mongosh -u app \\\n  -p ${PW}`,
];

const UNTOUCHED: string[] = [
  "gh secret set NAME < value.txt",
  'gh secret set NAME --body "$VALUE"',
  "gh secret set -f .env",
  'echo "$VALUE" | gh secret set NAME',
  "echo done1 | tee log.txt; gh secret set NAME",
  "echo step1 | gh issue create --title secret",
  "gh pr create --title 'secret set' --body text",
  'echo "$VALUE" | docker login --password-stdin',
  "echo ${{ secrets.VALUE }} | docker login --password-stdin",
  "cat value.txt | docker login --password-stdin",
  "echo done | tee log.txt; docker login --password-stdin",
  "mongosh --port 27017 db",
  "docker run -d --name mongo -p 27017:27017 mongo:7",
  "docker compose run mongo -p 27017",
  "git log mongo -p src/x.ts",
  "grep zip -P 'foo' a",
  "rg zip src -P 'x.y'",
  "docker run -p 1:1 bitnami/mongo -p 27017",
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
  "curl -sSLo out.json https://x.dev/a",
  "curl -fsSL https://x.dev:8443/a",
  "curl -sSu $USER:$PASSWORD https://x.dev/a",
  "curl -s \\\n  -o out:file.json \\\n  https://x.dev/a",
  "sort -su a:b",
  "7z a -p out.7z dir",
  "curl -d 'bypass=cache1' https://x.dev/a",
  "tar -czf out.tgz \\\n  src",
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

test("a long line is read in linear time", () => {
  const line = `${"a/".repeat(20_000)} ${"zip ".repeat(5_000)}${"; ".repeat(5_000)}${'"x;y" '.repeat(5_000)}curl -d ${"[".repeat(20_000)}`;
  const started = performance.now();
  redactSensitiveText(line);
  expect(performance.now() - started).toBeLessThan(5_000);
});
