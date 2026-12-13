import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useSettings } from "../contexts/SettingsContext";
import { isValidPhoneNumber, type CreateCorporateFleetEnquiryDto, type CreateVehicleDto } from "@nexa/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { motion, AnimatePresence } from "framer-motion";
import { Car, Plus, X, Truck, Send, Trash2, Droplets, Gift, Check, AlertTriangle } from "lucide-react";
import { VOUCHER_MAX_VEHICLES_PER_ACCOUNT } from "@nexa/shared";
import VehicleCategorySelector, {
  type VehicleCategoryId,
  buildCategories,
} from "@/components/VehicleCategorySelector";
import CorporateFleetFields, { type CorporateFleetData } from "@/components/CorporateFleetFields";
import GiftRecipientFields, { type GiftRecipientData } from "@/components/GiftRecipientFields";
import { useToast } from "@/hooks/use-toast";
import { useVehicles } from "../hooks/useVehicles";
import { api } from "../lib/api-client";
import { trackCorporateEnquirySubmitted, trackVehicleAdded } from "../lib/analytics";
import { describeError } from "../lib/errors";



const emptyCorporateData: CorporateFleetData = {
  companyName: "",
  fleetSize: "1",
  contactPerson: "",
  businessEmail: "",
  businessPhone: "",
};

const emptyGiftData: GiftRecipientData = {
  fullName: "",
  email: "",
  telephone: "",
  address: "",
};

