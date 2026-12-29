import { expect, test } from "bun:test";
import { isDestructiveCommand } from "./command-risk";
import { isShellCommandAllowed, suggestShellPatterns } from "./shell-permissions";
import { losesWork } from "./work-loss";

const LOSES: readonly string[] = [
  // Folders with everything in them.
  "rm -rf ./build", "rm -rf ../other", "rm -r src", "/bin/rm -Rf x", "FOO=1 rm --recursive x", "ls | xargs rm", "npx rimraf dist", "busybox rm -rf x",
  "find . -delete", "find . -name '*.o' -exec rm {} \\;",
  // Uncommitted changes, a stash, a branch.
  "git reset --hard", "git -C sub reset --hard HEAD~1", "git clean -fd", "git checkout -- .", "git checkout .", "git checkout HEAD src/a.ts",
  "git checkout -f main", "git switch --discard-changes main", "git restore src", "git restore --staged --worktree a", "git stash drop", "git stash clear",
  "git branch -D topic", "git branch --delete --force topic", "git worktree remove --force ../copy", "git rm -rf src",
  // A remote branch.
  "git push --force origin feature/x", "git push --force-with-lease origin feature/x", "git push origin +x", "git push origin :x", "git push origin --delete x",
  // A release.
  "npm publish", "npm -w pkg publish", "bun publish", "cargo publish", "twine upload dist/*", "gh release create v1", "gh -R o/r release delete v1", "gh pr merge 3",
  // A database.
  "psql -c 'drop table x'", "npx prisma migrate reset", "psql db <<EOF\ndrop table x;\nEOF",
  // Infrastructure.
  "terraform destroy", "terraform -chdir=infra destroy -auto-approve", "terraform apply -destroy", "tofu destroy", "TF_LOG=1 terraform destroy",
  "kubectl delete pod x", "kubectl -n prod --context=eu delete -f a.yaml", "kubectl --context prod delete ns x", "kubectl delete pod x --dry-run=none",
  "kubectl get pods -o name | xargs kubectl delete",
  "docker compose down -v", "docker compose -f a.yml -p app down --volumes", "docker --context eu compose down --rmi all -v", "docker-compose down -v",
  "podman compose down -v", "docker compose down -vt 5", "docker compose down --volumes=true", "cd infra && terraform destroy",
  // Behind shell syntax.
  "cd a && rm -rf b", "bash -c 'rm -rf x'", "(rm -rf x)", "echo $(rm -rf x)", "bash <<'EOF'\nrm -rf x\nEOF", "echo '<<x'\nrm -rf y", "cat > a <<EOF\nhi\nEOF\nrm -rf b",
];

const KEEPS: readonly string[] = [
  "", "rm file.txt", "rm -f a", "find . -name x", "kill -9 12", "bun test", "npm install",
  "git reset", "git reset HEAD~1", "git checkout main", "git checkout -b x origin/main", "git checkout -t origin/x", "git switch x", "git restore --staged a",
  "git clean -n", "git stash", "git stash pop", "git branch -d x", "git log -- src",
  "git push", "git push -u origin x", "git push origin HEAD:x", "git push --dry-run --force",
  "npm publish --dry-run", "npm test publish", "gh release view v1", "gh pr view 1", "psql -c 'select 1'",
  "terraform plan -destroy", "terraform apply", "terraform apply -destroy=false", "terraform workspace select destroy", "terraform destroy -help",
  "kubectl get pods", "kubectl describe pod delete", "kubectl -n delete get pods", "kubectl config delete-context x", "kubectl delete pod x --dry-run=client",
  "docker compose down", "docker compose down --remove-orphans", "docker compose down --volumes=false", "docker compose --dry-run down -v", "docker compose up -d",
  "docker compose logs -f down", "docker run -v a:/b alpine",
  // The words as text.
  "echo 'terraform destroy'", "rg 'kubectl delete' docs", "git commit -m 'docker compose down -v'",
  "echo 'rm -rf x'", "rg 'rm -rf' src", "git commit -m 'rm -rf x; git reset --hard'", "cat > a.md <<'EOF'\nrm -rf x\nEOF", "git commit -F - <<'EOF'\ndrop: git clean -fd\n\nrm -rf old\nEOF",
];

test("losesWork: commands that cannot be taken back", () => {
  expect(LOSES.filter((command) => !losesWork(command))).toEqual([]);
});

test("losesWork: everyday commands, and the same words as text, are left alone", () => {
  expect(KEEPS.filter((command) => losesWork(command))).toEqual([]);
});

test("a command that loses work is remembered as written, never by its first word", () => {
  const command = "rm -rf ./build";
  expect(isDestructiveCommand(command)).toBe(false);
  expect(suggestShellPatterns(command)).toMatchObject({ offerExact: true, offerPrefix: false });
  expect(isShellCommandAllowed(command, [command])).toBe(true);
  expect(isShellCommandAllowed(command, ["rm *", "rm -rf *"])).toBe(false);
  expect(isShellCommandAllowed("rm file.txt", ["rm *"])).toBe(true);
  expect(isShellCommandAllowed("git reset --hard", ["git *"])).toBe(false);
  expect(isShellCommandAllowed("kubectl delete pod x", ["kubectl *"])).toBe(false);
});
