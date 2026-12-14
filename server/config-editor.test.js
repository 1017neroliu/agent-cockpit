"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { project, mergeMasked, createConfigEditor } = require("./config-editor");
const { parseSkillText } = require("./skill-meta");
const { createUndoStore } = require("./undo");

test("Skills 描述解析支持 YAML 块文本、引号和损坏数据兜底", () => {
  for (const marker of ["|", ">-", "|-"]) {
    const result = parseSkillText(`---\r\nname: demo\r\ndescription: ${marker}\r\n  First line\r\n  Second line\r\n---\r\n# Demo`);
    assert.equal(result.description, "First line Second line");
  }
  assert.equal(parseSkillText('---\nname: "demo"\ndescription: "quoted description"\n---\n').description, "quoted description");
  assert.match(parseSkillText('---\ndescription: "broken\n---\n').description, /暂无可用描述/);
  assert.equal(parseSkillText("# Fallback\nBody").description, "Fallback");
});

test("JSON 和 TOML 默认掩码，编辑普通字段仍完整保留原凭据", () => {
  const content = JSON.stringify({ provider: { apiKey: "private-test-key", headers: { Authorization: "Bearer sensitive" }, model: "old" } });
  const masked = project(content, "models.json").content;
  assert.ok(!masked.includes("private-test-key")); assert.ok(!masked.includes("Bearer sensitive"));
  const next = JSON.parse(mergeMasked(masked.replace('"old"', '"new"'), content, "models.json"));
  assert.equal(next.provider.apiKey, "private-test-key"); assert.equal(next.provider.headers.Authorization, "Bearer sensitive"); assert.equal(next.provider.model, "new");
  const toml = 'model = "old"\napi_key = "test-secret"\n';
  const safe = project(toml, "config.toml").content;
  assert.ok(!safe.includes("test-secret"));
  assert.equal(mergeMasked(safe.replace('"old"', '"new"'), toml, "config.toml"), toml.replace('"old"', '"new"'));
  const modes = JSON.parse(project('{"auth_mode":"apikey","nested":{"auth_mode":"apikey"}}', "auth.json", true).content);
  assert.equal(modes.auth_mode, "apikey"); assert.notEqual(modes.nested.auth_mode, "apikey");
  assert.ok(!project('{"auth_mode":"unknown-value"}', "auth.json", true).content.includes("unknown-value"));
  const auth = project('{"tokens":{"access":"private","refresh":"refresh-value"},"account":"email@example.com"}', "auth.json", true).content;
  assert.ok(!auth.includes("private")); assert.ok(!auth.includes("refresh-value")); assert.ok(!auth.includes("email@example.com"));
});

