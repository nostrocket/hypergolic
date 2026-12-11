export const CVM_DIRECT_PROFILE = 'free-foreground-v1';
export const CVM_DIRECTORY_PROFILE = 'directory-free-v2';
export type CvmProfile = typeof CVM_DIRECT_PROFILE | typeof CVM_DIRECTORY_PROFILE;

export function isCvmProfile(value: unknown): value is CvmProfile {
  return value === CVM_DIRECT_PROFILE || value === CVM_DIRECTORY_PROFILE;
}
