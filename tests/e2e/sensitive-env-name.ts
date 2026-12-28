export function isSensitiveEnvName(name: string): boolean {
  return (
    name.includes("PASSWORD") ||
    name.includes("TOKEN") ||
    name.includes("SECRET") ||
    /^[\s\S]*E2E_[^\n\r\u2028\u2029]*_EMAIL$/.test(name)
  );
}
