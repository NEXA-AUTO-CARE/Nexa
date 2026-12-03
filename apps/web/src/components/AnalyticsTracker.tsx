import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'
import { useAuth } from '../contexts/AuthContext'
import { isAdminRole, isAdminRoute, setAnalyticsUser, trackPageView } from '../lib/analytics'

/**
 * Tracks SPA route changes and non-admin user attribution in Google Analytics 4.
 * Automatically excludes `/admin/*` routes and admin accounts.
 */
export function AnalyticsTracker() {
  const location = useLocation()
  const { user, loading } = useAuth()

  useEffect(() => {
    if (isAdminRoute(location.pathname)) return
    if (!loading && isAdminRole(user?.role)) return
    trackPageView(location.pathname, location.search)
  }, [location.pathname, location.search, loading, user?.role])

  useEffect(() => {
    if (loading) return
    if (isAdminRoute(location.pathname)) return
    setAnalyticsUser(user ? { userId: user.userId, role: user.role } : null)
  }, [user, loading, location.pathname])

  return null
}
