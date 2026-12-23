// Runs on the connected host. Keep the board's metadata on the wire small even
// when a checkout has years of flow history and task logs.
const fs = require('node:fs');
const path = require('node:path');
const project = fs.realpathSync('.');
const root = path.join(project, '.metaproject', 'flows');
const [operation, name] = process.argv.slice(1);
const maxBytes = 512 * 1024;
const inside = (dir, file) => file.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

function read(dir, file) {
  let fd;
  try {
    const resolved = fs.realpathSync(path.join(dir, file));
    if (!inside(dir, resolved)) return null;
    fd = fs.openSync(resolved, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes) return null;
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const count = fs.readSync(fd, bytes, offset, bytes.length - offset);
      if (!count) break;
      offset += count;
    }
    return offset <= stat.size ? bytes.toString('utf8', 0, offset) : null;
  } catch { return null; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

function packageDir(root, name) {
  if (!/^\d{3}-/.test(name) || name !== path.basename(name) || /[\x00-\x1f\x7f]/.test(name) || Buffer.byteLength(name) > 200)
    throw Error('Invalid flow package name');
  const dir = path.join(root, name);
  if (!fs.lstatSync(dir).isDirectory() || fs.realpathSync(dir) !== dir) throw Error('Flow package is unavailable');
  return dir;
}

function load() {
  let resolved;
  try { resolved = fs.realpathSync(root); }
  catch (e) {
    if (e.code === 'ENOENT' && ['list', 'snapshot'].includes(operation)) return [];
    throw e;
  }
  if (!inside(project, resolved)) throw Error('Flows directory is outside the checkout');
  if (operation === 'snapshot') {
    return fs.readdirSync(resolved, {withFileTypes:true})
      .filter(entry => entry.isDirectory() && /^\d{3}-/.test(entry.name))
      .map(entry => {
        try {
          const stat = fs.lstatSync(path.join(resolved, entry.name, 'flow.json'));
          return [entry.name, stat.size, stat.mtimeMs];
        } catch { return [entry.name]; }
      }).sort((a, b) => a[0].localeCompare(b[0]));
  }
  if (operation === 'list') {
    const result = [];
    const entries = fs.readdirSync(resolved, {withFileTypes:true});
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^\d{3}-/.test(entry.name) || Buffer.byteLength(entry.name) > 200 || /[\x00-\x1f\x7f]/.test(entry.name)) continue;
      const dir = packageDir(resolved, entry.name);
      let flow;
      try { flow = JSON.parse(read(dir, 'flow.json')); } catch { /* The board shows a broken card. */ }
      let summary = null;
      if (flow && typeof flow === 'object' && !Array.isArray(flow)) {
        const {id, title, status, previousStatus, owner, source, pr, baseBranch, updatedAt} = flow;
        const keys = value => Object.fromEntries(Object.keys(value ?? {}).map(key => [key, null]));
        const exceptions = rows => Array.isArray(rows) && rows.some(row => row?.exceptions?.length)
          ? [{exceptions:[true]}] : [];
        const closure = flow.status === 'closed' && flow.closure && typeof flow.closure === 'object'
          ? {kind: flow.closure.kind, reason: flow.closure.reason, closedAt: flow.closure.closedAt} : undefined;
        summary = {id, title, status, previousStatus, owner, source, pr, baseBranch, updatedAt, closure,
          tasks: Array.isArray(flow.tasks) ? flow.tasks.map(task => ({status:task?.status})) : [],
          acKinds:keys(flow.acKinds), acConfirmed:keys(flow.acConfirmed),
          signatures:exceptions(flow.signatures), completionAttempts:exceptions(flow.completionAttempts)};
      }
      const criteria = read(dir, 'acceptance-criteria.md');
      result.push({name:entry.name, summary, criteriaCount:criteria === null ? null : (criteria.match(/^\s*- AC\d+:/gm) || []).length});
    }
    return result;
  }
  const dir = packageDir(resolved, name);
  if (operation === 'exists') {
    // The status gates the action that follows; null when flow.json or the field cannot be read.
    let status;
    try { status = JSON.parse(read(dir, 'flow.json'))?.status; } catch { /* Reported as null. */ }
    return {status: typeof status === 'string' ? status : null};
  }
  if (operation !== 'detail') throw Error('Unknown flow operation');
  const files = {};
  for (const file of ['flow.json','acceptance-criteria.md','journal.md','description.md','plan.md','context.md']) files[file] = read(dir, file);
  return files;
}
try { process.stdout.write(JSON.stringify(load())); }
catch (e) { console.error(e.message); process.exitCode = 1; }
