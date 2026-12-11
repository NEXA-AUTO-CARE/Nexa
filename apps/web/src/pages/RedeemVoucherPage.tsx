import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import type { RedeemVoucherResponse } from "@nexa/shared";
import { motion } from "framer-motion";
import { Ticket, CheckCircle2, Sparkles, Calendar, ArrowRight, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "../contexts/AuthContext";
import { useMyCredits } from "../hooks/useVouchers";
import { api } from "../lib/api-client";
import { describeError } from "../lib/errors";
import { useToast } from "@/hooks/use-toast";

export const PENDING_VOUCHER_CODE_KEY = "nexa_pending_voucher_code";

function formatDate(iso?: string | null) {
  if (!iso) return "9 months from activation";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

const RedeemVoucherPage = () => {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { totalAvailableCredits, earliestExpiry, refetch } = useMyCredits();
  const { toast } = useToast();

  const initialCode =
    searchParams.get("code") ||
    sessionStorage.getItem(PENDING_VOUCHER_CODE_KEY) ||
    "";

  const [code, setCode] = useState(initialCode.toUpperCase());
  const [partnerConsent, setPartnerConsent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [redeemed, setRedeemed] = useState<RedeemVoucherResponse | null>(null);

  useEffect(() => {
    const fromUrl = searchParams.get("code");
    if (fromUrl) {
      const upper = fromUrl.trim().toUpperCase();
      sessionStorage.setItem(PENDING_VOUCHER_CODE_KEY, upper);
    }
  }, [searchParams]);

  const handleAuthRedirect = (target: "/login" | "/signup") => {
    if (code.trim()) {
      sessionStorage.setItem(PENDING_VOUCHER_CODE_KEY, code.trim().toUpperCase());
    }
    navigate(target, { state: { redirectTo: "/redeem" } });
  };

  const handleRedeem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!code.trim() || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const { data } = await api.post<RedeemVoucherResponse>("/vouchers/redeem", {
        code: code.trim(),
        partnerConsent,
      });
      sessionStorage.removeItem(PENDING_VOUCHER_CODE_KEY);
      setRedeemed(data);
      await refetch();
      toast({
        title: "NEXA Care Voucher Activated!",
        description: `${data.creditsAdded} wash credits added to your account.`,
      });
    } catch (err) {
      setError(describeError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-background px-4 py-12">
      <div className="mx-auto max-w-md space-y-6">
        <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="space-y-2 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/15 border border-primary/25">
            <Ticket className="h-6 w-6 text-primary" />
          </div>
          <h1 className="font-heading text-2xl font-bold">Redeem NEXA Care Voucher</h1>
          <p className="text-sm text-muted-foreground">
            Enter your partner voucher code or scan your welcome pack QR to add 6 wash credits.
          </p>
        </motion.div>

        {user && totalAvailableCredits > 0 && !redeemed && (
          <div className="glass-card p-4 border border-primary/20 bg-primary/5 flex items-center justify-between">
            <div>
              <p className="text-xs text-muted-foreground">Current Account Balance</p>
              <p className="font-heading font-bold text-lg text-primary">
                {totalAvailableCredits} Wash Credit{totalAvailableCredits === 1 ? "" : "s"}
              </p>
            </div>
            {earliestExpiry && (
              <div className="text-right">
                <p className="text-[11px] text-muted-foreground">Earliest Expiry</p>
                <p className="text-xs font-semibold">{formatDate(earliestExpiry)}</p>
              </div>
            )}
          </div>
        )}

        {redeemed ? (
          <motion.div
            initial={{ opacity: 0, scale: 0.98 }}
            animate={{ opacity: 1, scale: 1 }}
            className="glass-card p-6 space-y-5 border border-primary/30"
          >
            <div className="flex items-center gap-3">
              <CheckCircle2 className="h-7 w-7 text-primary shrink-0" />
              <div>
                <h2 className="font-heading font-bold text-lg">
                  {redeemed.creditsAdded} Wash Credits Added!
                </h2>
                <p className="text-xs text-muted-foreground">
                  Voucher {redeemed.voucher.code} is now linked to your account.
                </p>
              </div>
            </div>

            <div className="rounded-xl bg-secondary/60 p-4 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Total Available Credits</span>
                <span className="font-bold text-primary">{redeemed.totalAvailableCredits}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Vehicle Tier Covered</span>
                <span className="font-semibold capitalize">
                  {redeemed.voucher.sizeTier.replace(/_/g, " ")}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground flex items-center gap-1">
                  <Calendar className="h-3.5 w-3.5" /> Expires On
                </span>
                <span className="font-semibold">{formatDate(redeemed.expiresAt)}</span>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <Button variant="hero" className="w-full h-11 gap-2" onClick={() => navigate("/book")}>
                <Sparkles className="h-4 w-4" /> Book Your First Wash
              </Button>
              <Button variant="outline" className="w-full" onClick={() => navigate("/dashboard")}>
                Go to Dashboard
              </Button>
            </div>
          </motion.div>
        ) : !user ? (
          <div className="glass-card p-6 space-y-4">
            <div className="space-y-2">
              <label className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Voucher Code
              </label>
              <Input
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                placeholder="e.g. ABCD-2345"
                className="h-11 font-mono tracking-widest uppercase text-center text-base"
              />
            </div>
            <p className="text-xs text-muted-foreground leading-relaxed">
              Sign in or create a NEXA account to activate this voucher and link the 6 wash credits to your profile.
            </p>
            <div className="grid grid-cols-2 gap-3 pt-1">
              <Button variant="hero" className="h-11" onClick={() => handleAuthRedirect("/signup")}>
                Create Account
              </Button>
              <Button variant="outline" className="h-11" onClick={() => handleAuthRedirect("/login")}>
                Sign In
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleRedeem} className="glass-card p-6 space-y-5">
            <div className="space-y-2">
              <label className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Voucher Code
              </label>
              <Input
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                placeholder="e.g. ABCD-2345"
                className="h-12 font-mono tracking-widest uppercase text-center text-lg"
                required
              />
            </div>

            <label className="flex items-start gap-3 p-3.5 rounded-xl border border-border bg-secondary/40 cursor-pointer">
              <input
                type="checkbox"
                checked={partnerConsent}
                onChange={(e) => setPartnerConsent(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-border text-primary cursor-pointer"
              />
              <span className="text-xs text-muted-foreground leading-relaxed">
                I consent for the partner who provided this NEXA Care voucher to receive my name in monthly usage reports and contact me for follow-up care.
              </span>
            </label>

            <div className="rounded-xl bg-secondary/40 p-3 text-[11px] text-muted-foreground flex items-start gap-2">
              <ShieldCheck className="h-4 w-4 text-primary shrink-0 mt-0.5" />
              <span>
                One voucher adds 6 basic wash credits valid for 9 months across up to 3 registered vehicles (1 credit wash per vehicle every 28 days). Codes can only be activated once.
              </span>
            </div>

            {error && (
              <div className="p-3 rounded-lg border border-destructive/20 bg-destructive/5 text-xs text-destructive">
                {error}
              </div>
            )}

            <Button
              type="submit"
              variant="hero"
              className="w-full h-11 gap-2"
              disabled={submitting || code.trim().length < 6}
            >
              {submitting ? "Activating..." : "Activate Voucher"}
              <ArrowRight className="h-4 w-4" />
            </Button>

            <div className="text-center">
              <Link to="/dashboard" className="text-xs text-muted-foreground hover:text-foreground">
                Back to Dashboard
              </Link>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};

export default RedeemVoucherPage;
