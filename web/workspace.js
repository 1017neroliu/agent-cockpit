'use strict';
const postData = (url, data) => originalApi(url, { method: 'POST', body: JSON.stringify(data) });
const reportFailure = (error) => toast(error.message, true);
function modal(title, html) {
  const d = document.createElement('dialog');
  d.className = 'cockpit-dialog';
  d.innerHTML = `<div class="section-head"><h2>${esc(title)}</h2><button class="btn small" data-close>关闭</button></div>${html}`;
  d.querySelector('[data-close]').onclick = () => d.close();
  d.onclose = () => d.remove();
  document.body.append(d);
  d.showModal();
  return d;
}
const healthSummary = (data) =>
  ['bad', 'warn', 'ok', 'info']
    .map(
      (status, i) =>
        `<span class="badge ${status}">${['异常', '待确认', '通过', '信息'][i]} ${data.rows.filter((r) => r.status === status).length}</span>`,
    )
    .join(' ');
function classifyHealth(data) {
  if (Number.isFinite(data.elapsedMs)) return data;
  return {
    ...data,
    rows: data.rows.map((r) =>
      r.status === 'warn' && /^(未发起联网请求|未发送测试|跳过：|默认 Provider 已配置凭据)/.test(r.detail)
        ? { ...r, status: 'info' }
        : r,
    ),
  };
}
function healthLabel(data) {
  $('health-label').innerHTML = data.time
    ? `最近全检　${healthSummary(data)}　${esc(formatTime(data.time))}`
    : '尚未执行全检';
}
async function healthCenter() {
  const d = modal(
    '健康检查中心',
    `<p class="muted">默认检查配置语法、CLI 版本和登录态。以下操作需要额外授权，请仅选择可信服务。</p>
    <div class="row choices"><label><input type="checkbox" name="providers"> 每个 Provider 测试一个模型，可能计费</label><label><input type="checkbox" name="mcp"> 启动本地 MCP 握手</label><label><input type="checkbox" name="notify"> 发送真实测试通知</label></div>
    <div class="row"><button class="btn primary" id="check-now">一键全检</button><span id="check-count"></span></div><p class="muted">待确认包括缺少配置或无法判定的结果。信息包括跳过的可选检测和仅确认已配置的凭据，不计入通过或异常。</p><div id="check-rows"></div>`,
  );
  const render = (data) => {
    // 兼容尚未重跑全检的旧报告，只调整展示分类。
    data = classifyHealth(data);
    if (!d.open) return;
    healthLabel(data);
    $('check-count').innerHTML = data.time
      ? `最近全检 ${esc(formatTime(data.time))}　耗时 ${Number.isFinite(data.elapsedMs) ? data.elapsedMs + ' 毫秒' : '—（旧记录）'}　${healthSummary(data)}`
      : '尚未执行全检，总览仅显示静态检查。';
    $('check-rows').innerHTML = data.rows
      .map(
        (r) =>
          `<details class="record"><summary><span class="badge ${r.status}">${{ ok: '通过', bad: '异常', warn: '待确认', info: '信息' }[r.status]}</span> ${esc(r.name)}</summary><p>${esc(r.detail)}</p>${r.status === 'ok' ? '' : `<p class="muted">${esc(r.tip)}</p>`}</details>`,
      )
      .join('');
  };
  const check = $('check-now');
  check.disabled = true;
  check.onclick = async () => {
    check.disabled = true;
    check.textContent = '正在检查…';
    try {
      render(
        await postData(
          '/api/health',
          Object.fromEntries([...d.querySelectorAll('input')].map((i) => [i.name, i.checked])),
        ),
      );
    } catch (e) {
      reportFailure(e);
    } finally {
      check.disabled = false;
      check.textContent = '一键全检';
    }
  };
  try {
    render(await api('/api/health'));
  } finally {
    check.disabled = false;
  }
}
async function showHistory() {
  const file = currentFile,
    revision = fileSession.revision;
  const request = (values) => postData('/api/history', { file, ...values });
  const { rows } = await request({ action: 'list' });
  const operations = (await api('/api/operations')).rows;
  const versions = rows.filter((r) => r.snapshot);
  const options = versions
    .map(
      (r, i) =>
        `<option value="${r.snapshot}">${i + 1} · ${esc(formatTime(r.time))} · ${esc(r.source)}前</option>`,
    )
    .join('');
  const d = modal(
    '版本与审计',
    `<p class="mono">${esc(file)}</p><p class="muted">每个文件保留最近 30 份变更前快照，审计保留 180 天。时间为本机时间。</p>
    ${
      versions.length
        ? `<div class="form-row choices"><label class="field">起始版本<select id="from-ver"><option value="">当前版本</option>${options}</select></label><label class="field">目标版本<select id="to-ver"><option value="">当前版本（请选择历史快照）</option>${options}</select></label></div>
    <div class="row"><button class="btn" id="compare-ver" disabled>比较版本</button><button class="btn primary" id="restore-ver" disabled>回滚到目标版本…</button></div><pre id="version-diff" class="report"></pre>`
        : '<div class="empty record">暂无可回滚版本。下次修改并保存已有文件时，将保留修改前的快照。</div>'
    }
    <details class="record" ${operations.length ? '' : 'open'}><summary>Skills、插件与扩展操作（${operations.length}）</summary>${
      operations
        .slice(0, 200)
        .map(
          (o) =>
            `<p>${esc(formatTime(o.time))} · ${esc(o.user)} · ${esc(S.agents[o.agent]?.label || o.agent)} · ${esc(o.name)} · ${esc(verbs[o.action] || o.action)} · ${o.ok ? '成功' : '失败'}</p>`,
        )
        .join('') ||
      '<p>暂无操作记录。通过面板启停或同步 Skills、安装或卸载插件、删除扩展后，这里会显示操作时间与结果。</p>'
    }</details>
    <h3>变更审计</h3>${rows.map((r) => `<details class="record"><summary>${esc(formatTime(r.time))}　${esc(r.agent)} · ${esc(r.source)} · ${esc(r.user)}</summary>${r.changes.map((c) => `<p class="mono">${esc(c.action)}　${esc(c.field)} ${c.before || c.after ? `${esc(c.before || '未配置')} → ${esc(c.after || '未配置')}` : ''}</p>`).join('') || '文件格式变更'}</details>`).join('') || '此文件暂无变更记录。通过面板保存后，可在这里查看时间、来源和变更字段。'}`,
  );
  d.classList.add('history-dialog');
  if (!versions.length) return;
  const from = $('from-ver'),
    to = $('to-ver');
  from.onchange = to.onchange = () => {
    $('compare-ver').disabled = from.value === to.value;
    $('restore-ver').disabled = fileSession.readOnly || !to.value;
    $('version-diff').classList.remove('show');
  };
  $('compare-ver').onclick = async () => {
    try {
      const r = await request({ action: 'compare', from: $('from-ver').value, to: $('to-ver').value });
      $('version-diff').textContent = r.diff;
      $('version-diff').classList.add('show');
    } catch (e) {
      reportFailure(e);
    }
  };
  $('restore-ver').onclick = async () => {
    if (!to.value || !confirmDiscard('file')) return;
    try {
      const r = await request({
        action: 'restore',
        to: $('to-ver').value,
        revision,
        accessToken: fileSession.accessToken,
      });
      if ((!r.token && !r.previewToken) || r.diff === '无内容变化') return toast('无内容变化');
      if (!(await confirmChanges(r.diff, '确认回滚到目标版本'))) return;
      if (r.previewToken) await postData('/api/files/write', { path: file, previewToken: r.previewToken });
      else await postData('/api/changes/commit', { token: r.token });
      d.close();
      await loadFile({ force: true });
      await originalLoadState();
      toast('已回滚，原版本已保留');
    } catch (e) {
      reportFailure(e);
    }
  };
}
const eventLabels = {
  test: '测试',
  done: '任务完成',
  stuck: '等待输入',
  error: '执行错误',
  interrupted: '中断',
  other: '其他',
  policy: '通知策略',
  muted: '已静音',
  quiet: '静默时段',
  accepted: '通道已接受',
  failed: '发送失败',
  queued: '已排队',
  skipped: '已跳过',
  browser: '本浏览器',
  agent: '全部 Agent',
  ...Object.fromEntries(CHANNELS.map((c) => [c.key, c.name])),
};
const retryPolicy =
  '失败自动重试上限为 0 次。手动重试仅向当前启用通道重新发送测试消息，不重放原始内容。通道接受或排队不等于用户已收到。';
