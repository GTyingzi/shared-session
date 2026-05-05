const state = {
  tasks: [],
  relay: { jobs: {}, events: [] },
  selectedTaskId: '',
  currentFile: '',
};

const elements = {
  root: document.querySelector('#handoff-root'),
  select: document.querySelector('#task-select'),
  refresh: document.querySelector('#refresh-button'),
  taskName: document.querySelector('#task-name'),
  taskStatus: document.querySelector('#task-status'),
  taskUpdated: document.querySelector('#task-updated'),
  taskCounts: document.querySelector('#task-counts'),
  frontendThread: document.querySelector('#frontend-thread'),
  backendThread: document.querySelector('#backend-thread'),
  taskGoal: document.querySelector('#task-goal'),
  taskBlocked: document.querySelector('#task-blocked'),
  frontendCount: document.querySelector('#frontend-count'),
  backendCount: document.querySelector('#backend-count'),
  resolvedCount: document.querySelector('#resolved-count'),
  decisionCount: document.querySelector('#decision-count'),
  relayCount: document.querySelector('#relay-count'),
  frontendList: document.querySelector('#frontend-list'),
  backendList: document.querySelector('#backend-list'),
  resolvedList: document.querySelector('#resolved-list'),
  decisionList: document.querySelector('#decision-list'),
  relayList: document.querySelector('#relay-list'),
  template: document.querySelector('#item-template'),
};

const openStatuses = new Set(['待处理', '处理中']);

function formatTime(ms) {
  if (!ms) return '-';
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(new Date(ms));
}

