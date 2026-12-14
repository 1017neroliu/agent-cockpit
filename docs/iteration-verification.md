# Agent Cockpit 迭代验收与运维说明

本机入口为 `http://127.0.0.1:8621`。首次打开请强制刷新。桌面可使用 Ctrl＋K 或 ⌘＋K。保存配置前请检查目标 Agent 和差异，主动检测、通知发送和插件安装可能产生外部副作用。

## 第一阶段

| 功能 | 复现路径与预期 |
|---|---|
| 搜索框和描述 | 在 Skills 和插件页输入关键词，检查输入框高度、焦点和筛选结果。清空输入后恢复列表。 |
| 模型表格和跳转 | 切换三家模型子标签，刷新后检查地址栏中的 `agent`。在 1440、1024、768 像素宽下检查操作单行，长名称悬停可看完整内容。 |
| 凭据与默认状态 | 在模型页检查已配置密钥的掩码、新增表单空值和当前默认行的禁用按钮。修改模型后再改回，保存按钮应恢复禁用。 |
| 保存与恢复 | 在临时 HOME 中切换 Pi 默认模型，预览后取消，检查原文件未变化。再确认保存，从配置文件页查看备份、差异和版本。 |
| 计数与布局 | 对照三家 Provider 行数和总览合计。Skills 以去空格、忽略大小写的名称去重，启停按实际条目统计。共享只统计原有来源为共享的条目，不向其他 Agent 虚构加载状态。插件与包包含未安装项，不含本地独立扩展。 |
| 通知 | 在通知页选择自动，再切换工作模式。自动只控制本机声音、桌面弹窗及 Bark，终端与 WLED 保留独立配置。通知设置和模型变更需要确认预览。 |

## 第二阶段

| 功能 | 复现路径与预期 |
|---|---|
| 健康检查 | 总览 → 健康检查中心 → 一键全检。展开项目查看详情。默认不启动 MCP、不向模型发请求、不发通知。勾选后按需执行，每个 Provider 测一个模型。Pi 检查凭据是否配置，不能据此确定凭据有效。跳过或无法确认的项目为黄色。 |
| 比较与回滚 | 修改两次同一配置 → 配置文件 → 版本与审计 → 选择任意两个版本 → 比较 → 回滚到目标版本 → 核对当前文件与目标的差异 → 确认。认证文件沿用原有手动解锁。第一次创建文件没有上一个版本。 |
| 通知事件 | 通知 → 通知记录，筛选 Agent、事件、通道和结果。在测试环境将提示音设为不存在的文件，触发通知，查看失败原因。重试会向当前启用通道发送新的测试消息，不重放原始内容。已排队与通道接受均不证明用户实际收到。 |
| 全局搜索 | Ctrl＋K → 输入 Skill 描述、插件、模型、通知配置项或文件名 → 上下键选择 → 回车定位。索引使用已加载的元数据，不索引密钥或配置文件正文。 |

## 第三阶段

