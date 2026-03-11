# Architecture

## Overview

beads-board is a read-only local dashboard for development workflows. It now exposes three top-level views:

- `Board` — visualizes Beads issues as a kanban board alongside a git log
- `Dependency Graph` — renders issue relationships as a graph
- `Agent Logs` — auto-discovers local AI agent chat/session history and renders it as a grouped log browser

The app runs as a local HTTP server and serves a built React client.

## System Diagram

```
┌─────────────────────────────────────────────────┐
│  Browser                                        │
│  React app polls API endpoints                  │
│  ├── Board view                                 │
│  │   ├── KanbanBoard                            │
│  │   └── GitLog                                 │
│  ├── Dependency Graph view                      │
│  └── Agent Logs view                            │
│      ├── Provider / workspace rail              │
│      └── Session detail / transcript pane       │
└──────────────────┬──────────────────────────────┘
                   │ GET /api/*
                   ▼
┌─────────────────────────────────────────────────┐
│  Node.js HTTP Server (server/index.js)          │
│  stdlib only: node:http, node:fs,               │
│  node:child_process, node:path, node:url,       │
│  node:os                                        │
│                                                 │
│  ├── API routes → spawn bd/git CLI              │
│  ├── Agent log providers → read local files     │
│  │   and normalize summaries/details            │
│  └── Static files → serve server/dist/          │
└──────────────────┬──────────────────────────────┘
                   │ execFile() / fs.readFile()
                   ▼
┌─────────────────────────────────────────────────┐
│  bd CLI          │  git CLI                     │
│  bd list --json  │  git log --format=...        │
│  bd ready --json │  git branch --format=...     │
│  bd blocked      │  git rev-parse               │
│                                                 │
│  Local agent files                              │
│  ~/.codex/...                                   │
│  ~/.claude/...                                  │
│  ~/Library/Application Support/Code/...         │
│  ~/.gemini/tmp/...                              │
└─────────────────────────────────────────────────┘
```

## Key Design Decisions

### CLI over direct database access

All data comes from `bd <command> --json` and `git` CLI calls. The Beads CLI is the stable integration surface — we never query Dolt/SQL directly. If the Beads schema changes, `bd` handles it.

### Zero server dependencies

The server uses only Node.js stdlib modules. No Express, no Fastify, no npm install required to run the server. This keeps installation trivial: just `node server/index.js`.

### Server-side aggregation for agent logs

Agent log discovery and parsing happen entirely on the server. The client never reads the filesystem directly. This keeps the UI simple, avoids duplicating parsing logic, and makes it easy to normalize different providers into one shape.

V1 supports:

- `Codex` via `~/.codex/session_index.jsonl`, `~/.codex/sessions/**`, and history fallback data
- `Claude Code` via `~/.claude/tasks/**` and `~/Library/Application Support/Claude/claude-code-sessions/**`
- `VS Code` native chat sessions via `Code/User/workspaceStorage/*/chatSessions` and `globalStorage/emptyWindowChatSessions`
- `Gemini CLI` JSON sessions via `~/.gemini/tmp/*/chats/session-*.json`

The server treats all sources as read-only snapshots, skips malformed files, and returns provider warnings instead of failing the entire endpoint.

### Summary/detail split for performance

`/api/agent-logs` returns a compact summary payload grouped as `provider -> workspace -> sessions`, capped to the newest 25 sessions per workspace. `/api/agent-logs/session` loads full normalized entries only for the selected session. This keeps initial payloads small while still allowing full transcript previews on demand.

### Short-lived cache over repeated rescans

Agent log summaries use a 10 second in-memory cache. This reduces repeated filesystem scans while keeping the view responsive. The client can force a rescan with `refresh=1`, and the Agent Logs tab uses slower polling than the board to reduce disk churn.

### Pre-built UI assets

The React app builds to `server/dist/` and the built files are committed to the repo. End users never need to run `npm install` or `npm run build` — the server serves the pre-built assets directly.

### Polling over WebSockets

The UI polls API endpoints every 5 seconds. WebSockets would require a dependency or significant custom code. For a local, single-user dev tool, polling is simpler and sufficient.

## Directory Structure

```
beads-board/
├── server/
│   ├── index.js              # HTTP server + API (single file, stdlib only)
│   └── dist/                 # Built React app (committed)
├── ui/
│   ├── src/
│   │   ├── App.tsx           # Top-level view switching
│   │   ├── components/       # React components
│   │   │   ├── KanbanBoard.tsx
│   │   │   ├── KanbanColumn.tsx
│   │   │   ├── BeadCard.tsx
│   │   │   ├── GitLog.tsx
│   │   │   ├── AgentLogsView.tsx
│   │   │   ├── CommitEntry.tsx
│   │   │   ├── BranchSelector.tsx
│   │   │   └── ThemeToggle.tsx
│   │   ├── hooks/            # React hooks
│   │   │   ├── usePolling.ts
│   │   │   ├── useBeadsApi.ts
│   │   │   └── useTheme.ts
│   │   └── lib/
│   │       ├── types.ts      # TypeScript interfaces
│   │       └── utils.ts      # shadcn cn() helper
│   └── components/ui/        # shadcn/ui components
├── bin/
│   └── beads-board.js        # CLI entry point (bdui command)
└── docs/
    ├── architecture.md
    ├── api.md
    └── contributing.md
```

## Data Flow

1. **UI mounts** → fetches summary endpoints and shows loading states
2. **Server receives request**:
   - Beads and git routes shell out to `bd` and `git`
   - Agent log routes scan supported on-disk locations and normalize results
3. **Server responds** → JSON is returned in a shared shape
4. **UI updates** → React re-renders the active view
5. **Polling hooks refresh**:
   - board/git data refresh on the existing fast interval
   - agent logs refresh on a slower interval and support manual refresh

## Agent Logs Data Model

The Agent Logs UI consumes a normalized model shared across providers:

- `provider`
  - metadata such as availability, warning state, and scan timestamp
- `workspace`
  - a project/workspace grouping, usually inferred from a real path or provider metadata
- `session`
  - title, preview, timestamps, entry count, and source file path
- `entry`
  - normalized transcript event with `role`, `kind`, `text`, optional timestamp, and metadata

This lets the UI present different tools with one consistent interaction model, even when their underlying storage formats differ.

## Kanban Column Mapping

| Bead Status | Column | Source |
|---|---|---|
| `open` (no blockers) | Ready | `bd ready --json` |
| `in_progress` | In Progress | `bd list --json`, filtered |
| `blocked` | Blocked | `bd blocked --json` |
| `closed` | Done | `bd list --json`, filtered |
