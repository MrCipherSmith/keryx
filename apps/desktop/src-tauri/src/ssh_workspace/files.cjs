// Executed by the remote Node runtime in the selected project; results are bounded
// before they enter the SSH stream. No project code or npm packages are loaded.
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const [operation, requested, rawLimit] = process.argv.slice(1);
const root = fs.realpathSync(".");
const limit = Number(rawLimit);

function list() {
  const git = spawnSync("git", ["--no-optional-locks", "ls-files", "-co", "--exclude-standard", "-z", "--", "."], {
    encoding: "utf8", maxBuffer: 8 * 1024 * 1024, timeout: 5000,
  });
  const files = [];
  let truncated = false;
  if (git.status === 0 || git.error?.code === "ENOBUFS") {
    const entries = (git.stdout || "").split("\0");
    entries.pop();
    for (const name of entries) {
      const stat = fs.lstatSync(name, { throwIfNoEntry: false });
      if (stat?.isFile()) files.push(name);
      if (files.length > limit) break;
    }
    truncated = Boolean(git.error);
  } else {
    const stack = [""];
    const deadline = Date.now() + 5000;
    while (stack.length && files.length <= limit && Date.now() < deadline) {
      const dir = stack.pop();
      let entries;
      try { entries = fs.opendirSync(dir || "."); } catch { continue; }
      try {
        for (let entry; (entry = entries.readSync());) {
          const name = path.join(dir, entry.name);
          if (entry.isDirectory() && ![".git", "node_modules", "target"].includes(entry.name)) stack.push(name);
          else if (entry.isFile()) files.push(name);
          if (files.length > limit || Date.now() >= deadline) { truncated = true; break; }
        }
      } finally { entries.closeSync(); }
    }
    truncated ||= stack.length > 0;
  }
  return { files: files.slice(0, limit), truncated: truncated || files.length > limit };
}

function readFile() {
  const canonical = fs.realpathSync(path.resolve(root, requested));
  const relative = path.relative(root, canonical);
  if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
    throw new Error("File is outside this project");
  }
  const fd = fs.openSync(canonical, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error("Not a regular file");
    if (stat.size > limit) throw new Error("File is too large to open");
    const buffer = Buffer.alloc(stat.size + 1);
    let size = 0;
    while (size < buffer.length) {
      const count = fs.readSync(fd, buffer, size, buffer.length - size, null);
      if (!count) break;
      size += count;
    }
    if (size > stat.size) throw new Error("File changed while being opened; try again");
    return buffer.subarray(0, size).toString("base64");
  } finally { fs.closeSync(fd); }
}

try {
  if (operation === "files") process.stdout.write(JSON.stringify(list()));
  else if (operation === "read") process.stdout.write(readFile());
  else throw new Error("Unknown file request");
} catch (error) {
  process.stderr.write(error.message + "\n");
  process.exitCode = 1;
}
