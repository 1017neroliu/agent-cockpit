"use strict";

const uiState = { skillQuery: "", skillSource: "", skillStatus: "", pluginQuery: "", pluginStatus: "", pluginSource: "", notifyDirty: false, fileDirty: false };
let fileSession = null;
let routing = false;
const originalApi = api;
const originalRenderModels = renderModels;
const originalRenderNotify = renderNotify;
const originalRenderOverview = renderOverview;
const originalShowView = showView;
const originalLoadState = loadState;
const originalTestNotify = testNotify;
let recentNotices = [];
try { recentNotices = JSON.parse(localStorage.getItem("cockpit-notices") || "[]"); } catch {}

const skillCounts = (skills) => `启用 ${skills.filter((s) => !s.disabled).length} · 禁用 ${skills.filter((s) => s.disabled).length}`;
const formatTime = (value) => value ? new Date(value).toLocaleString("zh-CN", { hour12: false }) : "暂无记录";
const sourceName = (source) => ["shared", "共享"].includes(source) ? "共享" : source || "专属";

function notifyUndo(token, message) {
  if (!token) return;
  let notice = $("undo-notice");
  if (!notice) { notice = document.createElement("div"); notice.id = "undo-notice"; notice.setAttribute("role", "status"); document.body.appendChild(notice); }
  notice.replaceChildren(document.createTextNode(message || "已删除，备份已保留"));
  const undo = document.createElement("button"); undo.className = "btn"; undo.textContent = "撤销删除";
  undo.onclick = async () => {
    undo.disabled = true;
    try { await originalApi("/api/undo", { method: "POST", body: JSON.stringify({ token }) }); notice.remove(); await loadState(); toast("已恢复删除的配置或条目"); }
    catch (error) { undo.disabled = false; toast(error.message, true); }
  };
  const close = document.createElement("button"); close.className = "btn"; close.textContent = "收起"; close.onclick = () => notice.remove();
  notice.append(undo, close);
}

api = async function (url, options) {
  const result = await originalApi(url, options);
  if (result.undoToken || result.result?.undoToken) notifyUndo(result.undoToken || result.result.undoToken, "删除完成，可撤销恢复");
  return result;
};

function confirmDiscard(kind) {
  const dirty = kind === "notify" ? uiState.notifyDirty : uiState.fileDirty;
  return !dirty || confirm(`有未保存的${kind === "notify" ? "通知配置" : "文件修改"}，确定放弃这些修改？`);
}

showView = function (name) {
  if (!document.querySelector(`nav button[data-view="${name}"]`)) name = "overview";
  const current = document.querySelector("nav button.active")?.dataset.view;
  if (current === "notify" && name !== current && !confirmDiscard("notify")) return;
  if (current === "files" && name !== current && !confirmDiscard("file")) return;
  if (current === "notify" && name !== current && uiState.notifyDirty) { uiState.notifyDirty = false; renderNotify(); }
  if (current === "files" && name !== current) uiState.fileDirty = false;
  originalShowView(name);
  if (!routing) syncRoute(name);
  enhanceAccessibility();
};
function syncRoute(view = document.querySelector("nav button.active")?.dataset.view || "overview") {
  const params = new URLSearchParams();
  if (view === "models") params.set("agent", modelsAgent);
  if (view === "skills") params.set("agent", skillsAgent);
  if (view === "files" && currentFile) params.set("file", currentFile);
  const next = `#${view}${params.size ? "?" + params : ""}`;
  if (location.hash !== next) history.replaceState(null, "", next);
}
function applyRoute() {
  if (!S) return;
  const [view, query] = location.hash.slice(1).split("?");
  const params = new URLSearchParams(query);
  const agent = params.get("agent");
  if (Object.hasOwn(S.agents, agent || "")) {
    if (view === "models") modelsAgent = agent;
    if (view === "skills") skillsAgent = agent;
  }
  routing = true;
  showView(view || "overview");
  renderModels(); renderSkills();
  routing = false;
  syncRoute();
}
window.addEventListener("hashchange", applyRoute);
window.addEventListener("beforeunload", (event) => { if (uiState.notifyDirty || uiState.fileDirty) { event.preventDefault(); event.returnValue = ""; } });

