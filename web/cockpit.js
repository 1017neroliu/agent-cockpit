"use strict";

const uiState = { skillQuery: "", skillSource: "", skillStatus: "", pluginQuery: "", pluginStatus: "", pluginSource: "", notifyDirty: false, fileDirty: false };
let fileSession = null;
let routing = false;
const originalApi = api;
const originalRenderModels = renderModels;
const originalRenderNotify = renderNotify;
const originalShowView = showView;
const originalLoadState = loadState;
const originalTestNotify = testNotify;
let recentNotices = [];
try { recentNotices = JSON.parse(localStorage.getItem("cockpit-notices") || "[]"); } catch {}

const skillName = s => s.name.trim().toLowerCase();
const uniqueSkills = skills => new Set(skills.map(skillName)).size;
const skillCounts = (skills) => `启用 ${skills.filter((s) => !s.disabled).length} · 禁用 ${skills.filter((s) => s.disabled).length}`;
const formatTime = (value) => value ? new Date(value).toLocaleString("zh-CN", { hour12: false }) : "暂无记录";
const sourceName = (source) => ["shared", "共享"].includes(source) ? "共享" : "专属";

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
  let result;
  if (options && /^\/api\/(notify\/(conf|mode)|agent\/[^/]+\/(auth|config|providers?|remove-models))$/.test(url)) {
    const key=document.activeElement?.dataset.draftKey;
    const draft=modelDrafts.get(key);
    const post = (path,data) => originalApi(path,{method:'POST',body:JSON.stringify(data)});
    const preview = await post('/api/changes/preview',{target:url,data:JSON.parse(options.body),view:document.querySelector('nav .active').dataset.view});
    if (!preview.token || !await confirmChanges(preview.diff)) throw new DOMException(preview.token?'已取消保存':'无内容变化','AbortError');
    result = await post('/api/changes/commit',{token:preview.token});
    if(key && modelDrafts.get(key)===draft)modelDrafts.delete(key);
    if(url==='/api/notify/mode'||(url==='/api/notify/conf'&&JSON.parse(options.body).conf))notifyDraft.clear();
    updateDrafts();
  } else result = await originalApi(url, options);
  if (result.undoToken || result.result?.undoToken) notifyUndo(result.undoToken || result.result.undoToken, "删除完成，可撤销恢复");
  return result;
};

function confirmChanges(diff, title='确认配置变更') {
  return new Promise(resolve=>{
    const dialog=document.createElement('dialog'); dialog.className='cockpit-dialog change-preview';
    dialog.innerHTML=`<form method="dialog"><h2>${esc(title)}</h2><p class="muted">${title==='确认批量操作'?'逐条执行，已成功的操作不会随失败项回滚。':'只提交下列变更，写入前备份已有配置并记录审计。'}其他草稿不会一起保存。</p><pre class="diff"></pre><div class="row"><button class="btn" value="cancel" autofocus>取消</button><button class="btn primary" value="apply">确认保存</button></div></form>`;
    dialog.querySelector('pre').textContent=diff;
    dialog.onclose=()=>{ resolve(dialog.returnValue==='apply'); dialog.remove(); };
    document.body.append(dialog); dialog.showModal();
  });
}
window.addEventListener('unhandledrejection',event=>{
  if(event.reason?.name==='AbortError'){event.preventDefault();toast(event.reason.message);}
});
// 草稿仅保留在当前标签页内存中。每张卡片只恢复用户实际修改的控件。
const modelDrafts = new Map();
const notifyDraft = new Map();
const draftList = document.createElement('div');
draftList.id = 'drafts';
draftList.setAttribute('aria-live','polite');
document.querySelector('header').append(draftList);
function updateDrafts() {
  draftList.replaceChildren();
  const add = (label,view,id,agent) => {
    const button = document.createElement('button');
    button.textContent = label;
    button.onclick = async () => {
      if (!await showView(view)) return;
      if (!$("view-"+view).classList.contains('active')) return;
      if(agent){modelsAgent=agent;renderModels();syncRoute();}
      const field=$(id);field?.scrollIntoView({block:'center'});field?.focus({preventScroll:true});
    };
    draftList.append(button);
  };
  if(uiState.notifyDirty)add('通知','notify','notify-save');
  if(uiState.fileDirty)add('配置文件','files','file-editor');
  for(const {agent,label,values} of modelDrafts.values())add(`${S.agents[agent].label} · ${label}`,'models',values[0][0],agent);
  if(draftList.childElementCount)draftList.prepend(`未保存 ${draftList.childElementCount} 项`);
}
const scopes={overview:'总览只读。单价和预算单独保存到本机。',notify:'保存仅提交本页通知设置。快捷模式独立确认。',models:'每次仅保存当前卡片。切换默认、密钥轮换和删除均单独确认。',skills:'创建、启停、同步和删除独立执行，不会提交其他页面的草稿。',plugins:'批量操作逐条执行。MCP 配置单独预览保存。',files:'仅保存当前文件。回滚和导入需单独预览确认。'};
for(const [view,scope] of Object.entries(scopes))$('view-'+view).insertAdjacentHTML('afterbegin',`<p class="scope muted">${scope}</p>`);
function confirmDiscard(kind) {
  const dirty = kind === "notify" ? uiState.notifyDirty : uiState.fileDirty;
  return !dirty || confirm(`有未保存的${kind === "notify" ? "通知配置" : "文件修改"}，确定放弃这些修改？`);
}

