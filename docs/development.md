# 开发

改代码前先读 [AGENTS](../AGENTS.md) 和目标目录的开发指引。下文命令从仓库根目录运行。安装见[产品说明](../README.zh-CN.md)，用法见[使用手册](guide.md)。

- **第一次运行**　[环境](#环境) · [运行和调试](#运行和调试) · [定位故障](#定位故障)
- **找改动位置**　[代码地图](#代码地图) · [各层职责](#各层职责) · [后端接口](#后端接口) · [页面约定](#页面约定)
- **跟踪一次请求**　[进程与生命周期](#进程与生命周期) · [Queen 与执行节点](#queen-与执行节点) · [需求交付流程](#需求交付流程)
- **排查状态和权限**　[数据布局](#数据布局) · [项目数据](#项目数据) · [信任边界](#信任边界) · [跨平台行为](#跨平台行为)
- **交付改动**　[日常修改流程](#日常修改流程) · [检查命令](#检查命令) · [打包和发布](#打包和发布) · [文档约定](#文档约定)

## 环境

使用 Git、Node.js ≥ 22.19.0 和 npm。按 [锁文件](../package-lock.json) 安装依赖。以下示例在 macOS 或 Linux 上用一个空目录隔离开发数据。

```sh
npm ci
FORMICAND_HOME="$(mktemp -d)"
export FORMICAND_HOME
npm run desktop
```

Windows PowerShell 中，在 `npm ci` 和 `npm run desktop` 之间设置 `$env:FORMICAND_HOME = Join-Path $env:TEMP ([guid]::NewGuid().ToString())`。

开发版和安装版默认共用数据目录和单实例锁。要复用刚才的测试数据，在同一终端沿用该变量。若已另设桌面、工作区、配置或凭据路径，先按[数据布局](#数据布局)核对各项实际指向。测试使用临时目录和本地假模型。

- **macOS** 使用 Apple Silicon、macOS 14+ 和 Xcode Command Line Tools。Windows 原生编译要求见[跨平台行为](#跨平台行为)。
- **文档样本** 使用 Python 3.11 和 [测试依赖](../scripts/document-requirements.txt)。用 `FORMICAND_PYTHON` 指向安装了依赖的解释器。运行时需要的媒体工具见[附件读取](#附件读取)。
- **首次运行浏览器测试** 先执行 `npx playwright install chromium`。环境问题按[项目坑点](pitfalls/README.md)排查。

## 运行和调试

| 要做的事                | 入口                                                                               |
| ----------------------- | ---------------------------------------------------------------------------------- |
| 启动开发版              | `npm run desktop` 构建并启动桌面端                                                 |
| 只改渲染器              | `npm run build:web-assets` 后刷新，或另开终端运行 `npm run watch:web-assets`       |
| 编译后端和 Queen 运行时 | `npm run build:runtime`                                                            |
| 重建桌面与原生辅助程序  | `npm run build`，然后重启受影响的进程                                              |
| 单独管理本机后端        | 构建后运行 `node dist/src/cli/backend.js status`，启动和停止分别用 `start`、`stop` |
| 查看命令行用法          | `node dist/src/cli/server.js --help`、`node dist/agent/cli.js --help`              |

单独构建 Queen 的[原生辅助程序](../scripts/build-agent-host.mjs)用 `npm run build:agent-host`。构建产物在 `dist/`、`build/`、`.tmp/` 和 Web 资源的 `generated/` 目录。修改源码后用 [npm 脚本](../package.json)重新生成。

**macOS 调试。** `npm run desktop:install-dev` 安装 `~/Applications/Formicand Dev.app`，读取当前检出的代码。移动仓库后重新安装。验证屏幕录制和辅助功能时从 Finder 或 `npm run desktop` 启动，避免把授权记到终端。固定开发签名用登录钥匙串中的 `Formicand Local` 或 `FORMICAND_DEV_SIGNING_IDENTITY` 指定的证书，见[开发启动器](../scripts/desktop-dev.mjs)。

**更新源码。** 在有上游的分支运行 `node scripts/update-source.mjs . --check` 查看更新。需要更新并重建桌面端时，在干净工作树运行 `node scripts/update-source.mjs . desktop`。安装包升级走[发布与更新](#打包和发布)。

## 代码地图

按要改的行为找入口，沿链接查看调用方、实现和测试。按目录查模块见[各层职责](#各层职责)，按请求路径查服务见[后端接口](#后端接口)。

### 会话、模型与工具

- **从其他工具导入会话**　[设置里的工具](../web/assets/controllers/session-import.js) → [请求校验](../src/dashboard/session-import-routes.ts) → [项目与会话导入](../src/dashboard/session-import-service.ts) → [Pi 会话写入](../src/runtime/conversation-fork.ts)。[目录匹配](../src/dashboard/session-import-projects.ts)按实际路径匹配最近的已登记项目，遇到 Git 仓库或 worktree 边界停止。[OmniSession 适配器](../src/dashboard/omnisession.ts)只调用本机随包程序。源码调试先运行 `npm run prepare:omnisession`，由[准备脚本](../scripts/prepare-omnisession.mjs)按平台下载、核对 SHA-256 并将程序和许可放入 `dist/src/omnisession-bin/`。桌面和服务器打包自动执行。运行 [导入测试](../test/session-import.test.js) 验证真实三种来源、重启与续聊。

- **消息发出后没进入 Run**　[发送与草稿](../web/assets/controllers/conversation-delivery.js) → [会话路由](../src/dashboard/task-conversation-routes.ts) → [Run 服务](../src/dashboard/run-service.ts) → [运行回归](../test/dashboard-run-service.test.js)。
- **Maestro 读到的指令不对**　[基础提示词](../.pi/prompts/formicand-main.md) → [项目说明](../.pi/runtime/project-instructions.ts) → [会话装配](../.pi/runtime/main-extension.ts) → [真实 Pi 提示词测试](../test/main-system-prompt-pi.test.js)。
- **新增工具或修改可见范围**　[领域工具](../.pi/runtime/tools/) → [工具分组](../.pi/runtime/tools/capabilities.ts) → [按工作保存的选择](../src/runtime/task-tool-selection.ts) → [能力测试](../test/task-capabilities.test.js)。
- **委派、回答或结算**　[协调工具](../.pi/runtime/tools/coordination.ts) → [子代理后端](../src/dashboard/subagent-backend.ts) → [进程结算](../src/runtime/subagent-processes.ts) → [收件箱送达测试](../test/p46-subagent-inbox-delivery.test.js)。
- **会话提问与提案**　[问题卡片](../web/assets/human-question-view.js)和[回答控制器](../web/assets/human-questions.js)负责草稿、逐题回答和连续查看提案。[回答服务](../src/dashboard/human-answer.ts)按请求记录决定。核对[提案顺序](../test/human-questions.test.js)和[切换与焦点](../e2e/human-interactions.spec.js)。
- **换上下文窗口或找回历史**　[交接页](../src/runtime/session-handoff.ts) → [共享换窗逻辑](../src/kit/session/context-windows.ts) → [进度显示](../web/assets/context-window-progress.js) → [换窗回归](../test/context-window-dashboard-pi.test.js)。
- **调整清理或归档时机**　[Maestro 和子角色](../.pi/runtime/session-context.ts)、[Queen](../agent/brain/extension.ts) → [共享预算与批次选择](../src/kit/session/context-budget.ts) · [近期用量与回读](../src/kit/session/context-feedback.ts) → [预算单测](../test/context-budget.test.js) · [Pi 预算回归](../test/context-budget-pi.test.js)。
- **配置或密钥未生效**　[核对启动入口](#数据布局) → [配置解析](../src/runtime/config.ts)和[凭据文件](../src/security/host-credentials.ts) → [数据目录测试](../test/data-home.test.js)。
- **模型选择浮窗**　[工作区输入框](../web/assets/controllers/composer-model.js)与 [Agent 模型栏](../web/assets/controllers/agent-model-field.js)共用[浮窗](../web/assets/controllers/model-popover.js)、[来源与最近记录](../web/assets/controllers/model-sources.js)和[可见模型列表](../web/assets/controllers/model-results.js)。[程序状态](../web/assets/controllers/local-programs.js)按需读取，在 `localProgram.changed` 到达时更新。回归见[输入框](../e2e/p45-model-picker.spec.js)、[Agent 设置](../e2e/agent-model-popover.spec.js)和[缓存与隔离](../test/model-popover.test.js)。
- **设置 → 模型**　[供应商和首次连接](../web/assets/controllers/model-providers.js)负责页面切换、获取模型和全选当前筛选结果。[模型列表](../web/assets/controllers/model-provider-view.js)复用行节点，保留切换筛选前的勾选。[角色与辅助模型](../web/assets/controllers/model-defaults.js)共用模型选择浮窗，[本机程序设置](../web/assets/controllers/model-program-settings.js)通过[程序状态](../web/assets/controllers/local-programs.js)订阅检测结果并保存设置。切换技能和 MCP 继承时，[程序详情](../web/assets/controllers/model-program-view.js)保留原有行，模型选择浮窗等新配置确认登录后再列出模型。验收见[模型设置](../e2e/model-settings.spec.js)、[供应商](../e2e/model-providers.spec.js)和[辅助模型](../e2e/utility-model.spec.js)。
- **模型参数同步**　[供应商列表](../src/kit/model/model-catalog.ts)按客户端、协议、地址、账户和代理复用成功的查询五分钟，手动获取会刷新列表。[本地目录](../src/kit/model/models-dev.ts)按文件变化重读，`PI_OFFLINE=1` 关闭目录联网刷新。两端通过[模型参数](../src/kit/model/model-metadata.ts)逐项补齐数据，[自动输出上限](../src/kit/model/output-limit.ts)也用于设置页。工作区的 `autoLimits`、`autoReasoning` 标记自动字段，`reasoningLevels` 可缩小供应商的可用范围。核对[参数解析与子 Agent](../test/model-metadata.test.js)、[常驻 Maestro](../test/p46-resident-model-config-pi.test.js)和 [Queen 换轮](../test/agent-brain.test.js)。
- **模型单价**　[价格解析](../src/kit/model/model-pricing.ts)把 OpenRouter 格式的 `/models` 中按 token 报价的 `pricing` 换算成与 models.dev `cost` 和 Pi 相同的美元/百万 tokens。输入、输出、缓存读取和缓存写入各自优先用手动价、接口价、同地址同模型的目录价。目录里的多个套餐价格冲突时只取一致项，动态路由和非美元报价不套用目录价。`POST /api/model-settings/models` 的单个模型只保存 `priceOverrides` 中的手填项，传 `null` 清空。`/api/model-settings/levels` 返回自动报价 `prices` 和逐项来源 `priceSources`，设置页读取已保存模型时则返回生效价。[模型声明](../src/kit/model/model-profile.ts)将生效价交给 Pi 估算。核对[保存和恢复](../test/model-settings.test.js)与[参数弹窗](../e2e/model-settings.spec.js)。
- **模型连接和重试**　[模型选择](../web/assets/controllers/composer-model.js) → [启动选择](../src/dashboard/main-launch-choice.ts) → [连接测试](../src/kit/model/connection-test.ts) 或 [请求重试](../src/runtime/main-request-retry.ts) → [跨服务器密钥测试](../test/model-base-url.test.js)。重试从[连接配置](../src/kit/model/connection-profile.ts)计算账户标识，避免后端[启动时加载 Pi 服务商目录](../test/backend-startup-imports.test.js)。
- **Agent 设置与确认**　[目录和编辑器](../web/assets/controllers/agent-settings.js)与[会话确认卡](../web/assets/controllers/agent-proposal-model.js)共用[模型栏](../web/assets/controllers/agent-model-field.js)。[管理工具](../.pi/runtime/tools/agents.ts)经 [Agent 路由](../src/dashboard/agent-routes.ts)列出模型，[提案处理](../src/dashboard/proposal-answer.ts)验证并保存选择。核对[设置](../e2e/agent-program-settings.spec.js)、[确认卡](../e2e/agent-proposal-model.spec.js)和[派活与观测](../e2e/agent-program-activity.spec.js)。
- **本机程序的选择与检测**　[选择编码](../src/local-agents/selection.ts)和[程序设置](../src/local-agents/settings.ts) → [角色解析](../src/runtime/role-models.ts)和[Agent 定义](../src/runtime/agent-definitions.ts) → [选择与继承测试](../test/local-agent-selection.test.js)。检测从[程序状态](../src/local-agents/programs.ts)进入，核对[可执行文件查找](../src/platform/local-program-executable.ts)、[终端登录](../src/platform/local-program-login.ts)、[协议测试](../test/local-program-probes.test.js)和[平台与打包测试](../test/local-program-platform.test.js)。
- **Maestro 使用本机程序**　[会话模型选择](../web/assets/controllers/composer-model.js) → [角色与启动检查](../src/dashboard/run-service.ts) → [Pi 本机供应商](../.pi/runtime/main-local-provider.ts) → [回合进程](../src/local-agents/main-turn.ts)和[本机工具服务](../src/local-agents/main-runner.ts)。[当前分支与工具结果](../src/local-agents/main-context.ts)连接 Pi 和三个本机程序，见[会话回归](../test/maestro-local.test.js)和[界面切换](../e2e/maestro-local.spec.js)。
- **本机程序派活与续接**　[派活校验](../src/runtime/subagent-dispatch.ts) → [进程宿主](../src/runtime/agent-process.ts) → [运行进程](../src/local-agents/runner.ts) → [Claude 流式会话](../src/local-agents/claude/agent.ts)、[Codex 会话](../src/local-agents/codex/agent.ts)或 [Antigravity 会话](../src/local-agents/antigravity/agent.ts) → [事件合并](../src/local-agents/events.ts)和[结算](../src/runtime/subagent-settlement.ts)。工具与权限见[共用工具](../src/runtime/subagent-tools.ts)、[回环 MCP 服务](../src/local-agents/tools.ts)、[暂停与写入检查](../src/local-agents/controls.ts)和[进程回收](../src/platform/local-program-owner.ts)。[派活行](../web/assets/tool-presentation.js)读取[进度](../src/runtime/progress.ts)中的程序和模型。验收见[会话显示](../e2e/tool-lifecycle.spec.js)、[真实派活](../test/local-claude.test.js)、[设置与隔离](../test/local-claude-settings.test.js)、[Claude 续接与接管](../test/local-claude-lifecycle.test.js)。
- **Codex app-server**　[启动与隔离](../src/local-agents/codex/launch.ts) → [双向 JSONL](../src/local-agents/codex/transport.ts) → [会话权限与 MCP](../src/local-agents/codex/config.ts) → [轮次、指导与中断](../src/local-agents/codex/turn.ts)。工具请求走[审批检查](../src/local-agents/codex/approvals.ts)，通知走[事件转换](../src/local-agents/codex/messages.ts)。另见 [Git 工作副本与署名](../src/local-agents/git.ts)、[错误与额度](../src/local-agents/codex/errors.ts)、[派活测试](../test/local-codex.test.js)、[配置重载、信任与登录隔离](../test/local-codex-config.test.js)和[续接、接管与失败恢复](../test/local-codex-lifecycle.test.js)。
- **Antigravity ACP**　[隔离目录与登录](../src/local-agents/antigravity/profile.ts) → [协议收发](../src/local-agents/antigravity/protocol.ts) → [会话与模型配置](../src/local-agents/antigravity/session.ts) → [轮次与指导](../src/local-agents/antigravity/turn.ts)。[工具映射](../src/local-agents/antigravity/tool-calls.ts)统一原生工具名和参数。[钩子进程](../src/local-agents/antigravity/hook-client.ts)通过[回环接口](../src/local-agents/antigravity/hook.ts)与 ACP 共用[权限判断](../src/local-agents/antigravity/permissions.ts)和[写入检查](../src/local-agents/guard.ts)。[消息与用量](../src/local-agents/antigravity/messages.ts)、[失败与额度](../src/local-agents/antigravity/errors.ts)和[后台任务](../src/local-agents/antigravity/background.ts)结合[原生记录](../src/local-agents/antigravity/native.ts)判断结果。Codex 和 Antigravity 共用 [JSONL 分帧](../src/local-agents/provider-line-reader.ts)和 Git 署名处理。验收见[派活](../test/local-antigravity.test.js)、[钩子与拒绝恢复](../test/local-antigravity-permissions.test.js)、[命令目录、只读工具、联网与暂停](../test/local-antigravity-tools.test.js)、[流式警告、会话读取和额度](../test/local-antigravity-resilience.test.js)、[隔离与并发](../test/local-antigravity-config.test.js)、[收尾与失败](../test/local-antigravity-outcomes.test.js)和[返工与接管](../test/local-antigravity-lifecycle.test.js)。
- **模型请求报错**　[错误分类](../web/assets/request-error.js)根据服务商错误码和流式错误消息区分消费上限与请求限流 → [工作区错误卡](../web/assets/controllers/conversation-failure.js)和 [Queen 错误卡](../web/assets/controllers/personal-agent-view.js) → [原请求重试回归](../e2e/request-recovery.spec.js)。
- **OpenAI 工具调用**　[模型服务](../src/kit/model/model-provider.ts)按[接口兼容规则](../src/kit/model/openai-tools.ts)将 OpenAI 官方标准地址上 GPT-5.4 起带工具的 Chat 请求交给 Responses，保留推理档位。两种接口均去掉 `browser_handoff` 参数最外层的 `anyOf`，[本地校验](../src/kit/browser/handoff-schema.ts)保留每种操作的必填参数。回归见[工具协议](../test/browser-handoff-wire-schema.test.js)和[跨协议重试](../test/main-request-retry.test.js)。
- **联网搜索**　[设置页](../web/assets/controllers/web-search-settings.js) → [设置服务](../src/dashboard/web-search-settings.ts) → [工作区配置](../src/runtime/web-search-config.ts)（已保存密钥优先，环境密钥备用，指定服务名单只固定各家开关）或 [Queen 配置](../agent/search.ts) → [网页与图片搜索参数](../src/kit/web/search-input.ts) → [服务选择与结果合并](../src/kit/web/web-tools.ts) → [DeepSeek 等 REST 接口](../src/kit/web/rest-search-providers.ts)。验证见[设置回归](../test/web-search-settings.test.js)、[搜索服务测试](../test/web-search-services.test.js)和 [Pi 会话测试](../test/web-search-pi.test.js)。
- **MCP 配置与授权**　[路由](../src/dashboard/mcp-routes.ts) → [服务](../src/dashboard/mcp-service.ts)和[授权回答](../src/dashboard/mcp-answer.ts) → [配置读写](../src/runtime/mcp-config.ts) → [密钥测试](../test/mcp-secrets.test.js)。
- **文件搜索结果不一致**　[Maestro](../.pi/runtime/tools/file-search.ts) 和 [Queen](../agent/brain/file-search.ts) 共用[磁盘搜索](../src/kit/search/file-search.mjs)。另查[项目索引](../src/runtime/indexed-file-search.ts)和 [Pi 搜索回归](../test/file-search-pi.test.js)。

### 项目、交付与文件

- **项目目录或台账归属**　[项目清单](../src/workspace/project-catalog.ts) → [目录绑定](../src/workspace/project-bindings.ts) → [项目数据服务](../src/workspace/project-data-service.ts) → [绑定测试](../test/project-bindings.test.js)。
- **试改、审查和合入**　[台账工具](../.pi/runtime/tools/project-ledger.ts)和[开发工具](../.pi/runtime/tools/project-development.ts) → [开发路由](../src/dashboard/project-development-routes.ts) → [Direct 工作树](../src/dashboard/direct-workspace-service.ts)或[正式开发](../src/dashboard/project-development-service.ts) → [交付回归](../test/project-development-streamline.test.js)。
- **上传、引用与看图**　[附件卡片](../web/assets/ui/attachment-cards.js) → [输入存储](../src/workspace/input-store.ts) → [附件读取器](../src/kit/attachments/reader.ts)或[看图工具](../src/tools/read-image.ts) → [附件回归](../test/builtin-attachments.test.js)。
- **项目文件和交付物预览**　[文件中心](../web/assets/controllers/artifact-catalog.js) → [只读面板](../web/assets/controllers/artifact-controller.js) → [文件路由](../src/dashboard/task-file-routes.ts) → [预览服务](../src/workspace/file-preview.ts) → [阅读器用例](../e2e/file-reader.spec.js)。
- **交互原型**　[设计方法](../.pi/skills/prototype-design/SKILL.md) → [设计工具](../.pi/runtime/tools/design.ts) → [批次执行](../src/workspace/design.ts) → [设计文件](../src/workspace/design-store.ts) → [编辑器](../src/workspace/design-editor.ts) → [布局编译](../src/workspace/design-layout.ts) → [自动布局与越界检查](../src/workspace/prototype-layout.ts) → [OpenPencil 场景图](../src/kit/prototype/scene.ts) → [图层绘制](../web/assets/prototype/scene-view.js)与[交互](../web/assets/prototype/interactions.js) → [画布](../web/assets/prototype/space.js)、[图层检查器](../web/assets/prototype/inspector.js)与[批量评论](../web/assets/prototype/comments.js)。[批次测试](../test/design-execute.test.js)、[试用测试](../test/design-play.test.js)、[Pi 会话](../test/design-execute-pi.test.js)和[画布验收](../e2e/design-execute.spec.js)覆盖局部修改、回滚、点击与保存。[生成预览](../web/assets/prototype/streams.js)与设计工具共用[评论范围](../src/kit/prototype/review.js)，[流式测试](../e2e/prototype-stream.spec.js)覆盖增量显示、停止和失败。[文件测试](../test/prototype.test.js)覆盖文件身份和坐标，[连续保存与中断测试](../test/design-file.test.js)覆盖重开、撤销和素材响应，[Pi 测试](../test/prototype-pi.test.js)与[浏览器测试](../e2e/prototype.spec.js)覆盖工具发现和批量反馈。
- **编辑设计稿与反馈**　[图层编辑器](../web/assets/prototype/layer-editor.js) → [编辑路由](../src/dashboard/design-canvas-routes.ts) → [编辑命令](../src/workspace/design-canvas.ts) → [撤销和重做](../src/workspace/design-undo.ts)。[画布反馈](../web/assets/prototype/comments.js)通过[会话发送控制器](../web/assets/controllers/conversation-delivery.js)交给 Maestro。
- **设计稿校验**　[文件读取器](../src/kit/prototype/scene.ts)先校验文档和画板，再按[图层定义](../src/kit/prototype/schema.ts)逐层检查。Web 构建用 [TypeBox 生成静态校验函数](../scripts/prototype-validator.mjs)，由[对照测试](../test/prototype-validator.test.js)核对它与[本地校验函数](../src/kit/prototype/check-layer.ts)的结果。动态图层在面板退场完成后暂停绘制，重新显示时继续使用原时间轴。
- **存储空间**　[设置页](../web/assets/controllers/storage-settings.js) → [路由](../src/dashboard/storage-space-routes.ts) → [统计与清理服务](../src/dashboard/storage-space.ts) → [清理范围和代码副本检查](../src/workspace/task-scratch.ts) → [清理测试](../test/storage-space.test.js)。扫描和删除在[独立进程](../src/workspace/disk-usage-process.ts)中运行。
- **更换数据位置**　[设置页](../web/assets/controllers/storage-settings.js) → [位置检查](../desktop/data-place.cjs) → [移动窗口](../desktop/data-move-window.cjs) → [分步移动与续做](../desktop/data-move.cjs) → [复制与核对](../src/workspace/folder-copy.ts) → [移动测试](../test/data-move.test.js)和[桌面用例](../e2e/data-move-desktop.spec.js)。

### Queen 与多台电脑

- **配对或重连**　[配对页](../web/assets/controllers/personal-agent-pairing.js) → [桌面连接](../desktop/personal-agent.cjs)或[服务器版连接](../src/server-edition/queen-link.ts) → [共用设备连接](../src/kit/link/paired-device.ts) → [配对测试](../test/agent-pairing.test.js)。
- **切换电脑**　[电脑标签](../web/assets/controllers/computer-tabs.js) → [电脑列表](../web/assets/controllers/computers.js) → [桌面宿主](../desktop/personal-agent.cjs) → [电脑直连](../src/kit/link/computers.ts)。新电脑返回目录后，[项目列表](../web/assets/controllers/project-controller.js)整体入场。见[直连测试](../test/computer-window.test.js)和[切换用例](../e2e/computers.spec.js)。
- **工作侧栏**　宽屏展开时，[项目列表](../web/assets/styles/work/computers.css)与会话区共用底色。多台电脑时，选中的标签接在列表上方。列表顶边决定[调宽](../web/assets/sidebar-layout.js)的可拖动范围和[收放动画](../web/assets/controllers/sidebar-fold.js)的转角位置。
- **让 Queen 在后台工作**　[工作工具](../agent/brain/work-tools.ts) → [独立执行与回报](../agent/work-sessions.ts) → [工作侧栏](../web/assets/controllers/queen-work.js)与[本机草稿](../web/assets/controllers/queen-work-drafts.js) → [后台工作回归](../test/agent-work.test.js)、[Queen 界面用例](../e2e/personal-agent.spec.js)和[双桌面答复与恢复用例](../e2e/queen-node-desktop.spec.js)。
- **Queen 主助手**　[角色指令](../agent/brain/reply.ts)区分直接处理、后台工作与多节点派活，明确个人记忆的使用和更新规则。[扩展](../agent/brain/extension.ts)只给主助手注册[个人记忆](../agent/brain/memory.ts)和节点工具。个人记忆跨对话共享，`project` 是记忆类型。索引随进程首次装配提示词时读取，换窗时重新读取，运行中可用 `memory` 的 `list` 查询最新条目。
- **让 Queen 派活**　[派活工具](../agent/brain/node-tools.ts) → [派活记录](../agent/node-jobs.ts) → [目标节点](../src/dashboard/node-jobs.ts) → [节点任务测试](../test/node-jobs.test.js)和 [Queen 侧栏用例](../e2e/queen-side.spec.js)。
- **分话题聊天**　[按通道分组的对话列表](../web/assets/controllers/queen-conversations.js)与[切换用例](../e2e/personal-agent.spec.js) → [客户端路由](../web/assets/controllers/personal-agent-client.js) → [会话目录](../agent/conversations.ts) → [消息队列](../agent/brain/inbox.ts) → [Pi 会话恢复](../agent/brain/session-binding.ts) → [并发与恢复回归](../test/agent-conversations.test.js)。声明 `conversation-channels` 的 Queen 在会话列表和事件中按当前绑定给出 `channel`。只声明 `channels` 的旧版通过 `GET /channels` 的 `conversation` 与会话 ID 匹配。
- **对话和交互回复**　[发送区](../web/assets/controllers/personal-agent-composer.js) → [服务接口](../agent/service-routes.ts) → [大脑](../agent/brain/brain.ts) → [消息视图](../web/assets/controllers/personal-agent-view.js) → [跨端对话用例](../e2e/personal-agent.spec.js)。
- **Queen 设置布局**　[设置页](../web/assets/controllers/personal-agent-settings.js)将头像、标题、主机信息和标签栏放在[详情滚动区](../web/assets/styles/personal-agent.css)外。主机旁的圆点复用[侧栏](../web/assets/controllers/personal-agent-view.js)的连接状态，按配对指纹更新。切换标签时从顶部显示新内容，见[滚动和开关对齐用例](../e2e/personal-agent.spec.js)与[桌面断线用例](../e2e/queen-node-desktop.spec.js)。
- **Queen 的技能和 MCP**　[配对设置页](../web/assets/controllers/queen-extensions.js)复用[技能](../web/assets/controllers/skill-settings.js)和 [MCP](../web/assets/controllers/mcp-settings.js) 编辑器。首次读取时保留标题和操作区，慢请求的读取提示与空列表提示共用居中布局。配对桌面通过 [Queen 接口](../agent/service-routes.ts)访问 `/skills` 和 `/mcp`，与[对话审批](../agent/proposals.ts)共用写入队列、[技能预览和安装](../agent/skill-settings.ts)、[服务配置](../agent/mcp-settings.ts)。[连接测试](../agent/mcp-probe.ts)在 Queen 主机执行。回归见[配对及运行时测试](../test/queen-extension-settings.test.js)和[桌面页面用例](../e2e/personal-agent.spec.js)。
- **命令和配对窗口**　[Queen 命令表](../agent/commands/usage.ts)与[配对窗口](../agent/window/)共用[服务设置](../agent/settings.ts)。窗口资源由[构建脚本](../scripts/agent-window-assets.mjs)装配，见[窗口用例](../e2e/queen-window.spec.js)。

### 桌面、网页与窗口操作

- **消息提示音**　[工作区任务](../web/assets/controllers/task-notifications.js)和[项目克隆](../web/assets/controllers/project-clones.js)收到[桌面通知回执](../desktop/notifications.cjs)后播放。[Queen 事件流](../agent/service-events.ts)用 `topic-notices` 能力向其他话题发送仅含话题 ID 和类型的实时提醒。[Queen 提醒规则](../web/assets/controllers/queen-notifications.js)和工作区共用[播放器与去重](../web/assets/controllers/notification-sounds.js)、[本机偏好](../web/assets/controllers/preferences.js)及 `web/assets/sounds/`。见[事件测试](../test/notification-sounds.test.js)、[浏览器验收](../e2e/notification-sounds.spec.js)和[桌面验收](../e2e/queen-node-desktop.spec.js)。
- **发送时的布局**　[发送控制器](../web/assets/controllers/conversation-delivery.js)保留草稿到请求确认。[输入框和附件栏](../web/assets/styles/base/activity-timeline.css)在消息气泡或队列项出现时一起收起，发送失败时恢复。见[补充消息与排队](../e2e/composer-visibility.spec.js)和[失败重试](../e2e/message-send-isolation.spec.js)。
- **会话切换**　[项目列表](../web/assets/controllers/project-controller.js)在鼠标停留或按下主键时预读一个目标。点击接管同版本、同分页的请求，运行中会话只共用在途预读。[会话目录](../web/assets/controllers/session-catalog.js)在首帧恢复[近期会话](../web/assets/controllers/recent-conversations.js)的历史和阅读位置，再向后端核对[分页版本](../web/assets/controllers/conversation-pages.js)。连续的纯目录更新可以沿用历史，版本跳变、换 Run 和内容改写需要重新读取。实时流从已保存的事件位置接续，确认操作等待后端返回最新请求。断线时保留当前阅读窗口，切换后端时清空内存并丢弃晚到的结果。见[切换与分页回归](../e2e/conversation-history-pages.spec.js)。
- **重启后恢复会话**　[渲染器](../web/assets/controllers/conversation-snapshots.js)取得已授权的本机目录后，并行读取最近一页和后端详情。任务身份和版本匹配时先显示本地记录，后端响应优先。可信主窗口通过 `formicand:conversation-cache` 访问[宿主缓存](../desktop/conversation-cache.cjs)，按数据目录、后端和客户端会话标识隔离，端口变化不影响命中。远端电脑的会话、未发送内容和待确认操作不写入。最多 12 个会话，单条 2 MiB，合计 16 MiB，7 天未访问的条目会被淘汰。授权失效或签发新会话时清理，也纳入[本机缓存清理](../desktop/preview-route.cjs)。见[重启回归](../e2e/conversation-cache-desktop.spec.js)。
- **渲染和滚动**　[会话视图](../web/assets/controllers/conversation-view.js)按[消息轮次](../web/assets/controllers/conversation-rounds.js)组织内容，只给追加轮次中的消息播放[入场动画](../e2e/interaction-motion.spec.js)。历史页移除最早几轮时，[增量渲染](../web/assets/controllers/conversation-parts.js)先对齐保留的轮次，复用已有节点。折叠的[代码块](../web/assets/ui/code-blocks.js)保留全文供复制，首次渲染只为可见行和模糊边缘生成[高亮节点](../web/assets/ui/highlight.js)。展开时补齐余下部分，跨行注释保留原有分词上下文。另见[虚拟滚动](../web/assets/controllers/conversation-viewport.js)、[流式更新](../web/assets/controllers/conversation-stream-view.js)和[会话视图测试](../test/conversation-view.test.js)。
- **文件引用**　[Markdown 解析](../web/assets/markdown.js)和[会话文件列表](../web/assets/controllers/session-files.js)共用[文件引用解析](../web/assets/rich-blocks.js)。链接目标和反引号中的文件名按[文件图标登记表](../web/assets/ui/file-icons.js)识别扩展名和特殊文件名。行内代码里的 `console.log`、`process.env` 等表达式保留原样。[回复样式](../web/assets/styles/reply.css)区分行内标签、带说明的列表和独立文件卡片。行内路径与标点一起换行，省略的目录不占用正文宽度。见[类型覆盖](../test/rich-blocks.test.js)、[解析测试](../test/markdown.test.js)、[行内排版](../e2e/p45-polish-basics.spec.js)和[文件定位用例](../e2e/markdown-links.spec.js)。
- **回复中的图片和文件**　[图片与附件卡片](../web/assets/ui/attachment-cards.js)只加载已登记的文件。Maestro 查[当前任务的产出物](../web/assets/artifacts.js)，[Queen 对话](../web/assets/controllers/personal-agent-view.js)按轮次匹配[产出清单](../agent/outputs.ts)，清单到达时更新对应回复。见[图片与链接用例](../e2e/markdown-links.spec.js)和[配对与历史回放用例](../e2e/personal-agent.spec.js)。
- **工具详情**　[事件摘要](../src/runtime/tool-event-summary.ts)与 [Queen 的工具记录](../agent/brain/tool-activity.ts)共用[标题统计](../src/kit/tool-display-summary.ts)，在压缩前计数。桌面会话和 Chrome 侧栏共用[工具状态文案](../scripts/browser-handoff/extension/tool-labels.js)，可为单个工具指定运行提示，完成后仍按原类别汇总。[文本处理](../src/kit/tool-text.js)供摘要和界面共同识别文件续读提示、分文件改动、列表上限和笔记标题。Maestro、子助手只读会话和 Queen 共用[工具行](../web/assets/controllers/conversation-activity-view.js)、[命令和文件](../web/assets/tool-content.js)、[搜索与网页](../web/assets/tool-search.js)、[团队和派活](../web/assets/tool-collaboration.js)、[项目与设置](../web/assets/tool-records.js)、[原型回执](../web/assets/tool-prototype.js)、[电脑和浏览器](../web/assets/tool-control.js)、[图片说明](../web/assets/tool-pictures.js)、[按需加载图片](../web/assets/controllers/tool-images.js)、[详情视图](../web/assets/ui/tool-details.js)和[展开与原始记录切换](../web/assets/controllers/tool-detail-controls.js)。超长代码、终端输出、文件列表和可分段的文章复用[文件阅读器](../web/assets/controllers/preview-lines.js)按滚动位置绘制。[原型截图](../src/workspace/prototype-snapshot.ts)随图返回画板和选区名称，检查结果按回执展示。回归见[执行记录验收](../e2e/execution-display.spec.js)、[子助手会话](../e2e/subagent-conversation.spec.js)和 [Queen 工作](../e2e/queen-side.spec.js)。
- **文件预览缓存**　[文件缓存](../web/assets/controllers/file-cache.js)按窗口限制可回收的预览数据（64 MiB、256 项），按最近使用顺序淘汰。各连接独立管理键和在途读取，最后一个订阅者取消时中止共享读取。[媒体地址](../web/assets/controllers/managed-media.js)在查看器使用时保留。[工作区](../web/assets/controllers/artifact-controller.js)按上传副本 ID 或带摘要的产物地址复用文档页，项目文件和本机引用重新读取。[Queen 客户端](../web/assets/controllers/personal-agent-client.js)按会话核对可变文件，按工作与文件 ID 复用交付版本，配对改变时清空。见[缓存回归](../test/file-cache.test.js)。
- **桌面预览副本**　[桌面路由](../desktop/preview-route.cjs)仅处理带窗口凭据的文件读取。[预览版本](../src/kit/attachments/preview-version.ts)在来源核对访问权后按文件内容、请求参数和预览格式版本生成。产物、已发送副本（`sent=1`）、Queen 已登记的工作目录产出和交付文件通过 `x-formicand-file-version` 允许复用。宿主用 `fileVersion` 复核，收到版本相同的 304 才使用本地正文。缺少标记的响应、原件引用和显式下载不写盘。变更解析语义时更新格式版本。
- **分段播放**　[桌面播放器路由](../desktop/media-playback.cjs)接受带窗口凭据和 `x-formicand-playback: 1` 的音视频原件请求。用首字节核对访问权、总长和版本后，返回单文件临时地址。项目文件使用文件标识、大小和时间戳生成的临时版本，只在当前播放期间复用。其他来源使用内容摘要。临时地址在关闭时由[查看器](../web/assets/controllers/media-playback.js)撤销。按 256 KiB 对齐读取，每个会话保留最近 8 块。来源确认可复用的远端分块最多占磁盘预算的四分之一。来源不支持分段或缺少可靠版本时回退到完整文件。[上传和 Queen 分段响应](../src/kit/attachments/media-range.ts)每次重新打开授权路径，按文件身份和时间戳复用已读字节，进程内最多 48 MiB、16 项，每项保留 30 秒。
- **PDF 翻页**　[预览请求](../web/assets/controllers/preview-requests.js)在固定版本页面停留 400 毫秒后预取下一页，切换或关闭时取消。来源端[按摘要和页号合并解析](../src/kit/attachments/pdf-page.ts)，在 60 秒内复用最近的成功结果，最多 12 页、24 MiB。按路径读取时，[解析线程](../src/kit/attachments/pdf-page-worker.ts)核对实际字节摘要。
- **缓存清理**　[本机缓存目录](../desktop/preview-store.cjs)按数据配置隔离，位于系统用户缓存目录，按最近访问时间淘汰。单条最多 64 MiB，合计最多 1 GiB 或 8192 项，超过容量清到 80%，30 天未用清理。当前窗口使用 `GET /desktop/file-cache` 查询本机字节数，`DELETE` 清除，解除配对清理远端副本。见[磁盘缓存测试](../test/desktop-file-cache.test.js)和[桌面重启验收](../e2e/electron-drafts-files-desktop.spec.js)。
- **保持阅读位置**　[左侧栏](../web/assets/controllers/sidebar-fold.js)和[文件预览](../web/assets/controllers/reader-tools.js)改变正文宽度前，用[会话布局](../web/assets/controllers/conversation-layout.js)记录当前行或跟随底部的状态。单栏会话在按下时按目标宽度排版并恢复位置。多栏会话按侧栏收放前后的可用宽度计算分隔线位置，内容区随侧栏边缘伸缩，反向时沿原路径返回。拖动或开合期间按实测高度保留远处的回复，结束时按最终宽度恢复排版并校准阅读位置。文件预览随动画的实际结束或取消释放布局。见[侧栏开合](../e2e/sidebar-fold.spec.js)和[流式跟随](../e2e/p45-stream-scroll.spec.js)。
- **子助手执行详情**　[侧栏](../web/assets/controllers/project-controller.js)和[派活行](../web/assets/controllers/conversation-activity-view.js) → [只读会话](../web/assets/controllers/subagent-conversation.js) → [消息与状态](../web/assets/controllers/subagent-view.js)。复用主会话的活动视图和工具详情。消息按游标逐页显示，长轮次在一组并行工具结束后分段。验收见[派活、续接与分页](../test/subagent-conversation.test.js)、[切换与未读](../e2e/agent-program-activity.spec.js)和[窄屏与历史回读](../e2e/subagent-conversation.spec.js)。
- **启动或复用后端**　[启动日志](#定位故障) → [桌面连接](../desktop/backend.cjs) → [实例身份](../src/dashboard/backend-instance.ts) → [后端连接测试](../test/desktop-backend.test.js)。
- **启动画面**　[连接与重试](../desktop/startup-feedback.cjs) → [信号接力](../desktop/startup-relay.cjs) → [界面初始化](../web/app.js) → [桌面启动验收](../e2e/startup-desktop.spec.js)。Ecosia 和 Yuna 的新窗口在首次连接时立即显示动画。已有页面重连或其他主题首次连接时，等待超过 1.5 秒才显示。失败后重试立即显示。各主题连接超过 1.5 秒都记录 `slow_start`。启动窗口禁用脚本，连接失败或系统开启减少动态效果时显示静态图。启动视图从首帧起用不透明的主题底色覆盖工作区。主窗口发出 `formicand:renderer-ready` 后，图案和文字在该底色上淡出，宿主移除整个视图后显示工作区。初始化失败时，`formicand:renderer-unavailable` 让用户看到页面上的错误和重试入口。只有就绪信号可以确认 Windows 更新成功。
- **系统窗口与 IPC**　[窗口策略](../desktop/window-policy.cjs) → [主进程](../desktop/main.cjs) → [预加载桥](../desktop/preload.cjs) → [桌面边界测试](../test/desktop-boundary.test.js)。
- **桌面导航**　主窗口、启动提示和数据迁移窗口都通过 [loadWindowPage](../desktop/renderer-connection.cjs) 加载页面。加载成功后只保留当前地址，避免回退到旧端口或过期的启动步骤。[窗口命令](../desktop/window-commands.cjs)拦截网页刷新和浏览器导航，主窗口通过单向通知 `formicand:conversation-history` 将方向（`-1` 或 `1`）交给[会话历史](../web/assets/controllers/conversation-history.js)。保留系统编辑、缩放和窗口命令，开发版才开放开发者工具。回归覆盖[后端重连](../e2e/electron-backend-restarted-desktop.spec.js)、[侧键和键盘](../e2e/p45-titlebar-desktop.spec.js)及[原生命令](../test/desktop-window-commands.test.js)。
- **隔离浏览器**　[Pi 工具](../.pi/runtime/tools/browser-use.ts) → [输入协议](../src/kit/browser/browser-contracts.ts) → [浏览器会话](../src/kit/browser/browser-use.ts) → [浏览器测试](../test/browser-use.test.js)。
- **Chrome 扩展侧栏**　[侧栏](../scripts/browser-handoff/extension/sidebar.js) → [自动连接本机](../scripts/browser-handoff/extension/sidebar-worker.js) → [桌面转发](../desktop/browser-sidebar.cjs) → [后端归属](../src/dashboard/browser-sidebar.ts) → [网页引用](../src/runtime/browser-pages.ts)。侧栏按标签页保存选择，与桌面端共享 Task。`detail` 用 `cursor` 中的 Run 和下一条位置接续[运行输出](../src/runtime/runtime-output.ts)，只传正文增量与阶段，跨消息边界回读快照。[侧栏正文](../scripts/browser-handoff/extension/sidebar-messages.js)统一处理流式和定稿 Markdown。定稿后按编号预览摘录、定位原文，在回复下方按编号列出全部引用。回归见[侧栏会话](../test/browser-sidebar.test.js)、[引用交互](../e2e/browser-sidebar.spec.js)和[扩展实测](../test/browser-sidebar-native.test.js)。
- **侧栏网页与进度**　[采集与定位](../scripts/browser-handoff/extension/sidebar-pages.js)共用可读正文边界。`pagePart` 上传长页分块，`send` 按顺序提交各块的哈希。[会话快照](../src/runtime/browser-snapshots.ts)放在 Task 的 `sessions/main/browser-pages/` 下，按段编号。[网页工具](../.pi/runtime/tools/workspace.ts) `read_browser_page` 通过 `id`、`start`、`limit` 和可选的 `query` 读取，返回 `nextStart` 时可续读。见[长页回归](../test/browser-sidebar-pages.test.js)。[进度行](../scripts/browser-handoff/extension/sidebar-progress.js)与桌面端共用[动作名称和分类](../scripts/browser-handoff/extension/tool-labels.js)及[思考动效](../scripts/browser-handoff/extension/thinking-motion.js)，侧栏只接收动作名称、计数和状态。[消息渲染器](../scripts/browser-handoff/extension/sidebar-messages.js)复用未变化的历史消息，追加文字时保留已完成的段落，服务端修订正文时重新解析。
- **侧栏输入框**　[附件列表](../scripts/browser-handoff/extension/sidebar-files.js)使用自绘文件图标。[扩展](../scripts/browser-handoff/extension/sidebar-model.js)和 [Queen](../web/assets/controllers/personal-agent-composer.js)共用[两页式选择器](../scripts/browser-handoff/extension/model-picker.js)和[样式](../scripts/browser-handoff/extension/model-picker.css)。工作区与 Agent 浮窗通过[桌面适配层](../web/assets/controllers/model-picker.js)复用其中的强度滑条。回归见[侧栏模型选择](../test/browser-sidebar-connection.test.js)、[扩展交互](../e2e/browser-sidebar.spec.js)和 [Queen 会话](../e2e/personal-agent.spec.js)。
- **桌面端的浏览器会话**　[分组与网页图标](../web/assets/ui/browser-session.js) → [展开与收起](../web/assets/controllers/project-controller.js) → [图标配色、悬停、键盘焦点与窄栏样式](../web/assets/styles/formicand/browser-sessions.css)。会话列表、输入框和回复来源共用扩展保存的 PNG。通过[像素采样](../web/assets/link-previews.js)识别透明底的黑白单色图标，用所在位置的文字色绘制，彩色和自带底色的图标保留原色。回归见[浏览器会话](../e2e/browser-sessions.spec.js)。
- **CUA 脚本和本机窗口**　[脚本接口](../src/tools/cua-script-guest.js) → [QuickJS 调度](../src/tools/cua-script.ts) → [窗口会话](../src/kit/computer/computer-use.ts) → [平台驱动](../src/kit/computer/computer-platform.ts) → [窗口回归](../test/computer-use.test.js)。

## 架构

桌面和服务器版运行同一套工作后端。每个执行节点持有自己的任务、运行进程和工作树。Queen 是独立应用，可以同时连接多台电脑。项目台账能在后端之间共享，正在运行的会话留在执行节点。

- **本机会话**　渲染器 → 桌面宿主 → 本机后端 → Run → Maestro / 子代理
- **[切换电脑](#直接操作另一台电脑)**　桌面宿主 → 直连目标电脑 → 目标后端的页面接口
- **[派发任务](#queen-派活与对话)**　Queen 大脑 → Queen 服务 → 执行节点 → 目标后端的接活接口

### 各层职责

| 层       | 负责                                             | 入口                                                                                                                  |
| -------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| 桌面     | 窗口、可信 IPC、会话凭据、连接本机后端           | [主进程](../desktop/main.cjs) · [后端连接](../desktop/backend.cjs)                                                    |
| 渲染器   | 页面装配、草稿、导航、事件订阅                   | [app](../web/app.js) · [控制器](../web/assets/controllers/)                                                           |
| 命令行   | 进程认领、服务启停、配对和升级                   | [本机后端](../src/cli/backend.ts) · [服务器版](../src/cli/server.ts)                                                  |
| 后端     | HTTP/SSE、服务装配、Run 编排                     | [application](../src/dashboard/application.ts) · [routes](../src/dashboard/routes.ts)                                 |
| 运行时   | 调度、派单、收件箱、恢复和进程退出               | [Coordinator](../src/runtime/coordinator-runtime.ts) · [ProcessHost](../src/runtime/process-host.ts)                  |
| Pi       | 区分 Maestro 与子代理，装配提示词、工具和上下文  | [扩展入口](../.pi/extensions/formicand.ts) · [分派](../.pi/runtime/extension.ts)                                      |
| 数据     | 领域类型、工作区、事件、文件锁与数据库适配       | [domain](../src/domain/) · [workspace](../src/workspace/) · [storage](../src/storage/)                                |
| Queen    | 独立服务、设备管理、对话与派活                   | [命令行](../agent/cli.ts) · [服务](../agent/service.ts)和[接口](../agent/service-routes.ts) · [大脑](../agent/brain/) |
| 共享能力 | 模型、上下文、附件、搜索、浏览器、窗口和设备通信 | [kit](../src/kit/)                                                                                                    |

依赖从应用指向共享能力。`agent/` 跨应用只能引用 `src/kit/`，其他应用代码不能导入 `agent/`，类型导入同样受限。`src/kit/` 不反向引用应用，`src/runtime/` 不引入 Dashboard，`src/gui/` 不引入 HTTP 或 CLI。跨层改动先看 [Pi 依赖边界](../AGENTS.md#pi-依赖边界)和[架构回归](../test/architecture-boundaries.test.js)。

## 进程与生命周期

**后端按数据目录复用。** 关闭桌面客户端后，后端和工作中的 Agent 可以继续运行。重新连接时，[宿主](../desktop/backend.cjs)核对实例身份与构建号。同一安装位置的旧后端空闲时可替换，有活在跑或安装位置不同时提示用户处理。后端在使用中崩溃（进程没了，实例记录还在）时，页面读取失败会请宿主自动重启它，5 分钟内最多一次。后端正常停止会删掉实例记录，宿主不会自动拉起，由用户在横幅点「重试」；停止超时被强制结束或收尾出错的会留下记录，按崩溃处理。设置页或对话框开着、Queen 的审批卡片里填了密钥时先不恢复，窗口隐藏时也要等它再次显示。启动问题见[定位故障](#定位故障)。

**更换数据位置要重启两次。** 数据目录同时是桌面端 Chromium 的运行目录，开着时搬不了。应用只在旁边的 `<数据目录>.move/journal.json` 写下要去哪里，然后重启。记录在旧应用退出前最后一刻才写。下次启动在打开任何数据之前先进移动窗口，等旧应用的进程退出，拿住后台启动锁，按 `requested → copying → switching → opening → cleaning` 推进：

- 同一块盘直接改名，跨盘先复制并逐个核对，再把原数据移到 `<数据目录>.move/original`。
- 切换后原处是一个链接（Windows 用目录联接），它是数据位置的唯一记录。旧事件、Git 登记里的完整路径经它仍然有效，所以比较路径时要用 [realPlace](../src/kit/real-place.ts) 取真实位置，不能只比字符串。
- 重启后先看原数据还在不在原处使用：还在就删掉复制的那份，数据不动；已经换过去就接着做完，打不开则停掉后台再换回原处。没有确认原数据回到原处之前，不删任何一份，记录也留着，供用户重试。应用在新位置正常启动后，才删除原数据。
- 链接指向的位置不在时，启动停在「找不到数据所在的磁盘」，不会新建空数据。

**一次 Run 的消息如何送达**

1. 后端按[会话选择](../src/dashboard/main-launch-choice.ts)确定模型和推理强度，恢复或启动 Maestro。界面称为 Maestro，内部角色和消息仍用 `main`。一轮回复结束后进程可以留驻，空闲退出后由下一条消息接续。
2. `call_subagent` 将工作项写入当前 Run 的持久队列。后端按依赖启动独立的 Pi 或[本机程序运行进程](#本机程序接口)，结算后回调 Maestro。需要等待时用 `wait_for_subagents`。后端重启按持久记录接管，避免重复派单。
3. 追加消息、回调和提问的回答先写入目标收件箱。进程空闲时收到唤醒，回合边界重读，写入会话后再确认送达。暂停期间保留回答，停止本轮会取消待答问题。
4. [后台命令](../.pi/runtime/tools/jobs.ts)沿用当前工作目录和写入权限。结束时由[结束报告](../src/runtime/job-notices.ts)投递 `job.finished`。检查完成状态时同时看未结派单、后台任务、待答问题、未读消息和已落盘的输出。

**切换模型、重试与换窗**

- 任务的 `model` 记录模型名，`mainSelection` 记录供应商配置和推理强度。[手动重试](../web/assets/controllers/conversation-delivery.js)向 [Run 接口](../src/dashboard/task-conversation-routes.ts)提交 `retryRequestId` 和点击时的模型选择，草稿和新附件留在输入框。[启动服务](../src/dashboard/main-run-process.ts)核对失败请求、工作目录和执行范围，只有明确切换供应商时才允许改用另一条连接。
- [重试处理](../src/runtime/main-request-retry.ts)在 Pi 版本一致时复用[快照](../src/storage/main-request-store.ts)中的对话、工具和已有结果。更换模型、供应商或推理强度后，按新选择重新序列化。切到纯文本模型时移除读图工具，Pi 用文字占位替代图片。选择不变时按原字节重放，保留上述 OpenAI 工具兼容处理。Pi 版本变化时重新装配上下文。
- [请求记录](../src/runtime/model-request-recording.ts)保存实际发送的协议、正文、推理强度和重试来源。v1 快照的 `thinkingLevel` 可缺省，旧快照收到明确的档位选择时按该档位重新序列化。进程启动失败时，[再次重试](../src/dashboard/resident-main.ts)复用尚未消费的 `main.resume`，避免额外启动一轮。回归见[模型请求测试](../test/main-request-retry-pi.test.js)。
- [系统提示词](../.pi/runtime/main-prompt-sources.ts)按会话装配。Maestro 只在当前请求的最新消息里加入[运行时状态](../.pi/runtime/main-context-prompt.ts)，放在用户原文之前或工具结果之后。批量清理后，下一次请求和失败或中断后的重试都带上本批收起的条数与回读方式。当前分支收到有效回复或换窗后，提示消失。`/reload` 让下一轮重读配置和项目说明。`/compact`、自动换窗和请求超限的进度记在 Run 的 `main.window_*` 事件中。
- Maestro、Executor 和 Reviewer 的固定提示词按职责检查内容，不设字节上限。[分层检查](../test/prompt-budget.test.js)保留工作区说明、内置技能和单个工具说明的长度限制。
- [Maestro 的通用提示词](../.pi/prompts/formicand-main.md)负责意图、判断、执行、授权、协作和验收。按任务加载专业流程，例如项目台账和交付用 [requirement-delivery](../.pi/skills/requirement-delivery/SKILL.md)，交互原型用 [prototype-design](../.pi/skills/prototype-design/SKILL.md)，操作网页和窗口用 [computer-use](../.pi/skills/computer-use/SKILL.md)。参数格式和纠错示例放在工具说明或错误反馈里。
- [长期记忆](../src/runtime/memory-tool.ts)按范围和名称读取，提示词中的索引只提供摘要。更新前读原文，项目记忆不可用时不改存到用户范围。当前任务的进度记入 `session_notes`，原始证据通过历史工具回读。
- Maestro 直接调用当前请求已声明的工具。内置技能可为下一次请求启用工具。`enable_tools` 管理 [Formicand 工具组](../.pi/runtime/tools/capabilities.ts)，`tool_search` 搜索延迟加载的 MCP 工具。
- [换窗交接](adr/0002-window-handoff-keeps-summary-and-records.md)保留总结、用户原话、当前工作、待办和笔记。超限时可直接从持久记录重建。[工作归属](../src/runtime/session-work.ts)跟随当前 Pi 分支。
- [自动清理](../src/kit/session/context-windows.ts)按 Pi 对当前模型生效的预留量算换窗前的空间。关闭自动压缩时按整个窗口算。近期输入增长只能提高工作缓冲。最近五条结果保留，最近三步的结果通常也保留。超过压力线且其他结果不够清时，才考虑这三步里模型已经看过的结果。刚返回、还没随请求发给模型的，只有清完其他结果后下一次请求仍放不下时才清，补足缺口就停。为了放下这次请求，可以低于最低收益清理。清完仍免不了换窗时，这些结果原样留给换窗摘要。
- [批量清理策略](../src/kit/session/context-budget.ts)在用量未超过提醒线时，额外保留从上下文末尾回溯 `editAt` 的 20%（最多 20,000 tokens）内开始的工具结果，已标记或重复的除外。如果仅靠已标记、重复和可重新获取的结果原本就能达到目标，保护近期结果后也不拿一次性输出补足。达不到最低收益时推迟清理。两种缓存排序共用同一批候选，超过压力线后不再比较缓存重建量。见[策略测试](../test/context-budget.test.js)、[Pi 回归](../test/context-budget-pi.test.js)和[离线统计](../scripts/eval/README.md)。
- [工具结果归档](../src/kit/session/tool-results.ts)的单条上限是 2 万字符，占用超过七成后再收紧。同一步的总量只受换窗前剩余空间限制，结果按返回顺序占用，不按并行数量平分。平分会让每份都被截断，模型随之越读越碎。新文本按 UTF-8 字节估算，清理已入窗的结果按 Pi 的消息估算。归档保留原文位置，清理只替换选中结果的正文，保留原调用和条目 ID，不依赖笔记。`read_history` 按剩余额度分页，用返回的结束位置续读，原文偏移按 UTF-16 码元计。最近回读的来源和分页临时保留。
- 缺少编号时用 [search_history](../src/kit/session/session-history.ts) 查原文。用 `role: "assistant"` 和 `tool` 查指定工具的调用，单独传 `tool` 查其输出。`before` 只限制返回的条目，配对使用完整历史。`id` 指向命中条目。同条消息优先定位匹配调用，多个调用放在 `calls` 中，按工具名和片段选择。仅在本轮结果唯一时提供 `resultId`，作为 `read_history` 的 `id` 读取输出。搜索偏移量只属于命中条目。见 [Pi 回读回归](../test/session-history-pi.test.js)。
- `clear_context` 的 `inspect` 查看[候选结果](../src/kit/session/context-review.ts)，`mark` 标记清理顺序，`window` 请求换窗。重要结论写进[会话笔记](../src/runtime/session-notes.ts)。筛选规则与[保护规则](../.pi/runtime/session-context.ts)要一起验证。

### Queen 与执行节点

[设备协议](../src/kit/link/api.ts)分开维护 Queen 接口 `AGENT_API`、可选能力 `AGENT_FEATURES` 和节点接口 `NODE_API`。新增能力先协商，再启用。接口不兼容时同步客户端版本判断，保留状态查询和升级路径。

**配对与通讯录。** 同机通过[本机通道](../src/kit/link/local.ts)核对身份。跨机由 [Queen 监听](../agent/link-server.ts)和[配对流程](../agent/pairing.ts)处理。[服务接口](../agent/service-routes.ts)按设备类型限制范围。用户给设备起的名字存在 `devices.json`，经 `PUT /devices/<指纹>/name` 修改，随通讯录下发。设备通过 `PUT /computers/self` 上报直连端口，Queen 根据连接来源确定地址。`GET /computers` 持续下发[通讯录](../agent/directory.ts)，每行一份完整清单。[设备端](../src/kit/link/paired-device.ts)把它存到 `personal-agent.json` 的 `directory`，Queen 离线或应用重启后仍可使用。

#### 直接操作另一台电脑

1. [桌面宿主](../desktop/personal-agent.cjs)把 `/personal-agent/computers/<设备指纹>/api/…` 经[直连](../src/kit/link/computers.ts)发到目标电脑。目标端用自己的会话访问后端。上传、下载和事件都能流式传输，凭据留在本机。
2. 没建立连接时返回 502 和 `computer_offline`。请求送出后断线或目标后端不可达时返回 502 和 `computer_unreachable`。写操作先[查回执](#断线重试与冲突)。若 Queen 显示对方在线但无法直连，先看对方是否上报过端口，以区分旧版本和网络故障。
3. 服务器版由[后端自己连接](../src/server-edition/queen-link.ts)，配对类型为 `server`。它只接收获准连入的电脑身份，能接活和被操作，不能主动操作其他电脑。`formicand pair` 调用[本机配对接口](../src/dashboard/queen-link-routes.ts)，需要宿主凭据。[服务器命令](../src/cli/server.ts)拒绝带有 `FORMICAND_RUN_ID` 的 Agent 进程。

#### Queen 派活与对话

- **本人私聊。** [桌面端的通道页](../web/assets/controllers/queen-channels.js)、[Queen 窗口](../agent/window/window.js)和 [`queen channels`](../agent/commands/channels.ts)通过 `GET /channels`、`POST /channels/<平台>` 和 `DELETE /channels/<平台>?session=<本次绑定编号>` 访问[通道服务](../agent/channels/hub.ts)。桌面侧栏、设置和 Queen 窗口共用[随包分发的彩色通道标志](../web/assets/brand/channels/logos.css)。桌面端先检查 `/status` 的 `channels` 能力，表单请求指定打开时的 Queen 指纹。微信绑定的确认超时后，桌面端读取同一台 Queen 的通道状态来恢复二维码，不重复提交绑定请求。已配对的个人客户端通过加密连接访问[通道接口](../agent/service-routes.ts)，服务器设备和会话路径无权管理通道。[飞书](../agent/channels/feishu.ts)、[微信 Bot](../agent/channels/weixin.ts)、[QQBot](../agent/channels/qqbot.ts)、[Telegram](../agent/channels/telegram.ts)、[Discord](../agent/channels/discord.ts)、[Slack](../agent/channels/slack.ts)等适配器校验平台事件，凭据只由 SecretStore 保存。绑定口令使用 8 位字母和数字，10 分钟到期，单次绑定跨重连累计 5 条错误口令即作废，平台重投不重复计次。每次绑定有独立对话。`inbox.sqlite` 中的[通道记录](../agent/channels/records.ts)与收件队列在同一事务写入，提交后才确认收件。HTTP 和 WebSocket 沿用[网络代理规则](../src/kit/model/http-transport.ts)。回报按原对话入队，取令牌失败或限流按队头的持久期限重试，领取后中断标为待核对。按绑定内的投递编号解析 `replyToWork`。本机模型的 `message_work` 和 `answer_work` 经 `POST /conversations/<来源>/works/<工作>/{message|answer}` 保留补充来源和原交付地址。
- **按入口回复。** Queen 的通用提示词在源码 `agent/brain/system-prompt.md` 中定义执行与授权原则。[扩展](../agent/brain/extension.ts)按角色分配指令，每轮由[回复模块](../agent/brain/reply.ts)通过本机 `GET /brain/reply-context` 读取实际入口和平台能力，切换桌面交互、命令行文字或私聊工具。本人私聊的 `attach_result` 通过本机 `POST /brain/reply-files` 按执行编号[校验并固定交付副本](../agent/channels/reply-files.ts)，成功结束后由[通道服务](../agent/channels/hub.ts)按绑定投递。[文字与附件](../agent/channels/private-reply.ts)按平台能力拆分，`channel_attachment` 关联每一条投递，按绑定内已发送的回执取回原版本。桌面和命令行发起的[后台工作](../agent/work-sessions.ts)与[节点派活](../agent/node-jobs.ts)记录原入口 `replyVia`，追问不改变去向。没有入口记录的旧任务保留原文字通知范围，不补发附件。
- **私聊格式与工作选项。** 每轮只带入目标通道的 `replyHint`。[消息结构](../agent/channels/presentation.ts)从工作通知保留题目、选项和本次执行编号，按平台限额拆分并附带编号。飞书使用 post 和交互卡片，Telegram 与 Slack 通过[格式转换](../agent/channels/markdown.ts)生成 HTML 或 Block Kit，Discord 用 Embed 和按钮，微信 Bot 与 QQBot 保留文字。[投递记录](../agent/channels/records.ts)通过 `channel_presentation` 将消息结构关联到发送序号。按钮和引用编号都按本人绑定、消息回执、执行与未决问题核对，调用工作原有的答复操作。工作报告进度后，按消息回执更新，积压的更新只保留最新一条。最终结果独立投递。

- **群聊。** [群记录](../agent/channels/group-records.ts)与收件、投递共用 `inbox.sqlite`，每次启用产生独立群编号。停用、移出、解散和撤销绑定使该编号、对话和待批准请求失效。[问答](../agent/channels/group-dialogue.ts)用 `completeWithoutTools`，只传本群本话题最近 12 轮和明确引用的外部资料。[群服务](../agent/channels/groups.ts)逐群串行处理，只有绑定本人直接交办或对指定私聊通知回复「同意」才启动工作。各平台通过 [`Provider.replyTo`](../agent/channels/transport.ts) 提供回复方式，群请求、选项目和 GitHub 通知按绑定生成提示，默认使用引用回复。沿用群消息对应的工作编号恢复派活，项目工作走 `NodeJobs.dispatchExternal`，其他工作走独立的 `WorkSessions`。[选择项目](../agent/channels/group-projects.ts)使用私聊中引用的列表与稳定编号，按群存入 `channel_group_project`。本人直接发送「同意」时，仅最近一条机器人私聊是群请求才提醒本人对原通知回复。本人交办时从当前交付的完整正文提取「群聊结论」一行，拒绝路径、网址和代码块，成员请求只发预设结论。
  - [飞书适配器](../agent/channels/feishu-groups.ts)用机器人的 `open_id` 与 `mentions` 核对直接提及，按 `chat_id`、`thread_id` 和原消息编号回复。
  - [QQ 群](../agent/channels/qqbot.ts)只接收 `GROUP_AT_MESSAGE_CREATE`，优先用 `member_openid` 匹配本人，编号不同时由本人私聊请求[一次性口令](../agent/channels/codes.ts)，按群启用编号记录成员身份。私聊和群回复识别 `err_code` 与 `code`。收到 `GROUP_DEL_ROBOT` 清除该群。`channel_group_context` 保存必要的显示信息和引用索引，`channel_group_passive` 逐原消息分配序号，限流重试沿用原序号，超时或次数用尽将结论改投本人私聊。
  - [Telegram 群](../agent/channels/telegram-groups.ts)按 `getMe` 身份核对实体和直接回复，仅 `is_topic_message` 为真时以 `message_thread_id` 区分、核对和回复话题，`my_chat_member` 和离群消息清理原群。升级事件在确认偏移量之前迁移原群，旧消息编号隔离，跨升级的回复不引用可能重号的原消息。
  - [Discord](../agent/channels/discord-groups.ts)核对 `READY.user.id`、`mentions` 和正文标签。频道按服务器和频道编号区分，只有类型 10、11、12 以父频道为群，帖子或线程为话题。删除帖子或机器人退出线程仅清该话题。服务器临时不可用时保留群，移除机器人时按服务器清除。
  - [Slack](../agent/channels/slack-groups.ts)按 `auth.test` 和 Socket Mode 回调核对应用、工作区、机器人与提及。`app_mention` 和 `message` 共用频道与 `ts` 去重，用 `thread_ts ?? ts` 作为话题和回复目标，顶层提问和后续问答留在同一线程。交办时用 [`conversations.info`](https://docs.slack.dev/reference/methods/conversations.info/) 和 [`users.info`](https://docs.slack.dev/reference/methods/users.info/) 补齐名称，取不到时保留编号。私聊按通知线程的 `thread_ts` 匹配回执。退出或删除频道清理整群。
- **GitHub 通知与派活。** 桌面端与托盘[共用仓库和推送设置](../web/assets/controllers/queen-github.js)。两者从 `GET /channels` 读取登录状态，通过 `POST /channels/github/login` 发起设备登录，`GET /channels/github/repositories?session=<编号>` 返回可选仓库和项目，`POST /channels/github/repositories` 保存订阅、项目关联和每仓库的 `automatic` 开关，`DELETE /channels/github?session=<编号>` 断开。[GitHub 服务](../agent/channels/github.ts)读取 `FORMICAND_AGENT_GITHUB_CLIENT_ID` 和可选的 `FORMICAND_AGENT_GITHUB_APP_SLUG`，由 [API 客户端](../agent/channels/github-api.ts)走通道网络获取令牌、查询安装范围、列表和详情。轮换后优先保存新凭据，SecretStore 暂时不可用时保留新凭据并重试。[收件记录](../agent/channels/github-records.ts)在 `inbox.sqlite` 保存仓库编号、查询进度和事项版本，与私聊投递同事务入队。GitHub 对话按通知编号补送。见[使用手册](guide.md#接收-github-通知)和[回归用例](../test/agent-github.test.js)。
- **GitHub 公网推送。** 在托盘或已配对的桌面端用 `POST /channels/github/push` 保存 `session` 和 `address`，空地址停用。HTTPS 代理将 `POST /github/webhook` 转发到[独立接收端](../agent/channels/github-webhook.ts)，只监听 `127.0.0.1`，端口由 `FORMICAND_AGENT_GITHUB_WEBHOOK_PORT` 指定，默认 47823。请求体最多 2 MiB，按原始字节验签并等时比较，再解析 JSON，核对仓库和 Webhook 编号。[推送管理](../agent/channels/github-push.ts)把每个 Webhook 的签名密钥放进 SecretStore，凭本机保存的编号探测和清理。[推送记录](../agent/channels/github-hook-records.ts)在 `inbox.sqlite` 保存地址、创建记录、首次测试故障和待取详情的编号。提交后才响应，已处理的投递编号保留一天。`github_hook_cleanup` 按账号保留待删除编号，重启、重新登录和保存推送设置时重试，GitHub 返回 204 或 404 后清除。推送和查询共用详情、分流和派活记录。列表补查、待查 PR 和推送探测分别计时。见[推送回归](../test/agent-github-push.test.js)。
- **GitHub 分流。** [分类器](../agent/channels/github-triage.ts)对新建、重新打开和新提交调用[单次无工具模型](../src/kit/model/model-provider.ts)。[路由](../agent/channels/github-routing.ts)按作者身份、类别、差异、检查结果、进行中的工作和每日额度决定是否自动派活。`github_check` 随原通知保存待查 PR，事项列表返回 304 时仍复查，最多等 24 小时。结果通知有独立回执，引用时映射到原判断。[分流记录](../agent/channels/github-routing-records.ts)与通知同事务保存判断和预留工作编号，重启时按 [NodeJobs](../agent/node-jobs.ts) 中的编号恢复投递。本人通过本私聊的消息回执或已收编号批准处理指定事项。缺失判断时重试一次，风险随派活正文交给节点。[Brain](../agent/brain/brain.ts)单独处理修复回复，把对话中的 GitHub 通知作为外部资料提供给模型。见[样本](../test/fixtures/github-routing-samples.mjs)与[派活回归](../test/agent-github-routing.test.js)。

- **派活。** 大脑通过[派活工具](../agent/brain/node-tools.ts)调用[派活记录](../agent/node-jobs.ts)，由[目标后端](../src/dashboard/node-jobs.ts)按同一任务编号去重。Queen 只能跟进自己派出的活，不能代答 `ownerOnly` 提案。结果和提问通过原连接回传，归入发起派活的对话。
- **工作与对话。** 本机控制接口 `POST /conversations/<id>/works` 发起工作，私有 Pi 会话在独立目录执行，通过 `POST /works/<work>/report` 记录进度、问题或交付。最多同时执行两件本地工作。等待回答会让出名额。工作结束后，[工作记录](../agent/work-records.ts)按发起对话保存待发回执，写入对话历史后标为已送达。重启时先核对已领取的执行，无法确认的操作留给用户核对。
- **跨对话跟进。** 支持 `work` 的 Queen 在连接和重连时向已配对的桌面端发送 `works` 快照，合并本地工作和 Maestro 派活。后续 `delta: true` 的事件按工作编号更新，`removed` 指出要移除的编号。`GET /works` 与快照使用同一份摘要，只含最新一步和最近可用的文件。打开详情时用 `GET /works/<work>` 取步骤、完整问题和各版交付。`POST /works/<work>/{message,answer,stop}` 带执行编号 `runId` 和操作编号 `operationId`，回答还需问题编号。多端同时作答时只接受第一份有效答复。`check` 核对节点和交付，`retry-message` 重用原消息编号，`redeliver` 重投缺失的原对话回执。旧版设备仍可读取当前对话的 `/jobs` 和原有产出。
- **交付文件。** [节点文件读取](../src/dashboard/node-job-files.ts)只选择答复中点名、属于本次执行的任务产物，按摘要分块提供给 Queen。每次交付最多 10 个文件，每个最多 20 MiB。[版本副本](../agent/work-files.ts)校验后独立保存，桌面用 `GET /works/<work>/files/<file>` 预览或下载当时的文件，同名新文件不覆盖旧版本。重连和例行核对会补收连接中断的文件，明确缺失的文件由用户恢复后手动重取。Queen 的 `read_work` 接受工作编号、从 1 起的版本号和文件编号，通过当前对话本地控制接口 `POST /works/<work>/copy` 把核验过的交付副本放入 `work/inputs/`。返回的 `path` 可供 `read` 读取，`input` 可交给 `start_work`。
- **外部派活。** [来源封装](../agent/brain/incoming.ts)用 `from="external"`、`platform`、`author`、`location` 标明资料。个人对话队列拒收外部来源。程序调用 `NodeJobs.dispatchExternal`，将资料与任务指令分开，按普通名额排队。[节点接口](../src/dashboard/node-routes.ts)在 `GET /api/node/projects` 中用 `externalJobs: true` 声明支持。只有 `POST /api/node/external-jobs` 接受带 `external: true` 的新活。Queen 重发时重新确认支持，旧节点只触发 `external-notice` 通知，不回退到普通派活。Queen 和[节点记录](../src/dashboard/node-job-board.ts)都保留标记，节点为每件外部工作新建会话，排队恢复和补充沿用同一工作编号，始终不进入常驻池。节点按已保存的会话归属签发专用运行凭据，[记忆服务](../src/dashboard/memory-service.ts)拒绝两级记忆写入和删除，[历史服务](../src/dashboard/history-service.ts)拒绝跨会话搜索和读取。
- **执行名额。** 新活和后续回答、补充分别使用[常驻与接续名额](../src/domain/main-capacity.ts)，默认 3 和 2。接续设为 0 时共用常驻名额。本机主动开的会话不计入。只剩提问待答时释放名额。复用会话时，未合入的工作树和提问仍归原任务，见[常驻会话测试](../test/node-job-residents.test.js)。
- **对话选择。** 桌面通过 `GET /conversations` 读取目录，`PUT /conversations/<id>` 改名、归档或恢复。点击 Queen 打开 `main`，各窗口独立选择。只有[私聊绑定](../agent/channels/hub.ts)和 [GitHub 登录](../agent/channels/github.ts)会创建通道对话。`conversation-channels` 能力表示目录和 `conversations` 事件用 `channel` 标记当前绑定。旧版由桌面通过 `GET /channels` 关联对话编号。[侧栏](../web/assets/controllers/queen-conversations.js)只列出已绑定的通道。Queen 行的悬浮箭头控制整个通道列表，各通道独立开合，和项目栏共用[展开收起动效](../web/assets/ui/motion.js)。解绑当前通道时，窗口回到主对话。
- **旧版对话迁移。** `POST /conversations` 已移除。Queen 启动时在恢复对话前清理旧版手动创建的无标题空对话，含已归档项。跳过 `main`、通道绑定、收件队列、待确认申请和工作引用的对话。仅移除不存在目录或只有空目录的记录，保留有文件的目录，再原子写回 `conversations.json`。客户端将 `/brain`、`/jobs`、`/proposals` 路径加上 `/conversations/<id>` 前缀，设备权限仍按原路径检查。无前缀的旧接口和 [Queen 命令](../agent/commands/) 始终指向 `main`。配对和设置见 [Queen 使用说明](guide.md#formicand-queen)。
- **服务启停。** [Queen 服务](../agent/service.ts)在恢复记录前占用本机控制通道。退出时停止接收新的对话读写，等已开始的加载、记录修复、目录写入和设备改名完成，再关闭收件队列并释放通道。设备改名会同步更新各段对话的派活记录。过渡期间服务返回 503，桌面端暂不提供本机配对。[启停命令](../agent/commands/run.ts)查询状态或[命令行](../agent/commands/context.ts)读取设置时，遇到 503 或连接中断会在一分钟内重试，每次重新验证连接，写入请求只发一次。[安装命令](../agent/commands/setup.ts)等新进程就绪后再读设置，超时处理见 [Queen 启动排查](guide.md#formicand-queen)。
- **队列与停止。** [会话目录](../agent/conversations.ts)为每段对话分别持有 [Brain](../agent/brain/brain.ts)、派活记录和[产出记录](../agent/outputs.ts)。事件流返回本对话的历史增量和各话题的列表状态。停止请求提交当前状态的 `activeId`，只取消对应的一次执行。重试保留消息 ID 并另发执行 ID。窗口操作按对话持有，执行结束时只释放自己的窗口。交互卡片见[页面约定](#页面约定)。
- **Pi 进程。** 主对话常驻，其他话题由第一条消息或设备回报唤醒，空闲五分钟后退出。仅主对话首次接管旧目录时使用 `--continue`。之后按保存的 Pi ID 和独立工作目录恢复，核对文件、会话 ID 和已有历史。无法恢复时保留可见记录并报错。所有对话共用模型、个人记忆、技能和 MCP 服务，批准的安装与移除按顺序写入。
- **设置生效。** [模型设置](../agent/settings.ts)保存后，运行中的对话在当前轮结束后切换模型。调整推理强度时，支持直接切换的进程收到同一份新设置，正在退出或休眠的话题在下次启动时读取。未配置模型时，修改提示词和搜索设置仍保留待配置状态。见[重载回归](../test/agent-brain.test.js)和[多对话回归](../test/agent-conversations.test.js)。

## 需求交付流程

这里描述产品内 Maestro 如何处理用户项目。修改 Formicand 仓库本身时，按[日常修改流程](#日常修改流程)操作。

[需求代表长期功能](adr/0001-requirement-is-a-long-lived-feature.md)，一次开发记录一次交付。先用用户原话查询台账，再按实际改动路径查过去的合入记录。公共文件只作线索，读完功能的 `context` 再确定归属。别名记录功能的其他叫法。无归属的改动使用 `misc`。

### 按需加载工具

[内置交付技能](../.pi/skills/requirement-delivery/SKILL.md)按用户目标选择模式。[工具组](../.pi/runtime/tools/capabilities.ts)决定本次请求可见的工具，后端仍核对工作归属和权限。

| 目标                 | 模式与入口                                              | 结果                       |
| -------------------- | ------------------------------------------------------- | -------------------------- |
| 查询、排查、只读审查 | `read` → `project_read`                                 | 返回结论和依据             |
| 单独登记长期功能     | 查重后启用 `project_create`                             | 写入台账后收回创建能力     |
| 预览、连续微调       | `preview` → `project_preview`                           | 保留可接续的草稿           |
| 正式交付             | `development` → `project_read` 和 `project_development` | 记录候选、审查、合入与交付 |
| 整理台账或操作看板   | 单独启用 `project_admin`                                | 更新对应记录               |

切换工作或换窗时重新核对工具、模型能力与授权。[文件和命令工具](../.pi/runtime/tools/main-files.ts)使用当前工作树。恢复请求时要核对[工作目录状态](../src/runtime/checkout-state.ts)，已有的执行委派仍绑定派单时的目录。

### Direct 连续调整

- **选择草稿。** `direct` 默认接续当前草稿。`draftId: "new"` 另开独立工作树，`"list"` 只列出草稿，传具体编号切回已有草稿。[本地索引](../src/dashboard/direct-draft-index.ts)按项目和会话维护归属，恢复时核对工作树、分支和起始提交。
- **预览和移交。** `preview_direct` 用临时 Git 索引收集起始提交以来的提交、工作区修改和未忽略的新文件，保留真实暂存区。展示可截断，审查规则使用完整路径。要求合入时，`promote_direct` 携带需求、目标和完成条件移交原工作树。移交中断先核对来源草稿编号和两端记录，已有派单执行时不能移动工作树。
- **删除。** 删除会话或项目遇到 `direct_changes` 时，可取消或明确放弃（`direct=discard`）。放弃会删除本地副本。原仓库失联时无法判断有没有修改，同样先询问。旧版本保留的草稿仍在 `direct/` 下，[清理残留登记](../src/dashboard/direct-workspace-service.ts)时跳过 `saved-XXXXXX` 里的副本。

回归从 [Direct 流程](../test/direct-workflow.test.js)和[预览交互](../e2e/direct-preview.spec.js)开始。

### 正式交付

1. **准备。** 创建或接续需求下的开发记录，在独立工作树实现、验证并提交。继续已有开发时先核对现场，有遗留工作树时查看 `unintegratedWorkspaces`。
2. **确定审查方式。** [审查服务](../src/dashboard/development-review-start-service.ts)用开发基线的 `AGENTS.md` 检查实际差异。命中[独立审查](../AGENTS.md#独立审查)或用户要求时，使用 `freeze_candidate` 冻结提交。采用文档登记表的项目同时检查登记。已经送审的候选不能改走自查。
3. **验收候选。** 内置 Reviewer 用 `submit_review` 提交 `pass` 或 `changes_requested`，问题写明位置、证据、影响和阻塞依据。自定义 Reviewer 只给文字回复时用 `complete_review` 记录。修复后提交新候选，用 `previousReviewId` 关联复审。
4. **验收合并结果。** [合入服务](../src/dashboard/project-development-merge-service.ts)在临时工作树组合目标与候选。本机自查可用 `request_merge`、`selfCheck: true` 和 `mergeChecks`。新工作树需要[先安装依赖](pitfalls/merge.md)，检查命令保持 HEAD、暂存区和已跟踪文件不变。跨后端或需要单独验收时，区分已执行的 `checks` 和合并后执行的命令。目标推进时重新组合验证。
5. **记录结果。** 返回 `pending` 后由后端唤醒 Maestro。进程中断先查[恢复通知](../src/dashboard/check-recovery.ts)和合入记录，再判断是否重试。合入后同步历史和交付记录，业务规则变化时更新需求说明。

`pause` 保留现场，`resume` 接续。`withdraw` 撤回开发并取消对应的看板卡片。合入或撤回后等工作项全部结束，再由[清理服务](../src/dashboard/development-site-cleanup.ts)回收工作树和分支。回归见[合入发布](../test/project-merge-publish.test.js)、[暂停与恢复](../test/development-pause.test.js)和[现场清理](../test/development-site-cleanup.test.js)。

## 数据布局

排查前先分清**哪台电脑执行、哪种入口启动、使用哪个数据目录**。默认根目录是 `~/.formicand/`，由 [data-home.cjs](../scripts/data-home.cjs) 解析。下文路径都相对此目录，除非显式覆盖。

| 入口                       | 数据和配置来源                                                                                                                                 |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 桌面开发版与安装版         | [桌面配置](../desktop/profile.cjs)优先取 `FORMICAND_DESKTOP_DATA`，其次是 `FORMICAND_HOME`。宿主为其启动的后端指定 `model-config.json`         |
| 服务器版 `formicand serve` | [启动入口](../src/cli/server.ts)使用 `FORMICAND_HOME` 和 `model-config.json`                                                                   |
| 从源码独立运行后端         | [配置解析](../src/runtime/config.ts)依次查 `FORMICAND_CONFIG`、项目的 `.formicand/config.json`、项目的 `config.json`、数据目录的 `config.json` |
| Queen                      | 独立目录 `~/.formicand-agent/`，用 `FORMICAND_AGENT_HOME` 改位置。模型、设备、记忆、派活和工作文件与工作后端分开                               |

[凭据文件](../src/security/host-credentials.ts)默认在生效的配置文件旁，名为 `credentials.json`。`FORMICAND_CREDENTIALS` 可单独覆盖。`FORMICAND_WORKSPACE`、`FORMICAND_GLOBAL_INDEX` 和 `PI_CODING_AGENT_DIR` 也可单独设置。排障只记录路径和状态，隐藏密钥、会话凭据和请求原文。

Queen 在自己的数据目录下用 `conversations.json` 保存对话目录。主对话沿用原路径，其他话题位于 `conversations/<id>/`。每段对话有自己的 `brain/session.json`、`brain/sessions/`、`brain/transcript.jsonl`、`brain/work/`、`references/`、`jobs.json` 和 `outputs.json`。归档只改变目录状态。

[收件队列](../agent/brain/inbox.ts)用 Queen 数据目录下的 `inbox.sqlite` 暂存已接收的用户消息。服务先写入队列再确认收到，按对话和执行 ID 标记开始后才调用 Pi。对话记录写入磁盘后清除对应的队列条目。重启时，各对话继续处理未开始的消息，已经开始的一轮保留完成或中断记录，避免重做有外部影响的操作。同库的 `queen_work` 表保存工作、执行队列、问题、版本和原对话回执。当前话题尚未送入 Pi 的工作提问和交付通知按序作为数据附在用户消息末尾。已接收的轮次在结束记录中保存通知序号，避免重启后重发。私有会话使用 `conversations/<工作编号>/brain`，不加入对话目录。交付副本按 `deliveries/<工作编号>/<文件编号>` 存放。各对话的 `jobs.json` 继续保存节点报告回执，新增的执行编号、待确认消息、版本和文件传输清单均为可选字段。

### 单个任务

`workspace/index.sqlite` 索引本机项目、目录绑定和会话。下表路径相对 `workspace/<taskId>/`。

| 查找内容                                          | 位置                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 任务与 Run                                        | `task_events.jsonl` 是任务事件。`runs/<runId>/` 保存运行事件、派单、收件箱和结果                                                                                                                                                                                                               |
| 输入和下载                                        | `inputs/<uploadId>/` 保存附件副本和元数据，引用原件时只存元数据。`visual/images/` 保存截图和读取的图片，[浏览器下载](../src/kit/browser/task-download.ts)放在 `visual/downloads/`                                                                                                              |
| 工作与交付                                        | Maestro 用 `agents/main/work/`，子代理用 `agents/subagents/<id>/`。子代理把候选文件放在 `deliverables/`，Maestro 验收后用 [publish_artifact](../.pi/runtime/tools/workspace.ts) 发布到 `artifacts/`。用户清理会话的工作文件时，各 `work/` 和审查副本 `review-site/` 先移入 `.cleaning/` 再删除 |
| Pi 会话                                           | Maestro 用 `sessions/main/pi/`，子代理按调用保存在 `sessions/<agentId>/pi/<callId>/`                                                                                                                                                                                                           |
| [工具选择](../src/runtime/task-tool-selection.ts) | `sessions/main/tool-groups/<哈希>.json` 按工作保存。无工作编号时用 `sessions/main/tool-capabilities.json`                                                                                                                                                                                      |
| [请求重试](../src/storage/main-request-store.ts)  | `sessions/main/request-retry.json` 含未脱敏的请求快照，不随日志发送                                                                                                                                                                                                                            |

### 后端与桌面

以下路径相对数据根目录。

- **后端状态**　在 `runtime/` 下查实例 `backend-instance.json`、[项目库](#项目数据) `project-data.sqlite`、开发现场 `development-workspaces/` 及其 `direct/` 草稿。`events/` 存事件账本，`operations/` 存写操作回执。
- **队列与限额**　`runtime/main-capacity/state.json` 记录运行名额与排队情况，`runtime/node-jobs.json` 记录 Queen 派来的活和每次实际开始时的文件基线。节点在返回文件清单前，把已点名且校验过的文件按工作编号、文件编号和内容摘要保存在 `runtime/node-deliveries/`。后续工作覆盖同名文件时，Queen 仍可补取早先的版本。因限流或额度耗尽而暂停使用的搜索服务见 `runtime/web-search-rests.json`。
- **桌面状态**　`client-sessions.json` 保存[会话凭据](../desktop/session-credentials.cjs)，`composer-drafts.json` 保存[输入草稿](../desktop/composer-drafts.cjs)，`ui-preferences.json` 保存[界面偏好](../desktop/ui-preferences.cjs)。
- **配对**　`personal-agent.json` 保存配对记录、通讯录和设备密钥。桌面加密保存密钥，服务器版以文件权限 `0600` 保护原始密钥。两者互换时重新配对。
- **运行记录**　`pi/` 保存 Pi 状态，`memory/` 按用户和项目保存[记忆](adr/0003-memory-is-user-and-project-scoped.md)，`logs/` 保存[启动和后端日志](#定位故障)。

## 项目数据

[本机索引](../src/storage/local-index.ts)保存本机项目和会话状态。[项目数据服务](../src/workspace/project-data-service.ts)持有共享项目、台账、看板、开发、审查和合入记录。服务启动时按[配置](../src/storage/project-data/config.ts)打开 SQLite，执行[版本迁移](../src/storage/project-data/migrations.ts)。其他后端可通过[远程客户端](../src/workspace/project-data-remote.ts)共用项目库。远端不可用时仍可列出本机项目和会话。

**目录绑定。** 添加或移动项目时，[绑定服务](../src/workspace/project-bindings.ts)核对后端、项目 ID 和目录，先确认共享记录，再写本机索引。本机写事务不等待网络。远端响应丢失时，用同一组身份和目标目录回查。日常读取和启动 Run 不改绑定。

- `POST /api/projects` 返回 `409 project_directory_conflict` 且提供 `details.restoreProject` 时，使用 `restoreProjectId` 重试。显式映射共享项目用 `projectId`，两者不能同传。`GET /api/projects/:id/directory` 只读本机绑定。
- 共享部署先升级持有台账的服务，再升级客户端后端。迁移旧记录时保留项目和会话归属，覆盖旧目录已被复用、远端断线和恢复原项目的[测试](../test/project-catalog.test.js)。
- 合入记录的路径取自合并提交相对第一父提交的差异。`NULL` 表示尚待[从 Git 补录](../src/workspace/merge-path-backfill.ts)，`[]` 表示已核实为空。缺失提交时保留待补录状态。

**备份与恢复。** 在源码目录用 `npm run data -- paths` 核对目标库。项目库快照用 `npm run data -- backup --to PATH`，恢复用 `npm run data -- restore --from PATH`。恢复前确认目标和现有备份。任务、附件、模型设置和 Queen 数据另按[数据与备份](guide.md#数据与备份)处理。维护入口见 [project-data.mjs](../scripts/project-data.mjs)。

## 后端接口

本节指监听在 `127.0.0.1` 的工作后端。Queen 的设备接口另见 [agent/service.ts](../agent/service.ts)。先从[总路由](../src/dashboard/routes.ts)确认请求入口与身份，再查下表中的领域路由。路由负责校验、调用服务和映射响应。

| 请求路径或前缀                                                   | 用途和实现                                                                                                                                                                                                                       |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/api/backend`、`/api/session`                                   | 实例身份、[授权、查看与撤销会话](../src/dashboard/session-routes.ts)                                                                                                                                                             |
| `/api/tasks`                                                     | [消息和 Run](../src/dashboard/task-conversation-routes.ts)、[任务生命周期](../src/dashboard/task-lifecycle-routes.ts)、[派单](../src/dashboard/subagent-routes.ts)                                                               |
| `GET /api/tasks/:id/agents/:agentId/conversation`                | [单次派活的执行记录](../src/runtime/subagent-conversation.ts)，由[任务生命周期路由](../src/dashboard/task-lifecycle-routes.ts)校验                                                                                               |
| `/api/projects`、`/api/project-clones`                           | [本机目录](../src/dashboard/project-catalog-routes.ts)、[克隆与重试](../src/dashboard/project-clone-routes.ts)                                                                                                                   |
| `/api/project-data`、`/api/projects/:id/ledger`                  | [共享记录、绑定、台账与看板](../src/dashboard/project-data-routes.ts)                                                                                                                                                            |
| `/api/tasks/:id/developments`                                    | [开发记录](../src/dashboard/project-development-routes.ts)、[审查](../src/dashboard/development-review-routes.ts)、[合入](../src/dashboard/development-merge-routes.ts)、[交付](../src/dashboard/development-delivery-routes.ts) |
| `/api/composer`、`/api/uploads`                                  | [补全和润色](../src/dashboard/composer-routes.ts)、[附件上传与下载](../src/dashboard/upload-routes.ts)                                                                                                                           |
| `/api/tasks/:id/project-files`、`…/project-file`                 | [目录分页、路径搜索与单文件读取](../src/dashboard/task-file-routes.ts)                                                                                                                                                           |
| `/api/browser-sidebar`、`/api/tasks/:id/browser-project`         | [浏览器会话](../src/dashboard/browser-sidebar-routes.ts)的网页分块、提问、进度与空闲会话的项目归属                                                                                                                               |
| `/api/model-settings`、`/api/models`、`/api/web-search-settings` | [供应商、模型、推理档位和搜索配置](../src/dashboard/model-settings-routes.ts)                                                                                                                                                    |
| `/api/local-programs`                                            | [程序状态、重新检测、保存设置、终端登录](../src/dashboard/local-program-routes.ts) · [接口测试](../test/local-program-api.test.js)                                                                                               |
| `/api/agents`、`/api/skills`、`/api/mcp`                         | [自定义 Agent](../src/dashboard/agent-routes.ts)、[技能](../src/dashboard/skill-routes.ts)、[MCP](../src/dashboard/mcp-routes.ts)                                                                                                |
| `/api/memory`、`/api/tasks/:id/history`                          | [记忆](adr/0003-memory-is-user-and-project-scoped.md)、[同项目会话历史](../src/dashboard/history-routes.ts)                                                                                                                      |
| `/api/storage-space`                                             | [占用统计和工作文件清理](../src/dashboard/storage-space-routes.ts)，Run 凭据不能调用                                                                                                                                             |
| `/api/computer`、`/api/host`                                     | [执行端窗口能力](../src/dashboard/computer-routes.ts)、宿主操作和本机原件授权                                                                                                                                                    |
| `/api/node`、`/api/main-capacity`                                | [项目、资源与派活](../src/dashboard/node-routes.ts)、[运行名额](../src/dashboard/main-capacity-routes.ts)                                                                                                                        |
| `/api/queen-link`、`/api/self-update`                            | 服务器版的[配对管理](../src/dashboard/queen-link-routes.ts)和[升级](../src/dashboard/self-update-routes.ts)，仅供本机宿主                                                                                                        |

### 工具详情与图片

- Queen 的对话记录保留约 4000 字符的工具输出。命令保留末尾，改文件保留差异，后台工作、派活和搜索只记录展示字段，整份列表共用长度上限。开始后台工作的回执保留工作编号以关联对话卡片，完整交付版本只保存在工作记录里。可选的 `toolSummary` 保存截短前的统计，`clipped` 标记内容不全。旧记录没有计数且正文以「…」结束时，界面省略行数。回归见[会话工具详情](../test/tool-activity-details.test.js)。
- 客户端展开工具行时，按需从[会话服务](../src/dashboard/task-conversation-service.ts)读取 `GET /api/tasks/:taskId/tool-call?callId=…&runId=…`。详情中的图片保留说明，二进制内容单独读取。旧记录请求文字详情时可省略 `runId`。
- `GET /api/tasks/:taskId/tool-call/image?runId=…&callId=…&index=0` 从[指定 Run](../src/runtime/tool-image.ts)中查找唯一匹配的已结束调用。`index` 从 0 开始，只计图片。图片列表或未变动的截图可以沿用该工具结果登记的本任务图片引用，并核对摘要。Run 凭据不能调用这个接口。
- 支持 `tool-images` 的 Queen 通过 [`GET /conversations/:id/brain/tool-image`](../agent/service-routes.ts) 向所有者和配对的客户端提供图片，旧路径 `GET /brain/tool-image` 读取主对话。同样传这三个参数，`runId` 填本轮对话的 ID。每段对话只能读取自身历史中仍保留的调用。所有对话共用一份[内存缓存](../agent/brain/tool-images.ts)，最多保留 128 次调用、32 MiB 编码内容，重启后清空。
- 两个取图接口使用[同一套校验](../src/kit/tool-image.ts)，三个查询参数必须各出现一次，不接收文件路径、网址或其他参数。参数无效返回 400，找不到图片返回 404。成功时返回 PNG、JPEG、GIF 或 WebP，响应标记为 `no-store`。回归见[工具取图测试](../test/tool-image.test.js)。

### 本机程序接口

- 会话导入使用 `POST /api/session-import/list`，每次传一个 `provider`（`codex`、`claude`、`antigravity`）。返回会话及项目归属、是否已导入和可选目标项目。工具页按来源并行扫描。搜索索引在数据目录的 `cache/omnisession/`，导出文件随读取清理。
- `POST /api/session-import/preview` 和 `POST /api/session-import/import` 使用列表返回的 `session` 与 `revision`。预览最多返回最近 20 条消息，每条最多 4,000 个字符。原目录不可用时，导入还需传 `projectId`。后端验明归属后创建或复用项目，将 Pi 记录和上下文写好，再把带 `importSource` 的已完成会话登记到本地索引。重复请求复用原任务，旧记录没有该字段时按普通会话读取。Run 和 Queen 链接凭据不能访问这些接口。

- `GET /api/local-programs` 立即返回 `{ programs, refreshing, serverTime }`。`serverTime` 是后端的 Unix 时间戳（毫秒）。每项含 `program`、生效的 `settings`、`status`、`models` 和 `refreshing`。已知时附带检测时间、路径、版本、登录状态、套餐和额度窗口。`limits[].usedPercent` 是已用百分比，`resetsAt` 是 ISO 时间。每个模型都有 `id`、`profileId`、`levels` 和 `hidden`，有可用默认档位时返回 `defaultEffort`。Antigravity 用模型的 `quotaGroup` 对应额度窗口的 `group`。模型命中已用完的额度时返回 `exhaustedLimit`，与派活共用判断。页面按后端时间在额度恢复 1 秒后重新读取状态，若仍返回同一恢复时间，每隔 2 秒复查一次，最多复查两次。
- `POST /api/local-programs/refresh` 传 `{}` 检测所有启用项，或传 `{ "program": "codex" }` 指定一个。读取复用一分钟内的缓存，刷新保留旧结果，同一程序共用在途请求，完成后 750 毫秒内的手动刷新也复用结果。单次检测限时 20 秒。`unknown` 表示尚无结果，其余状态为 `ready`、`disabled`、`not_installed`、`outdated`、`not_logged_in`、`timeout` 和 `error`。
- `POST /api/local-programs/settings` 用 `{ "program": "codex", "settings": { "runPermission": "auto" } }` 替换该程序的所有覆盖项，`settings` 传 `{}` 恢复默认值。配置字段见[使用手册](guide.md#配置文件)。`POST /api/local-programs/login` 仅接受 `program`，在执行端终端运行固定的 `claude auth login`、`codex login` 或 `agy acp --login`。返回的 `opened` 表示启动了终端，登录完成后需重新检测。Run 凭据不能修改程序设置、启动登录或直接写入 `/api/agents`。Maestro 可以用 `manage_agent` 提交自定义 Agent 提案，由用户确认后保存。
- `GET /api/tasks/:id/agents/:agentId/conversation` 以 `runId` 和 `callId` 匹配指定 Run 的队列项。返回任务、状态、模型标识和可见事件。将响应的 `next` 作为下次的 `after`（相对本次派活起点的字节数），`more` 为真时继续取下一页。重试期间按最新启动记录更新模型图标。
  - 展开工具时传 `toolCallId` 和首个对应事件的 `toolOffset`，即使后续步骤复用同一工具 ID，也能读取指定调用的详情。客户端取图时在这四个标识后加 `imageIndex`，从 0 开始只计图片。图片只从本次派活的对应工具结果读取，沿用[主会话的图片检查](../src/runtime/tool-image.ts)，Run 凭据不能取图。日志路径失效或读取期间被移走时返回 404。
  - 续接时[派活服务](../src/runtime/subagent-dispatch.ts)在入队锁内检查队列和[上次进程的结算状态](../src/runtime/subagent-processes.ts)。上次进程仍在收尾时拒绝续接，结束后再将 `agent-output.log` 的当前长度写入 `queue.json` 的可选字段 `traceOffset`。首条从零读取，后续以相邻偏移分隔。旧队列缺少必要边界时省略无法归属的事件。
- `GET /api/agents/models` 等待已有探测，向 `manage_agent` 返回 `localPrograms`，只列出已启用、已登录且有可选模型的程序。模型条目提供 `profile`、编号、名称和可用强度，排除隐藏和已知额度耗尽的模型。内置子助手可在 `POST /api/agents/builtin` 中用 `settings.localTools` 配置 `browse_workspace`、`search` 和 `visit`，与 API 工具分开保存。
- 仅确认创建或修改 Agent 的 Inbox 提案时，回答可带 `agentModel`。它整体替换 `profile`、`model`、`thinking`，传 `{}` 恢复沿用，省略则按原提案保存。保存前重新验证完整定义和原文件，最终选择随 `proposalOutcome` 返回。派活若因程序不可用被拒，工具结果使用 `local_program_unavailable`。启动后按 `call.model_selected` 记录的程序和模型展示详情。
- 客户端在[已有 SSE 订阅](#断线重试与冲突)收到 `localProgram.changed` 后重新读取状态，载荷只含 `program` 和 `refreshing`。`GET /api/models` 指定 `role=main`、`role=executor` 或 `role=reviewer` 时另返 `localPrograms`，排除停用程序和隐藏模型。普通启动读取不触发程序检测。`GET /api/agents` 按需在后台检测已引用的程序。隐藏模型仍可引用，只有已知停用、缺失、未登录、版本过低或下架时才提示。

[Claude](../src/local-agents/claude-probe.ts) 通过 SDK 初始化和用量控制请求读取状态，[Codex](../src/local-agents/codex-probe.ts) 向 `app-server` 请求 `account/read`、`model/list` 和 `account/rateLimits/read`，[Antigravity](../src/local-agents/antigravity-probe.ts) 通过 ACP 空会话读取模型和强度，使用版本支持的用量命令。探测使用独立临时目录和[筛选后的环境](../src/local-agents/environment.ts)，保留 `HOME`，不发送模型提示，不读取或复制登录凭据。

派活前复用一分钟内的检测结果。缺失或过期时，同一程序共用一次探测，从探测启动起最多等 4 秒。超时或状态未知时交给程序执行。停用、未安装、未登录、模型下架或额度用完时直接报错。运行中收到的额度错误在回调 Maestro 前更新缓存。

`POST /api/tasks/:id/run` 用 `profileId`（例如 `local:codex#mini`）选择程序，另传 `model` 时须与编号一致。项目和主机默认值分别取自 `roleModels.projects[目录].main` 和 `roleModels.host.main`。主对话先检查程序、登录状态、模型和额度，Pi 持有对话记录及 Dashboard 凭据。每个本机回合通过临时回环 MCP 服务调用 Maestro 的当前工具，Pi 负责执行和记录结果。动态启用的工具由 `call_enabled_tool` 按当前工具集转发。自动处理模式下，命令和文件写入也通过 Pi。进入草稿或开发工作区后，即使选择完全访问也按该工作区检查写入。

成功回复后，`agents/main/local/<程序>/local-session.json` 记录本机会话和 Pi 回复编号。仅当对话、分支末尾回复、上下文窗口、目录、模型及权限配置匹配时续接。切换程序、换窗或切换工作区时，按当前 Pi 分支重建上下文。`mainSelection` 保存已接受的 `profileId`，本机程序自行选择推理强度时可省略 `thinkingLevel`。未绑定模型的派活沿用当前对话的选择。

三种本机程序的运行进程继承开发环境，使用登录 shell 的 PATH，移除父会话、宿主变量和 API 密钥。选定的 MCP 服务通过 SDK 初始化消息交给 Claude，密钥保留在各服务的请求头或环境字段中。`call.model_selected` 记录 `program`、`model` 和 `thinkingLevel`。会话目录中的 `local-session.json` 保存程序、会话编号、模型和版本。返工复用原程序的会话编号，跨程序续接会在入队前被拒绝。

Codex 通过标准输入输出运行 `codex app-server`。每个运行进程持有一个会话，启动或续接后检查模型、明确指定的推理强度、目录、沙箱和审批策略，再用 `mcpServerStatus/list` 核对 Formicand 工具。HTTP 服务的令牌通过 `bearer_token_env_var` 引用，并从命令环境排除。按当前进程的 `config/read` 结果保留已有 MCP 服务名。重名时给委派服务分配会话别名，握手和工具提示使用别名，工具事件用原名。途中消息由 `turn/steer` 确认。收到 `error.willRetry` 时按已知错误类别显示固定提示，直到下一次工作进展前，同类提示只显示一次。暂停使用 `turn/interrupt`，恢复时在原线程里开下一轮。同一线程内只要执行过命令，收到正常的 `turn/completed` 后就要确认后台终端列表为空，包括暂停恢复后的新轮次。失败时，`agent-stderr.log` 只记录本地发出的协议方法、错误类别、已知短语和退出状态。

`thread/start` 和 `thread/resume` 用 `config/read` 核对工作目录及主仓库的信任记录，缺少记录时仅在可写会话的 `config.projects` 中授予信任。命名权限同时设置 `permissions` 和会话内的 `default_permissions`，以便 Codex 重载配置。可写角色在工作区、产出目录和对应的 Git 元数据目录有写权限，受保护路径另设为只读。内置 Reviewer 仅能在临时检出和产出目录写入测试结果。只有具备编辑权限的完全访问模式跳过审批。

启动时关闭 Codex 的 `notify` 和 hooks。未指定强度时在默认协作模式中清除启动时的强度覆盖，让模型使用自己的默认值。关闭继承时，临时 `CODEX_HOME` 链接原 `auth.json`、`auth.lock` 和该任务的会话存储。仅当个人配置中可能有影响本次派活的信任记录时，才另启只读查询。查询失败或超过 4 秒就继续使用隔离配置。如果没有登录文件或系统拒绝创建文件链接，就在原目录启动，通过会话配置禁用个人服务和指令，详见[本机程序设置](guide.md#配置文件)。Codex 0.180.0 的提交署名策略来自账号。关闭继承时通过子进程的 Git 环境转交原有钩子，并在创建提交前移除标准 Codex 尾注。

Antigravity 从 `agy` 1.5.1 起通过 `agy acp` 接入。探测和派活均保留 `HOME`、系统钥匙串、SSH 与文件登录选择。程序通过[文件链接](../src/platform/copied-files.ts)使用原登录文件，Windows 用同卷硬链接和目录联接。独立的 `--gemini-dir` 隔离 `config` 下的设置、迁移标记、项目信任、技能索引与 MCP 配置，以及 `antigravity-cli` 下的安装标识、状态文件、会话摘要库、内置资源、缓存、守护进程目录和工具清单。日志用 `--log-file` 指向临时目录。只有派活会把 `brain`、`conversations`、`implicit` 和 `media_cas` 接到子助手会话下的 `antigravity` 目录，供返工使用。进程结束后回收临时目录，运行进程被强杀时由后端结算清理。非默认登录目录跳过可能读取其他账号的独立额度命令。

开启继承时，临时目录引用个人技能，合并全局指令和 MCP 服务。Agent 选择的服务通过 ACP 传入，回环工具用临时 `config/mcp_config.json` 的 `timeoutSeconds` 为 `ask_main` 留足时间。启动和续接均等待命令列表与经过认证的 `tools/list`，核对模型和强度。ACP 客户端关闭文件和终端代理。关闭继承时沿用 Git 钩子，过滤标准 Antigravity 合著者尾注。

自动处理和只读角色使用原生 `default` 模式。在隔离目录的 `config/hooks.json` 注册 `PreToolUse`，由运行进程检查角色工具、文件、命令和 MCP 可见性。钩子用宿主解释器，回环凭据只写入临时文件。钩子执行失败时 `agy` 会放行，所以 `antigravity-cli/settings.json` 还启用 `toolPermission: strict`，通过 `session/request_permission` 再次检查。若拒绝导致整批终止且没有最终回复或审查结论，原会话最多连续补发两轮提示，列出拒绝和未执行的操作。可写角色的完全访问只用 `--dangerously-skip-permissions`，保留程序选择的模式。两档均不继承个人钩子。

返工优先用 `session/resume`，只有 `session/load` 可用时先排除旧会话回放。暂停发送 `session/cancel`，途中消息等当前轮结束后逐条用 `session/prompt` 发送。收到 `end_turn` 后检查错误警告、会话库本轮新增的错误步骤、未完成工具、后台命令及子代理报告。后台工作跨过轮次回复时，等程序报告后续回复完成。`usage_update` 的上下文占用不计入本轮令牌。`agent-stderr.log` 记录操作、原因类别和状态码，过滤服务端原文。仅明确的额度失败按当前模型写入额度缓存。[额度检测](../src/local-agents/antigravity-probe.ts)区分共享额度、模型和已知的模型组。检测到额度恢复后只清除本次检测开始前的对应拒绝。

### 断线、重试与冲突

- **事件订阅。** 先用 `GET /api/events/snapshot` 取得快照和 `cursor`，再请求 `GET /api/events/stream?cursor=…` 订阅 SSE。断线从已处理的游标续接。缺少有效游标返回 400，游标不属于当前序列或已过保留期返回 409，需重新取快照。联查[目录事件](../src/dashboard/catalog-events.ts)、[事件账本](../src/dashboard/event-ledger.ts)和[工作页连接](../web/assets/controllers/work-backend.js)。
- **写操作。** 支持 `operationId` 的命令丢失响应时，同一调用方用 `GET /api/operations/:operationId` 查回执。确需重发时复用原编号。版本冲突先保留草稿、重读状态，再决定怎样合并。
- **回答提问。** `POST /api/tasks/:id/human/:requestId/answer` 接受 `answer` 或按题目顺序排列的 `parts`，跳过选填题用 `null`。提案按整项作决定，MCP 密钥单独提交。请求已关闭或 Run 已更换时处理 409，见[回答服务](../src/dashboard/human-answer.ts)。
- **输入框润色。** `POST /api/composer/polish` 接收非空 `draft` 及选用的项目、模型、最近一轮正文、附件名和引用路径，返回 `{ text }`。[润色服务](../src/dashboard/prompt-polish.ts)不创建任务。断线时取消生成，[控制器](../web/assets/controllers/composer-polish.js)在失败时保留原稿。[小蚁](../web/assets/styles/composer-polish.css)跟随按钮状态，仅在润色中循环播放[动效](../web/assets/styles/motion.css)。

## 信任边界

- **本机访问。** [HTTP 入口](../src/dashboard/http.ts)检查 Host 和请求携带的 Origin，[访问控制](../src/dashboard/local-access.ts)区分宿主与会话，Run 和 Queen 链路也有各自的凭据。新接口必须按调用方检查权限。Run 凭据不能调用 `/api/node`、`/api/storage-space` 或浏览器侧栏，客户端会话不能代替宿主管理服务器配对和更新。回归见 [HTTP 边界](../test/http-boundary.test.js)和[服务器版](../test/server-edition.test.js)。
- **跨机访问。** [监听器](../src/kit/link/listener.ts)只绑定 `127.0.0.1` 和本机 Tailscale 地址。Queen 默认用 `47821`（`FORMICAND_AGENT_LINK_PORT`）。电脑需要接受直连时才监听，默认用 `47822`（`FORMICAND_COMPUTER_PORT`），端口占用时另选空闲端口。配对同一 Queen 即建立信任，移除设备后各端在收到新通讯录时断开它。
- **节点接口。** [执行节点](../src/kit/link/node-server.ts)把 Queen 的 `/node/…` 请求送到 `/api/node/…`。来自主人其他电脑的直连只能访问页面的 `/api/…`，排除 `host`、`node` 和 `session`。详见[电脑直连](#直接操作另一台电脑)。
- **桌面权限。** 渲染器没有 Node 权限，特权操作由可信 IPC 处理。桌面宿主在执行节点上处理窗口授权，Agent 不能自行授予。窗口访问设置只约束窗口操作，shell 命令仍拥有执行账户的系统权限。
- **模型凭据。** [服务器判断](../src/kit/model/model-settings.ts)比较 URL 的协议、主机和端口。跨服务器改址需要新密钥，保存、试连和列模型都要检查。从已配对设备改 Queen 地址时要求重新填写密钥。[启动时](../src/runtime/role-models.ts)若 `FORMICAND_API_BASE` 将已配密钥的连接指向另一台服务器，需同时设置 `FORMICAND_API_KEY`。新配置写入失败时恢复原密钥。日志和错误中不输出凭据或完整配置。
- **本机文件。** 选择文件、注册原件引用和打开本机目录经宿主确认归属。请求路径、操作目标和原件身份要在执行端复核，详见[附件读取](#附件读取)。

## 共享能力

### 附件读取

先判断执行端拿到的是副本还是原件引用，再区分 Agent 解析、界面预览和原件下载。三条路径分别验收。

- **保存。** [选择与拖放](../web/assets/controllers/attachment-picker.js)默认上传副本。显式引用或按住 Option / Alt 拖入时保留原件。Maestro 按上传 ID 读取，宿主通过 `POST /api/host/attachment-reference` 注册原件，读取时[重新核对](../src/kit/attachments/reference.ts)。
- **跨设备。** [Queen 附件](../agent/brain/attachments.ts)按路径读取。只有核实同机且对端声明 `local-references` 后，才能经本机通道注册原件。配对链路使用 `references/<id>`，文件副本经 `/brain/files` 分块上传。[附件草稿](../web/assets/controllers/queen-attachments.js)按设备指纹和对话 ID 保存。主对话继续使用旧草稿键。
- **配对文件。** [Queen 的读取与下载](../web/assets/controllers/queen-preview.js)通过配对链路为工作区的[图片查看器](../web/assets/controllers/attachment-preview.js)和[文件预览面板](../web/assets/controllers/artifact-controller.js)提供数据。当前对话的 [`GET /brain/preview`](../agent/service-routes.ts) 接受 `path`，加 `raw=1` 可读取音视频、图片和压缩包，其他格式返回预览数据。Queen 声明 `attachment-download` 时，再加 `download=1` 下载原件。工作交付按工作和版本文件 ID 读取。[Queen 预览接口](../agent/service-routes.ts)为可复用的结果返回带引号的 ETag，取决于读取参数和当前文件字节。再次读取相同内容可用 `ifVersion` 传入去掉引号的摘要。Queen 重新检查访问和读取文件，匹配时返回 304，跳过解析与正文传输。无版本的旧接口只合并并发读取。
- **解析。** `read_attachment` 在 Maestro 使用 `id`，在 Queen 使用 `path`。文本按 `offset` 续读，分页文档用 `page`。[压缩包](../src/kit/attachments/archive.ts)用 `entryStart` 列成员、`entry` 选成员，界面只下载压缩包原件。两端共用[格式识别](../src/kit/attachments/formats.ts)和[解析工作线程](../src/kit/attachments/parser.ts)。
- **预览。** [PDF](../src/kit/attachments/pdf-page-worker.ts)按页渲染，[现代 Office](../src/kit/attachments/office.ts)、[旧版 Office](../src/kit/attachments/legacy-office.ts)和[图片转换](../src/kit/attachments/image-worker.ts)使用随包组件。HEIC、HEIF、AVIF 的[文件响应](../src/dashboard/file-response.ts)用 `raw=1&display=1` 返回转换图片，单独的 `raw=1` 或 `download=1` 保留原件。
- **音视频。** [媒体脚本](../scripts/read-attachment.py)在执行端调用 Python 3.11、`ffmpeg` 和 `ffprobe`。`time` 以秒定位，`render` 抽帧。`transcribe` 另需 `pywhispercpp`、NumPy 和 `FORMICAND_WHISPER_MODEL` 指向的本地 Whisper GGML 模型。解释器默认 `python3`，可用 `FORMICAND_PYTHON` 指定。

### 浏览器与脚本

| 通道          | 改动入口                                                                                                             | 需要保持的约束                                           |
| ------------- | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| 隔离浏览器    | [工具](../src/kit/browser/browser-tools.ts) · [读取](../src/kit/browser/browser-reads.ts)                            | 按页面与框架定位，导航后重新观察                         |
| Chrome 工作页 | [连接协议](../src/kit/browser/handoff-schema.ts) · [页面身份](../scripts/browser-handoff/extension/page-identity.js) | 保留原页和工作页的身份区分，按连接协商能力               |
| 扩展侧栏      | [桌面桥](../desktop/browser-sidebar.cjs) · [桌面会话](../web/assets/controllers/browser-sessions.js)                 | 按浏览器配置隔离，同一个 Task 共享历史，后端凭据留在宿主 |
| CUA 脚本      | [工具定义](../.pi/runtime/tools/cua-script.ts) · [调度器](../src/tools/cua-script.ts)                                | 复用已授权的通道和目标，执行预算按脚本单元计算           |

**隔离页。** 安装包使用随包 Chromium，开发环境可指定 `FORMICAND_BROWSER_EXECUTABLE` 的绝对路径。改 Playwright 时同时核对[浏览器定位](../src/kit/browser/chromium-executable.ts)、[桌面打包](../scripts/stage-browser.mjs)、[Linux 服务器浏览器](../scripts/linux-browser/stage.mjs)和许可。框架内输入分别看[点击](../src/kit/browser/frame-action.ts)、[滚动](../src/kit/browser/frame-wheel.ts)和[回执](../src/kit/browser/frame-receipt.ts)。

**工作页。** Native Messaging 在连接时协商页面身份、局部观察、原页读取和输入能力。改动时联查[授权](../scripts/browser-handoff/extension/browser-grant.js)、[原页读取](../scripts/browser-handoff/extension/source-read.js)、[控件注册](../scripts/browser-handoff/extension/element-registry.js)与[动作回读](../src/kit/browser/handoff-calls.ts)。macOS 启动桌面端时注册[通信宿主](../desktop/browser-handoff.cjs)，Windows 在[安装或升级](../scripts/browser-handoff/install.ps1)时注册。测试覆盖[协议](../test/browser-handoff-wire-schema.test.js)和[授权](../test/browser-handoff-grant.test.js)。

**恢复。** 动作已发出或结果不明时，先检查当前页面和回执再决定是否继续。重新绑定要核对 `pageId` 或 `sessionId`。定位失败查[工作页恢复](../src/tools/cua-chrome-recovery.ts)。直接工具与脚本共享[观察协议](../src/kit/browser/browser-observation.ts)，一起验证两端的读取、等待、失效引用和动作反馈。

### 跨平台行为

[窗口布局](../desktop/window-policy.cjs)和[宿主能力](../desktop/host-capabilities.cjs)决定本机如何显示。[窗口驱动](../src/kit/computer/computer-platform.ts)和授权取决于执行节点。切换电脑后重新读目标节点的 `/api/computer/status`。设计依据见[跨平台架构决定](adr/0004-desktop-platform-capabilities.md)。

| 平台        | 桌面窗口                            | 原生操作与构建要求                                                                                                      |
| ----------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| macOS arm64 | `inset`，系统按钮在左               | [Swift Helper](../src/gui/macos-helper.swift) 和 [Cua Driver](../src/kit/computer/macos-cua.ts)，核对屏幕录制与辅助功能 |
| Windows x64 | `overlay`，系统按钮在右，关闭到托盘 | build 19041+ 的安装版通过[私有管道和驱动](../src/kit/computer/windows-driver.ts)操作选定窗口                            |
| Linux x64   | `native`，系统标题栏                | 桌面端可用隔离浏览器。Queen 操作窗口另需图形会话和 [computer-use-linux](../src/kit/computer/linux-driver.ts)            |

- [窗口会话](../src/kit/computer/computer-use.ts)串行处理[观察](../src/kit/computer/computer-observation.ts)、[等待](../src/kit/computer/computer-wait.ts)和[输入](../src/kit/computer/computer-dispatch.ts)。同时核对[禁止访问的窗口](../src/kit/computer/window-blocklist.ts)、[执行权限](../src/security/execution-permissions.ts)与会话释放。文本模型可使用语义控件，截图与坐标动作依赖模型能力。
- Windows 构建 `npm run build:computer-use` 需要 Rust/Cargo 的 `x86_64-pc-windows-msvc` 工具链、MSVC 和 Windows SDK。原生动效另用 [node-gyp 构建](../scripts/build-desktop-motion.mjs)，需 Python 和 Visual Studio C++ 工具。
- 进程退出按[进程组](../src/platform/process-group.ts)处理。Windows [后台作业](../src/tools/jobs.ts)通过 [Job Object](../src/platform/windows-job-object.ts)管理进程树。排查命令结束后仍有子进程时同时看启动、身份核验和停止路径。

## Pi 命令执行适配

[命令工具选择](../src/kit/shell-tools.ts)在 Windows 为允许 bash 的角色同时提供 PowerShell，系统缺少 bash 时只提供 PowerShell。[写入目标解析](../src/tools/powershell-writes.ts)沿用受保护路径规则。搜索缺少 `rg` 或 `fd` 时查[搜索适配器](../scripts/search-tool-adapter.mjs)和内置磁盘搜索。

Maestro 和子代理的 shell 命令使用 `AI_AGENT=formicand`，长输出写入 `formicand-bash-*.log`。升级或回滚 Pi 时，同步核对 [Shell 策略](../scripts/cli-shell-policy.json)中的版本、源码哈希和替换位置。运行 `npm run build:runtime`，再跑 [shell 身份](../test/cli-shell-identity.test.js)、[会话兼容](../test/p46-session-compat-pi.test.js)和 [Pi 升级回归](../test/p46-pi-upgrade-pi.test.js)。默认能力、深路径导入和回滚注意事项见 [Pi 运行时坑点](pitfalls/pi-runtime.md)。

## 页面约定

沿用[仓库界面设计](../AGENTS.md#界面设计)。入口只装配控制器，功能状态由控制器持有。异步结果写回前核对设备、任务、草稿和导航是否仍匹配。流式渲染保留焦点、展开状态和阅读位置。更新范围、布局开销和验证方法见[前端性能与动效](../web/AGENTS.md#性能与动效)。

**切换电脑。** [电脑列表](../web/assets/controllers/computers.js)从宿主接收直连状态，读取前将缓存的设备显示为离线。能否操作由直连决定。[管理连接](../web/assets/controllers/management-client.js)切换后端时按电脑隔离会话、草稿和选中项。读取附件或发送消息期间不能切换。断线后自动重连，移除当前设备后回本机。其他在线电脑只订阅目录。查看[远端电脑](../web/assets/ui/remote-computer.js)时隐藏本机专用操作，引用本机原件改为上传副本。应用角标只统计本机会话。

### 组件、排版与动效

- 复用[菜单](../web/assets/ui/menu.js)、[下拉选择](../web/assets/ui/select-menu.js)、[弹窗](../web/assets/ui/modal.js)、[确认弹窗](../web/assets/ui/confirm-dialog.js)、[搜索框和列表空状态](../web/assets/ui/list-view.js)及[短表单](../web/assets/dialogs.css)。Agent、技能和记忆设置页的范围切换、项目选择、信任和翻页由[设置列表框架](../web/assets/controllers/settings-directory.js)提供。提供明确的控件标签、图标按钮的可访问名称和键盘焦点。危险操作写清后果。
- [桌面外观](../desktop/appearance.cjs)保存偏好，[首屏脚本](../web/assets/controllers/appearance.js)在加载样式前设置 `data-appearance` 和 `data-theme`。前者保留用户选择，后者表示当前深浅色。Ecosia 和 Yuna 使用浅色控件，[配色样式](../web/assets/styles/formicand/color-themes.css)覆盖窗口、阅读区和图表的颜色。
- 桌面组件直接使用 [formicand.css](../web/assets/formicand.css) 的主题变量。浮层背景、边框和阴影分别用 `--popover-fill`、`--popover-edge` 和 `--popover-shadow`，列表选中行用 `--selected-fill`。业务组件不另设基础色板，也不在切页或展开确认卡时改写外层配色。
- 桌面设计主稿的面板、卡片、浮层、控件和辅助文字分别绑定 `$fc-ui-canvas`、`$fc-ui-surface`、`$fc-ui-menu`、`$fc-ui-control` 和 `$fc-ui-muted`。旧名称保留为别名。实现时按用途选变量，避免从截图取色。[配色回归](../e2e/model-settings.spec.js)在浅色、深色、Ecosia、Yuna 下对比组件实际颜色和[当前主题](../e2e/settings-helper.js)。
- 字体见 [fonts.css](../web/assets/fonts.css)。界面用 `--ui-font`，正文用 `--ui-text-font`，代码块、终端和设备指纹用 `--ui-mono`。更新[字库](../web/assets/fonts/)时同步许可并测试离线加载和中英文回退。
- 默认界面正文 15 px、控件 14 px、辅助文字 12 px、栏目标题 16 px、面板和弹窗标题 18 px。回答正文 16 px、行高 26 px。调整时一并验证用户字号缩放、文件名省略和中英文混排。
- 时长用 [`--motion-*`](../web/assets/ui.css)，脚本动效在 [motion.js](../web/assets/ui/motion.js) 登记。[播放选择](../web/assets/ui/native-motion.js)决定使用 Web 或[桌面桥](../desktop/motion.cjs)。同一实例只走一种实现。隐藏、卸载和切换「减少动态效果」时停止或降级。叠放卡片退出时保留淡出，完全遮挡后暂停循环动画，重新显示时按当前动效设置恢复。
- 标题栏安全区和拖拽范围集中在 [desktop-titlebar.css](../web/assets/styles/formicand/desktop-titlebar.css)。在浅色和深色、1440 / 1280 与 474 / 320 宽度检查菜单位置、对比度、标题截断和横向溢出。系统按钮和面板开关另跑[桌面标题栏用例](../e2e/p45-titlebar-desktop.spec.js)。

### 品牌标志与设计稿

Formicand 的界面标志在所有主题和使用位置都保留右上角的品牌橙圆点（`#FF6418`）。三段圆弧和中心点跟随文字颜色。在[交互式图库](../design/exports/formicand-icons/index.html)搜索 `logo` 或「品牌标志」，点击即可下载独立的 `formicand-mark.svg`。

| 使用位置                                 | 来源和用法                                                                                                                                                                                                    |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 欢迎页、设置页、更新提示、官网和启动窗口 | 复用 [SVG 符号表](../web/index.html) 的 `i-formicand-mark`，36 × 36 画布。独立矢量文件见 [tray-template.svg](../web/assets/brand/tray-template.svg)。                                                         |
| 应用图标和网页标签                       | [Formicand](../web/assets/brand/formicand-icon.png) 使用完整的黑色金属环图标，[Queen](../web/assets/brand/queen-icon.png) 使用橙球。官网和文档站使用主应用图标的缩小版。打包见[品牌图标校验](#品牌图标校验)。 |
| 浏览器扩展                               | 使用[银球](../scripts/browser-handoff/extension/icon-128.png)和扩展目录内的各尺寸导出。球面上的蚁形纹样仅随球体使用。                                                                                         |

本机设计稿由设计者单独保存，Git 跟踪[交互式图库](../design/exports/formicand-icons/index.html)。桌面、浏览器扩展、代码引用和原型评审集中在 `design/formicand.pen`。从首页「品牌 · Formicand」选用 `Formicand / 界面标志` 的实例。移动端在 `design/formicand-mobile.pen` 中复用自己的 `Formicand / 品牌标志`。复制历史画板时检查标志实例及明暗主题，避免沿用独立的五节点图形。

### 自绘图标

先从[交互式图库](../design/exports/formicand-icons/index.html)选用现有图形。缺图时按[界面设计](../AGENTS.md#界面设计)登记「待补图标」。维护图库时区分两类来源。

- **通用图标。** [SVG 符号表](../web/index.html)使用 24 × 24 画布和 `currentColor` 分层，动态引用走 [icon](../web/assets/ui/icons.js)。新增图形在图库对应分组登记同名 `data-name` 和中文名。[电脑系统图标](../web/assets/ui/computer-usage.js)按系统标识选择。
- **文件图标。** [文件符号表](../web/assets/file-icons.svg)复用折角纸张和内部图形。标准版命名为 `i-type-名称`，小于 20 px 使用 `i-type-名称-small`。在 [fileTypes](../web/assets/ui/file-icons.js) 登记类别、显示名、扩展名和特殊文件名。`.formicand` 使用设计稿双环图形和独立的「设计稿」类型筛选。链接、引用菜单和附件卡片共用 `fileIcon`，首次使用时加载符号表。预览和下载能力独立判断。

[本机程序标志](../web/assets/controllers/model-sources.js)在模型设置和模型选择浮窗中共用[品牌配色](../web/assets/styles/model-popover.css)。Antigravity 按明暗使用两档蓝色，独立于审查状态色。回归见[模型设置](../e2e/model-settings.spec.js)。

运行 `npm run sync:icons` 同步扩展侧栏、官网、桌面启动图、图库和选择框背景。`npm run build:web-assets` 会先执行同步，`npm run sync:icons -- --check` 只检查差异。Queen 配对窗口和文档站各自在构建时内联所需图形。回归见[图标引用测试](../test/ui-icons.test.js)和[离线下载用例](../e2e/icon-gallery.spec.js)。

### 消息与文件预览

- [阅读列](../web/assets/styles/layout/reading-column.css)和输入框共用左右边距。[滚动条](../web/assets/ui/scrollbars.js)占用右侧留白，展开过程时消息与附件保持原宽。见[宽度回归](../e2e/conversation-width.spec.js)。
- [输入补全](../web/assets/controllers/composer-menu.js)按光标和查询选择引用。发送后按消息 ID 或上传 ID 合并[正式消息](../web/assets/controllers/session-catalog.js)。失败内容回到所属草稿。恢复历史时核对[消息折叠](../web/assets/controllers/conversation-user-text.js)、[代码块复制](../web/assets/ui/code-blocks.js)和[未读状态](../web/assets/controllers/session-attention.js)。
- 网页来源从成功的 `visit` 中[提取](../src/kit/web/visit-source.ts)，[来源列表](../web/assets/ui/reply-sources.js)按本轮读取顺序去重。正文链接与来源共用[预览队列](../web/assets/link-previews.js)，站点图标失败时保留原链接和标题。预览队列按像素判断图标要不要垫底：自带底色的图标在来源列表里铺满圆形，深色主题下只给看不清的深色图标垫浅色底，圆底镂空的只透出镂空处。
- [文件面板](../web/assets/controllers/artifact-controller.js)共用[格式分派](../web/assets/controllers/artifact-preview-content.js)、[文内查找](../web/assets/controllers/reader-search.js)和[阅读位置](../web/assets/controllers/reading-position.js)。查 HTML 隔离看 [preview-html](../web/assets/controllers/preview-html.js)，查 Word / Excel 排版看 [office-preview](../web/assets/controllers/office-preview.js)，查切换文件后显示旧内容看[预览请求](../web/assets/controllers/preview-requests.js)。

### Maestro 交互原型

加载 [prototype-design](../.pi/skills/prototype-design/SKILL.md) 或选择 `enable_tools` 的 `design` 组会启用[八个入口](../src/kit/prototype/design-tools.ts)。新稿用 `design_style({topics:["web-app","charts"]})` 查看[构图候选](../src/workspace/prototype-style.ts)和[对应指南](../src/workspace/prototype-guides.ts)。指定 `name` 查看构图、配色、标题、正文、读数和示例。用返回的候选值配置 `params`。`design_read_skill` 不带参数读取目录，也能用 `path` 或 `paths` 读取最多四篇内置指南。已有设计用 `design_context` 恢复目标和待补项。

[文档操作](../src/workspace/design-documents.ts)由 `design_document` 的 `list`、`new`、`open`、`save`、`close` 管理。保存时确认最近的自动保存回执，关闭只影响本次运行。未创建画板的草稿保留在会话中。通过 `design_context` 的 `selectedDoc` 定位用户指定的设计，`Selection()` 返回图层。批注评审使用评审目标。

内置浏览器通过 `browser_open` 与 `browser_act` 访问页面。把相同的 `pageId` 传给 `design_browser` 读取元素或返回截图，`ScreenshotWeb` 插入静态参考图，`ImportWeb` 拆成可编辑图层。页面可按选择器或整页截取。Browser 节点的 `deviceId` 预设 `phone` 和 `tablet-landscape`，显式尺寸优先。`zoom` 改变有效视口，`scrollX` 和 `scrollY` 使用 CSS 像素。复用现有网页后还原视口和滚动位置。

[网页工具](../src/workspace/design-web.ts)通过[任务浏览器](../src/kit/browser/browser-use.ts)读取[固定采样结果](../src/kit/browser/design-capture.ts)。`Insert(page,{type:"browser",pageId,width:1280,height:800})` 保存视口，`RefreshBrowser(id,pageId)` 在任务页操作后更新。传入 `RefreshBrowser(id,{width,height})` 可调整视口，同批最后一次尺寸修改生效。直接给 `url` 会临时开页，结束或取消时只释放这次打开的页面。文件保存静态像素、去掉查询和片段的地址及指定的缩放和滚动参数。`browserFrame` 让交互预览按相同 CSS 视口打开，初始滚动位置只在打开时应用一次。用户点[体验网页](../web/assets/prototype/browser-view.js)时，`POST /api/tasks/:taskId/design-browser` 的[路由](../src/dashboard/design-browser-routes.ts)拒绝 Run 凭据。[预览服务](../src/dashboard/design-browser.ts)按身份、任务、文件摘要和节点定位，`open` 返回独立会话及帧序号，`input` 按递增序号执行，`close`、空闲两分钟或后端关闭时释放。跨导航不重放旧输入。

`ImportWeb(page,{pageId,selector:"main"})` 在批次结束时映射可见 DOM、文字和图形裁片。容器背景与文字分开采集。背景最多分四次采集，累计不超过 1600 万像素。超出嵌套深度、采集层数或背景额度时返回 `truncated:true`。用 `fullPage:true` 选整页。每批最多四次，每次最多 800 万像素、1000 层、100 个图形裁片。`CompareWeb(board,{pageId,selector:"main",tolerance:16,maxDifference:0.01})` 将 CSS 像素与离线预览逐点对照。默认任一通道差值超过 16 的像素占比大于 1% 即超标。`state` 支持 show、hide、check 和 uncheck。尺寸不一致返回 `size_mismatch`，缺失参考图返回 `unavailable`。

[绘制脚本](../src/workspace/design-recipes.ts)通过 `WriteAsset` 和 `ReadAsset` 保存本稿的 JS、MJS、GLSL、FRAG、JSON、SVG 和 TXT 文件。每个文件最多 1 MiB，每稿最多 64 个，编辑源数据合计最多 2 MiB。用 `ReadAsset("formicand://scripts/chart.js")` 或 `ReadAsset("formicand://shaders/paper.glsl")` 读取内置的 [8 个绘图脚本](../src/workspace/design-script-library.ts)和 [51 个材质](../src/workspace/design-shader-library.ts)，用 `WriteAsset` 复制到稿内再引用。`EditAsset(path,edits)` 按顺序应用精确补丁，再重绘关联实例。脚本和字体可在建板前写入设计会话。绘图脚本在隔离的 QuickJS 中读取 `formicand.width`、`formicand.height` 和随主题解析的 `formicand.input`，返回图层数组。单次绘制最多 160 毫秒，批量重绘共享 3500 毫秒的执行时间。预览直接使用结果。`ConvertToLayers` 解开脚本关联。

[材质](../web/assets/prototype/surfaces.js)绘制贝塞尔网格和单次 WebGL 片元着色器。[采样器](../src/workspace/design-samplers.ts)解析每个 `sampler2D` 的来源，[画布合成](../web/assets/prototype/surface-inputs.js)按图层顺序准备纹理。一次绘制可以混用三种来源，最多绑定 4 个采样器。

| 采样来源 | 绑定示例                         | 读取内容                                                               |
| -------- | -------------------------------- | ---------------------------------------------------------------------- |
| 原图     | `"./photo.png"` 或已导入的媒体键 | 指定图片的像素                                                         |
| 当前对象 | `"formicand:object"`             | 填充和描边读取之前绘制的内容。效果读取包含子层的对象或上一道效果的结果 |
| 背景     | `"formicand:background"`         | 同一画板中位于本图层后方的内容                                         |

着色器效果省略 `u_image` 时默认采样当前对象。填充、描边和其他采样器需要显式绑定。打开旧稿时[兼容原有采样标识和脚本上下文](../src/kit/prototype/legacy.ts)，保存时使用现行采样标识，保留用户脚本原文。

采样输入和输出的长边至多 1024 像素。[局部采样](../web/assets/prototype/surface-capture.js)排除实时网页、编辑器和当前绘制结果。每张画板每轮最多绘制 33,554,432 个采样输出像素，单张合成输入限 40 MiB，整轮累计的合成和输出数据预算为 128 MiB。每个预览同时使用最多 12 个着色器程序和 32 个动态画布，每帧最多处理 8,388,608 个输入像素和 4,194,304 个输出像素，超过动画预算的图层保留首帧。

[图片描摹](../src/workspace/design-trace.ts)把已有位图按色块转成路径。

[自定义字体](../src/workspace/design-fonts.ts)经离线 Chromium 解码并测量，字形和字宽随稿件保存。[系统字体度量](../src/workspace/design-system-fonts.ts)在首次使用苹方、宋体等本机字体时通过离线 Chromium 测量一组固定字符，按字体和字重在当前进程内缓存。系统字体不会嵌入文件。

[构建脚本](../scripts/prototype-fonts.mjs)为内置拉丁字体计算字符宽度，并为 Inter、IBM Plex Mono、Space Grotesk、Chakra Petch 提取字偶距。[排版规则](../src/kit/prototype/layout.ts)根据这四种字体的上升部、下降部和行间隙确定默认行高和基线。显式指定的 `lineHeight` 按字号倍数计算，`lineHeightPx` 保留像素值。[布局测量](../src/workspace/prototype-layout.ts)和[画布](../web/assets/prototype/scene-view.js)对同一字体采用一致的字偶距设置，[SVG 导出](../web/assets/prototype/export-view.js)保留计算后的文字样式。自动宽度、`Bounds`、`layoutIssues` 和 `CheckLayout` 共用同一套字宽。

`design_execute` 接受一批同步 JS。`design_help({topic:"ellipse,gauge,ruler,radar,paints"})` 一次可查最多八个主题，合并查询保留各节点的[字段、取值和示例](../src/workspace/design-help.ts)。例如用 `type:'ellipse',innerRadius:0.88,startAngle:90,sweepAngle:-295.2` 从顶部顺时针绘制 82% 的圆环。未完成的容器可标为 `placeholder:true`，检查后用 `Update(id,{placeholder:false})` 清除。

```js
home = Insert(page, { type: "frame", name: "首页", width: 960, layout: "vertical", padding: 48 });
next = Insert(home, {
  type: "button",
  text: "查看案例",
  icon: "arrow-right",
  iconPosition: "right",
  focusBoard: "@atlas"
});
TakeScreenshot([next], "detail");
```

下一批用 `atlas = Insert(page, {type:'frame',name:'Atlas',width:960,height:640})` 绑定目标，再补齐内容。显式 `id:'atlas'` 也能连接 `@atlas`，具名全局引用优先。`Insert` 返回字符串 ID。`Print(Children(home))` 列子节点 ID，`Print(Get(home))` 默认取节点与直接子项，返回 `parentId` 和实测 `bounds`。空容器的 `children` 为空数组，达到深度上限时另有 `truncated` 与 `childCount`。用 `depth`、`fields` 限制范围。`Bounds(id)` 取相对父级的实测坐标、宽高和中心，`Bounds(id,'board').centerX` 可对齐不同父级下的图层。`Get(id, (n,c) => c.bounds)` 返回各节点相对父级的坐标数组，`c.boardBounds` 和 `c.worldBounds` 分别对应画板和画布，包含当前层和祖先的旋转。相对父级的 `bounds` 保留排版用的未旋转矩形。`Update` 改属性。切换为 `layout:'none'` 时保留当前子节点的位置和填充尺寸，移除旧布局的间距与对齐设置。`Move` 改父级或顺序，`Replace` 保留根 ID，`Delete` 删除子树。`Copy` 对普通节点生成独立副本，对 `reusable:true` 生成联动实例，`descendants` 覆盖局部属性。`SetVariables` 设置可复用的颜色、数字、字符串和布尔值。

[脚本执行器](../src/workspace/design-script.ts)每批新建 QuickJS 上下文，只通过受限 JSON 桥访问设计操作。脚本最多 96 KiB，内存上限 48 MiB，执行限时 3.5 秒。成功批次的顶层 `let`、`const`、`var`、全局赋值和可恢复的函数可跨批使用。节点引用和 `SetVariables` 写入设计。私有数据和辅助函数仅在同一 Run 的同一设计里跨批复用。新 Run 先查 `design_context` 中的 `refs`、`globals`、`helpers`，需要的辅助函数若不存在就重新定义。打开设计文件不执行脚本。

失败批次整体回滚并返回 `rolled_back`。校验错误的 `nodeType` 和 `path` 标明节点类型与字段，能定位到本批操作时，`line` 和 `source` 指向引入该字段的语句。按 `next.tool` 调用 `next.arguments`。同一对象中已有正确属性时，若能安全删除拼错的字面量属性，[修复建议](../src/workspace/design-bindings.ts)会保留正确值，并在隔离脚本中重跑校验。可验证的修改返回 `design_execute({editId,edits:[{find,replace}]})`，逐项唯一匹配，显式指定 `all:true` 可修改所有匹配。需要核对源代码时用 `design_context({editId,line,count,offset})`，缺省从报错行读取。行号从 1 起，行内偏移从 0 起。单行最多 1,200 个字符，多行最多 40 行、8,192 个字符。用 `nextLine` 和 `nextOffset` 续读。补丁受任务、运行、文档内容和批注范围约束。Pi 在后续请求保留总计最多 16 KiB 的近期多行长脚本，其他大批次折叠成含原始大小的历史说明，保留诊断和本机会话原文。`helpers` 在结果和上下文中列出可复用函数及参数顺序，省略默认表达式和函数体。输出截断的调用不执行，下一次请求会提醒模型拆分脚本，先绘制一个独立区块。

[设计文件](../src/workspace/design-store.ts)按[固定路径](../src/kit/prototype/reference.js)写入 `artifacts/prototypes/<docId>.formicand`。文件内容沿用 `formicand.design/2` JSON 格式。文件列表和[下载响应](../src/dashboard/task-file-routes.ts)使用稿名加 `.formicand`，改名不会改变文档 ID。[设计稿识别](../src/workspace/artifact-store.ts)校验路径、内容和 ID，单改扩展名不会让普通文件进入设计列表。默认沿用当前设计。`doc:'new'` 另起一份，`duplicate:true` 复制为独立设计。`design_context` 可查询可用文档。每批在任务锁内校验、排版并调用[产物存储](../src/workspace/artifact-store.ts)原子替换文件。用内容摘要检查并发写入和失效补丁。冲突后重新读取。同一调用重发时按运行和调用 ID 去重。任务 `.runtime/design-session.json` 保存有界的会话绑定、待试路径、错误脚本和写入摘要。中断后核对文件修复索引并确认已写入的调用。[撤销](../src/workspace/design-undo.ts)在当前进程按会话和设计稿保存有界差量，`design_execute({undo:true})` 和 `design_execute({redo:true})` 都检查文档、会话、摘要和批注范围。新修改会清空重做记录。

恢复未发布的旧测试稿时，先备份原文件，在同一任务的 `artifacts/prototypes/` 下把旧文件复制为 `<docId>.formicand`，保留原有的 20 位文档 ID，再刷新会话。已有同名文件时不要覆盖。需要撤回时移走新副本，原文件可供旧构建继续读取。

[文件格式](../src/kit/prototype/schema.ts)为 `formicand.design/2`，包含可直接预览的画板、内嵌素材和 [authoring](../src/workspace/design-document.ts)。可编辑数据使用 gzip 和 Base64，解压上限 2 MiB。文件上限 40 MiB。[文件预览](../src/workspace/file-preview.ts)按固定路径完整读取设计稿，普通文本仍按原限制截取。只有设计文件也能重开和修改。未上线的旧版目录与草稿不加载、不迁移，现存实验文件留在原处。

`POST /api/tasks/:taskId/design-edit` 接受 `doc`、`digest` 和 `edit`。编辑可以是选区、撤销、重做或白名单内的图层操作数组。保存校验版本，整组操作一起提交。关联设计刷新后同步文件摘要。客户端面板不提交脚本。该接口拒绝 Run 请求。画板的 `designInfo.pageY` 记录多页稿中页内的原始纵坐标。

在 `design_execute` 中用 `layout:'horizontal'|'vertical'|'grid'|'none'` 选择布局，网格指定 `columns`。横向和纵向布局可用负 `gap` 叠放图层。`type:"note"` 保留可编辑内容和底色。`flipX`、`flipY` 对整个子树做镜像，`enabled:false` 的画板保留在源稿中，整页截图和导出会跳过它。`metadata` 和 `context` 随源稿保存。网格内随布局排列的自动布局容器省略宽度时占满所在列，长段落在列内换行。用 `width:'fit_content'` 让徽标等容器按内容收窄。在页面上或画板内用 `Insert` 插入容器时，省略 `type` 默认创建 `frame`，只写尺寸和填充也可以。文本、图形和组件等节点需指定类型。尺寸可用像素、`fit_content` 或 `fill_container`。手动布局直接使用子项坐标。流式布局会合并提示非零的冗余坐标，用 `position:'absolute'` 自由定位或用 `{x:null,y:null}` 清除。`textGrowth` 采用 `auto`、`fixed-width` 或 `fixed-width-height`。手动布局中，子节点的坐标和尺寸全部确定时，省略的父级尺寸按子节点外沿计算。`padding` 和流内子节点的 `margin` 接受一至四个按 CSS 顺序排列的像素值。`rotation` 以图层中心为原点，顺时针为正。`fontFamily` 支持 `sans`、`text`、`mono`、`serif` 和字体家族名。文本和按钮的 `Insert`、`Update` 与 `Get` 都支持 `text` 和 `content`，序列化默认保留 `content`。等宽文本按词换行，自动宽度为完整单词预留空间，固定宽度容不下一个标识符时报告截断。本机字库和回退字体会影响文字宽度，需在目标环境检查换行。`lineHeight` 为倍率，`lineHeightPx` 为像素。

单个按钮或开关每次点击都会在两个内容区之间切换。同一父级下的两个标签按钮互换目标，点击后显示各自的 `toggle`，隐藏 `alternate`，重复点击保持选中。目标可见时，按钮用 `activeFill`、`activeColor`、`activeIcon` 分别替换底色、文字和图标颜色、图标。切换图标需提供默认 `icon`。用 `design_help({topic:"views"})` 获取完整示例，`Play` 的 `checked` 与 `unchecked` 可断言标签是否选中。自动高度画板会为较高的内容区预留空间，页脚跟随可见内容移动。`anchorTo` 和 `placement` 将浮层贴在触发器旁。新按钮图标默认使用 Lucide，`iconPosition` 可选 `left` 或 `right`。开关、单选和复选控件可用 `activeFill` 设置选中颜色，默认继承 `accent` 颜色变量。

`Print(Problems(id))` 查询局部裁剪和越界，摘要显示前十项。裁剪容器内部分可见的非交互装饰图形、空渐变框和模糊光晕单列为 `layoutNotes`，摘要最多列五条新增提示。`CheckLayout` 按视口返回 `notes`。文字截断、控件越界和完全不可见的图形仍计入 `layoutIssues`。

`TakeScreenshot` 的目标数组接收字符串 ID，如 `[home,Get(title).id]`。初始隐藏的节点可在 `Play` 打开后用 `shot:true` 截图。`TakeScreenshot` 从本批最终状态生成全览或局部图，指定 `show/hide/check/uncheck` 时在副本上检查，标为 `forced`。`screenshots[].image` 按返回图片的顺序从 1 编号，先列独立的 `initial` 或 `forced` 截图，再列 `played` 步骤截图。后者含 `play` 或 `automatic`、`step`、`boardId` 和 `nodeId`，失败现场另标 `failed`。没有生成图片的步骤不占序号。[Play](../src/workspace/design-play.ts) 在离线 Chromium 里用指针和键盘试用。例如 `Play(home,[{click:next,expect:{board:atlas},shot:true}])` 检查跳转。长页面可用 `Play(home,[{scroll:1200,expect:{visible:footer}}],{viewportHeight:600})` 滚动到页脚并检查。带 `scroll` 的路径默认视口高 900 像素，回执给出实际移动量和滚动位置。每次从初态开始，实际操作标为 `played`，遇到遮挡会报告命中图层。每批自动试用最多八个直接跳转或显隐操作，优先检查刚改过的控件和目标。隐藏和禁用项单列，超出数量时会给出未测数量及部分节点 ID。

`Play(home)` 按[画板中的连接](../src/workspace/design-routes.ts)生成至多 16 条独立路径，试点初态和切换视图的入口、返回和关闭。弹层只探索新出现的操作。遇到 `enabledBy` 时，先尝试可见的单选、复选或开关，再检查目标是否启用。`routes` 分别列出点通、失败、单向、未试和待连接的目标。`incomplete` 表示已试路径通过，还有目标待连接或未覆盖。`oneWay` 提醒检查是否需要返回入口。[工具详情](../web/assets/tool-prototype.js)分别汇总显式回放、自动试用和直接交互。自动试用按控件、路径、视图分列未覆盖项，同一控件可以出现在多条路径中。自动探索无法推断用户想要但尚未创建的页面或按钮，需对照需求验收。

带 `expect` 或 `required:true` 的显式试用保存在会话中，通过后移除。保存成功后才运行检查。`saved:true` 说明文件已更新，`incomplete`、`mediaPending` 和 `checksPending` 分别说明未完成内容、处理中的图片请求数和交互检查。中断或失败的路径会在下一次编辑时重试。测试步骤本身有误时，用 `design_context` 取得 `failedPaths` 中的 `pathId`，在新 `Play` 第三个参数里传 `replaces` 和旧路径 ID。仅用于探测失败状态时可传 `required:false`，已记录的必测项保持不变。

`Pages()` 列出页面。`kit=Insert(document,{type:'page',name:'Kit'})` 创建独立的组件页。`Get(page,{depth:1})` 读取当前页，`Get((n,c)=>[n.id,c.page])` 遍历全稿。[查询](../src/workspace/design-query.ts)默认保留变量和实例引用，`resolveVariables:true`、`resolveInstances:true` 和 `includePathGeometry:true` 分别展开当前主题的值、组件内容和路径数据。[编辑器](../src/workspace/design-editor.ts)接受节点 ID、带 ID 的节点对象、唯一名称或实例路径。`Selection()` 返回当前批注指向的节点。

`design_execute` 回传新增和改名的源节点，`design_context` 恢复文档中的显式名称。两者都在全稿范围内检查重名，`named` 记录唯一名称对应的 ID，`ambiguousNames` 列出同名 ID。摘要截断时会返回 `moreNames`。用 `Names(page)`、`Names(board)` 或 `Names(instance)` 按范围展开实例，取得可直接编辑的路径。用 `Print(Names(instance))` 检查后，`Update(Names(instance).named.Title,{content:'项目'})` 只修改该实例的标题。变体切换后重新查询路径。`design_context` 和 `Libraries()` 的组件目录列出变体轴和插槽。

[组件](../src/workspace/design-components.ts)用 `reusable:true` 标记。`Copy(card,home)` 与 `Insert(home,{type:'ref',ref:card})` 都创建联动实例。`Update(instance+'/Title',{content:'项目'})` 改一个实例，`Insert(instance+'/'+slotId,spec)` 填充母版中的空容器，`slot:[]` 表示不限定推荐组件。`descendants` 中带 `type` 的条目替换整个子树，只传 `children` 则替换一组子节点。变体组用 `type:'variants',reusable:{size:['sm','lg']}` 声明选项，子组件用 `reusable:{size:'lg'}` 指定匹配条件，实例用 `variant:{size:'lg'}` 切换。`Update` 可同时切换变体、用 `null` 移除旧覆盖和添加新覆盖。`Libraries()` 列出同任务其他设计的组件。`Import(doc,id)` [复制组件和依赖](../src/workspace/design-library.ts)，`Link(doc,id)` [链接组件](../src/workspace/design-links.ts)，源稿更新时同步，源稿不可用时保留嵌入内容。`Unlink(master)` 解除关联。

[主题变量](../src/workspace/design-variables.ts)先按父级主题选值，再参与[布局](../src/workspace/design-layout.ts)。`SetVariables({ink:{type:'color',value:[{theme:{mode:'light'},value:'#172322'},{theme:{mode:'dark'},value:'#FAFAFA'}]}})` 声明两个模式。设置 `theme:{mode:'dark'}` 后，容器和子层的 `fill:'$ink'` 随之切换。`GetVariables()` 返回变量和主题。`Get(home,{viewportWidth:390})`、`CheckLayout(home,[390,768])`、`TakeScreenshot([home],{widths:[390,768]})` 和 `Play(home,steps,{viewportWidth:390})` 在指定宽度重排，保留原稿尺寸。

[图形绘制](../web/assets/prototype/paints.js)支持多层填充、渐变、图片、描边、投影、模糊和遮罩。普通图层沿用 CSS 样式，需要矢量绘制或路径遮罩时才创建 SVG 节点。[几何](../web/assets/prototype/geometry.js)处理矢量路径、圆弧和多边形。`Assets()` 列出当前任务的图片附件和产物。图片产物路径相对于任务的 `artifacts/` 目录，可直接传给 `fill.url`，如 `Insert(home,{width:640,height:400,fill:{type:'image',url:'./hero.png',mode:'cover'}})`。也支持 `attachment:<uploadId>`、已导入的图片 ID 和公开 HTTPS 图片。`Assets('info')` 查看服务。`Generate('stock',id,query,{provider:'pixabay'})` 在现有图层填图。`Generate('ai',id,prompt)` 使用已配置的生成服务。

[图片回执](../src/workspace/design-media.ts)的 `mediaPending` 只统计 `pending` 请求。失败时 `images[]` 返回 `status:"failed"`、原因和受影响的节点。若目标仍指向本次请求，恢复其原底色、颜色变量或原图及署名。等待期间用户改过的填充会保留。

配置的 Images 接口返回 HTTP 错误时，[服务适配器](../src/workspace/design-providers.ts)最多读取 16 KiB 错误正文，等待上限为 1.5 秒。[错误诊断](../src/workspace/design-image-error.ts)在本次 `images[]`、`failedReplacements[]` 或 `artwork[]` 记录中附加 `diagnostic`，保留原来的 `error` 字符串。`status` 为 HTTP 状态码，`message` 为本地生成的安全摘要。优先按已识别的 `code` 解释原因，再看 `type`。可选的 `requestId` 和 `retryAfterSeconds` 来自响应头。请求 ID 与原始错误正文不写入设计文件。仅有 429 时不推断余额或限速原因。

[图库设置](../src/dashboard/stock-settings.ts)使用 `GET /api/stock-settings` 读取状态，`POST /api/stock-settings` 每次修改一家，例 `{services:{unsplash:{apiKey:"…",enabled:true}}}`。`{enabled:false}` 保留密钥，`{clearApiKey:true}` 单独清除。图库凭据保存在宿主凭据库，接口只返回状态。设置入口在「工具 → 图库」，和「联网搜索」独立。[窗口访问](../web/assets/controllers/computer-use.js)在「通用」中管理。仅在本机的「通用」页可见且仍需授权时[轮询](../web/assets/ui/visible-poll.js)系统权限。

[创意图层](../src/workspace/design-artwork.ts)支持 `Generate` 的 `stock`、`ai`、`svg`、`icons`、`vectorize-image`、`remove-background` 和 `replace-background`。SVG 和图标可将服务返回的位图描摹成路径。背景操作将清理元数据后的图片发送至已配置的图像编辑端点。`LoadFont("Chivo","google",900)` 通过[字体加载器](../src/workspace/design-fonts.ts)下载拉丁字体子集，内嵌到设计文档。

[图片服务](../src/workspace/design-providers.ts)按 `pexels`、`unsplash`、`pixabay`、`wikimedia` 顺序尝试已启用且凭据可用的图库。指定 `provider` 只查询该家，省略或 `auto` 才自动切换。`Assets('info').services.stock` 列出可用 ID。[图库适配器](../src/workspace/design-stock.ts)保留 Unsplash 的原始 CDN 链接和作者主页，写入设计后才通知选用。Pixabay 搜索结果在宿主私有缓存中保留 24 小时，选中后嵌入图片。检查图层可查看署名。宿主限制下载目标和重定向。

[图片设置](../src/runtime/image-settings.ts)和模型设置共用配置文件锁，在每次设计调用开始时读取。`POST /api/model-settings/image` 接受 `{profileId}`，空字符串关闭，其他值引用已有兼容 OpenAI Images 的 API 供应商。生图使用所选连接的 `/images/generations`，失败不切换到其他模型或自动重试。服务可返回 `data[0].b64_json` 或公开图片 URL。

[素材处理](../src/workspace/design-media.ts)先保存含占位的布局，在锁外获取图片，写回时检查文档、节点和填充标识。PNG、JPEG、WebP、AVIF 输入上限为 12 MiB 和 3200 万像素。宿主解码压缩后按内容去重，内嵌素材总量上限 32 MiB。打开文件时直接读取嵌入数据，Unsplash 图片从 `images.unsplash.com` 在线显示。服务不可用时返回原因，单独替换目标图层即可。

[导出](../src/workspace/design-export.ts)读取当前批次最终场景。`Export([home],'png','./images',{scale:2})` 以图层 ID 命名图片，另可选 `jpeg`、`webp` 和 `svg`。`Export([home,atlas],'pdf','./review')` 生成多页 `review/export.pdf`。`Export(page,'html-css','./preview.html')` 或 `html-tailwind` 生成网页，传入相互跳转的所有画板即可离线点击。产物目录相对当前任务，同路径文件保留，导出回执列出结果和错误。存在未完成内容时返回 `exportWarning`。网页与画布共用[交互实现](../web/assets/prototype/interactions.js)，[播放器](../web/assets/prototype/player.js)随构建打包。

`design_help({topic:'icons',query:'mail'})` 查询图标名。[名称解析](../src/kit/prototype/icons.ts)优先使用指定图库，默认 Lucide，找不到时跨库查找，最后使用方形占位。检查 `warnings` 并按 ID 更正。Material Symbols 的 `weight` 范围为 100 到 700。

[构建脚本](../scripts/prototype-icons.mjs)给远端工具提供名称索引，给桌面[画布](../web/assets/prototype/icons.js)按每组 64 个图标准备本地图形。Lucide、Feather、Phosphor 用 SVG 符号，Material Symbols 在构建时提取轮廓和可变粗细的坐标差值。画布仅按需加载本地资源，应用界面仍使用[自绘图标](#自绘图标)。

[裁剪规则](../src/kit/prototype/layout.ts)同时用于命中、显示和布局检查。自动布局的容器默认显示溢出内容，可用 `clip:true` 裁剪。画板始终裁剪。`layoutIssues` 列出新增或加重的越界、文字截断和明显重叠。忽略隐藏图层、阴影和部分装饰出血。[对比度与选中态检查](../src/workspace/design-accessibility.ts)提示可判定的低对比度文字及互斥页签的状态歧义。提示保留在检查结果中，不阻止文件保存。

[预览浏览器](../src/workspace/prototype-browser.ts)按工作区串行截图，同轮复用 Chromium 进程，每次请求使用独立的离线上下文。等待和渲染共限时 12 秒。空闲 10 秒、当前轮结束或会话关闭时回收进程。取消截图立即返回，轮次结束和会话关闭会等候正在启动或关闭的浏览器退出。离线预览页为场景提供独立的 `AbortSignal`，页面关闭时结束监听。截图时加载[画布渲染入口](../web/assets/prototype/snapshot.js)，只允许构建出的本地脚本、字体、样式和图标。宿主在截图或导出时按目标范围提供经校验解码的 Unsplash 图片，离线浏览器不会直接联网。[服务器包](../scripts/stage-server.mjs)随附渲染资源。截图仅读取设计画面。图像输入或渲染不可用时，`visualCheck` 说明降级原因，文件和布局检查结果仍可用。

[生成预览](../web/assets/prototype/streams.js)通过 SSE 匹配 `enable_tools` 对 `design` 的显式请求与同一调用的成功结果，随后展开画布。复用已启用的工具时，由 `design_execute` 开始事件触发。手动打开的空画布同步进入准备状态。自动展开后，首次预览要等保存回执与产物索引匹配，两者都提供内容摘要时还要核对摘要。连续保存同一份设计时，以最新回执为准。本轮没有保存就结束且会话中已有旧稿时，自动展开的画布收起。每轮最多自动打开一次画布。用户在首批保存前关掉画布时，用已发送的消息 ID 关联稍后到达的运行事件，避免同一轮再次弹出。[会话历史](../src/runtime/conversation-history.ts)在工具中断时保留最后一次成功写入的回执。[已挂载的画布](../web/assets/prototype/live-scene.js)按图层 ID、类型和父节点复用控件，按新稿同步图层顺序。画板扩高和新增图层可以在同一批更新。[绘制光标](../web/assets/prototype/design-cursor.js)按批次展示新画板和图层。正常完成时让最后一批绘制收尾，停止时立即显示已保存的内容。再次打开成品不重播。已打开的同一稿件若先收到文件索引，按内容摘要的变化识别新一批保存。

会话顶部从左到右依次为设计稿、文件、交付视图三个图标。[面板控制器](../web/assets/controllers/work-panels.js)为分栏和放大画布共用一份面板顺序，按当前打开的面板显示标题和浮层。[分栏尺寸](../web/assets/controllers/panel-widths.js)按目录和收起栏占用后的可用宽度决定是否叠放。宽窗口下交付视图和文件共用右栏。交付视图独立显示时沿用右栏的分隔线和栏宽。外层网格为会话和收起栏预留空间，窗口变宽时恢复用户选定的栏宽。放大画布后，交付视图和文件共用一份浮层宽度，分栏宽度单独保留。窄窗口下会话和画布也按标题切换。切换时保留内容节点，后层不接收输入。[画布开合](../web/assets/controllers/design-size.js)或右栏进出时，会话、画布和右栏的网格列从当前宽度一起过渡，[会话布局](../web/assets/controllers/conversation-layout.js)保留阅读位置。并排打开画布时，超过三屏的会话正文按目标栏宽换行一次，沿原来的左边缘移动到新位置。标题和输入框仍随分隔线调整宽度。文件阅读器原先占用目录位置时，目录和会话左边缘一起移入。动画中跳到另一段内容时，按跳转时的栏宽定位目标行。会话标题随分栏进出时，目标行保持在阅读区内的相对位置。放大和还原画布时只测量起止位置。分栏开合时，目录底色盖住会话左边框和阴影。放大画布时，裁剪边缘到达目录的同一帧，目录遮罩换成画布底色，再淡出以显露下方的点阵和画板。还原时按相反顺序收回，保留文件和交付视图的当前开关状态、前后顺序和分栏宽度。直接关闭放大的画布时，[设计稿面板](../web/assets/controllers/design-panel.js)从下向上收起画布及延伸到目录下方的画面，露出会话和目录底色。右侧浮层随分隔线回到分栏。再次点击设计稿图标可从当前帧反向展开。见[面板过渡回归](../e2e/work-panels.spec.js)。放大时，[侧栏收放](../web/assets/controllers/sidebar-fold.js)用同一组起止坐标带动画板和工具栏，途中再次点击可反向播放。[画布视口](../web/assets/prototype/viewport.js)把绘制范围延伸到会话目录下方。[画布样式](../web/assets/styles/work/prototype-canvas.css)将点阵铺在画板后面，目录下方的画面统一叠加半透明底色，沿顶部面板的圆角裁剪。目录仍接收点击，适应窗口和小地图以未遮挡的区域为准。

[设计稿面板](../web/assets/controllers/design-panel.js)和[文件阅读器](../web/assets/controllers/reader-tools.js)各自管理预览请求、阅读位置和焦点。以首次加载的会话交付物索引为基线，后续新建或更新的文件显示橙点。从顶部打开优先选择最新未读稿，[画布预览](../web/assets/prototype/preview.js)成功挂载或原位更新后清除对应文件的提示。

[会话渲染](../web/assets/controllers/conversation-rounds.js)根据回执里的文档 ID、产物 ID、相对路径核对当前任务和所有者。同一轮相同文档只显示一张卡片，已有文件立即可打开。回复结束后卡片位于正文与操作栏之间。[正文中的设计稿链接](../web/assets/markdown.js)保留可点击的标题，点开后按当前会话的文件索引定位设计稿。重开旧消息的链接时读取当前文件。会话已有设计稿时，指针停留在设计稿按钮上或按钮保持焦点到下一帧，且画布仍关闭，才预载本地画布模块。直接点开时，模块和文件在面板展开后并行加载。大文件可由[读取器](../web/assets/prototype/reader.js)提前启动一个 Worker，展开前不传入稿件数据，空闲 10 秒后释放。画布样式首次成功加载后留在当前页面复用。

打开已保存的稿件时，[面板](../web/assets/controllers/design-panel.js)用索引里的稿名和画板数绘制标题栏，保留放大和关闭操作。中央小片点阵用固定遮罩和移动的径向渐变形成光波，由[动效控制器](../web/assets/ui/motion.js)按可见性启停。展开动画结束后重新确认当前选择，再读取文件、校验和挂载图层。命中缓存也等面板展开。中途放大时跟随新的尺寸动画，关闭或切换会话会取消等待。减动模式或没有入场动画时直接加载。[画布](../web/assets/prototype/space.js)在内容就绪时立即淡入，沿用原有标题栏，淡入结束后移除占位点阵。

打开已保存的稿件时，长度达到 1,048,576 个 UTF-16 码元的 JSON 交给[读取线程](../web/assets/prototype/reader-worker.js)解析和校验。线程将较大的 PNG、JPEG、WebP 内嵌图片转成 Blob，返回前移除对应的 Base64 字符串。着色器和网格渐变采样保留原始数据。[填充绘制](../web/assets/prototype/paints.js)按文档和素材键绑定本次预览的对象 URL，创建失败时从原文件恢复图片，取消、关闭或加载失败时释放 URL。

[图层绘制](../web/assets/prototype/scene-view.js)对超过 480 层的已保存稿件分批插入节点，单块长画板也分批处理。使用 Blob 的图片稿首次打开和重开时都按约 200 层分批，显示前再等一帧完成布局。超过 2000 层的已保存稿件先显示预览，真实图层在预览下按每批约 200 层和 3 毫秒的预算准备。

预览先行时，[轻量预览](../web/assets/prototype/light-preview.js)按当前可见范围从文档中均匀抽取较大图层，沿用现有 `draw()`、祖先结构和真实[画布视口](../web/assets/prototype/viewport.js)的相机镜像，不新增渲染器。真实图层放在单容器 `opacity: 0` 和 `clip-path` 下并保持逐批布局，准备期用 `data-preparing` 只隐藏容器内可聚焦控件的可见性，让输入、按钮和带 `tabindex` 的元素离开 Tab 序列。图层准备好、视口定位后，在同一帧移除预览并显露真实画布，不叠加第二层淡入。关闭面板、反向或切换稿件会取消准备任务。

关闭画布时，[最近的场景](../web/assets/prototype/light-preview.js)最多保留一份已校验的文档和可复用的场景图，30 秒后释放。按原文每个 UTF-16 码元 2 字节估算，单份上限 32 MiB，计入[文件缓存预算](../web/assets/controllers/file-cache.js)。重开时核对后端、会话、路径、稿件 ID 和内容摘要。切换会话、文件更新或清空缓存会使它失效。带显隐切换的稿件重建场景图。嵌入字体随文档复用，关闭时从页面注销。

轻量预览可在关闭时留给同一视口复用。[预览缓存](../web/assets/prototype/light-preview.js)按 LRU 保留最多 3 份，键包含文件摘要、后端、会话、稿件、视口尺寸、相机和窗口布局。包含网页、输入控件或临时对象 URL 的预览不缓存。未命中时按当前视口重建轻量预览。回归见[预览单测](../test/light-preview.test.js)和[浏览器预览用例](../e2e/prototype-preview.spec.js)。

分栏变化时，[输入框](../web/assets/controllers/composer-layout.js)直接使用浏览器通知的尺寸判断是否需要恢复布局。分栏复用[预览宽度控制](../web/assets/controllers/artifact-drawer-resize.js)，拖拽范围覆盖两栏间隙，画布和文件分别为会话保留至少 320 和 400 像素。样式加载失败后清除失败的样式表，点击卡片可重试。

画布的「检查图层」读取当前场景几何与图层样式，沿父级查找生效的组件和主题。编译时将实例路径、变体和变量名写入场景的 `designInfo` 字段，检查器不执行设计脚本。

[评论消息](../web/assets/prototype/messages.js)携带文件路径、文档 ID、画板和图层 ID 或画板内框选范围。暂存评论按后端、会话与文档保存在本机，发送走会话或插话通道，服务接受后清空这一批。只允许改动标注过的画板，比较作者节点和展开的结果，检查共享组件和变量的影响。回看时按图层定位，目标消失时保留原文并标注。点[稿名](../web/assets/prototype/library.js)可切换设计。[画布](../web/assets/prototype/space.js)保留工具模式，编辑评论或在原型文本框输入时推迟更新，结束编辑后同步。[视口](../web/assets/prototype/viewport.js)在全览时适应画板范围的变化，手动平移或缩放后保留用户视角。

[作画光标](../web/assets/prototype/design-cursor.js)只回放已保存的图层。每批从可见区域选取分散的起点，按距离分配附近图层。画板自动适应时以缩放完成后的可见区域和比例选择起点，手动平移或缩放后以当前视角为准。起点充足时随机使用 4 至 6 个光标，[颜色](../web/assets/prototype/pointers.js)从整个色相环分区随机选取。绘制新建的大块矩形时，光标从左上角拖出边框。其余图层宽或高达到 180 时用裁剪涂出，小图层点击弹出。新批次到达时合并剩余笔画。如果移动中的光标原本指向的图层被替换，光标先移到下一个有效图层再落笔。改稿时旧样子留到光标画上新样子为止。停止、失败、关闭画布、启用「减少动态效果」，以及操作控件、选中评论目标或重新开始，都会立刻显示全部图层并移除光标。

[画板渲染](../web/assets/prototype/scene-view.js)在 8 块以内保留全部画板，超过时按视口和移动方向预加载。控件状态独立于画板节点保存，`updateBoard(id)` 可单独刷新已挂载的画板。

### Queen 交互回复

仅 Queen 的 [Markdown](../web/assets/markdown.js) 启用交互块。[构建脚本](../scripts/build-web-assets.mjs)保留 `queen-genui.js` 和 `queen-jsx-sandbox.js` 两个固定的按需加载入口，使已打开的开发窗口在重新构建后也能首次打开历史卡片。普通会话和普通 JSX 围栏仍展示代码。模型通过 [ui_reference](../agent/brain/ui-reference.ts) 按需读取用法。

- `ui` 使用严格 JSON。[渐进解析](../web/assets/genui/spec.js)展示已完整的组件，围栏结束后才允许发送。[渲染](../web/assets/genui/render.js)负责变量、表达式和图表，新增组件写在[展示](../web/assets/genui/parts-display.js)或[控件](../web/assets/genui/parts-control.js)里。定稿、换主题和恢复历史时，[视图](../web/assets/ui/genui-blocks.js)保持区块身份与控件值。
- `POST /brain/messages` 及对应的分话题接口可随消息提交 [choice](../agent/brain/incoming.ts)。按原回复、区块和按钮组去重。排队中用 `pendingChoices` 同步，出队后随 `message.source.choice` 持久化。重连时先恢复已选记录，再对照队列。
- `queen-jsx` 仅作本地演算。[沙箱](../web/assets/genui/jsx-sandbox.js)在完整围栏可见时启动 [Worker](../web/assets/genui/jsx-worker.js)。解析和 QuickJS 执行都在 Worker 中，虚拟机不调用宿主。[页面](../web/assets/genui/jsx-dom.js)只创建允许的元素和属性，演示不能给 Queen 发消息。

修改交互块时跑[组件测试](../test/genui.test.js)和[浏览器用例](../e2e/genui-interactive.spec.js)，覆盖流式定稿、联动、重连、键盘和隔离。

## 日常修改流程

1. 从[代码地图](#代码地图)确认复现路径、负责模块、直接消费者和已有测试。跨目录修改读各自的 `AGENTS.md`。先复现，再修改负责该行为的模块。
2. 持久格式、HTTP、事件和 IPC 改动同时核对写入端、读取端和旧数据。明确迁移与恢复策略。异步行为检查取消、重复送达、迟到结果和退出恢复。
3. 按[改动范围](#检查命令)选择检查，按[文档约定](#文档约定)更新对应说明。提交时写清问题与结果、影响模块、实际命令、失败、跳过和未验证范围。

### 跨平台改动的分工与交接

共享业务逻辑和页面只维护一份实现。系统差异放在桌面宿主、平台工具或驱动里。纯策略测试可在任一支持的开发环境运行，安装包在目标系统和架构构建。

交接时确认接收方能取得同一提交，记录 SHA、平台、架构、命令、产物和结果。标题栏、权限、输入、签名、安装与升级在具备对应能力的环境验证。覆盖表见[桌面平台覆盖](testing.md#桌面平台覆盖)。

## 检查命令

默认从最贴近改动的测试开始。用例筛选、隔离方式和专项测试见[测试指南](testing.md#日常跑测试)。

| 验证场景           | 运行方式                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------- |
| 仅修改文档         | `npm run check:docs` 和 `npm run format:check`，检查本地链接、锚点和改动文件的格式                      |
| 指定行为           | `npm run test:unit -- --file test/artifact-store.test.js`。可重复 `--file`，也可改用 `--match artifact` |
| 日常行为改动       | `npm run verify` 构建运行时和 Web，执行静态检查与发版执行器自测                                         |
| 大范围改动或发版   | `npm run verify:full` 完整构建，执行静态检查、执行器自测和确定性 Node 回归                              |
| 页面或桌面流程     | `npm run test:browser` 完整构建后运行 Playwright                                                        |
| 已构建的桌面目录包 | `node scripts/desktop-smoke.mjs --basic` 在当前系统做冒烟检查。macOS 扩展验收用 `npm run test:desktop`  |
| 发布验收           | `npm run test:release -- --list` 列出分组、平台要求和手工项，再按[发版验收](testing.md#发版验收)执行    |

[verify](../scripts/verify.mjs) 的轻量和完整模式都可加 `-- --list` 预览步骤。`npm run check:source` 检查私有配置、凭据、个人路径和生成文件。

`npm run test:release` 默认复用确定性用例。用 `npm run test:release -- --native` 加入当前系统的原生测试，追加 `--packages` 构建当前平台安装包。真实模型、系统授权和干净安装分别记录证据。

### Lint 规则

单独运行 `npm run lint` 或 `npm run check:extensions` 前先运行 `npm run build:runtime`，让 Pi 扩展引用的类型与源码一致。`npm run check:js` 的文件范围见 [tsconfig.checked-js.json](../tsconfig.checked-js.json)。

[ESLint](../eslint.config.mjs)检查依赖方向、丢弃错误、无效条件、多余断言和异步误用。只有 `ENOENT` 才按文件缺失处理，可用 [whenMissing](../src/platform/missing-file.ts)。解析错误与权限、I/O 故障分别处理。后台错误没有调用方接收时写日志。[例外基线](../eslint-suppressions.json)保持为空，必要的逐处例外写明依据。

[格式检查](../scripts/format.mjs)默认选中相对 HEAD 的已暂存、未暂存和未忽略的新文件。在干净工作树上设置 `FORMAT_BASE` 以检查基线到 HEAD 的变动。例如，检查最近一次普通提交可用 `FORMAT_BASE=HEAD^ npm run format:check`。全仓检查用 `npm run format:check:all`。

## 分支和合并

长期分支为 `main`。功能和修复使用临时分支，合并用 `git merge --no-ff`。核对合并结果与验证过的内容，重新构建。临时分支的合入与清理见[贡献约定](../CONTRIBUTING.md)和[本地验证与交付](../AGENTS.md#本地验证与交付)。用户版本由固定 tag 和 Release 标识。

[常规 CI](../.github/workflows/test.yml) 在 PR 和推送到 `main` 时执行桌面策略测试与 `npm run check:ci`。[桌面冒烟](../.github/workflows/desktop-smoke.yml)按路径、计划或手动触发，在三种目标系统检查目录包。Windows 另验安装路径和代码更新回退。

## 打包和发布

Claude SDK 使用本机的 `claude`。[npm 覆盖项](../package.json)以无可用版本的范围排除 SDK 声明的每个可选平台包。`package-lock.json` 里 SDK 条目的 `optionalDependencies` 也要去掉，否则 npm 11 的 `npm ci` 会报 `Missing … from lock file`。升级 SDK 后重新检查这两处，锁文件中不应出现 `claude-agent-sdk-*` 平台包，并分别用 npm 10 和 npm 11 运行 `npm ci`。桌面和服务器版共用[排除规则](../scripts/unused-files.cjs)防止打包残留副本，保留其他包的可选依赖。

先确定要验证的是本地目录包、安装与升级，还是公开发版。各平台在目标系统和架构上执行 `npm ci`。支持范围以[安装说明](../README.zh-CN.md#安装)和对应版本的验收记录为准。

### 桌面包

`npm run desktop:pack` 在 `.tmp/release/` 生成目录包。`npm run desktop:dist` 生成当前系统的分发文件。命令分派见 [package-desktop.mjs](../scripts/package-desktop.mjs)。

| 目标        | 目录包入口                   | 分发文件                                               |
| ----------- | ---------------------------- | ------------------------------------------------------ |
| macOS arm64 | `mac-arm64/Formicand.app`    | `release/` 下的 DMG、主应用与 Queen 各自的更新 ZIP     |
| Windows x64 | `win-unpacked/Formicand.exe` | `.tmp/release/` 下的 NSIS 安装程序，组合安装包需另构建 |
| Linux x64   | `linux-unpacked/formicand`   | `.tmp/release/` 下的实验版 AppImage                    |

**macOS。** [测试标识](../scripts/mac-package-identity.mjs)用于 `desktop:pack`、未设置 `RELEASE_TAG` 的 `desktop:dist` 和单独执行的 `npm run agent:package:mac`。测试 DMG 中两个应用分别显示为 Formicand Test 和 Formicand Queen Test。测试标识不隔离数据，另设 `FORMICAND_DESKTOP_DATA` 和 `FORMICAND_AGENT_HOME`。

`npm run desktop:install` 会替换并启动本机主应用，保留正式标识，默认目标为 `/Applications/Formicand.app`。指定其他位置可追加 `-- --destination "$HOME/Applications/Formicand.app"`，父目录须已存在。[安装器](../scripts/install-mac.mjs)在同卷暂存，检查签名、版本和[进程归属](../scripts/mac-install-runtime.mjs)，等工作空闲再切换。新窗口及后端就绪后才清理旧包，启动失败时尝试恢复。该命令不打包 Queen。

**Windows。** 在 `npm run desktop:dist` 后运行 `npm run agent:package:windows`。[组装脚本](../scripts/package-windows-setup.mjs)生成主应用与 Agent 二合一的 `Formicand-<版本>-win-x64-setup.exe` 和 Agent 独立安装包 `formicand-agent-<版本>-win-x64-setup.exe`。主应用的 `-win-x64.exe` 供单独安装和完整更新使用。发布页的下载表同时列出三者。主应用优先用系统自带的 `tar` 解压。系统的 `tar` 不支持 LZMA 时改用 NSIS 插件，目标目录为空就直接解压到位，非空才先解压到临时目录再复制。改动安装流程时同步检查 [NSIS](../scripts/windows-nsis/)、[Agent 安装](../scripts/windows-setup/install-agent.ps1)与[浏览器宿主注册](../scripts/windows-browser-handoff.nsh)。

三个安装包共用一个[安装窗口](../scripts/windows-setup/window.cs)。双击安装包（不带任何参数）时，[接入脚本](../scripts/windows-setup/window.nsh)释放并打开窗口，窗口再用 `/S` 重新运行同一个安装包，二合一另加 `--only=formicand` 或 `--only=queen`，一次装一个。自动更新、`/S` 和 `/D=` 带参数，不经过窗口，窗口打不开时退回 NSIS 自己的页面。改动时注意以下几点。

- **安装位置**由窗口用 `/D=` 传给安装包，放在最后且不加引号。二合一传两个应用的上级文件夹，单独包传应用自己的文件夹。不带 `/D=` 的安装和更新沿用注册表里 `InstallLocation` 记的位置。
- **移动位置**先在新位置装好并核对，再删旧的，中途失败就留在原处。快捷方式、任务栏固定、登录启动、PATH 和浏览器登记都要跟着改。其他代码要找已安装的应用时，读注册表，不要假定默认位置。

- **进度**取安装进程及其子进程实际写入的字节数，与打包时记下的解压后大小和临时文件大小相比。空间检查用同一组数字。
- **失败原因**由退出码和日志说明。11 表示程序没停下来，其余提示查看 `%TEMP%\Formicand-setup.log`。安装脚本新增失败分支时，用 `formicandSetupLog` 写明原因。
- **编译**由[构建脚本](../scripts/build-setup-window.mjs)调用系统自带的 C# 5 编译器完成。界面字体从桌面端的字库转成 TrueType，只保留窗口源码里出现的字。
- **看界面**时运行 `build\formicand-setup-window.exe --render=<目录>`，把中英文、深浅色的每个状态画成 PNG。[点击验收](../scripts/windows-setup-window-smoke.ps1)在干净的 Windows 上选位置安装、移动、更新再卸载，逐步截图，CI 会对主应用单独包运行一次。加 `-Previous <旧版安装包>` 改为从旧版移动。

**依赖与许可。** 桌面、Queen 和服务器版均随包带上[项目许可](../LICENSE)与[第三方声明](../THIRD_PARTY_NOTICES.md)。[文档站](../scripts/docs-site.mjs)从 `LICENSE` 首行读取许可页标题。主应用按[依赖清单](../scripts/package-dependencies.mjs)归档 JS 包。Pi、原生组件和外部工具需要保留可访问的真实路径。依赖里运行时用不到的文件统一写在[裁剪清单](../scripts/unused-files.cjs)，桌面、Queen 和服务器版共用。往清单里加规则前，先确认没有代码引用这些文件。随包浏览器的语言包全部保留，网站靠它得知系统语言。核对桌面与 Queen 各自的运行时依赖、随包浏览器和对应许可。

### 服务器版与命令安装的 Queen

在 Linux x64 / arm64、macOS arm64 或 Windows x64 上依次运行以下命令。

```sh
npm run build:runtime
npm run build:web-assets
npm run server:package
```

[打包脚本](../scripts/package-server.mjs)默认同时打出 [formicand-server](../scripts/stage-server.mjs) 和 [formicand-agent](../scripts/stage-agent.mjs)。只打一个可追加 `-- formicand-server` 或 `-- formicand-agent`。产物和 SHA-256 在 `.tmp/release/`，Windows 为 ZIP，其他平台为 tar.gz。包中包含 `node/` 与 `app/`，Windows 还带[守护程序](../src/kit/install/native/windows-keeper.cs)。

- **安装。** 服务器版的 [sh](../scripts/server-install.sh) / [PowerShell](../scripts/server-install.ps1) 和 Queen 的 [sh](../scripts/agent-install.sh) / [PowerShell](../scripts/agent-install.ps1) 复用[安装逻辑](../src/kit/install/setup.ts)与[版本目录](../src/kit/install/versions.ts)。安装脚本可用 `FORMICAND_VERSION` 或 `FORMICAND_AGENT_VERSION` 指定版本。已有同产品桌面版时先核对安装与数据归属。
- **常驻。** [Linux](../src/kit/install/systemd.ts) 用 systemd 用户服务，[macOS](../src/kit/install/launchd.ts) 用 LaunchAgent，[Windows](../src/kit/install/windows.ts) 用登录启动的守护程序。服务重启要允许接管执行中的任务。卸载移除程序、命令和服务，保留用户数据。
- **升级。** [更新器](../src/kit/install/updater.ts)核对更高版本、平台和校验值，等待空闲再切换。命令安装先执行新版 `self-check`，保留 `previous`，切换 `current`。排查反复崩溃时对照[试运行记录](../src/kit/install/trial.ts)、[服务恢复](../src/kit/install/supervisor.ts)和[数据格式](../src/server-edition/data-format.ts)。服务连续运行两分钟后确认新版本。数据格式已变化时禁止自动退回旧版本，见[升级回归](../test/update-trial.test.js)。

### 品牌图标校验

[主应用](../web/assets/brand/formicand-icon.png)与 [Queen](../web/assets/brand/queen-icon.png)各用一张透明背景的 1024 × 1024 PNG 母版。应用图标的验收对象是最终分发文件。界面内的 SVG 见[品牌标志与设计稿](#品牌标志与设计稿)。

- [Mac 校验](../scripts/mac-release-icons.mjs)从母版重建 ICNS，读取最终 DMG 和两份更新 ZIP，核对应用标识、`Info.plist` 与实际图标。构建记录保存母版和 ICNS 的 SHA-256。上传前与发版提交再次核对。
- [Windows 和 Linux 校验](../scripts/desktop-release-icons.mjs)读取安装程序的全部图标尺寸及 AppImage 的桌面入口、图标链接与 PNG。Windows 组合包使用主应用图标，Agent 独立包使用 Queen 图标。

### 发版步骤

1. **定范围。** 按[贡献约定](../CONTRIBUTING.md#pr审阅与发布)和[发版验收](testing.md#发版验收)核对支持平台、通过项、失败项及待验收项。已公开的 tag 和附件保持不变，任何分发内容变化都用更高版本。
2. **更新文档和版本。** 对照上一公开版本到当前候选的变化，按[交付约定](../AGENTS.md#本地验证与交付)更新[产品说明技能](../.pi/skills/formicand-docs/SKILL.md)。将 `VERSION` 设为本次版本号（不带 `v`），用 `npm version "$VERSION" --no-git-tag-version` 同步清单和锁文件，连同代码、文档提交。
3. **启动构建。** 把通过检查的提交推送到 `main`，再手动运行[发版工作流](../.github/workflows/release-mac.yml)：`gh workflow run release-mac.yml --ref main -f version="$VERSION"`。默认构建所选分支的最新提交，指定其他提交时加 `-f commit=<完整提交号>`。[元数据校验](../scripts/release-metadata.mjs)要求填写的版本、包版本、锁文件与检出提交一致。`0.x` 和含预发布后缀的版本标为 Pre-release。
4. **生成草稿。** 草稿只记录提交号，[不打标签](../AGENTS.md#持续集成与发布)。GitHub 上已有这个版本的标签但没有公开版本时，工作流会停下并提示删除。默认构建全部平台，加 `-f all_desktop=false` 只构建 Mac。工作流核对各平台构建记录和校验值，再由[草稿脚本](../scripts/release-draft.mjs)上传。内部 Mac 测试另用 [Internal Mac package](../.github/workflows/internal-mac.yml)。
5. **复核后发布。** 检查草稿的版本、Pre-release 标记、附件、签名与校验文件、升级步骤和已知限制。发布前从草稿 Assets 取包验收，确认后手动发布，GitHub 会在草稿记录的提交上创建 `v<新版本>` 标签。公开版本不可覆盖。

**本地发版与草稿上传。** [release:local](../scripts/release-local.mjs) 要求工作区干净，并以当前提交构建。上传草稿前，先把该提交推送到 GitHub。`npm run release:local -- "v$VERSION"` 在 Windows / Linux 上准备当前平台的桌面附件，在 macOS arm64 上会检查并上传 GitHub 草稿。仅生成本地分发文件时用 `npm run desktop:dist`。

**签名。** Mac 测试可用 ad-hoc，公开构建要符合[签名策略](../scripts/mac-signing.mjs)。固定证书模式检查 [Formicand Release 的指纹](../scripts/mac-release-certificate.json)，使用 `FORMICAND_MAC_SIGNING_IDENTITY`，必要时指定 `FORMICAND_MAC_SIGNING_KEYCHAIN`。更换证书会影响现有安装的升级和系统授权。固定自签名、未公证的版本要明确说明。Windows 正式版校验 Authenticode 和时间戳，无证书的预发布版注明未签名。

**发布说明。** 参照仓库中的 `.github/RELEASE_TEMPLATE.md` 和[版本示例](releases/0.2.0.md)撰写 `docs/releases/<版本>.md`。「本版变化」前 1 至 3 条用于应用内展示，升级提醒和已知限制放在下载区之前。[产物脚本](../scripts/release-artifacts.mjs)用 `{{DOWNLOADS}}` 和 `{{BUILD_LINKS}}` 插入下载、源码和校验链接。已有草稿默认保留人工编辑的正文，手动选择 `replace_notes` 才会覆盖。

### 桌面更新与回退

[版本选择](../desktop/release-updates.cjs)只提示更高的已发布版本，含预发布版。[更新偏好](../desktop/update-preferences.cjs)记录自动下载和跳过版本。[重启检查](../desktop/update-lifecycle.cjs)以本机后端为准，页面上的任务列表用来提示进度。更新、重启服务和移动数据都在保存文档与草稿前后核对任务，第二次确认空闲才释放窗口操作会话。释放后、停机前再检查一次，避免中断期间启动的任务。暂停任务仍有回合在执行时继续等待，旧后端缺少 `turnActive` 时逐项核对运行状态。

- [Mac 更新](../desktop/mac-release-update.cjs)检查安装位置、版本、校验值和签名身份。不能安全替换时引导到发布页。
- Windows 运行时指纹兼容时可用[代码包](../scripts/windows-code-package.mjs)更新，另查 [CAB 下载和校验](../desktop/windows-code-update.cjs)与[试运行状态](../desktop/windows-release-state.cjs)。版本指针按桌面数据目录区分。新版连接后端并确认输入界面就绪后才清理上一版，试运行失败回退。系统可能显示基础安装版本，应用「关于」显示运行中的代码版本。
- Linux 核对 AppImage 及更新元数据。平台支持、签名和原生安装结果分开记录。

## 文档约定

每条规则只在一处维护，其他文档用相对链接引用。修改功能、命令、配置、路径或接口时，在同一改动里按最终实现更新说明和示例，删除失效步骤。示例使用占位符和通用路径。未完成范围与下一步留在开发记录。

- **产品操作** 同步[中文](guide.md)和[英文](en/guide.md)手册及[产品说明技能](../.pi/skills/formicand-docs/SKILL.md)。浏览器、窗口操作、CUA 脚本与恢复的英文正文保留在 [docs/en/README.md](en/README.md#built-in-capabilities)，确保安装态的技能可以读取。
- **开发和测试** 只维护中文标准。代码地图写清「改哪里、谁调用、跑哪个测试」。参数、默认值和平台差异优先链接实际实现。测试步骤写在[测试指南](testing.md)，可复现的环境问题写进[坑点索引](pitfalls/README.md)。
- **架构选择** 影响长期兼容性的决定写入 [ADR](adr/)，被取代的决定和删除的文档记在[架构决定历史](adr-history.md)。
- **新增、移动或删除文档** 同步[文档登记表](../AGENTS.md#文档)、[文档入口](README.md)和受影响的链接。核对[链接检查范围](../scripts/check-docs.mjs)及[站点导航](site/navigation.mjs)。改动安装包内的阅读入口时，运行[随包指南回归](../test/shipped-guides.test.js)。

文档站单独安装依赖。在仓库根目录运行 `npm --prefix docs/site ci`，然后用 `npm --prefix docs/site run preview` 本地预览，或用 `npm --prefix docs/site run build` 生成 `.tmp/docs-site/`。链接检查不执行命令示例，命令还要对照相应目录的 `package.json`、脚本和 CLI 帮助。

## 定位故障

| 现象                         | 先查                                                     | 下一步                                            |
| ---------------------------- | -------------------------------------------------------- | ------------------------------------------------- |
| 启动慢或连接不上             | 该数据目录的 `logs/desktop-startup.jsonl`                | 用同一 `attempt` 对照 `logs/backend.log`          |
| 没能移动数据                 | `logs/data-move.jsonl` 和 `<数据目录>.move/journal.json` | 按 `failed`、`cause` 和停住的阶段定位，先别删文件 |
| 切换电脑时提示离线或返回 502 | [直连状态与错误码](#直接操作另一台电脑)                  | 检查通讯录、直连端口和目标后端                    |
| 异步结果覆盖了新会话         | [页面状态](#页面约定)与导航标识                          | 核对设备、任务、草稿归属和请求返回顺序            |
| 重启后会话、草稿或附件不见了 | [实际数据目录](#数据布局)、当前设备和本机索引            | 核对任务、草稿、附件归属，保留原文件              |
| 任务卡住或恢复后重复执行     | [Run 事件、收件箱和完成条件](#进程与生命周期)            | 逐项核对派单、提问、后台命令、已读回执和进程身份  |
| 收不到更新或写入返回 409     | [游标、命令回执](#断线重试与冲突)和[目录绑定](#项目数据) | 区分订阅失效与写入冲突，再决定重取或重试          |
| 模型连不上或模型切换不生效   | [配置来源](#数据布局)、供应商、协议、模型和地址          | 区分普通启动与原请求重试，核对密钥所属服务器      |
| 文件能下载但读不了           | [副本、引用、格式和执行端依赖](#附件读取)                | 分别复现 Agent 读取、预览、下载                   |
| 合入前可用，合入检查失败     | [临时工作树依赖](pitfalls/merge.md)和实际合并提交        | 核对锁文件、构建产物、检查命令和目标分支的变化    |

**启动日志读法。** [宿主](../desktop/startup-feedback.cjs)的 `elapsedMs` 是本次连接的累计时间，`stageMs` 是距上一步的时间。依次核对 `window_ready`、`lock_acquired`、`backend_spawned`、`port_ready`。复用实例时查 `existing_port_ready`。新后端用 [`application_ready` 和 `port_listening`](../src/cli/backend-startup-trace.ts)区分服务装配和监听时间。升级重启从 `update_restart` 或 `update_at_quit` 追到下一次 `window_ready`，失败先看 `reason` 和 `update_failed`。

`renderer_loaded` 记录页面加载完成，`renderer_ready` 记录前端完成连接和初始化。两者间隔长时检查首次数据请求和草稿恢复。前端报告初始化失败时记录 `renderer_unavailable`。页面加载后 30 秒仍未收到结果，宿主移除启动画面并记录 `renderer_ready_timeout`，保留服务和页面供排查。
