const http = require('node:http');
const fs = require('node:fs');
const { execFile } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const url = require('node:url');

const DEFAULT_PORT = 8377;
const DIST_DIR = path.join(__dirname, 'dist');

const MIME_TYPES = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const AGENT_LOGS_CACHE_TTL_MS = 10_000;
const MAX_AGENT_LOG_SESSIONS = 25;
const MAX_RAW_DETAIL_BYTES = 512 * 1024;
let agentLogsCache = { fetchedAt: 0, value: null };

// Project directory: passed as CLI arg or cwd
const PROJECT_DIR = process.argv[2] || process.cwd();

// ---------------------------------------------------------------------------
// CLI helpers
// ---------------------------------------------------------------------------

function execCmd(cmd, args, cwd) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd, timeout: 10000, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(`${cmd} ${args.join(' ')} failed: ${stderr || err.message}`));
        return;
      }
      resolve(stdout);
    });
  });
}

async function execBd(args) {
  const stdout = await execCmd('bd', [...args, '--json'], PROJECT_DIR);
  try {
    return JSON.parse(stdout);
  } catch {
    // bd list with no issues prints "No issues found." instead of JSON
    return [];
  }
}

async function execGit(args) {
  return execCmd('git', args, PROJECT_DIR);
}

// ---------------------------------------------------------------------------
// Issue normalization — bd CLI outputs `issue_type`, UI expects `type`
// ---------------------------------------------------------------------------

function normalizeIssue(issue) {
  if (issue.issue_type && !issue.type) {
    issue.type = issue.issue_type;
  }
  return issue;
}

// ---------------------------------------------------------------------------
// Agent logs helpers
// ---------------------------------------------------------------------------

function fileExists(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function directoryExists(dirPath) {
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function safeReadJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function safeReadJsonLines(filePath) {
  return fs.readFileSync(filePath, 'utf8')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => JSON.parse(line));
}

function safeJsonStringify(value) {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function parseJsonLines(text) {
  const records = [];
  let droppedCount = 0;
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      records.push(JSON.parse(trimmed));
    } catch {
      droppedCount += 1;
    }
  }
  return { records, droppedCount };
}

function readRawFileForInspector(filePath) {
  const stat = fs.statSync(filePath);
  const buffer = fs.readFileSync(filePath);
  const truncated = buffer.length > MAX_RAW_DETAIL_BYTES;
  const text = (truncated ? buffer.subarray(0, MAX_RAW_DETAIL_BYTES) : buffer).toString('utf8');
  const format = filePath.endsWith('.jsonl') ? 'jsonl' : 'json';

  let parsed = null;
  let parseError = null;
  let droppedCount = 0;

  if (format === 'jsonl') {
    const result = parseJsonLines(text);
    parsed = result.records;
    droppedCount = result.droppedCount;
  } else {
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      parseError = err.message;
      parsed = text;
    }
  }

  return {
    path: filePath,
    format,
    sizeBytes: stat.size,
    truncated,
    parseError,
    droppedCount,
    parsed,
  };
}

function listFilesRecursive(rootDir, predicate) {
  const files = [];

  function walk(currentDir) {
    let entries = [];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (predicate(fullPath, entry.name)) {
        files.push(fullPath);
      }
    }
  }

  if (directoryExists(rootDir)) {
    walk(rootDir);
  }

  return files.sort();
}

