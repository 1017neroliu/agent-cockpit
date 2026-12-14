"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// 在受限 PATH 下模拟 systemd：系统 node 不兼容，但 pi 附带兼容版本。
test("启动器跳过旧版系统 node，并回退到 pi 自带版本", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cockpit-runtime-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const bin = path.join(root, "bin");
  const piBin = path.join(home, ".local/share/pi-node/test/bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(piBin, { recursive: true });
  fs.mkdirSync(path.join(home, ".agent-cockpit/server"), { recursive: true });
  fs.writeFileSync(path.join(home, ".agent-cockpit/server/server.js"), "");
  fs.writeFileSync(path.join(bin, "node"), "#!/bin/bash\nexit 1\n", { mode: 0o755 });
  fs.writeFileSync(path.join(piBin, "node"), '#!/bin/bash\nif [ "$1" = "-e" ]; then exit 0; fi\nprintf "compatible-runtime:%s\\n" "$1"\n', { mode: 0o755 });
  const launcher = path.join(__dirname, "../bin/agent-cockpit");
  const result = spawnSync("/bin/bash", [launcher, "serve"], { env: { ...process.env, HOME: home, PATH: bin }, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /compatible-runtime:.*server\/server.js/);
  fs.unlinkSync(path.join(piBin, "node"));
  const missing = spawnSync("/bin/bash", [launcher, "serve"], { env: { ...process.env, HOME: home, PATH: bin }, encoding: "utf8" });
  assert.equal(missing.status, 1);
  assert.match(missing.stdout, /Node.js 18\+/);
});

test("启动器实际运行时具备模型检测所需内置 API", () => {
  const launcher = fs.readFileSync(path.join(__dirname, "../bin/agent-cockpit"), "utf8");
  const functions = launcher.slice(launcher.indexOf("node_supported()"), launcher.indexOf("\nis_running()"));
  const result = spawnSync("/bin/bash", ["-c", functions + '\nselected_node="$(find_node)"\n[ -n "$selected_node" ] || exit 1\n"$selected_node" -p \'JSON.stringify({version:process.version,hasOwn:typeof Object.hasOwn,fetch:typeof fetch,timeout:typeof AbortSignal.timeout})\''], { env: { ...process.env, PATH: "/usr/bin:/bin" }, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const api = JSON.parse(result.stdout);
  assert.equal(api.hasOwn, "function");
  assert.equal(api.fetch, "function");
  assert.equal(api.timeout, "function");
});
