import { Outlet, Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../../contexts/AuthContext'
import { LogOut, Sparkles, Wrench } from 'lucide-react'

export default function VendorLayout() {
  const { user, logout } = useAuth()
  const navigate = useNavigate()

  const handleLogout = async () => {
    await logout()
    navigate('/login', { replace: true })
  }

  return (
    <div className="min-h-screen bg-nexa-bg text-nexa-text flex flex-col">
      <header className="sticky top-0 z-30 border-b border-nexa-border-subtle bg-nexa-bg-deep/90 backdrop-blur-md">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <Link to="/vendor/dashboard" className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-nexa-mint/15 border border-nexa-mint/30 flex items-center justify-center text-nexa-mint">
              <Wrench className="w-4 h-4" />
            </div>
            <div>
              <span className="font-display font-bold text-base text-nexa-text block leading-none">
                NEXA Partner Portal
              </span>
              <span className="text-[11px] text-nexa-text-secondary flex items-center gap-1 mt-0.5">
                <Sparkles className="w-3 h-3 text-nexa-mint" />
                Detailer Operations
              </span>
            </div>
          </Link>

          <div className="flex items-center gap-3">
            <span className="hidden sm:inline text-xs text-nexa-text-secondary">
              {user?.displayName || user?.email}
            </span>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-nexa-border-subtle bg-nexa-bg hover:bg-nexa-bg-elevated text-xs font-semibold text-nexa-text-secondary hover:text-nexa-text transition-colors"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign out</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8">
        <Outlet />
      </main>
    </div>
  )
}
