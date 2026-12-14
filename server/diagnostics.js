'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { atomic } = require('./history');
const { checkModel } = require('./model-check');
function handshake(config, home) {
  return new Promise((resolve) => {
    let buffer = '',
      done = false;
    const proc = spawn(config.command, config.args || [], {
      cwd: home,
      env: { HOME: home, PATH: process.env.PATH, LANG: 'C.UTF-8' },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const timer = setTimeout(() => finish(false), 6000);
    function finish(ok) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      proc.kill();
      resolve(ok);
    }
    proc.on('exit', () => finish(false));
    proc.on('error', () => finish(false));
    proc.stdin.on('error', () => finish(false));
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (data) => {
      buffer += data;
      if (buffer.length > 262144) return finish(false);
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id !== 1) continue;
        if (!msg.result?.protocolVersion || !msg.result?.serverInfo) return finish(false);
        proc.stdin.end(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n', () =>
          finish(true),
        );
      }
    });
    proc.stdin.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'agent-cockpit', version: '1' },
        },
      }) + '\n',
    );
  });
}
function diagnostics({ home, P, configPaths, run, bin, buildState, modelCheckConfig, readJson, servers }) {
  const latest = path.join(home, '.agent-cockpit/health/latest.json');
  async function check(options) {
    const started = process.hrtime.bigint();
    const rows = [],
      state = await buildState();
    const add = (name, status, detail, tip = '') => rows.push({ name, status, detail, tip });
    for (const file of configPaths()) {
      const label = path.relative(home, file);
      try {
        const text = await fs.readFile(file, 'utf8');
        if (file.endsWith('.json')) JSON.parse(text);
        else if (file.endsWith('.toml')) {
          const r = await run('python3', ['-c', 'import toml,sys;toml.load(sys.argv[1])', file]);
          if (!r.ok && (!r.stderr || r.stderr.includes('No module named'))) {
            add(label, 'warn', '缺少 TOML 解析器', '安装 Python toml 后重试。');
            continue;
          }
          if (!r.ok) throw Error();
        } else if (text.split('\n').some((l) => !/^\s*(?:$|[#;]|[\w.-]+=)/.test(l))) throw Error();
        add(label, 'ok', '语法通过');
      } catch (e) {
        if (e.code !== 'ENOENT') add(label, 'bad', '文件不可读或语法错误', '在配置文件页检查格式或恢复备份。');
      }
    }
    for (const [id, a] of Object.entries(state.agents)) {
      const cli = bin(id),
        v = await run(cli, ['--version'], 5000);
      const version = v.stdout.match(/\b\d+\.\d+\.\d+[\w.-]*/)?.[0];
      add(
        a.label + ' CLI',
        v.ok && version ? 'ok' : 'warn',
        version || '未识别版本',
        '请检查安装位置及服务进程的 PATH。',
      );
      let login = false;
      if (id === 'pi') {
        const auth = await readJson(P.piAuth);
        login =
          !!auth?.[a.settings.defaultProvider] ||
          a.providers.some((p) => p.id === a.settings.defaultProvider && p.apiKeySet);
        add(
          'Pi 登录态',
          login ? 'info' : 'warn',
          login ? '默认 Provider 已配置凭据，未验证有效性' : '未发现默认凭据',
          '使用 Pi 的 /login 检查登录状态。',
        );
      } else if (v.ok) {
        const r = await run(cli, id === 'codex' ? ['login', 'status'] : ['auth', 'status', '--json'], 7000);
        if (id === 'codex') login = r.ok && /logged in/i.test(r.stdout + r.stderr);
        else
          try {
            login = JSON.parse(r.stdout).loggedIn === true;
          } catch {}
        add(
          a.label + ' 登录态',
          login ? 'ok' : 'warn',
          login ? 'CLI 报告已登录' : '无法确认登录',
          '请在对应 CLI 检查认证。',
        );
      }
      for (const provider of a.providers) {
        const name = a.label + ' · ' + provider.id;
        const model =
          provider.models?.[0] ||
          provider.model ||
          (id === 'claude-code' || a.settings.modelProvider === provider.id ? a.settings.model : '');
        if (!model || options.providers !== true) {
          add(name, model ? 'info' : 'warn', model ? '未发起联网请求' : '没有可测试的模型', '配置模型并勾选 Provider 检测。');
          continue;
        }
        try {
          const config = await modelCheckConfig(id, provider.id, model);
          const target = new URL(config.baseUrl);
          if (target.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname))
            throw Error();
          const result = await checkModel(config, model, { timeoutMs: 9000 });
          add(
            name,
            result.ok ? 'ok' : 'bad',
            `${result.elapsedMs} ms · ${result.ok ? '请求成功' : result.status ? 'HTTP ' + result.status : '连接失败'}`,
            '请核对服务地址、模型、认证与限流。',
          );
        } catch {
          add(name, 'warn', '无法安全发起检测', '请检查 HTTPS 地址和认证方式。');
        }
      }
    }
    for (const { agent, name, config } of await servers()) {
      const label = `${agent} MCP · ${name}`;
      if (options.mcp !== true || !config.command || config.disabled || config.enabled === false) {
        add(label, 'info', '跳过：未授权启动、已停用或非标准输入输出服务', '仅对可信的本地 stdio 服务执行握手。');
        continue;
      }
      const ok = await handshake(config, home).catch(() => false);
      add(
        label,
        ok ? 'ok' : 'bad',
        ok ? '初始化握手成功' : '未完成握手',
        '检查启动命令与依赖。检查进程只继承最少的环境变量。',
      );
    }
    const report = options.notify === true ? await run('bash', [P.agentNotifyCore, 'test'], 20000) : null;
    for (const [k, label] of Object.entries({
      local_sound: '本机提示音',
      desktop_popup: '桌面弹窗',
      bark: 'Bark',
      terminal: '终端通知',
      wled: 'WLED',
    })) {
      if (state.notify.conf[k] !== 'yes') continue;
      const line = report?.stdout.split('\n').find((l) => l.startsWith(label));
      const status = !report
        ? 'info'
        : !line || /✗|失败/.test(line)
          ? 'bad'
          : /HTTP 200|已发送/.test(line)
            ? 'ok'
            : 'warn';
      add(
        label,
        status,
        !report
          ? '未发送测试'
          : status === 'ok'
            ? '通道已接受请求'
            : status === 'bad'
              ? '发送失败'
              : '无法确认送达',
        '在通知页核对通道设置，并检查接收端。',
      );
    }
    const data = { time: Date.now(), elapsedMs: Number((process.hrtime.bigint() - started) / 1000000n), rows };
    await atomic(latest, JSON.stringify(data));
    return data;
  }
  return { check, latest: () => readJson(latest) };
}
module.exports = { diagnostics, handshake };