function compactText(text) {
  if (!text) return '-';
  return text.replace(/`/g, '').replace(/\s+/g, ' ').trim();
}

function statusClass(status) {
  if (status === '待处理') return 'todo';
  if (status === '处理中') return 'doing';
  if (status === '已修复待验证') return 'verify';
  if (status === '已验证') return 'done';
  if (status === '待决策') return 'decision';
  if (status === 'blocked' || status === 'failed') return 'decision';
  if (status === 'dry-run') return 'verify';
  if (status === '搁置') return 'paused';
  return 'neutral';
}

function renderThreadLink(element, threadId, threadLink) {
  if (!threadId || !threadLink) {
    element.textContent = '待绑定';
    element.removeAttribute('href');
    element.setAttribute('aria-disabled', 'true');
    return;
  }
  element.textContent = threadId;
  element.href = threadLink;
  element.removeAttribute('aria-disabled');
}

function makeItem(item) {
  const fragment = elements.template.content.cloneNode(true);
  const article = fragment.querySelector('.item');
  const status = fragment.querySelector('.status');
  const priority = fragment.querySelector('.priority');
  const title = fragment.querySelector('h3');
  const body = fragment.querySelector('.body');
  const evidence = fragment.querySelector('.evidence');

  status.textContent = item.status || '-';
  status.classList.add(statusClass(item.status));
  priority.textContent = item.priority || item.id || item.type;
  title.textContent = compactText(item.title);
  body.textContent = compactText(item.action || item.decision || item.next || item.steps || item.expected || item.message);
  evidence.textContent = compactText(item.evidence || item.actual || item.runDir || item.taskName || item.time);
  article.dataset.status = item.status || '';
  return fragment;
}

function renderList(container, countElement, items, emptyText) {
  container.replaceChildren();
  countElement.textContent = String(items.length);
  if (items.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = emptyText;
    container.append(empty);
    return;
  }
  for (const item of items) {
    container.append(makeItem(item));
  }
}

function renderSelect(data) {
  const previous = state.selectedTaskId;
  const currentFile = data.current?.file || '';
  const taskExists = data.tasks.some((task) => task.id === previous);
  if (!taskExists) {
    const currentTask = data.tasks.find((task) => task.file === currentFile);
    state.selectedTaskId = currentTask?.id || data.tasks[0]?.id || '';
  }

  elements.select.replaceChildren();
  for (const task of data.tasks) {
    const option = document.createElement('option');
    option.value = task.id;
    option.textContent = `${task.scope === 'active' ? '进行中' : '归档'} · ${task.name}`;
    elements.select.append(option);
  }
  elements.select.value = state.selectedTaskId;
}

function renderTask(task) {
  if (!task) {
    elements.taskName.textContent = '-';
    elements.taskStatus.textContent = '-';
    elements.taskUpdated.textContent = '-';
    elements.taskCounts.textContent = '-';
    renderThreadLink(elements.frontendThread, '', '');
    renderThreadLink(elements.backendThread, '', '');
    elements.taskGoal.textContent = '没有可展示的联调任务。';
    elements.taskBlocked.textContent = '-';
    renderList(elements.frontendList, elements.frontendCount, [], '暂无前端待处理事项');
    renderList(elements.backendList, elements.backendCount, [], '暂无后端待处理事项');
    renderList(elements.decisionList, elements.decisionCount, [], '暂无人工决策事项');
    renderList(elements.resolvedList, elements.resolvedCount, [], '暂无已解决事项');
    return;
  }

  const frontendItems = [
    ...task.frontendGuides.filter((item) => openStatuses.has(item.status)),
    ...task.issues.filter((item) => item.direction === '前端' && openStatuses.has(item.status)),
  ];
  const backendItems = [
    ...task.backendGuides.filter((item) => openStatuses.has(item.status)),
    ...task.issues.filter((item) => item.direction === '后端' && openStatuses.has(item.status)),
  ];

  elements.taskName.textContent = task.name;
  elements.taskStatus.textContent = `${task.scope === 'active' ? '进行中' : '归档'} / ${task.status}`;
  elements.taskUpdated.textContent = formatTime(task.updatedAt);
  elements.taskCounts.textContent = Object.entries(task.summary || {})
    .filter(([, count]) => count)
    .map(([status, count]) => `${status} ${count}`)
    .join(' · ') || '0';
  renderThreadLink(elements.frontendThread, task.frontendThread, task.frontendThreadLink);
  renderThreadLink(elements.backendThread, task.backendThread, task.backendThreadLink);
  elements.taskGoal.textContent = compactText(task.goal);
  elements.taskBlocked.textContent = compactText(task.blockedBy);

  renderList(elements.frontendList, elements.frontendCount, frontendItems, '暂无前端待处理事项');
  renderList(elements.backendList, elements.backendCount, backendItems, '暂无后端待处理事项');
  renderList(elements.decisionList, elements.decisionCount, task.humanDecisions || [], '暂无人工决策事项');
  renderList(elements.resolvedList, elements.resolvedCount, task.resolved, '暂无已解决事项');
}

function renderRelay(relay, task) {
  const jobs = Object.values(relay?.jobs || {})
    .filter((job) => !task || job.taskFile === task.file || job.taskId === task.id)
    .sort((left, right) => String(right.startedAt || '').localeCompare(String(left.startedAt || '')))
    .slice(0, 6)
    .map((job) => ({
      type: 'relay',
      status: job.status || 'unknown',
      title: `${job.role || '-'} · ${job.dispatchMode === 'resume-thread' ? '指定会话' : '新 worker'}`,
      message: `${job.itemCount || 0} 项 · ${job.taskName || job.taskId || '-'} · ${job.completedAt || job.startedAt || ''}`,
      evidence: job.threadLink || job.fallbackReason || job.runDir || job.stdoutPath || '',
    }));
  renderList(elements.relayList, elements.relayCount, jobs, '暂无自动推进记录');
}

async function load() {
  const response = await fetch('/api/tasks', { cache: 'no-store' });
  if (!response.ok) throw new Error(`加载失败：${response.status}`);
  const data = await response.json();
  state.tasks = data.tasks;
  state.relay = data.relay || { jobs: {}, events: [] };
  state.currentFile = data.current?.file || '';
  elements.root.textContent = `${data.handoffRoot} · ${new Date(data.generatedAt).toLocaleTimeString()}`;
  renderSelect(data);
  const task = state.tasks.find((candidate) => candidate.id === state.selectedTaskId);
  renderTask(task);
  renderRelay(state.relay, task);
}

elements.select.addEventListener('change', () => {
  state.selectedTaskId = elements.select.value;
  const task = state.tasks.find((candidate) => candidate.id === state.selectedTaskId);
  renderTask(task);
  renderRelay(state.relay, task);
});

elements.refresh.addEventListener('click', () => {
  load().catch((error) => {
    elements.root.textContent = error.message;
  });
});

load().catch((error) => {
  elements.root.textContent = error.message;
});

setInterval(() => {
  load().catch(() => {});
}, 2000);
