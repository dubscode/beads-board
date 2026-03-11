# API Reference

All endpoints are served by `server/index.js`. The server listens on port 8377 by default (auto-increments if taken).

All API responses return JSON with `Content-Type: application/json` and `Access-Control-Allow-Origin: *`.

## Endpoints

### GET /api/issues

Returns all issues from `bd list --json`.

**Response:** `BeadIssue[]`

```json
[
  {
    "id": "beads-board-r9g",
    "title": "Phase 0: Plugin manifest and stub server",
    "status": "closed",
    "priority": 2,
    "type": "task",
    "assignee": "",
    "labels": [],
    "dependencies": []
  }
]
```

Returns `[]` when no issues exist.

---

### GET /api/ready

Returns open issues with no unresolved blockers, from `bd ready --json`.

**Response:** `BeadIssue[]`

Same shape as `/api/issues`. Only includes issues with `status: "open"` and no blocking dependencies.

---

### GET /api/blocked

Returns issues with unresolved blockers, from `bd blocked --json`.

**Response:** `BeadIssue[]`

Same shape as `/api/issues`. Only includes issues that have unresolved blocking dependencies.

---

### GET /api/issue/:id

Returns a single issue by ID, from `bd show <id> --json`.

**Parameters:**
- `:id` — Issue ID (e.g., `beads-board-r9g`). Must match `/^[\w-]+$/`.

**Response:** `BeadIssue`

```json
{
  "id": "beads-board-r9g",
  "title": "Phase 0: Plugin manifest and stub server",
  "status": "closed",
  "priority": 2,
  "type": "task",
  "description": "Tasks 1-2: Create plugin.json, open.md slash command...",
  "assignee": "",
  "labels": [],
  "dependencies": []
}
```

**Errors:**
- `400` — Invalid issue ID format
- `500` — Issue not found or `bd` command failed

---

### GET /api/git-log

Returns recent git commits as JSON.

**Query Parameters:**
- `branch` (optional) — Branch name. Defaults to current branch. Must match `/^[\w\/.@{}-]+$/`.
- `limit` (optional) — Max commits to return. Defaults to 50. Clamped to 1–500.

**Response:** `GitCommit[]`

```json
[
  {
    "hash": "b28fa9b",
    "message": "feat: add start/stop slash commands, replace open command",
    "author": "Stuart Rimel",
    "date": "2026-03-08 13:25:43 -0700"
  }
]
```

**Errors:**
- `400` — Invalid branch name

---

### GET /api/branches

Returns all local branches and the current branch.

**Response:**

```json
{
  "branches": ["main", "feature-branch"],
  "current": "main"
}
```

---

### GET /api/agent-logs

Discovers supported local AI agent logs, normalizes them, and returns grouped summaries by provider and project/workspace.

**Query Parameters:**
- `refresh` (optional) — Set to `1` to bypass the server's 10 second in-memory cache and rescan disk immediately.

**Response:** `AgentLogsResponse`

```json
{
  "providers": [
    {
      "id": "codex",
      "label": "Codex",
      "available": true,
      "status": "ready",
      "warnings": [],
      "workspaceCount": 1,
      "sessionCount": 2,
      "scannedAt": "2026-03-10T12:00:00.000Z",
      "workspaces": [
        {
          "id": "beads-board",
          "name": "beads-board",
          "path": "/Users/wise/dev/beads-board",
          "sessionCount": 2,
          "latestActivityAt": "2026-03-10T12:00:00.000Z",
          "truncated": false,
          "sessions": [
            {
              "id": "session-123",
              "title": "Investigate build failure",
              "preview": "Investigate flaky build failures",
              "startedAt": "2026-03-10T11:00:00.000Z",
              "updatedAt": "2026-03-10T12:00:00.000Z",
              "entryCount": 14,
              "path": "/Users/wise/.codex/sessions/2026/03/10/session-123.jsonl",
              "hasDetail": true
            }
          ]
        }
      ]
    }
  ]
}
```

