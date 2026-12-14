'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const fs = require('node:fs/promises'),
  path = require('node:path'),
  os = require('node:os');
const { createHistory, hash } = require('./history');
test('预览无写入，确认后保留加密快照、脱敏审计和滚动备份，拒绝重放与冲突', async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'ledger-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const h = createHistory(home),
    file = path.join(home, 'models.json');
  const before = '{"apiKey":"fixture-one"}',
    after = '{"apiKey":"fixture-two"}';
  await fs.writeFile(file, before);
  const plan = () => h.preview('模型', () => h.write(file, after));
  const { diff, token } = await plan();
  assert.ok(!diff.includes('fixture'));
  assert.equal(await fs.readFile(file, 'utf8'), before);
  const stale = await plan();
  await h.commit(token);
  await assert.rejects(h.commit(token));
  await assert.rejects(h.commit(stale.token));
  const [item] = await h.list(file);
  assert.ok(!JSON.stringify(item).includes('fixture'));
  assert.equal(item.changes[0].after, hash('fixture-two').slice(0, 8));
  assert.equal(await h.version(file, item.snapshot), before);
  assert.equal(await fs.readFile(file + '.bak-cockpit', 'utf8'), before);
  const snap = path.join(home, '.agent-cockpit/history/snapshots', item.snapshot);
  assert.ok(!(await fs.readFile(snap)).includes('fixture'));
  await fs.appendFile(snap, '!');
  await assert.rejects(h.version(file, item.snapshot));
});
