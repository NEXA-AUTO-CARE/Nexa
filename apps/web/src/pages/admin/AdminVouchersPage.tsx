import { useCallback, useEffect, useState } from 'react'
import {
  DEFAULT_VOUCHER_SETTINGS,
  PartnerType,
  VOUCHER_SETTINGS_KEY,
  VoucherStatus,
  type CreditLedgerEntryResponse,
  type PartnerResponse,
  type PartnerUsageReportResponse,
  type VoucherBatchResponse,
  type VoucherResponse,
} from '@nexa/shared'
import {
  Ticket,
  Plus,
  Download,
  FileText,
  RefreshCw,
  Ban,
  CalendarClock,
  SlidersHorizontal,
  History,
  Building2,
  BarChart3,
  Search,
  CheckCircle,
  AlertCircle,
  X,
} from 'lucide-react'
import { api } from '../../lib/api-client'
import { describeError } from '../../lib/errors'

type TabKey = 'partners' | 'batches' | 'vouchers' | 'reports'

const TIER_LABELS: Record<string, string> = {
  small_car: 'Small Car',
  family_car: 'Family Car',
  large_suv_van: 'Large SUV / Van',
}

const STATUS_BADGES: Record<string, string> = {
  issued: 'border-blue-500/30 bg-blue-500/10 text-blue-400',
  activated: 'border-nexa-mint/30 bg-nexa-mint/10 text-nexa-mint',
  expired: 'border-amber-500/30 bg-amber-500/10 text-amber-400',
  deactivated: 'border-red-500/30 bg-red-500/10 text-red-400',
  replaced: 'border-slate-500/30 bg-slate-500/10 text-slate-400',
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

export default function AdminVouchersPage() {
  const [tab, setTab] = useState<TabKey>('batches')
  const [partners, setPartners] = useState<PartnerResponse[]>([])
  const [batches, setBatches] = useState<VoucherBatchResponse[]>([])
  const [vouchers, setVouchers] = useState<VoucherResponse[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)

  // Filters
  const [search, setSearch] = useState('')
  const [filterPartnerId, setFilterPartnerId] = useState('')
  const [filterStatus, setFilterStatus] = useState('')

  // Partner form
  const [partnerName, setPartnerName] = useState('')
  const [partnerType, setPartnerType] = useState<PartnerType>(PartnerType.DEALER)
  const [partnerContact, setPartnerContact] = useState('')
  const [partnerEmail, setPartnerEmail] = useState('')
  const [partnerPhone, setPartnerPhone] = useState('')

  // Batch form
  const [batchPartnerId, setBatchPartnerId] = useState('')
  const [batchTier, setBatchTier] = useState('small_car')
  const [batchQty, setBatchQty] = useState('10')
  const [batchNotes, setBatchNotes] = useState('')

  // Ledger & action modals
  const [ledgerVoucher, setLedgerVoucher] = useState<VoucherResponse | null>(null)
  const [ledgerEntries, setLedgerEntries] = useState<CreditLedgerEntryResponse[]>([])
  const [actionModal, setActionModal] = useState<{
    type: 'adjust' | 'extend' | 'replace' | 'deactivate'
    voucher: VoucherResponse
  } | null>(null)
  const [actionReason, setActionReason] = useState('')
  const [adjustAmount, setAdjustAmount] = useState('1')
  const [extendDate, setExtendDate] = useState('')
  const [submitting, setSubmitting] = useState(false)

  // Partner Usage Report
  const [reportPartnerId, setReportPartnerId] = useState('')
  const [reportMonth, setReportMonth] = useState(new Date().toISOString().slice(0, 7))
  const [usageReport, setUsageReport] = useState<PartnerUsageReportResponse | null>(null)

  // Quick voucher settings
  const [paceDays, setPaceDays] = useState(String(DEFAULT_VOUCHER_SETTINGS.paceLimitDays))
  const [cutoffHours, setCutoffHours] = useState(String(DEFAULT_VOUCHER_SETTINGS.cancelCutoffHours))

  const loadAll = useCallback(async () => {
    try {
      setLoading(true)
      const [pRes, bRes, vRes, sRes] = await Promise.all([
        api.get<PartnerResponse[]>('/admin/partners'),
        api.get<VoucherBatchResponse[]>('/admin/vouchers/batches'),
        api.get<VoucherResponse[]>('/admin/vouchers', {
          params: {
            partnerId: filterPartnerId || undefined,
            status: filterStatus || undefined,
            search: search.trim() || undefined,
          },
        }),
        api.get<{ key: string; value: string }[]>('/settings'),
      ])
      setPartners(pRes.data)
      setBatches(bRes.data)
      setVouchers(vRes.data)

      if (!batchPartnerId && pRes.data[0]) setBatchPartnerId(pRes.data[0].partnerId)
      if (!reportPartnerId && pRes.data[0]) setReportPartnerId(pRes.data[0].partnerId)

      const vs = sRes.data.find((s) => s.key === VOUCHER_SETTINGS_KEY)
      if (vs?.value) {
        try {
          const parsed = JSON.parse(vs.value)
          if (parsed.paceLimitDays) setPaceDays(String(parsed.paceLimitDays))
          if (parsed.cancelCutoffHours) setCutoffHours(String(parsed.cancelCutoffHours))
        } catch {
          // ignore
        }
      }
    } catch (err) {
      setError(describeError(err))
    } finally {
      setLoading(false)
    }
  }, [filterPartnerId, filterStatus, search, batchPartnerId, reportPartnerId])

  useEffect(() => {
    void Promise.resolve().then(() => loadAll())
  }, [loadAll])

  const notify = (msg: string) => {
    setSuccess(msg)
    setError(null)
    setTimeout(() => setSuccess(null), 4000)
  }

  const handleCreatePartner = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!partnerName.trim()) return
    try {
      setSubmitting(true)
      await api.post('/admin/partners', {
        name: partnerName.trim(),
        partnerType,
        contactName: partnerContact.trim() || null,
        contactEmail: partnerEmail.trim() || null,
        contactPhone: partnerPhone.trim() || null,
      })
      setPartnerName('')
      setPartnerContact('')
      setPartnerEmail('')
      setPartnerPhone('')
      notify('Partner created successfully.')
      await loadAll()
    } catch (err) {
      setError(describeError(err))
    } finally {
      setSubmitting(false)
    }
  }

  const handleCreateBatch = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!batchPartnerId) return
    try {
      setSubmitting(true)
      const { data } = await api.post<VoucherBatchResponse>('/admin/vouchers/batches', {
        partnerId: batchPartnerId,
        sizeTier: batchTier,
        quantity: Math.max(1, parseInt(batchQty, 10) || 1),
        notes: batchNotes.trim() || null,
      })
      setBatchNotes('')
      notify(`Created batch ${data.batchCode} with ${data.quantity} vouchers.`)
      await loadAll()
    } catch (err) {
      setError(describeError(err))
    } finally {
      setSubmitting(false)
    }
  }

  const handleDownloadBatch = async (batch: VoucherBatchResponse, kind: 'pdf' | 'csv') => {
    try {
      const res = await api.get(`/admin/vouchers/batches/${batch.batchId}/${kind}`, {
        responseType: 'blob',
      })
      downloadBlob(
        res.data,
        `${batch.batchCode}-${kind === 'pdf' ? 'qr-vouchers.pdf' : 'vouchers.csv'}`,
      )
    } catch (err) {
      setError(describeError(err))
    }
  }

  const openLedger = async (v: VoucherResponse) => {
    setLedgerVoucher(v)
    try {
      const { data } = await api.get<CreditLedgerEntryResponse[]>(`/admin/vouchers/${v.voucherId}/ledger`)
      setLedgerEntries(data)
    } catch (err) {
      setError(describeError(err))
    }
  }

  const submitVoucherAction = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!actionModal || !actionReason.trim()) return
    const { type, voucher } = actionModal
    try {
      setSubmitting(true)
      if (type === 'adjust') {
        await api.post(`/admin/vouchers/${voucher.voucherId}/adjust-credits`, {
          amount: parseInt(adjustAmount, 10),
          reason: actionReason.trim(),
        })
        notify(`Adjusted credits for ${voucher.code}.`)
      } else if (type === 'extend') {
        await api.patch(`/admin/vouchers/${voucher.voucherId}/extend-expiry`, {
          expiresAt: new Date(extendDate).toISOString(),
          reason: actionReason.trim(),
        })
        notify(`Extended expiry for ${voucher.code}.`)
      } else if (type === 'replace') {
        const { data } = await api.post<VoucherResponse>(`/admin/vouchers/${voucher.voucherId}/replace`, {
          reason: actionReason.trim(),
        })
        notify(`Replaced ${voucher.code} with new code ${data.code}.`)
      } else if (type === 'deactivate') {
        await api.patch(`/admin/vouchers/${voucher.voucherId}/deactivate`, {
          reason: actionReason.trim(),
        })
        notify(`Deactivated ${voucher.code}.`)
      }
      setActionModal(null)
      setActionReason('')
      await loadAll()
    } catch (err) {
      setError(describeError(err))
    } finally {
      setSubmitting(false)
    }
  }

  const loadPartnerUsage = async () => {
    if (!reportPartnerId) return
    try {
      setSubmitting(true)
      const { data } = await api.get<PartnerUsageReportResponse>(
        `/admin/partners/${reportPartnerId}/usage-report`,
        { params: { month: reportMonth } },
      )
      setUsageReport(data)
    } catch (err) {
      setError(describeError(err))
    } finally {
      setSubmitting(false)
    }
  }

  const downloadPartnerReportExcel = async () => {
    if (!reportPartnerId) return
    try {
      const res = await api.get(`/admin/partners/${reportPartnerId}/usage-report/excel`, {
        params: { month: reportMonth },
        responseType: 'blob',
      })
      downloadBlob(res.data, `partner-usage-${reportMonth}.xlsx`)
    } catch (err) {
      setError(describeError(err))
    }
  }

  const saveQuickSettings = async () => {
    try {
      setSubmitting(true)
      await api.post(`/settings/${VOUCHER_SETTINGS_KEY}`, {
        value: JSON.stringify({
          ...DEFAULT_VOUCHER_SETTINGS,
          paceLimitDays: Math.max(1, parseInt(paceDays, 10) || 28),
          cancelCutoffHours: Math.max(1, parseInt(cutoffHours, 10) || 24),
        }),
      })
      notify('Saved NEXA Care voucher policy settings.')
    } catch (err) {
      setError(describeError(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h1 className="font-display font-bold text-2xl md:text-3xl text-nexa-text flex items-center gap-3">
            <Ticket className="w-7 h-7 text-nexa-mint" />
            NEXA Care Vouchers
          </h1>
          <p className="text-sm text-nexa-text-secondary mt-1">
            Manage partners, generate printable QR batches, inspect credit ledgers, and run monthly partner usage reports.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 bg-nexa-bg/80 border border-nexa-border-subtle rounded-xl p-2 text-xs">
          <label className="flex items-center gap-1.5 text-nexa-text-secondary">
            <span>Pace (days):</span>
            <input
              type="number"
              min={1}
              value={paceDays}
              onChange={(e) => setPaceDays(e.target.value)}
              className="w-14 px-2 py-1 rounded bg-nexa-bg-deep border border-nexa-border-subtle text-nexa-text"
            />
          </label>
          <label className="flex items-center gap-1.5 text-nexa-text-secondary">
            <span>Cancel cutoff (hrs):</span>
            <input
              type="number"
              min={1}
              value={cutoffHours}
              onChange={(e) => setCutoffHours(e.target.value)}
              className="w-14 px-2 py-1 rounded bg-nexa-bg-deep border border-nexa-border-subtle text-nexa-text"
            />
          </label>
          <button
            onClick={saveQuickSettings}
            disabled={submitting}
            className="px-3 py-1.5 rounded-lg bg-nexa-mint/15 text-nexa-mint font-semibold hover:bg-nexa-mint/25 transition-colors"
          >
            Save Policy
          </button>
        </div>
      </div>

      {success && (
        <div className="p-3.5 rounded-xl border border-nexa-mint/30 bg-nexa-mint/10 text-nexa-mint text-sm flex items-center gap-2">
          <CheckCircle className="w-4 h-4 shrink-0" />
          <span>{success}</span>
        </div>
      )}
      {error && (
        <div className="p-3.5 rounded-xl border border-red-500/30 bg-red-500/10 text-red-400 text-sm flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* TABS */}
      <div className="flex flex-wrap gap-2 border-b border-nexa-border-subtle pb-3">
        {(
          [
            { key: 'batches', label: 'Batches & QR Print', icon: FileText },
            { key: 'vouchers', label: 'Vouchers & Ledger', icon: Ticket },
            { key: 'partners', label: 'Partners', icon: Building2 },
            { key: 'reports', label: 'Partner Usage Reports', icon: BarChart3 },
          ] as const
        ).map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition-all ${
              tab === key
                ? 'bg-nexa-mint/15 text-nexa-mint border border-nexa-mint/30'
                : 'text-nexa-text-secondary hover:text-nexa-text hover:bg-nexa-bg-elevated/40 border border-transparent'
            }`}
          >
            <Icon className="w-4 h-4" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {/* TAB 1: PARTNERS */}
      {tab === 'partners' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form
            onSubmit={handleCreatePartner}
            className="rounded-2xl border border-nexa-border-subtle bg-nexa-bg/80 p-5 space-y-4 h-fit"
          >
            <h2 className="font-semibold text-base flex items-center gap-2">
              <Plus className="w-4 h-4 text-nexa-mint" /> Add Partner
            </h2>
            <input
              required
              value={partnerName}
              onChange={(e) => setPartnerName(e.target.value)}
              placeholder="Partner name (e.g. Aberdeen Motors)"
              className="w-full px-3.5 py-2.5 rounded-xl bg-nexa-bg-deep border border-nexa-border-subtle text-sm"
            />
            <select
              value={partnerType}
              onChange={(e) => setPartnerType(e.target.value as PartnerType)}
              className="w-full px-3.5 py-2.5 rounded-xl bg-nexa-bg-deep border border-nexa-border-subtle text-sm"
            >
              <option value="dealer">Dealer</option>
              <option value="builder">Builder</option>
              <option value="office">Office</option>
              <option value="group">Group</option>
              <option value="agent">Agent</option>
              <option value="other">Other</option>
            </select>
            <input
              value={partnerContact}
              onChange={(e) => setPartnerContact(e.target.value)}
              placeholder="Contact person"
              className="w-full px-3.5 py-2.5 rounded-xl bg-nexa-bg-deep border border-nexa-border-subtle text-sm"
            />
            <input
              type="email"
              value={partnerEmail}
              onChange={(e) => setPartnerEmail(e.target.value)}
              placeholder="Contact email"
              className="w-full px-3.5 py-2.5 rounded-xl bg-nexa-bg-deep border border-nexa-border-subtle text-sm"
            />
            <input
              value={partnerPhone}
              onChange={(e) => setPartnerPhone(e.target.value)}
              placeholder="Contact phone"
              className="w-full px-3.5 py-2.5 rounded-xl bg-nexa-bg-deep border border-nexa-border-subtle text-sm"
            />
            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 rounded-xl bg-nexa-mint text-nexa-bg-deep font-bold text-sm hover:opacity-90"
            >
              Create Partner
            </button>
          </form>

          <div className="lg:col-span-2 rounded-2xl border border-nexa-border-subtle bg-nexa-bg/80 p-5 overflow-x-auto">
            <h2 className="font-semibold text-base mb-4">Registered Partners ({partners.length})</h2>
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-nexa-text-secondary border-b border-nexa-border-subtle">
                  <th className="pb-2">Partner</th>
                  <th className="pb-2">Type</th>
                  <th className="pb-2">Contact</th>
                  <th className="pb-2 text-right">Issued</th>
                  <th className="pb-2 text-right">Activated</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-nexa-border-subtle/50">
                {partners.map((p) => (
                  <tr key={p.partnerId}>
                    <td className="py-3 font-semibold">{p.name}</td>
                    <td className="py-3 capitalize text-nexa-text-secondary">{p.partnerType}</td>
                    <td className="py-3 text-xs text-nexa-text-secondary">
                      {p.contactName || '—'} {p.contactEmail ? `· ${p.contactEmail}` : ''}
                    </td>
                    <td className="py-3 text-right">{p.vouchersIssued ?? 0}</td>
                    <td className="py-3 text-right text-nexa-mint font-semibold">{p.vouchersActivated ?? 0}</td>
                  </tr>
                ))}
                {partners.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-nexa-text-secondary">
                      No partners yet. Create one on the left to start issuing voucher batches.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: BATCHES & QR PRINT */}
      {tab === 'batches' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form
            onSubmit={handleCreateBatch}
            className="rounded-2xl border border-nexa-border-subtle bg-nexa-bg/80 p-5 space-y-4 h-fit"
          >
            <h2 className="font-semibold text-base flex items-center gap-2">
              <Plus className="w-4 h-4 text-nexa-mint" /> Create Voucher Batch (6 for 5)
            </h2>
            <div className="space-y-1">
              <label className="text-xs text-nexa-text-secondary">Partner</label>
              <select
                required
                value={batchPartnerId}
                onChange={(e) => setBatchPartnerId(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-nexa-bg-deep border border-nexa-border-subtle text-sm"
              >
                <option value="">Select partner…</option>
                {partners.map((p) => (
                  <option key={p.partnerId} value={p.partnerId}>
                    {p.name} ({p.partnerType})
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs text-nexa-text-secondary">Vehicle Size Tier</label>
              <select
                value={batchTier}
                onChange={(e) => setBatchTier(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-nexa-bg-deep border border-nexa-border-subtle text-sm"
              >
                <option value="small_car">Small Car</option>
                <option value="family_car">Family Car</option>
                <option value="large_suv_van">Large SUV / Van</option>
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs text-nexa-text-secondary">Quantity (vouchers)</label>
              <input
                type="number"
                min={1}
                max={500}
                required
                value={batchQty}
                onChange={(e) => setBatchQty(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-nexa-bg-deep border border-nexa-border-subtle text-sm"
              />
            </div>
            <textarea
              rows={2}
              value={batchNotes}
              onChange={(e) => setBatchNotes(e.target.value)}
              placeholder="Optional batch notes (e.g. Q4 Dealer Welcome Packs)"
              className="w-full px-3.5 py-2.5 rounded-xl bg-nexa-bg-deep border border-nexa-border-subtle text-sm"
            />
            <button
              type="submit"
              disabled={submitting || !batchPartnerId}
              className="w-full py-2.5 rounded-xl bg-nexa-mint text-nexa-bg-deep font-bold text-sm hover:opacity-90 disabled:opacity-50"
            >
              Generate Batch & QR Codes
            </button>
          </form>

          <div className="lg:col-span-2 rounded-2xl border border-nexa-border-subtle bg-nexa-bg/80 p-5 overflow-x-auto">
            <h2 className="font-semibold text-base mb-4">Voucher Batches ({batches.length})</h2>
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-nexa-text-secondary border-b border-nexa-border-subtle">
                  <th className="pb-2">Batch</th>
                  <th className="pb-2">Partner</th>
                  <th className="pb-2">Tier</th>
                  <th className="pb-2 text-right">Activated</th>
                  <th className="pb-2 text-right">Downloads</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-nexa-border-subtle/50">
                {batches.map((b) => (
                  <tr key={b.batchId}>
                    <td className="py-3 font-mono text-xs font-semibold">{b.batchCode}</td>
                    <td className="py-3">{b.partnerName}</td>
                    <td className="py-3 text-xs">{TIER_LABELS[b.sizeTier] ?? b.sizeTier}</td>
                    <td className="py-3 text-right">
                      {b.activatedCount ?? 0} / {b.quantity}
                    </td>
                    <td className="py-3 text-right space-x-2">
                      <button
                        onClick={() => handleDownloadBatch(b, 'pdf')}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-nexa-mint/15 text-nexa-mint text-xs font-semibold hover:bg-nexa-mint/25"
                      >
                        <Download className="w-3.5 h-3.5" /> QR PDF
                      </button>
                      <button
                        onClick={() => handleDownloadBatch(b, 'csv')}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-nexa-border-subtle text-xs hover:bg-nexa-bg-elevated"
                      >
                        CSV
                      </button>
                    </td>
                  </tr>
                ))}
                {batches.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-nexa-text-secondary">
                      {loading ? 'Loading batches…' : 'No batches generated yet.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: VOUCHERS & LEDGER */}
      {tab === 'vouchers' && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-3">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-nexa-text-secondary" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search code, owner, email, partner…"
                className="w-full pl-9 pr-3 py-2 rounded-xl bg-nexa-bg/80 border border-nexa-border-subtle text-sm"
              />
            </div>
            <select
              value={filterPartnerId}
              onChange={(e) => setFilterPartnerId(e.target.value)}
              className="px-3 py-2 rounded-xl bg-nexa-bg/80 border border-nexa-border-subtle text-sm"
            >
              <option value="">All Partners</option>
              {partners.map((p) => (
                <option key={p.partnerId} value={p.partnerId}>
                  {p.name}
                </option>
              ))}
            </select>
            <select
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
              className="px-3 py-2 rounded-xl bg-nexa-bg/80 border border-nexa-border-subtle text-sm"
            >
              <option value="">All Statuses</option>
              {Object.values(VoucherStatus).map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </div>

          <div className="rounded-2xl border border-nexa-border-subtle bg-nexa-bg/80 p-5 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-nexa-text-secondary border-b border-nexa-border-subtle">
                  <th className="pb-2">Code</th>
                  <th className="pb-2">Partner / Tier</th>
                  <th className="pb-2">Owner</th>
                  <th className="pb-2">Status</th>
                  <th className="pb-2 text-right">Credits Left</th>
                  <th className="pb-2">Expires</th>
                  <th className="pb-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-nexa-border-subtle/50">
                {vouchers.map((v) => (
                  <tr key={v.voucherId}>
                    <td className="py-3 font-mono font-bold text-xs">{v.code}</td>
                    <td className="py-3">
                      <span className="block font-medium">{v.partnerName}</span>
                      <span className="text-xs text-nexa-text-secondary">{TIER_LABELS[v.sizeTier] ?? v.sizeTier}</span>
                    </td>
                    <td className="py-3 text-xs">
                      {v.activatedByName ? (
                        <>
                          <span className="block font-medium">{v.activatedByName}</span>
                          <span className="text-nexa-text-secondary">{v.activatedByEmail}</span>
                        </>
                      ) : (
                        <span className="text-nexa-text-muted">Unclaimed</span>
                      )}
                    </td>
                    <td className="py-3">
                      <span className={`px-2 py-0.5 rounded-full border text-[11px] font-semibold capitalize ${STATUS_BADGES[v.status] ?? ''}`}>
                        {v.status}
                      </span>
                    </td>
                    <td className="py-3 text-right font-semibold">
                      {v.creditsRemaining} / {v.creditsTotal}
                      {v.creditsReserved > 0 && (
                        <span className="block text-[10px] text-amber-400">{v.creditsReserved} reserved</span>
                      )}
                    </td>
                    <td className="py-3 text-xs text-nexa-text-secondary">
                      {v.expiresAt ? new Date(v.expiresAt).toLocaleDateString('en-GB') : '—'}
                    </td>
                    <td className="py-3 text-right space-x-1 whitespace-nowrap">
                      <button
                        title="View Ledger"
                        onClick={() => openLedger(v)}
                        className="p-1.5 rounded-lg border border-nexa-border-subtle hover:bg-nexa-bg-elevated"
                      >
                        <History className="w-3.5 h-3.5" />
                      </button>
                      {v.activatedByUserId && (
                        <>
                          <button
                            title="Adjust Credits"
                            onClick={() => {
                              setActionModal({ type: 'adjust', voucher: v })
                              setActionReason('')
                            }}
                            className="p-1.5 rounded-lg border border-nexa-border-subtle hover:bg-nexa-bg-elevated"
                          >
                            <SlidersHorizontal className="w-3.5 h-3.5" />
                          </button>
                          <button
                            title="Extend Expiry"
                            onClick={() => {
                              setActionModal({ type: 'extend', voucher: v })
                              setExtendDate(v.expiresAt ? v.expiresAt.slice(0, 10) : '')
                              setActionReason('')
                            }}
                            className="p-1.5 rounded-lg border border-nexa-border-subtle hover:bg-nexa-bg-elevated"
                          >
                            <CalendarClock className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                      {v.status !== VoucherStatus.REPLACED && v.status !== VoucherStatus.DEACTIVATED && (
                        <>
                          <button
                            title="Replace Lost Code"
                            onClick={() => {
                              setActionModal({ type: 'replace', voucher: v })
                              setActionReason('')
                            }}
                            className="p-1.5 rounded-lg border border-nexa-border-subtle hover:bg-nexa-bg-elevated"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                          </button>
                          <button
                            title="Deactivate"
                            onClick={() => {
                              setActionModal({ type: 'deactivate', voucher: v })
                              setActionReason('')
                            }}
                            className="p-1.5 rounded-lg border border-red-500/30 text-red-400 hover:bg-red-500/10"
                          >
                            <Ban className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: PARTNER USAGE REPORTS */}
      {tab === 'reports' && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-end gap-3 rounded-2xl border border-nexa-border-subtle bg-nexa-bg/80 p-4">
            <div className="space-y-1">
              <label className="text-xs text-nexa-text-secondary">Partner</label>
              <select
                value={reportPartnerId}
                onChange={(e) => setReportPartnerId(e.target.value)}
                className="px-3.5 py-2 rounded-xl bg-nexa-bg-deep border border-nexa-border-subtle text-sm"
              >
                {partners.map((p) => (
                  <option key={p.partnerId} value={p.partnerId}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs text-nexa-text-secondary">Month</label>
              <input
                type="month"
                value={reportMonth}
                onChange={(e) => setReportMonth(e.target.value)}
                className="px-3.5 py-2 rounded-xl bg-nexa-bg-deep border border-nexa-border-subtle text-sm"
              />
            </div>
            <button
              onClick={loadPartnerUsage}
              disabled={!reportPartnerId || submitting}
              className="px-4 py-2 rounded-xl bg-nexa-mint text-nexa-bg-deep font-bold text-sm"
            >
              Generate Report
            </button>
            {usageReport && (
              <button
                onClick={downloadPartnerReportExcel}
                className="px-4 py-2 rounded-xl border border-nexa-mint/30 text-nexa-mint font-semibold text-sm inline-flex items-center gap-2"
              >
                <Download className="w-4 h-4" /> Export Excel
              </button>
            )}
          </div>

          {usageReport && (
            <div className="space-y-6">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                {[
                  { label: 'Issued (Month / Total)', value: `${usageReport.summary.vouchersIssuedInMonth} / ${usageReport.summary.vouchersIssuedTotal}` },
                  { label: 'Activated (Month / Total)', value: `${usageReport.summary.vouchersActivatedInMonth} / ${usageReport.summary.vouchersActivatedTotal}` },
                  { label: 'Washes Completed (Month / Total)', value: `${usageReport.summary.washesCompletedInMonth} / ${usageReport.summary.washesCompletedTotal}` },
                  { label: 'Credits Remaining / Expiring', value: `${usageReport.summary.creditsRemainingTotal} / ${usageReport.summary.vouchersCloseToExpiry} exp` },
                ].map((kpi) => (
                  <div key={kpi.label} className="rounded-2xl border border-nexa-border-subtle bg-nexa-bg/80 p-4">
                    <p className="text-xs text-nexa-text-secondary">{kpi.label}</p>
                    <p className="font-display font-bold text-xl text-nexa-mint mt-1">{kpi.value}</p>
                  </div>
                ))}
              </div>

              <div className="rounded-2xl border border-nexa-border-subtle bg-nexa-bg/80 p-5 space-y-3 overflow-x-auto">
                <h3 className="font-semibold text-sm">
                  Consented Customers ({usageReport.consentedCustomers.length})
                  <span className="ml-2 text-xs font-normal text-nexa-text-secondary">
                    Only customers who opted into partner follow-up contact are listed.
                  </span>
                </h3>
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs text-nexa-text-secondary border-b border-nexa-border-subtle">
                      <th className="pb-2">Customer</th>
                      <th className="pb-2">Code</th>
                      <th className="pb-2">Tier</th>
                      <th className="pb-2 text-right">Washes</th>
                      <th className="pb-2 text-right">Credits Left</th>
                      <th className="pb-2">Expires</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-nexa-border-subtle/50">
                    {usageReport.consentedCustomers.map((c) => (
                      <tr key={`${c.userId}-${c.voucherCode}`}>
                        <td className="py-2.5 font-medium">{c.customerName}</td>
                        <td className="py-2.5 font-mono text-xs">{c.voucherCode}</td>
                        <td className="py-2.5 text-xs">{TIER_LABELS[c.sizeTier] ?? c.sizeTier}</td>
                        <td className="py-2.5 text-right">{c.washesCompleted}</td>
                        <td className="py-2.5 text-right text-nexa-mint font-semibold">{c.creditsRemaining}</td>
                        <td className="py-2.5 text-xs">{c.expiresAt ? new Date(c.expiresAt).toLocaleDateString('en-GB') : '—'}</td>
                      </tr>
                    ))}
                    {usageReport.consentedCustomers.length === 0 && (
                      <tr>
                        <td colSpan={6} className="py-4 text-center text-nexa-text-secondary text-xs">
                          No consented customers for this partner yet.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              <div className="rounded-2xl border border-nexa-border-subtle bg-nexa-bg/80 p-5 space-y-3 overflow-x-auto">
                <h3 className="font-semibold text-sm">
                  Vouchers Close to Expiry ({usageReport.expiringVouchers.length})
                </h3>
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs text-nexa-text-secondary border-b border-nexa-border-subtle">
                      <th className="pb-2">Code</th>
                      <th className="pb-2">Tier</th>
                      <th className="pb-2 text-right">Credits Left</th>
                      <th className="pb-2">Expires</th>
                      <th className="pb-2 text-right">Days Left</th>
                      <th className="pb-2">Customer (Consented Only)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-nexa-border-subtle/50">
                    {usageReport.expiringVouchers.map((ev) => (
                      <tr key={ev.voucherId}>
                        <td className="py-2.5 font-mono text-xs">{ev.code}</td>
                        <td className="py-2.5 text-xs">{TIER_LABELS[ev.sizeTier] ?? ev.sizeTier}</td>
                        <td className="py-2.5 text-right text-amber-400 font-semibold">{ev.creditsRemaining}</td>
                        <td className="py-2.5 text-xs">{new Date(ev.expiresAt).toLocaleDateString('en-GB')}</td>
                        <td className="py-2.5 text-right">{ev.daysUntilExpiry}d</td>
                        <td className="py-2.5 text-xs text-nexa-text-secondary">
                          {ev.customerName ?? 'Consent not given'}
                        </td>
                      </tr>
                    ))}
                    {usageReport.expiringVouchers.length === 0 && (
                      <tr>
                        <td colSpan={6} className="py-4 text-center text-nexa-text-secondary text-xs">
                          No active vouchers close to expiry.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* LEDGER MODAL */}
      {ledgerVoucher && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" onClick={() => setLedgerVoucher(null)}>
          <div className="bg-nexa-bg border border-nexa-border-subtle rounded-2xl max-w-2xl w-full p-6 space-y-4 max-h-[80vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-lg">Credit Ledger · {ledgerVoucher.code}</h3>
              <button onClick={() => setLedgerVoucher(null)} className="p-1 text-nexa-text-secondary hover:text-nexa-text">
                <X className="w-5 h-5" />
              </button>
            </div>
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-nexa-text-secondary border-b border-nexa-border-subtle">
                  <th className="pb-2">When</th>
                  <th className="pb-2">Event</th>
                  <th className="pb-2 text-right">Amount</th>
                  <th className="pb-2">Booking / Vehicle</th>
                  <th className="pb-2">Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-nexa-border-subtle/50">
                {ledgerEntries.map((e) => (
                  <tr key={e.entryId}>
                    <td className="py-2">{new Date(e.createdAt).toLocaleString('en-GB')}</td>
                    <td className="py-2 font-semibold uppercase">{e.event}</td>
                    <td className={`py-2 text-right font-bold ${e.amount > 0 ? 'text-nexa-mint' : e.amount < 0 ? 'text-amber-400' : ''}`}>
                      {e.amount > 0 ? `+${e.amount}` : e.amount}
                    </td>
                    <td className="py-2">{e.bookingReference || e.vehicleSummary || '—'}</td>
                    <td className="py-2 text-nexa-text-secondary">{e.reason || '—'}</td>
                  </tr>
                ))}
                {ledgerEntries.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-4 text-center text-nexa-text-secondary">
                      No ledger entries yet (voucher not activated).
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ADMIN ACTION MODAL */}
      {actionModal && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" onClick={() => setActionModal(null)}>
          <form
            onSubmit={submitVoucherAction}
            className="bg-nexa-bg border border-nexa-border-subtle rounded-2xl max-w-md w-full p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base capitalize">
                {actionModal.type} Voucher · {actionModal.voucher.code}
              </h3>
              <button type="button" onClick={() => setActionModal(null)}>
                <X className="w-5 h-5" />
              </button>
            </div>

            {actionModal.type === 'adjust' && (
              <div className="space-y-1">
                <label className="text-xs text-nexa-text-secondary">Credit delta (+1 to add, -1 to deduct)</label>
                <input
                  type="number"
                  required
                  value={adjustAmount}
                  onChange={(e) => setAdjustAmount(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-nexa-bg-deep border border-nexa-border-subtle text-sm"
                />
              </div>
            )}

            {actionModal.type === 'extend' && (
              <div className="space-y-1">
                <label className="text-xs text-nexa-text-secondary">New Expiry Date</label>
                <input
                  type="date"
                  required
                  value={extendDate}
                  onChange={(e) => setExtendDate(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-nexa-bg-deep border border-nexa-border-subtle text-sm"
                />
              </div>
            )}

            <div className="space-y-1">
              <label className="text-xs text-nexa-text-secondary">Required Reason (logged to Audit Trail)</label>
              <textarea
                required
                rows={3}
                value={actionReason}
                onChange={(e) => setActionReason(e.target.value)}
                placeholder="Explain why this change is being made…"
                className="w-full px-3.5 py-2.5 rounded-xl bg-nexa-bg-deep border border-nexa-border-subtle text-sm"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setActionModal(null)}
                className="px-4 py-2 rounded-xl border border-nexa-border-subtle text-sm"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || !actionReason.trim()}
                className="px-4 py-2 rounded-xl bg-nexa-mint text-nexa-bg-deep font-bold text-sm"
              >
                Confirm
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}