// 切页时可将掩码草稿留在内存，切文件和离开明文编辑时必须先决定是否放弃。
function draftChoice(action, canLeave = false) {
  return new Promise(resolve => {
    const d = document.createElement('dialog');
    d.className = 'cockpit-dialog draft-dialog';
    d.innerHTML = `<form method="dialog"><h2>${esc(action)}前有未保存修改</h2>
      <p>${canLeave ? '可保留草稿并继续切换，稍后从顶栏返回。' : '保留修改将停留在当前页面。'}放弃后将恢复已保存的内容。</p>
      <div class="row"><button class="btn primary" autofocus value="keep">保留修改</button>
      <button class="btn danger" value="discard">放弃修改</button>${canLeave ? '<button class="btn" value="cancel">取消</button>' : ''}</div></form>`;
    d.onclose = () => { d.remove(); resolve(d.returnValue || 'cancel'); };
    document.body.append(d);
    d.showModal();
  });
}
function discardFile() {
  if (!fileSession) return;
  $('file-editor').value = fileSession.content;
  updateEditor();
}
function discardNotify() {
  notifyDraft.clear();
  renderNotify();
}
function discardModels(agent) {
  for (const [key, draft] of modelDrafts) if (!agent || draft.agent === agent) modelDrafts.delete(key);
  renderModels();
  updateDrafts();
}
async function changeModelTab(id) {
  if (modelsAgent !== id && [...modelDrafts.values()].some(d => d.agent === modelsAgent)) {
    const choice = await draftChoice('切换 Agent', true);
    if (choice === 'cancel') { syncRoute('models'); return; }
    if (choice === 'discard') discardModels(modelsAgent);
  }
  modelsAgent = id; renderModels(); syncRoute('models');
}
async function refreshConfig() {
  if (uiState.fileDirty || uiState.notifyDirty || modelDrafts.size) {
    if (await draftChoice('刷新全部配置') !== 'discard') return;
    discardFile(); discardNotify(); discardModels();
  }
  await loadState();
  if ($('view-files').classList.contains('active')) await initFiles();
}
showView = async function (name) {
  if (!document.querySelector(`nav button[data-view="${name}"]`)) name = 'overview';
  const current = document.querySelector('nav button.active')?.dataset.view;
  const dirty = current === 'files' ? uiState.fileDirty : current === 'notify' ? uiState.notifyDirty :
    current === 'models' && [...modelDrafts.values()].some(d => d.agent === modelsAgent);
  if (current !== name && dirty) {
    const canLeave = current !== 'files' || fileSession.masked;
    const choice = await draftChoice('切换标签', canLeave);
    if (choice === 'cancel' || (!canLeave && choice === 'keep')) { syncRoute(current); return false; }
    if (choice === 'discard') {
      if (current === 'files') discardFile();
      else if (current === 'notify') discardNotify();
      else discardModels(modelsAgent);
    }
  }
  if (current === 'files' && name !== current && fileSession && !fileSession.masked) {
    fileSession = null; $('file-editor').value = ''; updateEditor();
  }
  originalShowView(name);
  if (current !== name) window.scrollTo(0, 0);
  if (!routing) syncRoute(name);
  enhanceAccessibility();
  return true;
};
function syncRoute(view = document.querySelector("nav button.active")?.dataset.view || "overview") {
  const params = new URLSearchParams();
  if (view === "models") params.set("agent", modelsAgent);
  if (view === "skills") params.set("agent", skillsAgent);
  if (view === "files") { const requested = new URLSearchParams(location.hash.split("?")[1]).get("file"); if (currentFile || requested) params.set("file",routing && requested ? requested : currentFile || requested); }
  const next = `#${view}${params.size ? "?" + params : ""}`;
  if (location.hash !== next) history.replaceState(null, "", next);
}
async function applyRoute() {
  if (!S) return;
  const [view, query] = location.hash.slice(1).split("?");
  const params = new URLSearchParams(query);
  const agent = params.get("agent");
  if (Object.hasOwn(S.agents, agent || "")) {
    if (view === 'models' && $('view-models').classList.contains('active') && modelsAgent !== agent) {
      await changeModelTab(agent);
      return;
    }
    if (view === "models") modelsAgent = agent;
    if (view === "skills") skillsAgent = agent;
  }
  routing = true;
  const shown = await showView(view || "overview");
  routing = false;
  if (!shown) return;
  renderModels(); renderSkills();
  if(view!=="files")syncRoute();
}
window.addEventListener("hashchange", applyRoute);
window.addEventListener("beforeunload", (event) => { if (uiState.notifyDirty || uiState.fileDirty || modelDrafts.size) { event.preventDefault(); event.returnValue = ""; } });

