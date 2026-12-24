import {CAPABILITY_PROFILES} from '../runtime/capability-definition.ts';

export const [CVM_DIRECT_PROFILE, CVM_DIRECTORY_PROFILE] = CAPABILITY_PROFILES.cvmProfile.values;
export type CvmProfile = typeof CVM_DIRECT_PROFILE | typeof CVM_DIRECTORY_PROFILE;

export function isCvmProfile(value: unknown): value is CvmProfile {
  return value === CVM_DIRECT_PROFILE || value === CVM_DIRECTORY_PROFILE;
}