loadState = async function () {
  if (!confirmDiscard("notify") || !confirmDiscard("file")) return;
  uiState.notifyDirty = uiState.fileDirty = false;
  await originalLoadState();
  enhanceAccessibility();
  syncRoute();
};

function enhanceAccessibility() {
  document.querySelectorAll("nav, .agent-tabs").forEach((tabs) => {
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-label", tabs.id === "models-tabs" ? "模型所属 Agent" : tabs.id === "skills-tabs" ? "Skills 所属 Agent" : "管理页面");
    const buttons = [...tabs.querySelectorAll("button")];
    buttons.forEach((button, i) => {
      button.setAttribute("role", "tab");
      button.setAttribute("aria-selected", String(button.classList.contains("active")));
      button.tabIndex = button.classList.contains("active") ? 0 : -1;
      if (button.dataset.view) button.setAttribute("aria-controls", "view-" + button.dataset.view);
      else button.setAttribute("aria-controls", tabs.id === "models-tabs" ? "models-panel" : "skills-panel");
      button.onkeydown = (event) => {
        if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (i + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length;
        buttons[next].click();
        (document.getElementById(tabs.id) || tabs).querySelectorAll("button")[next]?.focus();
      };
    });
  });
  document.querySelectorAll(".view").forEach((view) => view.setAttribute("role", "tabpanel"));
  document.querySelectorAll(".field").forEach((field) => {
    const label = field.querySelector("label"), input = field.querySelector("input,select,textarea");
    if (label && input) { if (!input.id) input.id = "field-" + Math.random().toString(36).slice(2); label.htmlFor = input.id; }
  });
  document.querySelectorAll("input,select,textarea").forEach((input) => {
    if (!input.labels?.length && !input.hasAttribute("aria-label")) input.setAttribute("aria-label", input.placeholder || input.id || "配置值");
  });
  document.querySelectorAll(".switch input").forEach((input) => {
    input.setAttribute("role", "switch"); input.setAttribute("aria-checked", String(input.checked));
    if (input.dataset.chan) input.setAttribute("aria-label", CHANNELS.find((ch) => ch.key === input.dataset.chan)?.name || input.dataset.chan);
    input.onchange = () => input.setAttribute("aria-checked", String(input.checked));
  });
  document.querySelectorAll(".view").forEach((view) => {
    const buttons = [...view.querySelectorAll("button.primary")];
    buttons.slice(1).forEach((button) => button.classList.remove("primary"));
  });
  document.querySelectorAll(".ops button.danger").forEach((button) => {
    if (button.closest("details") || button.closest("dialog")) return;
    if (button.textContent.trim() === "删") button.textContent = "删除配置";
    const menu = document.createElement("details"); menu.className = "overflow";
    const summary = document.createElement("summary"); summary.textContent = "更多 ⋯"; summary.setAttribute("aria-label", "更多操作");
    const content = document.createElement("div"); content.className = "menu";
    button.before(menu); content.appendChild(button); menu.append(summary, content);
  });
}

document.addEventListener("click", (event) => {
  const tabs = event.target.closest("#models-tabs,#skills-tabs");
  if (tabs) { syncRoute(); enhanceAccessibility(); }
});

renderSkills = function () {
  const tabs = $("skills-tabs"); tabs.replaceChildren();
  for (const id of ["claude-code", "pi", "codex"]) {
    const button = document.createElement("button");
    button.textContent = `${S.agents[id].label} · ${skillCounts(S.agents[id].skills)}`;
    button.className = skillsAgent === id ? "active" : "";
    button.onclick = () => { skillsAgent = id; uiState.skillSource = ""; renderSkills(); syncRoute("skills"); };
    tabs.appendChild(button);
  }
  const skills = S.agents[skillsAgent].skills;
  const query = uiState.skillQuery.toLowerCase();
  const filtered = skills.filter((skill) => (!query || [skill.name, skill.id, skill.description, skill.fallbackTitle].some((value) => (value || "").toLowerCase().includes(query))) &&
    (!uiState.skillSource || sourceName(skill.source) === uiState.skillSource) && (!uiState.skillStatus || (skill.disabled ? "disabled" : "enabled") === uiState.skillStatus));
  const panel = $("skills-panel");
  panel.innerHTML = `<div class="muted">${skillCounts(skills)} · 筛选结果 ${filtered.length} / ${skills.length}${skills.some((s) => sourceName(s.source) === "共享") ? " · 包含共享项，删除软链不删除目标" : ""}</div>
    <div class="filters"><label for="skill-search">搜索名称或描述<input id="skill-search" type="search" value="${esc(uiState.skillQuery)}" placeholder="输入关键词"></label>
    <label for="skill-source">来源<select id="skill-source"><option value="">全部来源</option>${[...new Set(skills.map((s) => sourceName(s.source)))].map((source) => `<option ${source === uiState.skillSource ? "selected" : ""}>${esc(source)}</option>`).join("")}</select></label>
    <label for="skill-status">状态<select id="skill-status"><option value="">全部状态</option><option value="enabled" ${uiState.skillStatus === "enabled" ? "selected" : ""}>启用</option><option value="disabled" ${uiState.skillStatus === "disabled" ? "selected" : ""}>禁用</option></select></label></div>
    <div class="table-scroll"><table><thead><tr><th>名称</th><th>来源</th><th>描述</th><th>操作</th></tr></thead><tbody></tbody></table></div>`;
  const tbody = panel.querySelector("tbody");
  for (const skill of filtered) {
    const tr = document.createElement("tr"), description = skill.description || skill.fallbackTitle || "暂无可用描述，请检查 SKILL.md 元数据";
    tr.innerHTML = `<td class="mono">${esc(skill.name)} ${skill.disabled ? '<span class="badge off">禁用</span>' : ""}</td><td><span class="badge">${esc(sourceName(skill.source))}</span></td><td class="muted description" title="${esc(description)}">${esc(description)}</td><td><div class="ops"></div></td>`;
    const ops = tr.querySelector(".ops");
    const toggle = document.createElement("button"); toggle.className = "btn small"; toggle.textContent = skill.disabled ? "启用" : "停用";
    toggle.onclick = () => skillAction(skill.disabled ? "enable" : "disable", skill.id, skillsAgent, skill.source);
    const remove = document.createElement("button"); remove.className = "btn small danger"; remove.textContent = "删除 Skill";
    remove.onclick = () => skillAction("delete", skill.id, skillsAgent, skill.source);
    ops.append(toggle, remove); tbody.appendChild(tr);
  }
  if (!filtered.length) tbody.innerHTML = '<tr><td colspan="4" class="empty">没有匹配的 Skills</td></tr>';
  const search = $("skill-search");
  search.oninput = () => { const position = search.selectionStart; uiState.skillQuery = search.value; renderSkills(); $("skill-search").focus(); try { $("skill-search").setSelectionRange(position, position); } catch {} };
  $("skill-source").onchange = (event) => { uiState.skillSource = event.target.value; renderSkills(); };
  $("skill-status").onchange = (event) => { uiState.skillStatus = event.target.value; renderSkills(); };
  enhanceAccessibility();
};
skillAction = async function (action, name, agent = skillsAgent, source) {
  const label = S.agents[agent].label;
  if (action === "delete" && !confirm(`删除 ${label} 的 Skill「${name}」？\n来源：${sourceName(source)}。条目将移入恢复区，完成后可以撤销。软链只移走链接，不删除目标。`)) return;
  try {
    await api(`/api/skills/${agent}`, { method: "POST", body: JSON.stringify({ action, name, source }) });
    await loadState(); toast(`${action === "delete" ? "已删除" : action === "enable" ? "已启用" : "已停用"} ${name}`);
  } catch (error) { toast(error.message, true); }
};

renderModels = function () {
  originalRenderModels();
  const a = S.agents[modelsAgent];
  const ids = modelsAgent === "pi" ? ["c-pi-provider", "c-pi-model"] : modelsAgent === "codex" ? ["c-cx-provider", "c-cx-model"] : [];
  if (ids.length) {
    const providerInput = $(ids[0]), modelInput = $(ids[1]);
    if (providerInput && modelInput) {
      const providerSelect = document.createElement("select"); providerSelect.id = ids[0];
      providerSelect.add(new Option("选择已配置 Provider", ""));
      a.providers.forEach((p) => providerSelect.add(new Option(p.id, p.id)));
      const currentProvider = providerInput.value;
      if (currentProvider && !a.providers.some((p) => p.id === currentProvider)) providerSelect.add(new Option(`${currentProvider}（内置或配置缺失）`, currentProvider));
      providerSelect.value = currentProvider;
      const modelSelect = document.createElement("select"); modelSelect.id = ids[1];
      const fillModels = (current) => {
        modelSelect.replaceChildren(new Option("选择已有模型", ""));
        const p = a.providers.find((p) => p.id === providerSelect.value);
        (p?.models || []).forEach((model) => modelSelect.add(new Option(model, model)));
        if (current && !(p?.models || []).includes(current)) modelSelect.add(new Option(`${current}（当前值，未在列表中）`, current));
        modelSelect.value = current || "";
      };
      fillModels(modelInput.value);
      providerInput.replaceWith(providerSelect); modelInput.replaceWith(modelSelect);
      providerSelect.onchange = () => fillModels("");
    }
  } else {
    const input = $("c-cc-model");
    if (input) {
      const select = document.createElement("select"); select.id = input.id;
      const models = [...new Set([input.value, ...a.providers.map((p) => p.model)].filter(Boolean))];
      select.add(new Option("自动选择", "")); models.forEach((model) => select.add(new Option(model, model))); select.value = input.value;
      input.replaceWith(select);
    }
  }
  document.querySelectorAll("#models-panel tbody tr").forEach((tr, i) => {
    const p = a.providers[i];
    if (!p) return;
    const isDefault = modelsAgent === "pi" ? a.settings.defaultProvider === p.id : modelsAgent === "codex" ? a.settings.modelProvider === p.id :
      a.settings.envAnthropicBaseUrl.replace(/\/v1\/?$/, "").replace(/\/$/, "") === p.baseUrl.replace(/\/v1\/?$/, "").replace(/\/$/, "") && (!p.model || p.model === a.settings.model);
    if (isDefault) tr.cells[0].insertAdjacentHTML("beforeend", ' <span class="badge on">默认</span>');
  });
  document.querySelectorAll('#models-panel input[id*="-np"]').forEach((input) => { input.value = ""; input.autocomplete = "off"; });
  enhanceAccessibility();
};

renderNotify = function () {
  originalRenderNotify();
  uiState.notifyDirty = false;
  const c = S.notify.conf;
  for (const mode of ["present", "away"]) {
    const button = $("mode-" + mode); button.classList.remove("primary"); button.classList.toggle("selected", (c.presence || "present") === mode); button.setAttribute("aria-pressed", String((c.presence || "present") === mode));
  }
  const keys = CHANNELS.map((c) => c.key);
  document.querySelectorAll('#view-notify button[onclick^="setMode"]').forEach((button) => {
    const mode = button.getAttribute("onclick").match(/setMode\('([^']+)'/)[1];
    if (["present", "away"].includes(mode)) return;
    const active = mode === "all" ? keys.every((key) => c[key] === "yes") : mode === "off" ? keys.every((key) => c[key] !== "yes") : mode === "phone" ? c.bark === "yes" && keys.filter((k) => k !== "bark").every((k) => c[k] !== "yes") : c.bark !== "yes" && c.wled !== "yes" && ["local_sound", "desktop_popup", "terminal"].every((key) => c[key] === "yes");
    button.classList.toggle("selected", active); button.setAttribute("aria-pressed", String(active));
  });
  const bark = $("f-bark_key");
  if (bark) { bark.value = ""; bark.placeholder = c.bark_key ? "已配置，留空保留" : "未配置"; }
  $("notify-unsaved").textContent = "配置已同步";
  enhanceAccessibility();
};
const originalSaveNotify = saveNotify;
saveNotify = async function () { uiState.notifyDirty = false; try { await originalSaveNotify(); } catch (error) { uiState.notifyDirty = true; toast(error.message, true); } };
const originalSetMode = setMode;
setMode = async function (mode) { if (!confirmDiscard("notify")) return; uiState.notifyDirty = false; await originalSetMode(mode); };

function issuesForOverview() {
  const issues = [];
  if (!S.notify.installed) issues.push({ text: "agent-notify 未安装", view: "notify" });
  if (S.notify.conf.presence === "away" && (S.notify.conf.bark !== "yes" || !S.notify.conf.bark_key)) issues.push({ text: "离开模式的手机推送尚未就绪", view: "notify" });
  S.agents.pi.packages.filter((p) => !p.installed).forEach((p) => issues.push({ text: `Pi 包未找到：${p.spec}`, view: "plugins" }));
  for (const [id, agent] of Object.entries(S.agents)) {
    if (!agent.detected) issues.push({ text: `${agent.label} 未检测到配置`, view: "models", agent: id });
    const provider = id === "pi" ? agent.settings.defaultProvider : id === "codex" ? agent.settings.modelProvider : "";
    if (provider && !agent.providers.some((p) => p.id === provider)) issues.push({ text: `${agent.label} 默认 Provider 不在自定义列表，请确认内置配置或补齐`, view: "models", agent: id });
  }
  return issues;
}
renderOverview = function () {
  originalRenderOverview();
  const issues = issuesForOverview();
  let summary = $("overview-summary");
  if (!summary) { summary = document.createElement("div"); summary.id = "overview-summary"; $("overview-cards").before(summary); }
  const pending = S.agents.pi.packages.filter((p) => !p.installed).length;
  summary.innerHTML = `<div class="summary-strip"><button class="summary-item alert" id="summary-issues"><span>需要关注</span><strong>${issues.length}</strong><span>配置与插件异常 · 点击查看</span></button><button class="summary-item" id="summary-pending"><span>待处理包</span><strong>${pending}</strong><span>配置中存在但尚未找到</span></button><div class="summary-item"><span>最近通知（本浏览器测试记录）</span><strong style="font-size:15px;margin:10px 0">${recentNotices.length ? esc(recentNotices[0].label) : "暂无测试记录"}</strong><span>${recentNotices.length ? esc(formatTime(recentNotices[0].time)) : "发送一次测试通知后记录"}</span></div></div><div class="issues" id="overview-issues"></div>`;
  const list = $("overview-issues");
  issues.forEach((issue) => {
    const button = document.createElement("button"); button.className = "issue-link"; button.textContent = "⚠ " + issue.text + " →";
    button.onclick = () => { if (issue.agent) { modelsAgent = issue.agent; renderModels(); } showView(issue.view); };
    list.appendChild(button);
  });
  if (!issues.length) list.textContent = "当前已检查的配置项目没有异常";
  $("summary-issues").onclick = () => list.scrollIntoView({ behavior: "smooth", block: "center" });
  $("summary-pending").onclick = () => showView("plugins");
  [...$("overview-cards").children].forEach((card, i) => {
    const agent = S.agents[["claude-code", "pi", "codex"][i]];
    const values = [...card.querySelectorAll(".kv > div")];
    const key = values.findIndex((el) => el.textContent === "Skills");
    if (key >= 0) values[key + 1].textContent = skillCounts(agent.skills || []);
    card.insertAdjacentHTML("beforeend", `<div class="muted" style="margin-top:12px">配置检查时间：${esc(formatTime(S.updatedAt))}</div>`);
    const badge = card.querySelector(".badge.detected"); if (badge) badge.textContent = "已发现配置";
  });
  let history = $("recent-notices");
  if (!history) { history = document.createElement("div"); history.id = "recent-notices"; $("view-overview").appendChild(history); }
  history.innerHTML = `<h3>最近通知测试</h3>${recentNotices.slice(0, 5).map((entry) => `<div class="row muted">${esc(formatTime(entry.time))} · ${esc(entry.label)}</div>`).join("") || '<div class="muted">这里只记录本浏览器发起的测试，不代表所有 Agent 的通知历史。</div>'}`;
};
testNotify = async function (agent) {
  let label = `${agent || "全部 Agent"} · 测试已发起`;
  await originalTestNotify(agent);
  const report = $(agent ? "notify-report" : "overview-report");
  if (report) { label = `${agent || "全部 Agent"} · ${report.textContent.includes("失败") ? "测试失败" : "测试完成"}`; report.classList.add("show"); }
  recentNotices.unshift({ time: new Date().toISOString(), label }); recentNotices = recentNotices.slice(0, 20);
  try { localStorage.setItem("cockpit-notices", JSON.stringify(recentNotices)); } catch {}
  renderOverview();
  if (report) report.classList.add("show");
};

function pluginTable(items, fields) {
  if (!items.length) return '<div class="empty">没有匹配的结果</div>';
  return `<div class="table-scroll"><table><thead><tr>${fields.map(([label]) => `<th>${esc(label)}</th>`).join("")}</tr></thead><tbody>${items.map((item) => `<tr>${fields.map(([, read]) => `<td class="description" title="${esc(read(item) || "")}">${esc(read(item) || "—")}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}
renderPlugins = function () {
  const query = uiState.pluginQuery.toLowerCase();
  const matches = (item) => !query || Object.values(item).some((value) => typeof value === "string" && value.toLowerCase().includes(query));
  const pi = S.agents.pi, cc = S.agents["claude-code"], cx = S.agents.codex;
  const all = [...pi.packages.map((p) => ({ ...p, source: "Pi" })), ...cc.plugins.map((p) => ({ ...p, source: "Claude Code" })), ...(cx.plugins || []).map((p) => ({ ...p, source: "Codex" }))];
  const inSource = (p) => !uiState.pluginSource || p.source === uiState.pluginSource;
  const installed = all.filter((p) => p.installed !== false && (!p.status || p.status === "installed")).filter(inSource).filter(matches);
  const missing = all.filter((p) => p.installed === false || (p.status && p.status !== "installed")).filter(inSource).filter(matches);
  const fields = [["来源", (p) => p.source], ["名称", (p) => p.spec || p.name || p.plugin], ["状态", (p) => p.installed === false ? "未找到" : p.status || "已安装"], ["版本", (p) => p.version], ["描述 / 来源", (p) => p.desc || p.repo || p.path]];
  $("plugins-panel").innerHTML = `<div class="card"><h2>插件与扩展</h2><div class="filters"><label for="plugin-search">搜索名称、描述或来源<input type="search" id="plugin-search" value="${esc(uiState.pluginQuery)}"></label><label for="plugin-source">来源<select id="plugin-source"><option value="">全部来源</option>${["Pi", "Claude Code", "Codex"].map((source) => `<option ${uiState.pluginSource === source ? "selected" : ""}>${source}</option>`).join("")}</select></label><label for="plugin-status">状态<select id="plugin-status"><option value="">全部状态</option><option value="installed" ${uiState.pluginStatus === "installed" ? "selected" : ""}>已安装</option><option value="missing" ${uiState.pluginStatus === "missing" ? "selected" : ""}>未安装 / 未找到</option></select></label></div><p class="muted">筛选结果 ${uiState.pluginStatus === "installed" ? installed.length : uiState.pluginStatus === "missing" ? missing.length : installed.length + missing.length} / ${all.length} · 已安装 ${installed.length} · 未安装 / 未找到 ${missing.length}</p><div id="plugin-installed">${uiState.pluginStatus === "missing" ? "" : pluginTable(installed, fields)}</div>${uiState.pluginStatus === "installed" ? "" : `<details class="uninstalled" ${uiState.pluginStatus === "missing" ? "open" : ""}><summary>未安装 / 未找到（${missing.length}）· 展开查看</summary>${pluginTable(missing, fields)}</details>`}<div class="muted">安装与移除：Pi 使用 pi install/remove；Claude Code 使用 /plugin；Codex 使用 codex plugin add/remove。</div></div>
    <div class="card"><h2>Pi 扩展 · ${pi.extensions.filter(matches).length} / ${pi.extensions.length}</h2><div id="extension-list"></div><p class="muted">删除可撤销；运行中的会话执行 /reload 后生效。</p></div>
    <div class="card"><h2>Codex Skills</h2><p class="muted">${skillCounts(cx.skills)} · 在 Skills 页统一筛选与管理</p><button class="btn" id="open-codex-skills">管理 Codex Skills →</button></div>
    <div class="card"><h2>Codex MCP servers</h2><div>${(cx.mcp || []).map((line) => `<div class="mono">${esc(line)}</div>`).join("") || '<div class="empty">暂无 MCP server</div>'}</div><div class="form-row"><div class="field"><label for="cx-mcp-name">名称</label><input id="cx-mcp-name" placeholder="my-tool"></div><div class="field"><label for="cx-mcp-cmd">启动命令</label><input id="cx-mcp-cmd" placeholder="npx -y some-mcp-server"></div></div><div class="ops"><button class="btn primary" onclick="addCodexMcp()">添加 MCP server</button><button class="btn danger" onclick="delCodexMcp()">移除 MCP server…</button></div></div>`;
  for (const ext of pi.extensions.filter(matches)) {
    const row = document.createElement("div"); row.className = "row"; row.style.margin = "10px 0";
    const desc = document.createElement("span"); desc.className = "description"; desc.textContent = ext.name + " · " + ext.desc; desc.title = ext.desc;
    const ops = document.createElement("div"); ops.className = "ops";
    const button = document.createElement("button"); button.className = "btn small danger"; button.textContent = "删除扩展"; button.onclick = () => delPiExt(ext.name);
    ops.appendChild(button); row.append(desc, ops); $("extension-list").appendChild(row);
  }
  $("plugin-search").oninput = (event) => { uiState.pluginQuery = event.target.value; renderPlugins(); $("plugin-search").focus(); };
  $("plugin-source").onchange = (event) => { uiState.pluginSource = event.target.value; renderPlugins(); };
  $("plugin-status").onchange = (event) => { uiState.pluginStatus = event.target.value; renderPlugins(); };
  $("open-codex-skills").onclick = () => { skillsAgent = "codex"; renderSkills(); showView("skills"); };
  enhanceAccessibility();
};

initFiles = async function () {
  try {
    const result = await api("/api/files");
    const select = $("file-select"), previous = currentFile;
    select.replaceChildren(...result.files.map((file) => new Option(file.label, file.path)));
    const requested = new URLSearchParams(location.hash.split("?")[1]).get("file");
    select.value = result.files.some((f) => f.path === requested) ? requested : result.files.some((f) => f.path === previous) ? previous : result.files[0]?.path || "";
    if (select.value) await loadFile();
  } catch (error) { toast(error.message, true); }
};
loadFile = async function (options = {}) {
  const path = $("file-select").value;
  if (!options.force && !confirmDiscard("file")) { $("file-select").value = currentFile; return; }
  try {
    const result = await api("/api/files/read", { method: "POST", body: JSON.stringify({ path, ...options }) });
    currentFile = path; fileSession = { ...result, path };
    $("file-editor").value = result.content; $("file-editor").readOnly = result.readOnly;
    $("file-warning").hidden = !result.auth;
    $("file-status").textContent = `${result.masked ? "敏感字段已掩码" : "正在显示明文凭据"} · ${result.readOnly ? "只读" : "可编辑"}`;
    $("file-reveal").textContent = result.masked ? "显示凭据…" : "隐藏凭据";
    $("file-unlock").hidden = !result.auth || !result.readOnly;
    $("file-save").disabled = result.readOnly;
    $("file-restore").disabled = !result.backup || result.readOnly;
    $("file-report").classList.remove("show");
    uiState.fileDirty = false; syncRoute("files");
  } catch (error) { $("file-select").value = currentFile; toast(error.message, true); }
};
async function revealFile(unlock = false) {
  if (!fileSession) return;
  if (!unlock && !fileSession.masked) return loadFile({ force: false });
  if (!confirm(`显示「${$("file-select").selectedOptions[0]?.textContent}」的明文凭据？\n请确认无人旁观或共享屏幕。${unlock ? "认证文件将同时解锁编辑，错误修改可能导致登录失效。" : "显示授权十分钟后过期，切换文件会重新掩码。"}`)) return;
  await loadFile({ reveal: true, confirmReveal: true, unlock, confirmUnlock: unlock });
}
async function previewFile(restore = false) {
  if (!fileSession) return;
  try {
    const result = await api(`/api/files/${restore ? "restore-preview" : "preview"}`, { method: "POST", body: JSON.stringify({ path: currentFile, revision: fileSession.revision, content: $("file-editor").value, masked: fileSession.masked, accessToken: fileSession.accessToken }) });
    const dialog = document.createElement("dialog"); dialog.className = "cockpit-dialog";
    const title = document.createElement("h2"); title.textContent = restore ? "比较备份 · 确认恢复" : "保存前比较变更";
    const info = document.createElement("p"); info.className = "muted"; info.textContent = "− 当前内容；+ 写入后的内容。敏感值以凭据占位符显示。确认写入前会备份当前文件。";
    const diff = document.createElement("pre"); diff.className = "diff";
    result.diff.split("\n").forEach((line) => { const span = document.createElement("div"); span.textContent = line; span.className = line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : ""; diff.appendChild(span); });
    const ops = document.createElement("div"); ops.className = "row";
    const apply = document.createElement("button"); apply.className = "btn primary"; apply.textContent = restore ? "确认恢复备份" : "确认保存"; apply.disabled = result.diff === "无内容变化";
    const cancel = document.createElement("button"); cancel.className = "btn"; cancel.textContent = "取消"; cancel.onclick = () => dialog.close();
    apply.onclick = async () => {
      apply.disabled = true;
      try { await api("/api/files/write", { method: "POST", body: JSON.stringify({ path: currentFile, previewToken: result.previewToken }) }); dialog.close(); uiState.fileDirty = false; await loadFile({ force: true }); toast(restore ? "备份已恢复，恢复前的内容已备份" : "文件已保存并自动备份"); }
      catch (error) { apply.disabled = false; info.textContent = error.message; }
    };
    ops.append(apply, cancel); dialog.append(title, info, diff, ops); document.body.appendChild(dialog); dialog.addEventListener("close", () => dialog.remove()); dialog.showModal();
  } catch (error) { toast(error.message, true); }
}
saveFile = () => previewFile(false);

function mountControls() {
  const notify = $("view-notify");
  const bar = document.createElement("div"); bar.className = "action-bar";
  bar.innerHTML = '<button class="btn primary" onclick="saveNotify()">保存通知配置</button><span id="notify-unsaved" role="status">配置已同步</span>';
  notify.prepend(bar);
  const bottom = [...notify.children].reverse().find((el) => el.classList.contains("row")); if (bottom) bottom.remove();
  const warning = document.createElement("div"); warning.className = "warning"; warning.setAttribute("role", "note"); warning.textContent = "隐私提醒：离开模式会将当前对话最后 10 行输出随通知发送到已启用通道，手机推送内容可能包含密钥、内部地址或业务数据。启用前请确认接收端与输出内容。";
  bar.after(warning);
  notify.addEventListener("input", () => { uiState.notifyDirty = true; $("notify-unsaved").textContent = "有未保存修改"; });
  notify.addEventListener("change", (event) => { if (event.target.matches("input,select")) { uiState.notifyDirty = true; $("notify-unsaved").textContent = "有未保存修改"; } });
  const files = $("view-files");
  files.innerHTML = `<div class="card"><h2>配置文件 · 安全编辑</h2><label for="file-select">选择配置文件</label><select id="file-select"></select><div class="action-bar" style="margin-top:14px"><button class="btn primary" id="file-save">预览并保存</button><button class="btn" id="file-reveal">显示凭据…</button><button class="btn" id="file-unlock" hidden>解锁认证文件…</button><button class="btn" id="file-restore">比较并恢复备份</button><span id="file-status" role="status"></span></div><div id="file-warning" class="warning" hidden>认证文件默认只读，可能包含 API Key、OAuth access / refresh token。修改可能造成登录失效；只有明确确认显示并解锁后才允许保存或恢复。</div><p class="muted" style="margin-bottom:10px">凭据占位符保持不变即可保留原值。需要更换凭据时可用新值替换。保存和恢复均先比较 diff；写入前保留 *.bak-cockpit 备份。</p><label for="file-editor">配置内容</label><textarea class="code" id="file-editor" spellcheck="false" autocomplete="off"></textarea><pre class="report" id="file-report"></pre></div>`;
  $("file-select").onchange = () => loadFile();
  $("file-save").onclick = () => previewFile(false); $("file-reveal").onclick = () => revealFile(false); $("file-unlock").onclick = () => revealFile(true); $("file-restore").onclick = () => previewFile(true);
  $("file-editor").oninput = () => { uiState.fileDirty = true; $("file-status").textContent = "有未保存修改 · 保存前将比较 diff"; };
  $("skill-new-name").setAttribute("aria-label", "新 Skill 名称");
  $("toast").setAttribute("role", "status"); $("toast").setAttribute("aria-live", "polite");
  document.querySelectorAll('button[onclick*="location.hash"]').forEach((button) => button.onclick = () => showView(button.textContent.includes("通知") ? "notify" : "models"));
}
mountControls();
originalLoadState().then(() => { applyRoute(); enhanceAccessibility(); }).catch((error) => toast("加载失败：" + error.message, true));