| 功能 | 复现路径与预期 |
|---|---|
| 用量和运行状态 | 总览 → 用量与进程，切换按日、Agent、模型分组。统计近 30 天本地 JSONL，费用优先按自定义单价计算，未配置时采用日志美元估算。日志缺失、截断或格式差异会影响统计，不能用于账单结算。仅有可解析的 Codex 近期额度记录且达到 80％ 时显示预警。Linux 进程状态 D、T、Z 只作疑似异常提示，不终止进程。 |
| Skills 批量操作 | 展开共享目录，检查同名组，选择一条目录型 Skill 和另一家 Agent，执行同步。目标创建软链，同名目标跳过。删除后可以撤销。源目录移动或停用可能让链接失效。同名条目按相对路径及文件内容比较，不自动合并或删除。单文件 Skill 不支持软链同步。 |
| 插件 | 插件与扩展 → 插件管理，选择 Agent 与操作。Pi 支持 npm 包版本查询，Claude Code 使用市场命令安装、更新、卸载，Codex 使用当前 CLI 的安装与卸载。启停通过配置实现，CLI 安装和卸载只做操作预览、主配置备份和结果审计，第三方代码和缓存不保证可回滚。只操作可信包。 |
| MCP | 插件与扩展 → MCP 服务 → 新增 → 选择 Agent → 指定程序和每行一个参数 → 预览保存。编辑重填完整命令，删除位于更多菜单。支持用户级 Pi `~/.pi/agent/mcp.json`、Claude Code `~/.claude.json`、Codex `~/.codex/config.toml`。仅管理本地 stdio 启动配置，复杂 TOML、远程服务和项目级配置存在限制。握手不继承完整服务环境。 |
| 迁移 | 配置文件 → 导入与导出。默认导出只含模型选择、协议等允许项的模板。勾选包含密钥并输入至少 12 个字符的独立口令，得到 scrypt 派生密钥、AES-256-GCM 加密的配置包。目标机器选择文件 → 输入原口令 → 预览还原 → 确认。仅导入可信来源。加密包包含已有的 Pi 设置、模型、认证、MCP，Claude Code 设置与配方，Codex 主配置与认证，以及通知配置。未包含 Claude Code 全局登录数据库、插件实体、Skills 目录、外部环境变量和会话。 |
| 密钥治理 | 模型与密钥 → 密钥与引用。对照相同指纹、记录时间和过期提示。选择轮换，填写新密钥，预览并确认。验证成功后再去服务商处撤销旧密钥。只更新所选字段，不自动生成、撤销或全局替换密钥。时间以现有审计和凭据元数据为准。OAuth 由原 CLI 处理。 |
| 静默与编辑器 | 通知页设置 `22:00-08:00`，保存后真实事件在本地静默时段跳过，测试不受时段限制。配置文件页查看真实路径、修改时间、字节数及权限。编辑错误 JSON 后保存按钮禁用，改正后可预览。 |

## 安全与兼容性

- 程序只绑定本机。面板中的配置提交使用十分钟一次性预览令牌、写前版本检查、私有滚动备份、加密快照、临时文件替换及字段审计。传统写入接口仍兼容原客户端，不能保证原客户端执行交互确认。Skills、插件和撤销使用独立操作流程。
- 快照存放于 `~/.agent-cockpit/history/snapshots`，本机加密密钥为 `~/.agent-cockpit/history.key`。索引复用 `audit/changes.jsonl`，每文件最多 30 份快照。审计仅列出字段和凭据 SHA-256 前八位。配置审计保留 180 天，在下一次配置写入时清理。操作日志为 `audit/operations.jsonl`，页面展示最近 180 天内最多 200 行。旧式 `.bak-cockpit` 与删除恢复区可能包含凭据，切勿分享整个目录。
- `notifications/events.jsonl` 由 Bash 通知核心调用 Python 3 写入，保留最近 30 天、最多 5000 条。事件采集不保存标题、正文、地址或命令输出。原通知组件在离开模式可能发送最近的对话内容，使用前请核对通道。外部通知组件升级后需核对钩子是否仍在。
- `install.sh` 只更新程序，不再删除数据目录。通知脚本集成需要运行 `python3 integrations/install-notify.py`，仅适配已识别的 Bash 核心，自动保留旧脚本。Codex MCP 配置与 TOML 检查使用 Python 的 `toml` 包。

## 变更清单

| 分类 | 文件 |
|---|---|
| 纯样式 | `web/cockpit.css` |
| 现有页面与交互 | `web/index.html`、`web/cockpit.js`、`web/model-check.js` |
| 现有后端与升级 | `server/server.js`、`server/config-editor.js`、`install.sh` |
| 新增界面模块 | `web/workspace.js`、`web/manage.js` |
| 新增后端模块 | `server/history.js`、`server/diagnostics.js`、`server/mcp-config.js`、`server/local-insights.js`、`server/management.js`、`server/transfer.js` |
| 通知集成 | `integrations/events.py`、`integrations/install-notify.py`、`integrations/notify-hooks.sh` |
| 测试 | `server/config-editor.test.js`、`server/history.test.js`、`server/diagnostics.test.js`、`server/manage.test.js`、`server/ui-smoke.cjs` |

## 自测

```bash
node --test server/*.test.js
COCKPIT_PLAYWRIGHT_MODULE=/tmp/agent-cockpit-browser-check/node_modules/playwright-core node server/ui-smoke.cjs
```

浏览器脚本默认使用 `/usr/bin/google-chrome`，可以通过 `COCKPIT_CHROME` 指定其他位置。所有写入回归使用临时 HOME。回退时将部署前备份的 `web`、`server` 和 `notify.sh` 覆盖回原位置，然后重启 `agent-cockpit` 用户服务。不要删除数据目录。