async function showEvents() {
  const { events } = await api('/api/events');
  const tests = recentNotices.map((r) => ({
    time: Date.parse(r.time),
    channel: 'browser',
    kind: 'test',
    agent:
      Object.keys(S.agents).find(
        (k) => r.label.startsWith(k + ' ') || r.label.startsWith(S.agents[k].label + ' '),
      ) || 'agent',
    status: r.label.includes('失败') ? 'failed' : 'accepted',
  }));
  const all = [
    ...events,
    ...tests.filter((t) => !events.some((e) => e.kind === 'test' && Math.abs(t.time - e.time) < 4000)),
  ].sort((a, b) => b.time - a.time);
  const label = (v) => S.agents[v]?.label || eventLabels[v] || v;
  const keys = ['agent', 'kind', 'channel', 'status'];
  const d = modal(
    '通知记录',
    `<p class="muted">${retryPolicy}仅记录状态，不保留消息正文。每条记录按本次发送统计。</p><div class="filters">${keys.map((k, i) => `<label>${['Agent', '事件', '通道', '结果'][i]}<select><option value="">全部</option>${[...new Set(all.map((r) => r[k]))].map((v) => `<option value="${esc(v)}">${esc(label(v))}</option>`).join('')}</select></label>`).join('')}</div><div id="event-list"></div>`,
  );
  const filters = [...d.querySelectorAll('select')];
  // retry 仅标记手动重发，不是原消息的累计发送次数。旧事件每行对应一次通道调用。
  const attempts = (r) =>
    ['muted', 'quiet', 'skipped'].includes(r.status)
      ? '—'
      : Number.isSafeInteger(r.attempts) && r.attempts > 0
        ? r.attempts
        : 1;
  const nextRetry = (r) =>
    r.status === 'failed' && Number.isFinite(r.nextRetryAt) && r.nextRetryAt > Date.now()
      ? formatTime(r.nextRetryAt)
      : '—';
  function render() {
    const rows = all.filter((r) => filters.every((f, i) => !f.value || r[keys[i]] === f.value));
    $('event-list').innerHTML =
      rows
        .map(
          (r) =>
            `<div class="record row"><small>${esc(formatTime(r.time))}</small>${keys.map((k) => esc(label(r[k]))).join(' · ')}${r.retry ? ' · 手动重发' : ''}<small>尝试次数 ${attempts(r)}　下次重试时间 ${esc(nextRetry(r))}</small>${r.status === 'failed' ? `<span class="bad">${esc(r.reason || '通道未接受请求')}</span><button class="btn small" data-retry="${esc(r.agent)}">重发测试消息</button>` : ''}</div>`,
        )
        .join('') || '暂无匹配记录。';
  }
  d.onchange = render;
  render();
  d.onclick = async (e) => {
    const agent = e.target.dataset.retry;
    if (!agent || !confirm('向该 Agent 当前启用的通道发送测试通知？')) return;
    try {
      await postData('/api/notify/test', { agent: agent === 'agent' ? '' : agent, retry: true });
      d.close();
      await showEvents();
    } catch (err) {
      reportFailure(err);
    }
  };
}
async function commandSearch() {
  if (!S || document.querySelector('dialog[open]')) return;
  const d = modal(
    '全局搜索',
    `<input type="search" id="quick-find" placeholder="搜索 Skills、插件、Provider、配置项或文件" aria-label="全局搜索"><div id="quick-list"></div>`,
  );
  const index = [];
  const add = (title, group, view, find, prepare, terms = '') =>
    index.push({ title, group, view, find, prepare, terms });
  for (const [id, a] of Object.entries(S.agents)) {
    for (const s of a.skills)
      add(
        s.name,
        a.label + ' · Skills · ' + sourceName(s.source),
        'skills',
        () => [...$('skills-panel').querySelectorAll('tbody tr')].find((row) => row.dataset.id === s.id),
        () => {
          skillsAgent = id;
          Object.assign(uiState, { skillQuery: s.name, skillSource: sourceName(s.source), skillStatus: '' });
          renderSkills();
        },
        s.description,
      );
    a.providers.forEach((p, i) =>
      add(
        p.id,
        a.label + ' · Provider',
        'models',
        () => $('models-panel').querySelectorAll('tbody tr')[i],
        () => {
          modelsAgent = id;
          renderModels();
        },
        p.models?.join(' ') || p.model,
      ),
    );
  }
  for (const p of pluginRecords()) {
    const name = p.spec || p.plugin || p.name;
    add(
      name,
      p.source + ' · 插件',
      'plugins',
      () => $('plugins-panel').querySelector('tbody tr'),
      () => {
        Object.assign(uiState, {
          pluginQuery: name,
          pluginSource: p.source,
          pluginStatus:
            p.installed === false || (p.status && p.status !== 'installed') ? 'missing' : 'installed',
        });
        renderPlugins();
      },
      p.desc,
    );
  }
  for (const c of CHANNELS)
    add(
      c.name,
      '通知配置',
      'notify',
      () => document.querySelector(`[data-chan="${c.key}"]`).closest('.chan'),
      null,
      c.key,
    );
  for (const el of document.querySelectorAll('#view-notify input[id]'))
    add(
      el.labels?.[0]?.textContent || el.id,
      '通知配置',
      'notify',
      () => {
        el.closest('.chan')?.classList.add('open');
        return el;
      },
      el.id,
    );
  for (const [id, a] of Object.entries(S.agents))
    for (const key of Object.keys(a.settings).filter((k) => !/key|token|masked|theme/i.test(k)))
      add(
        key,
        a.label + ' · 模型配置',
        'models',
        () => $('models-panel').firstElementChild,
        () => {
          modelsAgent = id;
          renderModels();
        },
        '默认模型',
      );
  const input = $('quick-find'),
    list = $('quick-list');
  input.focus();
  let results = [],
    active = 0;
  function draw() {
    list.innerHTML =
      results
        .map(
          (r, i) =>
            `<button class="record row ${i === active ? 'selected' : ''}" data-index="${i}">${esc(r.title)}<small>${esc(r.group)}</small></button>`,
        )
        .join('') || '<p class="empty">没有匹配结果</p>';
    list.children[active]?.scrollIntoView({ block: 'nearest' });
  }
  function filter() {
    active = 0;
    results = index
      .filter((r) =>
        [r.title, r.group, r.terms].join(' ').toLowerCase().includes(input.value.trim().toLowerCase()),
      )
      .slice(0, 80);
    draw();
  }
  async function choose(i) {
    const r = results[i];
    if (!r) return;
    d.close();
    if (r.view === 'files') {
      location.hash = 'files?file=' + encodeURIComponent(r.terms);
      return;
    }
    if (!(await showView(r.view))) return;
    if (!$('view-' + r.view).classList.contains('active')) return;
    r.prepare?.();
    syncRoute(r.view);
    const el = r.find();
    if (el) {
      el.scrollIntoView({ block: 'center' });
      el.classList.add('located');
      setTimeout(() => el.classList.remove('located'), 2200);
    }
  }
  input.oninput = filter;
  input.onkeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      choose(active);
    }
    if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
      e.preventDefault();
      active = Math.max(0, Math.min(results.length - 1, active + (e.key === 'ArrowDown' ? 1 : -1)));
      draw();
    }
  };
  list.onclick = (e) => choose(e.target.closest('button')?.dataset.index);
  filter();
  const { files } = await api('/api/files');
  for (const f of files)
    add(
      f.label,
      '配置文件',
      'files',
      () => $('file-select'),
      () => {
        currentFile = f.path;
      },
      f.path,
    );
  if (d.open) filter();
}
function mountWorkspace() {
  $('file-restore').insertAdjacentHTML('afterend', '<button class="btn" id="audit-open">版本与审计</button>');
  $('notify-save').parentElement.insertAdjacentHTML('afterend', `<p class="muted scope">${retryPolicy}</p>`);
  $('notify-save').parentElement.insertAdjacentHTML(
    'beforeend',
    '<button class="btn" id="events-open">通知记录</button>',
  );
  document.querySelector('.environment').outerHTML =
    '<button id="quick-open" class="btn small" title="全局搜索（Ctrl／⌘ ＋ K）">搜索　⌘ K</button>';
  document
    .querySelector('.landscape')
    .insertAdjacentHTML(
      'afterend',
      '<div class="row health-line"><button id="health-open" class="link">健康检查中心 →</button><span id="health-label" class="muted"></span></div>',
    );
  for (const [id, fn] of Object.entries({
    'quick-open': commandSearch,
    'health-open': healthCenter,
    'audit-open': showHistory,
    'events-open': showEvents,
  }))
    $(id).onclick = () => fn().catch(reportFailure);
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      commandSearch().catch(reportFailure);
    }
  });
  api('/api/health').then(classifyHealth).then(healthLabel).catch(reportFailure);
}
mountWorkspace();
