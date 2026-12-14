'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { createReadStream } = require('node:fs');
const { createInterface } = require('node:readline');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const exec = promisify(execFile);
const roots = { Pi: '.pi/agent/sessions', 'Claude Code': '.claude/projects', Codex: '.codex/sessions' };
async function* logs(dir) {
  for (const item of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const file = path.join(dir, item.name);
    if (item.isDirectory()) yield* logs(file);
    else if (item.isFile() && file.endsWith('.jsonl')) yield file;
  }
}
const n = (v) => (Number.isFinite(v) && v >= 0 ? v : 0);
const day = (d) =>
  [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join(
    '-',
  );
async function scan(home, days = 30) {
  const rows = new Map(),
    limits = [],
    sessions = [],
    seen = new Set();
  const cutoff = Date.now() - days * 86400000;
  for (const [agent, root] of Object.entries(roots))
    for await (const file of logs(path.join(home, root))) {
      const stat = await fs.stat(file).catch(() => null);
      if (!stat || stat.mtimeMs < cutoff) continue;
      let model = '',
        lastTotal = -1,
        lastTime = 0;
      try {
        for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
          let event;
          try {
            event = JSON.parse(line);
          } catch {
            continue;
          }
          const p = event.payload || {},
            msg = event.message || {};
          if (event.type === 'turn_context') model = p.model || model;
          const time = new Date(event.timestamp || msg.timestamp).getTime();
          if (!time || time < cutoff) continue;
          lastTime = Math.max(time, lastTime);
          const codex = agent === 'Codex';
          if (codex && p.rate_limits?.primary && time > Date.now() - 86400000) {
            const limit = p.rate_limits.primary;
            if (
              Number.isFinite(limit.used_percent) &&
              (!limit.resets_at || limit.resets_at * 1000 > Date.now())
            )
              limits.push({ time, percent: n(limit.used_percent) });
          }
          const u = codex ? p.info?.last_token_usage : msg.usage;
          if (!u || (!codex && msg.role !== 'assistant')) continue;
          if (codex && p.info.total_token_usage) {
            const total = p.info.total_token_usage.total_tokens;
            if (total === lastTotal) continue;
            lastTotal = total;
          }
          const id = msg.id || event.id;
          if (id) {
            if (seen.has(agent + id)) continue;
            seen.add(agent + id);
          }
          const name = String(msg.model || model || '未知模型').slice(0, 120);
          const date = day(new Date(time)),
            key = JSON.stringify([agent, date, name]);
          const row = rows.get(key) || {
            date,
            agent,
            model: name,
            input: 0,
            output: 0,
            cache: 0,
            total: 0,
            cost: 0,
            unknown: false,
          };
          const cache =
            n(u.cacheRead) +
            n(u.cacheWrite) +
            n(u.cache_read_input_tokens) +
            n(u.cache_creation_input_tokens) +
            n(u.cached_input_tokens);
          const input = Math.max(0, n(u.input ?? u.input_tokens) - n(u.cached_input_tokens)),
            output = n(u.output ?? u.output_tokens);
          row.cache += cache;
          row.input += input;
          row.output += output;
          row.total += input + output + cache;
          const cost = u.cost?.total ?? event.costUSD;
          if (n(cost) > 0) row.cost += cost;
          else row.unknown = true;
          rows.set(key, row);
        }
      } catch {
        continue;
      }
      if (lastTime) sessions.push({ agent, time: lastTime });
    }
  return {
    rows: [...rows.values()].sort((a, b) => b.date.localeCompare(a.date)),
    limits: limits
      .sort((a, b) => b.time - a.time)
      .slice(0, 1)
      .filter((r) => r.percent >= 80),
    sessions: sessions.sort((a, b) => b.time - a.time).slice(0, 12),
  };
}
async function processes() {
  const { stdout } = await exec('ps', [
    '-u',
    String(process.getuid()),
    '-o',
    'pid=,comm=,stat=,etime=',
  ]).catch(() => ({ stdout: '' }));
  return stdout
    .trim()
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter(([, cmd]) => /^(pi|claude|codex|pi-coding-agent)$/.test(cmd))
    .map(([pid, cmd, state, elapsed]) => ({ pid, cmd, state, elapsed, suspect: /^[DTZ]/.test(state) }));
}
// 月度预算按本地自然月统计。缓存单列，不套用普通输入价。
function validatePricing({ rates, budget }) {
  const valid = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1e9;
  if (!Array.isArray(rates) || !valid(budget)) throw Error('预算须为非负金额');
  const names = new Set();
  const prices = rates.map(({ model, input, output }) => {
    if (
      typeof model !== 'string' ||
      !model.trim() ||
      model.length > 120 ||
      names.has(model) ||
      !valid(input) ||
      !valid(output)
    )
      throw Error('请检查模型名称和输入、输出单价');
    names.add(model);
    return { model, input, output };
  });
  return { rates: prices, budget };
}
function estimate(data, pricing, now = new Date()) {
  const { rates, budget } = validatePricing(pricing);
  const prices = new Map(rates.map((r) => [r.model, r]));
  const start = new Date(now);
  start.setDate(start.getDate() - 29);
  const month = day(now).slice(0, 7);
  let spent = 0,
    partial = false;
  const rows = data.rows
    .map((row) => {
      const price = prices.get(row.model);
      const cost = price ? (row.input * price.input + row.output * price.output) / 1e6 : row.cost;
      const unknown = !price && row.unknown;
      if (row.date.startsWith(month) && row.date <= day(now)) {
        spent += cost;
        partial ||= unknown;
      }
      return { ...row, cost, unknown };
    })
    .filter((r) => r.date >= day(start) && r.date <= day(now));
  return {
    ...data,
    rows,
    pricing: { rates, budget },
    month: { spent, partial, alert: budget > 0 && spent >= budget },
  };
}
module.exports = { scan, processes, estimate, validatePricing };
