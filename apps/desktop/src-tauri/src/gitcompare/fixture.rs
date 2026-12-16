//! Temporary git repositories for the `gitcompare` tests (lane A1): a bare "origin", an upstream,
//! commits ahead of it, a pull request head ref (`refs/pull/N/head`), and untracked, binary,
//! deleted and renamed files. Used by the tests of `bases`, `diff`, `blame` and `fetch`.
//!
//! The repositories are hermetic: git runs with no system or global config, a fixed identity and
//! a throwaway `HOME`. The whole tree lives in a `tempfile::TempDir` and is removed on drop.
// Later lanes (A2-A5) use the builder methods the self-tests below do not touch.
#![allow(dead_code)]

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use tempfile::TempDir;

/// Builder for a [`GitFixture`]. Defaults: no commits ahead, no PR head, `origin/HEAD` unset, a
/// clean working tree.
#[derive(Debug, Clone, Default)]
pub struct FixtureBuilder {
    ahead: usize,
    pr_head: Option<u32>,
    origin_head: bool,
    modified: bool,
    untracked: bool,
    binary: bool,
    deleted: bool,
    renamed: bool,
    added: bool,
    unborn: bool,
}

impl FixtureBuilder {
    pub fn new() -> Self {
        Self::default()
    }

    /// `n` local commits on `main` that are not on `origin/main`.
    pub fn commits_ahead(mut self, n: usize) -> Self {
        self.ahead = n;
        self
    }

    /// Publish a commit as `refs/pull/<n>/head` on the origin (not fetched into the clone).
    pub fn with_pr_head(mut self, n: u32) -> Self {
        self.pr_head = Some(n);
        self
    }

    /// Set `refs/remotes/origin/HEAD` in the clone (`git remote set-head`).
    pub fn with_origin_head(mut self) -> Self {
        self.origin_head = true;
        self
    }

    /// `modified.txt` edited and unstaged.
    pub fn modified(mut self) -> Self {
        self.modified = true;
        self
    }

    /// `untracked.txt` created, not added.
    pub fn untracked(mut self) -> Self {
        self.untracked = true;
        self
    }

    /// `image.bin` (contains NUL bytes) changed and unstaged.
    pub fn binary(mut self) -> Self {
        self.binary = true;
        self
    }

    /// `deleted.txt` removed from the working tree.
    pub fn deleted(mut self) -> Self {
        self.deleted = true;
        self
    }

    /// `old_name.txt` renamed to `new_name.txt` with `git mv` (staged).
    pub fn renamed(mut self) -> Self {
        self.renamed = true;
        self
    }

    /// `added.txt` created and staged, not committed.
    pub fn added(mut self) -> Self {
        self.added = true;
        self
    }

    /// No commit at all: `HEAD` is unborn, with `added.txt` staged and `untracked.txt` untracked.
    pub fn unborn(mut self) -> Self {
        self.unborn = true;
        self
    }

    /// Every working-tree state at once.
    pub fn all_worktree_states(self) -> Self {
        self.modified().untracked().binary().deleted().renamed().added()
    }

