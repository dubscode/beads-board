const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

function mkdirp(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function writeJson(filePath, data) {
  mkdirp(path.dirname(filePath));
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
}

function writeText(filePath, text) {
  mkdirp(path.dirname(filePath));
  fs.writeFileSync(filePath, text);
}

function createFixtureHome() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'beads-board-agent-logs-'));
  const home = path.join(root, 'home');
  mkdirp(home);

  writeText(
    path.join(home, '.codex', 'session_index.jsonl'),
    `${JSON.stringify({
      id: 'codex-session-1',
      thread_name: 'Codex Investigates',
      updated_at: '2026-03-10T12:00:00.000Z',
    })}\n`,
  );
  writeText(
    path.join(home, '.codex', 'sessions', '2026', '03', 'codex-session-1.jsonl'),
    [
      JSON.stringify({
        id: 'codex-session-1',
        timestamp: '2026-03-10T11:00:00.000Z',
        cwd: path.join(home, 'projects', 'acme-web'),
        instructions: 'Investigate flaky build failures',
      }),
      JSON.stringify({
        id: 'entry-1',
        timestamp: '2026-03-10T11:01:00.000Z',
        type: 'message',
        role: 'user',
        text: 'Investigate flaky build failures',
      }),
      JSON.stringify({
        id: 'entry-2',
        timestamp: '2026-03-10T11:02:00.000Z',
        type: 'message',
        role: 'assistant',
        text: 'I found a race in the asset pipeline.',
      }),
      '',
    ].join('\n'),
  );

  writeJson(
    path.join(
      home,
      'Library',
      'Application Support',
      'Claude',
      'claude-code-sessions',
      'install-1',
      'workspace-1',
      'local_claude-session-1.json',
    ),
    {
      sessionId: 'local_claude-session-1',
      cwd: path.join(home, 'projects', 'claude-app'),
      title: 'Claude plans cleanup',
      createdAt: 1773026963906,
      lastActivityAt: 1773027201843,
    },
  );
  writeJson(
    path.join(home, '.claude', 'tasks', 'claude-app', '1.json'),
    {
      id: '1',
      subject: 'Run quality checks',
      description: 'Execute npm test and report failures.',
      status: 'pending',
    },
  );

  writeJson(
    path.join(
      home,
      'Library',
      'Application Support',
      'Code',
      'User',
      'workspaceStorage',
      'workspace-123',
      'workspace.json',
    ),
    {
      folder: `file://${path.join(home, 'projects', 'vscode-app')}`,
    },
  );
  writeJson(
    path.join(
      home,
      'Library',
      'Application Support',
      'Code',
      'User',
      'workspaceStorage',
      'workspace-123',
      'chatSessions',
      'vscode-session-1.json',
    ),
    {
      version: 3,
      sessionId: 'vscode-session-1',
      creationDate: 1773070000000,
      lastMessageDate: 1773070300000,
      requests: [
        {
          requestId: 'request-1',
          message: {
            text: 'Why is my Nx build missing ingredients.json?',
          },
          response: [
            {
              kind: 'markdownContent',
              markdown: 'The built output is omitting the JSON asset.',
            },
          ],
        },
      ],
    },
  );
  writeJson(
    path.join(
      home,
      'Library',
      'Application Support',
      'Code',
      'User',
      'globalStorage',
      'emptyWindowChatSessions',
      'empty-session-1.json',
    ),
    {
      version: 3,
      sessionId: 'empty-session-1',
      creationDate: 1773071000000,
      lastMessageDate: 1773071100000,
      requests: [
        {
          requestId: 'request-empty-1',
          message: { text: 'Help with Zod optional internals' },
          response: [{ kind: 'markdownContent', markdown: 'Use `unwrap()` in newer APIs.' }],
        },
      ],
    },
  );

  writeJson(
    path.join(home, '.gemini', 'tmp', 'gemini-app', 'chats', 'session-2026-03-10T14-10-5ec212ab.json'),
    {
      sessionId: 'gemini-session-1',
      projectHash: 'abc123',
      startTime: '2026-03-10T14:10:00.000Z',
      lastUpdated: '2026-03-10T14:12:00.000Z',
      kind: 'chat',
      messages: [
        {
          id: 'gemini-msg-1',
          timestamp: '2026-03-10T14:10:00.000Z',
          type: 'user',
          content: [{ text: 'Review this rollout plan.' }],
        },
        {
          id: 'gemini-msg-2',
          timestamp: '2026-03-10T14:11:00.000Z',
          type: 'assistant',
          content: [{ text: 'The rollback path is missing one edge case.' }],
        },
      ],
    },
  );

  return root;
}

