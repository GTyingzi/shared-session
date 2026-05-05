#!/usr/bin/env bash
set -euo pipefail

USER_HOME="${HOME:?HOME environment variable is required}"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
SKILL_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd -P)"

expand_home_path() {
  case "$1" in
    "~") printf '%s\n' "$USER_HOME" ;;
    "~/"*) printf '%s/%s\n' "$USER_HOME" "${1#\~/}" ;;
    *) printf '%s\n' "$1" ;;
  esac
}

normalize_thread_id() {
  local value="${1:-}"
  value="${value#codex://threads/}"
  value="${value%%\?*}"
  value="${value%%#*}"
  case "$value" in
    ""|"待绑定"|"暂无"|"-"|"none"|"null") printf '\n' ;;
    *) printf '%s\n' "$value" ;;
  esac
}

thread_value() {
  local value
  value="$(normalize_thread_id "${1:-}")"
  if [[ -n "$value" ]]; then
    printf '%s\n' "$value"
  else
    printf '待绑定\n'
  fi
}

thread_link() {
  local value
  value="$(normalize_thread_id "${1:-}")"
  if [[ -n "$value" ]]; then
    printf 'codex://threads/%s\n' "$value"
  else
    printf '待绑定\n'
  fi
}

HANDOFF_ROOT="$(expand_home_path "${HANDOFF_ROOT:-$USER_HOME/codex-handoffs}")"
BACKEND_ROOT="$(expand_home_path "${BACKEND_ROOT:-$USER_HOME/IdeaProjects/orange-werewolf}")"
FRONTEND_ROOT="$(expand_home_path "${FRONTEND_ROOT:-$USER_HOME/cursor-project/orange-game-frontend}")"
BACKEND_THREAD="$(normalize_thread_id "${BACKEND_THREAD:-}")"
FRONTEND_THREAD="$(normalize_thread_id "${FRONTEND_THREAD:-}")"
MODE="create"
ROLE=""
TASK_NAME=""
DOC_PATH=""
TASK_TITLE=""

usage() {
  cat <<'EOF'
Usage:
  create-task.sh --role backend --task "task-name" [--doc /abs/doc.md]
  create-task.sh --role frontend --task "task-name"
  create-task.sh --task "task-name" --backend-root /abs/backend --frontend-root /abs/frontend
  create-task.sh --task "task-name" --backend-thread codex://threads/<id> --frontend-thread codex://threads/<id>
  create-task.sh --continue-current
  create-task.sh --archive-current

Environment:
  HANDOFF_ROOT       Defaults to $HOME/codex-handoffs
  BACKEND_ROOT       Defaults to $HOME/IdeaProjects/orange-werewolf
  FRONTEND_ROOT      Defaults to $HOME/cursor-project/orange-game-frontend
  BACKEND_THREAD     Optional backend Codex thread id or codex://threads/<id>
  FRONTEND_THREAD    Optional frontend Codex thread id or codex://threads/<id>
  HANDOFF_NOW        Optional fixed timestamp: YYYYMMDD-HHmmss
  HANDOFF_CREATED_AT Optional fixed display time
EOF
}

normalize_path() {
  local path
  path="$(expand_home_path "$1")"
  if [[ -d "$path" ]]; then
    (cd "$path" && pwd -P)
  else
    printf '%s\n' "${path%/}"
  fi
}

is_same_or_child_path() {
  local child parent
  child="${1%/}"
  parent="${2%/}"
  [[ -n "$parent" && ( "$child" == "$parent" || "$child" == "$parent/"* ) ]]
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --role)
      ROLE="${2:-}"
      shift 2
      ;;
    --task)
      TASK_NAME="${2:-}"
      shift 2
      ;;
    --doc)
      DOC_PATH="${2:-}"
      shift 2
      ;;
    --title)
      TASK_TITLE="${2:-}"
      shift 2
      ;;
    --handoff-root)
      HANDOFF_ROOT="$(expand_home_path "${2:-}")"
      shift 2
      ;;
    --backend-root)
      BACKEND_ROOT="$(expand_home_path "${2:-}")"
      shift 2
      ;;
    --frontend-root)
      FRONTEND_ROOT="$(expand_home_path "${2:-}")"
      shift 2
      ;;
    --backend-thread)
      BACKEND_THREAD="$(normalize_thread_id "${2:-}")"
      shift 2
      ;;
    --frontend-thread)
      FRONTEND_THREAD="$(normalize_thread_id "${2:-}")"
      shift 2
      ;;
    --continue-current)
      MODE="continue"
      shift
      ;;
    --archive-current)
      MODE="archive"
      shift
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      if [[ -z "$TASK_NAME" ]]; then
        TASK_NAME="$1"
        shift
      else
        echo "Unknown argument: $1" >&2
        usage >&2
        exit 2
      fi
      ;;
  esac
