
export interface VehicleResponse {
  vehicleId: string;
  registrationNumber: string;
  make: string;
  model: string;
  vehicleType: string;
  colour: string | null;
  lastCreditWashAt?: string | null;
  createdAt: string;
}
