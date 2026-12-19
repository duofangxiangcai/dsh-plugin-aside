# dsh-plugin-aside

[English](./README.md) | 中文

给 **DeepSeek Harness（DSH）** 用的「旁路问答」面板：主对话里遇到不懂的名词、术语或某段回答，直接在右侧边栏的常驻面板里提问。问题交给一个继承了主对话上下文的临时子代理来回答，**答案不会进入主对话**——主 agent 的上下文保持干净，也不会被打断，继续跑原来的任务。

## 它做什么

- 在右侧边栏注册 **旁路问答 / Aside** 标签页类型，并在侧栏引导页放一张入口卡片。
- 在会话页头加一个 **旁问 / Aside** 按钮，一键打开面板。
- 提问时通过 `subagents` 服务 fork 当前会话，并指定 `delivery: "caller"`：
  - fork 出来的子代理会带上父会话已完成的轮次，因此能看到目前的整段对话；
  - 子代理的结果只回到插件并在面板里显示；
  - 不会往父会话的模型可见历史里追加任何内容，主 agent 的请求在你的旁路提问前后完全一致。
- 如果主 agent 正处在**回合进行中**，会把正在运行回合的可见部分（流式输出文本，加上本轮已写入的工具调用 / 工具结果）作为快照附到问题里。主 agent 不会被中断、不会收到 steer，也不会被唤醒。
- 每个旁路问答子代理创建后立即钉到 `read-only` 沙箱，不能改文件、不能执行有状态变更的命令。
- 历史记录按会话保存在浏览器 `localStorage`（最近 30 条已完成的问答）；每条答案可以点开对应子会话的会话记录。
- 点「停止」会中止 HTTP 请求并释放进行中的子代理。

## 环境要求

- DeepSeek Harness `>=0.2.1-rc.3 <0.3.0`（Web UI：桌面端或 `web` profile）。
- profile 中加载了 `fork` subagent 提供方（`@deepseek-ai/dsh-subagent-fork-in-process`，随 `web-app` bundle 自带）。
- DSH 里已配置模型提供方：子代理和当前会话使用同一模型回答。
- 本地跑测试需要 Node `^22.19.0 || >=24`。

运行时零依赖；插件不 import 任何 `@deepseek-ai/*` 包。

## 安装

### 安装到 profile（推荐）

在 DSH 的插件管理页把本仓库（或本地目录）添加为插件 bundle。对于 CLI 管理的 profile：

```sh
# 从本地目录安装
dsh plugin --profile <profile> add /path/to/dsh-plugin-aside

# 或直接从 GitHub 安装
dsh plugin --profile <profile> add github:duofangxiangcai/dsh-plugin-aside
```

`desktop` profile 由桌面端独占管理，请在桌面端的插件管理页安装，不要用 CLI 改它。

安装后，插件管理页会列出 **旁路问答 / Aside**（标题、描述和图标来自 `locale/*.json` 与 `icon.svg`）。[`cordis.patch.yml`](./cordis.patch.yml) 会插入一行 Host 插件：

```yaml
- id: aside
  name: dsh-plugin-aside
  config:
    provider: fork
    routePath: /aside
    maxQuestionChars: 4000
    maxInFlightChars: 6000
    includeInFlight: true
```

## 使用

1. 打开一个会话，点页头的 **旁问** 按钮（或打开右侧边栏，在引导页里点 **旁路问答** 卡片）。
2. 输入不懂的名词或片段，按 `Enter` 发送（`Shift+Enter` 换行），或点 **发送**。
3. 答案只显示在面板里。每条答案下方的标签会标明它依据的是已完成上下文（`基于已完成上下文`）还是也包含了正在运行的回合（`含进行中回合`）、耗时，以及「查看子会话记录」入口。
4. 主对话不受影响：不会多出用户消息或助手消息，正在运行的回合也不会被打断。

## 配置

在 profile 的 `cordis.patch.yml` 里按 `id: aside` 覆盖 `config`：

| 配置项 | 默认值 | 含义 |
| --- | --- | --- |
| `provider` | `fork` | 用来 fork 对话上下文的 `subagents` 提供方；必须在 profile 中加载。 |
| `routePath` | `/aside` | Host 半边的回环路由前缀，面板向 `POST <routePath>/ask` 发请求。 |
| `maxQuestionChars` | `4000` | 单条问题的最大字符数。 |
| `maxInFlightChars` | `6000` | 进行中回合快照的字符预算。 |
| `includeInFlight` | `true` | 是否附上进行中回合的可见部分；设为 `false` 时只 fork 已完成轮次。 |

## 工作原理

```
浏览器 (lib/client.js)                       Host (index.js)                      DSH 服务
┌──────────────────────┐   POST /aside/ask  ┌──────────────────────┐   startActivation  ┌──────────┐
│ 右侧边栏面板          │ ─────────────────▶ │ 仅回环 HTTP 路由      │ ─────────────────▶ │ subagents│
│ 会话页头按钮          │   X-DSH-Aside      │ fork + delivery:caller│                   │  (fork)  │
│ localStorage 历史     │ ◀───────────────── │ read-only 加固        │ ◀───────────────── │ 子代理    │
└──────────────────────┘   {ok, answer, …}  └──────────────────────┘  结果只回调用方       └──────────┘
         ▲                                            │ 监听：agent/assistant-stream（实时文本）
         │                                            │       agent/created（写入只读沙箱）
         └── 槽位：sidebar.right.pane.tab ────────────┘       agent/disposed
```