**Notes:**
- V1 supports `codex`, `claude-code`, `vscode`, and `gemini`.
- Responses are grouped as `provider -> workspace -> sessions`.
- Session lists are capped to the newest 25 sessions per workspace.
- Malformed files are skipped and surfaced as provider warnings instead of failing the whole response.

---

### GET /api/agent-logs/session

Returns the normalized detail for a single session selected from `/api/agent-logs`.

**Query Parameters:**
- `source` — Provider ID: `codex`, `claude-code`, `vscode`, or `gemini`
- `workspace` — Workspace ID returned by `/api/agent-logs`
- `session` — Session ID returned by `/api/agent-logs`
- `refresh` (optional) — Set to `1` to bypass cache and rescan before loading detail

**Response:** `AgentLogSessionDetail`

```json
{
  "source": "codex",
  "workspaceId": "beads-board",
  "sessionId": "session-123",
  "title": "Investigate build failure",
  "preview": "Investigate flaky build failures",
  "startedAt": "2026-03-10T11:00:00.000Z",
  "updatedAt": "2026-03-10T12:00:00.000Z",
  "entryCount": 14,
  "path": "/Users/wise/.codex/sessions/2026/03/10/session-123.jsonl",
  "hasDetail": true,
  "entries": [
    {
      "id": "entry-1",
      "ts": "2026-03-10T11:01:00.000Z",
      "role": "user",
      "kind": "message",
      "text": "Investigate flaky build failures",
      "metadata": {}
    },
    {
      "id": "entry-2",
      "ts": "2026-03-10T11:02:00.000Z",
      "role": "assistant",
      "kind": "message",
      "text": "I found a race in the asset pipeline.",
      "metadata": {}
    }
  ]
}
```

**Errors:**
- `400` — Missing `source`, `workspace`, or `session`
- `404` — Session no longer exists or no matching detail file was found
- `500` — Unexpected server error

---

## Error Responses

All errors return JSON:

```json
{
  "error": "description of what went wrong"
}
```

Common status codes:
- `400` — Invalid input (bad issue ID, branch name)
- `500` — Server error (bd/git command failed, not installed)

## TypeScript Types

```typescript
interface BeadIssue {
  id: string
  title: string
  status: string
  priority: number
  type: string
  assignee?: string
  labels?: string[]
  dependencies?: string[]
  description?: string
  created_at?: string
  updated_at?: string
}

interface GitCommit {
  hash: string
  message: string
  author: string
  date: string
}

interface BranchesResponse {
  branches: string[]
  current: string
}

type AgentLogSourceId = 'codex' | 'claude-code' | 'vscode' | 'gemini'

interface AgentLogEntry {
  id: string
  ts?: string
  role: string
  kind: string
  text: string
  metadata?: Record<string, unknown>
}

interface AgentLogSessionSummary {
  id: string
  title: string
  preview?: string
  startedAt?: string
  updatedAt?: string
  entryCount: number
  path: string
  hasDetail: boolean
}

interface AgentLogWorkspaceSummary {
  id: string
  name: string
  path?: string
  sessionCount: number
  latestActivityAt?: string
  truncated: boolean
  sessions: AgentLogSessionSummary[]
}

interface AgentLogProviderSummary {
  id: AgentLogSourceId
  label: string
  available: boolean
  status: 'ready' | 'unavailable' | 'error'
  warnings: string[]
  workspaceCount: number
  sessionCount: number
  scannedAt: string
  workspaces: AgentLogWorkspaceSummary[]
}

interface AgentLogsResponse {
  providers: AgentLogProviderSummary[]
}

interface AgentLogSessionDetail extends AgentLogSessionSummary {
  source: AgentLogSourceId
  workspaceId: string
  sessionId: string
  entries: AgentLogEntry[]
}
```