loadState = async function () {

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
    const buttons = [...view.querySelectorAll("button.primary:not([onclick^=save]):not([onclick^=add])")];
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
  const names = new Map();
  for (const s of skills) names.set(skillName(s), (names.get(skillName(s)) || 0) + 1);
  const shared = skills.filter(s => sourceName(s.source) === '共享').length;
  const query = uiState.skillQuery.toLowerCase();
  const filtered = skills.filter((skill) => (!query || [skill.name, skill.id, skill.description, skill.fallbackTitle].some((value) => (value || "").toLowerCase().includes(query))) &&
    (!uiState.skillSource || sourceName(skill.source) === uiState.skillSource) && (!uiState.skillStatus || (skill.disabled ? "disabled" : "enabled") === uiState.skillStatus));
  const panel = $("skills-panel");
  panel.innerHTML = `<div class="muted">当前 Agent 共 ${skills.length} 条 · 按名称去重 ${names.size} · 共享 ${shared} · 专属 ${skills.length - shared} · ${skillCounts(skills)} · 筛选结果 ${filtered.length} / ${skills.length}${skills.some((s) => sourceName(s.source) === "共享") ? " · 包含共享项，删除软链不删除目标" : ""}</div>
    <div class="filters"><label for="skill-search">搜索名称或描述<input id="skill-search" type="search" value="${esc(uiState.skillQuery)}" placeholder="输入关键词"></label>
    <label for="skill-source">来源<select id="skill-source"><option value="">全部来源</option>${["共享", "专属"].map((source) => `<option ${source === uiState.skillSource ? "selected" : ""}>${esc(source)}</option>`).join("")}</select></label>
    <label for="skill-status">状态<select id="skill-status"><option value="">全部状态</option><option value="enabled" ${uiState.skillStatus === "enabled" ? "selected" : ""}>启用</option><option value="disabled" ${uiState.skillStatus === "disabled" ? "selected" : ""}>禁用</option></select></label></div>
    <div class="table-scroll"><table><thead><tr><th>名称</th><th>来源</th><th>描述</th><th>操作</th></tr></thead><tbody></tbody></table></div>`;
  const tbody = panel.querySelector("tbody");
  for (const skill of filtered) {
    const tr = document.createElement("tr"), description = skill.description || skill.fallbackTitle || "暂无可用描述，请检查 SKILL.md 元数据";
    tr.dataset.id=skill.id;
    tr.innerHTML = `<td class="mono">${esc(skill.name)} ${skill.comparison ? '<span class="badge attention">' + esc(skill.comparison||'同名') + '</span>' : ""} ${skill.disabled ? '<span class="badge off">禁用</span>' : ""}</td><td><span class="badge">${esc(sourceName(skill.source))}</span></td><td class="muted description" title="${esc(description)}">${esc(description)}</td><td><div class="ops"></div></td>`;
    const ops = tr.querySelector(".ops");
    const toggle = document.createElement("button"); toggle.className = "btn small"; toggle.textContent = skill.disabled ? "启用" : "停用";
    toggle.onclick = () => skillAction(skill.disabled ? "enable" : "disable", skill.id, skillsAgent, skill.source);
    const remove = document.createElement("button"); remove.className = "btn small danger"; remove.textContent = "删除 Skill";
    remove.onclick = () => skillAction("delete", skill.id, skillsAgent, skill.source);
    ops.append(toggle, remove); tbody.appendChild(tr);
  }
  if (!filtered.length) tbody.innerHTML = '<tr><td colspan="4" class="empty">没有匹配的 Skills</td></tr>';
  skillTools(panel,filtered);
  const search = $("skill-search");
  search.oninput = () => { const position = search.selectionStart; uiState.skillQuery = search.value; renderSkills(); $("skill-search").focus(); try { $("skill-search").setSelectionRange(position, position); } catch {} };
  $("skill-source").onchange = (event) => { uiState.skillSource = event.target.value; renderSkills(); };
  $("skill-status").onchange = (event) => { uiState.skillStatus = event.target.value; renderSkills(); };
  enhanceAccessibility();
};
skillAction = async function (action, name, agent = skillsAgent, source) {
  const label = S.agents[agent].label;
  if (action === "delete" && !confirm(`删除 ${label} 的 Skill「${name}」？\n来源：${sourceName(source)}。条目将移入恢复区，完成后可以撤销。软链只移走链接，不删除目标。此操作独立执行，不会提交其他草稿。`)) return;
  try {
    await api(`/api/skills/${agent}`, { method: "POST", body: JSON.stringify({ action, name, source }) });
    await loadState(); toast(`${action === "delete" ? "已删除" : action === "enable" ? "已启用" : "已停用"} ${name}`);
  } catch (error) { toast(error.message, true); }
};

function passwordHint(configured) {
  return configured ? '••••••••　留空＝不修改' : '未配置，请输入密钥';
}
function requestProviderKey(provider) {
  return new Promise(resolve => {
    const dialog = document.createElement('dialog');
    dialog.className = 'cockpit-dialog key-dialog';
    dialog.innerHTML = `<form method="dialog"><h2>更新 API Key · ${esc(provider.id)}</h2>
      <label>密钥<input type="password" autocomplete="new-password" placeholder="${passwordHint(provider.apiKeySet)}"></label>
      <p class="muted">留空不修改。输入 none 可清除已有密钥。</p>
      <div class="row"><button class="btn primary" value="save" disabled>保存</button><button class="btn" value="cancel">取消</button></div></form>`;
    const input = dialog.querySelector('input');
    input.oninput = () => { dialog.querySelector('button').disabled = !input.value.trim() || (!provider.apiKeySet && input.value.trim() === 'none'); };
    dialog.onclose = () => {
      resolve(dialog.returnValue === 'save' ? input.value.trim() || null : null);
      input.value = ''; dialog.remove();
    };
    document.body.append(dialog); dialog.showModal();
  });
}

