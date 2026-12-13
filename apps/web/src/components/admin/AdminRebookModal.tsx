import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  toBusinessDateKey,
  type BookingResponse,
} from '@nexa/shared'
import {
  AlertTriangle,
  CalendarDays,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  Mail,
  RotateCcw,
  X,
} from 'lucide-react'
import { api } from '../../lib/api-client'
import { describeError } from '../../lib/errors'
import { useSettings } from '../../contexts/SettingsContext'
import { useAddons } from '../../hooks/useAddons'
import { useToast } from '@/hooks/use-toast'

interface RebookSourceBooking {
  bookingId: string
  bookingReference?: string
  vehicleId?: string
  vehicleSummary?: string
  serviceAddress: string
  servicePhone?: string
  customerName?: string
  customerEmail?: string
  customerPhone?: string
  addons?: { addonId: string; name: string; price: string }[]
}

interface Props {
  sourceBooking?: RebookSourceBooking
  customerUserId?: string
  customerName?: string
  onClose: () => void
  onSuccess?: (created: BookingResponse) => void
}

export default function AdminRebookModal({
  sourceBooking,
  customerUserId,
  customerName,
  onClose,
  onSuccess,
}: Props) {
  const navigate = useNavigate()
  const { toast } = useToast()
  const { timeSlots, blockedDates, blockedSlots } = useSettings()
  const { addons: allAddons } = useAddons()

  const todayKey = toBusinessDateKey(new Date())
  const [date, setDate] = useState(() =>
    toBusinessDateKey(new Date(Date.now() + 48 * 60 * 60 * 1000)),
  )
  const [slotKey, setSlotKey] = useState(() => timeSlots[1]?.key ?? timeSlots[0]?.key ?? '')
  const [serviceAddress, setServiceAddress] = useState(sourceBooking?.serviceAddress ?? '')
  const [servicePhone, setServicePhone] = useState(
    sourceBooking?.servicePhone ?? sourceBooking?.customerPhone ?? '',
  )
  const [selectedAddonIds, setSelectedAddonIds] = useState<string[]>(
    () => (sourceBooking?.addons ?? []).map((a) => a.addonId).filter(Boolean),
  )
  const [sendPaymentLink, setSendPaymentLink] = useState(true)
  const [bypassBlockedCheck, setBypassBlockedCheck] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [createdBooking, setCreatedBooking] = useState<BookingResponse | null>(null)

  const blockedDayEntry = useMemo(
    () => blockedDates.find((b) => b.date === date),
    [blockedDates, date],
  )
  const blockedDaySlots = useMemo(
    () => blockedSlots.filter((s) => s.date === date),
    [blockedSlots, date],
  )

  const selectedSlot = timeSlots.find((s) => s.key === slotKey)
  const selectedSlotBlocked = selectedSlot
    ? blockedDaySlots.find((s) => s.hour === selectedSlot.hour)
    : undefined
  const hasCalendarBlock = Boolean(blockedDayEntry || selectedSlotBlocked)

  const toggleAddon = (addonId: string) => {
    setSelectedAddonIds((prev) =>
      prev.includes(addonId) ? prev.filter((id) => id !== addonId) : [...prev, addonId],
    )
  }

  const handleSubmit = async () => {
    if (!date || !selectedSlot) {
      setError('Please select a date and time slot.')
      return
    }
    if (!serviceAddress.trim()) {
      setError('Please enter a service address.')
      return
    }
    if (hasCalendarBlock && !bypassBlockedCheck) {
      setError('The chosen date or time slot is blocked. Pick another slot or enable admin override.')
      return
    }

    try {
      setSubmitting(true)
      setError(null)
      const bookingTime = new Date(
        `${date}T${String(selectedSlot.hour).padStart(2, '0')}:00:00`,
      ).toISOString()

      const payload = {
        bookingTime,
        serviceAddress: serviceAddress.trim(),
        servicePhone: servicePhone.trim() || undefined,
        addonIds: selectedAddonIds,
        sendPaymentLink,
        bypassBlockedCheck,
      }

      const endpoint = sourceBooking
        ? `/admin/bookings/${sourceBooking.bookingId}/rebook`
        : `/admin/users/${customerUserId}/rebook`

      const { data } = await api.post<BookingResponse>(endpoint, payload)
      setCreatedBooking(data)
      toast({
        title: 'Customer Rebooked',
        description: sendPaymentLink
          ? `Booking ${data.bookingReference ?? ''} created and payment link sent.`
          : `Booking ${data.bookingReference ?? ''} created (pending payment).`,
      })
      onSuccess?.(data)
    } catch (err) {
      setError(describeError(err, 'Failed to create rebooking.'))
    } finally {
      setSubmitting(false)
    }
  }

  const paymentUrl = createdBooking
    ? `${window.location.origin}/payment?bookingId=${createdBooking.bookingId}`
    : ''

  const copyPaymentLink = async () => {
    if (!paymentUrl) return
    try {
      await navigator.clipboard.writeText(paymentUrl)
      toast({ title: 'Copied', description: 'Customer payment link copied to clipboard.' })
    } catch {
      // ignore clipboard errors
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="glass-card w-full max-w-xl p-6 border border-nexa-border-subtle space-y-5 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between border-b border-nexa-border-subtle pb-3">
          <div>
            <h2 className="font-display font-bold text-lg text-nexa-text flex items-center gap-2">
              <RotateCcw className="w-5 h-5 text-nexa-mint" />
              Rebook for Customer
            </h2>
            <p className="text-xs text-nexa-text-secondary">
              {sourceBooking?.customerName || customerName || 'Customer'}
              {sourceBooking?.vehicleSummary ? ` · ${sourceBooking.vehicleSummary}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-nexa-text-secondary hover:text-nexa-text"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {createdBooking ? (
          <div className="space-y-4">
            <div className="p-4 rounded-xl border border-nexa-mint/30 bg-nexa-mint/10 space-y-2">
              <div className="flex items-center gap-2 text-nexa-mint font-semibold text-sm">
                <CheckCircle2 className="w-5 h-5" />
                <span>
                  New Booking Created ({createdBooking.bookingReference || createdBooking.bookingId.slice(0, 8)})
                </span>
              </div>
              <p className="text-xs text-nexa-text-secondary">
                Scheduled for{' '}
                <strong className="text-nexa-text">
                  {new Date(createdBooking.bookingTime).toLocaleString('en-GB', {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  })}
                </strong>{' '}
                · Total due: <strong className="text-nexa-mint">£{parseFloat(createdBooking.price).toFixed(2)}</strong>
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="block text-[11px] font-bold uppercase tracking-wider text-nexa-text-secondary">
                Customer Payment Link
              </label>
              <div className="flex gap-2">
                <input
                  readOnly
                  value={paymentUrl}
                  className="flex-1 bg-nexa-bg border border-nexa-border-subtle rounded-xl px-3 py-2 text-xs font-mono text-nexa-text"
                />
                <button
                  type="button"
                  onClick={copyPaymentLink}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-nexa-border-subtle bg-nexa-bg-elevated text-xs font-semibold text-nexa-text hover:border-nexa-mint/40"
                >
                  <Copy className="w-3.5 h-3.5" />
                  Copy
                </button>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-nexa-border-subtle">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl border border-nexa-border-subtle text-xs font-semibold text-nexa-text-secondary"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  onClose()
                  navigate(`/admin/bookings/${createdBooking.bookingId}`)
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-nexa-mint text-nexa-bg text-xs font-bold hover:bg-nexa-mint/90"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Manage New Booking
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {/* DATE & TIME SLOT CALENDAR PICKER */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-nexa-text-secondary flex items-center gap-1.5">
                  <CalendarDays className="w-3.5 h-3.5 text-nexa-mint" />
                  Wash Date
                </label>
                <input
                  type="date"
                  value={date}
                  min={todayKey}
                  onChange={(e) => setDate(e.target.value)}
                  className="w-full rounded-xl border border-nexa-border-subtle bg-nexa-bg px-3 py-2.5 text-xs text-nexa-text focus:border-nexa-mint/40 focus:ring-0"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-nexa-text-secondary flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-nexa-mint" />
                  Time Slot
                </label>
                <select
                  value={slotKey}
                  onChange={(e) => setSlotKey(e.target.value)}
                  className="w-full rounded-xl border border-nexa-border-subtle bg-nexa-bg px-3 py-2.5 text-xs text-nexa-text focus:border-nexa-mint/40 focus:ring-0"
                >
                  {timeSlots.map((slot) => {
                    const isSlotBlocked =
                      Boolean(blockedDayEntry) ||
                      blockedDaySlots.some((s) => s.hour === slot.hour)
                    return (
                      <option key={slot.key} value={slot.key}>
                        {slot.label}
                        {isSlotBlocked ? ' (Blocked)' : ''}
                      </option>
                    )
                  })}
                </select>
              </div>
            </div>

            {hasCalendarBlock && (
              <div className="p-3 rounded-xl border border-amber-500/30 bg-amber-500/10 text-xs text-amber-300 space-y-2">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    {blockedDayEntry
                      ? `This date is blocked${blockedDayEntry.reason ? ` (${blockedDayEntry.reason})` : ''}.`
                      : `This time slot is blocked${selectedSlotBlocked?.reason ? ` (${selectedSlotBlocked.reason})` : ''}.`}
                  </span>
                </div>
                <label className="flex items-center gap-2 text-[11px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={bypassBlockedCheck}
                    onChange={(e) => setBypassBlockedCheck(e.target.checked)}
                    className="rounded border-amber-500/40 bg-nexa-bg text-nexa-mint"
                  />
                  <span>Override blocked calendar slot for this phone booking</span>
                </label>
              </div>
            )}

            {/* ADDRESS & PHONE */}
            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-nexa-text-secondary">
                Service Address
              </label>
              <textarea
                rows={2}
                value={serviceAddress}
                onChange={(e) => setServiceAddress(e.target.value)}
                className="w-full rounded-xl border border-nexa-border-subtle bg-nexa-bg p-2.5 text-xs text-nexa-text focus:border-nexa-mint/40 focus:ring-0 resize-none"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-nexa-text-secondary">
                Contact Phone
              </label>
              <input
                type="text"
                value={servicePhone}
                onChange={(e) => setServicePhone(e.target.value)}
                placeholder="+447700900000"
                className="w-full rounded-xl border border-nexa-border-subtle bg-nexa-bg px-3 py-2 text-xs text-nexa-text focus:border-nexa-mint/40 focus:ring-0"
              />
            </div>

            {/* ADD-ONS */}
            {allAddons.length > 0 && (
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-nexa-text-secondary">
                  Add-ons
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-36 overflow-y-auto pr-1">
                  {allAddons
                    .filter((a) => a.isActive)
                    .map((addon) => {
                      const active = selectedAddonIds.includes(addon.addonId)
                      return (
                        <button
                          key={addon.addonId}
                          type="button"
                          onClick={() => toggleAddon(addon.addonId)}
                          className={`flex items-center justify-between gap-2 p-2 rounded-xl border text-left text-xs transition-colors ${
                            active
                              ? 'border-nexa-mint/40 bg-nexa-mint/10 text-nexa-text'
                              : 'border-nexa-border-subtle bg-nexa-bg text-nexa-text-secondary'
                          }`}
                        >
                          <span className="flex items-center gap-1.5 truncate">
                            <span
                              className={`w-4 h-4 rounded flex items-center justify-center border ${
                                active
                                  ? 'bg-nexa-mint border-nexa-mint text-nexa-bg'
                                  : 'border-nexa-border-subtle'
                              }`}
                            >
                              {active && <Check className="w-3 h-3" />}
                            </span>
                            <span className="truncate">{addon.name}</span>
                          </span>
                          <span className="font-mono shrink-0">+£{parseFloat(addon.price).toFixed(2)}</span>
                        </button>
                      )
                    })}
                </div>
              </div>
            )}

            <label className="flex items-center gap-2 text-xs text-nexa-text-secondary cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={sendPaymentLink}
                onChange={(e) => setSendPaymentLink(e.target.checked)}
                className="rounded border-nexa-border-subtle bg-nexa-bg text-nexa-mint"
              />
              <Mail className="w-3.5 h-3.5 text-nexa-mint" />
              <span>Send checkout payment link to customer via Email &amp; SMS</span>
            </label>

            {error && (
              <p className="text-xs text-nexa-error">{error}</p>
            )}

            <div className="flex justify-end gap-2 pt-3 border-t border-nexa-border-subtle">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl border border-nexa-border-subtle text-xs font-semibold text-nexa-text-secondary hover:text-nexa-text"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleSubmit}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-nexa-mint text-nexa-bg text-xs font-bold hover:bg-nexa-mint/90 disabled:opacity-50"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                {submitting ? 'Creating Booking…' : 'Create Rebooking'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
