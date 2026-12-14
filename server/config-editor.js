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

// 行号基于编辑器中的掩码视图。比较时保留内部占位符，返回时统一替换，避免泄露值。
function previewLines(content, file, auth) {
  const masked = project(content, file, auth).content;
  const risky =
    /api[ _-]?key|token|password|passwd|secret|bearer|cookie|authorization|凭据|密钥|口令|密码|sk-|https?:\/\/|[\w+/=-]{28,}/i;
  const safe =
    /^(model|model_provider|defaultModel|defaultProvider|theme|presence|auto_mode|terminal|local_sound|desktop_popup|bark|wled|quiet_hours|agents|min_task_seconds|api|authStyle|id|enabled|disabled|wire_api|contextWindow|maxTokens)$/;
  if (file.endsWith('.json')) {
    // 仅展开普通配置值。未知字段即使不匹配常用密钥名也不在预览中回显。
    const hide = (obj, parts = []) => {
      if (Array.isArray(obj)) return obj.map((v, i) => hide(v, [...parts, i]));
      if (obj && typeof obj === 'object')
        return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, hide(v, [...parts, k])]));
      if (!auth && safe.test(parts.at(-1)) && !risky.test(String(obj))) return obj;
      return placeholder(JSON.stringify(parts), JSON.stringify(obj));
    };
    return JSON.stringify(hide(JSON.parse(masked)), null, 2) + '\n';
  }
  let multiline = '',
    privateSection = false;
  const original = content.split('\n');
  return masked
    .split('\n')
    .map((line, i) => {
      const hidden = placeholder('line', line);
      if (multiline) {
        if (line.includes(multiline)) multiline = '';
        return hidden;
      }
      if (/^\s*[#;]/.test(line))
        return sensitive.test(line) || risky.test(line) || /(?:^|\W)(?:key|pwd|auth)\s*[:=]/i.test(line)
          ? '# ' + hidden
          : line;
      const quote = original[i].match(/"""|'''/)?.[0];
      if (quote && original[i].split(quote).length === 2) multiline = quote;
      if (/^\s*\[/.test(line)) privateSection = /(?:\.env|headers|secret|token|credentials?)\b/i.test(line);
      if (!line.trim() || (/^\s*\[[\w.\-]+\]\s*$/.test(line) && !risky.test(line))) return line;
      const match = line.match(/^(\s*(?:export\s+)?([\w.-]+)\s*=\s*)(.*)$/);
      if (!match) return hidden;
      if (
        !privateSection &&
        safe.test(match[2]) &&
        !risky.test(match[3]) &&
        !sensitive.test(match[3]) &&
        !quote
      )
        return line;
      return match[1] + hidden;
    })
    .join('\n');
}

function diffLines(before, after) {
  if (before === after) return '';
  const split = (text) => text.match(/[^\n]*\n|[^\n]+$/g) || [];
  const a = split(before),
    b = split(after);
  let start = 0,
    m = a.length,
    n = b.length;
  while (start < m && start < n && a[start] === b[start]) start++;
  while (m > start && n > start && a[m - 1] === b[n - 1]) {
    m--;
    n--;
  }
  // 在首尾公共区间内用最长公共子序列对齐多处修改，大跨度变化限制内存。
  const width = n - start + 1,
    size = (m - start + 1) * width;
  const lcs = size <= 2000000 ? new Uint32Array(size) : null;
  const index = (i, j) => (i - start) * width + j - start;
  if (lcs)
    for (let i = m - 1; i >= start; i--)
      for (let j = n - 1; j >= start; j--) {
        const k = index(i, j);
        lcs[k] = a[i] === b[j] ? 1 + lcs[k + width + 1] : Math.max(lcs[k + width], lcs[k + 1]);
      }
  const out = [];
  let i = start,
    j = start;
  while (i < m || j < n) {
    if (i < m && j < n && a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    const del = i < m && (j === n || !lcs || lcs[index(i + 1, j)] >= lcs[index(i, j + 1)]);
    const line = del ? a[i++] : b[j++];
    const text = line.replace(/\r?\n$/, '').replace(/⟪凭据:[a-f0-9]+⟫/g, '••••••••');
    out.push(
      `${del ? '- 旧' : '+ 新'} ${del ? i : j} │ ${text}${line.endsWith('\n') ? '' : '　（无末尾换行）'}`,
    );
  }
  return out.join('\n');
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
      const fields = auth && content !== next ? '认证文件变更（值已掩码）' : require('./history').difference(body.path,content,next);
      const lines = diffLines(previewLines(content,body.path,auth),previewLines(next,body.path,auth));
      const diff = lines ? `字段变更\n${fields}\n\n逐行变更（旧行号／新行号）\n${lines}` : fields;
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
