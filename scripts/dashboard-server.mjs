#!/usr/bin/env node
import { createServer } from 'node:http';
import { readFile, readdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const skillRoot = path.resolve(__dirname, '..');
const staticRoot = path.join(skillRoot, 'dashboard');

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

function expandHome(input) {
  if (!input) return input;
  if (input === '~') return userHome;
  if (input.startsWith('~/')) return path.join(userHome, input.slice(2));
  return input;
}

const handoffRoot = path.resolve(expandHome(args.get('handoff-root') || process.env.HANDOFF_ROOT || path.join(userHome, 'codex-handoffs')));
const port = Number(args.get('port') || process.env.SHARED_SESSION_DASHBOARD_PORT || 8787);

const statusOrder = ['待处理', '处理中', '已修复待验证', '已验证', '搁置'];
const openStatuses = new Set(['待处理', '处理中']);
const resolvedStatuses = new Set(['已修复待验证', '已验证']);

function textResponse(res, status, body, contentType = 'text/plain; charset=utf-8') {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function jsonResponse(res, data) {
  textResponse(res, 200, JSON.stringify(data), 'application/json; charset=utf-8');
}

function notFound(res) {
  textResponse(res, 404, 'Not found');
}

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
      pendingTable = { headers: cells, rows: [] };
      continue;
    }

    if (isSeparatorRow(cells)) {
      continue;
    }

    if (cells.length !== pendingTable.headers.length) {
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

function normalizeGuide(row, direction, task) {
  const status = row['状态'] || '待处理';
  return {
    type: 'guide',
    direction,
    taskId: task.id,
    taskName: task.name,
    status,
    time: row['时间'] || '',
    priority: row['优先级'] || '',
    title: row['主题'] || '',
    action: row['前端需要做什么'] || row['后端需要做什么'] || '',
    evidence: row['证据/接口'] || row['证据/复现'] || '',
  };
}

function normalizeIssue(row, task) {
  const status = row['状态'] || '待处理';
  return {
    type: 'issue',
    direction: row['归属'] || '',
    taskId: task.id,
    taskName: task.name,
    id: row['ID'] || '',
    status,
    title: row['问题'] || '',
    steps: row['复现步骤'] || '',
    expected: row['期望'] || '',
    actual: row['实际'] || '',
    next: row['下一步'] || '',
  };
}

function normalizeDecision(row, task) {
  return {
    type: 'decision',
    taskId: task.id,
    taskName: task.name,
    status: row['状态'] || '待决策',
    time: row['时间'] || '',
    priority: row['优先级'] || '',
    source: row['来源'] || '',
    title: row['问题'] || '',
    decision: row['需要人决策'] || '',
    evidence: row['证据/日志'] || '',
  };
}

function summarize(items) {
  const summary = Object.fromEntries(statusOrder.map((status) => [status, 0]));
  for (const item of items) {
    summary[item.status] = (summary[item.status] || 0) + 1;
  }
  return summary;
}

async function listMarkdownFiles(dir, scope) {
  if (!existsSync(dir)) return [];
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = await listMarkdownFiles(fullPath, scope);
      files.push(...nested);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      const info = await stat(fullPath);
      files.push({ path: fullPath, name: entry.name, scope, updatedAt: info.mtimeMs });
    }
  }
  return files;
}

