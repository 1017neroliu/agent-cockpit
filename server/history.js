'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');

const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const uid = () => crypto.randomBytes(24).toString('hex');
const read = (file) =>
  fs.readFile(file, 'utf8').catch((e) => {
    if (e.code === 'ENOENT') return null;
    throw e;
  });
async function atomic(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.' + uid();
  try {
    await fs.writeFile(temp, data, { flag: 'wx', mode: 0o600 });
    await fs.rename(temp, file);
  } finally {
    await fs.rm(temp, { force: true });
  }
}
function seal(data, key, aad) {
  const iv = crypto.randomBytes(12),
    cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad));
  return Buffer.concat([iv, cipher.update(data), cipher.final(), cipher.getAuthTag()]);
}
function open(data, key, aad) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(data.subarray(-16));
  return Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]).toString();
}
function fields(text, file) {
  const result = new Map();
  if (text === null) return result;
  if (file.endsWith('.json')) {
    function walk(node, key) {
      if (node && typeof node === 'object' && Object.keys(node).length) {
        for (const [k, v] of Object.entries(node)) walk(v, key ? key + '.' + k : k);
      } else result.set(key, JSON.stringify(node));
    }
    walk(JSON.parse(text), '');
  } else {
    let section = '';
    for (const line of text.split('\n')) {
      const header = line.match(/^\s*\[([^\]]+)\]/),
        kv = line.match(/^\s*([\w.-]+)\s*=\s*(.*)$/);
      if (header) section = header[1] + '.';
      if (kv) result.set(section + kv[1], kv[2]);
    }
  }
  return result;
}
function changes(file, before, after) {
  const a = fields(before, file),
    b = fields(after, file);
  return [...new Set([...a.keys(), ...b.keys()])]
    .filter((k) => a.get(k) !== b.get(k))
    .map((field) => {
      const item = {
        field: field.replace(/(?:sk-|Bearer |https?:\/\/)[^\s]+/gi, '⟪隐藏⟫'),
        action: !a.has(field) ? '新增' : !b.has(field) ? '删除' : '修改',
      };
      if (
        path.basename(file) === 'auth.json' ||
        /key|secret|token|password|cookie|authorization|headers|credential/i.test(field)
      ) {
        for (const [name, map] of [
          ['before', a],
          ['after', b],
        ])
          if (map.has(field)) {
            let v = map.get(field);
            try {
              v = JSON.parse(v);
            } catch {}
            item[name] = hash(String(v)).slice(0, 8);
          }
      }
      return item;
    });
}
function difference(file, before, after) {
  // 配置可包含命令、注释及自定义密钥名。仅对已知的非敏感项展示值。
  const a = fields(before, file),
    b = fields(after, file);
  const visible =
    /^(defaultModel|defaultProvider|model|model_provider|provider\.model|theme|presence|auto_mode|terminal|local_sound|desktop_popup|bark|wled|quiet_hours|agents|min_task_seconds|providers\.[\w-]+\.(api|authStyle|model|models\.\d+\.id)|enabledPlugins\.[\w@.-]+)$/;
  const lines = [];
  for (const { field } of changes(file, before, after)) {
    for (const [mark, map] of [
      ['-', a],
      ['+', b],
    ]) {
      if (!map.has(field)) continue;
      const value = map.get(field);
      lines.push(
        `${mark} ${field}　${(visible.test(field) || (path.basename(file) === 'pricing.json' && /^(budget|rates\.\d+\.(input|model|output))$/.test(field))) && !/^"?sk-/i.test(value) && !/[#?&]/.test(value) ? value : '••••••••'}`,
      );
    }
  }
  return lines.join('\n') || (before === after ? '无内容变化' : '文件格式或注释发生变化');
}
function createHistory(home) {
  const root = path.join(home, '.agent-cockpit'),
    dir = path.join(root, 'history', 'snapshots');
  const keyfile = path.join(root, 'history.key'),
    log = path.join(root, 'audit', 'changes.jsonl');
  const plans = new Map(),
    context = new AsyncLocalStorage();
  let queue = Promise.resolve();
  function serial(fn) {
    const result = queue.then(fn);
    queue = result.catch(() => {});
    return result;
  }
  async function key(create = false) {
    if (create) {
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      try {
        await fs.writeFile(keyfile, crypto.randomBytes(32), { flag: 'wx', mode: 0o600 });
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
      }
    }
    return fs.readFile(keyfile);
  }
  async function records() {
    return ((await read(log)) || '')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .filter((r) => Date.now() - r.time < 180 * 86400000);
  }
  async function list(file) {
    return (await records()).filter((r) => !file || r.file === file).reverse();
  }
  async function version(file, id) {
    if (!id) return read(file);
    if (!/^[a-f0-9]{48}$/.test(id)) throw Error('无效快照');
    if (!(await list(file)).some((r) => r.snapshot === id)) throw Error('快照不存在或已过期');
    return open(await fs.readFile(path.join(dir, id)), await key(), file + id);
  }
  async function apply(plan) {
    const entries = [...plan.files.values()].filter((e) => e.before !== e.after);
    if (!entries.length) return plan.response;
    for (const e of entries)
      if ((await read(e.file)) !== e.before) throw Error('文件已经变化，请刷新后重新预览');
    const history = await records(),
      remove = [],
      written = [];
    const retained = new Set(history.map((r) => r.snapshot));
    for (const id of await fs.readdir(dir).catch(() => []))
      if (/^[a-f0-9]{48}$/.test(id) && !retained.has(id)) remove.push(id);
    const master = await key(true);
    for (const { file, before, after } of entries) {
      const snapshot = before === null ? null : uid();
      const agent = file.endsWith('/pricing.json')
        ? 'Agent Cockpit'
        : file.includes('/.pi/')
          ? 'Pi'
          : file.includes('/.codex/')
            ? 'Codex'
            : file.includes('/.agent-notify/')
              ? '通知'
              : 'Claude Code';
      const row = {
        time: Date.now(),
        user: os.userInfo().username,
        source: plan.source,
        agent,
        file,
        snapshot,
        changes: changes(file, before, after),
      };
      if (snapshot) {
        await atomic(path.join(dir, snapshot), seal(before, master, file + snapshot));
        await atomic(file + '.bak-cockpit', before);
      }
      history.push(row);
      for (const old of history.filter((r) => r.file === file && r.snapshot).slice(0, -30)) {
        remove.push(old.snapshot);
        old.snapshot = null;
      }
    }
    try {
      for (const e of entries) {
        if ((await read(e.file)) !== e.before) throw Error('并发修改，请重新预览');
        await atomic(e.file, e.after);
        written.push(e);
      }
      await atomic(log, history.map((r) => JSON.stringify(r)).join('\n') + '\n');
    } catch (error) {
      for (const e of written.reverse())
        if ((await read(e.file)) === e.after) {
          if (e.before === null) await fs.rm(e.file);
          else await atomic(e.file, e.before);
        }
      throw error;
    }
    for (const id of remove) await fs.rm(path.join(dir, id), { force: true }).catch(() => {});
    return plan.response;
  }
  async function write(file, after, revision) {
    const plan = context.getStore();
    if (!plan)
      return serial(async () => {
        const before = await read(file);
        if (revision && hash(before || '') !== revision) throw Error('文件已变更，请刷新后重新预览');
        return apply({ source: '配置文件', files: new Map([[file, { file, before, after }]]) });
      });
    if (!plan.files.has(file)) plan.files.set(file, { file, before: await read(file) });
    plan.files.get(file).after = after;
  }
  async function preview(source, action) {
    return serial(async () => {
      const plan = { files: new Map(), source, expires: Date.now() + 600000 };
      plan.response = await context.run(plan, action);
      const diff = [...plan.files.values()]
        .filter((e) => e.before !== e.after)
        .map((e) => `${path.basename(e.file)}\n${difference(e.file, e.before, e.after)}`)
        .join('\n');
      if (!diff) return { diff: '无内容变化' };
      for (const [k, p] of plans) if (p.expires < Date.now()) plans.delete(k);
      if (plans.size >= 64) plans.delete(plans.keys().next().value);
      const token = uid();
      plans.set(token, plan);
      setTimeout(() => plans.delete(token), 600000).unref();
      return { diff, token };
    });
  }
  function commit(token, undo) {
    return serial(async () => {
      const plan = plans.get(token);
      plans.delete(token);
      if (!plan || plan.expires < Date.now()) throw Error('预览已失效，请重新比较');
      if (!plan.undo) return apply(plan);
      const changed = await undo.change(plan.undo, () => apply(plan));
      return { ...changed.result, undoToken: changed.undoToken };
    });
  }
  return { write, preview, commit, list, version, serial, plan: () => context.getStore(), difference };
}
module.exports = { createHistory, atomic, seal, open, hash, changes, difference };