// 比较当前控件与加载时的值，恢复原值后取消高亮。
function trackChanges(root, button, changed) {
  const agent=modelsAgent;
  const key=button.dataset.draftKey;
  const draft=modelDrafts.get(key);
  const fields = [...root.querySelectorAll('input,select')];
  const value = el => el.type === 'checkbox' ? el.checked : el.value.trim();
  const initial = fields.map(value);
  const fieldKey=el=>el.dataset.chan||el.dataset.agenttoggle||el.id;
  if(root.id==='view-notify')for(const el of fields){
    const k=fieldKey(el);
    if(notifyDraft.has(k))el[el.type==='checkbox'?'checked':'value']=notifyDraft.get(k);
  }
  if(draft)for(const [id,v] of draft.values){
    const el=$(id);if(!el)continue;
    if(el.tagName==='SELECT'&&![...el.options].some(o=>o.value===v))el.add(new Option(v,v));
    el.value=v;
    if(id.endsWith('-provider'))el.onchange?.();
  }
  const check = () => {
    const values=fields.filter((el,i)=>value(el)!==initial[i]).map(el=>[el.id,el.value]);
    const dirty=values.length>0;
    if(root.id==='view-notify'){
      notifyDraft.clear();
      fields.forEach((el,i)=>{if(value(el)!==initial[i])notifyDraft.set(fieldKey(el),value(el));});
    }
    if(key){
      if(dirty)modelDrafts.set(key,{agent,label:button.textContent.trim(),values});
      else modelDrafts.delete(key);
      updateDrafts();
    }
    button.disabled = !dirty;
    button.classList.toggle('primary', dirty);
    changed?.(dirty);
  };
  root.oninput = root.onchange = check;
  check();
}
function setupModelForms(agent) {
  const panel = $('models-panel');
  for (const field of panel.querySelectorAll('input[id*="-np"]')) {
    field.value = '';
    field.autocomplete = field.type === 'password' ? 'new-password' : 'off';
    if (field.type === 'password') field.placeholder = '输入新密钥';
  }
  for (const [id,configured] of [['c-cc-authtoken',agent.settings.envAnthropicAuthTokenSet],['c-cc-apikey',agent.settings.envAnthropicApiKeySet],['c-cx-apikey',agent.auth?.apiKeySet]]) {
    const input = $(id);
    if (!input) continue;
    input.placeholder = passwordHint(configured);
    if (configured) input.insertAdjacentHTML('afterend','<span class="muted">留空＝不修改，输入 none 清除。</span>');
  }
  for (const button of panel.querySelectorAll('button[onclick^="save"],button[onclick^="add"]')) {
    if (button.getAttribute('onclick').startsWith('save')) button.insertAdjacentHTML('afterbegin',icon('save'));
    button.dataset.draftKey=modelsAgent+button.getAttribute('onclick');
    const discard = document.createElement('button');
    discard.className = 'btn discard-card';
    discard.textContent = '放弃修改';
    discard.onclick = () => { modelDrafts.delete(button.dataset.draftKey); renderModels(); updateDrafts(); };
    button.after(discard);
    trackChanges(button.closest('.card'),button, dirty => { discard.disabled = !dirty; });
  }
  const counts = Object.values(S.agents).map(a => `${a.label} ${a.providers.length}`).join(' ＋ ');
  const table = panel.querySelector('.table-scroll');
  table.insertAdjacentHTML('beforebegin',`<p class="provider-count muted">自定义 Provider（按 Agent 分别计数）　${esc(counts)}</p>`);
  table.querySelector('th:last-child').textContent = '操作';
  for (const row of table.querySelectorAll('tbody tr')) {
    const ops = row.querySelector('.ops');
    if (!ops) continue;
    for (const cell of row.querySelectorAll('td:not(:last-child)')) {
      if (!cell.title) cell.title = cell.firstChild?.textContent.trim() || cell.textContent.trim();
      cell.dataset.field = table.querySelector('thead tr').cells[cell.cellIndex].textContent;
    }
    const menu = ops.querySelector('details .menu');
    const [,use,...extra] = ops.querySelectorAll(':scope > button');
    if (menu) menu.prepend(...extra);
    if (row.querySelector('.badge.on')) { use.disabled = true; use.textContent = '当前默认'; }
  }
}
function updateEditor() {
  const editor = $('file-editor');
  uiState.fileDirty = !!fileSession && editor.value !== fileSession.content.replace(/\r\n?/g,'\n');
  updateDrafts();
  $('file-discard').disabled = !uiState.fileDirty;
  $('file-save').disabled = editor.readOnly || !uiState.fileDirty;
  $('file-save').classList.toggle('primary',!$('file-save').disabled);
  paintEditor();
  editor.rows = Math.min(28,Math.max(6,editor.value.split('\n').length + 1));
  $('file-status').textContent = uiState.fileDirty ? '有未保存修改，保存前将比较差异。' : `${fileSession?.masked ? '敏感字段已掩码' : '正在显示明文凭据'} · ${editor.readOnly ? '只读' : '可编辑'}`;
}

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
      !!p.baseUrl && a.settings.envAnthropicBaseUrl.replace(/\/v1\/?$/, "").replace(/\/$/, "") === p.baseUrl.replace(/\/v1\/?$/, "").replace(/\/$/, "") && (!p.model || p.model === a.settings.model);
    if (isDefault) tr.cells[0].insertAdjacentHTML("beforeend", ' <span class="badge on">默认</span>');
  });
  enhanceAccessibility();
  setupModelForms(a);
};