    pub fn build(self) -> GitFixture {
        let tmp = tempfile::Builder::new().prefix("keryx-gitcompare-").tempdir().expect("create tempdir");
        let root = tmp.path().to_path_buf();
        let home = root.join("home");
        let origin = root.join("origin.git");
        let work = root.join("work");
        fs::create_dir_all(&home).unwrap();
        fs::create_dir_all(&work).unwrap();
        let mut fx = GitFixture { tmp, home, origin, work, base_sha: String::new(), pr_head_sha: None };

        fx.git_in(&root, &["init", "-q", "--bare", "-b", "main", "origin.git"]);
        fx.git(&["init", "-q", "-b", "main"]);
        let origin_url = fx.origin.to_string_lossy().into_owned();
        fx.git(&["remote", "add", "origin", &origin_url]);

        if self.unborn {
            fx.write("added.txt", b"new and staged\n");
            fx.git(&["add", "added.txt"]);
            fx.write("untracked.txt", b"not added\n");
            return fx;
        }

        fx.write("README.md", b"readme\n");
        fx.write("modified.txt", b"one\ntwo\nthree\n");
        fx.write("deleted.txt", b"to be deleted\nsecond line\n");
        fx.write("old_name.txt", b"rename me\nwith several lines\nso similarity is high\nline four\nline five\n");
        fx.write("image.bin", b"\x00\x01\x02\x03binary\x00");
        fx.commit_all("base");
        fx.git(&["push", "-q", "-u", "origin", "main"]);
        fx.base_sha = fx.rev("HEAD");

        if let Some(n) = self.pr_head {
            // The PR head lives only on the origin: built on a detached commit, then pushed.
            fx.git(&["checkout", "-q", "--detach"]);
            fx.write("pr.txt", format!("pull request {n}\n").as_bytes());
            fx.commit_all("pr head");
            let sha = fx.rev("HEAD");
            fx.git(&["push", "-q", "origin", &format!("{sha}:refs/pull/{n}/head")]);
            fx.git(&["checkout", "-q", "main"]);
            fx.pr_head_sha = Some(sha);
        }

        for i in 1..=self.ahead {
            fx.write(&format!("ahead{i}.txt"), format!("ahead {i}\n").as_bytes());
            fx.commit_all(&format!("ahead {i}"));
        }

        if self.origin_head {
            fx.git(&["remote", "set-head", "origin", "main"]);
        }

        if self.modified {
            fx.write("modified.txt", b"one\nTWO\nthree\nfour\n");
        }
        if self.binary {
            fx.write("image.bin", b"\x00\x01\x02\x03changed\x00\xff");
        }
        if self.deleted {
            fs::remove_file(fx.work.join("deleted.txt")).unwrap();
        }
        if self.renamed {
            fx.git(&["mv", "old_name.txt", "new_name.txt"]);
        }
        if self.added {
            fx.write("added.txt", b"new and staged\n");
            fx.git(&["add", "added.txt"]);
        }
        if self.untracked {
            fx.write("untracked.txt", b"not added\n");
        }
        fx
    }
}

/// A built repository pair. Dropping it deletes the temporary directory.
#[derive(Debug)]
pub struct GitFixture {
    tmp: TempDir,
    home: PathBuf,
    origin: PathBuf,
    work: PathBuf,
    base_sha: String,
    pr_head_sha: Option<String>,
}

impl GitFixture {
    pub fn builder() -> FixtureBuilder {
        FixtureBuilder::new()
    }

    /// The clone to hand to the commands as `cwd`.
    pub fn work_dir(&self) -> &Path {
        &self.work
    }

    /// The bare origin.
    pub fn origin_dir(&self) -> &Path {
        &self.origin
    }

    /// The temporary root holding both.
    pub fn root(&self) -> &Path {
        self.tmp.path()
    }

    /// The commit `origin/main` points at (the merge-base of `main` and the commits ahead).
    pub fn base_sha(&self) -> &str {
        &self.base_sha
    }

    /// The commit published as `refs/pull/<n>/head`, when requested.
    pub fn pr_head_sha(&self) -> Option<&str> {
        self.pr_head_sha.as_deref()
    }

    /// Run git in the clone with the hermetic environment; panics on failure. Returns stdout.
    pub fn git(&self, args: &[&str]) -> String {
        self.git_in(&self.work, args)
    }

    /// Run git in `dir` with the hermetic environment; panics on failure. Returns stdout.
    pub fn git_in(&self, dir: &Path, args: &[&str]) -> String {
        let out = Command::new("git")
            .args(args)
            .current_dir(dir)
            .envs(self.hermetic_env())
            .output()
            .expect("spawn git");
        assert!(out.status.success(), "git {args:?} failed: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).into_owned()
    }

    /// Whether `git rev-parse --verify` finds `rev` in the clone.
    pub fn has_ref(&self, rev: &str) -> bool {
        Command::new("git")
            .args(["rev-parse", "--verify", "-q", rev])
            .current_dir(&self.work)
            .envs(self.hermetic_env())
            .output()
            .expect("spawn git")
            .status
            .success()
    }

    /// Rev-parse a revision in the clone.
    pub fn rev(&self, rev: &str) -> String {
        self.git(&["rev-parse", rev]).trim().to_string()
    }

    /// Write a file in the clone (parent directories created).
    pub fn write(&self, rel: &str, bytes: &[u8]) {
        let path = self.work.join(rel);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, bytes).unwrap();
    }

