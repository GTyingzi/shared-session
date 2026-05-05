---
name: shared-session
description: Use when coordinating shared Codex App sessions across different projects, especially messages containing 前后端共享联调, 共享联调, 前后端联调, shared session, handoff, 打开共享联调面板, 继续联调, or 联调归档.
---

# Shared Session

Use this for Codex App sessions in different projects that coordinate through a shared handoff directory. Defaults are based on `$HOME`, so the skill can move between machines and users.

## Trigger Forms

- `前后端共享联调：<任务名>`
- `前后端共享联调：<任务名>\n文档：<绝对路径>`
- Optional project roots:
  - `后端项目：<绝对路径或~/路径>`
  - `前端项目：<绝对路径或~/路径>`
  - `共享目录：<绝对路径或~/路径>`
- Optional Codex thread bindings:
  - `后端会话：codex://threads/<thread-id>`
  - `前端会话：codex://threads/<thread-id>`
- `继续前后端共享联调`
- `归档前后端共享联调`
- `打开共享联调面板`
- `前后端共享联调：<任务名>\n开启面板`
- `启动共享联调自动推进`

## Core Rules

- Resolve the handoff root first: `${HANDOFF_ROOT:-$HOME/codex-handoffs}`.
- Always read `$HANDOFF_ROOT/CURRENT.md` first when it exists.
- Backend session initializes missing tasks; frontend session joins existing tasks.
- Do not create duplicate active files for the same task name.
- Normal integration tasks bind one backend thread and one frontend thread. Store those ids in the task file as `后端会话 Thread` and `前端会话 Thread`.
- Write backend-to-frontend requests only in section 2.
- Write frontend-to-backend requests only in section 3.
- Put full logs in the current task log directory; paste only key excerpts in the handoff file.

## Create Or Join A Task

1. Parse task name after `前后端共享联调：`.
2. Parse optional source document path after `文档：`.
3. Parse optional roots after `后端项目：`, `前端项目：`, and `共享目录：`.
4. Parse optional thread links after `后端会话：` and `前端会话：`; pass them to the helper as `--backend-thread` and `--frontend-thread`.
5. Infer role from the current working directory using the specified roots first, then fallback names:
   - inside backend root or `orange-werewolf` => backend
   - inside frontend root or `orange-game-frontend` => frontend
6. Run the helper:

```bash
$HOME/.agents/skills/shared-session/scripts/create-task.sh --task "<任务名>" --doc "<可选文档路径>" --backend-root "<可选后端项目>" --frontend-root "<可选前端项目>" --handoff-root "<可选共享目录>" --backend-thread "<可选后端thread>" --frontend-thread "<可选前端thread>"
```

7. Read the task file path printed by the helper and continue from that handoff.

If the user includes `开启面板`, start the dashboard after creating or joining the task.

## Dashboard

For `打开共享联调面板` or `开启面板`, run:

```bash
$HOME/.agents/skills/shared-session/scripts/dashboard-server.mjs --handoff-root "<可选共享目录>" --port 8787
```

Then tell the user to open `http://localhost:8787`. The dashboard reads active and archived handoff Markdown files, shows frontend issues on the left, backend issues on the right, resolved issues at the bottom, and refreshes every 2 seconds.

## Relay

For `启动共享联调自动推进`, run the relay explicitly:

```bash
$HOME/.agents/skills/shared-session/scripts/relay-worker.mjs --handoff-root "<可选共享目录>" --backend-root "<可选后端项目>" --frontend-root "<可选前端项目>" --task "<可选任务名>" --resume-threads --resume-model "<可选模型>" --resume-dangerously-bypass-sandbox --auto-exec
```

The relay watches active handoff files. Prefer `--task "<任务名或任务ID>"` for focused integration so old active tasks cannot steal the dispatch. If frontend has no open items and backend has open items, it dispatches backend. If backend has no open items and frontend has open items, it dispatches frontend. With `--resume-threads`, relay first reads the task file's stored `后端会话 Thread` / `前端会话 Thread` and runs `codex exec resume <thread-id> <prompt>` so the existing Codex App session is resumed. If the recorded session model is not supported by the local CLI, pass `--resume-model gpt-5.4` or another available model to override it. If resumed workers need localhost or handoff write access, pass `--resume-dangerously-bypass-sandbox`; use it only for trusted local projects. If the target thread id is missing, relay falls back to a fresh `codex exec` worker and records the fallback in relay state. Repeated identical work is skipped by fingerprint. If Codex fails, does not update the handoff, or emits `[HUMAN_DECISION_REQUIRED]`, the relay appends a row to `9. 人工决策队列`.

## Continue Current Task

For `继续前后端共享联调`, read `CURRENT.md`, then the current task file. Process only items assigned to the current session role.

## Archive Current Task

For `归档前后端共享联调`, run:

```bash
$HOME/.agents/skills/shared-session/scripts/create-task.sh --archive-current
```

Then report the archived file path.

## Important Defaults

- Generated task id format: `YYYYMMDD-HHmmss-<task-name>`.
- Handoff root: `${HANDOFF_ROOT:-$HOME/codex-handoffs}`.
- Backend root: `${BACKEND_ROOT:-$HOME/IdeaProjects/orange-werewolf}`.
- Frontend root: `${FRONTEND_ROOT:-$HOME/cursor-project/orange-game-frontend}`.
- CLI root flags override environment defaults for that run: `--handoff-root`, `--backend-root`, `--frontend-root`.
- Thread bindings: task metadata `后端会话 Thread` / `前端会话 Thread`; helper flags `--backend-thread`, `--frontend-thread`; relay flags `--backend-thread`, `--frontend-thread` override/fill task metadata for that run.
- Active file: `$HANDOFF_ROOT/active/<task-id>.md`.
- Log directory: `$HANDOFF_ROOT/logs/<task-id>/`.
- Archive file: `$HANDOFF_ROOT/archive/YYYY/<task-id>.md`.
- Task template: `$HANDOFF_ROOT/templates/integration-task-template.md` when present; otherwise the bundled `templates/integration-task-template.md`.
- Dashboard URL: `http://localhost:8787` by default.
- Relay state: `$HANDOFF_ROOT/.shared-session/relay-state.json`.
- Relay run logs: `$HANDOFF_ROOT/.shared-session/runs/`.
- Task names are sanitized for filenames: spaces become `-`; `/\:*?"<>|` are removed; ASCII letters become lowercase; Chinese characters are preserved.
- Prefer `$HOME` in scripts. `~` is shell expansion syntax, not a command, and it often does not expand inside quotes.
