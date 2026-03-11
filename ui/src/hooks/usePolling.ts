import { useState, useEffect, useRef, useCallback } from 'react'

interface PollOptions {
  force?: boolean
}

export function usePolling<T>(
  fetchFn: (options?: PollOptions) => Promise<T>,
  intervalMs: number = 5000
) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null)
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const fetch = useCallback(async (options?: PollOptions) => {
    try {
      const result = await fetchFn(options)
      setData(result)
      setError(null)
      setLastUpdated(new Date())
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unknown error')
    } finally {
      setLoading(false)
    }
  }, [fetchFn])

  useEffect(() => {
    fetch({ force: false })
    intervalRef.current = setInterval(() => {
      fetch({ force: false })
    }, intervalMs)
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current)
    }
  }, [fetch, intervalMs])

  const refresh = useCallback(() => fetch({ force: true }), [fetch])

  return { data, error, loading, lastUpdated, refresh }
}
