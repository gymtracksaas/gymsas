export function isSensitiveEnvName(name: string): boolean {
  return /^(?:.*(?:PASSWORD|TOKEN|SECRET).*|.*E2E_.*_EMAIL)$/.test(name);
}
