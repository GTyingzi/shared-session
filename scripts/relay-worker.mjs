#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, stat, writeFile, appendFile } from 'node:fs/promises';
import path from 'node:path';

const args = new Map();
for (let i = 2; i < process.argv.length; i += 1) {
  const arg = process.argv[i];
  if (arg.startsWith('--')) {
    const key = arg.slice(2);
    const next = process.argv[i + 1];
    if (next && !next.startsWith('--')) {
      args.set(key, next);
      i += 1;
    } else {
      args.set(key, 'true');
    }
  }
}

const userHome = process.env.HOME;
if (!userHome) {
  console.error('HOME environment variable is required.');
  process.exit(1);
}
const sharedSessionSkillFile = path.join(userHome, '.agents/skills/shared-session/SKILL.md');

function expandHome(input) {
  if (!input) return input;
  if (input === '~') return userHome;
  if (input.startsWith('~/')) return path.join(userHome, input.slice(2));
  return input;
}

const handoffRoot = path.resolve(expandHome(args.get('handoff-root') || process.env.HANDOFF_ROOT || path.join(userHome, 'codex-handoffs')));
const backendRoot = path.resolve(expandHome(args.get('backend-root') || process.env.BACKEND_ROOT || path.join(userHome, 'IdeaProjects/orange-werewolf')));
const frontendRoot = path.resolve(expandHome(args.get('frontend-root') || process.env.FRONTEND_ROOT || path.join(userHome, 'cursor-project/orange-game-frontend')));
const intervalMs = Number(args.get('interval-ms') || process.env.SHARED_SESSION_RELAY_INTERVAL_MS || 5000);
const once = args.has('once');
const autoExec = args.has('auto-exec');
const resumeThreads = args.has('resume-threads') || process.env.SHARED_SESSION_RELAY_RESUME_THREADS === '1';
const targetTask = args.get('task') || process.env.SHARED_SESSION_RELAY_TASK || '';
const resumeModel = args.get('resume-model') || args.get('model') || process.env.SHARED_SESSION_RELAY_RESUME_MODEL || '';
const resumeDangerouslyBypassSandbox = args.has('resume-dangerously-bypass-sandbox') || process.env.SHARED_SESSION_RELAY_RESUME_DANGEROUSLY_BYPASS_SANDBOX === '1';
const stateDir = path.join(handoffRoot, '.shared-session');
const runsDir = path.join(stateDir, 'runs');
const stateFile = path.join(stateDir, 'relay-state.json');
const openStatuses = new Set(['待处理', '处理中']);

