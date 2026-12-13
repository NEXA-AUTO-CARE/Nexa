import { Navigate, Route, Routes } from 'react-router-dom'
import { AnalyticsTracker } from './components/AnalyticsTracker'
import AppLayout from './components/AppLayout'
import { useAuth } from './contexts/AuthContext'
import BookingPage from './pages/BookingPage'
import BookingStatusPage from './pages/BookingStatusPage'
import BookingsPage from './pages/BookingsPage'
import GaragePage from './pages/GaragePage'
import HomePage from './pages/HomePage'
import LandingPage from './pages/LandingPage'
import { LoginPage } from './pages/LoginPage'
import { ForgotPasswordPage } from './pages/ForgotPasswordPage'
import NotFound from './pages/NotFound'
import { OtpPage } from './pages/OtpPage'
import PaymentMethodsPage from './pages/PaymentMethodsPage'
import PaymentPage from './pages/PaymentPage'
import PhotosPage from './pages/PhotosPage'
import ProfilePage from './pages/ProfilePage'
import ReviewPage from './pages/ReviewPage'
import { SetPasswordPage } from './pages/SetPasswordPage'
import { SignupPage } from './pages/SignupPage'
import CancellationPolicyPage from './pages/CancellationPolicyPage'
import { ProtectedRoute } from './routes/ProtectedRoute'
import AdminLayout from './pages/admin/AdminLayout'
import AdminDashboard from './pages/admin/AdminDashboard'
import AdminBookingsPage from './pages/admin/AdminBookingsPage'
import AdminBookingDetailsPage from './pages/admin/AdminBookingDetailsPage'
import AdminCorporatePage from './pages/admin/AdminCorporatePage'
import AdminAddonsPage from './pages/admin/AdminAddonsPage'
import AdminSettingsPage from './pages/admin/AdminSettingsPage'
import AdminPromotionsPage from './pages/admin/AdminPromotionsPage'
import AdminUsersPage from './pages/admin/AdminUsersPage'
import AdminUserDetailsPage from './pages/admin/AdminUserDetailsPage'
import AdminVendorsPage from './pages/admin/AdminVendorsPage'
import AdminReportingPage from './pages/admin/AdminReportingPage'
import AdminVouchersPage from './pages/admin/AdminVouchersPage'
import RedeemVoucherPage from './pages/RedeemVoucherPage'
import VendorLayout from './pages/vendor/VendorLayout'
import VendorDashboardPage from './pages/vendor/VendorDashboardPage'
import VendorBookingDetailsPage from './pages/vendor/VendorBookingDetailsPage'

function RootRedirect() {
  const { user, loading } = useAuth()
  if (loading) return null
  return user ? <Navigate to="/dashboard" replace /> : <LandingPage />
}

function App() {
  return (
    <>
      <AnalyticsTracker />
      <Routes>
      <Route path="/" element={<RootRedirect />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/signup" element={<SignupPage />} />
      <Route path="/verify-otp" element={<OtpPage />} />
      <Route path="/set-password" element={<SetPasswordPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/cancellation-policy" element={<CancellationPolicyPage />} />
      <Route path="/redeem" element={<RedeemVoucherPage />} />
      <Route path="/vouchers/redeem" element={<RedeemVoucherPage />} />
      <Route path="/vendor/login" element={<Navigate to="/login" replace />} />

      <Route
        element={
          <ProtectedRoute>
            <AppLayout />
          </ProtectedRoute>
        }
      >
        <Route path="/dashboard" element={<HomePage />} />
        <Route path="/garage" element={<GaragePage />} />
        <Route path="/book" element={<BookingPage />} />
        <Route path="/booking" element={<Navigate to="/book" replace />} />
        <Route path="/gift-booking" element={<Navigate to="/book" replace />} />
        <Route path="/payment" element={<PaymentPage />} />
        <Route path="/payments" element={<PaymentMethodsPage />} />
        <Route path="/bookings" element={<BookingsPage />} />
        <Route path="/bookings/status/:id" element={<BookingStatusPage />} />
        <Route path="/bookings/photos/:id" element={<PhotosPage />} />
        <Route path="/bookings/review/:id" element={<ReviewPage />} />
        <Route path="/profile" element={<ProfilePage />} />
      </Route>

      <Route
        element={
          <ProtectedRoute roles={['admin', 'super_admin']}>
            <AdminLayout />
          </ProtectedRoute>
        }
      >
        <Route path="/admin" element={<Navigate to="/admin/dashboard" replace />} />
        <Route path="/admin/dashboard" element={<AdminDashboard />} />
        <Route path="/admin/reporting" element={<AdminReportingPage />} />
        <Route path="/admin/bookings" element={<AdminBookingsPage />} />
        <Route path="/admin/bookings/:id" element={<AdminBookingDetailsPage />} />
        <Route path="/admin/corporate" element={<AdminCorporatePage />} />
        <Route path="/admin/addons" element={<AdminAddonsPage />} />
        <Route path="/admin/promotions" element={<AdminPromotionsPage />} />
        <Route path="/admin/vouchers" element={<AdminVouchersPage />} />
        <Route path="/admin/users" element={<AdminUsersPage />} />
        <Route path="/admin/users/:id" element={<AdminUserDetailsPage />} />
        <Route path="/admin/vendors" element={<AdminVendorsPage />} />
        <Route path="/admin/settings" element={<AdminSettingsPage />} />
      </Route>

      <Route
        element={
          <ProtectedRoute roles={['vendor']}>
            <VendorLayout />
          </ProtectedRoute>
        }
      >
        <Route path="/vendor" element={<Navigate to="/vendor/dashboard" replace />} />
        <Route path="/vendor/dashboard" element={<VendorDashboardPage />} />
        <Route path="/vendor/bookings/:id" element={<VendorBookingDetailsPage />} />
      </Route>

      <Route path="*" element={<NotFound />} />
    </Routes>
    </>
  )
}

export default App
