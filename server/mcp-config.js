'use strict';
const fs = require('node:fs/promises');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const exec = promisify(execFile);
function mcpConfig(P, write, validate) {
  const paths = { pi: P.piMcp, 'claude-code': P.claudeMcp, codex: P.codexConfig };
  async function load(agent) {
    const file = paths[agent];
    try {
      const text = await fs.readFile(file, 'utf8');
      if (agent === 'codex') {
        const { stdout } = await exec('python3', [
          '-c',
          'import json,toml,sys;print(json.dumps(toml.load(sys.argv[1]).get("mcp_servers",{})))',
          file,
        ]);
        return { text, map: JSON.parse(stdout) };
      }
      const obj = JSON.parse(text);
      return { obj, map: obj.mcpServers || {} };
    } catch (e) {
      if (e.code === 'ENOENT' && e.path === file) return { text: '', obj: {}, map: {} };
      throw Error('无法解析 MCP 配置，请检查文件和 TOML 解析器');
    }
  }
  async function servers() {
    const rows = [];
    for (const agent of Object.keys(paths)) {
      try {
        const { map } = await load(agent);
        for (const [name, config] of Object.entries(map)) rows.push({ agent, name, config });
      } catch {
        rows.push({ agent, name: '配置读取失败', config: { disabled: true } });
      }
    }
    return rows;
  }
  async function update(agent, { name, action, command, args }) {
    if (
      !Object.hasOwn(paths, agent) ||
      !/^[\w-]+$/.test(name) ||
      !['add', 'edit', 'remove', 'enable', 'disable'].includes(action)
    )
      throw Error('MCP 名称或操作无效');
    const { text, obj, map } = await load(agent),
      exists = Object.hasOwn(map, name);
    if (action === 'add' ? exists : !exists) throw Error('MCP 条目已变化，请刷新');
    const next = { ...map[name] };
    if (exists && (!next.command || next.url || next.httpUrl)) throw Error('仅支持用户级本地 stdio 服务');
    if (action === 'add' || action === 'edit') {
      if (!args)
        [command, ...args] = String(command || '')
          .trim()
          .split(/\s+/);
      if (
        !command ||
        !Array.isArray(args) ||
        args.some((x) => typeof x !== 'string') ||
        /[\n\r]/.test(command)
      )
        throw Error('请填写程序及参数');
      Object.assign(next, { command, args });
    } else if (action !== 'remove') {
      if (agent === 'codex') next.enabled = action === 'enable';
      else next.disabled = action === 'disable';
    }
    if (agent === 'codex') {
      const header = `[mcp_servers.${name}]`,
        lines = text.split('\n');
      const start = lines.findIndex((line) => line.trim() === header);
      if (exists && start < 0) throw Error('此 TOML 表使用特殊格式，请在配置文件中修改');
      let end = start + 1;
      while (end < lines.length && !/^\s*\[/.test(lines[end])) end++;
      if (action === 'remove') {
        if (lines.some((l) => l.trim().startsWith(`[mcp_servers.${name}.`)))
          throw Error('包含嵌套配置，请在配置文件页确认删除');
        lines.splice(start, end - start);
      } else {
        if (!exists) {
          lines.push('', header);
          end = lines.length;
        }
        for (const k of action === 'enable' || action === 'disable' ? ['enabled'] : ['command', 'args']) {
          const i = lines.findIndex((l, i) => i > start && i < end && new RegExp(`^\\s*${k}\\s*=`).test(l));
          const line = k + ' = ' + JSON.stringify(next[k]);
          if (exists && i >= 0) lines[i] = line;
          else lines.splice(end++, 0, line);
        }
      }
      const updated = lines.join('\n');
      await validate(updated);
      await write(paths[agent], updated);
    } else {
      if (action === 'remove') delete map[name];
      else Object.defineProperty(map, name, { value: next, enumerable: true, configurable: true });
      obj.mcpServers = map;
      await write(paths[agent], JSON.stringify(obj, null, 2) + '\n');
    }
    return { ok: true, output: 'MCP 配置已保存' };
  }
  return { servers, update };
}
module.exports = { mcpConfig };
