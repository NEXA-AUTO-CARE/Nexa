import type { BookingResponse } from '@nexa/shared'

const GA_MEASUREMENT_ID = (import.meta.env.VITE_GA_MEASUREMENT_ID ?? '').trim()
const GA_SCRIPT_ID = 'nexa-ga4-gtag'
const PURCHASE_DEDUPE_PREFIX = 'nexa_ga_purchase_'

const ADMIN_ROLES = new Set(['admin', 'superadmin', 'super_admin'])

let initialized = false
let lastTrackedPagePath: string | null = null

export interface AnalyticsItem {
  item_id: string
  item_name: string
  item_category?: string
  item_variant?: string
  price?: number
  quantity?: number
  discount?: number
}

function hasValidMeasurementId(): boolean {
  return (
    GA_MEASUREMENT_ID.length > 0 &&
    !GA_MEASUREMENT_ID.toLowerCase().includes('replace_me') &&
    /^(G|GT|GTM)-[A-Z0-9]+$/i.test(GA_MEASUREMENT_ID)
  )
}

function getGoogleTagScriptUrl(tagId: string): string {
  const encodedId = encodeURIComponent(tagId)
  if (tagId.toUpperCase().startsWith('GTM-')) {
    return `https://www.googletagmanager.com/gtm.js?id=${encodedId}`
  }
  return `https://www.googletagmanager.com/gtag/js?id=${encodedId}`
}

export function isAdminRoute(pathname: string): boolean {
  return pathname === '/admin' || pathname.startsWith('/admin/')
}

export function isAdminRole(role?: string | null): boolean {
  if (!role) return false
  return ADMIN_ROLES.has(role.toLowerCase())
}

function getOutwardPostcodeArea(postcode?: string | null): string | undefined {
  if (!postcode) return undefined
  const trimmed = postcode.trim().toUpperCase()
  if (!trimmed) return undefined
  const spaceIdx = trimmed.indexOf(' ')
  if (spaceIdx > 0) return trimmed.slice(0, spaceIdx)
  return trimmed.length > 3 ? trimmed.slice(0, trimmed.length - 3).trim() : trimmed
}

function ensureGtag(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false
  if (!hasValidMeasurementId()) return false
  if (isAdminRoute(window.location.pathname)) return false

  if (!initialized) {
    window.dataLayer = window.dataLayer || []
    if (!window.gtag) {
      window.gtag = function gtag() {
        // Google's gtag/gtm queue expects the `arguments` object pushed onto dataLayer.
        // eslint-disable-next-line prefer-rest-params
        window.dataLayer.push(arguments)
      }
    }

    if (!document.getElementById(GA_SCRIPT_ID)) {
      const script = document.createElement('script')
      script.id = GA_SCRIPT_ID
      script.async = true
      script.src = getGoogleTagScriptUrl(GA_MEASUREMENT_ID)
      document.head.appendChild(script)
    }

    window.gtag('js', new Date())
    window.gtag('config', GA_MEASUREMENT_ID, {
      send_page_view: false,
      anonymize_ip: true,
    })

    initialized = true
  }

  return typeof window.gtag === 'function'
}

export function initAnalytics(): void {
  ensureGtag()
}

export function trackPageView(pathname: string, search = '', title?: string): void {
  if (isAdminRoute(pathname)) return
  if (!ensureGtag()) return

  const pagePath = `${pathname}${search}`
  if (lastTrackedPagePath === pagePath) return
  lastTrackedPagePath = pagePath

  window.gtag?.('event', 'page_view', {
    page_path: pagePath,
    page_location: window.location.href,
    page_title: title ?? document.title,
  })
}

export function trackEvent(eventName: string, params?: Record<string, unknown>): void {
  if (typeof window === 'undefined') return
  if (isAdminRoute(window.location.pathname)) return
  if (!ensureGtag()) return

  window.gtag?.('event', eventName, params ?? {})
}

export function setAnalyticsUser(user: { userId: string; role: string } | null): void {
  if (typeof window === 'undefined') return
  if (isAdminRoute(window.location.pathname)) return
  if (!hasValidMeasurementId()) return
  if (!initialized && !user) return
  if (!ensureGtag()) return

  if (!user || isAdminRole(user.role)) {
    window.gtag?.('config', GA_MEASUREMENT_ID, {
      user_id: undefined,
      send_page_view: false,
    })
    window.gtag?.('set', 'user_properties', {
      user_role: undefined,
    })
    return
  }

  window.gtag?.('config', GA_MEASUREMENT_ID, {
    user_id: user.userId,
    send_page_view: false,
  })
  window.gtag?.('set', 'user_properties', {
    user_role: user.role,
  })
}

