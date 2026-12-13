import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { BookingStatus, type BookingResponse } from '@nexa/shared'
import {
  AlertCircle,
  CalendarDays,
  CheckCircle2,
  Clock,
  MapPin,
  Phone,
  Play,
  RefreshCw,
  ThumbsDown,
  ThumbsUp,
  TrendingUp,
  X,
} from 'lucide-react'
import { api } from '../../lib/api-client'
import { describeError } from '../../lib/errors'
import { useToast } from '@/hooks/use-toast'

interface VendorMetrics {
  vendorId: string
  totalSales: number
  totalBookings: number
  completedBookings?: number
  activeBookings?: number
  pendingCompletionBookings?: number
}

type FilterTab = 'active' | 'completed' | 'all'

export default function VendorDashboardPage() {
  const { toast } = useToast()
  const [jobs, setJobs] = useState<BookingResponse[]>([])
  const [metrics, setMetrics] = useState<VendorMetrics | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState<FilterTab>('active')
  const [busyId, setBusyId] = useState<string | null>(null)

  const [confirmModalJob, setConfirmModalJob] = useState<BookingResponse | null>(null)
  const [completionNotes, setCompletionNotes] = useState('')

  const loadData = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [jobsRes, metricsRes] = await Promise.all([
        api.get<BookingResponse[]>('/vendors/me/bookings'),
        api.get<VendorMetrics>('/vendors/me/metrics'),
      ])
      setJobs(jobsRes.data)
      setMetrics(metricsRes.data)
    } catch (err) {
      setError(describeError(err, 'Could not load your assigned jobs.'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    Promise.all([
      api.get<BookingResponse[]>('/vendors/me/bookings'),
      api.get<VendorMetrics>('/vendors/me/metrics'),
    ])
      .then(([jobsRes, metricsRes]) => {
        if (cancelled) return
        setError(null)
        setJobs(jobsRes.data)
        setMetrics(metricsRes.data)
      })
      .catch((err) => {
        if (cancelled) return
        setError(describeError(err, 'Could not load your assigned jobs.'))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const filteredJobs = useMemo(() => {
    if (filter === 'active') {
      return jobs.filter(
        (j) =>
          j.status !== BookingStatus.COMPLETED &&
          j.status !== BookingStatus.CANCELLED,
      )
    }
    if (filter === 'completed') {
      return jobs.filter((j) => j.status === BookingStatus.COMPLETED)
    }
    return jobs
  }, [jobs, filter])

  const runAction = async (
    bookingId: string,
    endpoint: 'accept' | 'decline' | 'start' | 'complete',
    body?: { notes?: string },
    successMessage?: string,
  ) => {
    try {
      setBusyId(bookingId)
      await api.patch(`/vendors/me/bookings/${bookingId}/${endpoint}`, body ?? {})
      toast({
        title: 'Job Updated',
        description: successMessage ?? 'Booking status updated.',
      })
      setConfirmModalJob(null)
      setCompletionNotes('')
      await loadData()
    } catch (err) {
      toast({
        title: 'Update Failed',
        description: describeError(err),
        variant: 'destructive',
      })
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display font-bold text-2xl sm:text-3xl text-nexa-text">
            Assigned Wash Jobs
          </h1>
          <p className="text-xs sm:text-sm text-nexa-text-secondary">
            Accept assigned washes and confirm completion once each wash is done.
          </p>
        </div>
        <button
          type="button"
          onClick={loadData}
          disabled={loading}
          className="inline-flex items-center gap-2 self-start px-3.5 py-2 rounded-xl border border-nexa-border-subtle bg-nexa-bg-elevated/60 hover:bg-nexa-bg-elevated text-xs font-semibold text-nexa-text disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* METRICS */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="glass-card p-4">
          <span className="text-[11px] font-bold uppercase tracking-wider text-nexa-text-secondary">
            Pending Confirmation
          </span>
          <p className="font-display font-extrabold text-2xl text-amber-300 mt-1">
            {metrics?.pendingCompletionBookings ??
              jobs.filter(
                (j) =>
                  j.status !== BookingStatus.COMPLETED &&
                  j.status !== BookingStatus.CANCELLED,
              ).length}
          </p>
        </div>
        <div className="glass-card p-4">
          <span className="text-[11px] font-bold uppercase tracking-wider text-nexa-text-secondary">
            Completed Washes
          </span>
          <p className="font-display font-extrabold text-2xl text-nexa-mint mt-1">
            {metrics?.completedBookings ??
              jobs.filter((j) => j.status === BookingStatus.COMPLETED).length}
          </p>
        </div>
        <div className="glass-card p-4">
          <span className="text-[11px] font-bold uppercase tracking-wider text-nexa-text-secondary">
            Total Assigned
          </span>
          <p className="font-display font-extrabold text-2xl text-nexa-text mt-1">
            {metrics?.totalBookings ?? jobs.length}
          </p>
        </div>
        <div className="glass-card p-4">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-nexa-text-secondary">
              Earned Payouts
            </span>
            <TrendingUp className="w-4 h-4 text-nexa-mint" />
          </div>
          <p className="font-display font-extrabold text-2xl text-nexa-text mt-1">
            £{(metrics?.totalSales ?? 0).toFixed(2)}
          </p>
        </div>
      </div>

      {/* FILTER TABS */}
      <div className="flex gap-2">
        {(
          [
            { key: 'active', label: 'Active & Awaiting Confirmation' },
            { key: 'completed', label: 'Confirmed Completed' },
            { key: 'all', label: 'All Jobs' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setFilter(tab.key)}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors ${
              filter === tab.key
                ? 'bg-nexa-mint/15 border-nexa-mint/40 text-nexa-mint'
                : 'border-nexa-border-subtle bg-nexa-bg text-nexa-text-secondary hover:text-nexa-text'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {error && (
        <div className="glass-card p-4 border border-nexa-error/30 bg-nexa-error/5 flex items-center gap-3 text-sm text-nexa-error">
          <AlertCircle className="w-5 h-5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="glass-card p-10 text-center text-sm text-nexa-text-secondary">
          Loading assigned jobs…
        </div>
      ) : filteredJobs.length === 0 ? (
        <div className="glass-card p-10 text-center text-sm text-nexa-text-secondary">
          No jobs in this view right now.
        </div>
      ) : (
        <div className="space-y-4">
          {filteredJobs.map((job) => {
            const isBusy = busyId === job.bookingId
            const canAccept = job.status === BookingStatus.ASSIGNED
            const canStart = job.status === BookingStatus.ACCEPTED
            const canConfirmComplete =
              job.status === BookingStatus.ASSIGNED ||
              job.status === BookingStatus.ACCEPTED ||
              job.status === BookingStatus.IN_PROGRESS

            return (
              <div
                key={job.bookingId}
                className="glass-card p-5 border border-nexa-border-subtle flex flex-col lg:flex-row justify-between gap-4"
              >
                <div className="space-y-2.5 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      to={`/vendor/bookings/${job.bookingId}`}
                      className="font-display font-bold text-base text-nexa-text hover:text-nexa-mint transition-colors"
                    >
                      {job.vehicleSummary}
                    </Link>
                    <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-nexa-bg-elevated border border-nexa-border-subtle text-nexa-text-secondary">
                      {job.bookingReference || job.bookingId.slice(0, 8).toUpperCase()}
                    </span>
                    <span className="text-xs px-2.5 py-0.5 rounded-full font-semibold capitalize bg-blue-500/15 text-blue-300 border border-blue-500/30">
                      {job.status.replace('_', ' ')}
                    </span>
                    {job.vendorConfirmedAt && (
                      <span className="inline-flex items-center gap-1 text-[11px] px-2.5 py-0.5 rounded-full bg-nexa-mint/15 text-nexa-mint border border-nexa-mint/30 font-semibold">
                        <CheckCircle2 className="w-3 h-3" />
                        Confirmed {new Date(job.vendorConfirmedAt).toLocaleDateString('en-GB')}
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-nexa-text-secondary">
                    <div className="flex items-center gap-1.5">
                      <CalendarDays className="w-3.5 h-3.5 text-nexa-mint shrink-0" />
                      <span>
                        {new Date(job.bookingTime).toLocaleString('en-GB', {
                          dateStyle: 'medium',
                          timeStyle: 'short',
                        })}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Phone className="w-3.5 h-3.5 text-nexa-mint shrink-0" />
                      <span>
                        {job.customerName || 'Customer'}
                        {job.servicePhone || job.customerPhone
                          ? ` · ${job.servicePhone || job.customerPhone}`
                          : ''}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 sm:col-span-2">
                      <MapPin className="w-3.5 h-3.5 text-nexa-mint shrink-0" />
                      <span className="truncate">{job.serviceAddress}</span>
                    </div>
                  </div>

                  {job.addons && job.addons.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {job.addons.map((a) => (
                        <span
                          key={a.addonId}
                          className="text-[10px] px-2 py-0.5 rounded-lg bg-nexa-bg border border-nexa-border-subtle text-nexa-text-secondary"
                        >
                          {a.name}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap lg:flex-col items-stretch lg:items-end justify-between gap-2 shrink-0 lg:min-w-[210px]">
                  <Link
                    to={`/vendor/bookings/${job.bookingId}`}
                    className="text-xs text-nexa-mint font-semibold hover:underline"
                  >
                    View Full Details →
                  </Link>

                  <div className="flex flex-wrap gap-2">
                    {canAccept && (
                      <>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            runAction(job.bookingId, 'accept', undefined, 'Job accepted.')
                          }
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-blue-500/15 border border-blue-500/30 text-blue-300 text-xs font-semibold hover:bg-blue-500/25 disabled:opacity-50"
                        >
                          <ThumbsUp className="w-3.5 h-3.5" />
                          Accept
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            runAction(
                              job.bookingId,
                              'decline',
                              undefined,
                              'Job declined and returned to dispatch queue.',
                            )
                          }
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-nexa-error/30 bg-nexa-error/10 text-nexa-error text-xs font-semibold hover:bg-nexa-error/20 disabled:opacity-50"
                        >
                          <ThumbsDown className="w-3.5 h-3.5" />
                          Decline
                        </button>
                      </>
                    )}

                    {canStart && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          runAction(job.bookingId, 'start', undefined, 'Wash marked in progress.')
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-300 text-xs font-semibold hover:bg-amber-500/25 disabled:opacity-50"
                      >
                        <Play className="w-3.5 h-3.5" />
                        Start Wash
                      </button>
                    )}

                    {canConfirmComplete && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setConfirmModalJob(job)
                          setCompletionNotes('')
                        }}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-nexa-mint text-nexa-bg text-xs font-bold hover:bg-nexa-mint/90 disabled:opacity-50"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Confirm Wash Complete
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* COMPLETION CONFIRMATION MODAL */}
      {confirmModalJob && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm">
          <div className="glass-card w-full max-w-md p-6 border border-nexa-border-subtle space-y-4">
            <div className="flex items-center justify-between border-b border-nexa-border-subtle pb-3">
              <h2 className="font-display font-bold text-lg text-nexa-text flex items-center gap-2">
                <CheckCircle2 className="w-5 h-5 text-nexa-mint" />
                Confirm Wash Completion
              </h2>
              <button
                type="button"
                onClick={() => setConfirmModalJob(null)}
                className="p-1 text-nexa-text-secondary hover:text-nexa-text"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="text-xs text-nexa-text-secondary space-y-1">
              <p className="text-sm font-semibold text-nexa-text">
                {confirmModalJob.vehicleSummary}
              </p>
              <p>
                Ref: {confirmModalJob.bookingReference || confirmModalJob.bookingId.slice(0, 8).toUpperCase()} ·{' '}
                {confirmModalJob.customerName}
              </p>
              <p className="flex items-center gap-1 text-nexa-mint pt-1">
                <Clock className="w-3.5 h-3.5" />
                Confirming marks this wash as fulfilled and unlocks vendor payout settlement.
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-nexa-text-secondary">
                Completion Notes (optional)
              </label>
              <textarea
                rows={3}
                value={completionNotes}
                onChange={(e) => setCompletionNotes(e.target.value)}
                placeholder="Any notes about the wash, vehicle condition, or customer handoff..."
                className="w-full rounded-xl border border-nexa-border-subtle bg-nexa-bg p-3 text-xs text-nexa-text focus:border-nexa-mint/40 focus:ring-0 resize-none"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-nexa-border-subtle">
              <button
                type="button"
                onClick={() => setConfirmModalJob(null)}
                className="px-4 py-2 rounded-xl border border-nexa-border-subtle text-xs font-semibold text-nexa-text-secondary hover:text-nexa-text"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyId === confirmModalJob.bookingId}
                onClick={() =>
                  runAction(
                    confirmModalJob.bookingId,
                    'complete',
                    { notes: completionNotes.trim() || undefined },
                    'Completion confirmed! Wash marked fulfilled.',
                  )
                }
                className="px-4 py-2 rounded-xl bg-nexa-mint text-nexa-bg text-xs font-bold hover:bg-nexa-mint/90 disabled:opacity-50"
              >
                {busyId === confirmModalJob.bookingId
                  ? 'Confirming…'
                  : 'Confirm Complete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