renderNotify = function () {

  originalRenderNotify();
  uiState.notifyDirty = false;
  const c = S.notify.conf;
  for (const mode of ["present", "away"]) {
    const button = $("mode-" + mode); button.classList.remove("primary"); button.classList.toggle("selected", (c.presence || "present") === mode); button.setAttribute("aria-pressed", String((c.presence || "present") === mode));
  }
  // 与 notify.sh 的 do_mode 一致，不把独立的终端和 WLED 通道计入快捷模式。
  const keys = ["local_sound", "desktop_popup", "bark"];
  document.querySelectorAll('#view-notify button[onclick^="setMode"]').forEach((button) => {
    const mode = button.getAttribute("onclick").match(/setMode\('([^']+)'/)[1];
    if (["present", "away"].includes(mode)) return;
    const active = c.auto_mode === "yes" ? mode === "auto" : mode === "auto" ? false : mode === "all" ? keys.every((key) => c[key] === "yes") : mode === "off" ? keys.every((key) => c[key] !== "yes") : mode === "phone" ? c.bark === "yes" && keys.filter((k) => k !== "bark").every((k) => c[k] !== "yes") : c.bark !== "yes" && ["local_sound", "desktop_popup"].every((key) => c[key] === "yes");
    button.classList.toggle("selected", active); button.setAttribute("aria-pressed", String(active));
  });
  const bark = $("f-bark_key");
  if (bark) { bark.value = ""; bark.placeholder = passwordHint(c.bark_key); }
  trackChanges($('view-notify'), $('notify-save'), dirty => {
    $('notify-discard').disabled = !dirty;
    uiState.notifyDirty = dirty;updateDrafts();
    $('notify-unsaved').textContent = dirty ? '有未保存修改' : '配置已同步';
  });
  enhanceAccessibility();
};
const originalSaveNotify = saveNotify;
saveNotify = async function () { try { await originalSaveNotify(); } catch (error) { uiState.notifyDirty = true; toast(error.message, true); } };
const originalSetMode = setMode;
setMode = async function (mode) { if (!confirmDiscard("notify")) return; await originalSetMode(mode); };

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
const symbols = {
  save: 'M4 3h12l5 5v13H3V3z M8 3v6h8V3 M7 21v-8h10v8',
  desktop: 'M2 4h20v13H2z M12 17v4 M8 21h8',
  phone: 'M6 2h12v20H6z M11 18h2',
  away: 'M10 3H4v18h6 M8 12h13 M16 7l5 5-5 5',

  overview: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  notify: 'M5 10a7 7 0 0 1 14 0q0 5 2 7H3q2-2 2-7 M10 20q2 3 4 0',
  mute: 'M3 3l18 18 M9 4a7 7 0 0 1 10 6v3 M5 7v3q0 5-2 7h14 M10 20q2 3 4 0',
  models: 'M12 2 3 7v10l9 5 9-5V7z M3 7l9 5 9-5 M12 12v10',
  skills: 'M10 4q1 9 8 9-7 1-8 9-1-8-8-9 7 0 8-9z M19 2v6 M16 5h6',
  plugins: 'M4 4h6a3 3 0 1 1 5 0h5v6a3 3 0 1 0 0 6v4h-6a3 3 0 1 0-6 0H4v-6a3 3 0 1 1 0-6z',
  files: 'M5 2h9l5 5v15H5z M14 2v6h5 M9 12h6 M9 16h5',
  refresh: 'M20 10a8 8 0 0 0-14-4L3 9m0-6v6h6 M4 14a8 8 0 0 0 14 4l3-3m0 6v-6h-6',
  arrow: 'M5 12h14 M13 6l6 6-6 6', right: 'M9 6l6 6-6 6',
  clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M12 6v6l4 2',
  test: 'M2 10v4 M6 6v12 M10 2v20 M14 7v10 M18 5v14 M22 10v4',
  check: 'M12 2 3 6v5q0 7 9 11 9-4 9-11V6z M8 12l3 3 5-6',
  alert: 'M12 3 2 20h20z M12 9v4 M12 16v.2',
  codex: 'M7 7 2 12l5 5 M17 7l5 5-5 5 M14 4l-4 16',
  pi: 'M3 7q0-2 3-2h15 M9 5q0 12-4 15 M16 5v12q0 5 5 2',
  'claude-code': Array.from({length: 12}, (_, i) => `M12 12l${10*Math.cos(i*Math.PI/6)} ${10*Math.sin(i*Math.PI/6)}`).join(' '),
};
function icon(name) {
  return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${symbols[name]}"/></svg>`;
}