export function bookingsToAnalyticsItems(bookings: BookingResponse[]): AnalyticsItem[] {
  const items: AnalyticsItem[] = []
  for (const b of bookings) {
    const bookingPrice = parseFloat(b.price || '0') || 0
    const addonsTotal = (b.addons ?? []).reduce((sum, a) => sum + (parseFloat(a.price) || 0), 0)
    const discount = b.discountAmount ? parseFloat(b.discountAmount) || 0 : 0
    const basePrice = Math.max(0, Math.round((bookingPrice - addonsTotal) * 100) / 100)

    const safeVehicleName = b.vehicleSummary.replace(/\s*\([^)]*\)\s*$/, '').trim()

    items.push({
      item_id: b.bookingId,
      item_name: b.serviceType || 'mini_valet',
      item_category: 'wash_service',
      ...(safeVehicleName ? { item_variant: safeVehicleName } : {}),
      price: basePrice,
      quantity: 1,
      ...(discount > 0 ? { discount } : {}),
    })

    for (const addon of b.addons ?? []) {
      items.push({
        item_id: addon.addonId,
        item_name: addon.name,
        item_category: 'addon',
        price: parseFloat(addon.price) || 0,
        quantity: 1,
      })
    }
  }
  return items
}

export function trackCtaClick(label: string, placement: string): void {
  trackEvent('cta_click', {
    cta_label: label,
    cta_placement: placement,
  })
}

export function trackSignUpStarted(method: 'email' | 'phone'): void {
  trackEvent('sign_up_started', { method })
}

export function trackSignUpCompleted(method = 'otp'): void {
  trackEvent('sign_up', { method })
}

export function trackLogin(role: string): void {
  if (isAdminRole(role)) return
  trackEvent('login', { method: 'password', user_role: role })
}

export function trackVehicleAdded(vehicleCategory: string): void {
  trackEvent('vehicle_added', { vehicle_category: vehicleCategory })
}

export function trackBookingCreated(bookings: BookingResponse[]): void {
  if (bookings.length === 0) return
  const totalValue = bookings.reduce((sum, b) => sum + (parseFloat(b.price || '0') || 0), 0)
  const promoBooking = bookings.find((b) => Boolean(b.promotionTitle || b.discountAmount))
  const postcodeArea = getOutwardPostcodeArea(bookings[0]?.postcode)

  trackEvent('begin_checkout', {
    currency: 'GBP',
    value: Math.round(totalValue * 100) / 100,
    booking_count: bookings.length,
    is_promo: Boolean(promoBooking),
    ...(promoBooking?.promotionTitle ? { coupon: promoBooking.promotionTitle } : {}),
    ...(postcodeArea ? { postcode_area: postcodeArea } : {}),
    items: bookingsToAnalyticsItems(bookings),
  })
}

export function trackPaymentInitiated(params: {
  bookingIds: string[]
  value: number
  bookings?: BookingResponse[]
}): void {
  const promoBooking = params.bookings?.find((b) => Boolean(b.promotionTitle || b.discountAmount))
  const postcodeArea = getOutwardPostcodeArea(params.bookings?.[0]?.postcode)

  trackEvent('add_payment_info', {
    currency: 'GBP',
    value: Math.round(params.value * 100) / 100,
    payment_type: 'stripe',
    booking_count: params.bookingIds.length,
    is_promo: Boolean(promoBooking),
    ...(promoBooking?.promotionTitle ? { coupon: promoBooking.promotionTitle } : {}),
    ...(postcodeArea ? { postcode_area: postcodeArea } : {}),
    ...(params.bookings && params.bookings.length > 0
      ? { items: bookingsToAnalyticsItems(params.bookings) }
      : {}),
  })
}

export function trackPurchaseCompleted(params: {
  transactionId: string
  value: number
  bookingIds?: string[]
  bookings?: BookingResponse[]
}): void {
  if (typeof window === 'undefined') return
  const dedupeKey = `${PURCHASE_DEDUPE_PREFIX}${params.transactionId}`
  try {
    if (window.sessionStorage.getItem(dedupeKey)) return
  } catch {
    // ignore storage errors
  }

  const promoBooking = params.bookings?.find((b) => Boolean(b.promotionTitle || b.discountAmount))
  const postcodeArea = getOutwardPostcodeArea(params.bookings?.[0]?.postcode)

  trackEvent('purchase', {
    transaction_id: params.transactionId,
    currency: 'GBP',
    value: Math.round(params.value * 100) / 100,
    tax: 0,
    shipping: 0,
    booking_count: params.bookings?.length ?? params.bookingIds?.length ?? 1,
    is_promo: Boolean(promoBooking),
    ...(promoBooking?.promotionTitle ? { coupon: promoBooking.promotionTitle } : {}),
    ...(postcodeArea ? { postcode_area: postcodeArea } : {}),
    ...(params.bookings && params.bookings.length > 0
      ? { items: bookingsToAnalyticsItems(params.bookings) }
      : {}),
  })

  try {
    window.sessionStorage.setItem(dedupeKey, '1')
  } catch {
    // ignore storage errors
  }
}

export function trackCorporateEnquirySubmitted(
  fleetSize: number,
  leadSource: 'booking' | 'garage',
): void {
  trackEvent('generate_lead', {
    currency: 'GBP',
    fleet_size: fleetSize,
    lead_source: leadSource,
    customer_segment: 'Corporate',
  })
}

export function trackBookingCancelled(bookingId: string, value: number): void {
  trackEvent('booking_cancelled', {
    booking_id: bookingId,
    currency: 'GBP',
    value: Math.round(value * 100) / 100,
  })
}

export function trackReviewSubmitted(bookingId: string, rating: number): void {
  trackEvent('review_submitted', {
    booking_id: bookingId,
    rating,
  })
}
