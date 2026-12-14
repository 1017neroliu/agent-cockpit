"use strict";

// 检测只使用服务端读取的配置，不接受浏览器传入密钥或目标地址。
function resolveValue(value) {
	if (!value) return "";
	if (typeof value !== "string") throw new Error("配置值必须是字符串");
	if (value.startsWith("!")) throw new Error("此配置使用命令解析密钥/请求头，暂不支持检测");
	return process.env[value] || value;
}

function buildRequest(config, model) {
	const base = new URL(config.baseUrl);
	if (!["http:", "https:"].includes(base.protocol)) throw new Error("Base URL 仅支持 HTTP/HTTPS");
	const headers = { "Content-Type": "application/json" };
	const key = resolveValue(config.apiKey);
	const root = base.href.replace(/\/$/, "");
	let url, body;
	if (config.api === "anthropic-messages") {
		url = root.replace(/\/v1$/, "") + "/v1/messages";
		headers[config.authStyle === "bearer" ? "Authorization" : "x-api-key"] = config.authStyle === "bearer" ? `Bearer ${key}` : key;
		headers["anthropic-version"] = "2023-06-01";
		body = { model, max_tokens: 32, messages: [{ role: "user", content: "Reply OK." }] };
	} else if (config.api === "google-generative-ai") {
		url = root.replace(/\/v1beta$/, "") + "/v1beta/models/" + encodeURIComponent(model.replace(/^models\//, "")) + ":generateContent";
		if (key) headers["x-goog-api-key"] = key;
		body = { contents: [{ parts: [{ text: "Reply OK." }] }], generationConfig: { maxOutputTokens: 32 } };
	} else if (["openai-completions", "openai-responses", "openai-codex-responses"].includes(config.api)) {
		if (key) headers.Authorization = `Bearer ${key}`;
		if (config.api === "openai-completions") {
			url = root + "/chat/completions";
			const tokenField = config.compat?.maxTokensField || (/(^|\/)(gpt-5|o[134])([-.]|$)/i.test(model) ? "max_completion_tokens" : "max_tokens");
			body = { model, messages: [{ role: "user", content: "Reply OK." }], [tokenField]: 64 };
		} else {
			url = root + "/responses";
			body = { model, instructions: "Reply OK.", input: [{ role: "user", content: [{ type: "input_text", text: "Reply OK." }] }], store: false, stream: true };
		}
	} else throw new Error(`暂不支持检测 API 类型：${config.api || "未配置"}`);
	for (const [name, value] of Object.entries(config.headers || {})) headers[name] = resolveValue(value);
	return { url, headers, body };
}

function validResult(api, data) {
	if (data.error) return false;
	if (api === "anthropic-messages") return data.type === "message" && Array.isArray(data.content) && data.content.length > 0;
	if (api === "google-generative-ai") return Array.isArray(data.candidates) && data.candidates.some((c) => c.content?.parts?.length);
	if (api === "openai-completions") return Array.isArray(data.choices) && data.choices.some((c) => c.message && (c.message.content || c.message.tool_calls || c.finish_reason === "length"));
	return data.status === "completed" && Array.isArray(data.output) && data.output.length > 0;
}

async function checkModel(config, model, { timeoutMs = 30000, fetchImpl = fetch } = {}) {
	const start = Date.now();
	let status, request;
	try { request = buildRequest(config, model); }
	catch (error) {
		const message = /^(暂不支持检测 API 类型|此配置使用命令解析|配置值必须|Base URL 仅支持)/.test(error.message) ? error.message : "配置无效，请检查 Base URL 和认证配置";
		return { ok: false, message, elapsedMs: Date.now() - start };
	}
	try {
		const response = await fetchImpl(request.url, {
			method: "POST", headers: request.headers, body: JSON.stringify(request.body),
			signal: AbortSignal.timeout(timeoutMs), redirect: "error",
		});
		status = response.status;
		// 不向浏览器回传上游响应原文，避免网关在报错中泄露认证信息。
		if (!response.ok) {
			await response.body?.cancel();
			const reason = { 401: "认证失败，请检查密钥", 403: "无访问权限", 404: "模型或接口不存在", 429: "限流或额度不足，稍后重试" }[status] || "上游接口请求失败";
			return { ok: false, status, message: `${reason}（HTTP ${status}）`, elapsedMs: Date.now() - start };
		}
		const reader = response.body.getReader();
		const decoder = new TextDecoder();
		const streaming = (response.headers.get("content-type") || "").includes("text/event-stream");
		let text = "", size = 0, data = null;
		try {
			while (true) {
				const chunk = await reader.read();
				if (chunk.done) break;
				size += chunk.value.length;
				if (size > 2 * 1024 * 1024) throw new Error("检测响应过大");
				text += decoder.decode(chunk.value, { stream: true });
				if (streaming) {
					let end;
					while ((end = text.indexOf("\n")) >= 0) {
						const line = text.slice(0, end).trim();
						text = text.slice(end + 1);
						if (!line.startsWith("data:")) continue;
						const value = line.slice(5).trim();
						if (value === "[DONE]") continue;
						const event = JSON.parse(value);
						if (["response.completed", "response.failed", "response.incomplete", "error"].includes(event.type)) {
							data = event.response || event;
							break;
						}
					}
					if (data) break;
				}
			}
			if (!streaming) data = JSON.parse(text + decoder.decode());
		} finally { await reader.cancel().catch(() => {}); }
		const ok = !!data && !!validResult(config.api, data);
		return { ok, status, message: ok ? "模型调用成功" : "接口已响应，但未获得有效模型结果（可能受限或响应格式不兼容）", elapsedMs: Date.now() - start };
	} catch (error) {
		const timeout = ["TimeoutError", "AbortError"].includes(error.name);
		return { ok: false, ...(status ? { status } : {}), message: timeout ? "检测超时（30 秒），可稍后重试" : "无法完成检测，请检查地址、网络、API 类型和认证配置", elapsedMs: Date.now() - start };
	}
}

module.exports = { checkModel, buildRequest, resolveValue };
