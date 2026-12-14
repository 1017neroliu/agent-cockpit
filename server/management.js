'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { atomic } = require('./history');
const exists = async (file) =>
  fs.lstat(file).then(
    () => true,
    (e) => {
      if (e.code === 'ENOENT') return false;
      throw e;
    },
  );
function management({ P, home, dirs, manageSkill, run, bin, history, validate }) {
  const store = path.join(home, '.agent-cockpit');
  async function log(agent, kind, action, name, ok) {
    if (/sk-|https?:|bearer/i.test(name)) name = '⟪隐藏⟫';
    const file = path.join(store, 'audit', 'operations.jsonl');
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await fs.appendFile(
      file,
      JSON.stringify({
        time: Date.now(),
        user: require('os').userInfo().username,
        agent,
        kind,
        action,
        name,
        ok,
      }) + '\n',
      { mode: 0o600 },
    );
  }
  async function skill({ agent, name, source, target, action }) {
    if (typeof name !== 'string' || !/^[\w][\w.-]*$/.test(name) || !dirs(agent).length)
      throw Error('条目名称或来源无效');
    if (action !== 'sync') return manageSkill(agent, action, name, source);
    if (source === '共享' && !['pi', 'shared'].includes(agent)) throw Error('来源目录不匹配');
    const from = source === '共享' ? P.sharedSkillsDir : dirs(agent)[0],
      to = dirs(target)[0];
    if (!to || from === to) throw Error('请选择其他目标目录');
    const candidates = ['', '.disabled', '.md', '.md.disabled'].map((s) => name + s);
    for (const id of candidates) if (await exists(path.join(to, id))) throw Error('目标存在同名条目，已跳过');
    for (const id of candidates) {
      const file = path.join(from, id);
      if (!(await exists(file))) continue;
      // 跨目录仅创建链接，避免复制凭据。共享软链指向原始条目，删除链接不删除目标。
      const original = await fs.realpath(file);
      if (!(await fs.stat(original)).isDirectory()) throw Error('单文件 Skill 暂不支持目录链接同步');
      await fs.access(path.join(original, 'SKILL.md'));
      await fs.mkdir(to, { recursive: true });
      await fs.symlink(original, path.join(to, id), 'dir');
      return { linked: true };
    }
    throw Error('未找到来源');
  }
  async function pluginPlan({ agent, name, action }) {
    if (
      !['pi', 'codex', 'claude-code'].includes(agent) ||
      !/^([a-zA-Z0-9_]|npm:@?)[\w@./:-]*$/.test(name) ||
      name.includes('..')
    )
      throw Error('插件标识无效');
    if (agent === 'pi' && !/^npm:(?:@[\w.-]+\/)?[\w.-]+(?:@[\w.-]+)?$/.test(name))
      throw Error('Pi 仅支持 npm: 包标识');
    const file = { pi: P.piSettings, codex: P.codexConfig, 'claude-code': P.claudeSettings }[agent];
    const old = await fs.readFile(file, 'utf8').catch((e) => {
      if (e.code === 'ENOENT') return '';
      throw e;
    });
    if (['enable', 'disable'].includes(action)) {
      const enable = action === 'enable';
      let next;
      if (agent === 'codex') {
        const key = `[plugins.${JSON.stringify(name)}]`,
          lines = old.split('\n');
        let i = lines.findIndex((l) => l.trim() === key);
        if (i < 0) {
          lines.push('', key);
          i = lines.length - 1;
        }
        let j = i + 1;
        while (j < lines.length && !/^\s*(?:\[|enabled\s*=)/.test(lines[j])) j++;
        lines.splice(j, /^\s*enabled\s*=/.test(lines[j]) ? 1 : 0, `enabled = ${enable}`);
        next = lines.join('\n');
        await validate(next);
      } else {
        const settings = JSON.parse(old || '{}');
        if (agent === 'pi') {
          const i = (settings.packages || []).findIndex((p) => (p.source || p) === name);
          if (i < 0) throw Error('未配置此包');
          const current = settings.packages[i];
          if (
            typeof current !== 'string' &&
            ['extensions', 'skills', 'prompts', 'themes'].some((k) => current[k]?.length)
          )
            throw Error('此包使用自定义筛选，请在配置文件页修改');
          settings.packages[i] = enable
            ? name
            : { source: name, extensions: [], skills: [], prompts: [], themes: [] };
        } else {
          settings.enabledPlugins ||= {};
          settings.enabledPlugins[name] = enable;
        }
        next = JSON.stringify(settings, null, 2) + '\n';
      }
      await history.write(file, next);
      return { ok: true };
    }
    const commands = {
      pi: { install: ['install', name], remove: ['remove', name], update: ['update', name] },
      'claude-code': {
        install: ['plugin', 'install', name],
        remove: ['plugin', 'uninstall', name],
        update: ['plugin', 'update', name],
      },
      codex: { install: ['plugin', 'add', name], remove: ['plugin', 'remove', name] },
    };
    const args = commands[agent][action];
    if (!Array.isArray(args)) throw Error('当前 CLI 不支持该操作');
    return { file, old, args };
  }
  async function plugin(item) {
    const { agent, name, action } = item;
    if (['enable', 'disable'].includes(action)) throw Error('请预览配置后再切换状态');
    const { file, old, args } = await pluginPlan(item);
    if (old) await atomic(file + '.bak-cockpit', old);
    const result = await run(bin(agent === 'claude-code' ? 'claude' : agent), args, 90000);
    if (!result.ok) throw Error('CLI 操作失败，请检查市场、安装权限和插件标识');
    return { ok: true };
  }
  async function batch({ kind, items }) {
    if (!['plugin', 'skill'].includes(kind) || !Array.isArray(items) || !items.length || items.length > 100)
      throw Error('批量操作数量须为 1 至 100');
    const results = [];
    for (const item of items) {
      const { agent, name, action } = item;
      if (
        typeof name !== 'string' ||
        !['pi', 'claude-code', 'codex', 'shared'].includes(agent) ||
        !['create', 'sync', 'delete', 'enable', 'disable', 'install', 'update', 'remove'].includes(action)
      )
        throw Error('未知操作');
      if (
        kind === 'plugin' &&
        ((agent === 'pi' && ['update', 'remove'].includes(action)) ||
          (agent === 'codex' && action === 'update'))
      ) {
        results.push({
          name,
          ok: false,
          skipped: true,
          message: agent === 'pi' ? 'Pi 仅支持 npm 版本查询，不支持更新或卸载' : 'Codex 没有独立更新命令',
        });
        continue;
      }
      let row;
      try {
        const r = kind === 'skill' ? await skill(item) : await plugin(item);
        row = { name, ok: true, undoToken: r.undoToken };
      } catch (e) {
        row = {
          name,
          ok: false,
          message: /^目标存在/.test(e.message) ? e.message : '操作失败，请检查条目、依赖和目标目录',
        };
      }
      await log(agent, kind, action, /^[\w.:@/-]+$/.test(name) ? name : '未知条目', row.ok);
      results.push(row);
    }
    return { results };
  }
  return { batch, pluginPlan, log };
}
module.exports = { management };