function parseDate(value) {
  if (value === null || value === undefined || value === '') return null;
  const date = typeof value === 'number' ? new Date(value) : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function truncateText(text, maxLength = 140) {
  if (!text) return '';
  const normalized = String(text).replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, maxLength - 1)}…`;
}

function firstMeaningfulLine(text) {
  if (!text) return '';
  const lines = String(text)
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
  return lines[0] || '';
}

function workspaceNameFromPath(workspacePath, fallback = 'Unknown Workspace') {
  if (!workspacePath) return fallback;
  const trimmed = workspacePath.endsWith(path.sep)
    ? workspacePath.slice(0, -1)
    : workspacePath;
  return path.basename(trimmed) || fallback;
}

function workspaceIdFromPath(workspacePath, fallback = 'unknown-workspace') {
  if (!workspacePath) return fallback;
  const trimmed = workspacePath.endsWith(path.sep)
    ? workspacePath.slice(0, -1)
    : workspacePath;
  return path.basename(trimmed) || fallback;
}

function uriPathToFsPath(value) {
  if (!value || typeof value !== 'string') return null;
  if (!value.startsWith('file://')) return value;
  try {
    return decodeURIComponent(new URL(value).pathname);
  } catch {
    return value.replace(/^file:\/\//, '');
  }
}

function textFromUnknown(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value.map(textFromUnknown).filter(Boolean).join('\n').trim();
  }
  if (typeof value === 'object') {
    if (typeof value.text === 'string') return value.text;
    if (typeof value.markdown === 'string') return value.markdown;
    if (typeof value.value === 'string') return value.value;
    if (Array.isArray(value.parts)) {
      return value.parts.map(textFromUnknown).filter(Boolean).join('\n').trim();
    }
    if (Array.isArray(value.content)) {
      return value.content.map(textFromUnknown).filter(Boolean).join('\n').trim();
    }
  }
  return '';
}

function makeAgentLogEntry(id, ts, role, kind, text, metadata = {}) {
  return {
    id: id || `${role}-${ts || Date.now()}`,
    ts: parseDate(ts),
    role: role || 'system',
    kind: kind || 'message',
    text: truncateText(text, 4000),
    metadata,
  };
}

function normalizeAgentRole(value, fallback = 'system') {
  const raw = String(value || '').toLowerCase();
  if (raw.includes('assistant') || raw.includes('model') || raw === 'ai') return 'assistant';
  if (raw.includes('user') || raw.includes('human')) return 'user';
  if (raw.includes('tool')) return 'tool';
  if (raw.includes('system')) return 'system';
  return fallback;
}

function parseGenericMessageRecord(record, index, fallbackRole = 'system') {
  if (!record || typeof record !== 'object') return null;
  const role = normalizeAgentRole(record.role || record.author || record.speaker || record.type, fallbackRole);
  const kind = typeof record.kind === 'string'
    ? record.kind
    : typeof record.type === 'string'
      ? record.type
      : 'message';
  const text = textFromUnknown(
    record.text
    || record.message
    || record.content
    || record.markdown
    || record.body
    || record.prompt
    || record.response
    || record.output
    || record.value,
  );
  if (!text) return null;
  return makeAgentLogEntry(
    record.id || `entry-${index}`,
    record.timestamp || record.time || record.createdAt || record.updatedAt || null,
    role,
    kind,
    text,
    { raw: record },
  );
}

function extractEntriesFromKnownFields(data) {
  if (!data || typeof data !== 'object') return [];

  const candidateCollections = [
    data.messages,
    data.entries,
    data.turns,
    data.events,
    data.transcript,
    data.chat,
    data.history,
    data.requests,
    data.responses,
    data.conversation && data.conversation.messages,
  ].filter(Array.isArray);

  const entries = [];
  for (const collection of candidateCollections) {
    for (const item of collection) {
      const entry = parseGenericMessageRecord(item, entries.length);
      if (entry) entries.push(entry);

      if (Array.isArray(item && item.responses)) {
        for (const response of item.responses) {
          const nested = parseGenericMessageRecord(response, entries.length, 'assistant');
          if (nested) entries.push(nested);
        }
      }
      if (Array.isArray(item && item.response)) {
        for (const response of item.response) {
          const nested = parseGenericMessageRecord(response, entries.length, 'assistant');
          if (nested) entries.push(nested);
        }
      }
    }
  }

  if (entries.length === 0) {
    const promptText = textFromUnknown(data.prompt || data.input);
    const responseText = textFromUnknown(data.output || data.answer || data.result);
    if (promptText) entries.push(makeAgentLogEntry('prompt-0', data.createdAt || null, 'user', 'prompt', promptText, { raw: data }));
    if (responseText) entries.push(makeAgentLogEntry('response-0', data.updatedAt || null, 'assistant', 'response', responseText, { raw: data }));
  }

  const deduped = [];
  const seen = new Set();
  for (const entry of entries) {
    const key = `${entry.role}::${entry.kind}::${entry.ts || ''}::${entry.text}`;
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(entry);
    }
  }
  return deduped;
}

function normalizeSessionTitle(explicitTitle, fallbackText, sessionId) {
  const preferred = firstMeaningfulLine(explicitTitle) || firstMeaningfulLine(fallbackText);
  return truncateText(preferred || sessionId || 'Untitled Session', 100);
}

function normalizeSessionPreview(explicitPreview, fallbackText) {
  return truncateText(explicitPreview || firstMeaningfulLine(fallbackText), 160);
}

function dedupeSessions(sessions) {
  const bestByKey = new Map();
  for (const session of sessions) {
    const key = `${session.workspaceId}::${session.id}`;
    const existing = bestByKey.get(key);
    if (!existing) {
      bestByKey.set(key, session);
      continue;
    }

    const existingScore = (existing.hasDetail ? 2 : 0) + (existing.entryCount || 0);
    const nextScore = (session.hasDetail ? 2 : 0) + (session.entryCount || 0);
    if (nextScore >= existingScore) {
      bestByKey.set(key, session);
    }
  }

  return Array.from(bestByKey.values());
}

function finalizeProvider({ id, label, rootsFound, warnings, sessions }) {
  const deduped = dedupeSessions(sessions)
    .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));

  const workspaceMap = new Map();
  for (const session of deduped) {
    const key = session.workspaceId;
    if (!workspaceMap.has(key)) {
      workspaceMap.set(key, {
        id: session.workspaceId,
        name: session.workspaceName,
        path: session.workspacePath || null,
        latestActivityAt: session.updatedAt || session.startedAt || null,
        sessions: [],
      });
    }

    const workspace = workspaceMap.get(key);
    workspace.sessions.push({
      id: session.id,
      title: session.title,
      preview: session.preview,
      startedAt: session.startedAt || null,
      updatedAt: session.updatedAt || session.startedAt || null,
      entryCount: session.entryCount || 0,
      path: session.path,
      hasDetail: Boolean(session.hasDetail),
    });

    const latest = session.updatedAt || session.startedAt || null;
    if (latest && (!workspace.latestActivityAt || latest > workspace.latestActivityAt)) {
      workspace.latestActivityAt = latest;
    }
  }

  const workspaces = Array.from(workspaceMap.values())
    .sort((a, b) => (b.latestActivityAt || '').localeCompare(a.latestActivityAt || ''))
    .map(workspace => {
      const totalSessions = workspace.sessions.length;
      return {
        id: workspace.id,
        name: workspace.name,
        path: workspace.path,
        sessionCount: totalSessions,
        latestActivityAt: workspace.latestActivityAt,
        truncated: totalSessions > MAX_AGENT_LOG_SESSIONS,
        sessions: workspace.sessions.slice(0, MAX_AGENT_LOG_SESSIONS),
      };
    });

  const sessionCount = workspaces.reduce((sum, workspace) => sum + workspace.sessionCount, 0);
  return {
    id,
    label,
    available: rootsFound || sessionCount > 0,
    status: !rootsFound && sessionCount === 0
      ? 'unavailable'
      : warnings.length > 0
        ? 'degraded'
        : sessionCount === 0
          ? 'empty'
          : 'ready',
    warnings,
    workspaceCount: workspaces.length,
    sessionCount,
    scannedAt: new Date().toISOString(),
    workspaces,
  };
}

function getHomeDir() {
  return os.homedir();
}

function getMacAppSupportDir() {
  return path.join(getHomeDir(), 'Library', 'Application Support');
}

function getCodeUserDirs(productName) {
  const home = getHomeDir();
  if (process.platform === 'darwin') {
    return [path.join(home, 'Library', 'Application Support', productName, 'User')];
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return [path.join(appData, productName, 'User')];
  }
  return [path.join(home, '.config', productName, 'User')];
}

function getClaudeSessionRoots() {
  const home = getHomeDir();
  const roots = [path.join(home, '.claude')];
  if (process.platform === 'darwin') {
    roots.push(path.join(getMacAppSupportDir(), 'Claude', 'claude-code-sessions'));
  } else if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    roots.push(path.join(appData, 'Claude', 'claude-code-sessions'));
  } else {
    roots.push(path.join(home, '.config', 'Claude', 'claude-code-sessions'));
  }
  return roots;
}

function collectCodexProvider() {
  const root = path.join(getHomeDir(), '.codex');
  const warnings = [];
  if (!directoryExists(root)) {
    return finalizeProvider({ id: 'codex', label: 'Codex', rootsFound: false, warnings, sessions: [] });
  }

  const sessionsById = new Map();
  const indexPath = path.join(root, 'session_index.jsonl');
  if (fileExists(indexPath)) {
    try {
      for (const entry of safeReadJsonLines(indexPath)) {
        sessionsById.set(entry.id, {
          title: entry.thread_name || entry.title || '',
          updatedAt: parseDate(entry.updated_at || entry.timestamp),
        });
      }
    } catch (err) {
      warnings.push(`Failed to parse session index: ${err.message}`);
    }
  }

  const sessionFiles = listFilesRecursive(
    path.join(root, 'sessions'),
    (fullPath, name) => name.endsWith('.jsonl') || name.endsWith('.json'),
  );

  const sessions = [];
  for (const filePath of sessionFiles) {
    try {
      const records = filePath.endsWith('.jsonl') ? safeReadJsonLines(filePath) : [safeReadJson(filePath)];
      if (records.length === 0) continue;
      const first = records[0] || {};
      const sessionId = first.id || path.basename(filePath, path.extname(filePath));
      const indexed = sessionsById.get(sessionId) || {};
      const workspacePath = first.cwd || first.originCwd || first.workspacePath || null;
      const messageText = records
        .map(record => textFromUnknown(record.text || record.message || record.instructions || record.content))
        .find(Boolean) || '';
      const title = normalizeSessionTitle(indexed.title, messageText || first.instructions, sessionId);
      const preview = normalizeSessionPreview(messageText, first.instructions || title);

      sessions.push({
        id: sessionId,
        workspaceId: workspaceIdFromPath(workspacePath, 'codex:unknown'),
        workspaceName: workspaceNameFromPath(workspacePath, 'Unknown Workspace'),
        workspacePath,
        title,
        preview,
        startedAt: parseDate(first.timestamp || first.createdAt),
        updatedAt: indexed.updatedAt || parseDate(first.updatedAt || first.lastActivityAt || first.timestamp),
        entryCount: records.filter(record => textFromUnknown(record.text || record.message || record.content)).length,
        path: filePath,
        hasDetail: true,
      });
    } catch (err) {
      warnings.push(`Skipped ${path.basename(filePath)}: ${err.message}`);
    }
  }

  return finalizeProvider({ id: 'codex', label: 'Codex', rootsFound: true, warnings, sessions });
}

function collectClaudeProvider() {
  const home = getHomeDir();
  const warnings = [];
  const sessionRoot = getClaudeSessionRoots().find(candidate => candidate.includes('claude-code-sessions') && directoryExists(candidate));
  const taskRoot = path.join(home, '.claude', 'tasks');
  const rootsFound = Boolean(sessionRoot || directoryExists(taskRoot));
  const sessions = [];

  if (sessionRoot) {
    const sessionFiles = listFilesRecursive(sessionRoot, (_, name) => name.startsWith('local_') && name.endsWith('.json'));
    for (const filePath of sessionFiles) {
      try {
        const data = safeReadJson(filePath);
        const workspacePath = data.cwd || data.originCwd || null;
        const sessionId = data.sessionId || path.basename(filePath, '.json');
        const title = normalizeSessionTitle(data.title, data.subject || '', sessionId);
        const entries = extractEntriesFromKnownFields(data);
        sessions.push({
          id: sessionId,
          workspaceId: workspaceIdFromPath(workspacePath, `claude:${sessionId}`),
          workspaceName: workspaceNameFromPath(workspacePath, 'Unknown Workspace'),
          workspacePath,
          title,
          preview: normalizeSessionPreview(data.subject || data.description || data.title, entries[0]?.text || ''),
          startedAt: parseDate(data.createdAt),
          updatedAt: parseDate(data.lastActivityAt || data.updatedAt),
          entryCount: entries.length,
          path: filePath,
          hasDetail: true,
        });
      } catch (err) {
        warnings.push(`Skipped ${path.basename(filePath)}: ${err.message}`);
      }
    }
  }

  if (directoryExists(taskRoot)) {
    const taskFiles = listFilesRecursive(taskRoot, (_, name) => name.endsWith('.json'));
    for (const filePath of taskFiles) {
      try {
        const data = safeReadJson(filePath);
        const taskWorkspaceName = path.basename(path.dirname(filePath));
        const workspacePath = null;
        const sessionId = `${taskWorkspaceName}:${data.id || path.basename(filePath, '.json')}`;
        sessions.push({
          id: sessionId,
          workspaceId: workspaceIdFromPath(workspacePath, `claude-task:${taskWorkspaceName}`),
          workspaceName: taskWorkspaceName,
          workspacePath,
          title: normalizeSessionTitle(data.subject, data.description, sessionId),
          preview: normalizeSessionPreview(data.description, data.subject),
          startedAt: null,
          updatedAt: null,
          entryCount: data.description ? 1 : 0,
          path: filePath,
          hasDetail: true,
        });
      } catch (err) {
        warnings.push(`Skipped ${path.basename(filePath)}: ${err.message}`);
      }
    }
  }

  return finalizeProvider({ id: 'claude-code', label: 'Claude Code', rootsFound, warnings, sessions });
}

function parseVsCodeRequests(requests) {
  const entries = [];
  for (const request of requests || []) {
    const userText = textFromUnknown(request.message);
    if (userText) {
      entries.push(
        makeAgentLogEntry(
          request.requestId || `request-${entries.length}`,
          request.timestamp || request.date || null,
          'user',
          'message',
          userText,
          { raw: request },
        ),
      );
    }
    for (const response of request.response || []) {
      const responseText = textFromUnknown(response);
      if (responseText) {
        entries.push(
          makeAgentLogEntry(
            `${request.requestId || 'response'}-${entries.length}`,
            response.timestamp || request.timestamp || null,
            'assistant',
            response.kind || 'message',
            responseText,
            { raw: response },
          ),
        );
      }
    }
  }
  return entries;
}

function collectVsCodeProvider() {
  const warnings = [];
  const roots = getCodeUserDirs('Code').filter(directoryExists);
  if (roots.length === 0) {
    return finalizeProvider({ id: 'vscode', label: 'VS Code', rootsFound: false, warnings, sessions: [] });
  }

  const sessions = [];
  for (const root of roots) {
    const workspaceStorage = path.join(root, 'workspaceStorage');
    if (directoryExists(workspaceStorage)) {
      const workspaceDirs = fs.readdirSync(workspaceStorage, { withFileTypes: true }).filter(entry => entry.isDirectory());
      for (const workspaceDir of workspaceDirs) {
        const workspacePath = uriPathToFsPath(
          fileExists(path.join(workspaceStorage, workspaceDir.name, 'workspace.json'))
            ? safeReadJson(path.join(workspaceStorage, workspaceDir.name, 'workspace.json')).folder
            : null,
        );
        const chatFiles = listFilesRecursive(
          path.join(workspaceStorage, workspaceDir.name, 'chatSessions'),
          (_, name) => name.endsWith('.json'),
        );
        for (const filePath of chatFiles) {
          try {
            const data = safeReadJson(filePath);
            const entries = parseVsCodeRequests(data.requests);
            const titleSource = entries.find(entry => entry.role === 'user')?.text || data.title || '';
            sessions.push({
              id: data.sessionId || path.basename(filePath, '.json'),
              workspaceId: workspaceIdFromPath(workspacePath, `vscode:${workspaceDir.name}`),
              workspaceName: workspaceNameFromPath(workspacePath, 'Workspace'),
              workspacePath,
              title: normalizeSessionTitle(data.title, titleSource, data.sessionId),
              preview: normalizeSessionPreview(entries.find(entry => entry.role === 'assistant')?.text, titleSource),
              startedAt: parseDate(data.creationDate),
              updatedAt: parseDate(data.lastMessageDate || data.creationDate),
              entryCount: entries.length,
              path: filePath,
              hasDetail: true,
            });
          } catch (err) {
            warnings.push(`Skipped ${path.basename(filePath)}: ${err.message}`);
          }
        }
      }
    }

    const emptyWindowDir = path.join(root, 'globalStorage', 'emptyWindowChatSessions');
    const emptyFiles = listFilesRecursive(emptyWindowDir, (_, name) => name.endsWith('.json'));
    for (const filePath of emptyFiles) {
      try {
        const data = safeReadJson(filePath);
        const entries = parseVsCodeRequests(data.requests);
        const titleSource = entries.find(entry => entry.role === 'user')?.text || data.title || '';
        sessions.push({
          id: data.sessionId || path.basename(filePath, '.json'),
          workspaceId: 'empty-window',
          workspaceName: 'Empty Window',
          workspacePath: null,
          title: normalizeSessionTitle(data.title, titleSource, data.sessionId),
          preview: normalizeSessionPreview(entries.find(entry => entry.role === 'assistant')?.text, titleSource),
          startedAt: parseDate(data.creationDate),
          updatedAt: parseDate(data.lastMessageDate || data.creationDate),
          entryCount: entries.length,
          path: filePath,
          hasDetail: true,
        });
      } catch (err) {
        warnings.push(`Skipped ${path.basename(filePath)}: ${err.message}`);
      }
    }
  }

  return finalizeProvider({ id: 'vscode', label: 'VS Code', rootsFound: true, warnings, sessions });
}

function parseGeminiMessages(messages) {
  return (messages || [])
    .map(message => {
      const text = textFromUnknown(message.content || message.text);
      if (!text) return null;
      return makeAgentLogEntry(
        message.id,
        message.timestamp,
        message.type === 'model' ? 'assistant' : message.type,
        'message',
        text,
        { raw: message },
      );
    })
    .filter(Boolean);
}

function collectGeminiProvider() {
  const root = path.join(getHomeDir(), '.gemini', 'tmp');
  const warnings = [];
  if (!directoryExists(root)) {
    return finalizeProvider({ id: 'gemini', label: 'Gemini', rootsFound: false, warnings, sessions: [] });
  }

  const sessionFiles = listFilesRecursive(root, (fullPath, name) => {
    return name.startsWith('session-') && name.endsWith('.json') && fullPath.includes(`${path.sep}chats${path.sep}`);
  });

  const sessions = [];
  for (const filePath of sessionFiles) {
    try {
      const data = safeReadJson(filePath);
      const workspacePath = path.dirname(path.dirname(filePath));
      const workspaceName = path.basename(path.dirname(path.dirname(filePath)));
      const entries = parseGeminiMessages(data.messages);
      const titleSource = entries.find(entry => entry.role === 'user')?.text || '';
      sessions.push({
        id: data.sessionId || path.basename(filePath, '.json'),
        workspaceId: workspaceIdFromPath(workspacePath, workspaceName),
        workspaceName: workspaceName || 'Gemini Project',
        workspacePath,
        title: normalizeSessionTitle(data.title, titleSource, data.sessionId),
        preview: normalizeSessionPreview(titleSource, entries.find(entry => entry.role === 'assistant')?.text),
        startedAt: parseDate(data.startTime),
        updatedAt: parseDate(data.lastUpdated || data.startTime),
        entryCount: entries.length,
        path: filePath,
        hasDetail: true,
      });
    } catch (err) {
      warnings.push(`Skipped ${path.basename(filePath)}: ${err.message}`);
    }
  }

  return finalizeProvider({ id: 'gemini', label: 'Gemini', rootsFound: true, warnings, sessions });
}

const AGENT_LOG_PROVIDERS = {
  codex: collectCodexProvider,
  'claude-code': collectClaudeProvider,
  vscode: collectVsCodeProvider,
  gemini: collectGeminiProvider,
};

function getAgentLogs(refresh = false) {
  const now = Date.now();
  if (!refresh && agentLogsCache.value && now - agentLogsCache.fetchedAt < AGENT_LOGS_CACHE_TTL_MS) {
    return agentLogsCache.value;
  }

  const value = {
    providers: Object.values(AGENT_LOG_PROVIDERS).map(collectProvider => collectProvider()),
  };

  agentLogsCache = { fetchedAt: now, value };
  return value;
}

function toDetailStats(rawRecordCount, extractedEntryCount, droppedCount = 0) {
  return {
    rawRecordCount,
    extractedEntryCount,
    droppedRecordCount: Math.max(0, droppedCount),
  };
}

function parseCodexSessionDetail(summary, rawFile) {
  const records = Array.isArray(rawFile.parsed) ? rawFile.parsed : [rawFile.parsed].filter(Boolean);
  const entries = [];
  for (const record of records) {
    const text = textFromUnknown(record && (record.text || record.message || record.content || record.instructions));
    if (!text) continue;
    const role = normalizeAgentRole(record.role || record.type, 'user');
    const kind = record.type || (record.instructions ? 'instructions' : 'message');
    entries.push(makeAgentLogEntry(record.id, record.timestamp, role, kind, text, { raw: record }));
  }

  if (entries.length === 0 && records[0] && records[0].instructions) {
    entries.push(makeAgentLogEntry(
      records[0].id || summary.id,
      records[0].timestamp || summary.startedAt,
      'user',
      'instructions',
      records[0].instructions,
      { raw: records[0] },
    ));
  }

  return {
    entries,
    stats: toDetailStats(records.length, entries.length, (rawFile.droppedCount || 0) + (records.length - entries.length)),
  };
}

function parseClaudeSessionDetail(summary, rawFile) {
  const data = rawFile.parsed;
  let entries = [];
  if (summary.path.includes(`${path.sep}.claude${path.sep}tasks${path.sep}`) && data && typeof data === 'object' && !Array.isArray(data)) {
    entries = [
      makeAgentLogEntry(data.id || summary.id, data.created_at || summary.startedAt, 'user', 'task', data.subject || '', { raw: data }),
      makeAgentLogEntry(`${data.id || summary.id}-description`, data.updated_at || summary.updatedAt, 'assistant', 'description', data.description || '', { raw: data }),
    ].filter(entry => entry.text);
  } else {
    entries = extractEntriesFromKnownFields(data);
  }

  const rawRecordCount = Array.isArray(data) ? data.length : data && typeof data === 'object' ? 1 : 0;
  return {
    entries,
    stats: toDetailStats(rawRecordCount, entries.length, rawFile.droppedCount || 0),
  };
}

function parseVsCodeSessionDetail(summary, rawFile) {
  const data = rawFile.parsed;
  const entries = parseVsCodeRequests(data && data.requests);
  const rawRecordCount = Array.isArray(data && data.requests) ? data.requests.length : data ? 1 : 0;
  return {
    entries,
    stats: toDetailStats(rawRecordCount, entries.length, rawFile.droppedCount || 0),
  };
}

function parseGeminiSessionDetail(summary, rawFile) {
  const data = rawFile.parsed;
  const entries = parseGeminiMessages(data && data.messages);
  const rawRecordCount = Array.isArray(data && data.messages) ? data.messages.length : data ? 1 : 0;
  return {
    entries,
    stats: toDetailStats(rawRecordCount, entries.length, rawFile.droppedCount || 0),
  };
}

function getAgentLogSession(source, workspaceId, sessionId, refresh = false) {
  const payload = getAgentLogs(refresh);
  const provider = payload.providers.find(item => item.id === source);
  if (!provider) {
    return null;
  }

  const workspace = provider.workspaces.find(item => item.id === workspaceId);
  const summary = workspace?.sessions.find(item => item.id === sessionId);
  if (!summary) {
    return null;
  }

  let entries = [];
  let stats = toDetailStats(0, 0, 0);
  let rawFileResponse = null;
  if (summary.hasDetail) {
    if (!fileExists(summary.path)) {
      return null;
    }
    const rawFile = readRawFileForInspector(summary.path);
    rawFileResponse = {
      path: rawFile.path,
      format: rawFile.format,
      sizeBytes: rawFile.sizeBytes,
      truncated: rawFile.truncated,
      parseError: rawFile.parseError,
      parsed: rawFile.parsed,
    };

    let detail = { entries: [], stats: toDetailStats(0, 0, rawFile.droppedCount || 0) };
    if (source === 'codex') detail = parseCodexSessionDetail(summary, rawFile);
    if (source === 'claude-code') detail = parseClaudeSessionDetail(summary, rawFile);
    if (source === 'vscode') detail = parseVsCodeSessionDetail(summary, rawFile);
    if (source === 'gemini') detail = parseGeminiSessionDetail(summary, rawFile);
    entries = detail.entries;
    stats = detail.stats;
  }

  return {
    source,
    workspaceId,
    sessionId: summary.id,
    title: summary.title,
    preview: summary.preview,
    startedAt: summary.startedAt,
    updatedAt: summary.updatedAt,
    entryCount: summary.entryCount,
    path: summary.path,
    hasDetail: summary.hasDetail,
    stats,
    rawFile: rawFileResponse,
    entries,
  };
}

// ---------------------------------------------------------------------------
// JSON response helpers
// ---------------------------------------------------------------------------

function jsonResponse(res, data, status = 200) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(JSON.stringify(data));
}

function errorResponse(res, message, status = 500) {
  jsonResponse(res, { error: message }, status);
}

// ---------------------------------------------------------------------------
// Request handler
// ---------------------------------------------------------------------------

async function handleRequest(req, res) {
  const parsed = url.parse(req.url, true);
  const pathname = parsed.pathname;

  if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
      res.end();
      return;
    }

  try {
    if (pathname === '/api/issues') {
      const issues = await execBd(['list', '--flat', '--status=all']);
      jsonResponse(res, Array.isArray(issues) ? issues.map(normalizeIssue) : issues);
    } else if (pathname === '/api/ready') {
      const ready = await execBd(['ready']);
      jsonResponse(res, Array.isArray(ready) ? ready.map(normalizeIssue) : ready);
    } else if (pathname === '/api/blocked') {
      const blocked = await execBd(['blocked']);
      jsonResponse(res, Array.isArray(blocked) ? blocked.map(normalizeIssue) : blocked);
    } else if (pathname.startsWith('/api/issue/')) {
      const id = pathname.split('/api/issue/')[1];
      if (!id || !/^[\w-]+$/.test(id)) {
        errorResponse(res, 'Invalid issue ID', 400);
        return;
      }
      const issue = await execBd(['show', id]);
      jsonResponse(res, issue);
    } else if (pathname === '/api/git-log') {
      const branch = parsed.query.branch || '';
      const limit = Math.min(Math.max(parseInt(parsed.query.limit || '50', 10) || 50, 1), 500);
      if (branch && !/^[\w\/.@{}-]+$/.test(branch)) {
        errorResponse(res, 'Invalid branch name', 400);
        return;
      }
      const format = '%h%x00%s%x00%b%x00%an%x00%ai%x1e';
      const args = ['log', `--format=${format}`, `-n`, `${limit}`];
      if (branch) args.splice(1, 0, branch);
      const stdout = await execGit(args);
      const commits = stdout.split('\x1e').filter(s => s.trim()).map(record => {
        const [hash, message, body, author, date] = record.trim().split('\0');
        return { hash, message, body: body?.trim() || '', author, date };
      });
      jsonResponse(res, commits);
    } else if (pathname === '/api/project') {
      let name = path.basename(PROJECT_DIR);
      try {
        const origin = (await execGit(['remote', 'get-url', 'origin'])).trim();
        const match = origin.match(/\/([^/]+?)(?:\.git)?$/);
        if (match) name = match[1];
      } catch {}
      jsonResponse(res, { name });
    } else if (pathname === '/api/dependencies') {
      const issues = await execBd(['list', '--flat', '--status=all']);
      const allIssues = Array.isArray(issues) ? issues.map(normalizeIssue) : [];
      const edges = [];
      for (const issue of allIssues) {
        if (issue.dependencies && Array.isArray(issue.dependencies)) {
          for (const dep of issue.dependencies) {
            const depId = typeof dep === 'string' ? dep : dep.id || dep.issue_id;
            if (depId) {
              edges.push({ from: issue.id, to: depId });
            }
          }
        }
      }
      jsonResponse(res, { nodes: allIssues, edges });
    } else if (pathname === '/api/projects') {
      try {
        const parentDir = path.dirname(PROJECT_DIR);
        const entries = fs.readdirSync(parentDir, { withFileTypes: true });
        const projects = [];
        for (const entry of entries) {
          if (entry.isDirectory()) {
            const fullPath = path.join(parentDir, entry.name);
            const beadsDir = path.join(fullPath, '.beads');
            try {
              const stat = fs.statSync(beadsDir);
              if (stat.isDirectory()) {
                projects.push({ name: entry.name, path: fullPath });
              }
            } catch {
              // No .beads directory, skip
            }
          }
        }
        projects.sort((a, b) => a.name.localeCompare(b.name));
        jsonResponse(res, projects);
      } catch {
        jsonResponse(res, []);
      }
    } else if (pathname === '/api/branches') {
      const stdout = await execGit(['branch', '--format=%(refname:short)']);
      const branches = stdout.trim().split('\n').filter(Boolean);
      const current = (await execGit(['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
      jsonResponse(res, { branches, current });
    } else if (pathname === '/api/agent-logs') {
      const refresh = parsed.query.refresh === '1';
      jsonResponse(res, getAgentLogs(refresh));
    } else if (pathname === '/api/agent-logs/session') {
      const source = parsed.query.source || '';
      const workspaceId = parsed.query.workspace || '';
      const sessionId = parsed.query.session || '';
      const refresh = parsed.query.refresh === '1';

      if (!source || !workspaceId || !sessionId) {
        errorResponse(res, 'Missing source, workspace, or session parameter', 400);
        return;
      }

      const detail = getAgentLogSession(source, workspaceId, sessionId, refresh);
      if (!detail) {
        errorResponse(res, 'Session not found', 404);
        return;
      }

      jsonResponse(res, detail);
    } else {
      // Serve static files from dist/
      let filePath = path.join(DIST_DIR, pathname === '/' ? 'index.html' : pathname);
      const resolved = path.resolve(filePath);
      if (!resolved.startsWith(path.resolve(DIST_DIR))) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('Forbidden');
        return;
      }
      // SPA fallback: serve index.html for non-file paths
      if (!path.extname(filePath)) {
        filePath = path.join(DIST_DIR, 'index.html');
      }
      try {
        const data = fs.readFileSync(filePath);
        const ext = path.extname(filePath);
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
        res.end(data);
      } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not found');
      }
    }
  } catch (err) {
    errorResponse(res, err.message);
  }
}

// ---------------------------------------------------------------------------
// Pidfile management
// ---------------------------------------------------------------------------

const PIDFILE = path.join(PROJECT_DIR, '.beads-board.pid');

function writePidfile(port) {
  fs.writeFileSync(PIDFILE, JSON.stringify({ pid: process.pid, port }));
}

function removePidfile() {
  try { fs.unlinkSync(PIDFILE); } catch {}
}

function getRunningInstance() {
  try {
    const data = JSON.parse(fs.readFileSync(PIDFILE, 'utf8'));
    // Check if process is still running
    process.kill(data.pid, 0);
    return data;
  } catch {
    removePidfile();
    return null;
  }
}

// ---------------------------------------------------------------------------
// Port detection
// ---------------------------------------------------------------------------

function findAvailablePort(startPort) {
  return new Promise((resolve, reject) => {
    const s = http.createServer();
    s.listen(startPort, () => {
      s.close(() => resolve(startPort));
    });
    s.on('error', () => {
      if (startPort < DEFAULT_PORT + 10) {
        resolve(findAvailablePort(startPort + 1));
      } else {
        reject(new Error('No available port found'));
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Server startup
// ---------------------------------------------------------------------------

const server = http.createServer(handleRequest);

async function start() {
  const existing = getRunningInstance();
  if (existing) {
    console.log(`beads-board already running at http://localhost:${existing.port}`);
    process.exit(0);
  }

  const port = await findAvailablePort(parseInt(process.env.PORT || DEFAULT_PORT, 10));
  server.listen(port, () => {
    writePidfile(port);
    console.log(`beads-board server running at http://localhost:${port}`);
  });
}

process.on('SIGTERM', () => { removePidfile(); process.exit(0); });
process.on('SIGINT', () => { removePidfile(); process.exit(0); });

start();