// 等高线插画只绘制一次，不表示监控数据。
function mountDashboard() {
  document.querySelectorAll('nav button').forEach(b => b.insertAdjacentHTML('afterbegin', icon(b.dataset.view)));
  document.querySelector('.refresh').innerHTML = icon('refresh');
  $('test-all').insertAdjacentHTML('afterbegin', icon('test'));
  $('open-notify').insertAdjacentHTML('beforeend', icon('arrow'));
  const lines = [];
  for (let i = 0; i < 48; i++) {
    const y = i * 4;
    lines.push(`<path d="M0 ${160+y} C120 ${110+y} 180 ${240-y/3} 305 ${130+y*.85} S455 ${15+y*1.3} 580 ${90+y*.65} S740 ${-30+y*1.65} 880 ${35+y}"/>`);
  }
  const modeIcons = ['desktop','away','clock','phone','desktop','notify','mute'];
  document.querySelectorAll('#view-notify button[onclick^="setMode"],#view-notify button[title*="自动模式"]').forEach((b,i) => b.insertAdjacentHTML('afterbegin',icon(modeIcons[i])));
  $('terrain').innerHTML = `<svg viewBox="0 0 880 220" preserveAspectRatio="none" width="100%" height="100%" fill="none">
    <defs><linearGradient id="ridge"><stop stop-color="#37ceba" stop-opacity="0"/><stop offset=".52" stop-color="#45e6ce"/><stop offset="1" stop-color="#61acff"/></linearGradient></defs>
    <g stroke="url(#ridge)" stroke-width=".85" opacity=".68">${lines.join('')}</g></svg>`;
}

function agentCard(id) {
  const a = S.agents[id];
  const model = id === 'pi' ? a.settings.defaultModel : a.settings.model;
  const provider = id === 'pi' ? a.settings.defaultProvider : id === 'codex' ? a.settings.modelProvider : 'Anthropic';
  const on = !S.notify.enabledAgents.length || S.notify.enabledAgents.includes(id);
  return `<article class="card agent-card ${id}">
    <div class="agent-name"><span class="agent-icon">${icon(id)}</span><h3>${esc(a.label)}</h3>
      <span class="status ${a.detected ? 'ok' : ''}">${a.detected ? '已检测' : '未检测'}</span></div>
    <dl>
      <dt>当前模型</dt><dd><button class="model-link" onclick="modelsAgent='${id}';renderModels();showView('models')">${esc(model || '未设置')}${icon('right')}</button></dd>
      <dt>Provider</dt><dd>${esc(provider || '—')}</dd>
      <dt>Skills</dt><dd><button class="skill-link" onclick="skillsAgent='${id}';renderSkills();showView('skills')">去重 ${uniqueSkills(a.skills)} · 启用 ${a.skills.filter(s => !s.disabled).length} 条</button></dd>
      <dt>通知</dt><dd class="${on ? 'ok' : 'muted'}">${icon(on ? 'notify' : 'mute')}${on ? '已启用' : '已静音'}</dd>
    </dl>
    <div class="agent-actions">${a.detected ? `<button class="btn" onclick="toggleAgentNotify('${id}',${!on})">${icon(on ? 'mute' : 'notify')}${on ? '静音' : '取消静音'}</button>
      <button class="btn" onclick="testNotify('${id}')">${icon('test')}测试通知</button>` : `<button class="btn" onclick="modelsAgent='${id}';renderModels();showView('models')">查看配置</button>`}</div>
  </article>`;
}

function renderOverview() {
  const issues = issuesForOverview();
  const agents = Object.values(S.agents);
  const pending = S.agents.pi.packages.filter(p => !p.installed).length;
  $('updated').innerHTML = `${icon('clock')}静态检查 ${esc(formatTime(S.updatedAt))}`;
  const resources = pluginRecords();
  $('resource-counts').innerHTML = `<button onclick="showView('skills')">${icon('skills')}Skills（跨 Agent 按名称去重）<strong>${uniqueSkills(agents.flatMap(a => a.skills))}</strong></button>
    <button onclick="showView('plugins')">${icon('plugins')}插件与包（含未安装）<strong>${resources.length}</strong></button>`;
  $('overview-summary').innerHTML = `
    <div><span>已检测 Agent</span><strong>${agents.filter(a => a.detected).length}<small> / ${agents.length}</small></strong></div>
    <button onclick="showView('models')"><span>自定义 Provider（三家合计）</span><strong>${agents.reduce((sum,a) => sum + a.providers.length, 0)}</strong></button>
    <button onclick="showView('notify')"><span>已启用通道</span><strong>${CHANNELS.filter(c => S.notify.conf[c.key] === 'yes').length}<small> / ${CHANNELS.length}</small></strong></button>
    <button id="summary-issues" class="${issues.length ? 'attention' : ''}"><span>静态检查待关注</span><strong>${issues.length}</strong></button>`;
  $('overview-cards').innerHTML = ['claude-code','pi','codex'].map(agentCard).join('');
  $('summary-pending').innerHTML = `待处理包 ${pending}${icon('arrow')}`;
  const list = $('overview-issues');
  list.replaceChildren();
  for (const issue of issues) {
    const button = document.createElement('button');
    button.className = 'issue-link';
    button.innerHTML = `${icon('alert')}<span>${esc(issue.text)}</span>${icon('right')}`;
    button.onclick = () => { if (issue.agent) { modelsAgent = issue.agent; renderModels(); } showView(issue.view); };
    list.appendChild(button);
  }
  if (!issues.length) list.innerHTML = `<div class="summary-empty">${icon('check')}静态配置未发现异常，连接与登录状态请查看全检结果。</div>`;
  $('summary-issues').onclick = () => list.scrollIntoView({ block: 'center' });
  $('recent-notices').innerHTML = recentNotices.slice(0, 5).map(entry => `<div class="notice-entry">${esc(entry.label)}<time>${esc(formatTime(entry.time))}</time></div>`).join('') || `<div class="summary-empty">${icon('clock')}本浏览器暂无测试记录</div>`;
}
testNotify = async function (agent) {
  const result = await originalTestNotify(agent);
  const label = `${S.agents[agent]?.label || "全部 Agent"} · ${result ? "测试完成" : "测试失败"}`;
  recentNotices.unshift({ time: new Date().toISOString(), label }); recentNotices = recentNotices.slice(0, 20);
  try { localStorage.setItem("cockpit-notices", JSON.stringify(recentNotices)); } catch {}
  renderOverview();
};

