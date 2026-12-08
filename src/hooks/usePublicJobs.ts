import { useEffect, useState, useMemo } from 'react'
import { fetchPublicJobs } from '../lib/publicJobsService'
import {
  computeInventoryCounts,
  type NormalizedJobRecord,
  type InventoryCounts,
} from '../lib/normalization'

export interface UsePublicJobsResult {
  jobs: NormalizedJobRecord[]
  activeJobs: NormalizedJobRecord[]
  counts: InventoryCounts
  loading: boolean
  error: string | null
}

export function usePublicJobs(options?: { limit?: number; includeClosed?: boolean }): UsePublicJobsResult {
  const [jobs, setJobs] = useState<NormalizedJobRecord[]>([])
  const [loading, setLoading] = useState<boolean>(true)
  const [error, setError] = useState<string | null>(null)

  const limit = options?.limit ?? 200
  const includeClosed = options?.includeClosed ?? false

  useEffect(() => {
    let isMounted = true

    async function load() {
      try {
        setLoading(true)
        setError(null)
        const data = await fetchPublicJobs({ limit, includeClosed })
        if (isMounted) {
          setJobs(data)
        }
      } catch (err: unknown) {
        if (isMounted) {
          setError(err instanceof Error ? err.message : 'Unable to load current job listings.')
        }
      } finally {
        if (isMounted) {
          setLoading(false)
        }
      }
    }

    void load()
    return () => {
      isMounted = false
    }
  }, [limit, includeClosed])

  const activeJobs = useMemo(
    () => jobs.filter((job) => job.isIndexableJob),
    [jobs]
  )

  const counts = useMemo(
    () => computeInventoryCounts(activeJobs),
    [activeJobs]
  )

  return { jobs, activeJobs, counts, loading, error }
}