done

CURRENT_FILE="$HANDOFF_ROOT/CURRENT.md"
HANDOFF_TEMPLATE_FILE="$HANDOFF_ROOT/templates/integration-task-template.md"
BUNDLED_TEMPLATE_FILE="$SKILL_ROOT/templates/integration-task-template.md"
if [[ -f "$HANDOFF_TEMPLATE_FILE" ]]; then
  TEMPLATE_FILE="$HANDOFF_TEMPLATE_FILE"
else
  TEMPLATE_FILE="$BUNDLED_TEMPLATE_FILE"
fi

now_id() {
  if [[ -n "${HANDOFF_NOW:-}" ]]; then
    printf '%s\n' "$HANDOFF_NOW"
  else
    /bin/date '+%Y%m%d-%H%M%S'
  fi
}

display_time() {
  if [[ -n "${HANDOFF_CREATED_AT:-}" ]]; then
    printf '%s\n' "$HANDOFF_CREATED_AT"
  else
    /bin/date '+%Y-%m-%d %H:%M:%S %Z'
  fi
}

sanitize_task_name() {
  printf '%s' "$1" \
    | /usr/bin/tr '[:upper:]' '[:lower:]' \
    | /usr/bin/sed -E 's/[[:space:]]+/-/g; s#[/\\:*?"<>|]##g; s/-+/-/g; s/^-//; s/-$//'
}

infer_role() {
  local cwd backend frontend
  cwd="$(pwd -P)"
  backend="$(normalize_path "$BACKEND_ROOT")"
  frontend="$(normalize_path "$FRONTEND_ROOT")"
  if is_same_or_child_path "$cwd" "$backend"; then
    printf 'backend\n'
    return 0
  fi
  if is_same_or_child_path "$cwd" "$frontend"; then
    printf 'frontend\n'
    return 0
  fi
  case "$cwd" in
    *orange-werewolf*) printf 'backend\n' ;;
    *orange-game-frontend*) printf 'frontend\n' ;;
    *) printf 'unknown\n' ;;
  esac
}

current_task_name() {
  [[ -f "$CURRENT_FILE" ]] || return 0
  /usr/bin/awk -F '：' '/^- 任务名称：/ {print $2; exit}' "$CURRENT_FILE"
}

current_task_file() {
  [[ -f "$CURRENT_FILE" ]] || return 0
  /usr/bin/awk -F '：' '/^- 当前任务文件：/ {print $2; exit}' "$CURRENT_FILE"
}

current_log_dir() {
  [[ -f "$CURRENT_FILE" ]] || return 0
  /usr/bin/awk -F '：' '/^- 当前日志目录：/ {print $2; exit}' "$CURRENT_FILE"
}

find_existing_task_file() {
  local name="$1"
  [[ -d "$HANDOFF_ROOT/active" ]] || return 0
  /usr/bin/find "$HANDOFF_ROOT/active" -maxdepth 1 -type f -name '*.md' -print \
    | while IFS= read -r file; do
        if /usr/bin/grep -F -- "- 任务名称：$name" "$file" >/dev/null 2>&1; then
          printf '%s\n' "$file"
          break
        fi
      done
}

escape_sed_replacement() {
  printf '%s' "$1" | /usr/bin/sed -e 's/[\/&|]/\\&/g'
}