- **Host 半边**（`index.js`、`lib/core.js`）
  - 通过 `ctx.inject(['webServer'], …)` 注册回环路由，卸载时释放。
  - `POST <routePath>/ask` 先校验请求（回环地址、`Origin` 属于本机、`Content-Type: application/json`、`X-DSH-Aside: dsh-plugin-aside`），再调用 `ctx.subagents.startActivation({ provider, label: '旁路问答 · …', request: { prompt, parent }, delivery: 'caller', signal })`。
  - 监听 `agent/assistant-stream` 按 agent 累计当前尝试的实时文本，并和会话里已写入的「进行中回合」事件合并成有长度上限的快照。
  - 在 `agent/created` 时，如果新子代理的 `subagent/descriptor` label 与本插件正在启动的提问匹配，就在它第一次请求之前追加 `sandbox/mode: { mode: 'read-only' }`。
  - 如果答案到达前 HTTP 连接关闭（关闭面板 / 点停止 / 页面卸载），会释放子代理。
- **Client 半边**（`lib/client.js`，手写 `__ModuleLoader__` 工厂，无构建步骤）
  - 注册语言命名空间 `aside`（中/英）、只使用 `--dsw-alias-*` 主题 token 且前缀为 `.aside-` 的样式表、右侧边栏标签页类型及引导入口、`sidebar.right.pane.tab` 正文、`conversation.session.header.utilities` 按钮。
  - 历史：`localStorage["dsh-aside.v1.<sessionId>"]`，每个会话最多保留 30 条已完成项。

## 安全与隐私

- Host 路由挂在 DSH 现有 Web 服务上（默认只监听回环），拒绝非回环客户端地址、跨站 `Origin`、非 JSON 请求体和缺少 `X-DSH-Aside` 请求头的请求；写请求体上限 256 KiB。
- 插件在服务端不落盘：没有数据库、没有会话事件、没有新事件类型。
- 唯一的模型调用是子代理通过你已配置的 DSH 模型提供方发出的调用；离开本机的内容就是 DSH 原本会发给该提供方的内容。
- 旁路问答子代理始终运行在 `read-only` 沙箱。

## 已知行为与限制

- **fork 只预热已完成轮次。** 主 agent 尚未写完的部分（流式回答、进行中的工具调用）以纯文本快照附在问题里，长度受 `maxInFlightChars` 限制，推理增量有意不包含。快照是提问那一刻的尽力而为视图。
- **每次提问新建一个子代理。** 不同提问之间不共享记忆；面板只在浏览器里保存问答历史。
- **子代理继承父会话的工具与审批策略。** DSH 的 fork 提供方没有按子代理限制工具的 API，因此插件用 `read-only` 沙箱做硬加固。`read-only` 沙箱下子代理仍可读文件、搜索，这正是解释代码和术语所需要的。
- **子代理会出现在子智能体目录里。** 每次提问都会创建一个子代理会话，父会话会多一条 DSH 的非 surface 记录 `subagent/catalog`，因此页头的子智能体计数会增加，也可以通过「查看子会话记录」打开子会话记录。该记录对模型不可见，不会被发给主 agent。
- **需要激活的会话。** 面板只在打开的会话里工作；会话尚未激活时提问，面板会给出明确报错。
- **不提供斜杠命令。** 本插件只提供右侧面板和页头按钮。

## 开发

```sh
npm run check   # 对 index.js、lib/core.js、lib/client.js 做 node --check
npm test        # node --test test/*.test.mjs（20 个测试，假 Cordis 上下文 + 假 HTTP）
```

```
index.js              Host 插件：路由、fork 编排、流式跟踪、子代理加固
lib/core.js           纯函数：提示词构造、进行中快照、结果提取、配置校验
lib/client.js         浏览器模块：面板、页头按钮、标签页类型、多语言、样式
cordis.patch.yml      bundle patch 行（`id: aside`）
locale/{zh,en}.json   插件管理页元数据（meta.title / meta.description）
icon.svg              插件图标（64x64，原创）
test/host.test.mjs    单元测试（node:test）
```

### 已实测环境

- Windows 上的 DSH Desktop 运行时 `0.2.1-rc.3`，使用一次性 CLI profile（`base` + `web-app` bundle）：
  - 插件管理页显示本地化标题、描述与图标，开关为启用状态。
  - 页头按钮能打开右侧边栏面板；提问由 fork 子代理回答，且回答引用了主对话里的定义。
  - 父会话日志：旁路问题从未出现在 `user/message`（模型可见面）里，只出现在非 surface 的 `subagent/catalog` label 中；提问前后 `turn/start`、`turn/end`、`assistant/message` 数量不变。
  - 子会话日志：带着父会话已完成轮次作为种子；子代理第一次 `request/header` 之前已追加 `sandbox/mode: read-only`。
  - 主 agent 正在生成长回答期间提问，约 3 秒得到带 `含进行中回合` 标签的答案，并准确描述了主 agent 当时已流出的内容；随后主回合正常完成。
  - 点「停止」会中止请求，面板显示 `已停止。`；刷新页面后历史记录能恢复。
- 未验证项：亮/暗主题下的像素级视觉检查（测试环境的自动化浏览器没有可用视口，无法截图）。样式只使用 `--dsw-alias-*` 主题 token，已通过计算样式和 DOM 结构核对。

## 许可

[MIT](./LICENSE)