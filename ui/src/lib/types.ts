export interface DependencyEdge {
  depends_on_id: string
  type: 'blocks' | 'parent-child' | string
}

export interface BeadIssue {
  id: string
  title: string
  status: string
  priority: number
  type: string
  issue_type?: string
  assignee?: string
  labels?: string[]
  dependencies?: string[] | DependencyEdge[]
  parent?: string
  description?: string
  created_at?: string
  updated_at?: string
}

export interface GitCommit {
  hash: string
  message: string
  body: string
  author: string
  date: string
}

export interface BranchesResponse {
  branches: string[]
  current: string
}

export type AgentLogSourceId = 'codex' | 'claude-code' | 'vscode' | 'gemini'

export interface AgentLogEntry {
  id: string
  ts: string | null
  role: string
  kind: string
  text: string
  metadata?: Record<string, unknown>
}

export interface AgentLogSessionSummary {
  id: string
  title: string
  preview: string
  startedAt: string | null
  updatedAt: string | null
  entryCount: number
  path: string
  hasDetail: boolean
}

export interface AgentLogWorkspaceSummary {
  id: string
  name: string
  path: string | null
  sessionCount: number
  latestActivityAt: string | null
  truncated: boolean
  sessions: AgentLogSessionSummary[]
}

export interface AgentLogProviderSummary {
  id: AgentLogSourceId
  label: string
  available: boolean
  status: string
  warnings: string[]
  workspaceCount: number
  sessionCount: number
  scannedAt: string
  workspaces: AgentLogWorkspaceSummary[]
}

export interface AgentLogsResponse {
  providers: AgentLogProviderSummary[]
}

export interface AgentLogSessionDetail {
  source: AgentLogSourceId
  workspaceId: string
  sessionId: string
  title: string
  preview: string
  startedAt: string | null
  updatedAt: string | null
  entryCount: number
  path: string
  hasDetail: boolean
  stats?: {
    rawRecordCount: number
    extractedEntryCount: number
    droppedRecordCount: number
  }
  rawFile?: {
    path: string
    format: 'json' | 'jsonl'
    sizeBytes: number
    truncated: boolean
    parseError: string | null
    parsed: unknown
  }
  entries: AgentLogEntry[]
}
