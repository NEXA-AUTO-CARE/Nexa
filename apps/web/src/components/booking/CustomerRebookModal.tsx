import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { BookingResponse } from '@nexa/shared'
import { Calendar, Clock, MapPin, RotateCcw, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { api } from '../../lib/api-client'
import { describeError } from '../../lib/errors'
import { useSettings } from '../../contexts/SettingsContext'
import { trackBookingCreated } from '../../lib/analytics'

interface Props {
  booking: BookingResponse
  onClose: () => void
}

export function CustomerRebookModal({ booking, onClose }: Props) {
  const navigate = useNavigate()
  const { timeSlots = [], blockedDates = [], blockedSlots = [] } = useSettings()

  const minDateString = useMemo(() => {
    const now = new Date()
    const fortyEightHours = new Date(Date.now() + 172800000)
    const sixthDay = new Date(now.getFullYear(), now.getMonth(), 6)
    const minDate = new Date(Math.max(fortyEightHours.getTime(), sixthDay.getTime()))
    return minDate.toISOString().split('T')[0]
  }, [])

  const [date, setDate] = useState(minDateString)
  const [time, setTime] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const isSelectedDateBlocked = !!date && blockedDates.some((b) => b.date === date)
  const blockedHoursForDate = useMemo(
    () => new Set(blockedSlots.filter((s) => s.date === date).map((s) => s.hour)),
    [blockedSlots, date],
  )

  const availableTimeSlots = useMemo(() => {
    if (!date || isSelectedDateBlocked) return []
    const nowPlus48Hours = Date.now() + 48 * 60 * 60 * 1000 - 60000
    return timeSlots.filter((slot) => {
      if (blockedHoursForDate.has(slot.hour)) return false
      const slotTime = new Date(`${date}T${String(slot.hour).padStart(2, '0')}:00:00`).getTime()
      return slotTime >= nowPlus48Hours
    })
  }, [date, timeSlots, isSelectedDateBlocked, blockedHoursForDate])

  useEffect(() => {
    if (time && !availableTimeSlots.some((s) => s.key === time)) {
      setTime('')
    }
  }, [time, availableTimeSlots])

  const handleConfirm = async () => {
    const selectedSlot = timeSlots.find((s) => s.key === time)
    if (!date || !selectedSlot) {
      setError('Please pick an available date and time slot.')
      return
    }

    try {
      setSubmitting(true)
      setError(null)
      const bookingTime = new Date(
        `${date}T${String(selectedSlot.hour).padStart(2, '0')}:00:00`,
      ).toISOString()

      const { data } = await api.post<BookingResponse>(`/bookings/${booking.bookingId}/rebook`, {
        bookingTime,
      })
      trackBookingCreated([data])
      onClose()
      navigate('/payment', { state: { bookingId: data.bookingId, bookingIds: [data.bookingId] } })
    } catch (err) {
      setError(describeError(err, 'Could not complete rebooking.'))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-sm">
      <div className="glass-card w-full max-w-md p-6 space-y-5 bg-card border border-border">
        <div className="flex items-center justify-between border-b border-border pb-3">
          <h3 className="font-heading font-bold text-lg text-foreground flex items-center gap-2">
            <RotateCcw className="w-5 h-5 text-primary" />
            Book Again
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-muted-foreground hover:text-foreground"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-3 rounded-xl bg-secondary/50 border border-border/60 text-xs space-y-1.5">
          <p className="font-semibold text-sm text-foreground">{booking.vehicleSummary}</p>
          <p className="text-muted-foreground flex items-center gap-1.5">
            <MapPin className="w-3.5 h-3.5 shrink-0 text-primary" />
            <span className="truncate">{booking.serviceAddress}</span>
          </p>
          {booking.addons && booking.addons.length > 0 && (
            <p className="text-muted-foreground">
              Add-ons: {booking.addons.map((a) => a.name).join(', ')}
            </p>
          )}
        </div>

        <div className="space-y-3">
          <div className="space-y-1.5">
            <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
              <Calendar className="w-3.5 h-3.5 text-primary" />
              Select Date
            </label>
            <Input
              type="date"
              value={date}
              min={minDateString}
              onChange={(e) => setDate(e.target.value)}
              className="h-11 bg-secondary border-border text-foreground"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-primary" />
              Select Time Slot
            </label>
            <Select value={time} onValueChange={setTime}>
              <SelectTrigger className="h-11 bg-secondary border-border text-foreground">
                <SelectValue
                  placeholder={
                    availableTimeSlots.length === 0 ? 'No available slots' : 'Choose time slot'
                  }
                />
              </SelectTrigger>
              <SelectContent>
                {availableTimeSlots.map((slot) => (
                  <SelectItem key={slot.key} value={slot.key}>
                    {slot.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {isSelectedDateBlocked ? (
              <p className="text-xs text-destructive">
                We&apos;re not taking bookings on this date. Please choose another day.
              </p>
            ) : date && availableTimeSlots.length === 0 ? (
              <p className="text-xs text-destructive">
                No time slots are available on this date. Please choose another day.
              </p>
            ) : null}
          </div>

          {error && <p className="text-xs text-destructive">{error}</p>}
        </div>

        <div className="flex items-center justify-between gap-2 pt-2 border-t border-border">
          <button
            type="button"
            onClick={() => {
              onClose()
              navigate(`/book?rebookFrom=${booking.bookingId}`)
            }}
            className="text-xs text-primary font-semibold hover:underline"
          >
            Edit details instead
          </button>

          <div className="flex items-center gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={submitting || !date || !time || availableTimeSlots.length === 0}
              onClick={handleConfirm}
            >
              {submitting ? 'Booking…' : 'Continue to Pay'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
