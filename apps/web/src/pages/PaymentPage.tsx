import { useState, useRef, type ReactNode } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { BookingCheckoutPreviewResponse, BookingResponse } from "@nexa/shared";
import { Button } from "@/components/ui/button";
import { motion } from "framer-motion";
import { CreditCard, Shield, Check, FileText, AlertTriangle, Ticket } from "lucide-react";
import { PaymentModal } from "../components/payment/PaymentModal";
import { api } from "../lib/api-client";
import { describeError } from "../lib/errors";
import { useSettings } from "../contexts/SettingsContext";
import { useAuth } from "../contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";

function formatWhen(iso?: string) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

function formatExpiry(iso?: string | null) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

function parseBoldText(text: string): ReactNode[] {
  const boldRegex = /\*\*([^*]+)\*\*/g;
  const parts: ReactNode[] = [];
  let lastIndex = 0;
  let match;

  while ((match = boldRegex.exec(text)) !== null) {
    const plain = text.substring(lastIndex, match.index);
    if (plain) {
      parts.push(plain);
    }
    parts.push(<strong key={`bold-${match.index}`} className="font-semibold text-foreground">{match[1]}</strong>);
    lastIndex = boldRegex.lastIndex;
  }

  const remaining = text.substring(lastIndex);
  if (remaining) {
    parts.push(remaining);
  }

  return parts;
}

function parseInlineElements(text: string): ReactNode {
  const linkRegex = /\[([^\]]+)\]\(([^)]+)\)/g;
  const parts: ReactNode[] = [];
  let lastIndex = 0;
  let match;

  while ((match = linkRegex.exec(text)) !== null) {
    const plainText = text.substring(lastIndex, match.index);
    if (plainText) {
      parts.push(...parseBoldText(plainText));
    }
    const label = match[1];
    const url = match[2];
    parts.push(
      <a
        key={`link-${match.index}`}
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className="text-primary hover:underline font-semibold"
      >
        {label}
      </a>
    );
    lastIndex = linkRegex.lastIndex;
  }

  const remaining = text.substring(lastIndex);
  if (remaining) {
    parts.push(...parseBoldText(remaining));
  }

  return parts;
}