function normalizeThreadId(input) {
  if (!input) return '';
  let value = String(input).trim();
  if (!value || ['待绑定', '暂无', '-', 'none', 'null'].includes(value.toLowerCase())) return '';
  const urlMatch = value.match(/^codex:\/\/threads\/([^?#\s]+)/);
  if (urlMatch) value = urlMatch[1];
  value = value.replace(/^codex:\/\/threads\//, '');
  value = value.split(/[?#]/)[0].trim();
  return value;
}

function threadLink(threadId) {
  const normalized = normalizeThreadId(threadId);
  return normalized ? `codex://threads/${normalized}` : '';
}

const cliThreads = {
  backend: normalizeThreadId(args.get('backend-thread') || process.env.BACKEND_THREAD || ''),
  frontend: normalizeThreadId(args.get('frontend-thread') || process.env.FRONTEND_THREAD || ''),
};

function splitRow(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) return null;
  return trimmed
    .slice(1, -1)
    .split('|')
    .map((cell) => cell.trim());
}

function isSeparatorRow(cells) {
  return cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function parseMarkdownTables(markdown) {
  const lines = markdown.split(/\r?\n/);
  const sections = new Map();
  let currentSection = '';
  let pendingTable = null;

  for (const line of lines) {
    const heading = line.match(/^##\s+(.+)$/);
    if (heading) {
      currentSection = heading[1].trim();
      pendingTable = null;
      continue;
    }

    const cells = splitRow(line);
    if (!cells) {
      pendingTable = null;
      continue;
    }

    if (!pendingTable) {
      pendingTable = { headers: cells };
      continue;
    }

    if (isSeparatorRow(cells) || cells.length !== pendingTable.headers.length) {
      continue;
    }

    const row = Object.fromEntries(pendingTable.headers.map((header, index) => [header, cells[index] || '']));
    if (!sections.has(currentSection)) sections.set(currentSection, []);
    sections.get(currentSection).push(row);
  }

  return sections;
}

function readMeta(markdown) {
  const meta = {};
  for (const line of markdown.split(/\r?\n/)) {
    const match = line.match(/^-\s*([^：:]+)[：:]\s*(.*)$/);
    if (!match) continue;
    meta[match[1].trim()] = match[2].trim();
  }
  return meta;
}

function readTaskThread(meta, role) {
  const keys = role === 'backend'
    ? ['后端会话 Thread', '后端 Thread', 'Backend Thread', 'backendThread']
    : ['前端会话 Thread', '前端 Thread', 'Frontend Thread', 'frontendThread'];
  for (const key of keys) {
    const value = normalizeThreadId(meta[key]);
    if (value) return value;
  }
  return '';
}

function resolveThread(meta, role) {
  const cliThread = cliThreads[role];
  const taskThread = readTaskThread(meta, role);
  const threadId = cliThread || taskThread;
  return {
    threadId,
    threadLink: threadLink(threadId),
    source: cliThread ? 'cli' : taskThread ? 'task' : 'missing',
  };
}

function normalizeGuide(row, direction, task) {
  return {
    type: 'guide',
    direction,
    taskId: task.id,
    taskName: task.name,
    status: row['状态'] || '待处理',
    time: row['时间'] || '',
    priority: row['优先级'] || '',
    title: row['主题'] || '',
    action: row['前端需要做什么'] || row['后端需要做什么'] || '',
    evidence: row['证据/接口'] || row['证据/复现'] || '',
  };
}

function normalizeIssue(row, task) {
  const direction = row['归属'] === '前端' ? 'frontend' : row['归属'] === '后端' ? 'backend' : row['归属'] || '';
  return {
    type: 'issue',
    direction,
    taskId: task.id,
    taskName: task.name,
    id: row['ID'] || '',
    status: row['状态'] || '待处理',
    title: row['问题'] || '',
    steps: row['复现步骤'] || '',
    expected: row['期望'] || '',
    actual: row['实际'] || '',
    next: row['下一步'] || '',
  };
}

async function listActiveFiles() {
  const activeDir = path.join(handoffRoot, 'active');
  if (!existsSync(activeDir)) return [];
  const entries = await readdir(activeDir, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => path.join(activeDir, entry.name));
}

async function loadTask(file) {
  const markdown = await readFile(file, 'utf8');
  const info = await stat(file);
  const meta = readMeta(markdown);
  const tables = parseMarkdownTables(markdown);
  const backendThread = resolveThread(meta, 'backend');
  const frontendThread = resolveThread(meta, 'frontend');
  const task = {
    id: meta['任务 ID'] || path.basename(file, '.md'),
    name: meta['任务名称'] || path.basename(file, '.md'),
    status: meta['任务状态'] || '进行中',
    file,
    mtimeMs: info.mtimeMs,
    backendThread: backendThread.threadId,
    backendThreadLink: backendThread.threadLink,
    backendThreadSource: backendThread.source,
    frontendThread: frontendThread.threadId,
    frontendThreadLink: frontendThread.threadLink,
    frontendThreadSource: frontendThread.source,
  };
  const frontendGuides = (tables.get('2. 后端给前端的指引') || []).map((row) => normalizeGuide(row, 'frontend', task));
  const backendGuides = (tables.get('3. 前端给后端的指引') || []).map((row) => normalizeGuide(row, 'backend', task));
  const issues = (tables.get('4. 联调问题队列') || []).map((row) => normalizeIssue(row, task));
  return { ...task, frontendGuides, backendGuides, issues };
}

function roleOpenItems(task, role) {
  const guideItems = role === 'frontend' ? task.frontendGuides : task.backendGuides;
  return [
    ...guideItems.filter((item) => openStatuses.has(item.status)),
    ...task.issues.filter((item) => item.direction === role && openStatuses.has(item.status)),
  ];
}

function fingerprint(task, role, items) {
  const payload = {
    taskFile: task.file,
    taskId: task.id,
    role,
    resumeThreads,
    threadId: role === 'backend' ? task.backendThread : task.frontendThread,
    resumeModel,
    resumeDangerouslyBypassSandbox,
    items: items.map((item) => ({
      type: item.type,
      id: item.id || '',
      status: item.status,
      title: item.title,
      action: item.action || '',
      next: item.next || '',
      evidence: item.evidence || item.actual || '',
    })),
  };
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 16);
}

async function readState() {
  if (!existsSync(stateFile)) return { jobs: {}, events: [] };
  try {
    return JSON.parse(await readFile(stateFile, 'utf8'));
  } catch {
    return { jobs: {}, events: [] };
  }
}

async function writeState(state) {
  await mkdir(stateDir, { recursive: true });
  const tmp = `${stateFile}.tmp`;
  await writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  await rename(tmp, stateFile);
}

function isProcessAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function selectDispatch(task) {
  const frontendItems = roleOpenItems(task, 'frontend');
  const backendItems = roleOpenItems(task, 'backend');
  if (backendItems.length > 0 && frontendItems.length === 0) {
    return { role: 'backend', items: backendItems };
  }
  if (frontendItems.length > 0 && backendItems.length === 0) {
    return { role: 'frontend', items: frontendItems };
  }
  return null;
}

function matchesTargetTask(task) {
  if (!targetTask) return true;
  return task.name === targetTask || task.id === targetTask || path.basename(task.file, '.md') === targetTask;
}

function itemLines(items) {
  return items.map((item, index) => {
    const label = item.id ? `${item.id} ` : '';
    return `${index + 1}. ${label}${item.title}\n   状态：${item.status}\n   下一步：${item.action || item.next || item.steps || ''}\n   证据：${item.evidence || item.actual || ''}`;
  }).join('\n');
}

function buildPrompt(task, role, items) {
  const roleName = role === 'backend' ? '后端' : '前端';
  const ownSection = role === 'backend' ? '3. 前端给后端的指引' : '2. 后端给前端的指引';
  const otherSection = role === 'backend' ? '2. 后端给前端的指引' : '3. 前端给后端的指引';
  return `前后端共享联调：${task.name}

你是 shared-session 自动接力启动的 ${roleName} Codex worker。请先重新读取并遵守最新版 shared-session skill：${sharedSessionSkillFile}。

请读取共享任务：
- Handoff root: ${handoffRoot}
- 当前任务文件：${task.file}
- 任务名称：${task.name}

只处理分配给${roleName}的待办，来源于「${ownSection}」以及「4. 联调问题队列」中归属为「${roleName}」且状态为「待处理」或「处理中」的事项。

本次待办：
${itemLines(items)}

工作规则：
1. 可以修改当前 ${roleName} 项目代码和共享 handoff，不要修改对方项目代码。
2. 完成后必须更新 handoff：已处理事项改成「已修复待验证」或「已验证」，并补充证据、下一步和更新时间。
3. 如果需要对方继续处理，把请求写入「${otherSection}」和对应 INT 问题。
4. 如果你无法判断、缺少权限/密钥/产品决策，或连续尝试后仍无法解决，必须在 handoff 的「9. 人工决策队列」写入「待决策」事项，并在最终回复中包含 [HUMAN_DECISION_REQUIRED]。
5. 大量日志写入任务日志目录，只在 handoff 摘关键 20 行以内。
`;
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function dispatchTarget(task, role) {
  const threadId = role === 'backend' ? task.backendThread : task.frontendThread;
  if (resumeThreads && threadId) {
    return {
      dispatchMode: 'resume-thread',
      threadId,
      threadLink: threadLink(threadId),
      model: resumeModel,
      sandboxMode: resumeDangerouslyBypassSandbox ? 'dangerously-bypass' : 'full-auto',
      fallbackReason: '',
    };
  }
  return {
    dispatchMode: 'fresh-exec',
    threadId: threadId || '',
    threadLink: threadLink(threadId),
    model: '',
    sandboxMode: 'full-auto',
    fallbackReason: resumeThreads && !threadId ? 'missing thread id' : '',
  };
}

async function appendHumanDecision(task, role, reason, logPath) {
  const now = new Date().toLocaleString('zh-CN', { hour12: false });
  const source = role === 'backend' ? '后端自动接力' : '前端自动接力';
  const row = `| 待决策 | ${now} | P0 | ${source} | 自动接力无法完成 ${role} 待办 | ${reason.replace(/\|/g, '/')} | ${logPath || ''} |\n`;
  const section = [
    '',
    '## 9. 人工决策队列',
    '',
    '| 状态 | 时间 | 优先级 | 来源 | 问题 | 需要人决策 | 证据/日志 |',
    '|---|---|---|---|---|---|---|',
    row.trimEnd(),
    '',
  ].join('\n');
  await appendFile(task.file, section, 'utf8');
}

async function runCodex(task, role, items, jobId) {
  const projectRoot = role === 'backend' ? backendRoot : frontendRoot;
  const runDir = path.join(runsDir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${role}-${task.id}`);
  await mkdir(runDir, { recursive: true });
  const prompt = buildPrompt(task, role, items);
  const promptFile = path.join(runDir, 'prompt.md');
  const stdoutPath = path.join(runDir, 'stdout.log');
  const stderrPath = path.join(runDir, 'stderr.log');
  const lastMessagePath = path.join(runDir, 'last-message.md');
  await writeFile(promptFile, prompt, 'utf8');

  const target = dispatchTarget(task, role);
  const command = target.dispatchMode === 'resume-thread'
    ? [
        'codex',
        'exec',
        'resume',
        ...(resumeModel ? ['--model', resumeModel] : []),
        ...(resumeDangerouslyBypassSandbox ? ['--dangerously-bypass-approvals-and-sandbox'] : ['--full-auto']),
        '--output-last-message',
        lastMessagePath,
        target.threadId,
        prompt,
      ]
    : [
        'codex',
        'exec',
        '--full-auto',
        '-C',
        projectRoot,
        '--add-dir',
        handoffRoot,
        '--output-last-message',
        lastMessagePath,
        prompt,
      ];

  if (!autoExec) {
    await writeFile(
      stdoutPath,
      [
        'DRY RUN',
        `Dispatch mode: ${target.dispatchMode}`,
        target.threadId ? `Thread: ${target.threadId}` : '',
        target.fallbackReason ? `Fallback: ${target.fallbackReason}` : '',
        'Would run:',
        command.map(shellQuote).join(' '),
        '',
      ].filter(Boolean).join('\n'),
      'utf8',
    );
    return { exitCode: 0, runDir, stdoutPath, stderrPath, lastMessagePath, skipped: true, ...target };
  }

  return new Promise((resolve) => {
    const stdout = createWriteStream(stdoutPath);
    const stderr = createWriteStream(stderrPath);
    const child = spawn(command[0], command.slice(1), { cwd: projectRoot, env: process.env });
    child.stdout.pipe(stdout);
    child.stderr.pipe(stderr);
    child.on('close', (exitCode) => {
      stdout.end();
      stderr.end();
      resolve({ exitCode, runDir, stdoutPath, stderrPath, lastMessagePath, pid: child.pid, ...target });
    });
  });
}

async function maybeDispatchTask(task, state) {
  const selected = selectDispatch(task);
  if (!selected) return null;
  const jobId = fingerprint(task, selected.role, selected.items);
  const existing = state.jobs[jobId];
  if (existing?.status === 'running') return null;
  if (existing && ['completed', 'dry-run', 'blocked'].includes(existing.status)) return null;

  const startedAt = new Date().toISOString();
  const target = dispatchTarget(task, selected.role);
  state.jobs[jobId] = {
    status: autoExec ? 'running' : 'dry-run',
    role: selected.role,
    taskId: task.id,
    taskName: task.name,
    taskFile: task.file,
    itemCount: selected.items.length,
    dispatchMode: target.dispatchMode,
    threadId: target.threadId,
    threadLink: target.threadLink,
    model: target.model,
    sandboxMode: target.sandboxMode,
    fallbackReason: target.fallbackReason,
    startedAt,
  };
  state.events.unshift({
    time: startedAt,
    level: 'info',
    message: `${autoExec ? 'dispatch' : 'dry-run'} ${target.dispatchMode} ${selected.role} ${task.name}`,
  });
  state.events = state.events.slice(0, 80);
  await writeState(state);

  const before = await stat(task.file);
  const result = await runCodex(task, selected.role, selected.items, jobId);
  const after = await stat(task.file);
  let lastMessage = '';
  if (existsSync(result.lastMessagePath)) {
    lastMessage = await readFile(result.lastMessagePath, 'utf8');
  }

  let status = result.skipped ? 'dry-run' : result.exitCode === 0 ? 'completed' : 'failed';
  let humanReason = '';
  if (!result.skipped && lastMessage.includes('[HUMAN_DECISION_REQUIRED]')) {
    status = 'blocked';
    humanReason = 'Codex worker 明确请求人工决策。';
  } else if (!result.skipped && result.exitCode !== 0) {
    status = 'blocked';
    humanReason = `Codex worker 退出码 ${result.exitCode}。`;
  } else if (!result.skipped && after.mtimeMs === before.mtimeMs) {
    status = 'blocked';
    humanReason = 'Codex worker 结束后 handoff 文件未更新，无法确认待办已推进。';
  }

  if (humanReason) {
    await appendHumanDecision(task, selected.role, humanReason, result.runDir);
  }

  state.jobs[jobId] = {
    ...state.jobs[jobId],
    status,
    completedAt: new Date().toISOString(),
    runDir: result.runDir,
    stdoutPath: result.stdoutPath,
    stderrPath: result.stderrPath,
    lastMessagePath: result.lastMessagePath,
    exitCode: result.exitCode,
    dispatchMode: result.dispatchMode,
    threadId: result.threadId,
    threadLink: result.threadLink,
    model: result.model,
    sandboxMode: result.sandboxMode,
    fallbackReason: result.fallbackReason,
  };
  state.events.unshift({
    time: new Date().toISOString(),
    level: status === 'blocked' ? 'warn' : 'info',
    message: `${status} ${selected.role} ${task.name}`,
  });
  state.events = state.events.slice(0, 80);
  await writeState(state);
  return state.jobs[jobId];
}

async function tick() {
  const state = await readState();
  await mkdir(runsDir, { recursive: true });
  const files = await listActiveFiles();
  for (const file of files) {
    const task = await loadTask(file);
    if (!matchesTargetTask(task)) continue;
    if (task.status === '已归档') continue;
    await maybeDispatchTask(task, state);
  }
  await writeState(state);
}

async function main() {
  console.log(`Shared session relay watching: ${handoffRoot}`);
  console.log(`Backend root: ${backendRoot}`);
  console.log(`Frontend root: ${frontendRoot}`);
  console.log(`Mode: ${autoExec ? 'auto-exec' : 'dry-run'}`);
  console.log(`Thread resume: ${resumeThreads ? 'enabled' : 'disabled'}`);
  console.log(`Target task: ${targetTask || 'all active tasks'}`);
  console.log(`Resume model: ${resumeModel || 'session default'}`);
  console.log(`Resume sandbox: ${resumeDangerouslyBypassSandbox ? 'dangerously bypassed' : 'full-auto'}`);
  await tick();
  if (once) return;
  setInterval(() => {
    tick().catch((error) => {
      console.error(error);
    });
  }, intervalMs);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