test("编辑器强制预览、并发校验、认证只读解锁和可比较的备份恢复", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cockpit-editor-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const models = path.join(root, "models.json"), auth = path.join(root, "auth.json");
  await fs.writeFile(models, '{"apiKey":"never-show","model":"first"}');
  await fs.writeFile(auth, '{"tokens":{"access_token":"private-token"}}');
  const writeFileSafe = async (file, content) => { await fs.copyFile(file, file + ".bak-cockpit"); await fs.writeFile(file, content); };
  const editor = createConfigEditor({ files: () => [models, auth], authFiles: [auth], writeFileSafe, validateToml: async () => {} });
  const initial = await editor("read", { path: models });
  assert.ok(!initial.content.includes("never-show"));
  await assert.rejects(editor("write", { path: models, content: "{}" }), /先预览/);
  const preview = await editor("preview", { path: models, revision: initial.revision, content: initial.content.replace('"first"', '"second"') });
  assert.ok(!preview.diff.includes("never-show")); assert.match(preview.diff, /second/);
  await editor("write", { path: models, previewToken: preview.previewToken });
  assert.equal(JSON.parse(await fs.readFile(models, "utf8")).apiKey, "never-show");
  const updated = await editor("read", { path: models });
  assert.equal(updated.backup, true);
  const restore = await editor("restore-preview", { path: models, revision: updated.revision });
  assert.match(restore.diff, /first/);
  await editor("write", { path: models, previewToken: restore.previewToken });
  assert.equal(JSON.parse(await fs.readFile(models, "utf8")).model, "first");
  await assert.rejects(editor("preview", { path: models, revision: "stale", content: "{}" }), /其他操作修改/);
  const locked = await editor("read", { path: auth });
  assert.equal(locked.readOnly, true); assert.ok(!locked.content.includes("private-token"));
  await assert.rejects(editor("preview", { path: auth, revision: locked.revision, content: "{}" }), /默认只读/);
  const displayOnly = await editor("read", { path: auth, reveal: true, confirmReveal: true });
  assert.equal(displayOnly.readOnly, true);
  await assert.rejects(editor("preview", { path: auth, revision: displayOnly.revision, content: "{}", accessToken: displayOnly.accessToken }), /默认只读/);
  const unlocked = await editor("read", { path: auth, reveal: true, confirmReveal: true, unlock: true, confirmUnlock: true });
  assert.equal(unlocked.readOnly, false);
  const authPreview = await editor("preview", { path: auth, revision: unlocked.revision, content: '{"tokens":{"access_token":"new-token"}}', masked: false, accessToken: unlocked.accessToken });
  assert.ok(!authPreview.diff.includes("private-token")); assert.ok(!authPreview.diff.includes("new-token"));
  await editor("write", { path: auth, previewToken: authPreview.previewToken });
  assert.equal(JSON.parse(await fs.readFile(auth, "utf8")).tokens.access_token, "new-token");
  await assert.rejects(editor("read", { path: path.join(root, "unknown.json") }), /白名单/);
});

test("删除撤销保留软链、拒绝覆盖新条目和删除后的配置修改", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cockpit-undo-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const undo = createUndoStore(path.join(root, "trash"), (file, content) => fs.writeFile(file, content));
  const target = path.join(root, "target"); await fs.mkdir(target); await fs.writeFile(path.join(target, "SKILL.md"), "keep");
  const link = path.join(root, "shared-link"); await fs.symlink(target, link);
  const removed = await undo.remove(link);
  assert.equal(await fs.readFile(path.join(target, "SKILL.md"), "utf8"), "keep");
  await undo.restore(removed.undoToken); assert.equal((await fs.lstat(link)).isSymbolicLink(), true);
  const again = await undo.remove(link); await fs.writeFile(link, "new item");
  await assert.rejects(undo.restore(again.undoToken), /同名条目/);
  const file = path.join(root, "config.json"); await fs.writeFile(file, '{"models":["a","b"]}');
  const changed = await undo.change(file, () => fs.writeFile(file, '{"models":["a"]}'));
  await fs.writeFile(file, '{"models":["c"]}');
  await assert.rejects(undo.restore(changed.undoToken), /发生变化/);
});

test('逐行预览标注新旧行号，保留普通注释，隐藏敏感注释和字段', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cockpit-lines-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'config.toml');
  const before = 'model = "first"\n# 保持不动\napi_key = "old-private"\n';
  await fs.writeFile(file, before);
  const edit = createConfigEditor({ files: () => [file], authFiles: [], validateToml: async () => {} });
  const state = await edit('read', { path: file });
  const content =
    state.content.replace('first', 'second').replace('⟪凭据⟫', 'new-private') +
    '# 验收注释\n# token = other-private\n';
  const { diff } = await edit('preview', { path: file, content, revision: state.revision });
  assert.match(diff, /- 旧 1 │ model = "first"/);
  assert.match(diff, /\+ 新 1 │ model = "second"/);
  assert.match(diff, /\+ 新 4 │ # 验收注释/);
  assert.match(diff, /\+ 新 3 │ api_key = •/);
  assert.doesNotMatch(diff, /private|保持不动|⟪凭据:/);
  assert.equal(await fs.readFile(file, 'utf8'), before);
});