const PaymentPage = () => {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const location = useLocation() as {
    state?: { bookingId?: string; bookingIds?: string[] };
    search?: string;
  };
  const searchParams = new URLSearchParams(location.search);
  const rawIdsFromSearch = searchParams
    .get("bookingIds")
    ?.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const singleBookingId = location.state?.bookingId || searchParams.get("bookingId");
  const bookingIds =
    location.state?.bookingIds && location.state.bookingIds.length > 0
      ? location.state.bookingIds
      : rawIdsFromSearch && rawIdsFromSearch.length > 0
        ? rawIdsFromSearch
        : singleBookingId
          ? [singleBookingId]
          : [];
  const primaryBookingId = bookingIds[0];
  const settings = useSettings();
  const { user } = useAuth();

  const [clientSecret, setClientSecret] = useState<string | null>(null);
  const [amount, setAmount] = useState("0.00");
  const [initing, setIniting] = useState(false);
  const initingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [paymentChoice, setPaymentChoice] = useState<"credit" | "card" | null>(null);

  const { data: bookings = [] } = useQuery<BookingResponse[]>({
    queryKey: ["bookings-checkout", ...bookingIds],
    queryFn: async () => {
      const results = await Promise.all(
        bookingIds.map(async (id) => {
          const { data } = await api.get<BookingResponse>(`/bookings/${id}`);
          return data;
        }),
      );
      return results;
    },
    enabled: bookingIds.length > 0,
  });

  const { data: creditPreview } = useQuery<BookingCheckoutPreviewResponse>({
    queryKey: ["vouchers", "checkout-preview", ...bookingIds],
    queryFn: async () => {
      const addonIdsByVehicle: Record<string, string[]> = {};
      for (const b of bookings) {
        addonIdsByVehicle[b.vehicleId] = (b.addons ?? []).map((a) => a.addonId);
      }
      const { data } = await api.post<BookingCheckoutPreviewResponse>(
        "/vouchers/checkout-preview",
        {
          vehicleIds: bookings.map((b) => b.vehicleId),
          addonIdsByVehicle,
          bookingTime: bookings[0].bookingTime,
        },
      );
      return data;
    },
    enabled: bookings.length > 0,
  });

  if (!primaryBookingId) return <Navigate to="/book" replace />;

  const booking = bookings[0];
  const resolvedChoice: "credit" | "card" =
    paymentChoice ?? (creditPreview?.hasValidCredits ? "credit" : "card");
  const usingCredits = resolvedChoice === "credit" && !!creditPreview?.hasValidCredits;

  const startPayment = async () => {
    if (!agreed || initingRef.current) {
      if (!agreed) {
        setError("Please confirm your agreement to the terms before continuing.");
      }
      return;
    }
    initingRef.current = true;
    setIniting(true);
    setError(null);
    try {
      if (usingCredits && creditPreview && creditPreview.totalCardIfCredit === 0) {
        await api.post("/bookings/confirm-with-credits", { bookingIds });
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["vouchers"] }),
          queryClient.invalidateQueries({ queryKey: ["bookings"] }),
        ]);
        toast({
          title: "Booking Confirmed with NEXA Care Credit!",
          description: `${creditPreview.creditsRequired} credit${creditPreview.creditsRequired === 1 ? "" : "s"} reserved for your wash.`,
        });
        navigate("/bookings", { replace: true });
        return;
      }

      const { data } = await api.post<{ clientSecret?: string; amount: string }>("/payments/intent", {
        bookingId: primaryBookingId,
        bookingIds,
        useCredits: usingCredits,
      });

      if (!data.clientSecret) {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["vouchers"] }),
          queryClient.invalidateQueries({ queryKey: ["bookings"] }),
        ]);
        navigate("/bookings", { replace: true });
        return;
      }

      setClientSecret(data.clientSecret);
      setAmount(data.amount);
    } catch (err) {
      setError(describeError(err));
    } finally {
      initingRef.current = false;
      setIniting(false);
    }
  };

  // Price breakdown calculations
  const cardOnlyTotalVal = creditPreview
    ? creditPreview.totalCardIfCardOnly
    : bookings.reduce((sum, b) => sum + parseFloat(b.price || "0.00"), 0);
  const addonsTotal = bookings.reduce(
    (sum, b) => sum + (b.addons?.reduce((aSum, a) => aSum + parseFloat(a.price), 0) ?? 0),
    0,
  );
  const tierUpgradeTotal = creditPreview
    ? creditPreview.vehicles.reduce((s, v) => s + v.tierDifferenceAmount, 0)
    : 0;
  const bookingFee = usingCredits
    ? 0
    : (creditPreview?.bookingFeeIfCardOnly ?? parseFloat(settings.bookingFee || "0"));
  const baseServicePrice = Math.max(0, cardOnlyTotalVal - addonsTotal - (creditPreview?.bookingFeeIfCardOnly ?? 0));
  const totalPayableNow = usingCredits
    ? (creditPreview?.totalCardIfCredit ?? 0)
    : cardOnlyTotalVal;

  const blockedReason = creditPreview?.vehicles.find((v) => v.creditReasonBlocked)?.creditReasonBlocked;

  // Dynamic Terms & Conditions parsing
  const lines = (settings.termsAndConditions || "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  let parsedTitle = "Before you confirm your booking, please confirm:";
  const listItems: string[] = [];

  lines.forEach((line) => {
    const match = line.match(/^[-*+]\s+(.*)$/) || line.match(/^\d+\.\s+(.*)$/);
    if (match) {
      listItems.push(match[1]);
    } else if (line.startsWith("#")) {
      parsedTitle = line.replace(/^#+\s+/, "");
    } else if (listItems.length === 0) {
      parsedTitle = line;
    }
  });

  const hasListItems = listItems.length > 0;

  return (
    <div className="px-4 pt-12 pb-28 space-y-6 max-w-2xl mx-auto">
      <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>
        <h1 className="font-heading text-2xl font-bold">Checkout & Review</h1>
        <p className="text-sm text-muted-foreground mt-1">Review details and confirm your booking</p>
      </motion.div>

      {/* NEXA CARE CREDITS SELECTOR — hidden if customer has 0 valid credits and none expired/blocked */}
      {creditPreview && creditPreview.hasValidCredits && (
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.05 }}
          className="glass-card p-5 space-y-3 border border-primary/30 bg-primary/5"
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Ticket className="h-4 w-4 text-primary" />
              <h2 className="font-heading font-semibold text-sm">
                Payment Method ({creditPreview.totalAvailableCredits} Credit{creditPreview.totalAvailableCredits === 1 ? "" : "s"} Available)
              </h2>
            </div>
            {creditPreview.earliestExpiry && (
              <span className="text-[11px] text-muted-foreground">
                Expires {formatExpiry(creditPreview.earliestExpiry)}
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => setPaymentChoice("credit")}
              className={`p-3 rounded-xl border text-left transition-all ${
                resolvedChoice === "credit"
                  ? "border-primary bg-primary/15 ring-1 ring-primary/30"
                  : "border-border bg-secondary/50 hover:border-primary/40"
              }`}
            >
              <p className="text-xs font-bold text-primary">
                Use {creditPreview.creditsRequired} NEXA Care Credit{creditPreview.creditsRequired === 1 ? "" : "s"}
              </p>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                {creditPreview.totalCardIfCredit === 0
                  ? "Covers basic wash — £0.00 card charge"
                  : `Basic wash covered + £${creditPreview.totalCardIfCredit.toFixed(2)} by card`}
              </p>
            </button>

            <button
              type="button"
              onClick={() => setPaymentChoice("card")}
              className={`p-3 rounded-xl border text-left transition-all ${
                resolvedChoice === "card"
                  ? "border-primary bg-primary/15 ring-1 ring-primary/30"
                  : "border-border bg-secondary/50 hover:border-primary/40"
              }`}
            >
              <p className="text-xs font-bold">Pay by Card</p>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                Standard rate £{cardOnlyTotalVal.toFixed(2)} (keep your credits)
              </p>
            </button>
          </div>
        </motion.div>
      )}

      {creditPreview && creditPreview.requiresCustomInvoice && (
        <div className="p-4 rounded-xl border border-amber-500/30 bg-amber-500/10 text-xs space-y-2.5">
          <div className="flex items-start gap-2 text-amber-300">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">Custom Invoice Required (Larger Vehicle Tier)</p>
              <p className="text-muted-foreground mt-0.5">
                Vehicles larger than standard tiers cannot use voucher credits and require a custom invoice from our team.
              </p>
            </div>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={async () => {
              try {
                await api.post("/corporate-fleet", {
                  companyName: user?.displayName || "Individual / Custom Vehicle",
                  fleetSize: bookings.length || 1,
                  contactPerson: user?.displayName || "Customer",
                  businessEmail: user?.email || "customer@nexaautocare.co.uk",
                  businessPhone: user?.phoneNumber || booking?.servicePhone || "+447700900000",
                });
                toast({
                  title: "Custom Invoice Request Sent",
                  description: "Our team will prepare a custom invoice and contact you shortly.",
                });
                navigate("/bookings", { replace: true });
              } catch (err) {
                setError(describeError(err));
              }
            }}
          >
            Request Custom Invoice
          </Button>
        </div>
      )}

      {creditPreview && !creditPreview.requiresCustomInvoice && !creditPreview.hasValidCredits && creditPreview.totalAvailableCredits > 0 && blockedReason && (
        <div className="p-3.5 rounded-xl border border-amber-500/30 bg-amber-500/10 text-xs text-amber-300 flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">Credits cannot be applied to this booking</p>
            <p className="text-muted-foreground mt-0.5">{blockedReason}</p>
          </div>
        </div>
      )}

      {/* SUMMARY CARD */}
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.1 }}
        className="glass-card p-5 space-y-4 border border-border/80"
      >
        <h2 className="font-heading font-semibold text-sm uppercase tracking-widest text-muted-foreground">
          Booking Summary
        </h2>

        {/* DETAILS */}
        <div className="space-y-2 text-xs divide-y divide-border/40">
          <div className="flex justify-between py-2 first:pt-0 gap-4">
            <span className="text-muted-foreground shrink-0">
              Vehicle{bookings.length > 1 ? `s (${bookings.length})` : " Details"}
            </span>
            <div className="text-right space-y-1">
              {bookings.length > 0 ? (
                bookings.map((b) => (
                  <p key={b.bookingId} className="font-semibold">
                    {b.vehicleSummary}
                  </p>
                ))
              ) : (
                <span className="font-semibold">—</span>
              )}
            </div>
          </div>
          <div className="flex justify-between py-2">
            <span className="text-muted-foreground">When</span>
            <span className="font-semibold">{formatWhen(booking?.bookingTime)}</span>
          </div>
          <div className="flex justify-between py-2">
            <span className="text-muted-foreground">Location</span>
            <span className="font-semibold text-right max-w-[60%] truncate">{booking?.serviceAddress ?? "—"}</span>
          </div>
        </div>

        {/* PRICING BREAKDOWN */}
        <div className="border-t border-border/50 pt-4 space-y-2.5 text-xs">
          <div className="flex justify-between text-muted-foreground">
            <span>
              {settings.serviceLabelFor()} (Tier Base
              {bookings.length > 1 ? ` × ${bookings.length} vehicles` : ""})
            </span>
            {usingCredits ? (
              <span className="text-primary font-semibold">
                Covered by {creditPreview?.creditsRequired} Credit{(creditPreview?.creditsRequired ?? 0) === 1 ? "" : "s"}
              </span>
            ) : (
              <span>£{baseServicePrice.toFixed(2)}</span>
            )}
          </div>

          {usingCredits && tierUpgradeTotal > 0 && (
            <div className="flex justify-between text-muted-foreground">
              <span>Larger Vehicle Tier Upgrade</span>
              <span>£{tierUpgradeTotal.toFixed(2)}</span>
            </div>
          )}

          {bookings.some((b) => b.addons && b.addons.length > 0) && (
            <div className="space-y-1.5 pl-3 border-l border-primary/20">
              {bookings.map((b) =>
                (b.addons ?? []).map((a) => (
                  <div
                    key={`${b.bookingId}-${a.addonId}`}
                    className="flex justify-between text-muted-foreground text-[11px]"
                  >
                    <span>
                      + {a.name}
                      {bookings.length > 1 ? ` (${b.vehicleSummary})` : ""}
                      {usingCredits ? " (Card)" : ""}
                    </span>
                    <span>£{parseFloat(a.price).toFixed(2)}</span>
                  </div>
                )),
              )}
            </div>
          )}

          <div className="flex justify-between text-muted-foreground">
            <span className="flex items-center gap-1">
              <span>Booking Fee</span>
              <span className="text-[10px] bg-primary/10 text-primary px-1.5 py-0.5 rounded font-bold">
                {usingCredits ? "Waived" : "Secure"}
              </span>
            </span>
            <span>£{bookingFee.toFixed(2)}</span>
          </div>

          <div className="border-t border-border pt-3.5 flex justify-between items-center text-sm font-semibold">
            <span>{usingCredits && totalPayableNow === 0 ? "Card Charge" : "Total Payable by Card"}</span>
            <span className="font-heading text-2xl font-bold text-primary">£{totalPayableNow.toFixed(2)}</span>
          </div>
        </div>
      </motion.div>

      {/* LEGAL CONSENT SUMMARY BLOCK */}
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.15 }}
        className="glass-card p-5 space-y-4 border border-border bg-nexa-bg-deep/40"
      >
        <h3 className="font-heading font-semibold text-sm text-primary flex items-center gap-2">
          <FileText className="w-4 h-4" />
          <span>{parsedTitle}</span>
        </h3>

        {hasListItems ? (
          <ul className="space-y-3">
            {listItems.map((item, idx) => (
              <li key={idx} className="text-xs text-muted-foreground flex items-start gap-2 leading-relaxed">
                <span className="h-1.5 w-1.5 rounded-full bg-primary mt-1.5 shrink-0" />
                <span>{parseInlineElements(item)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <div className="text-xs text-muted-foreground leading-relaxed whitespace-pre-wrap max-h-60 overflow-y-auto pr-2">
            {settings.termsAndConditions || "No terms and conditions configured."}
          </div>
        )}

        {/* AGREEMENT CHECKBOX */}
        <label className="flex items-start gap-3 p-3 rounded-xl border border-primary/20 bg-primary/5 cursor-pointer mt-4 select-none group transition-all duration-300">
          <input
            type="checkbox"
            checked={agreed}
            onChange={(e) => setAgreed(e.target.checked)}
            className="mt-1 h-4.5 w-4.5 rounded border-border text-primary focus:ring-0 focus:ring-offset-0 cursor-pointer"
          />
          <span className="text-xs text-muted-foreground font-medium group-hover:text-foreground transition-colors leading-relaxed">
            By checking this box, you confirm that you have read, understood and agree to all of the terms listed above.
          </span>
        </label>
      </motion.div>

      {totalPayableNow > 0 && (
        <>
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.2 }}
            className="glass-card p-4 flex items-center gap-3 border border-border/80"
          >
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-secondary shrink-0">
              <CreditCard className="h-5 w-5 text-muted-foreground" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium">Pay securely with card</p>
              <p className="text-xs text-muted-foreground">Processed and encrypted by Stripe</p>
            </div>
          </motion.div>

          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.25 }}
            className="flex items-center gap-2 text-xs text-muted-foreground pl-1"
          >
            <Shield className="h-3.5 w-3.5" />
            <span>Secured SSL payment gateway.</span>
          </motion.div>
        </>
      )}

      {error && (
        <div className="p-3 rounded-lg border border-destructive/20 bg-destructive/5 text-xs text-destructive flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* ACTION TRIGGERS */}
      <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.3 }}>
        <Button
          variant="hero"
          className="w-full h-12 gap-2 text-sm font-bold uppercase tracking-wider"
          onClick={startPayment}
          disabled={initing || !agreed}
        >
          <Check className="h-4 w-4" />
          {initing
            ? "Preparing Checkout…"
            : usingCredits && totalPayableNow === 0
              ? `Confirm with ${creditPreview?.creditsRequired ?? 1} Credit`
              : usingCredits
                ? `Use Credit & Pay £${totalPayableNow.toFixed(2)}`
                : `Confirm & Pay £${totalPayableNow.toFixed(2)}`}
        </Button>
      </motion.div>

      {clientSecret && (
        <PaymentModal
          clientSecret={clientSecret}
          amount={amount}
          onSuccess={async () => {
            setClientSecret(null);
            await queryClient.invalidateQueries({ queryKey: ["vouchers"] });
            navigate("/bookings");
          }}
          onCancel={() => setClientSecret(null)}
        />
      )}
    </div>
  );
};

export default PaymentPage;