    /// Stage everything in the clone and commit it.
    pub fn commit_all(&self, message: &str) {
        self.git(&["add", "-A"]);
        self.git(&["commit", "-q", "-m", message]);
    }

    /// The environment every fixture git child gets, for lanes that spawn git themselves.
    pub fn hermetic_env(&self) -> Vec<(&'static str, String)> {
        let home = self.home.to_string_lossy().into_owned();
        vec![
            ("HOME", home.clone()),
            ("XDG_CONFIG_HOME", home),
            ("GIT_CONFIG_NOSYSTEM", "1".into()),
            ("GIT_CONFIG_GLOBAL", "/dev/null".into()),
            ("GIT_TERMINAL_PROMPT", "0".into()),
            ("GIT_AUTHOR_NAME", "Fixture Author".into()),
            ("GIT_AUTHOR_EMAIL", "author@example.invalid".into()),
            ("GIT_COMMITTER_NAME", "Fixture Committer".into()),
            ("GIT_COMMITTER_EMAIL", "committer@example.invalid".into()),
            ("GIT_AUTHOR_DATE", "2024-01-01T00:00:00+0000".into()),
            ("GIT_COMMITTER_DATE", "2024-01-01T00:00:00+0000".into()),
        ]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn status(fx: &GitFixture) -> String {
        fx.git(&["status", "--porcelain=v1", "--untracked-files=all"])
    }

    #[test]
    fn git_compare_fixture_builds_ahead_and_untracked() {
        let fx = GitFixture::builder().commits_ahead(2).untracked().build();
        assert_eq!(fx.git(&["rev-list", "--count", "origin/main..HEAD"]).trim(), "2");
        assert_eq!(fx.git(&["rev-parse", "--abbrev-ref", "@{upstream}"]).trim(), "origin/main");
        assert_eq!(fx.git(&["merge-base", "HEAD", "origin/main"]).trim(), fx.base_sha());
        assert!(status(&fx).contains("?? untracked.txt"));
        let dir = fx.root().to_path_buf();
        drop(fx);
        assert!(!dir.exists(), "tempdir removed on drop");
    }

    #[test]
    fn git_compare_fixture_pr_head_and_origin_head_on_demand() {
        let with = GitFixture::builder().with_pr_head(7).with_origin_head().build();
        let sha = with.pr_head_sha().expect("pr head sha").to_string();
        let remote = with.git_in(with.origin_dir(), &["rev-parse", "refs/pull/7/head"]);
        assert_eq!(remote.trim(), sha);
        assert_eq!(with.git(&["rev-parse", "--abbrev-ref", "origin/HEAD"]).trim(), "origin/main");
        assert!(!with.has_ref("refs/pull/7/head"), "PR head is not fetched into the clone");

        let without = GitFixture::builder().build();
        assert!(without.pr_head_sha().is_none());
        let refs = without.git_in(without.origin_dir(), &["for-each-ref", "refs/pull"]);
        assert!(refs.trim().is_empty());
        assert!(!without.has_ref("refs/remotes/origin/HEAD"), "origin/HEAD unset by default");
    }

    #[test]
    fn git_compare_fixture_worktree_states() {
        let fx = GitFixture::builder().all_worktree_states().build();
        let s = status(&fx);
        assert!(s.contains(" M modified.txt"), "{s}");
        assert!(s.contains(" M image.bin"), "{s}");
        assert!(s.contains(" D deleted.txt"), "{s}");
        assert!(s.contains("R  old_name.txt -> new_name.txt"), "{s}");
        assert!(s.contains("A  added.txt"), "{s}");
        assert!(s.contains("?? untracked.txt"), "{s}");
    }
}
