"use strict";
const fs = require("node:fs/promises");
const crypto = require("node:crypto");

const sensitive = /api.?key|token|passphrase|bearer|webhook|signature|secret|password|credential|authorization|cookie|private.?key|bark_key|client.?secret/i;
const marker = /^⟪凭据:[a-f0-9]{16}⟫$/;
function parseJson(content) {
  try { return JSON.parse(content); }
  catch { throw new Error("JSON 格式无效，请检查括号、引号和逗号；错误原文可能包含凭据，已隐藏"); }
}
const digest = (text) => crypto.createHash("sha256").update(text).digest("hex");
const placeholder = (key, value) => `⟪凭据:${digest(key + ":" + value).slice(0, 16)}⟫`;

function project(content, file, authFile = false) {
  const values = new Map();
  if (file.endsWith(".json")) {
    const walk = (obj, parts = [], hidden = authFile) => {
      if (obj && typeof obj === "object") return Array.isArray(obj)
        ? obj.map((value, i) => walk(value, [...parts, i], hidden))
        : Object.fromEntries(Object.entries(obj).map(([key, value]) => [key, walk(value, [...parts, key], hidden || sensitive.test(key) || /headers|^args$|mcpServers/i.test(key) || (parts.at(-1)==="env" && key!=="ANTHROPIC_BASE_URL"))]));
      // 只显示已知的认证模式，未知值与嵌套的同名字段仍按凭据处理。
      if (authFile && parts.length === 1 && parts[0] === "auth_mode" && ["apikey", "chatgpt", "chatgptAuthTokens"].includes(obj)) return obj;
      if ((hidden || (typeof obj === "string" && /:\/\/[^/]*@|[?&][^=]+=|^sk-/.test(obj))) && obj !== "" && obj != null) {
        const key = JSON.stringify(parts), masked = placeholder(key, JSON.stringify(obj));
        values.set(key, { masked, value: obj });
        return masked;
      }
      return obj;
    };
    return { content: JSON.stringify(walk(parseJson(content)), null, 2) + "\n", values };
  }
  let section="";
  const text = content.split("\n").map((line, index) => {
    if(/^\s*\[/.test(line)) section=line.trim();
    const match = line.match(/^(\s*(?:export\s+)?([\w.-]+)\s*=\s*)(.*)$/);
    if (!match || !(/\.(env|http_headers)\]/.test(section) || sensitive.test(match[2]) || /^(args|env|http_headers|bearer_token_env_var)$/i.test(match[2]) || /:\/\/[^/]*@|[?&][^=]+=|sk-/.test(match[3]))) return line;
    const key = section + ":" + match[2], masked = placeholder(key, match[3]);
    if (values.has(key)) throw Error("同一配置段存在重复敏感字段，请先在本地核对");
    values.set(key, { masked, value: match[3] });
    return match[1] + JSON.stringify(masked);
  }).join("\n");
  return { content: text, values };
}

