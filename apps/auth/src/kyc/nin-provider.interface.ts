export const NIN_PROVIDER = Symbol('NIN_PROVIDER');
// Sign-up's NIN check. Unlike NIN_PROVIDER (Tier 3), KYC_PROVIDER=passthrough
// stubs it, so the provider's test NINs can be used on staging.
export const SIGNUP_NIN_PROVIDER = Symbol('SIGNUP_NIN_PROVIDER');

export interface NinApplicant {
  firstName: string;
  lastName: string;
  // Optional cross-check hint — Tier 1 signup already captured this via
  // BVN verification, so it's available for most Tier 3 applicants.
  dob?: string | null;
}

export interface NinVerificationResult {
  matched: boolean;
  firstName: string;
  lastName: string;
  phone: string | null;
  dob: string | null;
  gender: string | null;
}

export interface NinProvider {
  verify(nin: string, applicant: NinApplicant): Promise<NinVerificationResult>;
}
