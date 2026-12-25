const STORAGE_PREFIX = "gymtrack:own-profile-photo:";
const CHANGE_EVENT = "gymtrack-own-profile-photo-change";

function storageKey(email: string | null | undefined): string | null {
  const normalized = email?.trim().toLowerCase();
  return normalized ? `${STORAGE_PREFIX}${normalized}` : null;
}

function notifyOwnProfilePhotoChange(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function readOwnProfilePhotoHint(email: string | null | undefined): string | null {
  if (typeof window === "undefined") return null;
  const key = storageKey(email);
  if (!key) return null;
  try {
    const value = window.localStorage.getItem(key);
    return value && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

export function setOwnProfilePhotoHint(email: string | null | undefined, version: string | number = Date.now()): void {
  if (typeof window === "undefined") return;
  const key = storageKey(email);
  if (!key) return;
  try {
    window.localStorage.setItem(key, String(version));
  } catch {
    return;
  }
  notifyOwnProfilePhotoChange();
}

export function clearOwnProfilePhotoHint(email: string | null | undefined): void {
  if (typeof window === "undefined") return;
  const key = storageKey(email);
  if (!key) return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    return;
  }
  notifyOwnProfilePhotoChange();
}

export function subscribeOwnProfilePhotoHint(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(STORAGE_PREFIX)) onStoreChange();
  };
  window.addEventListener(CHANGE_EVENT, onStoreChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onStoreChange);
    window.removeEventListener("storage", onStorage);
  };
}