function mergeMasked(edited, original, file, authFile) {
  const { values } = project(original, file, authFile);
  if (file.endsWith(".json")) {
    const walk = (obj, parts = []) => {
      if (obj && typeof obj === "object") return Array.isArray(obj)
        ? obj.map((value, i) => walk(value, [...parts, i]))
        : Object.fromEntries(Object.entries(obj).map(([key, value]) => [key, walk(value, [...parts, key])]));
      if (typeof obj === "string" && (marker.test(obj) || obj === "⟪凭据⟫")) {
        const saved = values.get(JSON.stringify(parts));
        if (!saved || (obj !== "⟪凭据⟫" && saved.masked !== obj)) throw new Error("凭据占位符已变更或移动，请重新加载文件");
        return saved.value;
      }
      return obj;
    };
    return JSON.stringify(walk(parseJson(edited)), null, 2) + "\n";
  }
  let section="";
  return edited.split("\n").map((line, index) => {
    if(/^\s*\[/.test(line)) section=line.trim();
    const match = line.match(/^(\s*(?:export\s+)?([\w.-]+)\s*=\s*)(.*)$/);
    if (!match) return line;
    let value;
    try { value = JSON.parse(match[3]); } catch { value = match[3]; }
    if (typeof value !== "string" || (!marker.test(value) && value !== "⟪凭据⟫")) return line;
    // 编辑非敏感行可能改变行号，按字段名找占位符，同时校验占位符未被替换。
    const candidates = [...values.entries()].filter(([key, saved]) => key===section+":"+match[2] && (value === "⟪凭据⟫" || saved.masked === value));
    const saved = candidates.length === 1 ? candidates[0][1] : undefined;
    if (!saved) throw new Error("凭据占位符无效，请重新加载文件");
    return match[1] + saved.value;
  }).join("\n");
}

function diffLines(before, after) {
  const a = before.split("\n"), b = after.split("\n");
  let start = 0, end = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  if (start === a.length && start === b.length) return "无内容变化";
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return [`@@ 第 ${start + 1} 行 @@`, ...a.slice(start, a.length - end).map((l) => "- " + l), ...b.slice(start, b.length - end).map((l) => "+ " + l)].join("\n");
}

function createConfigEditor({ files, authFiles, writeFileSafe, validateToml }) {
  const grants = new Map(), previews = new Map();
  const remember = (map, value) => {
    for (const [key, item] of map) if (item.expires < Date.now()) map.delete(key);
    const token = crypto.randomBytes(24).toString("hex");
    map.set(token, { ...value, expires: Date.now() + 10 * 60 * 1000 });
    return token;
  };
  const allowed = (file) => { if (!files().includes(file)) throw new Error("只允许访问白名单内的配置文件"); };
  const grant = (body, write = false) => {
    const item = grants.get(body.accessToken);
    return item && item.expires > Date.now() && item.path === body.path && (!write || item.write);
  };
  return async (action, body) => {
    allowed(body.path);
    const content = await fs.readFile(body.path, "utf8");
    const auth = authFiles.includes(body.path), revision = digest(content);
    if (action === "read") {
      const revealed = body.reveal === true && body.confirmReveal === true;
      if (body.reveal && !revealed) throw new Error("显示凭据前需要明确确认");
      const accessToken = revealed ? remember(grants, { path: body.path, write: body.unlock === true && body.confirmUnlock === true }) : undefined;
      let backup = false;
      try { await fs.access(body.path + ".bak-cockpit"); backup = true; } catch {}
      const stat=await fs.stat(body.path);
      return { modified:stat.mtimeMs,size:stat.size,permissions:(stat.mode&0o777).toString(8).padStart(4,'0'),content: revealed ? content : project(content, body.path, auth).content.replace(/⟪凭据:[a-f0-9]+⟫/g,"⟪凭据⟫"), revision, masked: !revealed, auth, readOnly: auth && !(revealed && body.unlock && body.confirmUnlock), accessToken, backup };
    }
    if (action === "preview" || action === "restore-preview") {
      if (body.revision !== revision) throw new Error("文件已被其他操作修改，请重新加载后比较");
      if (auth && !grant(body, true)) throw new Error("认证文件默认只读，请确认显示凭据并解锁后操作");
      let next;
      if (action === "restore-preview") next = await fs.readFile(body.path + ".bak-cockpit", "utf8");
      else if (body.masked !== false) next = mergeMasked(body.content, content, body.path, auth);
      else {
        if (!grant(body)) throw new Error("凭据显示授权已过期，请重新加载");
        next = body.content;
      }
      if (typeof next !== "string" || Buffer.byteLength(next) > 1024 * 1024) throw new Error("文件内容无效或过大");
      if (body.path.endsWith(".json")) parseJson(next);
      if (body.path.endsWith(".toml")) {
        try { await validateToml(next); }
        catch { throw new Error("TOML 校验未通过，请检查格式；包含原文的错误详情已隐藏"); }
      }
      // 与模型和导入共用字段级差异，不输出任意配置文本。
      const diff = require('./history').difference(body.path,content,next);
      const previewToken = remember(previews, { path: body.path, revision, next, auth, accessToken: body.accessToken });
      return { diff:diff.replace(/⟪凭据:[a-f0-9]+⟫/g,"⟪凭据⟫"), previewToken, restore: action === "restore-preview" };
    }
    if (action === "write") {
      const preview = previews.get(body.previewToken);
      if (!preview || preview.path !== body.path || preview.expires < Date.now()) throw new Error("请先预览变更并确认，预览有效期为 10 分钟");
      if (preview.revision !== revision) throw new Error("文件已变更，请重新预览 diff");
      if (auth && !grant({ path: body.path, accessToken: preview.accessToken }, true)) throw new Error("认证文件解锁已过期，请重新确认");
      await writeFileSafe(body.path, preview.next, revision);
      if (auth) await fs.chmod(body.path, 0o600);
      previews.delete(body.previewToken);
      return { ok: true };
    }
    throw new Error("未知文件操作");
  };
}

module.exports = { project, mergeMasked, diffLines, createConfigEditor };
