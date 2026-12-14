let modelCheckRunning = false;

async function checkProviderModels(agent, id) {
  if (modelCheckRunning) return toast("正在逐个检测，请等待本轮检测结束", true);
  const a = S.agents[agent];
  const p = a.providers.find((p) => p.id === id);
  if (!p) return;
  const models = [...new Set(agent === "claude-code" ? [p.model || a.settings.model].filter(Boolean) :
    (p.models?.length ? p.models : (agent === "codex" && a.settings.modelProvider === id ? [a.settings.model].filter(Boolean) : [])))];
  if (!models.length) return toast("该 Provider 尚未配置模型，请先填写模型 ID 后检测", true);
  $("model-check-dialog")?.remove();
  const dialog = document.createElement("dialog");
  dialog.id = "model-check-dialog";
  dialog.className = "card";
  dialog.style.cssText = "width:min(900px,92vw);max-height:85vh;overflow:auto;margin:auto;color:var(--fg);background:var(--bg2)";
  dialog.innerHTML = `<h2>模型可用性检测 · ${esc(a.label)} / ${esc(id)}</h2>
    <p class="muted">逐个发送真实的最小模型请求，可能产生少量费用；每个模型最多等待 30 秒。失败可能由认证、限流、网络或协议兼容性引起，请根据结果决定是否删除。</p>
    <p class="muted">${agent === "claude-code" ? "删除会移除该 Provider 配方，已应用到 settings.json 的配置保留。" : "删除只移除勾选的模型，保留 Provider、密钥和其他模型；当前默认模型需先切换后才能删除。"}</p>
    <p class="progress" role="status" aria-live="polite"></p>
    <table><thead><tr><th>选择删除</th><th>模型</th><th>检测结果</th><th>耗时</th></tr></thead><tbody></tbody></table>
    <div class="ops" style="margin-top:16px"><button class="btn danger remove" disabled>删除所选${agent === "claude-code" ? "配方" : "模型"}</button><button class="btn retry" disabled>重新检测</button><button class="btn stop">停止检测</button><button class="btn close">关闭</button></div>`;
  const tbody = dialog.querySelector("tbody");
  const rows = models.map((model) => {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td><input type="checkbox" disabled aria-label="${esc("选择删除 " + model)}"></td><td class="mono">${esc(model)}</td><td class="result">等待检测</td><td class="duration">—</td>`;
    tbody.appendChild(tr);
    return { model, tr, checkbox: tr.querySelector("input"), failed: false };
  });
  document.body.appendChild(dialog);
  const remove = dialog.querySelector(".remove"), retry = dialog.querySelector(".retry"), close = dialog.querySelector(".close");
  const progress = dialog.querySelector(".progress");
  let busy = true, stopped = false, completed = 0;
  const controller = new AbortController();
  const stop = dialog.querySelector(".stop");
  stop.onclick = () => { stopped = true; controller.abort(); stop.disabled = true; };
  const updateSelection = () => { remove.disabled = busy || !rows.some((r) => r.failed && r.checkbox.checked); };
  rows.forEach((r) => { r.checkbox.onchange = updateSelection; });
  close.onclick = () => { if (!busy) dialog.close(); };
  dialog.addEventListener("cancel", (event) => { if (busy) event.preventDefault(); });
  retry.onclick = () => { dialog.close(); checkProviderModels(agent, id); };
  remove.onclick = async () => {
    const selected = rows.filter((r) => r.failed && r.checkbox.checked).map((r) => r.model);
    if (!selected.length || !confirm(`确认${agent === "claude-code" ? "删除 Provider 配方" : "从 Provider 移除所选模型"}「${id}」？\n\n${selected.join("\n")}\n\n检测失败不一定表示模型永久不可用，配置写入前会自动备份。`)) return;
    busy = true;
    remove.disabled = retry.disabled = close.disabled = true;
    try {
      const result = await api(`/api/agent/${agent}/remove-models`, { method: "POST", body: JSON.stringify({ id, models: selected }) });
      dialog.close();
      await loadState();
      toast(result.message);
    } catch (error) { progress.textContent = error.message; toast(error.message, true); }
    finally { busy = false; retry.disabled = close.disabled = false; updateSelection(); }
  };
  dialog.showModal();
  modelCheckRunning = true;
  close.disabled = true;
  try {
    for (let i = 0; i < rows.length; i++) {
      if (stopped) break;
      const row = rows[i];
      progress.textContent = `正在检测 ${i + 1} / ${rows.length}：${row.model}`;
      row.tr.querySelector(".result").textContent = "检测中…";
      let result;
      try {
        result = await api(`/api/agent/${agent}/model-check`, { method: "POST", body: JSON.stringify({ id, model: row.model }), signal: controller.signal });
      } catch (error) { result = { ok: false, message: error.message }; }
      if (stopped) { row.tr.querySelector(".result").textContent = "已停止"; break; }
      completed++;
      row.failed = !result.ok;
      row.checkbox.disabled = result.ok;
      row.tr.querySelector(".result").textContent = `${result.ok ? "通过：" : "未通过："} ${result.message}`;
      row.tr.querySelector(".duration").textContent = result.elapsedMs == null ? "—" : `${(result.elapsedMs / 1000).toFixed(1)} 秒`;
    }
    const failed = rows.filter((r) => r.failed).length;
    progress.textContent = `${stopped ? "检测已停止" : "检测完成"}：${completed - failed} 个可用，${failed} 个未通过，${rows.length - completed} 个未完成。${failed ? "可勾选需要删除的模型，也可稍后重试。" : ""}`;
  } finally {
    modelCheckRunning = busy = false;
    stop.disabled = true;
    retry.disabled = close.disabled = false;
    updateSelection();
  }
}