const GaragePage = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { vehicles, isLoading, refetch } = useVehicles();
  const { toast } = useToast();
  const { vehicleCategories, priceFor, labelFor, descriptionFor, numericPriceFor } = useSettings();

  const [showForm, setShowForm] = useState(false);
  const [isGiftMode, setIsGiftMode] = useState(false);
  const [plate, setPlate] = useState("");
  const [make, setMake] = useState("");
  const [model, setModel] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<VehicleCategoryId | null>(null);
  const [corporateData, setCorporateData] = useState<CorporateFleetData>(emptyCorporateData);
  const [giftData, setGiftData] = useState<GiftRecipientData>(emptyGiftData);
  const [submitting, setSubmitting] = useState(false);
  const [selectedVehicleIds, setSelectedVehicleIds] = useState<string[]>([]);

  const toggleVehicleSelection = (vehicleId: string) => {
    setSelectedVehicleIds((prev) =>
      prev.includes(vehicleId) ? prev.filter((id) => id !== vehicleId) : [...prev, vehicleId],
    );
  };

  useEffect(() => {
    if ((location.state as { giftMode?: boolean } | null)?.giftMode) {
      // Defer to avoid synchronous setState in effect body
      Promise.resolve().then(() => {
        setIsGiftMode(true);
        setShowForm(true);
      });
      navigate(location.pathname, { replace: true, state: {} });
    }
  }, [location.state, location.pathname, navigate]);

  const isCorporate = selectedCategory === "corporate_fleet";
  const maxVehiclesReached = vehicles.length >= VOUCHER_MAX_VEHICLES_PER_ACCOUNT;
  const allCategories = buildCategories(vehicleCategories, labelFor, descriptionFor, priceFor, numericPriceFor);
  const categoryMeta = selectedCategory
    ? allCategories.find((c) => c.id === selectedCategory)!
    : null;

  const resetForm = () => {
    setPlate("");
    setMake("");
    setModel("");
    setSelectedCategory(null);
    setCorporateData(emptyCorporateData);
    setGiftData(emptyGiftData);
    setIsGiftMode(false);
    setShowForm(false);
  };

  const canSubmit = () => {
    if (!selectedCategory || submitting) return false;
    if (isCorporate) {
      return !!(
        corporateData.companyName &&
        corporateData.contactPerson &&
        corporateData.businessEmail &&
        isValidPhoneNumber(corporateData.businessPhone)
      );
    }
    if (maxVehiclesReached && !isGiftMode) {
      return false;
    }
    const vehicleValid = !!(plate && make && model);
    if (isGiftMode) {
      return (
        vehicleValid &&
        !!(
          giftData.fullName &&
          giftData.email &&
          isValidPhoneNumber(giftData.telephone) &&
          giftData.address
        )
      );
    }
    return vehicleValid;
  };

  const handleAdd = async () => {
    if (!canSubmit() || !categoryMeta) return;

    // TODO(api): gift bookings have no backend yet — mock confirmation only.
    if (isGiftMode) {
      toast({
        title: "Gift wash sent 🎁",
        description: `A wash gift for the ${make} ${model} has been sent to ${giftData.fullName}.`,
      });
      resetForm();
      return;
    }

    setSubmitting(true);
    try {
      if (isCorporate) {
        const dto: CreateCorporateFleetEnquiryDto = {
          companyName: corporateData.companyName,
          fleetSize: Number(corporateData.fleetSize) || 1,
          contactPerson: corporateData.contactPerson,
          businessEmail: corporateData.businessEmail,
          businessPhone: corporateData.businessPhone,
        };
        await api.post("/corporate-fleet", dto);
        trackCorporateEnquirySubmitted(dto.fleetSize, "garage");
        toast({
          title: "Fleet request submitted",
          description: "Our team will follow up with pricing and invoicing details.",
        });
      } else {
        const dto: CreateVehicleDto = {
          registrationNumber: plate,
          make,
          model,
          vehicleType: selectedCategory as string,
        };
        await api.post("/vehicles", dto);
        trackVehicleAdded(selectedCategory as string);
        await refetch();
        toast({
          title: "Vehicle added",
          description: `${make} ${model} has been added to your garage.`,
        });
      }
      resetForm();
    } catch (err) {
      toast({ title: "Something went wrong", description: describeError(err) });
    } finally {
      setSubmitting(false);
    }
  };

  const handleRemove = async (id: string, name: string) => {
    try {
      await api.delete(`/vehicles/${id}`);
      await refetch();
      toast({ title: "Vehicle removed", description: `${name} has been removed from your garage.` });
    } catch (err) {
      toast({ title: "Could not remove vehicle", description: describeError(err) });
    }
  };

  const inputClass = "h-11 bg-secondary border-border text-foreground placeholder:text-muted-foreground";

  return (
    <div className="px-4 pt-12 pb-6 space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="font-heading text-2xl font-bold">My Garage</h1>
          <p className="text-xs text-muted-foreground">
            {vehicles.length} of {VOUCHER_MAX_VEHICLES_PER_ACCOUNT} vehicles registered
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="outline"
            className="gap-1"
            onClick={() => {
              setIsGiftMode(true);
              setShowForm(true);
            }}
          >
            <Gift className="h-4 w-4" />
            Gift
          </Button>
          <Button size="sm" onClick={() => (showForm ? resetForm() : setShowForm(true))} className="gap-1">
            {showForm ? <X className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
            {showForm ? "Cancel" : "Add"}
          </Button>
        </div>
      </div>

      <AnimatePresence>
        {showForm && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            className="space-y-4 overflow-hidden"
          >
            <VehicleCategorySelector selected={selectedCategory} onSelect={setSelectedCategory} />

            <AnimatePresence>
              {selectedCategory && !isCorporate && maxVehiclesReached && !isGiftMode && (
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs space-y-2">
                  <div className="flex items-center gap-2 font-semibold text-amber-300">
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    <span>Maximum {VOUCHER_MAX_VEHICLES_PER_ACCOUNT} vehicles per account</span>
                  </div>
                  <p className="text-muted-foreground leading-relaxed">
                    Accounts can register up to {VOUCHER_MAX_VEHICLES_PER_ACCOUNT} vehicles. Need cover for more vehicles? Switch to Corporate Fleet above for a standard-rate care plan.
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setSelectedCategory("corporate_fleet")}
                  >
                    Switch to Fleet Enquiry
                  </Button>
                </div>
              )}
              {selectedCategory && !isCorporate && (!maxVehiclesReached || isGiftMode) && (
                <motion.div
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: "auto" }}
                  exit={{ opacity: 0, height: 0 }}
                  className="overflow-hidden"
                >
                  <div className="glass-card p-4 space-y-3">
                    <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Vehicle Details</p>
                    <Input
                      placeholder="Registration (e.g. AB23 XYZ)"
                      value={plate}
                      onChange={(e) => setPlate(e.target.value.toUpperCase())}
                      className={inputClass}
                    />
                    <div className="grid grid-cols-2 gap-3">
                      <Input
                        placeholder="Make"
                        value={make}
                        onChange={(e) => setMake(e.target.value)}
                        className={inputClass}
                      />
                      <Input
                        placeholder="Model"
                        value={model}
                        onChange={(e) => setModel(e.target.value)}
                        className={inputClass}
                      />
                    </div>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            <AnimatePresence>
              {isCorporate && <CorporateFleetFields data={corporateData} onChange={setCorporateData} />}
            </AnimatePresence>

            {selectedCategory && !isCorporate && (
              <GiftRecipientFields data={giftData} onChange={setGiftData} disabled={!isGiftMode} />
            )}

            <Button
              variant="hero"
              className="w-full h-12 gap-2"
              onClick={handleAdd}
              disabled={!canSubmit()}
            >
              {isCorporate ? (
                <>
                  <Send className="h-4 w-4" />
                  Submit Fleet Request
                </>
              ) : isGiftMode ? (
                <>
                  <Gift className="h-4 w-4" />
                  Send Gift Wash
                </>
              ) : (
                <>
                  <Plus className="h-4 w-4" />
                  Add Vehicle{categoryMeta ? ` · ${categoryMeta.priceLabel}` : ""}
                </>
              )}
            </Button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Vehicle list */}
      {vehicles.length > 1 && (
        <div className="flex items-center justify-between px-1">
          <p className="text-xs text-muted-foreground">
            Select multiple vehicles to book and pay in one checkout
          </p>
          <button
            type="button"
            onClick={() =>
              setSelectedVehicleIds(
                selectedVehicleIds.length === vehicles.length
                  ? []
                  : vehicles.map((v) => v.vehicleId),
              )
            }
            className="text-xs font-semibold text-primary hover:underline"
          >
            {selectedVehicleIds.length === vehicles.length ? "Clear Selection" : "Select All"}
          </button>
        </div>
      )}

      {selectedVehicleIds.length > 0 && (
        <motion.div
          initial={{ opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          className="glass-card p-3.5 border-primary bg-primary/10 flex items-center justify-between gap-3"
        >
          <div>
            <p className="text-sm font-heading font-semibold text-foreground">
              {selectedVehicleIds.length} vehicle{selectedVehicleIds.length > 1 ? "s" : ""} selected
            </p>
            <p className="text-xs text-muted-foreground">
              Base total: £
              {selectedVehicleIds
                .reduce((sum, id) => {
                  const v = vehicles.find((veh) => veh.vehicleId === id);
                  return sum + (v ? Number(priceFor(v.vehicleType)) : 0);
                }, 0)
                .toFixed(2)}{" "}
              · Single checkout
            </p>
          </div>
          <Button
            variant="hero"
            size="sm"
            className="gap-1.5 shrink-0"
            onClick={() => navigate(`/book?vehicleIds=${selectedVehicleIds.join(",")}`)}
          >
            <Droplets className="h-3.5 w-3.5" />
            Book Selected ({selectedVehicleIds.length})
          </Button>
        </motion.div>
      )}

      <div className="space-y-3">
        {isLoading ? (
          <div className="glass-card p-4 text-sm text-muted-foreground">Loading your vehicles…</div>
        ) : vehicles.length === 0 ? (
          <div className="glass-card p-6 text-center text-sm text-muted-foreground">
            No vehicles yet — add your first to book a wash.
          </div>
        ) : (
          vehicles.map((v, i) => {
            const isSelected = selectedVehicleIds.includes(v.vehicleId);
            return (
              <motion.div
                key={v.vehicleId}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: i * 0.05 }}
                className={`glass-card p-4 space-y-3 transition-all ${
                  isSelected ? "border-primary bg-primary/5 ring-1 ring-primary/30" : ""
                }`}
              >
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    aria-label={`Select ${v.make} ${v.model}`}
                    onClick={() => toggleVehicleSelection(v.vehicleId)}
                    className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border transition-colors ${
                      isSelected
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border bg-secondary hover:border-primary/50"
                    }`}
                  >
                    {isSelected && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
                  </button>
                  <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-secondary">
                    <span className="text-muted-foreground">
                      {v.vehicleType?.toLowerCase().includes("van") ? (
                        <Truck className="h-5 w-5" />
                      ) : (
                        <Car className="h-5 w-5" />
                      )}
                    </span>
                  </div>
                  <div
                    className="flex-1 min-w-0 cursor-pointer"
                    onClick={() => toggleVehicleSelection(v.vehicleId)}
                  >
                    <p className="font-heading font-semibold">
                      {v.make} {v.model}
                    </p>
                    <p className="text-xs text-muted-foreground truncate">
                      {v.registrationNumber} · {labelFor(v.vehicleType)}
                    </p>
                  </div>
                  <span className="rounded-full px-2.5 py-1 text-[10px] font-medium bg-secondary text-muted-foreground">
                    £{priceFor(v.vehicleType)}
                  </span>
                </div>

                <div className="flex gap-2">
                  <Button
                    variant="hero"
                    size="sm"
                    className="flex-1 gap-1.5"
                    onClick={() =>
                      navigate(
                        selectedVehicleIds.length > 1 && isSelected
                          ? `/book?vehicleIds=${selectedVehicleIds.join(",")}`
                          : `/book?vehicleId=${v.vehicleId}`,
                      )
                    }
                  >
                    <Droplets className="h-3.5 w-3.5" />
                    {selectedVehicleIds.length > 1 && isSelected
                      ? `Book ${selectedVehicleIds.length} Selected Vehicles`
                      : "Book a Wash"}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="gap-1 text-destructive hover:text-destructive hover:bg-destructive/10 px-2"
                    onClick={() => handleRemove(v.vehicleId, `${v.make} ${v.model}`)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </motion.div>
            );
          })
        )}
      </div>
    </div>
  );
};

export default GaragePage;
