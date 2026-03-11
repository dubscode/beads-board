import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '@/App'

const agentLogsPayload = {
  providers: [
    {
      id: 'codex',
      label: 'Codex',
      available: true,
      status: 'ready',
      warnings: [],
      workspaceCount: 1,
      sessionCount: 1,
      scannedAt: '2026-03-10T12:00:00.000Z',
      workspaces: [
        {
          id: 'acme-web',
          name: 'acme-web',
          path: '/tmp/acme-web',
          sessionCount: 1,
          latestActivityAt: '2026-03-10T12:00:00.000Z',
          truncated: false,
          sessions: [
            {
              id: 'codex-session-1',
              title: 'Codex Investigates',
              preview: 'Investigate flaky build failures',
              startedAt: '2026-03-10T11:00:00.000Z',
              updatedAt: '2026-03-10T12:00:00.000Z',
              entryCount: 2,
              path: '/tmp/.codex/sessions/codex-session-1.jsonl',
              hasDetail: true,
            },
          ],
        },
      ],
    },
    {
      id: 'claude-code',
      label: 'Claude Code',
      available: true,
      status: 'ready',
      warnings: [],
      workspaceCount: 1,
      sessionCount: 0,
      scannedAt: '2026-03-10T12:00:00.000Z',
      workspaces: [
        {
          id: 'claude-workspace',
          name: 'claude-workspace',
          path: '/tmp/claude-workspace',
          sessionCount: 0,
          latestActivityAt: null,
          truncated: false,
          sessions: [],
        },
      ],
    },
    {
      id: 'vscode',
      label: 'VS Code',
      available: true,
      status: 'ready',
      warnings: [],
      workspaceCount: 1,
      sessionCount: 0,
      scannedAt: '2026-03-10T12:00:00.000Z',
      workspaces: [
        {
          id: 'vscode-workspace',
          name: 'vscode-workspace',
          path: '/tmp/vscode-workspace',
          sessionCount: 0,
          latestActivityAt: null,
          truncated: false,
          sessions: [],
        },
      ],
    },
  ],
}

const agentLogSessionPayload = {
  source: 'codex',
  workspaceId: 'acme-web',
  sessionId: 'codex-session-1',
  title: 'Codex Investigates',
  preview: 'Investigate flaky build failures',
  startedAt: '2026-03-10T11:00:00.000Z',
  updatedAt: '2026-03-10T12:00:00.000Z',
  entryCount: 2,
  path: '/tmp/.codex/sessions/codex-session-1.jsonl',
  hasDetail: true,
  stats: {
    rawRecordCount: 2,
    extractedEntryCount: 2,
    droppedRecordCount: 0,
  },
  rawFile: {
    path: '/tmp/.codex/sessions/codex-session-1.jsonl',
    format: 'jsonl',
    sizeBytes: 320,
    truncated: false,
    parseError: null,
    parsed: [
      { role: 'user', text: 'Investigate flaky build failures' },
      { role: 'assistant', text: 'I found a race in the asset pipeline.' },
    ],
  },
  entries: [
    {
      id: 'entry-1',
      ts: '2026-03-10T11:01:00.000Z',
      role: 'user',
      kind: 'message',
      text: 'Investigate flaky build failures',
      metadata: {},
    },
    {
      id: 'entry-2',
      ts: '2026-03-10T11:02:00.000Z',
      role: 'assistant',
      kind: 'message',
      text: 'I found a race in the asset pipeline.',
      metadata: {},
    },
  ],
}

describe('App Agent Logs mode', () => {
  const originalFetch = globalThis.fetch
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/issues')) return new Response(JSON.stringify([]), { status: 200 })
    if (url.includes('/api/ready')) return new Response(JSON.stringify([]), { status: 200 })
    if (url.includes('/api/blocked')) return new Response(JSON.stringify([]), { status: 200 })
    if (url.includes('/api/project')) return new Response(JSON.stringify({ name: 'beads-board' }), { status: 200 })
    if (url.includes('/api/branches')) return new Response(JSON.stringify({ branches: ['main'], current: 'main' }), { status: 200 })
    if (url.includes('/api/git-log')) return new Response(JSON.stringify([]), { status: 200 })
    if (url.includes('/api/agent-logs/session')) return new Response(JSON.stringify(agentLogSessionPayload), { status: 200 })
    if (url.includes('/api/agent-logs')) return new Response(JSON.stringify(agentLogsPayload), { status: 200 })
    return new Response(JSON.stringify({ error: `Unhandled URL: ${url}` }), { status: 404 })
  })

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
    Storage.prototype.getItem = vi.fn(() => null)
    Storage.prototype.setItem = vi.fn()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    globalThis.fetch = originalFetch
  })

  it('switches to Agent Logs mode and loads grouped sessions with manual refresh support', async () => {
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: /agent logs/i }))

    expect(await screen.findByText('Codex')).toBeInTheDocument()
    expect(screen.getByText('Claude Code')).toBeInTheDocument()
    expect(screen.getByText('VS Code')).toBeInTheDocument()
    expect(screen.getByText('acme-web')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /toggle codex sessions/i }))
    expect(screen.queryByText('Codex Investigates')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /toggle codex sessions/i }))

    fireEvent.click(screen.getByText('Codex Investigates'))

    expect(await screen.findByText('Summary')).toBeInTheDocument()
    const summaryCard = screen.getByText('Summary').closest('section')
    expect(summaryCard).not.toBeNull()
    expect(within(summaryCard!).getByText('Investigate flaky build failures')).toBeInTheDocument()
    expect(screen.getByText('Raw Records')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /raw file json/i }))
    expect(screen.getByText(/"role": "assistant"/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /refresh agent logs/i }))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/api/agent-logs?refresh=1'))
    })
  })
})
