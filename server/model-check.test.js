"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { buildRequest, checkModel } = require("./model-check");

const config = { baseUrl: "https://example.com/v1", api: "openai-completions", apiKey: "secret" };

test("各协议使用正确的端点、认证和模型覆盖配置", () => {
  const chat = buildRequest(config, "demo");
  assert.equal(chat.url, "https://example.com/v1/chat/completions");
  assert.equal(chat.headers.Authorization, "Bearer secret");
  const anthropic = buildRequest({ ...config, api: "anthropic-messages", authStyle: "bearer" }, "claude");
  assert.equal(anthropic.url, "https://example.com/v1/messages");
  assert.equal(anthropic.headers.Authorization, "Bearer secret");
  const google = buildRequest({ ...config, baseUrl: "https://example.com/v1beta", api: "google-generative-ai" }, "gemini");
  assert.equal(google.url, "https://example.com/v1beta/models/gemini:generateContent");
  assert.equal(google.headers["x-goog-api-key"], "secret");
  assert.throws(() => buildRequest({ ...config, apiKey: "!echo secret" }, "demo"));
});

test("HTTP 200 必须有有效模型结果，认证错误不回传上游密钥", async () => {
  const good = await checkModel(config, "demo", { fetchImpl: async () => Response.json({ choices: [{ message: { content: "OK" } }] }) });
  assert.equal(good.ok, true);
  const invalid = await checkModel(config, "demo", { fetchImpl: async () => Response.json({ hello: "world" }) });
  assert.equal(invalid.ok, false);
  const denied = await checkModel(config, "demo", { fetchImpl: async () => new Response("secret", { status: 401 }) });
  assert.equal(denied.ok, false);
  assert.match(denied.message, /认证失败/);
  assert.ok(!JSON.stringify(denied).includes("secret"));
});

test("Responses 流必须收到完成事件；流内失败与超时不会误报成功", async () => {
  const responseConfig = { ...config, api: "openai-responses" };
  const events = (data) => ({ fetchImpl: async () => new Response(`data: ${JSON.stringify(data)}\n\n`, { headers: { "Content-Type": "text/event-stream" } }) });
  assert.equal((await checkModel(responseConfig, "demo", events({ type: "response.completed", response: { status: "completed", output: [{ type: "message" }] } }))).ok, true);
  assert.equal((await checkModel(responseConfig, "demo", events({ type: "response.failed", response: { status: "failed", error: { message: "secret" } } }))).ok, false);
  assert.equal((await checkModel(responseConfig, "demo", events({ type: "response.created" }))).ok, false);
  const result = await checkModel(config, "demo", { fetchImpl: async () => { throw new DOMException("timeout", "TimeoutError"); } });
  assert.match(result.message, /超时/);
});

test("隔离 HOME 集成：逐模型检测、保留元数据删除、默认保护、Codex 和 Claude 配方", async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "cockpit-model-check-"));
  const upstream = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const { model } = JSON.parse(body);
    res.writeHead(model === "bad" ? 404 : 200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: "OK" } }] }));
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const baseUrl = `http://127.0.0.1:${upstream.address().port}/v1`;
  const piDir = path.join(home, ".pi/agent");
  const codexDir = path.join(home, ".codex");
  const ccDir = path.join(home, ".agent-cockpit");
  await Promise.all([piDir, codexDir, ccDir].map((dir) => fs.mkdir(dir, { recursive: true })));
  await fs.writeFile(path.join(piDir, "models.json"), JSON.stringify({ providers: { demo: { ...config, baseUrl, models: [{ id: "good", contextWindow: 12345 }, { id: "bad" }] } } }));
  await fs.writeFile(path.join(piDir, "settings.json"), JSON.stringify({ defaultProvider: "demo", defaultModel: "good" }));
  await fs.writeFile(path.join(codexDir, "config.toml"), `model = "good"\nmodel_provider = "demo"\n[model_providers.demo]\nname = "Demo"\nbase_url = "${baseUrl}"\nwire_api = "responses"\nenv_key = "COCKPIT_TEST_MISSING_CREDENTIAL_ABC"\nmodels = ["good", "bad"]\n`);
  await fs.writeFile(path.join(codexDir, "auth.json"), JSON.stringify({ OPENAI_API_KEY: "secret" }));
  await fs.writeFile(path.join(ccDir, "claude-providers.json"), JSON.stringify({ providers: { recipe: { baseUrl, model: "bad", apiKey: "secret" } } }));
  // 先取得可用端口，随后交由应用监听。
  const portServer = http.createServer();
  portServer.listen(0, "127.0.0.1");
  await once(portServer, "listening");
  const port = portServer.address().port;
  await new Promise((resolve) => portServer.close(resolve));
  const child = spawn(process.execPath, [path.join(__dirname, "server.js")], { env: { ...process.env, HOME: home, COCKPIT_PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"] });
  t.after(async () => { child.kill(); await once(child, "exit"); upstream.closeAllConnections(); await new Promise((resolve) => upstream.close(resolve)); await fs.rm(home, { recursive: true, force: true }); });
  await Promise.race([once(child.stdout, "data"), once(child, "exit").then(() => { throw new Error("服务启动失败"); })]);
  const request = async (agent, action, models) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/agent/${agent}/${action}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: agent === "claude-code" ? "recipe" : "demo", model: models[0], models }) });
    return { status: response.status, body: await response.json() };
  };
  assert.equal((await request("pi", "model-check", ["good"])).body.ok, true);
  assert.equal((await request("pi", "model-check", ["bad"])).body.status, 404);
  assert.ok((await request("pi", "remove-models", ["good"])).status >= 400);
  assert.equal((await request("pi", "remove-models", ["bad"])).body.ok, true);
  const saved = JSON.parse(await fs.readFile(path.join(piDir, "models.json"), "utf8"));
  assert.deepEqual(saved.providers.demo.models, [{ id: "good", contextWindow: 12345 }]);
  assert.equal(saved.providers.demo.apiKey, "secret");
  assert.ok((await request("pi", "model-check", ["unknown"])).status >= 400);
  const missingCredential = await request("codex", "model-check", ["bad"]);
  assert.match(missingCredential.body.error, /环境变量/);
  assert.equal((await request("codex", "remove-models", ["bad"])).body.ok, true);
  assert.ok((await request("codex", "remove-models", ["good"])).status >= 400);
  assert.equal((await request("claude-code", "remove-models", ["bad"])).body.ok, true);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(ccDir, "claude-providers.json"), "utf8")).providers, {});
  assert.match(await (await fetch(`http://127.0.0.1:${port}/model-check.js`)).text(), /checkProviderModels/);
});
