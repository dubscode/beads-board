import { useMemo, useState } from 'react'
import { RefreshCw, FileText, ChevronDown, ChevronRight } from 'lucide-react'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { useAgentLogs, useAgentLogSession } from '@/hooks/useBeadsApi'
import type { AgentLogSessionSummary } from '@/lib/types'

interface SelectedSession {
  source: string
  workspaceId: string
  sessionId: string
}

type RawViewMode = 'normalized' | 'raw-file'

function formatTimestamp(value: string | null) {
  if (!value) return 'Unknown'
  return new Date(value).toLocaleString()
}

function formatSize(bytes: number | undefined) {
  if (!bytes || Number.isNaN(bytes)) return 'Unknown'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function toJsonCode(value: unknown) {
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

export function AgentLogsView() {
  const { data, loading, error, lastUpdated, refresh } = useAgentLogs()
  const [selected, setSelected] = useState<SelectedSession | null>(null)
  const [showTranscript, setShowTranscript] = useState(false)
  const [showRawRecords, setShowRawRecords] = useState(true)
  const [rawViewMode, setRawViewMode] = useState<RawViewMode>('normalized')
  const [collapsedProviders, setCollapsedProviders] = useState<Record<string, boolean>>({})
  const { data: detail, loading: detailLoading, error: detailError, refresh: refreshDetail } = useAgentLogSession(selected)

  const providers = data?.providers || []
  const hasAnySessions = providers.some(provider => provider.workspaces.some(workspace => workspace.sessions.length > 0))

  const selectedSummary = useMemo(() => {
    if (!selected) return null
    for (const provider of providers) {
      if (provider.id !== selected.source) continue
      for (const workspace of provider.workspaces) {
        if (workspace.id !== selected.workspaceId) continue
        return workspace.sessions.find(session => session.id === selected.sessionId) || null
      }
    }
    return null
  }, [providers, selected])

  const selectedProvider = useMemo(() => {
    if (!selected) return null
    return providers.find(provider => provider.id === selected.source) || null
  }, [providers, selected])

  const rawJson = useMemo(() => {
    if (!detail) return ''
    if (rawViewMode === 'normalized') {
      return toJsonCode({
        source: detail.source,
        workspaceId: detail.workspaceId,
        sessionId: detail.sessionId,
        title: detail.title,
        preview: detail.preview,
        startedAt: detail.startedAt,
        updatedAt: detail.updatedAt,
        entryCount: detail.entryCount,
        path: detail.path,
        hasDetail: detail.hasDetail,
        stats: detail.stats,
        entries: detail.entries,
      })
    }
    return toJsonCode(detail.rawFile?.parsed ?? { message: 'No raw file payload available.' })
  }, [detail, rawViewMode])

  const handleSelect = (source: string, workspaceId: string, session: AgentLogSessionSummary) => {
    setSelected({ source, workspaceId, sessionId: session.id })
    setShowTranscript(false)
    setShowRawRecords(true)
    setRawViewMode('normalized')
  }

  const handleRefresh = () => {
    refresh()
    if (selected) refreshDetail()
  }

  const toggleProvider = (providerId: string) => {
    setCollapsedProviders(prev => ({
      ...prev,
      [providerId]: !prev[providerId],
    }))
  }

  return (
    <main className="flex flex-1 min-h-0">
      <aside className="w-[340px] border-r border-border bg-card/50 shrink-0 flex flex-col min-h-0">
        <div className="flex items-center justify-between px-4 py-3 border-b border-border">
          <div>
            <h2 className="text-sm font-semibold">Agent Logs</h2>
            <p className="text-xs text-muted-foreground">
              {lastUpdated ? `Updated ${lastUpdated.toLocaleTimeString()}` : 'Discovering local agent sessions'}
            </p>
          </div>
          <button
            onClick={handleRefresh}
            className="inline-flex items-center gap-2 rounded-md border border-border px-3 py-1.5 text-xs hover:bg-accent transition-colors"
            aria-label="Refresh agent logs"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>

        <ScrollArea className="flex-1 min-h-0">
          <div className="p-3 space-y-3">
            {loading && !data ? (
              Array.from({ length: 4 }).map((_, index) => (
                <div key={index} className="space-y-2">
                  <Skeleton className="h-4 w-28" />
                  <Skeleton className="h-16 w-full" />
                </div>
              ))
            ) : error ? (
              <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
                {error}
              </div>
            ) : !hasAnySessions ? (
              <div className="rounded-lg border border-border bg-background p-4 text-sm text-muted-foreground">
                No supported agent logs were discovered yet.
              </div>
            ) : (
              providers.map(provider => (
                <section key={provider.id} className="rounded-lg border border-border bg-background overflow-hidden">
                  <button
                    onClick={() => toggleProvider(provider.id)}
                    className="w-full px-3 py-2 border-b border-border text-left hover:bg-accent/40 transition-colors"
                    aria-label={`Toggle ${provider.label} sessions`}
                    aria-expanded={!collapsedProviders[provider.id]}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2">
                        {collapsedProviders[provider.id] ? (
                          <ChevronRight className="h-4 w-4 text-muted-foreground" />
                        ) : (
                          <ChevronDown className="h-4 w-4 text-muted-foreground" />
                        )}
                        <h3 className="text-sm font-medium">{provider.label}</h3>
                      </div>
                      <span className="text-xs text-muted-foreground">{provider.sessionCount} sessions</span>
                    </div>
                    <p className="text-xs text-muted-foreground mt-1">
                      {provider.available ? provider.status : 'unavailable'}
                    </p>
                    {provider.warnings.length > 0 && (
                      <p className="text-xs text-amber-500 mt-1">{provider.warnings[0]}</p>
                    )}
                  </button>
                  {!collapsedProviders[provider.id] && (
                    <div className="divide-y divide-border">
                    {provider.workspaces.length === 0 ? (
                      <div className="px-3 py-3 text-xs text-muted-foreground">No sessions found</div>
                    ) : provider.workspaces.map(workspace => (
                      <div key={workspace.id} className="px-3 py-2">
                        <div className="flex items-center justify-between gap-2 mb-2">
                          <div>
                            <p className="text-sm font-medium">{workspace.name}</p>
                            <p className="text-xs text-muted-foreground">
                              {workspace.path || 'No workspace path'}
                            </p>
                          </div>
                          <span className="text-xs text-muted-foreground">{workspace.sessionCount}</span>
                        </div>
                        <div className="space-y-1">
                          {workspace.sessions.map(session => {
                            const active = selected?.source === provider.id
                              && selected.workspaceId === workspace.id
                              && selected.sessionId === session.id
                            return (
                              <button
                                key={session.id}
                                onClick={() => handleSelect(provider.id, workspace.id, session)}
                                className={`w-full rounded-md border px-3 py-2 text-left transition-colors ${
                                  active
                                    ? 'border-primary/40 bg-primary/10'
                                    : 'border-transparent hover:border-border hover:bg-accent/70'
                                }`}
                              >
                                <div className="flex items-center gap-2">
                                  <FileText className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                                  <span className="text-sm font-medium truncate">{session.title}</span>
                                </div>
                                <p className="mt-1 text-xs text-muted-foreground line-clamp-2">{session.preview || 'No preview available'}</p>
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    ))}
                    </div>
                  )}
                </section>
              ))
            )}
          </div>
        </ScrollArea>
      </aside>

      <section className="flex-1 min-w-0 flex flex-col">
        <div className="px-5 py-4 border-b border-border">
          {selectedSummary ? (
            <>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="text-xs uppercase tracking-wider text-muted-foreground mb-2">
                    {selectedProvider?.label || selected?.source?.replace('-', ' ')}
                  </p>
                  <h2 className="text-xl font-semibold">{selectedSummary.title}</h2>
                  <p className="text-sm text-muted-foreground mt-2">{selectedSummary.path}</p>
                </div>
                <div className="text-right text-xs text-muted-foreground shrink-0">
                  <p>Started {formatTimestamp(selectedSummary.startedAt)}</p>
                  <p>Updated {formatTimestamp(selectedSummary.updatedAt)}</p>
                  <p>{selectedSummary.entryCount} entries</p>
                </div>
              </div>
            </>
          ) : (
            <>
              <h2 className="text-xl font-semibold">Agent Logs</h2>
              <p className="text-sm text-muted-foreground mt-2">
                Pick a session from the sidebar to inspect its summary and transcript.
              </p>
            </>
          )}
        </div>

        <ScrollArea className="flex-1 min-h-0">
          <div className="p-5 space-y-6">
            {!selectedSummary ? (
              <div className="rounded-xl border border-dashed border-border p-8 text-center text-muted-foreground">
                No session selected.
              </div>
            ) : detailLoading && !detail ? (
              <div className="space-y-3">
                <Skeleton className="h-5 w-32" />
                <Skeleton className="h-20 w-full" />
              </div>
            ) : detailError ? (
              <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive">
                {detailError}
              </div>
            ) : (
              <>
                <section className="rounded-xl border border-border bg-card p-4">
                  <h3 className="text-sm font-semibold mb-3">Summary</h3>
                  <p className="text-sm leading-6 text-foreground">
                    {detail?.preview || selectedSummary.preview || 'No summary available.'}
                  </p>
                </section>

                <section className="rounded-xl border border-border bg-card p-4">
                  <h3 className="text-sm font-semibold mb-3">Session details</h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs text-muted-foreground">
                    <p>Source: {selectedProvider?.label || detail?.source || 'Unknown'}</p>
                    <p>Workspace: {selected?.workspaceId || 'Unknown'}</p>
                    <p>Raw records: {detail?.stats?.rawRecordCount ?? 0}</p>
                    <p>Extracted entries: {detail?.stats?.extractedEntryCount ?? detail?.entries.length ?? 0}</p>
                    <p>Dropped records: {detail?.stats?.droppedRecordCount ?? 0}</p>
                    <p>File size: {formatSize(detail?.rawFile?.sizeBytes)}</p>
                    <p>Format: {detail?.rawFile?.format || 'unknown'}</p>
                    <p>Truncated: {detail?.rawFile?.truncated ? 'yes' : 'no'}</p>
                  </div>
                  {detail?.rawFile?.parseError && (
                    <p className="text-xs text-amber-500 mt-3">Parse warning: {detail.rawFile.parseError}</p>
                  )}
                </section>

                <section className="rounded-xl border border-border bg-card overflow-hidden">
                  <button
                    onClick={() => setShowTranscript(value => !value)}
                    className="w-full flex items-center justify-between px-4 py-3 hover:bg-accent/50 transition-colors"
                  >
                    <div className="flex items-center gap-2">
                      {showTranscript ? (
                        <ChevronDown className="h-4 w-4 text-muted-foreground" />
                      ) : (
                        <ChevronRight className="h-4 w-4 text-muted-foreground" />
                      )}
                      <span className="text-sm font-semibold">Transcript</span>
                    </div>
                    <span className="text-xs text-muted-foreground">
                      {detail?.entries.length || 0} entries
                    </span>
                  </button>
                  {showTranscript && (
                    <>
                      <Separator />
                      <div className="divide-y divide-border">
                        {detail?.entries.length ? detail.entries.map(entry => (
                          <div key={entry.id} className="px-4 py-3">
                            <div className="flex items-center justify-between gap-3 mb-2">
                              <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                                {entry.role}
                              </span>
                              <span className="text-xs text-muted-foreground">{formatTimestamp(entry.ts)}</span>
                            </div>
                            <p className="text-sm leading-6 whitespace-pre-wrap">{entry.text}</p>
                          </div>
                        )) : (
                          <div className="px-4 py-6 text-sm text-muted-foreground">
                            No transcript detail is available for this source yet.
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </section>

                <section className="rounded-xl border border-border bg-card overflow-hidden">
                  <button
                    onClick={() => setShowRawRecords(value => !value)}
                    className="w-full flex items-center justify-between px-4 py-3 hover:bg-accent/50 transition-colors"
                  >
                    <div className="flex items-center gap-2">
                      {showRawRecords ? (
                        <ChevronDown className="h-4 w-4 text-muted-foreground" />
                      ) : (
                        <ChevronRight className="h-4 w-4 text-muted-foreground" />
                      )}
                      <span className="text-sm font-semibold">Raw Records</span>
                    </div>
                    <span className="text-xs text-muted-foreground">
                      {detail?.rawFile?.format?.toUpperCase() || 'N/A'}
                    </span>
                  </button>
                  {showRawRecords && (
                    <>
                      <Separator />
                      <div className="px-4 py-3">
                        <div className="flex items-center gap-2 mb-3">
                          <button
                            onClick={() => setRawViewMode('normalized')}
                            className={`rounded-md border px-2.5 py-1 text-xs transition-colors ${
                              rawViewMode === 'normalized'
                                ? 'border-primary/40 bg-primary/10 text-foreground'
                                : 'border-border text-muted-foreground hover:bg-accent'
                            }`}
                            aria-label="Normalized JSON"
                          >
                            Normalized JSON
                          </button>
                          <button
                            onClick={() => setRawViewMode('raw-file')}
                            className={`rounded-md border px-2.5 py-1 text-xs transition-colors ${
                              rawViewMode === 'raw-file'
                                ? 'border-primary/40 bg-primary/10 text-foreground'
                                : 'border-border text-muted-foreground hover:bg-accent'
                            }`}
                            aria-label="Raw file JSON"
                          >
                            Raw File JSON
                          </button>
                        </div>
                        <pre className="max-h-[420px] overflow-auto rounded-md border border-border bg-background p-3 text-xs leading-5 text-foreground whitespace-pre">
                          <code>{rawJson}</code>
                        </pre>
                      </div>
                    </>
                  )}
                </section>
              </>
            )}
          </div>
        </ScrollArea>
      </section>
    </main>
  )
}