replace_or_insert_meta_line() {
  local file="$1"
  local key="$2"
  local value="$3"
  local anchor_key="$4"
  local tmp="${file}.meta.tmp"

  /usr/bin/awk -v key="$key" -v value="$value" -v anchor="$anchor_key" '
    BEGIN { replaced=0; inserted=0 }
    {
      if (index($0, "- " key "：") == 1 || index($0, "- " key ":") == 1) {
        print "- " key "：" value
        replaced=1
        inserted=1
        next
      }
      print
      if (!inserted && (index($0, "- " anchor "：") == 1 || index($0, "- " anchor ":") == 1)) {
        print "- " key "：" value
        inserted=1
      }
    }
    END {
      if (!replaced && !inserted) {
        print "- " key "：" value
      }
    }
  ' "$file" > "$tmp"
  /bin/mv "$tmp" "$file"
}

update_task_threads() {
  local file="$1"
  local backend_id frontend_id
  backend_id="$(normalize_thread_id "$BACKEND_THREAD")"
  frontend_id="$(normalize_thread_id "$FRONTEND_THREAD")"
  [[ -f "$file" ]] || return 0
  if [[ -n "$backend_id" ]]; then
    replace_or_insert_meta_line "$file" "后端会话 Thread" "$backend_id" "任务日志目录"
    replace_or_insert_meta_line "$file" "后端会话链接" "$(thread_link "$backend_id")" "后端会话 Thread"
  fi
  if [[ -n "$frontend_id" ]]; then
    replace_or_insert_meta_line "$file" "前端会话 Thread" "$frontend_id" "后端会话链接"
    replace_or_insert_meta_line "$file" "前端会话链接" "$(thread_link "$frontend_id")" "前端会话 Thread"
  fi
}

read_meta_value() {
  local file="$1"
  local key="$2"
  [[ -f "$file" ]] || return 0
  /usr/bin/awk -v key="$key" '
    index($0, "- " key "：") == 1 || index($0, "- " key ":") == 1 {
      sub("^- " key "[：:] *", "")
      print
      exit
    }
  ' "$file"
}

thread_for_current() {
  local file="$1"
  local key="$2"
  local preferred="$3"
  local value
  value="$(normalize_thread_id "$preferred")"
  if [[ -z "$value" ]]; then
    value="$(normalize_thread_id "$(read_meta_value "$file" "$key")")"
  fi
  printf '%s\n' "$value"
}

doc_title() {
  local doc="$1"
  [[ -f "$doc" ]] || return 0
  /usr/bin/awk '/^# / {sub(/^# /, ""); print; exit}' "$doc"
}

