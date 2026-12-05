export type KycLevel =
  | 'KYC_LEVEL_NONE'
  | 'KYC_LEVEL_ONE'
  | 'KYC_LEVEL_TWO'
  | 'KYC_LEVEL_THREE'
  | 'KYC_LEVEL_FOUR'
  | 'KYC_LEVEL_FIVE';

const KYC_RANK: Record<string, number> = {
  KYC_LEVEL_NONE: 0,
  KYC_LEVEL_ONE: 1,
  KYC_LEVEL_TWO: 2,
  KYC_LEVEL_THREE: 3,
  KYC_LEVEL_FOUR: 4,
  KYC_LEVEL_FIVE: 5,
};

export interface MeIdEligibilityPolicy {
  requiredStatus: string; // default: 'DID_STATUS_ACTIVE'
  minKycLevel: KycLevel; // default: 'KYC_LEVEL_ONE'
}

export const DEFAULT_MEID_POLICY: MeIdEligibilityPolicy = {
  requiredStatus: 'DID_STATUS_ACTIVE',
  minKycLevel: 'KYC_LEVEL_ONE',
};

export function meetsKycPolicy(
  actualStatus: string | undefined,
  actualKycLevel: string | undefined,
  policy: MeIdEligibilityPolicy = DEFAULT_MEID_POLICY
): { eligible: boolean; reason?: 'INACTIVE' | 'INSUFFICIENT_KYC' } {
  if (actualStatus !== policy.requiredStatus) {
    return { eligible: false, reason: 'INACTIVE' };
  }
  const actualRank = KYC_RANK[actualKycLevel ?? 'KYC_LEVEL_NONE'] ?? 0;
  const requiredRank = KYC_RANK[policy.minKycLevel] ?? 1;
  if (actualRank < requiredRank) {
    return { eligible: false, reason: 'INSUFFICIENT_KYC' };
  }
  return { eligible: true };
}
