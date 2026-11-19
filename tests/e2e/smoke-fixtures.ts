import { test as baseTest, expect } from "@playwright/test";
import { test as isolatedTest } from "./member-permissions/journey-fixtures";

export const test: typeof baseTest = process.env.E2E_ENVIRONMENT === "isolated"
  ? isolatedTest
  : baseTest;

export { expect };
