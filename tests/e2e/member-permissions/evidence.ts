import type { BrowserContextOptions } from '@playwright/test';
import { test } from '@playwright/test';
import { LOCAL_WEB_URL } from './local-harness.ts';

export function identityContextOptions(): BrowserContextOptions {
  return {
    baseURL: LOCAL_WEB_URL,
    ...(process.env.GYMTRACK_E2E_EVIDENCE === 'record' ? {
      recordVideo: { dir: test.info().outputPath('identity-videos') },
    } : {}),
  };
}