function pluginRecords() {
  return Object.values(S.agents).flatMap(agent => (agent.packages || agent.plugins || []).map(item => ({...item, source:agent.label})));
}
function pluginTable(items, fields) {
  if (!items.length) return '<div class="empty">没有匹配的结果</div>';
  return `<div class="table-scroll"><table><thead><tr>${fields.map(([label]) => `<th>${esc(label)}</th>`).join("")}</tr></thead><tbody>${items.map((item) => `<tr>${fields.map(([, read]) => `<td class="description" title="${esc(read(item) || "")}">${esc(read(item) || "—")}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}
renderPlugins = function () {
  const query = uiState.pluginQuery.toLowerCase();
  const matches = (item) => !query || Object.values(item).some((value) => typeof value === "string" && value.toLowerCase().includes(query));
  const pi = S.agents.pi, cx = S.agents.codex;
  const all = pluginRecords();
  const inSource = (p) => !uiState.pluginSource || p.source === uiState.pluginSource;
  const installed = all.filter((p) => p.installed !== false && (!p.status || p.status === "installed")).filter(inSource).filter(matches);
  const missing = all.filter((p) => p.installed === false || (p.status && p.status !== "installed")).filter(inSource).filter(matches);
  const fields = [["来源", (p) => p.source], ["名称", (p) => p.spec || p.name || p.plugin], ["状态", (p) => p.installed === false ? "未找到" : p.status || "已安装"], ["版本", (p) => p.version], ["描述 / 来源", (p) => p.desc || p.repo || p.path]];
  $("plugins-panel").innerHTML = `<div class="card"><h2>插件与扩展</h2><div class="filters"><label for="plugin-search">搜索名称、描述或来源<input type="search" id="plugin-search" placeholder="输入关键词" value="${esc(uiState.pluginQuery)}"></label><label for="plugin-source">来源<select id="plugin-source"><option value="">全部来源</option>${["Pi", "Claude Code", "Codex"].map((source) => `<option ${uiState.pluginSource === source ? "selected" : ""}>${source}</option>`).join("")}</select></label><label for="plugin-status">状态<select id="plugin-status"><option value="">全部状态</option><option value="installed" ${uiState.pluginStatus === "installed" ? "selected" : ""}>已安装</option><option value="missing" ${uiState.pluginStatus === "missing" ? "selected" : ""}>未安装 / 未找到</option></select></label></div><p class="muted">筛选结果 ${uiState.pluginStatus === "installed" ? installed.length : uiState.pluginStatus === "missing" ? missing.length : installed.length + missing.length} / ${all.length} · 已安装 ${installed.length} · 未安装 / 未找到 ${missing.length}</p><div id="plugin-installed">${uiState.pluginStatus === "missing" ? "" : pluginTable(installed, fields)}</div>${uiState.pluginStatus === "installed" ? "" : `<details class="uninstalled" ${uiState.pluginStatus === "missing" ? "open" : ""}><summary>未安装 / 未找到（${missing.length}）· 展开查看</summary>${pluginTable(missing, fields)}</details>`}<div class="muted">勾选条目进行批量操作，安装新插件请使用下方插件管理。</div></div>
    <div class="card"><h2>Pi 扩展 · ${pi.extensions.filter(matches).length} / ${pi.extensions.length}</h2><div id="extension-list"></div><p class="muted">删除可撤销；运行中的会话执行 /reload 后生效。</p></div>
    <div class="card"><h2>Codex Skills</h2><p class="muted">${skillCounts(cx.skills)} · 在 Skills 页统一筛选与管理</p><button class="btn" id="open-codex-skills">管理 Codex Skills →</button></div>
    <div class="card" id="mcp-panel"></div>`;
  pluginTools($('plugins-panel'),[...(uiState.pluginStatus==='missing'?[]:installed),...(uiState.pluginStatus==='installed'?[]:missing)]);
  $("extension-list").parentElement.hidden = !pi.extensions.some(matches) || !!uiState.pluginSource && uiState.pluginSource !== "Pi";
  for (const ext of pi.extensions.filter(matches)) {
    const row = document.createElement("div"); row.className = "row"; row.style.margin = "10px 0";
    const desc = document.createElement("span"); desc.className = "description"; desc.textContent = ext.name + " · " + ext.desc; desc.title = ext.desc;
    const ops = document.createElement("div"); ops.className = "ops";
    const button = document.createElement("button"); button.className = "btn small danger"; button.textContent = "删除扩展"; button.onclick = () => delPiExt(ext.name);
    ops.appendChild(button); row.append(desc, ops); $("extension-list").appendChild(row);
  }
  $('plugin-search').oninput = ({target, isComposing}) => {
    if (isComposing) return;
    const {selectionStart, selectionEnd, selectionDirection} = target;
    uiState.pluginQuery = target.value;
    renderPlugins();
    const search = $('plugin-search');
    search.focus({preventScroll:true});
    search.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
  };
  $('plugin-search').oncompositionend = event => {
    if (event.target.value !== uiState.pluginQuery) event.target.oninput(event);
  };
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
    if (select.value && !(uiState.fileDirty && select.value===currentFile)) await loadFile();
  } catch (error) { toast(error.message, true); }
};
loadFile = async function (options = {}) {
  const path = $("file-select").value;
  if (!options.force && uiState.fileDirty) {
    $('file-select').value = currentFile;
    if (await draftChoice(path === currentFile ? '重新加载' : '切换文件') !== 'discard') {
      syncRoute('files'); return;
    }
    $('file-select').value = path;
  }
  try {
    const result = await api("/api/files/read", { method: "POST", body: JSON.stringify({ path, ...options }) });
    currentFile = path; fileSession = { ...result, path };
    $("file-editor").value = result.content; $("file-editor").readOnly = result.readOnly;
    $("file-warning").hidden = !result.auth;
    $("file-reveal").textContent = result.masked ? "显示凭据…" : "隐藏凭据";
    $("file-unlock").hidden = !result.auth || !result.readOnly;
    $("file-restore").disabled = !result.backup || result.readOnly;
    $("file-report").classList.remove("show");
    $('file-meta').textContent = `${path} · ${formatTime(result.modified)} · ${result.size} 字节 · ${result.permissions}`;
    updateEditor(); if($("view-files").classList.contains("active"))syncRoute("files");
    $("file-select").classList.add('located');setTimeout(()=>$("file-select").classList.remove('located'),1800);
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
    const info = document.createElement("p"); info.className = "muted"; info.textContent = "− 当前内容；+ 写入后的内容。敏感值以凭据占位符显示。仅备份并写入当前文件，其他草稿不会一起提交。";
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
  bar.innerHTML = '<button id="notify-save" class="btn" disabled onclick="saveNotify()">' + icon("save") + '保存通知配置</button><button id="notify-discard" class="btn" disabled>放弃修改</button><span id="notify-unsaved" role="status">配置已同步</span>';
  notify.prepend(bar);
  const bottom = [...notify.children].reverse().find((el) => el.classList.contains("row")); if (bottom) bottom.remove();
  $('notify-discard').onclick = discardNotify;
  const warning = document.createElement("div"); warning.className = "warning"; warning.setAttribute("role", "note"); warning.textContent = "隐私提醒：离开模式会将当前对话最后 10 行输出随通知发送到已启用通道，手机推送内容可能包含密钥、内部地址或业务数据。启用前请确认接收端与输出内容。";
  bar.after(warning);
  const files = $("view-files");
  files.innerHTML = `<div class="card"><h2>配置文件 · 安全编辑</h2><label for="file-select">选择配置文件</label><select id="file-select"></select><div class="action-bar" style="margin-top:14px"><button class="btn" disabled id="file-save">预览并保存</button><button class="btn" id="file-discard" disabled>放弃修改</button><button class="btn" id="file-reveal">显示凭据…</button><button class="btn" id="file-unlock" hidden>解锁认证文件…</button><button class="btn" id="file-restore">比较并恢复备份</button><span id="file-status" role="status"></span></div><div id="file-warning" class="warning" hidden>认证文件默认只读，可能包含 API Key、OAuth access / refresh token。修改可能造成登录失效；只有明确确认显示并解锁后才允许保存或恢复。</div><p class="muted" style="margin-bottom:10px">凭据占位符保持不变即可保留原值。需要更换凭据时可用新值替换。保存和恢复均先比较 diff；写入前保留 *.bak-cockpit 备份。</p><label for="file-editor">配置内容</label><textarea class="code" id="file-editor" spellcheck="false" autocomplete="off"></textarea><pre class="report" id="file-report"></pre></div>`;
  $('file-discard').onclick = discardFile;
  $('file-select').onchange = () => loadFile();
  $("file-save").onclick = () => previewFile(false); $("file-reveal").onclick = () => revealFile(false); $("file-unlock").onclick = () => revealFile(true); $("file-restore").onclick = () => previewFile(true);
  $("file-editor").oninput = updateEditor;
  $("skill-new-name").setAttribute("aria-label", "新 Skill 名称");
  $("toast").setAttribute("role", "status"); $("toast").setAttribute("aria-live", "polite");
  mountDashboard();
}
mountControls();
originalLoadState().then(() => { applyRoute(); enhanceAccessibility(); }).catch((error) => toast("加载失败：" + error.message, true));
