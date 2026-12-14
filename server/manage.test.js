'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs/promises'),
  os = require('node:os'),
  path = require('node:path');
const { createHistory } = require('./history');
async function temp(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cockpit-ops-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}
test('模板过滤密钥、地址、请求头；加密导出拒绝错误口令，预览不写盘', async (t) => {
  const root = await temp(t),
    history = createHistory(root),
    files = {};
  for (const id of [
    'piSettings',
    'piModels',
    'claudeSettings',
    'claudeProviders',
    'codexConfig',
    'agentNotifyConf',
    'piAuth',
    'codexAuth',
    'piMcp',
  ])
    files[id] = path.join(root, id + '.json');
  const api = require('./transfer').transfer(
    files,
    history,
    async () => {},
    () => {},
    async () => {},
  );
  const data = {
    providers: {
      demo: {
        api: 'openai-responses',
        baseUrl: 'https://demo/fixture-private',
        apiKey: 'fixture-private',
        headers: { Authorization: 'fixture-private' },
        models: [{ id: 'demo' }],
      },
    },
  };
  await fs.writeFile(files.piModels, JSON.stringify(data));
  await assert.rejects(api.pack({ selected: [] }));
  await assert.rejects(api.pack({ selected: ['piAuth'] }));
  await assert.rejects(api.pack({ selected: ['piModels'], secrets: true, password: 'short' }));
  assert.deepEqual(await api.available(), [{ id: 'piModels', template: true }]);
  const safe = await api.pack({ selected: ['piModels'] });
  assert.ok(!JSON.stringify(safe).includes('fixture-private'));
  assert.equal(safe.files.piModels.providers.demo.models[0].id, 'demo');
  const password = 'fixture-long-password';
  const bundle = await api.pack({ password, secrets: true });
  assert.ok(!JSON.stringify(bundle).includes('fixture-private'));
  await assert.rejects(api.restore({ bundle, password: 'wrong' }));
  await fs.writeFile(files.piModels, '{}');
  const preview = await api.restore({ bundle, password });
  assert.equal(await fs.readFile(files.piModels, 'utf8'), '{}');
  assert.ok(!preview.diff.includes('fixture-private'));
  await history.commit(preview.token);
  assert.deepEqual(JSON.parse(await fs.readFile(files.piModels)), data);
});
test('三家会话用量、缓存与未知价格', async (t) => {
  const root = await temp(t),
    timestamp = new Date().toISOString();
  for (const [dir, entry] of [
    [
      '.pi/agent/sessions',
      { message: { role: 'assistant', usage: { input: 2, output: 1, cacheRead: 2, cost: { total: 0.1 } } } },
    ],
    ['.claude/projects', { message: { role: 'assistant', usage: { input_tokens: 4, output_tokens: 1 } } }],
    [
      '.codex/sessions',
      {
        payload: {
          info: { last_token_usage: { input_tokens: 4, cached_input_tokens: 2, output_tokens: 1 } },
        },
      },
    ],
  ]) {
    const parent = path.join(root, dir);
    await fs.mkdir(parent, { recursive: true });
    await fs.writeFile(path.join(parent, 'session.jsonl'), JSON.stringify({ ...entry, timestamp }));
  }
  const { rows } = await require('./local-insights').scan(root);
  assert.equal(rows.length, 3);
  assert.ok(rows.every((r) => r.total === 5));
  assert.equal(rows.filter((r) => r.unknown).length, 2);
});
test('MCP 用户配置增改删保留其他字段', async (t) => {
  const root = await temp(t),
    P = {
      piMcp: path.join(root, 'mcp.json'),
      claudeMcp: path.join(root, 'claude.json'),
      codexConfig: path.join(root, 'config.toml'),
    };
  const mcp = require('./mcp-config').mcpConfig(P, fs.writeFile, async () => {});
  for (const id of ['pi', 'codex', 'claude-code']) {
    const data = { name: 'demo', command: 'node', args: ['app.js'] };
    await mcp.update(id, { ...data, action: 'add' });
    await mcp.update(id, { ...data, command: 'python3', action: 'edit' });
    assert.equal((await mcp.servers()).find((r) => r.agent === id).config.command, 'python3');
    await mcp.update(id, { name: 'demo', action: 'remove' });
    assert.equal((await mcp.servers()).length, 0);
  }
});
test('模拟插件 CLI，安装前备份，记录状态但不保存 CLI 输出', async (t) => {
  const root = await temp(t),
    file = path.join(root, 'settings.json'),
    calls = [];
  await fs.writeFile(file, '{}');
  const manager = require('./management').management({
    home: root,
    P: { piSettings: file },
    bin: (id) => id,
    run: async (cmd, args) => {
      calls.push([cmd, ...args]);
      return { ok: true, stdout: 'fixture-private' };
    },
  });
  const batch = await manager.batch({
    kind: 'plugin',
    items: [{ agent: 'pi', action: 'install', name: 'npm:demo' }],
  });
  assert.ok(batch.results[0].ok);
  assert.deepEqual(calls, [['pi', 'install', 'npm:demo']]);
  assert.equal(await fs.readFile(file + '.bak-cockpit', 'utf8'), '{}');
  assert.ok(
    !(await fs.readFile(path.join(root, '.agent-cockpit/audit/operations.jsonl'), 'utf8')).includes(
      'fixture-private',
    ),
  );
});
test('月预算覆盖自然月第一日，分组只取近 30 日，缺价不补零', () => {
  const { estimate, validatePricing } = require('./local-insights');
  const pricing = { rates: [{ model: 'a', input: 1, output: 2 }], budget: 6 };
  const row = { model: 'a', input: 1e6, output: 1e6, cost: 9, unknown: true, cache: 100 };
  const result = estimate(
    {
      rows: [
        { ...row, date: '2026-12-01' },
        { ...row, date: '2026-12-31' },
        { ...row, date: '2026-12-30', model: 'b', cost: 0 },
      ],
    },
    pricing,
    new Date(2026, 11, 31),
  );
  assert.deepEqual(result.month, { spent: 6, partial: true, alert: true });
  assert.equal(result.rows.length, 2);
  assert.equal(result.rows[0].cost, 3);
  assert.throws(() => validatePricing({ ...pricing, budget: -1 }));
  assert.throws(() => validatePricing({ ...pricing, rates: pricing.rates.concat(pricing.rates) }));
});
test('同名 Skill 包含脚本差异时标为冲突，内部软链标为待核对', async (t) => {
  const root = await temp(t),
    { compareSkills } = require('./skill-hash');
  const dirs = { pi: root, codex: root },
    agents = {};
  for (const id of Object.keys(dirs)) {
    agents[id] = { skills: [{ id, name: 'demo', dir: true }] };
    await fs.mkdir(path.join(root, id));
    await fs.writeFile(path.join(root, id, 'SKILL.md'), 'demo');
  }
  const check = () => {
    compareSkills(agents, dirs);
    return agents.pi.skills[0].comparison;
  };
  assert.equal(check(), '完全重复');
  await fs.writeFile(path.join(root, 'pi', 'main.js'), 'demo');
  assert.equal(check(), '冲突');
  await fs.symlink('main.js', path.join(root, 'pi', 'link'));
  assert.equal(check(), '待核对');
});
test('混选插件仅调用支持的 CLI，跳过项带原因', async (t) => {
  const home = await temp(t),
    calls = [];
  const manager = require('./management').management({
    home,
    P: { claudeSettings: path.join(home, 'settings.json'), codexConfig: path.join(home, 'config.toml') },
    bin: (id) => id,
    run: async (cmd, args) => {
      calls.push([cmd, ...args]);
      return { ok: true };
    },
  });
  const { results } = await manager.batch({
    kind: 'plugin',
    items: ['pi', 'claude-code', 'codex'].flatMap((agent) =>
      ['update', 'remove'].map((action) => ({ agent, action, name: 'demo' })),
    ),
  });
  assert.equal(results.filter((r) => r.skipped && r.message).length, 3);
  assert.deepEqual(
    calls.map((c) => c[2]),
    ['update', 'uninstall', 'remove'],
  );
});
