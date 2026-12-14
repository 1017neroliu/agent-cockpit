'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs/promises'),
  path = require('node:path'),
  os = require('node:os');
const { handshake } = require('./diagnostics');
const run = require('node:util').promisify(require('node:child_process').execFile);
test('隔离 stdio 模拟服务完成 MCP 初始化握手', async () => {
  const script = `process.stdin.once('data',()=>console.log(JSON.stringify({id:1,result:{serverInfo:{name:'test'},protocolVersion:'2025-03-26'}})))`;
  assert.ok(await handshake({ command: process.execPath, args: ['-e', script] }, os.tmpdir()));
});
test('通知事件不持久化正文、地址和通道返回文本', async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'event-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const env = { HOME: home, PATH: '/usr/bin:/bin' };
  await run(
    'python3',
    [path.join(__dirname, '../integrations/events.py'), 'pi', 'done', 'bark', 'failed', '1', 'not-allowed'],
    { env },
  );
  const data = await fs.readFile(path.join(home, '.agent-cockpit/notifications/events.jsonl'), 'utf8');
  assert.equal(JSON.parse(data).retry, 1);
  assert.ok(!data.includes('not-allowed'));
});
test('全检保存总耗时，跳过的项目和仅配置凭据单列为信息', async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'check-summary-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const service = require('./diagnostics').diagnostics({
    home,
    P: { piAuth: 'auth' },
    configPaths: () => [],
    bin: (id) => id,
    run: async () => ({ ok: true, stdout: '1.2.3' }),
    readJson: async (file) => (file === 'auth' ? { demo: {} } : JSON.parse(await fs.readFile(file, 'utf8'))),
    buildState: async () => ({
      agents: {
        pi: {
          label: 'Pi',
          settings: { defaultProvider: 'demo' },
          providers: [{ id: 'demo', models: ['m'] }, { id: 'empty' }],
        },
      },
      notify: { conf: { bark: 'yes' } },
    }),
    servers: async () => [{ agent: 'pi', name: 'sample', config: { command: 'demo' } }],
  });
  const data = await service.check({});
  assert.ok(Number.isInteger(data.elapsedMs) && data.elapsedMs >= 0);
  assert.equal(data.rows.filter((r) => r.status === 'info').length, 4);
  assert.deepEqual(
    data.rows.filter((r) => r.status === 'warn').map((r) => r.name),
    ['Pi · empty'],
  );
  assert.deepEqual(await service.latest(), data);
});
