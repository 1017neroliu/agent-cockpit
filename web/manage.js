'use strict';
const optionAgents = () =>
  Object.entries(S.agents)
    .map(([id, a]) => `<option value="${id}">${esc(a.label)}</option>`)
    .join('');
const verbs = {
  sync: '同步',
  enable: '启用',
  disable: '停用',
  remove: '卸载',
  delete: '删除',
  install: '安装',
  update: '更新',
  check: '检查更新',
};
const runUI = (fn) => async (event) => {
  try {
    await fn(event);
  } catch (error) {
    reportFailure(error);
  }
};
async function commitPlan(plan) {
  if (!plan.token) {
    toast('无内容变化');
    return false;
  }
  if (!(await confirmChanges(plan.diff))) return false;
  await postData('/api/changes/commit', { token: plan.token });
  await loadState();
  return true;
}
async function manageConfig(type, data) {
  return commitPlan(
    await postData('/api/changes/preview', {
      target: '/api/manage/' + type,
      data,
      view: document.querySelector('nav .active').dataset.view,
    }),
  );
}
function unsupported(item, action) {
  if (action === 'check' && item.agent === 'pi' && !item.name) return '请先填写插件标识（例如 npm:memory）';
  if (action === 'check')
    return item.agent === 'pi' && /^npm:(?:@[\w.-]+\/)?[\w.-]+$/.test(item.name)
      ? ''
      : '仅 Pi 的 npm 包可查询版本';
  if (item.agent === 'pi' && ['update', 'remove'].includes(action))
    return 'Pi 仅提供 npm 版本查询，不支持批量更新或卸载';
  if (item.agent === 'codex' && action === 'update') return 'Codex 没有独立更新命令';
  if (item.missing && action !== 'install') return '条目未安装或未找到';
  return '';
}
async function runBatch(kind, items) {
  if (!items.length) return toast('请先选择条目');
  const action = items[0].action;
  const skipped = [];
  if (kind === 'plugin')
    items = items.filter((item) => {
      const reason = unsupported(item, action);
      if (reason)
        skipped.push({ name: `${S.agents[item.agent].label} · ${item.name}`, message: '跳过，' + reason });
      return !reason;
    });
  if (!items.length) return toast(skipped[0].message, true);
  const detail = items
    .map((i) => `${i.agent} · ${i.name}　→　${verbs[i.action]} ${i.target || ''}`)
    .join('\n');
  if (action === 'check') {
    const rows = skipped.map((r) => r.name + ' · ' + r.message);
    for (const item of items) {
      try {
        rows.push(`${item.name}　${(await postData('/api/plugin/check', item)).message}`);
      } catch {
        rows.push(`${item.name}　版本查询失败`);
      }
    }
    return modal('版本查询', `<pre class="diff">${esc(rows.join('\n'))}</pre>`);
  }
  if (kind === 'plugin' && ['enable', 'disable'].includes(action)) {
    for (const item of items) {
      try {
        skipped.push({
          name: item.name,
          message: (await manageConfig('plugin', item)) ? '完成' : '跳过，已取消或无变更',
        });
      } catch {
        skipped.push({ name: item.name, message: '操作失败，请检查配置' });
      }
    }
    return modal('操作结果', skipped.map((r) => `<p>${esc(r.name)} · ${esc(r.message)}</p>`).join(''));
  }
  const warning =
    kind === 'plugin'
      ? '将运行本地 CLI。安装和更新可能执行第三方代码，仅操作可信插件。'
      : '同步仅创建目录软链，同名目标跳过。删除会移入恢复区。';
  if (
    !(await confirmChanges(
      [detail, ...skipped.map((r) => r.name + ' · ' + r.message), '', warning].join('\n'),
      '确认批量操作',
    ))
  )
    return;
  const { results } = await postData('/api/operations', { kind, items, confirm: true });
  results.forEach((r, i) => {
    if (kind === 'plugin') r.name = S.agents[items[i].agent].label + ' · ' + r.name;
  });
  results.push(...skipped);
  await loadState();
  const d = modal(
    '操作结果',
    results
      .map(
        (r, i) =>
          `<div class="record row">${esc(r.name)} · ${r.ok ? '完成' : esc(r.message)}${r.undoToken ? `<button class="btn small" data-undo="${i}">撤销删除</button>` : ''}</div>`,
      )
      .join(''),
  );
  d.onclick = runUI(async (e) => {
    if (e.target.dataset.undo === undefined) return;
    await postData('/api/undo', { token: results[e.target.dataset.undo].undoToken });
    e.target.disabled = true;
    await loadState();
  });
}
function batchTools(panel, items, kind) {
  const skill = kind === 'skill';
  const actions = skill
    ? ['sync', 'enable', 'disable', 'delete']
    : ['enable', 'disable', 'check', 'update', 'remove'];
  const bar = document.createElement('div');
  bar.className = 'row batch';
  bar.innerHTML = `<label><input type="checkbox"> 全选当前结果</label>${skill ? `<label>同步目标 <select aria-label="同步目标">${optionAgents()}<option value="shared">共享目录</option></select></label>` : ''}<select aria-label="批量操作">${actions.map((v) => `<option value="${v}">${verbs[v]}</option>`).join('')}</select><span tabindex="0"><button class="btn small" disabled>执行所选</button></span><small role="status"></small>`;
  if (skill) {
    const label = document.createElement('label');
    label.textContent = '批量操作';
    const action = bar.querySelector('[aria-label="批量操作"]');
    action.before(label);
    label.append(action);
  }
  const table = panel.querySelector('.table-scroll');
  if (!table) return;
  if (skill) table.before(bar);
  else panel.querySelector('#plugin-installed').before(bar);
  const checks = [];
  panel.querySelectorAll('tbody tr').forEach((row, i) => {
    if (!items[i] || row.querySelector('[colspan]')) return;
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.setAttribute('aria-label', '选择 ' + items[i].name);
    row.cells[0].prepend(check);
    checks.push(check);
    check.onchange = refresh;
  });
  const select = bar.querySelector('[aria-label="批量操作"]'),
    all = bar.querySelector('input'),
    button = bar.querySelector('button');
  function refresh() {
    const chosen = items.filter((_, i) => checks[i]?.checked);
    all.checked = chosen.length > 0 && chosen.length === checks.length;
    all.indeterminate = chosen.length > 0 && !all.checked;
    for (const option of select.options) {
      const reasons = skill ? [] : chosen.map((item) => unsupported(item, option.value)).filter(Boolean);
      const count = chosen.length - reasons.length;
      option.disabled = !skill && !count;
      option.title = chosen.length ? [...new Set(reasons)].join('，') : '请先选择条目';
      option.textContent =
        verbs[option.value] + (!skill && chosen.length ? `（支持 ${count}/${chosen.length}）` : '');
      if (option.value === select.value) {
        button.disabled = !count;
        button.parentElement.title = button.title = option.title;
        bar.querySelector('small').textContent = skill
          ? '同名目标跳过，不覆盖。'
          : chosen.length
            ? `支持 ${count}/${chosen.length} 条　${option.title}`
            : option.title;
      }
    }
    if (!skill) {
      select.title = [...select.options]
        .filter((o) => o.title)
        .map((o) => `${verbs[o.value]}：${o.title}`)
        .join('\n');
    }
  }
  select.onchange = refresh;
  all.onchange = () => {
    checks.forEach((c) => (c.checked = all.checked));
    refresh();
  };
  refresh();
  if (skill) bar.querySelector('select').value = skillsAgent === 'pi' ? 'codex' : 'pi';
  bar.querySelector('button').onclick = runUI(() =>
    runBatch(
      kind,
      items
        .filter((_, i) => checks[i]?.checked)
        .map((item) => ({
          ...item,
          action: select.value,
          target: skill ? bar.querySelector('select').value : undefined,
        })),
    ),
  );
}
function skillTools(panel, filtered) {
  batchTools(
    panel,
    filtered.map((s) => ({ agent: skillsAgent, name: s.id, source: s.source })),
    'skill',
  );
  const counts = new Map();
  for (const a of Object.values(S.agents))
    for (const s of a.skills) {
      const key = skillName(s);
      if (!counts.has(key)) counts.set(key, []);
      counts.get(key).push([a.label, s]);
    }
  const duplicates = [...counts].filter(([, v]) => v.length > 1);
  const summary = document.createElement('details');
  summary.className = 'record';
  summary.innerHTML =
    `<summary>共享目录 ~/.agents/skills · ${S.shared.skills.length} 条　已启用 ${S.shared.skills.filter((x) => !x.disabled).length} 条　跨 Agent 去重 ${counts.size} 个名称 · 同名 ${duplicates.length} 组</summary><p class="muted">共享目录统计包含停用项。各 Agent 按来源统计实际条目，跨 Agent 按显示名去重。同名按相对路径和文件内容比较 SHA-256，不自动合并或删除。</p><p>${S.shared.skills.map((s) => esc(s.name)).join('、') || '暂无共享条目'}</p>` +
    duplicates
      .map(
        ([name, group]) =>
          `<div class="record">${esc(name)} · ${group[0][1].comparison || '待核对'} · ${group.map(([label, s]) => esc(label + '（' + sourceName(s.source) + '）')).join('、')}</div>`,
      )
      .join('');
  panel.prepend(summary);
}
function pluginTools(panel, items) {
  const agent = (p) => Object.keys(S.agents).find((k) => S.agents[k].label === p.source);
  batchTools(
    panel,
    items.map((p) => ({
      name: p.spec || p.plugin || p.name,
      agent: agent(p),
      missing: p.installed === false || (!!p.status && p.status !== 'installed'),
    })),
    'plugin',
  );
  const card = document.createElement('div');
  card.className = 'card';
  card.innerHTML = `<h2>插件管理</h2><div class="row batch"><select aria-label="插件所属 Agent">${optionAgents()}</select><input type="text" placeholder="npm:包名 或 插件@市场" aria-label="插件标识"><select aria-label="操作">${['install', 'remove', 'enable', 'disable', 'check', 'update'].map((v) => `<option value="${v}">${verbs[v]}</option>`).join('')}</select><button class="btn" disabled>执行</button></div><p class="muted">Pi 支持 npm 版本查询，不支持批量更新或卸载。Claude Code 可直接更新。Codex 当前 CLI 提供安装与卸载，没有独立更新命令，启停写入用户配置。</p>`;
  panel.append(card);
  const input = card.querySelector('input');
  const [agentSelect, operation] = card.querySelectorAll('select');
  const hint = document.createElement('p');
  hint.className = 'muted plugin-hint';
  hint.setAttribute('role', 'status');
  card.querySelector('.batch').after(hint);
  card.onchange = input.oninput = () => {
    for (const option of operation.options) {
      option.title = unsupported({ agent: agentSelect.value, name: input.value.trim() }, option.value);
      option.disabled = !!option.title;
    }
    const button = card.querySelector('button');
    const checkReason = operation.querySelector('[value=check]').title;
    operation.title = checkReason ? '检查更新：' + checkReason : '';
    button.title = operation.selectedOptions[0]?.title || (!input.value.trim() ? '请先填写插件标识' : '');
    hint.textContent = agentSelect.value === 'pi' && checkReason ? operation.title : '';
    button.disabled = !!button.title || !input.value.trim();
  };
  card.onchange();
  card.querySelector('button').onclick = runUI(() =>
    runBatch('plugin', [
      {
        agent: card.querySelector('select').value,
        name: input.value.trim(),
        action: card.querySelector('select:last-of-type').value,
      },
    ]),
  );
  const box = $('mcp-panel');
  Promise.all([api('/api/mcp'), api('/api/health')])
    .then(([{ servers }, health]) => {
      if (!box.isConnected) return;
      box.innerHTML =
        `<div class="section-head"><h2>MCP 服务</h2><button class="btn" data-index="-1">新增服务</button></div><p class="muted">仅管理用户级本地 stdio。远程 HTTP 和项目配置不在此处管理。握手状态来自最近全检，Pi 需要 pi-mcp-adapter。</p>${servers.length ? '' : '<div class="record empty">暂无 MCP 服务。选择「新增服务」，指定 Agent、启动程序和参数，预览保存后可在健康检查中心勾选握手。</div>'}` +
        servers
          .map((r, i) => {
            const status =
              health.rows.find((x) => x.name === `${r.agent} MCP · ${r.name}`)?.detail || '未检测';
            if (r.type !== 'stdio')
              return `<div class="record">${esc(S.agents[r.agent].label)} · ${esc(r.name)} · 远程或未知类型，只读</div>`;
            return `<div class="row record">${esc(S.agents[r.agent].label)} · ${esc(r.name)} <span class="badge">${esc(r.type)}</span><span class="muted">${esc(status)}</span><button class="btn small" data-index="${i}">编辑</button><details class="overflow"><summary>更多</summary><div class="menu"><button class="btn danger" data-remove="${i}">删除服务</button></div></details></div>`;
          })
          .join('');
      box.onclick = runUI(async (e) => {
        const { index, remove } = e.target.dataset;
        if (remove !== undefined) return manageConfig('mcp', { ...servers[remove], action: 'remove' });
        if (index === undefined) return;
        const existing = servers[index];
        const d = modal(
          'MCP 本地服务',
          `<label class="field">Agent<select ${existing ? 'disabled' : ''}>${optionAgents()}</select></label><label class="field">名称<input type="text" value="${esc(existing?.name || '')}" ${existing ? 'readonly' : ''}></label><label class="field">启动程序<input type="text" placeholder="例如 node"></label><label class="field">参数（每行一个，请勿填写密钥）<textarea rows="4"></textarea></label><p class="muted">为避免泄露凭据，编辑时请重新填写完整命令和参数。原有环境配置保留。</p><button class="btn primary" disabled>预览并保存</button>`,
        );
        const [name, command] = d.querySelectorAll('input'),
          save = d.querySelector('.primary');
        if (existing) d.querySelector('select').value = existing.agent;
        d.oninput = () => (save.disabled = !name.value.trim() || !command.value.trim());
        save.onclick = runUI(async () => {
          if (
            await manageConfig('mcp', {
              action: existing ? 'edit' : 'add',
              agent: d.querySelector('select').value,
              name: name.value.trim(),
              command: command.value.trim(),
              args: d.querySelector('textarea').value.split('\n').filter(Boolean),
            })
          )
            d.close();
        });
      });
    })
    .catch(reportFailure);
}
async function keyCenter() {
  const { refs } = await api('/api/keys');
  const names = {
    piModels: 'Pi',
    piAuth: 'Pi 登录',
    claudeSettings: 'Claude Code',
    claudeProviders: 'Claude Code 配方',
    codexAuth: 'Codex',
    agentNotifyConf: '通知',
  };
  const d = modal(
    '密钥与引用',
    `<p class="muted">仅显示 SHA-256 前八位。年龄从已记录的变更计算，90 天提示轮换。相同指纹仅作引用线索。</p>` +
      refs
        .map((ref, i) => {
          const days = ref.time ? Math.floor((Date.now() - ref.time) / 86400000) : null;
          const expires = ref.expires ? formatTime(ref.expires) : '未知';
          return `<div class="record"><div class="row"><strong>${names[ref.id]}</strong><code>${esc(ref.field)}</code><span class="badge">${ref.fingerprint}</span><span>${refs.filter((x) => x.fingerprint === ref.fingerprint).length} 处引用</span></div><div class="row"><small>年龄 ${days === null ? '未知' : days + ' 天'} · 过期时间 ${expires}</small>${days >= 90 || (ref.expires && ref.expires < Date.now() + 604800000) ? '<span class="warn">建议轮换</span>' : ''}${ref.id === 'piAuth' || (ref.id === 'codexAuth' && ref.field !== 'OPENAI_API_KEY') ? '请通过 CLI 重新登录' : `<button class="link" data-rotate="${i}">轮换…</button>`}</div></div>`;
        })
        .join(''),
  );
  d.onclick = runUI(async (e) => {
    const ref = refs[e.target.dataset.rotate];
    if (!ref) return;
    const wizard = modal(
      '轮换密钥',
      `<p>先在服务商处创建新密钥。仅替换 ${esc(names[ref.id])} 的 ${esc(ref.field)}。验证模型可用后再撤销旧密钥。</p><label class="field">新密钥<input type="password" autocomplete="new-password"></label><button class="btn primary" disabled>比较并替换</button>`,
    );
    const input = wizard.querySelector('input'),
      save = wizard.querySelector('.primary');
    input.oninput = () => (save.disabled = !input.value.trim());
    save.onclick = runUI(async () => {
      const key = input.value.trim();
      input.value = '';
      save.disabled = true;
      if (await manageConfig('rotate', { id: ref.id, field: ref.field, fingerprint: ref.fingerprint, key })) {
        wizard.close();
        d.close();
        toast('已替换，请验证连接后再撤销旧密钥');
      }
    });
  });
}
async function transferPanel() {
  const { files } = await api('/api/transfer/files');
  const labels = {
    piSettings: 'Pi 设置',
    piModels: 'Pi 模型',
    piAuth: 'Pi 认证',
    piMcp: 'Pi MCP',
    claudeSettings: 'Claude Code 设置',
    claudeProviders: 'Claude Code 配方',
    codexConfig: 'Codex 配置',
    codexAuth: 'Codex 认证',
    agentNotifyConf: '通知配置',
  };
  const d = modal(
    '导入与导出',
    `<h3>导出范围</h3>
    <label><input type="checkbox" id="with-secrets"> 包含密钥并加密导出（完整文件）</label>
    <div class="record"><div id="pack-files" class="row">${files.map((f) => `<label><input type="checkbox" value="${f.id}" ${f.template ? 'checked' : 'disabled'}> ${labels[f.id]}</label>`).join('') || '没有可导出的文件'}</div>
    <p id="includes"></p><p class="muted" id="excludes"></p></div>
    <label class="field" id="pass-label" hidden>独立加密口令（至少 12 个字符）<input type="password" autocomplete="new-password" id="export-pass"></label>
    <label><input type="checkbox" id="pack-ok"> 我已核对包含和排除清单</label>
    <div class="row choices"><button class="btn" id="pack-template" disabled>导出团队模板（无密钥）</button><button class="btn" id="pack-export" disabled>导出加密配置包</button></div>
    <h3>导入配置包</h3><p class="muted">仅导入可信文件。模板合并设置，加密包替换对应文件，可能包含可执行命令。</p>
    <div class="row choices"><input type="file" id="pack-file" accept=".json" hidden><button class="btn" id="choose-file">选择文件</button><span id="chosen-file">未选择文件</span><input type="password" aria-label="导入口令" placeholder="加密包口令" autocomplete="off" id="import-pass"><button class="btn" id="pack-restore" disabled>预览还原</button></div>`,
  );
  const secrets = $('with-secrets'),
    pass = $('export-pass'),
    ok = $('pack-ok'),
    file = $('pack-file'),
    restore = $('pack-restore');
  const choices = [...$('pack-files').querySelectorAll('input')];
  const selected = () => choices.filter((c) => c.checked && !c.disabled).map((c) => c.value);
  function refresh() {
    const full = secrets.checked;
    $('pass-label').hidden = !full;
    choices.forEach((c, i) => {
      c.disabled = !full && !files[i].template;
      if (c.disabled) c.checked = false;
    });
    const ids = selected();
    $('includes').textContent =
      `包含（${ids.length}）　${ids.map((id) => labels[id]).join('、') || '无'}。${full ? '所选文件的全部内容，包括其中的密钥、地址和命令。' : '仅保留模型、Provider 标识、协议、主题和通道开关等白名单字段。'}`;
    $('excludes').textContent =
      '排除　' +
      [
        ...files.filter((f) => !ids.includes(f.id)).map((f) => labels[f.id]),
        ...(full ? [] : ['密钥、地址、请求头和命令']),
        'Claude Code 登录数据库、外部环境变量、插件文件、Skills 目录、日志及会话',
      ].join('、') +
      '。';
    $('pack-template').disabled = full || !ids.length || !ok.checked;
    $('pack-export').disabled = !full || !ids.length || !ok.checked || pass.value.length < 12;
  }
  secrets.onchange = $('pack-files').onchange = () => {
    ok.checked = false;
    if (!secrets.checked) pass.value = '';
    refresh();
  };
  ok.onchange = pass.oninput = refresh;
  refresh();
  $('pack-export').onclick = $('pack-template').onclick = runUI(async () => {
    const full = secrets.checked;
    const body = { selected: selected(), secrets: full, password: full ? pass.value : undefined };
    ok.checked = false;
    pass.value = '';
    refresh();
    const bundle = await postData('/api/transfer/export', body);
    const link = document.createElement('a');
    link.href = URL.createObjectURL(
      new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' }),
    );
    link.download = full ? 'cockpit-encrypted.json' : 'cockpit-template.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 5000);
  });
  let bundle;
  const password = $('import-pass');
  $('choose-file').onclick = () => file.click();
  password.oninput = () => (restore.disabled = !bundle || (bundle.encrypted && password.value.length < 12));
  file.onchange = async () => {
    const selected = file.files[0];
    bundle = null;
    restore.disabled = true;
    password.value = '';
    $('chosen-file').textContent = selected?.name || '未选择文件';
    if (!selected) return;
    try {
      const data = JSON.parse(await selected.text());
      if (selected !== file.files[0]) return;
      if (data.version !== 'cockpit-config-v1' || typeof data.encrypted !== 'boolean') throw Error();
      bundle = data;
      password.disabled = !bundle.encrypted;
      password.oninput();
    } catch {
      $('chosen-file').textContent = '无效配置包，请重新选择';
    }
  };
  restore.onclick = runUI(async () => {
    if (!confirmDiscard('file')) return;
    const plan = await postData('/api/transfer/import', { bundle, password: password.value });
    password.value = '';
    password.oninput();
    if (await commitPlan(plan)) {
      d.close();
      uiState.fileDirty = false;
      await initFiles();
      toast('配置已还原，请检查各 Agent 状态');
    }
  });
}
function pricingEditor(data, parent) {
  const { budget, rates } = data.pricing;
  const models = [...new Set([...rates, ...data.rows].map((r) => r.model))];
  const d = modal(
    '模型单价与月度预算',
    `<p class="muted">按模型名称匹配，所有 Agent 共用。美元／百万 tokens，输入和输出须同时填写，清空两项恢复日志估算。缓存不计入自定义价格。</p>
    <label class="field">月度预算（美元，0 关闭）<input type="number" min="0" step="any" id="budget" value="${budget}"></label>
    <div class="table-scroll"><table><thead><tr><th>模型</th><th>输入单价</th><th>输出单价</th></tr></thead><tbody>${models.map((m) => `<tr><td>${esc(m)}</td>${['input', 'output'].map((k) => `<td><input type="number" step="any" min="0" aria-label="${esc(m)} ${k}" value="${rates.find((r) => r.model === m)?.[k] ?? ''}" placeholder="未设置"></td>`).join('')}</tr>`).join('') || '<tr><td colspan="3">暂无模型用量，产生记录后可配置价格。</td></tr>'}</tbody></table></div><button class="btn primary" disabled>预览并保存</button>`,
  );
  const button = d.querySelector('.primary');
  const values = () => ({
    budget: $('budget').valueAsNumber,
    rates: models.flatMap((model, i) => {
      const [input, output] = d.querySelectorAll('tbody tr')[i].querySelectorAll('input');
      return input.value || output.value
        ? [{ model, input: input.valueAsNumber, output: output.valueAsNumber }]
        : [];
    }),
  });
  const initial = JSON.stringify(values());
  d.oninput = () => {
    const next = values();
    button.disabled =
      JSON.stringify(next) === initial ||
      !Number.isFinite(next.budget) ||
      next.rates.some((r) => !Number.isFinite(r.input) || !Number.isFinite(r.output)) ||
      !!d.querySelector('input:invalid');
  };
  button.onclick = runUI(async () => {
    if (await manageConfig('pricing', values())) {
      d.close();
      parent.close();
      usagePanel(await refreshUsage());
    }
  });
}
function usagePanel(data) {
  const d = modal(
    '近 30 天用量与运行状态',
    `<p class="muted">按本地会话日志估算美元费用，非实际账单。自定义单价优先（不计缓存），否则采用日志金额。两者都缺失时标为未知。</p>
    <div class="row record"><strong>本月已知费用 ${data.month.partial ? '至少 ' : ''}$${data.month.spent.toFixed(4)}</strong><span>${data.pricing.budget ? '预算 $' + data.pricing.budget : '未设预算'}${data.month.partial ? ' · 部分价格未知' : ''}</span>${data.month.alert ? '<span class="warn">已达到月度预算</span>' : ''}<button id="prices" class="btn small">模型单价与月度预算</button></div>
    <p class="muted">预算按本地自然月汇总全部 Agent，仅在面板提醒。额度预警仅覆盖近 24 小时 Codex 日志中未重置的主额度（≥ 80％），无提示不代表额度充足。</p>
    <div class="row choices"><select aria-label="分组"><option value="date">按日</option><option value="agent">按 Agent</option><option value="model">按模型</option></select><select aria-label="Agent 筛选"><option value="">全部 Agent</option>${Object.values(
      S.agents,
    )
      .map((a) => `<option>${esc(a.label)}</option>`)
      .join('')}</select></div>
    <div class="table-scroll"><table><thead><tr><th>分组</th><th>输入</th><th>输出</th><th>缓存</th><th>合计</th><th>估算费用</th></tr></thead><tbody></tbody></table></div>
    ${data.limits.length ? `<p class="warn">Codex 主额度已使用 ${data.limits[0].percent}％ · ${esc(formatTime(data.limits[0].time))}</p>` : ''}
    <h3>进程（只读）</h3><p class="muted">按进程名识别，不会终止进程。D、T、Z 仅提示疑似卡死、暂停或僵尸状态，无法确定响应性。</p>${data.processes.map((p) => `<div class="record">${esc(p.cmd)} · PID ${esc(p.pid)} · 运行 ${esc(p.elapsed)} · ${esc(p.state)} ${p.suspect ? '疑似异常，请核对' : ''}</div>`).join('') || '未识别到对应进程。'}
    <h3>最近会话活动</h3><p class="muted">日志更新时间不能说明会话仍在运行。</p>${data.sessions.map((r) => `<div class="record">${esc(r.agent)}　${esc(formatTime(r.time))}</div>`).join('') || '暂无可识别日志。'}`,
  );
  $('prices').onclick = () => pricingEditor(data, d);
  const [group, filter] = d.querySelectorAll('select');
  d.onchange = () => {
    const rows = new Map();
    for (const item of data.rows) {
      if (filter.value && item.agent !== filter.value) continue;
      const k = item[group.value],
        r = rows.get(k) || { input: 0, output: 0, cache: 0, total: 0, cost: 0 };
      for (const key of ['input', 'output', 'cache', 'total', 'cost']) r[key] += item[key];
      r.unknown ||= item.unknown;
      rows.set(k, r);
    }
    d.querySelector('tbody').innerHTML =
      [...rows]
        .map(
          ([k, r]) =>
            `<tr><td>${esc(k)}</td>${['input', 'output', 'cache', 'total'].map((key) => `<td>${r[key].toLocaleString()}</td>`).join('')}<td>${r.unknown ? (r.cost ? '至少 $' + r.cost.toFixed(4) + '（部分未知）' : '未知') : '$' + r.cost.toFixed(4)}</td></tr>`,
        )
        .join('') || '<tr><td colspan="6">暂无记录</td></tr>';
  };
  d.onchange();
}
function paintEditor() {
  const input = $('file-editor'),
    layer = $('syntax');
  if (!layer) return;
  const masked = fileSession?.masked;
  const lines = input.value.split('\n');
  $('line-numbers').textContent = lines.map((_, i) => i + 1).join('\n');
  // 明文解锁时不创建第二份内容节点。
  layer.hidden = !masked;
  input.classList.toggle('painted', !!masked);
  layer.innerHTML = masked
    ? lines
        .map((line) =>
          esc(line).replace(
            /(&quot;[^&]*?&quot;)(\s*:)|^(\s*[\w.-]+)(\s*=)|^(\s*#.*$)/g,
            (_, json, colon, key, eq, comment) =>
              comment ? `<i>${comment}</i>` : `<span>${json || key}</span>${colon || eq}`,
          ),
        )
        .join('\n') + '\n'
    : '';
  input.onscroll();
  let valid = true;
  if (currentFile.endsWith('.json'))
    try {
      JSON.parse(input.value);
    } catch {
      valid = false;
    }
  $('syntax-status').textContent = !valid
    ? 'JSON 格式无效，请检查括号、引号及逗号。'
    : currentFile.endsWith('.json')
      ? 'JSON 校验通过'
      : '';
  $('syntax-status').className = valid ? 'muted' : 'bad';
  if (!valid) $('file-save').disabled = true;
}
function mountManagement() {
  $('audit-open').insertAdjacentHTML(
    'afterend',
    '<button class="btn" id="transfer-open">导入与导出</button>',
  );
  $('transfer-open').onclick = runUI(transferPanel);
  $('models-tabs').insertAdjacentHTML(
    'afterend',
    '<div class="row manage-tools"><button class="btn" id="keys-open">密钥与引用</button></div>',
  );
  $('keys-open').onclick = runUI(keyCenter);
  const editor = $('file-editor');
  editor.insertAdjacentHTML(
    'beforebegin',
    '<div id="file-meta" class="muted"></div><div class="code-frame"><pre aria-hidden="true" id="line-numbers"></pre><pre aria-hidden="true" id="syntax"></pre></div><p id="syntax-status" role="status"></p>',
  );
  $('syntax').parentElement.append(editor);
  editor.onscroll = () => {
    $('syntax').scrollTop = editor.scrollTop;
    $('syntax').scrollLeft = editor.scrollLeft;
    $('line-numbers').scrollTop = editor.scrollTop;
  };
  $('health-label').parentElement.insertAdjacentHTML(
    'afterend',
    '<button class="card usage-card" id="usage-open" disabled>正在读取本地用量…</button>',
  );
  refreshUsage().catch(() => ($('usage-open').textContent = '本地用量暂不可用'));
}
function refreshUsage() {
  return api('/api/insights').then((data) => {
    const total = data.rows.reduce((n, r) => n + r.total, 0),
      cost = data.rows.reduce((n, r) => n + r.cost, 0);
    const button = $('usage-open');
    button.disabled = false;
    button.innerHTML = `${icon('test')}近 30 天　<strong>${total.toLocaleString()} tokens</strong>　${!data.rows.length || data.rows.some((r) => r.unknown) ? '估算费用不完整' : '估算 $' + cost.toFixed(2)}　${data.month.alert ? '<span class="warn">已达到月度预算</span>' : ''}${data.limits.length ? `<span class="warn">Codex 额度已用 ${data.limits[0].percent}%</span>` : ''}<span class="link">用量与进程 →</span>`;
    button.onclick = () => usagePanel(data);
    return data;
  });
}
mountManagement();
