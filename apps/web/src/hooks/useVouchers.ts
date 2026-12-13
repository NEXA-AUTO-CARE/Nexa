import { useQuery } from '@tanstack/react-query';
import type { CustomerCreditSummaryResponse } from '@nexa/shared';
import { useAuth } from '../contexts/AuthContext';
import { api } from '../lib/api-client';

export function useMyCredits() {
  const { user } = useAuth();
  const query = useQuery<CustomerCreditSummaryResponse>({
    queryKey: ['vouchers', 'my-credits', user?.userId],
    queryFn: async () => {
      const { data } = await api.get<CustomerCreditSummaryResponse>(
        '/vouchers/my-credits',
      );
      return data;
    },
    enabled: !!user,
    staleTime: 30_000,
  });

  return {
    creditSummary: query.data,
    totalAvailableCredits: query.data?.totalAvailableCredits ?? 0,
    earliestExpiry: query.data?.earliestExpiry ?? null,
    vehicleEligibility: query.data?.vehicleEligibility ?? [],
    isLoading: query.isLoading,
    refetch: query.refetch,
  };
}
