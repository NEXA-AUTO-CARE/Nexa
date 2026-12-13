import { useCallback, useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { BookingStatus, type BookingResponse } from '@nexa/shared'
import {
  AlertCircle,
  ArrowLeft,
  CalendarDays,
  Car,
  CheckCircle2,
  MapPin,
  Phone,
  Play,
  ThumbsDown,
  ThumbsUp,
  User,
} from 'lucide-react'
import { api } from '../../lib/api-client'
import { describeError } from '../../lib/errors'
import { useToast } from '@/hooks/use-toast'

export default function VendorBookingDetailsPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const { toast } = useToast()

  const [job, setJob] = useState<BookingResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notes, setNotes] = useState('')

  const loadJob = useCallback(async () => {
    if (!id) return
    try {
      setLoading(true)
      setError(null)
      const { data } = await api.get<BookingResponse>(`/vendors/me/bookings/${id}`)
      setJob(data)
    } catch (err) {
      setError(describeError(err, 'Could not load this job.'))
    } finally {
      setLoading(false)
    }
  }, [id])

  useEffect(() => {
    if (!id) return
    let cancelled = false
    api
      .get<BookingResponse>(`/vendors/me/bookings/${id}`)
      .then(({ data }) => {
        if (cancelled) return
        setError(null)
        setJob(data)
      })
      .catch((err) => {
        if (cancelled) return
        setError(describeError(err, 'Could not load this job.'))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [id])

  const triggerAction = async (
    endpoint: 'accept' | 'decline' | 'start' | 'complete',
    body?: { notes?: string },
  ) => {
    if (!id) return
    try {
      setBusy(true)
      await api.patch(`/vendors/me/bookings/${id}/${endpoint}`, body ?? {})
      toast({
        title: 'Success',
        description:
          endpoint === 'complete'
            ? 'Wash completion confirmed!'
            : endpoint === 'decline'
              ? 'Job declined and returned to dispatch.'
              : 'Booking status updated.',
      })
      if (endpoint === 'decline') {
        navigate('/vendor/dashboard', { replace: true })
        return
      }
      await loadJob()
    } catch (err) {
      toast({
        title: 'Action Failed',
        description: describeError(err),
        variant: 'destructive',
      })
    } finally {
      setBusy(false)
    }
  }

  if (loading) {
    return (
      <div className="glass-card p-10 text-center text-sm text-nexa-text-secondary">
        Loading job details…
      </div>
    )
  }

  if (error || !job) {
    return (
      <div className="glass-card p-10 text-center space-y-4">
        <AlertCircle className="w-10 h-10 text-nexa-error mx-auto" />
        <p className="text-sm text-nexa-error">{error || 'Booking not found'}</p>
        <button
          type="button"
          onClick={() => navigate('/vendor/dashboard')}
          className="text-xs font-semibold text-nexa-mint hover:underline"
        >
          Back to Assigned Jobs
        </button>
      </div>
    )
  }

  const canAccept = job.status === BookingStatus.ASSIGNED
  const canStart = job.status === BookingStatus.ACCEPTED
  const canComplete =
    job.status === BookingStatus.ASSIGNED ||
    job.status === BookingStatus.ACCEPTED ||
    job.status === BookingStatus.IN_PROGRESS

  return (
    <div className="space-y-6 max-w-3xl mx-auto">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => navigate('/vendor/dashboard')}
          className="p-2 rounded-xl border border-nexa-border-subtle bg-nexa-bg hover:bg-nexa-bg-elevated"
        >
          <ArrowLeft className="w-4 h-4" />
        </button>
        <div>
          <h1 className="font-display font-bold text-2xl text-nexa-text">
            Job {job.bookingReference || job.bookingId.slice(0, 8).toUpperCase()}
          </h1>
          <p className="text-xs text-nexa-text-secondary capitalize">
            Status: {job.status.replace('_', ' ')}
          </p>
        </div>
      </div>

      <div className="glass-card p-6 border border-nexa-border-subtle space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
          <div className="flex items-start gap-2.5">
            <Car className="w-4 h-4 text-nexa-mint mt-0.5 shrink-0" />
            <div>
              <p className="text-xs text-nexa-text-secondary">Vehicle</p>
              <p className="font-semibold text-nexa-text">{job.vehicleSummary}</p>
            </div>
          </div>
          <div className="flex items-start gap-2.5">
            <CalendarDays className="w-4 h-4 text-nexa-mint mt-0.5 shrink-0" />
            <div>
              <p className="text-xs text-nexa-text-secondary">Scheduled Time</p>
              <p className="font-semibold text-nexa-text">
                {new Date(job.bookingTime).toLocaleString('en-GB', {
                  dateStyle: 'full',
                  timeStyle: 'short',
                })}
              </p>
            </div>
          </div>
          <div className="flex items-start gap-2.5">
            <User className="w-4 h-4 text-nexa-mint mt-0.5 shrink-0" />
            <div>
              <p className="text-xs text-nexa-text-secondary">Customer</p>
              <p className="font-semibold text-nexa-text">{job.customerName || 'Customer'}</p>
            </div>
          </div>
          <div className="flex items-start gap-2.5">
            <Phone className="w-4 h-4 text-nexa-mint mt-0.5 shrink-0" />
            <div>
              <p className="text-xs text-nexa-text-secondary">Contact Phone</p>
              <p className="font-semibold text-nexa-text">
                {job.servicePhone || job.customerPhone || 'Not provided'}
              </p>
            </div>
          </div>
          <div className="flex items-start gap-2.5 sm:col-span-2">
            <MapPin className="w-4 h-4 text-nexa-mint mt-0.5 shrink-0" />
            <div>
              <p className="text-xs text-nexa-text-secondary">Service Address</p>
              <p className="font-semibold text-nexa-text">{job.serviceAddress}</p>
            </div>
          </div>
        </div>

        {job.addons && job.addons.length > 0 && (
          <div className="pt-3 border-t border-nexa-border-subtle">
            <p className="text-xs font-semibold text-nexa-text-secondary uppercase tracking-wider mb-2">
              Requested Add-ons
            </p>
            <div className="flex flex-wrap gap-2">
              {job.addons.map((a) => (
                <span
                  key={a.addonId}
                  className="text-xs px-3 py-1 rounded-lg bg-nexa-bg border border-nexa-border-subtle text-nexa-text"
                >
                  {a.name}
                </span>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* COMPLETION CONFIRMATION PANEL */}
      {job.vendorConfirmedAt ? (
        <div className="glass-card p-6 border border-nexa-mint/30 bg-nexa-mint/5 space-y-2">
          <div className="flex items-center gap-2 text-nexa-mint font-semibold text-sm">
            <CheckCircle2 className="w-5 h-5" />
            <span>
              Completion Confirmed on{' '}
              {new Date(job.vendorConfirmedAt).toLocaleString('en-GB')}
            </span>
          </div>
          {job.vendorCompletionNotes && (
            <p className="text-xs text-nexa-text-secondary">
              Notes: {job.vendorCompletionNotes}
            </p>
          )}
        </div>
      ) : (
        <div className="glass-card p-6 border border-nexa-border-subtle space-y-4">
          <h2 className="font-display font-bold text-lg text-nexa-text">
            Job Actions
          </h2>

          <div className="flex flex-wrap gap-2">
            {canAccept && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => triggerAction('accept')}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-500/15 border border-blue-500/30 text-blue-300 text-xs font-semibold hover:bg-blue-500/25 disabled:opacity-50"
                >
                  <ThumbsUp className="w-4 h-4" />
                  Accept Job
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => triggerAction('decline')}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-nexa-error/30 bg-nexa-error/10 text-nexa-error text-xs font-semibold hover:bg-nexa-error/20 disabled:opacity-50"
                >
                  <ThumbsDown className="w-4 h-4" />
                  Decline Job
                </button>
              </>
            )}
            {canStart && (
              <button
                type="button"
                disabled={busy}
                onClick={() => triggerAction('start')}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-300 text-xs font-semibold hover:bg-amber-500/25 disabled:opacity-50"
              >
                <Play className="w-4 h-4" />
                Start Wash
              </button>
            )}
          </div>

          {canComplete && (
            <div className="pt-3 border-t border-nexa-border-subtle space-y-3">
              <label className="block text-xs font-semibold text-nexa-text-secondary">
                Completion Notes (optional)
              </label>
              <textarea
                rows={3}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Add any completion notes before confirming wash completion..."
                className="w-full rounded-xl border border-nexa-border-subtle bg-nexa-bg p-3 text-xs text-nexa-text focus:border-nexa-mint/40 focus:ring-0 resize-none"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  triggerAction('complete', { notes: notes.trim() || undefined })
                }
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-nexa-mint text-nexa-bg text-sm font-bold hover:bg-nexa-mint/90 disabled:opacity-50"
              >
                <CheckCircle2 className="w-4 h-4" />
                {busy ? 'Confirming…' : 'Confirm Wash Complete'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
