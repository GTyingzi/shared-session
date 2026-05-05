# Shared Session

`shared-session` 是一个 Codex App skill，用来让两个不同项目里的 Codex 会话通过同一个 handoff 目录协作，特别适合前后端共享联调、接口对齐、问题接力和自动推进。

它提供三层能力：

- 共享任务文件：创建、加入、继续和归档当前联调任务。
- 可视化面板：在浏览器里查看前端待办、后端待办、已解决事项和人工决策队列。
- 自动接力：根据 handoff 中的待处理项，恢复指定 Codex thread 或启动新的 `codex exec` worker 推进任务。

## 适用场景

- 前后端分别在不同仓库、不同 Codex App 会话中工作。
- 后端需要把接口、事件、字段、日志证据交给前端验证。
- 前端需要把复现步骤、请求 payload、控制台错误、WebSocket 消息交给后端处理。
- 希望有一个稳定的 Markdown 事实板记录联调状态，而不是把信息散落在聊天记录里。

## 安装

克隆到 Codex/Agents skills 目录：

```bash
git clone https://github.com/GTyingzi/shared-session.git "$HOME/.agents/skills/shared-session"
```

确保脚本可执行：

```bash
chmod +x "$HOME/.agents/skills/shared-session/scripts/"*
```

依赖：

- Codex App，用于加载 skill。
- Bash，用于任务创建和归档脚本。
- Node.js 18+，用于 dashboard 和 relay。
- Codex CLI，仅在使用自动接力 `relay-worker.mjs` 时需要。

## 默认目录

默认值都基于 `$HOME`，方便在不同机器和用户之间迁移：

| 配置 | 默认值 | 说明 |
|---|---|---|
| `HANDOFF_ROOT` | `$HOME/codex-handoffs` | 共享任务根目录 |
| `BACKEND_ROOT` | `$HOME/IdeaProjects/orange-werewolf` | 后端项目目录 |
| `FRONTEND_ROOT` | `$HOME/cursor-project/orange-game-frontend` | 前端项目目录 |
| Dashboard | `http://localhost:8787` | 可视化面板地址 |

你也可以在触发词里传入项目根目录：

```text
前后端共享联调：移除 voiceUrl 播放
后端项目：~/IdeaProjects/orange-werewolf
前端项目：~/cursor-project/orange-game-frontend
共享目录：~/codex-handoffs
```

## 快速开始

在后端 Codex 会话里发起任务：

```text
前后端共享联调：移除 voiceUrl 播放
```

如果有需求文档：

```text
前后端共享联调：移除 voiceUrl 播放
文档：/absolute/path/to/spec.md
```

在前端 Codex 会话里加入同一个任务：

```text
前后端共享联调：移除 voiceUrl 播放
```

skill 会读取或创建：

- `$HANDOFF_ROOT/CURRENT.md`
- `$HANDOFF_ROOT/active/<task-id>.md`
- `$HANDOFF_ROOT/logs/<task-id>/`

后端写给前端的事项只放在「2. 后端给前端的指引」；前端写给后端的事项只放在「3. 前端给后端的指引」。跨端问题统一放进「4. 联调问题队列」。

## 常用触发词

| 触发词 | 用途 |
|---|---|
| `前后端共享联调：<任务名>` | 创建或加入联调任务 |
| `继续前后端共享联调` | 读取 `CURRENT.md` 并继续当前任务 |
| `归档前后端共享联调` | 将当前任务移动到 archive |
| `打开共享联调面板` | 启动 dashboard |
| `前后端共享联调：<任务名>\n开启面板` | 创建/加入任务后启动 dashboard |
| `启动共享联调自动推进` | 启动 relay worker 自动接力 |

## 手动命令

创建或加入任务：

```bash
$HOME/.agents/skills/shared-session/scripts/create-task.sh \
  --role backend \
  --task "移除 voiceUrl 播放" \
  --backend-root "$HOME/IdeaProjects/orange-werewolf" \
  --frontend-root "$HOME/cursor-project/orange-game-frontend"
```

绑定已有 Codex thread：

```bash
$HOME/.agents/skills/shared-session/scripts/create-task.sh \
  --role backend \
  --task "移除 voiceUrl 播放" \
  --backend-thread "codex://threads/<backend-thread-id>" \
  --frontend-thread "codex://threads/<frontend-thread-id>"
```

继续当前任务：

```bash
$HOME/.agents/skills/shared-session/scripts/create-task.sh --continue-current
```

归档当前任务：

```bash
$HOME/.agents/skills/shared-session/scripts/create-task.sh --archive-current
```

## 可视化面板

启动面板：

```bash
$HOME/.agents/skills/shared-session/scripts/dashboard-server.mjs \
  --handoff-root "$HOME/codex-handoffs" \
  --port 8787
```

然后打开：

```text
http://localhost:8787
```

面板会每 2 秒刷新一次，展示：

- 左侧：前端待处理事项。
- 右侧：后端待处理事项。
- 底部：已修复待验证、已验证事项。
- 人工决策队列：需要人判断、授权或产品决策的阻塞项。

## 自动接力

启动 relay：

```bash
$HOME/.agents/skills/shared-session/scripts/relay-worker.mjs \
  --handoff-root "$HOME/codex-handoffs" \
  --backend-root "$HOME/IdeaProjects/orange-werewolf" \
  --frontend-root "$HOME/cursor-project/orange-game-frontend" \
  --task "移除 voiceUrl 播放" \
  --resume-threads \
  --resume-model "gpt-5.4" \
  --resume-dangerously-bypass-sandbox \
  --auto-exec
```

建议总是传 `--task "<任务名或任务ID>"`，避免旧的 active 任务抢走 dispatch。

relay 的行为：

- 如果只有前端有待办，派发前端 worker。
- 如果只有后端有待办，派发后端 worker。
- 如果启用 `--resume-threads`，优先读取任务文件里的 `后端会话 Thread` 和 `前端会话 Thread` 并恢复原会话。
- 如果目标 thread 缺失，会退回到新的 `codex exec` worker。
- 如果 worker 失败、没有更新 handoff，或输出 `[HUMAN_DECISION_REQUIRED]`，会写入「9. 人工决策队列」。

## Handoff 文件规则

- `CURRENT.md` 是入口，每个会话开工前先读它。
- `active/<task-id>.md` 是当前任务事实板。
- `logs/<task-id>/` 存完整日志和浏览器复现记录。
- `archive/YYYY/<task-id>.md` 存归档任务。
- 任务状态只使用：`待处理`、`处理中`、`已修复待验证`、`已验证`、`搁置`。
- 大量日志写入日志目录，handoff 里只贴关键摘录。

## 仓库结构

```text
.
├── SKILL.md
├── README.md
├── dashboard/
│   ├── app.js
│   ├── index.html
│   └── styles.css
├── scripts/
│   ├── create-task.sh
│   ├── dashboard-server.mjs
│   └── relay-worker.mjs
└── templates/
    └── integration-task-template.md
```

## 安全说明

这个仓库只包含 skill、脚本、dashboard 静态文件和通用任务模板，不应该提交真实项目日志、测试账号、密钥、token 或 handoff runtime 数据。`.gitignore` 已排除常见本地文件和运行目录。

当前仓库未附带开源许可证；公开仓库仅表示代码可公开访问。如需允许他人复制、修改或再发布，建议后续补充明确的 LICENSE。