async function loadTask(file) {
  const markdown = await readFile(file.path, 'utf8');
  const meta = readMeta(markdown);
  const tables = parseMarkdownTables(markdown);
  const task = {
    id: meta['任务 ID'] || path.basename(file.path, '.md'),
    name: meta['任务名称'] || path.basename(file.path, '.md'),
    status: meta['任务状态'] || (file.scope === 'archive' ? '已归档' : '进行中'),
    goal: meta['目标'] || '',
    blockedBy: meta['当前阻塞'] || '',
    file: file.path,
    scope: file.scope,
    updatedAt: file.updatedAt,
    backendThread: readTaskThread(meta, 'backend'),
    backendThreadLink: threadLink(readTaskThread(meta, 'backend')),
    frontendThread: readTaskThread(meta, 'frontend'),
    frontendThreadLink: threadLink(readTaskThread(meta, 'frontend')),
  };

  const frontendGuides = (tables.get('2. 后端给前端的指引') || []).map((row) => normalizeGuide(row, 'frontend', task));
  const backendGuides = (tables.get('3. 前端给后端的指引') || []).map((row) => normalizeGuide(row, 'backend', task));
  const issues = (tables.get('4. 联调问题队列') || []).map((row) => normalizeIssue(row, task));
  const humanDecisions = (tables.get('9. 人工决策队列') || []).map((row) => normalizeDecision(row, task));
  const resolved = [
    ...frontendGuides,
    ...backendGuides,
    ...issues,
  ].filter((item) => resolvedStatuses.has(item.status));

  return {
    ...task,
    frontendGuides,
    backendGuides,
    issues,
    humanDecisions,
    resolved,
    summary: summarize([...frontendGuides, ...backendGuides, ...issues]),
  };
}

async function loadRelayState() {
  const relayFile = path.join(handoffRoot, '.shared-session', 'relay-state.json');
  if (!existsSync(relayFile)) return { jobs: {}, events: [] };
  try {
    return JSON.parse(await readFile(relayFile, 'utf8'));
  } catch (error) {
    return { jobs: {}, events: [{ time: new Date().toISOString(), level: 'warn', message: `relay-state parse failed: ${error.message}` }] };
  }
}

async function loadDashboardData() {
  const activeFiles = await listMarkdownFiles(path.join(handoffRoot, 'active'), 'active');
  const archiveFiles = await listMarkdownFiles(path.join(handoffRoot, 'archive'), 'archive');
  const tasks = [];

  for (const file of [...activeFiles, ...archiveFiles]) {
    if (file.name === 'README.md') continue;
    try {
      tasks.push(await loadTask(file));
    } catch (error) {
      tasks.push({
        id: path.basename(file.path, '.md'),
        name: path.basename(file.path, '.md'),
        status: '解析失败',
        goal: '',
        blockedBy: error.message,
        file: file.path,
        scope: file.scope,
        updatedAt: file.updatedAt,
        frontendGuides: [],
        backendGuides: [],
        issues: [],
        resolved: [],
        summary: {},
      });
    }
  }

  tasks.sort((left, right) => {
    if (left.scope !== right.scope) return left.scope === 'active' ? -1 : 1;
    return right.updatedAt - left.updatedAt;
  });

  let current = null;
  const currentFile = path.join(handoffRoot, 'CURRENT.md');
  if (existsSync(currentFile)) {
    const currentMarkdown = await readFile(currentFile, 'utf8');
    const currentMeta = readMeta(currentMarkdown);
    current = {
      name: currentMeta['任务名称'] || '',
      file: currentMeta['当前任务文件'] || '',
      logDir: currentMeta['当前日志目录'] || '',
      status: currentMeta['任务状态'] || '',
    };
  }

  const relay = await loadRelayState();

  return {
    handoffRoot,
    generatedAt: new Date().toISOString(),
    current,
    relay,
    tasks,
  };
}

async function serveStatic(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';
  const requested = path.normalize(path.join(staticRoot, pathname));
  if (!requested.startsWith(staticRoot)) return notFound(res);
  try {
    const body = await readFile(requested);
    const ext = path.extname(requested);
    const contentType = {
      '.html': 'text/html; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8',
      '.svg': 'image/svg+xml',
    }[ext] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-store',
    });
    res.end(body);
  } catch {
    notFound(res);
  }
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname === '/api/tasks') {
      const data = await loadDashboardData();
      return jsonResponse(res, data);
    }
    if (url.pathname === '/api/health') {
      return jsonResponse(res, { ok: true, handoffRoot, port });
    }
    return serveStatic(req, res);
  } catch (error) {
    textResponse(res, 500, error.stack || String(error));
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`Shared session dashboard: http://localhost:${port}`);
  console.log(`Handoff root: ${handoffRoot}`);
});
