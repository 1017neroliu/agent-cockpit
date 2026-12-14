'use strict';
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { seal, open, hash } = require('./history');
const derive = promisify(crypto.scrypt);
const version = 'cockpit-config-v1';
const safeName = (value) =>
  typeof value === 'string' && /^[\w.\/@:\[\]-]{1,140}$/.test(value) && !/^sk-/i.test(value);
const keep = (object, keys) =>
  Object.fromEntries(keys.filter((key) => safeName(object?.[key])).map((key) => [key, object[key]]));
// 模板只包含模型选择和协议，不导出原始配置、环境变量、地址、命令或请求头。
function template(id, text) {
  if (id === 'codexConfig')
    return Object.fromEntries(
      [...text.split(/^\s*\[/m)[0].matchAll(/^(model|model_provider)\s*=\s*"([\w./@:\[\]-]+)"/gm)]
        .filter((m) => safeName(m[2]))
        .map((m) => [m[1], m[2]]),
    );
  if (id === 'agentNotifyConf')
    return Object.fromEntries(
      [...text.matchAll(/^(local_sound|desktop_popup|terminal|bark|wled|auto_mode)=(yes|no)$/gm)].map((m) => [
        m[1],
        m[2],
      ]),
    );
  const data = JSON.parse(text);
  if (id === 'piSettings') return keep(data, ['defaultProvider', 'defaultModel', 'theme']);
  if (id === 'claudeSettings') return keep(data, ['model']);
  if (['piModels', 'claudeProviders'].includes(id))
    return {
      providers: Object.fromEntries(
        Object.entries(data.providers || {})
          .filter(([k]) => safeName(k))
          .map(([k, v]) => [
            k,
            {
              ...keep(v, ['model', 'authStyle', 'api']),
              ...(Array.isArray(v.models)
                ? { models: v.models.map((m) => keep(m, ['id'])).filter((m) => m.id) }
                : {}),
            },
          ]),
      ),
    };
  return {};
}
function transfer(P, history, validate, tomlSetTop, saveNotifyConf) {
  const names = [
    'piSettings',
    'piModels',
    'claudeSettings',
    'claudeProviders',
    'codexConfig',
    'agentNotifyConf',
  ];
  const encryptedNames = [...names, 'piAuth', 'codexAuth', 'piMcp'];
  async function available() {
    const result = [];
    for (const id of encryptedNames) {
      try {
        await fs.access(P[id]);
        result.push({ id, template: names.includes(id) });
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
      }
    }
    return result;
  }
  async function pack({ secrets, password, selected }) {
    const files = {};
    if (secrets !== undefined && typeof secrets !== 'boolean') throw Error('无效导出选项');
    if (secrets === true && (typeof password !== 'string' || !password || password.length < 12))
      throw Error('加密口令至少需要 12 个字符');
    const allowed = secrets === true ? encryptedNames : names;
    if (
      selected !== undefined &&
      (!Array.isArray(selected) || !selected.length || selected.some((id) => !allowed.includes(id)))
    )
      throw Error('请选择可导出的配置文件');
    for (const id of selected || allowed) {
      const text = await fs.readFile(P[id], 'utf8').catch((e) => {
        if (e.code === 'ENOENT') return null;
        throw e;
      });
      if (text === null) {
        if (selected) throw Error('所选配置文件已不存在');
        continue;
      }
      files[id] = secrets === true ? text : template(id, text);
    }
    if (secrets !== true) return { version, encrypted: false, files };
    const salt = crypto.randomBytes(16),
      key = await derive(password, salt, 32);
    return {
      version,
      encrypted: true,
      salt: salt.toString('base64'),
      data: seal(JSON.stringify(files), key, version).toString('base64'),
    };
  }
  async function restore({ bundle, password }) {
    if (bundle?.version !== version || typeof bundle.encrypted !== 'boolean') throw Error('不支持的配置包');
    let files = bundle.files;
    if (bundle.encrypted) {
      try {
        const key = await derive(password, Buffer.from(bundle.salt, 'base64'), 32);
        files = JSON.parse(open(Buffer.from(bundle.data, 'base64'), key, version));
      } catch {
        throw Error('口令不正确或配置包损坏');
      }
    }
    return history.preview('配置迁移', async () => {
      for (const [id, value] of Object.entries(files)) {
        if (!(bundle.encrypted ? encryptedNames : names).includes(id)) throw Error('配置包包含未知文件');
        const file = P[id];
        let text = value;
        if (!bundle.encrypted) {
          const previous = await fs.readFile(file, 'utf8').catch((e) => {
            if (e.code === 'ENOENT') return '';
            throw e;
          });
          if (id === 'codexConfig') {
            text = previous;
            for (const [key, v] of Object.entries(keep(value, ['model_provider', 'model'])))
              text = tomlSetTop(text, key, v);
          } else if (id === 'agentNotifyConf') {
            const conf = Object.fromEntries(
              Object.entries(value).filter(
                ([k, v]) =>
                  ['local_sound', 'desktop_popup', 'terminal', 'wled', 'bark', 'auto_mode'].includes(k) &&
                  ['yes', 'no'].includes(v),
              ),
            );
            await saveNotifyConf(conf);
            continue;
          } else {
            const safe = template(id, JSON.stringify(value)),
              current = JSON.parse(previous || '{}');
            if (safe.providers) {
              current.providers ||= {};
              for (const [name, provider] of Object.entries(safe.providers)) {
                if (['__proto__', 'constructor', 'prototype'].includes(name))
                  throw Error('无效 Provider 名称');
                const old = current.providers[name] || {};
                if (provider.models)
                  provider.models = provider.models.map((m) => old.models?.find((x) => x.id === m.id) || m);
                current.providers[name] = { ...old, ...provider };
              }
            } else Object.assign(current, safe);
            text = JSON.stringify(current, null, 2) + '\n';
          }
        }
        if (typeof text !== 'string' || Buffer.byteLength(text) > 1048576)
          throw Error('配置文件过大或格式不正确');
        if (file.endsWith('.json')) {
          try {
            JSON.parse(text);
          } catch {
            throw Error('配置包 JSON 无效');
          }
        }
        if (id === 'codexConfig') await validate(text);
        await history.write(file, text);
      }
      return { ok: true };
    });
  }
  async function keys() {
    const refs = [],
      audit = await history.list();
    for (const id of [
      'piModels',
      'piAuth',
      'claudeSettings',
      'claudeProviders',
      'codexAuth',
      'agentNotifyConf',
    ]) {
      const file = P[id],
        text = await fs.readFile(file, 'utf8').catch(() => null);
      if (!text) continue;
      function visit(value, field = '', parent = {}) {
        if (value && typeof value === 'object')
          for (const [name, child] of Object.entries(value))
            visit(child, field ? field + '.' + name : name, value);
        else if (
          typeof value === 'string' &&
          value &&
          /(^|\.)(apiKey|key|ANTHROPIC_AUTH_TOKEN|ANTHROPIC_API_KEY|OPENAI_API_KEY|bark_key|access_token|access)$/i.test(
            field,
          )
        ) {
          const fingerprint = hash(value).slice(0, 8);
          const match = audit.find(
            (r) => r.file === file && r.changes.some((c) => c.field === field && c.after === fingerprint),
          );
          const exp = Number(parent.expires || parent.expires_at);
          refs.push({
            id,
            field,
            file,
            fingerprint,
            time: match?.time || null,
            expires: exp > 0 ? (exp < 1e11 ? exp * 1000 : exp) : null,
          });
        }
      }
      if (id === 'agentNotifyConf') visit(text.match(/^bark_key=([^\n#]+)/m)?.[1]?.trim(), 'bark_key');
      else
        try {
          visit(JSON.parse(text));
        } catch {}
    }
    return refs;
  }
  return { pack, restore, keys, available };
}
module.exports = { transfer, template };