async function startServer(env) {
  const child = spawn(process.execPath, ['server/index.js', process.cwd()], {
    cwd: process.cwd(),
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  child.stderr.on('data', chunk => {
    stderr += chunk.toString();
  });

  const port = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error(`Timed out waiting for server start. stderr:\n${stderr}`));
    }, 5000);

    child.stdout.on('data', chunk => {
      const output = chunk.toString();
      const match = output.match(/http:\/\/localhost:(\d+)/);
      if (match) {
        clearTimeout(timeout);
        resolve(Number(match[1]));
      }
    });

    child.on('exit', code => {
      clearTimeout(timeout);
      reject(new Error(`Server exited early with code ${code}. stderr:\n${stderr}`));
    });
  });

  return {
    child,
    port,
    async stop() {
      child.kill('SIGTERM');
      await new Promise(resolve => child.on('exit', resolve));
    },
  };
}

test('GET /api/agent-logs aggregates supported providers and groups by workspace', async (t) => {
  const fixtureRoot = createFixtureHome();
  const env = {
    ...process.env,
    HOME: path.join(fixtureRoot, 'home'),
    PORT: '9417',
  };
  const server = await startServer(env);
  t.after(async () => {
    await server.stop();
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  });

  const response = await fetch(`http://localhost:${server.port}/api/agent-logs?refresh=1`);
  assert.equal(response.status, 200);
  const payload = await response.json();

  assert.equal(Array.isArray(payload.providers), true);
  assert.equal(payload.providers.length, 4);

  const codex = payload.providers.find(provider => provider.id === 'codex');
  assert.equal(codex.available, true);
  assert.equal(codex.workspaces[0].name, 'acme-web');
  assert.equal(codex.workspaces[0].sessions[0].title, 'Codex Investigates');

  const gemini = payload.providers.find(provider => provider.id === 'gemini');
  assert.equal(gemini.workspaces[0].sessions[0].preview, 'Review this rollout plan.');
});

test('GET /api/agent-logs/session returns normalized entries for a selected session', async (t) => {
  const fixtureRoot = createFixtureHome();
  const env = {
    ...process.env,
    HOME: path.join(fixtureRoot, 'home'),
    PORT: '9418',
  };
  const server = await startServer(env);
  t.after(async () => {
    await server.stop();
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  });

  const params = new URLSearchParams({
    source: 'gemini',
    workspace: 'gemini-app',
    session: 'gemini-session-1',
  });
  const response = await fetch(`http://localhost:${server.port}/api/agent-logs/session?${params.toString()}`);
  assert.equal(response.status, 200);
  const payload = await response.json();

  assert.equal(payload.title, 'Review this rollout plan.');
  assert.equal(payload.entries.length, 2);
  assert.equal(payload.entries[1].role, 'assistant');
  assert.equal(payload.stats.rawRecordCount, 2);
  assert.equal(payload.stats.extractedEntryCount, 2);
  assert.equal(payload.rawFile.format, 'json');
  assert.equal(payload.rawFile.path.endsWith('session-2026-03-10T14-10-5ec212ab.json'), true);
  assert.equal(payload.rawFile.parseError, null);
  assert.equal(payload.rawFile.truncated, false);
  assert.equal(Array.isArray(payload.rawFile.parsed.messages), true);
});
