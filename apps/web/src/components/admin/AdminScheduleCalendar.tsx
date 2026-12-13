import { useMemo, useState } from 'react'
import { Ban, CalendarX, ChevronLeft, ChevronRight, Clock, Unlock } from 'lucide-react'
import {
  BLOCKED_BOOKING_DATES_KEY,
  BLOCKED_BOOKING_SLOTS_KEY,
  parseBlockedBookingDates,
  parseBlockedBookingSlots,
  serializeBlockedBookingDates,
  serializeBlockedBookingSlots,
  toBusinessDateKey,
  toBusinessHour,
  type BlockedBookingDate,
  type BlockedBookingSlot,
} from '@nexa/shared'
import { api } from '../../lib/api-client'
import { useSettings } from '../../contexts/SettingsContext'

interface ScheduleBooking {
  bookingTime: string
  status: string
}

interface Props {
  bookings: ScheduleBooking[]
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

const pad = (n: number) => String(n).padStart(2, '0')
const keyFor = (year: number, monthIndex: number, day: number) =>
  `${year}-${pad(monthIndex + 1)}-${pad(day)}`

const formatKey = (dateKey: string, opts: Intl.DateTimeFormatOptions) => {
  const [y, m, d] = dateKey.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('en-GB', opts)
}

/**
 * Month-view schedule calendar for the admin dashboard. Shows booking counts per
 * day and lets admins block / unblock entire days OR specific time slots within a day.
 */
export default function AdminScheduleCalendar({ bookings }: Props) {
  const { blockedDates, blockedSlots, timeSlots, refresh } = useSettings()
  const todayKey = toBusinessDateKey(new Date())

  const [viewMonth, setViewMonth] = useState(() => {
    const [y, m] = todayKey.split('-').map(Number)
    return { year: y, monthIndex: m - 1 }
  })
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  const { bookingCounts, slotBookingCounts } = useMemo(() => {
    const counts = new Map<string, number>()
    const slotCounts = new Map<string, number>()
    for (const b of bookings) {
      if (b.status?.toLowerCase() === 'cancelled' || !b.bookingTime) continue
      const dt = new Date(b.bookingTime)
      const k = toBusinessDateKey(dt)
      const h = toBusinessHour(dt)
      counts.set(k, (counts.get(k) ?? 0) + 1)
      slotCounts.set(`${k}|${h}`, (slotCounts.get(`${k}|${h}`) ?? 0) + 1)
    }
    return { bookingCounts: counts, slotBookingCounts: slotCounts }
  }, [bookings])

  const blockedByDate = useMemo(
    () => new Map(blockedDates.map((b) => [b.date, b])),
    [blockedDates],
  )

  const blockedSlotsByDate = useMemo(() => {
    const map = new Map<string, BlockedBookingSlot[]>()
    for (const s of blockedSlots) {
      const existing = map.get(s.date) ?? []
      existing.push(s)
      map.set(s.date, existing)
    }
    return map
  }, [blockedSlots])

  const upcomingBlocked = blockedDates.filter((b) => b.date >= todayKey)
  const upcomingBlockedSlots = blockedSlots.filter((s) => s.date >= todayKey)

  // Build Monday-first grid cells for the visible month
  const cells = useMemo(() => {
    const { year, monthIndex } = viewMonth
    const daysInMonth = new Date(year, monthIndex + 1, 0).getDate()
    const leading = (new Date(year, monthIndex, 1).getDay() + 6) % 7
    const out: (string | null)[] = Array.from({ length: leading }, () => null)
    for (let d = 1; d <= daysInMonth; d++) out.push(keyFor(year, monthIndex, d))
    while (out.length % 7 !== 0) out.push(null)
    return out
  }, [viewMonth])

  const monthLabel = new Date(viewMonth.year, viewMonth.monthIndex, 1).toLocaleDateString('en-GB', {
    month: 'long',
    year: 'numeric',
  })

  const shiftMonth = (delta: number) => {
    setViewMonth(({ year, monthIndex }) => {
      const d = new Date(year, monthIndex + delta, 1)
      return { year: d.getFullYear(), monthIndex: d.getMonth() }
    })
  }

  const selectDay = (dateKey: string) => {
    setSelectedKey(dateKey)
    setReason('')
    setSaveError(null)
  }

  /** Re-read the latest blocked days list before writing to avoid clobbering another admin's change. */
  const persistDates = async (mutate: (list: BlockedBookingDate[]) => BlockedBookingDate[]) => {
    setSaving(true)
    setSaveError(null)
    try {
      const { data } = await api.get<{ key: string; value: string }>(
        `/settings/${BLOCKED_BOOKING_DATES_KEY}`,
      )
      const latest = parseBlockedBookingDates(data?.value)
      const next = mutate(latest).filter((b) => b.date >= todayKey)
      await api.post(`/settings/${BLOCKED_BOOKING_DATES_KEY}`, {
        value: serializeBlockedBookingDates(next),
      })
      await refresh()
      setReason('')
    } catch (err) {
      console.error(err)
      setSaveError('Failed to update blocked days. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  /** Re-read the latest blocked slots list before writing to avoid clobbering another admin's change. */
  const persistSlots = async (mutate: (list: BlockedBookingSlot[]) => BlockedBookingSlot[]) => {
    setSaving(true)
    setSaveError(null)
    try {
      const { data } = await api.get<{ key: string; value: string }>(
        `/settings/${BLOCKED_BOOKING_SLOTS_KEY}`,
      )
      const latest = parseBlockedBookingSlots(data?.value)
      const next = mutate(latest).filter((s) => s.date >= todayKey)
      await api.post(`/settings/${BLOCKED_BOOKING_SLOTS_KEY}`, {
        value: serializeBlockedBookingSlots(next),
      })
      await refresh()
      setReason('')
    } catch (err) {
      console.error(err)
      setSaveError('Failed to update blocked time slots. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  const blockDay = (dateKey: string) =>
    persistDates((list) => [
      ...list.filter((b) => b.date !== dateKey),
      reason.trim() ? { date: dateKey, reason: reason.trim() } : { date: dateKey },
    ])

  const unblockDay = (dateKey: string) =>
    persistDates((list) => list.filter((b) => b.date !== dateKey))

  const blockSlot = (dateKey: string, slotKey: string, hour: number) =>
    persistSlots((list) => [
      ...list.filter((s) => !(s.date === dateKey && s.hour === hour)),
      reason.trim()
        ? { date: dateKey, slotKey, hour, reason: reason.trim() }
        : { date: dateKey, slotKey, hour },
    ])

  const unblockSlot = (dateKey: string, hour: number) =>
    persistSlots((list) => list.filter((s) => !(s.date === dateKey && s.hour === hour)))

  const selectedBlocked = selectedKey ? blockedByDate.get(selectedKey) : undefined
  const selectedDayBlockedSlots = selectedKey ? blockedSlotsByDate.get(selectedKey) ?? [] : []
  const selectedCount = selectedKey ? bookingCounts.get(selectedKey) ?? 0 : 0
  const selectedIsPast = !!selectedKey && selectedKey < todayKey

  const slotLabelForHour = (hour: number, slotKey: string) => {
    const match = timeSlots.find((ts) => ts.hour === hour || ts.key === slotKey)
    return match ? match.label : `${String(hour).padStart(2, '0')}:00`
  }

  return (
    <div className="glass-card p-6 border border-nexa-border-subtle space-y-5">
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <h2 className="font-display font-bold text-lg text-nexa-text">Schedule Calendar</h2>
          <p className="text-xs text-nexa-text-secondary">
            Click a day to block/unblock specific time slots or the entire day.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => shiftMonth(-1)}
            className="p-1.5 rounded-lg border border-nexa-border-subtle text-nexa-text-secondary hover:text-nexa-text"
            aria-label="Previous month"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <span className="text-sm font-semibold text-nexa-text w-36 text-center">{monthLabel}</span>
          <button
            onClick={() => shiftMonth(1)}
            className="p-1.5 rounded-lg border border-nexa-border-subtle text-nexa-text-secondary hover:text-nexa-text"
            aria-label="Next month"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-7 gap-1.5 text-center">
        {WEEKDAYS.map((d) => (
          <div key={d} className="text-[10px] font-bold uppercase tracking-wider text-nexa-text-muted py-1">
            {d}
          </div>
        ))}
        {cells.map((dateKey, i) => {
          if (!dateKey) return <div key={`empty-${i}`} />
          const isPast = dateKey < todayKey
          const isToday = dateKey === todayKey
          const isBlocked = blockedByDate.has(dateKey)
          const daySlots = blockedSlotsByDate.get(dateKey) ?? []
          const hasPartialBlock = !isBlocked && daySlots.length > 0
          const isSelected = dateKey === selectedKey
          const count = bookingCounts.get(dateKey) ?? 0
          return (
            <button
              key={dateKey}
              onClick={() => selectDay(dateKey)}
              title={
                isBlocked
                  ? blockedByDate.get(dateKey)?.reason || 'Day blocked'
                  : hasPartialBlock
                    ? `${daySlots.length} slot(s) blocked`
                    : undefined
              }
              className={`relative min-h-[56px] rounded-xl border p-1.5 text-left transition-all duration-200 ${
                isBlocked
                  ? 'border-red-500/40 bg-red-500/10'
                  : hasPartialBlock
                    ? 'border-amber-500/40 bg-amber-500/10'
                    : 'border-nexa-border-subtle bg-nexa-bg hover:border-nexa-mint/30'
              } ${isSelected ? 'ring-2 ring-nexa-mint/60' : ''} ${isPast ? 'opacity-40' : ''}`}
            >
              <span
                className={`text-xs font-semibold ${
                  isToday
                    ? 'text-nexa-mint'
                    : isBlocked
                      ? 'text-red-400'
                      : hasPartialBlock
                        ? 'text-amber-300'
                        : 'text-nexa-text'
                }`}
              >
                {Number(dateKey.slice(8))}
              </span>
              {isBlocked && <Ban className="absolute top-1.5 right-1.5 w-3 h-3 text-red-400" />}
              {hasPartialBlock && (
                <span className="absolute top-1 right-1 text-[9px] font-bold px-1 rounded bg-amber-500/20 text-amber-300">
                  {daySlots.length}s
                </span>
              )}
              {count > 0 && (
                <span className="absolute bottom-1.5 left-1.5 text-[10px] font-bold px-1.5 rounded-full bg-nexa-mint/15 text-nexa-mint">
                  {count}
                </span>
              )}
            </button>
          )
        })}
      </div>

      <div className="flex flex-wrap items-center gap-4 text-[10px] text-nexa-text-muted">
        <span className="flex items-center gap-1">
          <span className="px-1.5 rounded-full bg-nexa-mint/15 text-nexa-mint font-bold">n</span> bookings
        </span>
        <span className="flex items-center gap-1">
          <Ban className="w-3 h-3 text-red-400" /> blocked day
        </span>
        <span className="flex items-center gap-1">
          <span className="px-1 rounded bg-amber-500/20 text-amber-300 font-bold">ns</span> blocked time slot(s)
        </span>
      </div>

      {selectedKey && (
        <div className="rounded-xl border border-nexa-border-subtle bg-nexa-bg-deep p-4 space-y-4">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div>
              <p className="text-sm font-semibold text-nexa-text">
                {formatKey(selectedKey, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
              </p>
              <p className="text-xs text-nexa-text-secondary">
                {selectedCount} active booking{selectedCount === 1 ? '' : 's'}
                {selectedBlocked && ' · Entire Day Blocked'}
                {selectedBlocked?.reason && ` (${selectedBlocked.reason})`}
                {!selectedBlocked && selectedDayBlockedSlots.length > 0 && ` · ${selectedDayBlockedSlots.length} slot(s) blocked`}
              </p>
            </div>
            {selectedIsPast ? (
              <span className="text-xs text-nexa-text-muted">Past days can&apos;t be changed.</span>
            ) : selectedBlocked ? (
              <button
                onClick={() => unblockDay(selectedKey)}
                disabled={saving}
                className="flex items-center gap-2 py-2 px-4 rounded-xl border border-nexa-mint/30 text-nexa-mint text-xs font-bold hover:bg-nexa-mint/10 disabled:opacity-50"
              >
                <Unlock className="w-4 h-4" />
                {saving ? 'Saving…' : 'Unblock day'}
              </button>
            ) : null}
          </div>

          {!selectedIsPast && !selectedBlocked && (
            <>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={reason}
                  maxLength={120}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Optional internal reason for day or slot block (e.g. Staff holiday, Van maintenance)"
                  className="flex-1 bg-nexa-bg border border-nexa-border-subtle text-nexa-text rounded-xl p-2.5 text-xs focus:ring-0 focus:border-nexa-mint/40"
                />
                <button
                  onClick={() => blockDay(selectedKey)}
                  disabled={saving}
                  className="flex items-center justify-center gap-2 py-2 px-4 rounded-xl bg-red-500/15 border border-red-500/30 text-red-400 text-xs font-bold hover:bg-red-500/25 disabled:opacity-50"
                >
                  <Ban className="w-4 h-4" />
                  {saving ? 'Saving…' : 'Block entire day'}
                </button>
              </div>

              {/* GRANULAR TIME SLOTS FOR SELECTED DAY */}
              <div className="space-y-2 pt-2 border-t border-nexa-border-subtle/60">
                <p className="text-[11px] font-bold uppercase tracking-wider text-nexa-text-secondary flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-nexa-mint" />
                  Time Slots ({timeSlots.length}) — block individual slots while keeping the rest open
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                  {timeSlots.map((slot) => {
                    const blockedEntry = selectedDayBlockedSlots.find((s) => s.hour === slot.hour)
                    const slotBookings = slotBookingCounts.get(`${selectedKey}|${slot.hour}`) ?? 0
                    return (
                      <div
                        key={slot.key}
                        className={`flex items-center justify-between gap-2 p-2.5 rounded-xl border text-xs ${
                          blockedEntry
                            ? 'border-amber-500/40 bg-amber-500/10'
                            : 'border-nexa-border-subtle bg-nexa-bg'
                        }`}
                      >
                        <div className="min-w-0">
                          <p className={`font-semibold truncate ${blockedEntry ? 'text-amber-300' : 'text-nexa-text'}`}>
                            {slot.label}
                          </p>
                          <p className="text-[10px] text-nexa-text-secondary truncate">
                            {slotBookings} booking{slotBookings === 1 ? '' : 's'}
                            {blockedEntry ? ` · Blocked${blockedEntry.reason ? `: ${blockedEntry.reason}` : ''}` : ' · Open'}
                          </p>
                        </div>
                        {blockedEntry ? (
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => unblockSlot(selectedKey, slot.hour)}
                            className="shrink-0 px-2.5 py-1 rounded-lg border border-nexa-mint/30 text-nexa-mint text-[11px] font-semibold hover:bg-nexa-mint/10 disabled:opacity-50"
                          >
                            Open
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => blockSlot(selectedKey, slot.key, slot.hour)}
                            className="shrink-0 px-2.5 py-1 rounded-lg border border-amber-500/30 bg-amber-500/10 text-amber-300 text-[11px] font-semibold hover:bg-amber-500/20 disabled:opacity-50"
                          >
                            Block
                          </button>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            </>
          )}

          {!selectedIsPast && !selectedBlocked && selectedCount > 0 && (
            <p className="text-[11px] text-amber-400">
              This day already has {selectedCount} booking{selectedCount === 1 ? '' : 's'}. Blocking only stops new
              bookings; existing ones are not cancelled or moved.
            </p>
          )}
          {saveError && <p className="text-[11px] text-red-400">{saveError}</p>}
        </div>
      )}

      {(upcomingBlocked.length > 0 || upcomingBlockedSlots.length > 0) && (
        <div className="space-y-3">
          {upcomingBlocked.length > 0 && (
            <div className="space-y-2">
              <p className="text-[10px] font-bold uppercase tracking-wider text-nexa-text-muted flex items-center gap-1">
                <CalendarX className="w-3.5 h-3.5" /> Upcoming blocked days
              </p>
              <div className="flex flex-wrap gap-2">
                {upcomingBlocked.map((b) => (
                  <button
                    key={b.date}
                    onClick={() => {
                      const [y, m] = b.date.split('-').map(Number)
                      setViewMonth({ year: y, monthIndex: m - 1 })
                      selectDay(b.date)
                    }}
                    className="text-[11px] px-2.5 py-1 rounded-full border border-red-500/30 bg-red-500/10 text-red-400 hover:bg-red-500/20"
                  >
                    {formatKey(b.date, { weekday: 'short', day: 'numeric', month: 'short' })}
                    {b.reason ? ` · ${b.reason}` : ''}
                  </button>
                ))}
              </div>
            </div>
          )}

          {upcomingBlockedSlots.length > 0 && (
            <div className="space-y-2">
              <p className="text-[10px] font-bold uppercase tracking-wider text-nexa-text-muted flex items-center gap-1">
                <Clock className="w-3.5 h-3.5" /> Upcoming blocked time slots
              </p>
              <div className="flex flex-wrap gap-2">
                {upcomingBlockedSlots.map((s) => (
                  <button
                    key={`${s.date}-${s.hour}`}
                    onClick={() => {
                      const [y, m] = s.date.split('-').map(Number)
                      setViewMonth({ year: y, monthIndex: m - 1 })
                      selectDay(s.date)
                    }}
                    className="text-[11px] px-2.5 py-1 rounded-full border border-amber-500/30 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20"
                  >
                    {formatKey(s.date, { weekday: 'short', day: 'numeric', month: 'short' })} ·{' '}
                    {slotLabelForHour(s.hour, s.slotKey)}
                    {s.reason ? ` (${s.reason})` : ''}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
