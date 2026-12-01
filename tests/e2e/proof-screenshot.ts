import type { Page, TestInfo } from '@playwright/test';

export const PROOF_SCREENSHOT_PREFIX = 'proof:';

export async function captureProofScreenshot(
  page: Page,
  testInfo: TestInfo,
  label: string,
  options?: { fullPage?: boolean },
): Promise<string | null> {
  if (process.env.GYMTRACK_E2E_EVIDENCE !== 'record') return null;
  const trimmed = label.trim();
  if (!trimmed) throw new Error('Proof screenshot label must be non-empty.');
  const safe = trimmed.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'checkpoint';
  const path = testInfo.outputPath(`proof-${safe}.png`);
  await page.screenshot({ path, fullPage: options?.fullPage ?? true });
  await testInfo.attach(`${PROOF_SCREENSHOT_PREFIX}${trimmed}`, { path, contentType: 'image/png' });
  return path;
}