write_current() {
  local task_name="$1"
  local status="$2"
  local task_file="$3"
  local log_dir="$4"
  local created_at="$5"
  local updated_at="$6"
  local backend_thread frontend_thread
  backend_thread="$(thread_for_current "$task_file" "后端会话 Thread" "$BACKEND_THREAD")"
  frontend_thread="$(thread_for_current "$task_file" "前端会话 Thread" "$FRONTEND_THREAD")"

  /bin/mkdir -p "$HANDOFF_ROOT"
  cat > "$CURRENT_FILE" <<EOF
# 当前联调任务索引

两个 Codex 会话开工前先读这个文件，再进入「当前任务文件」。任务文件使用系统时间 + 任务名称命名。

## 当前任务

- 任务名称：$task_name
- 任务状态：$status
- 当前任务文件：$task_file
- 当前日志目录：$log_dir
- 后端会话 Thread：$(thread_value "$backend_thread")
- 后端会话链接：$(thread_link "$backend_thread")
- 前端会话 Thread：$(thread_value "$frontend_thread")
- 前端会话链接：$(thread_link "$frontend_thread")
- 创建时间：$created_at
- 更新时间：$updated_at

## 新建任务命名规则

- 活跃任务文件：\`$HANDOFF_ROOT/active/YYYYMMDD-HHmmss-<task-name>.md\`
- 任务日志目录：\`$HANDOFF_ROOT/logs/YYYYMMDD-HHmmss-<task-name>/\`
- 归档任务文件：\`$HANDOFF_ROOT/archive/YYYY/YYYYMMDD-HHmmss-<task-name>.md\`
- \`task-name\` 会清洗为文件名安全格式：空格转 \`-\`，去掉 \`/\\:*?"<>|\`，英文转小写，中文保留。

## 新建任务流程

1. 触发 \`前后端共享联调：<任务名>\`。
2. 后端会话首次初始化任务，前端会话加入已有任务。
3. 任务文件和日志目录必须共享同一个 \`YYYYMMDD-HHmmss-<task-name>\`。
4. 每次结束前更新当前任务文件中的状态、下一步和更新时间。

## 归档流程

1. 确认任务文件中的问题队列没有 \`待处理\` 或 \`处理中\` 的高优先级事项。
2. 把任务状态改为 \`已归档\`，补充最终结论和归档时间。
3. 将任务文件移动到 \`$HANDOFF_ROOT/archive/YYYY/\`。
4. 更新本文件为暂无当前任务，或指向下一个活跃任务。
5. 任务日志目录保留在 \`logs/\`，任务文件中继续引用完整日志路径。
EOF
}

write_no_current() {
  local updated_at="$1"
  /bin/mkdir -p "$HANDOFF_ROOT"
  cat > "$CURRENT_FILE" <<EOF
# 当前联调任务索引

两个 Codex 会话开工前先读这个文件，再进入「当前任务文件」。任务文件使用系统时间 + 任务名称命名。

## 当前任务

- 任务名称：暂无
- 任务状态：暂无当前任务
- 当前任务文件：暂无
- 当前日志目录：暂无
- 创建时间：暂无
- 更新时间：$updated_at

## 新建任务命名规则

- 活跃任务文件：\`$HANDOFF_ROOT/active/YYYYMMDD-HHmmss-<task-name>.md\`
- 任务日志目录：\`$HANDOFF_ROOT/logs/YYYYMMDD-HHmmss-<task-name>/\`
- 归档任务文件：\`$HANDOFF_ROOT/archive/YYYY/YYYYMMDD-HHmmss-<task-name>.md\`
- \`task-name\` 会清洗为文件名安全格式：空格转 \`-\`，去掉 \`/\\:*?"<>|\`，英文转小写，中文保留。

## 新建任务流程

1. 触发 \`前后端共享联调：<任务名>\`。
2. 后端会话首次初始化任务，前端会话加入已有任务。
3. 任务文件和日志目录必须共享同一个 \`YYYYMMDD-HHmmss-<task-name>\`。
4. 每次结束前更新当前任务文件中的状态、下一步和更新时间。

## 归档流程

1. 确认任务文件中的问题队列没有 \`待处理\` 或 \`处理中\` 的高优先级事项。
2. 把任务状态改为 \`已归档\`，补充最终结论和归档时间。
3. 将任务文件移动到 \`$HANDOFF_ROOT/archive/YYYY/\`。
4. 更新本文件为暂无当前任务，或指向下一个活跃任务。
5. 任务日志目录保留在 \`logs/\`，任务文件中继续引用完整日志路径。
EOF
}

print_current() {
  local file log
  file="$(current_task_file)"
  log="$(current_log_dir)"
  if [[ -z "$file" || "$file" == "暂无" ]]; then
    echo "No current handoff task."
    exit 1
  fi
  echo "CURRENT_TASK_FILE=$file"
  echo "CURRENT_LOG_DIR=$log"
}

archive_current() {
  local file log updated year dest tmp
  file="$(current_task_file)"
  log="$(current_log_dir)"
  updated="$(display_time)"
  if [[ -z "$file" || "$file" == "暂无" || ! -f "$file" ]]; then
    echo "No current task file to archive." >&2
    exit 1
  fi
  year="$(/bin/date '+%Y')"
  dest="$HANDOFF_ROOT/archive/$year/$(basename "$file")"
  /bin/mkdir -p "$HANDOFF_ROOT/archive/$year"
  tmp="${file}.archive.tmp"
  /usr/bin/awk -v archived_at="$updated" '
    /^- 任务状态：/ {print "- 任务状态：已归档"; next}
    {print}
    END {
      print ""
      print "## 8. 归档记录"
      print ""
      print "- 归档时间：" archived_at
      print "- 最终结论：已按用户要求归档当前联调任务。"
    }
  ' "$file" > "$tmp"
  /bin/mv "$tmp" "$file"
  /bin/mv "$file" "$dest"
  write_no_current "$updated"
  echo "ARCHIVED_TASK_FILE=$dest"
  echo "TASK_LOG_DIR=$log"
}

append_doc_context() {
  local target="$1"
  local doc="$2"
  local title="$3"

  {
    echo ""
    echo "## 8. 任务来源与验收摘录"
    echo ""
    echo "- 来源文档：$doc"
    echo "- 文档标题：${title:-待填写}"
    echo ""
    echo "### 对接目标摘录"
    if [[ -f "$doc" ]]; then
      /usr/bin/awk '
        /^## 1[. ]/ {capture=1; next}
        /^## / && capture {exit}
        capture {print}
      ' "$doc" | /usr/bin/head -n 80
    else
      echo "源文档不存在或不可读。"
    fi
    echo ""
    echo "### 验收清单摘录"
    if [[ -f "$doc" ]]; then
      /usr/bin/awk '
        /^## .*验收/ {capture=1; next}
        /^## / && capture {exit}
        capture {print}
      ' "$doc" | /usr/bin/head -n 80
    else
      echo "源文档不存在或不可读。"
    fi
  } >> "$target"
}

create_or_join() {
  [[ -n "$TASK_NAME" ]] || { echo "--task is required" >&2; exit 2; }
  [[ -f "$TEMPLATE_FILE" ]] || { echo "Template not found: $TEMPLATE_FILE" >&2; exit 1; }

  if [[ -z "$ROLE" ]]; then
    ROLE="$(infer_role)"
  fi
  if [[ "$ROLE" != "backend" && "$ROLE" != "frontend" ]]; then
    echo "Cannot infer session role from current directory. Pass --role backend|frontend, or pass --backend-root/--frontend-root that contains this workspace." >&2
    exit 2
  fi

  local current_name existing task_slug task_id task_file log_dir created_at doc_heading name_escaped title_escaped slug_escaped id_escaped file_escaped log_escaped created_escaped handoff_escaped backend_escaped frontend_escaped backend_thread_escaped backend_thread_link_escaped frontend_thread_escaped frontend_thread_link_escaped
  current_name="$(current_task_name)"
  if [[ "$current_name" == "$TASK_NAME" ]]; then
    update_task_threads "$(current_task_file)"
    print_current
    echo "TASK_ACTION=joined-current"
    exit 0
  fi

  existing="$(find_existing_task_file "$TASK_NAME")"
  if [[ -n "$existing" ]]; then
    task_id="$(basename "$existing" .md)"
    log_dir="$HANDOFF_ROOT/logs/$task_id"
    created_at="$(display_time)"
    update_task_threads "$existing"
    write_current "$TASK_NAME" "进行中" "$existing" "$log_dir" "$created_at" "$created_at"
    echo "CURRENT_TASK_FILE=$existing"
    echo "CURRENT_LOG_DIR=$log_dir"
    echo "TASK_ACTION=joined-existing"
    exit 0
  fi

  if [[ "$ROLE" == "frontend" ]]; then
    echo "No existing active task named '$TASK_NAME'. Ask the backend session to initialize it first." >&2
    exit 1
  fi

  task_slug="$(sanitize_task_name "$TASK_NAME")"
  [[ -n "$task_slug" ]] || { echo "Task name becomes empty after sanitizing." >&2; exit 2; }
  task_id="$(now_id)-$task_slug"
  task_file="$HANDOFF_ROOT/active/$task_id.md"
  log_dir="$HANDOFF_ROOT/logs/$task_id"
  created_at="$(display_time)"

  /bin/mkdir -p "$HANDOFF_ROOT/active" "$log_dir"

  doc_heading=""
  if [[ -n "$DOC_PATH" ]]; then
    doc_heading="$(doc_title "$DOC_PATH")"
  fi
  if [[ -z "$TASK_TITLE" ]]; then
    if [[ -n "$doc_heading" ]]; then
      TASK_TITLE="按文档联调：$doc_heading"
    else
      TASK_TITLE="$TASK_NAME"
    fi
  fi

  name_escaped="$(escape_sed_replacement "$TASK_NAME")"
  slug_escaped="$(escape_sed_replacement "$task_slug")"
  id_escaped="$(escape_sed_replacement "$task_id")"
  title_escaped="$(escape_sed_replacement "$TASK_TITLE")"
  file_escaped="$(escape_sed_replacement "$task_file")"
  log_escaped="$(escape_sed_replacement "$log_dir")"
  created_escaped="$(escape_sed_replacement "$created_at")"
  handoff_escaped="$(escape_sed_replacement "$HANDOFF_ROOT")"
  backend_escaped="$(escape_sed_replacement "$BACKEND_ROOT")"
  frontend_escaped="$(escape_sed_replacement "$FRONTEND_ROOT")"
  backend_thread_escaped="$(escape_sed_replacement "$(thread_value "$BACKEND_THREAD")")"
  backend_thread_link_escaped="$(escape_sed_replacement "$(thread_link "$BACKEND_THREAD")")"
  frontend_thread_escaped="$(escape_sed_replacement "$(thread_value "$FRONTEND_THREAD")")"
  frontend_thread_link_escaped="$(escape_sed_replacement "$(thread_link "$FRONTEND_THREAD")")"

  /usr/bin/sed \
    -e "s|{{TASK_NAME}}|$name_escaped|g" \
    -e "s|{{TASK_SLUG}}|$slug_escaped|g" \
    -e "s|{{TASK_ID}}|$id_escaped|g" \
    -e "s|{{TASK_TITLE}}|$title_escaped|g" \
    -e "s|{{TASK_FILE}}|$file_escaped|g" \
    -e "s|{{TASK_LOG_DIR}}|$log_escaped|g" \
    -e "s|{{HANDOFF_ROOT}}|$handoff_escaped|g" \
    -e "s|{{BACKEND_ROOT}}|$backend_escaped|g" \
    -e "s|{{FRONTEND_ROOT}}|$frontend_escaped|g" \
    -e "s|{{BACKEND_THREAD}}|$backend_thread_escaped|g" \
    -e "s|{{BACKEND_THREAD_LINK}}|$backend_thread_link_escaped|g" \
    -e "s|{{FRONTEND_THREAD}}|$frontend_thread_escaped|g" \
    -e "s|{{FRONTEND_THREAD_LINK}}|$frontend_thread_link_escaped|g" \
    -e "s|{{CREATED_AT}}|$created_escaped|g" \
    -e "s|{{TASK_DATE}}|$id_escaped|g" \
    "$TEMPLATE_FILE" > "$task_file"

  cat > "$log_dir/backend-latest.log" <<EOF
# 后端完整日志占位文件
#
# 当前任务：$TASK_NAME
# Handoff：$task_file
EOF

  cat > "$log_dir/frontend-latest.log" <<EOF
# 前端完整日志占位文件
#
# 当前任务：$TASK_NAME
# Handoff：$task_file
EOF

  cat > "$log_dir/frontend-repro.md" <<EOF
# 前端浏览器复现记录

## 当前任务

- 任务名称：$TASK_NAME
- Handoff：$task_file

## 复现模板

- 问题 ID：
- 页面/路由：
- 操作步骤：
- 请求 URL：
- 请求 payload：
- 响应状态：
- 响应摘要：
- 浏览器控制台关键错误：
- WebSocket 关键消息：
- 截图/录屏路径：
- 期望：
- 实际：
EOF

  if [[ -n "$DOC_PATH" ]]; then
    append_doc_context "$task_file" "$DOC_PATH" "$doc_heading"
  else
    {
      echo ""
      echo "## 8. 任务来源与验收摘录"
      echo ""
      echo "- 来源文档：待填写"
      echo "- 文档标题：待填写"
    } >> "$task_file"
  fi

  write_current "$TASK_NAME" "进行中" "$task_file" "$log_dir" "$created_at" "$created_at"

  echo "CURRENT_TASK_FILE=$task_file"
  echo "CURRENT_LOG_DIR=$log_dir"
  echo "TASK_ACTION=created"
}

case "$MODE" in
  continue)
    print_current
    ;;
  archive)
    archive_current
    ;;
  create)
    create_or_join
    ;;
  *)
    echo "Unknown mode: $MODE" >&2
    exit 2
    ;;
esac
