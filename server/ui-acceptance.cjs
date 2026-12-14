'use strict';
// 复用 ui-smoke 的临时 HOME，可选输出验收截图。
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
module.exports = async function acceptance(page, home) {
  const dir = process.env.COCKPIT_ACCEPTANCE_DIR;
  if (dir) await fs.mkdir(dir, { recursive: true });
  const el = (selector) => page.locator(selector).first();
  const click = (selector) => el(selector).click();
  const nav = (name) => click(`nav [data-view=${name}]`);
  const close = () => click('dialog[open] [data-close]');
  const shot = async (name, selector = 'dialog[open]') => {
    const item = el(selector);
    assert.doesNotMatch(
      await item.innerText(),
      /private-browser-fixture|private-auth-fixture|hidden-preview-value/,
    );
    assert.ok(await item.evaluate((e) => e.scrollWidth <= e.clientWidth + 1), name);
    if (dir) await item.screenshot({ path: path.join(dir, name + '.png'), animations: 'disabled' });
  };
  await page.keyboard.press('Meta+k');
  await page.waitForSelector('#quick-find');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#quick-find', { state: 'detached' });
  const skillBar = '#skills-panel .batch';
  assert.match(await el(skillBar).innerText(), /批量操作/);
  await shot('07-skills', '#view-skills > .card');
  for (const width of [768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    assert.ok(
      await el(skillBar).evaluate(
        (e) =>
          e.scrollWidth <= e.clientWidth &&
          [...e.querySelectorAll('label')].every((l) => l.scrollWidth <= l.clientWidth + 1),
      ),
    );
    if (width === 390) await shot('07-mobile', skillBar);
  }
  await page.setViewportSize({ width: 1280, height: 1050 });
  await nav('plugins');
  await page.evaluate(() => {
    S.agents.pi.packages = ['memory', 'memorize', 'workspace'].map((name) => ({
      spec: 'npm:' + name,
      installed: true,
      version: '1.0',
    }));
    renderPlugins();
  });
  const input = el('#plugin-search');
  const assertSearch = async (value, count) => {
    assert.equal(await input.inputValue(), value);
    assert.equal(await input.evaluate((e) => e.selectionStart), value.length);
    assert.equal(await page.locator('#plugin-installed tbody tr').count(), count);
    assert.match(await el('#plugin-installed').innerText(), /npm:memory/);
  };
  await input.click();
  await page.keyboard.type('me');
  await assertSearch('me', 2);
  await page.keyboard.type('mory');
  await assertSearch('memory', 1);
  await shot('01-type', '#plugins-panel > .card');
  await page.keyboard.press('Backspace');
  await assertSearch('memor', 2);
  await shot('01-backspace', '#plugins-panel > .card');
  await input.fill('');
  // 只在隔离浏览器上下文内模拟剪贴板的数据源，按实际粘贴快捷键触发输入。
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate(() => navigator.clipboard.writeText('memory'));
  await page.keyboard.press('Control+v');
  await assertSearch('memory', 1);
  await shot('01-paste', '#plugins-panel > .card');
  await input.fill('');
  const plugin = '[aria-label="插件所属 Agent"]';
  await el(plugin).selectOption('pi');
  const check = el('[aria-label="操作"] option[value=check]');
  assert.ok(await check.isDisabled());
  assert.match(await check.getAttribute('title'), /先填写/);
  await shot('08-empty', '#plugins-panel > .card:last-child');
  await el('[aria-label="插件标识"]').fill('npm:memory');
  assert.ok(await check.isEnabled());
  await nav('files');
  await page.waitForFunction(() => document.querySelector('#file-editor').value.length);
  const toml = path.join(home, '.codex/config.toml');
  const editor = el('#file-editor');
  await el('#file-select').selectOption(toml);
  await page.waitForFunction(() => document.querySelector('#file-editor').value.startsWith('model ='));
  await click('#audit-open');
  assert.match(await el('dialog').innerText(), /暂无操作记录/);
  await shot('07-empty');
  await close();
  const initial = await editor.inputValue(),
    changed = initial + '# 本地调试时使用默认模型\n';
  await editor.fill(changed);
  await click('#file-save');
  assert.match(await el('dialog .diff .added').innerText(), /新 \d+ │ # 本地调试时使用默认模型/);
  await shot('02-comment');
  await page.keyboard.press('Escape');
  await editor.fill(initial.replace('"first"', '"second"') + 'api_key = "hidden-preview-value"\n');
  await click('#file-save');
  const diff = await el('dialog .diff').innerText();
  assert.match(diff, /- 旧 1 │ model = "first"/);
  assert.match(diff, /\+ 新 1 │ model = "second"/);
  assert.match(diff, /api_key = •/);
  await shot('02-field');
  await page.keyboard.press('Escape');
  await editor.fill(changed);
  assert.equal(
    await page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))),
    true,
  );
  await shot('04-actions', '#view-files .action-bar');
  await el('#file-select').selectOption(path.join(home, '.pi/agent/models.json'));
  await shot('04-file');
  await click('.draft-dialog [value=keep]');
  assert.equal(await editor.inputValue(), changed);
  assert.equal(await el('#file-select').inputValue(), toml);
  await click('.refresh');
  await shot('04-refresh');
  await click('.draft-dialog [value=keep]');
  assert.equal(await editor.inputValue(), changed);
  await nav('skills');
  await shot('04-tab');
  await click('.draft-dialog [value=cancel]');
  await click('#file-discard');
  assert.equal(await editor.inputValue(), initial);
  assert.ok(await el('#file-save').isDisabled());
  await editor.fill(changed);
  await click('.refresh');
  await click('.draft-dialog [value=discard]');
  await page.waitForFunction(() => !document.querySelector('#file-save').classList.contains('primary'));
  assert.equal(await editor.inputValue(), initial);
  await page.waitForLoadState('networkidle');
  await editor.fill(changed);
  await el('#file-select').selectOption(path.join(home, '.pi/agent/models.json'));
  await click('.draft-dialog [value=discard]');
  await page.waitForFunction(() => document.querySelector('#file-editor').value.includes('⟪凭据⟫'));
  await el('#file-select').selectOption(toml);
  await page.waitForFunction(() => document.querySelector('#file-editor').value.startsWith('model ='));
  assert.equal(await editor.inputValue(), initial);
  await editor.fill(changed);
  await nav('skills');
  await click('.draft-dialog [value=discard]');
  await page.waitForSelector('#view-skills.active');
  assert.equal(await editor.inputValue(), initial);
  assert.equal(await fs.readFile(toml, 'utf8'), initial);
  await nav('notify');
  const rows = ['failed', 'accepted', 'muted'].map((status, i) => ({
    time: Date.now() - i * 60000,
    agent: 'pi',
    kind: i === 1 ? 'test' : 'done',
    channel: i === 2 ? 'policy' : 'bark',
    status,
    retry: i === 1 ? 1 : 0,
  }));
  await page.route('**/api/events', (route) => route.fulfill({ json: { events: rows } }));
  await click('#events-open');
  assert.match(await el('dialog').innerText(), /自动重试上限为 0 次/);
  assert.match(await el('#event-list').innerText(), /尝试次数 1\s+下次重试时间 —/);
  assert.match(await el('#event-list').innerText(), /尝试次数 —/);
  await shot('03-policy');
  await shot('05-events', '#event-list');
  await close();
  await page.unroute('**/api/events');
  await nav('skills');
};
