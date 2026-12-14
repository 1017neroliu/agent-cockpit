# Agent Cockpit

在一个本地 Web 面板里管理 **Claude Code、Pi 和 Codex**。从总览查看当前模型、通知状态和用量，点击卡片进入对应配置。修改前可以预览差异，保存后可以比较历史版本或回滚。

[快速开始](#快速开始) · [界面预览](#界面预览) · [功能指南](#功能指南) · [数据与安全](#数据与安全) · [测试与验收](#测试与验收)

![Agent Cockpit 总览，展示三个 Agent 的模型、通知、Skills 和配置检查结果](docs/screenshots/overview.png)

## 快速开始

支持 Linux 和 macOS，需要 Node.js 18 或更高版本。服务端无运行时 npm 依赖，前端无需构建。启动器会从 `PATH`、Pi 或 nvm 中查找兼容的 Node.js。

在仓库根目录执行以下命令。

```bash
./install.sh
agent-cockpit
```

默认打开 [http://127.0.0.1:8621](http://127.0.0.1:8621)。如果找不到命令，请将 `~/.local/bin` 加入 `PATH`，或直接运行 `~/.local/bin/agent-cockpit`。

| 操作 | 命令 |
|---|---|
| 查看状态 | `agent-cockpit status` |
| 前台运行 | `agent-cockpit serve` |
| 停止或重启 | `agent-cockpit stop` 或 `agent-cockpit restart` |
| 在其他端口启动 | 停止已有进程后运行 `COCKPIT_PORT=9000 agent-cockpit` |
| 升级 | 更新源码后重新运行 `./install.sh`，再重启服务。安装器保留本地配置、历史和加密密钥 |
| 卸载启动器 | `./install.sh --uninstall`，保留 `~/.agent-cockpit/` 下的数据 |

**按需安装的组件**

- 插件操作需要对应 Agent 的 CLI。Codex TOML 校验和 MCP 配置读取依赖 Python 3 与 `toml` 模块。Pi 使用 MCP 需要 `pi-mcp-adapter`。
- 通知发送需要另行安装 `agent-notify`。面板和通知组件共用 `~/.agent-notify/notify.conf`。若要启用事件记录、静默时段和自动模式，在安装两者后运行 `python3 integrations/install-notify.py`。脚本会检查兼容性，备份并更新 `~/.agent-notify/core/notify.sh`。升级通知组件后请重新检查集成状态。

## 界面预览

以下截图均来自隔离环境，使用示例配置和模拟用量。展开可查看各功能的操作界面。

<details>
<summary><strong>用量与进程</strong>　按日期、Agent 或模型查看费用和预算</summary>

![用量面板中的月度预算、估算费用、输入输出和缓存统计](docs/screenshots/usage.png)

</details>

<details>
<summary><strong>Skills 管理</strong>　核对共享目录、同名内容和同步目标</summary>

![Skills 的共享目录统计、完全重复标识、来源筛选和同步目标](docs/screenshots/skills.png)

</details>

<details>
<summary><strong>插件批量操作</strong>　混选三个 Agent，查看支持数量和跳过原因</summary>

![插件批量更新仅支持所选三个条目中的一个，并列出另外两个条目被跳过的原因](docs/screenshots/plugins.png)

</details>

<details>
<summary><strong>导入与导出</strong>　核对文件范围，选择团队模板或加密迁移包</summary>

![配置迁移窗口列出包含和排除项目，默认不包含密钥](docs/screenshots/transfer.png)

</details>

## 功能指南

按 `Ctrl + K` 或 `⌘ + K` 搜索 Skills、插件、Provider、通知项和配置文件。顶栏列出未保存的通知、模型卡片和文件修改，点击可返回对应位置。草稿仅保留在当前标签页，每次保存只提交预览中列出的修改。

### 总览、健康检查与用量

- **静态检查**显示本地配置异常和待处理包。打开「健康检查中心」可查看上次全检时间及明细。默认检查配置语法、CLI 版本和登录状态。Pi 只能确认凭据是否已配置。请求 Provider、启动本地 MCP 握手和发送真实测试通知需要单独勾选。
- **用量与进程**按近 30 天的本地会话日志汇总。可为模型设置每百万 tokens 的输入、输出美元单价，同名模型跨 Agent 共用价格。自定义价格不计缓存，未定价时采用日志金额，两者都缺失时显示未知。估算结果仅供参考，实际费用以服务商账单为准。
- **月度预算**按本地自然月汇总全部 Agent 的已知费用，达到预算时在面板提醒，设为 `0` 关闭。面板不会中断请求。额度预警只覆盖近 24 小时内可解析、未重置且使用率达到 80％ 的 Codex 主额度记录。
- **进程只读**。D、T、Z 状态仅提示可能阻塞、暂停或成为僵尸进程。最近一次日志活动无法证明会话仍在响应。

### 通知

支持本机音效、桌面弹窗、终端 OSC、Bark 和 WLED。可按 Agent 静音，设置任务最短提醒时长和跨午夜静默时段，例如 `22:00-08:00`。自动模式下，在电脑前使用本机音效和桌面弹窗，离开电脑时使用 Bark。终端和 WLED 独立配置。

**离开模式可能将当前对话最后 10 行输出发送到已启用的通道。** 启用前请检查输出内容和接收端。Bark 需要配置有效的 Key。

总览的最近测试来自当前浏览器。「通知记录」可按 Agent、事件、通道和结果筛选集成组件记录的事件，不保存消息正文。重试只向当前启用通道发送新的测试消息。已排队或通道已接受均不代表实际送达。

### 模型与密钥

| Agent | 可管理内容 |
|---|---|
| Claude Code | 默认模型、Provider 配方、`ANTHROPIC_BASE_URL`、API Key 和认证令牌。地址示例为 `https://api.anthropic.com`，不含 `/v1` |
| Pi | 默认 Provider 与模型、`models.json` 中的自定义 Provider、模型列表和密钥 |
| Codex | 默认模型、Provider 配置、密钥来源、`auth.json` 中的 API Key 和 `/model` 配置生成 |

已配置的密钥默认掩码显示，留空保留原值。「密钥与引用」使用 SHA-256 前八位作为引用线索。轮换后请先验证新密钥，再到服务商处撤销旧密钥。Claude Code 和 Pi 的模型变更通常在新会话生效，Codex 需重启。

Provider 行的「检测」会逐个发送真实模型请求，**可能产生费用**。支持 OpenAI Chat Completions、Responses、Anthropic Messages 和 Google Generative AI。每个模型超时 30 秒，可停止或重试。环境变量须对面板进程可见，检测暂不支持 OAuth 和命令解析密钥。

检测失败的模型需手动勾选并确认移除。认证错误、限流和超时可能只是暂时故障。Pi 和 Codex 的默认模型须先切换，已生成的 Codex `/model` 配置需按提示重新生成。移除 Claude Code 配方不会清除已应用到 `settings.json` 的配置。

### Skills、插件与 MCP

Skills 支持模板创建、搜索、来源和状态筛选、启停、批量操作及删除撤销。Pi 列表包含 `~/.agents/skills` 共享目录。共享目录总数包含停用项，启用数按条目计算，跨 Agent 数量按去除首尾空白且忽略大小写的名称去重。

同名 Skills 按相对路径和文件内容计算 SHA-256，标记为完全重复、冲突或待核对，不自动合并或删除。同步只创建目录软链，同名目标会跳过。删除软链只移走链接，移动或停用源目录可能使链接失效。

| 插件来源 | 版本查询 | 批量更新 | 批量卸载 |
|---|---|---|---|
| Pi | 仅 npm 包 | 不支持 | 不支持 |
| Claude Code | 不支持独立查询 | 支持 | 支持 |
| Codex | 不支持独立查询 | 无独立更新命令 | 支持 |

混选时可查看支持数量和跳过原因。批量操作逐条执行，第三方 CLI 产生的文件和缓存变化无法保证回滚。请只安装或更新可信插件。

「插件与扩展 → MCP 服务」仅管理用户级本地 stdio 配置，支持 Pi、Claude Code 和 Codex。远程 HTTP、项目级配置及复杂 TOML 不在可编辑范围内。握手状态来自最近全检。

### 配置文件、版本与迁移

1. 选择白名单内的配置文件。编辑器显示行号、文件元数据及 JSON 校验结果。凭据占位符保持不变即可保留原值。认证文件默认只读，查看明文和解锁编辑需要明确确认，授权有效期为十分钟。
2. 点击「预览并保存」，核对脱敏差异后确认。面板检查文件版本，拒绝覆盖并发修改。写入前备份已有配置，原子替换文件并记录变更审计。
3. 在「版本与审计」比较版本或预览回滚。也可使用「比较并恢复备份」查看 `*.bak-cockpit` 与当前文件的差异。

迁移前选择文件并勾选确认包含与排除清单。**团队模板**默认不含密钥，仅导出模型、协议、主题和通道开关等白名单字段，导入时合并设置。**加密配置包**需显式选择包含密钥，并设置至少 12 个字符的独立口令。使用 scrypt 派生密钥和 AES-256-GCM 加密，导入时替换对应文件。完整文件可能含可执行命令，只导入可信来源。

## 数据与安全

面板只绑定 `127.0.0.1`。不要将服务直接暴露到公网，也不要分享整个 `~/.agent-cockpit/` 目录。滚动备份和删除恢复区可能含有明文凭据。

| `~/.agent-cockpit/` 下的路径 | 内容 |
|---|---|
| `history/snapshots/`、`history.key` | 每个受管文件最多保留 30 份加密快照。请妥善保管本机密钥，丢失后无法解密旧快照 |
| `audit/changes.jsonl` | 配置字段变更审计，保留 180 天 |
| `audit/operations.jsonl` | Skills、插件和扩展操作结果 |
| `notifications/events.jsonl` | 通知事件元数据，保留最近 30 天，最多 5000 条 |
| `pricing.json` | 本机模型单价和月度预算，不随迁移包导出 |

## 测试与验收

```bash
node --test server/*.test.js
```

可选浏览器回归需要独立安装 `playwright-core` 和 Chrome。默认浏览器为 `/usr/bin/google-chrome`，可通过 `COCKPIT_CHROME` 指定路径。

```bash
COCKPIT_PLAYWRIGHT_MODULE=/path/to/playwright-core node server/ui-smoke.cjs
```

测试使用隔离配置、临时 HOME 和模拟上游。更多复现步骤见 [迭代验收与运维说明](docs/iteration-verification.md) 和 [收尾验收清单](docs/finish-verification.md)。

## 许可

[MIT](LICENSE)
