type AttemptStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const ATTEMPT_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function storageKey(scope: string): string {
  return `gymtrack-register-attempt:${scope}`;
}

export function readRegistrationAttempt(storage: AttemptStorage, scope: string): string | null | undefined {
  try {
    const key = storage.getItem(storageKey(scope));
    return key === null || ATTEMPT_KEY.test(key) ? key : undefined;
  } catch {
    return undefined;
  }
}

export function saveRegistrationAttempt(storage: AttemptStorage, scope: string, key: string): boolean {
  if (!ATTEMPT_KEY.test(key)) return false;
  try {
    const existing = readRegistrationAttempt(storage, scope);
    if (existing === undefined || (existing !== null && existing !== key)) return false;
    if (existing === null) storage.setItem(storageKey(scope), key);
    return readRegistrationAttempt(storage, scope) === key;
  } catch {
    return false;
  }
}

export function acknowledgeRegistrationAttempt(storage: AttemptStorage, scope: string, key: string): boolean {
  try {
    if (readRegistrationAttempt(storage, scope) !== key) return false;
    storage.removeItem(storageKey(scope));
    return readRegistrationAttempt(storage, scope) === null;
  } catch {
    return false;
  }
}

export function clearRejectedRegistrationAttempt(
  storage: AttemptStorage,
  scope: string,
  key: string,
  { priorOutcomeUnknown }: { priorOutcomeUnknown: boolean },
): boolean {
  return !priorOutcomeUnknown && acknowledgeRegistrationAttempt(storage, scope, key);
}
