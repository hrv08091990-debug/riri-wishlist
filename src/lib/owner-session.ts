export type OwnerAuthState =
  | { status: "guest"; token: null; expiresAt: null }
  | { status: "authenticated"; token: string; expiresAt: number }
  | { status: "locked"; token: null; expiresAt: number | null };

export type OwnerSessionStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export type OwnerSessionEvents = Pick<EventTarget, "addEventListener" | "removeEventListener" | "dispatchEvent">;
export type OwnerSessionDependencies = {
  storage: OwnerSessionStorage | null | (() => OwnerSessionStorage | null);
  events: OwnerSessionEvents;
  /** Current time in milliseconds; the API expiresAt field is Unix seconds. */
  now: () => number;
  setTimeout: (callback: () => void, delay: number) => unknown;
  clearTimeout: (handle: unknown) => void;
};

export const OWNER_SESSION_KEY = "riri-wishlist.owner-session.v1";
export const OWNER_MODE_KEY = "riri-wishlist.owner-mode.v1";
export const OWNER_AUTH_EVENT = "wishlist:owner-auth-change";
const LEGACY_KEYS = ["riri-wishlist.owner-auth.v1", "riri-wishlist.owner-auth.v1-code-verifier", "riri-wishlist.owner-auth.v1-user"] as const;
const RELEVANT_KEYS: readonly string[] = [OWNER_SESSION_KEY, OWNER_MODE_KEY, ...LEGACY_KEYS];
const MAX_TIMEOUT = 2_147_483_647;
type SessionRecord = { version: 1; token: string; expiresAt: number };
type Listener = (state: OwnerAuthState) => void;

const guest = (): OwnerAuthState => ({ status: "guest", token: null, expiresAt: null });
const locked = (expiresAt: number | null = null): OwnerAuthState => ({ status: "locked", token: null, expiresAt });

function validToken(value: unknown): value is string {
  // The token is opaque here. Signature and owner permissions are checked by the API.
  return typeof value === "string" && value.length <= 16384 && /^[A-Za-z0-9._~-]+$/u.test(value);
}

function validExpiry(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= Math.floor(Number.MAX_SAFE_INTEGER / 1000);
}

function parseRecord(raw: string | null): SessionRecord | null {
  if (raw === null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    if (Object.keys(record).some(key => !["version", "token", "expiresAt"].includes(key)) || record.version !== 1 || !validToken(record.token) || !validExpiry(record.expiresAt)) return null;
    return { version: 1, token: record.token, expiresAt: record.expiresAt };
  } catch { return null; }
}

function sameState(left: OwnerAuthState | null, right: OwnerAuthState): boolean {
  return left?.status === right.status && left.token === right.token && left.expiresAt === right.expiresAt;
}

/** Injectable store: no password, storage enumeration, cookies or network requests. */
export function createOwnerSessionStore(dependencies: OwnerSessionDependencies) {
  const { events, now } = dependencies;
  const listeners = new Set<Listener>();
  let uncertainOwnerMode = false;
  let rejectedToken: string | null = null;
  let forceOwnerLock = false;
  let lastState: OwnerAuthState | null = null;
  let timer: unknown = null;

  function storage(): OwnerSessionStorage {
    const result = typeof dependencies.storage === "function" ? dependencies.storage() : dependencies.storage;
    if (!result) throw new Error("Owner storage is unavailable.");
    return result;
  }

  function readSnapshot() {
    const store = storage();
    let marker = store.getItem(OWNER_MODE_KEY);
    const raw = store.getItem(OWNER_SESSION_KEY);
    const obsolete = LEGACY_KEYS.filter(key => store.getItem(key) !== null);
    // Retain evidence of owner mode before removing any obsolete session material.
    if (marker === null && (raw !== null || obsolete.length > 0 || uncertainOwnerMode)) {
      store.setItem(OWNER_MODE_KEY, "1");
      if (store.getItem(OWNER_MODE_KEY) === null) throw new Error("Owner mode was not persisted.");
      marker = "1";
    }
    for (const key of obsolete) store.removeItem(key);
    return { store, marker, raw, record: parseRecord(raw) };
  }

  function getOwnerAuth(): OwnerAuthState {
    try {
      const { marker, raw, record } = readSnapshot();
      const currentTime = now();
      if (!Number.isFinite(currentTime)) throw new Error("Owner clock is unavailable.");
      if (record) {
        if (forceOwnerLock && (rejectedToken === null || record.token === rejectedToken)) return locked(record.expiresAt);
        forceOwnerLock = false; rejectedToken = null;
        uncertainOwnerMode = false;
        return record.expiresAt * 1000 > currentTime
          ? { status: "authenticated", token: record.token, expiresAt: record.expiresAt }
          : locked(record.expiresAt);
      }
      return marker !== null || raw !== null || uncertainOwnerMode ? locked() : guest();
    } catch {
      // If storage cannot be read, it is unsafe to expose the guest view to an owner.
      uncertainOwnerMode = true;
      return locked();
    }
  }

  function scheduleExpiry(state: OwnerAuthState) {
    if (timer !== null) { dependencies.clearTimeout(timer); timer = null; }
    if (!listeners.size || state.status !== "authenticated") return;
    const remaining = state.expiresAt * 1000 - now();
    timer = dependencies.setTimeout(() => { timer = null; publish(); }, Math.min(MAX_TIMEOUT, Math.max(1, remaining)));
  }

  function refresh() {
    const state = getOwnerAuth();
    const changed = !sameState(lastState, state);
    lastState = state;
    scheduleExpiry(state);
    if (changed) listeners.forEach(listener => listener(state));
  }

  function publish() {
    events.dispatchEvent(new Event(OWNER_AUTH_EVENT));
  }

  function saveOwnerSession(token: string, expiresAt: number): void {
    if (!validToken(token) || !validExpiry(expiresAt) || !Number.isFinite(now()) || expiresAt * 1000 <= now()) throw new Error("Сервер вернул недействительный сеанс владелицы. Повторите вход.");
    try {
      const store = storage();
      const serialized = JSON.stringify({ version: 1, token, expiresAt } satisfies SessionRecord);
      // Marker first, then one atomic session value: a partial write remains locked.
      store.setItem(OWNER_MODE_KEY, "1");
      store.setItem(OWNER_SESSION_KEY, serialized);
      if (store.getItem(OWNER_MODE_KEY) === null || store.getItem(OWNER_SESSION_KEY) !== serialized) throw new Error("Owner session was not persisted.");
      LEGACY_KEYS.forEach(key => store.removeItem(key));
      uncertainOwnerMode = false;
      forceOwnerLock = false; rejectedToken = null;
    } catch {
      uncertainOwnerMode = true;
      publish();
      throw new Error("Браузер не разрешает сохранить вход владелицы. Разрешите локальное хранилище для этого сайта и повторите вход.");
    }
    publish();
  }

  function invalidateOwnerSession(expectedToken?: string): void {
    try {
      const snapshot = readSnapshot();
      // An old in-flight 401 must not erase a newer successful login (or logout).
      if (expectedToken !== undefined && snapshot.record?.token !== expectedToken) return;
      rejectedToken = snapshot.record?.token ?? expectedToken ?? null;
      forceOwnerLock = true;
      snapshot.store.setItem(OWNER_MODE_KEY, "1");
      snapshot.store.removeItem(OWNER_SESSION_KEY);
      uncertainOwnerMode = false;
    } catch {
      uncertainOwnerMode = true;
      forceOwnerLock = true;
      rejectedToken ??= expectedToken ?? null;
    }
    publish();
  }

  /** Explicit logout is the only operation that removes the persistent owner marker. */
  function clearOwnerSession(): void {
    try {
      const store = storage();
      // Delete credentials first. A partial failure must leave owner mode locked.
      store.removeItem(OWNER_SESSION_KEY);
      LEGACY_KEYS.forEach(key => store.removeItem(key));
      store.removeItem(OWNER_MODE_KEY);
      if (RELEVANT_KEYS.some(key => store.getItem(key) !== null)) throw new Error("Owner logout was not persisted.");
      uncertainOwnerMode = false;
      forceOwnerLock = false; rejectedToken = null;
    } catch {
      uncertainOwnerMode = true;
      forceOwnerLock = true; rejectedToken = null;
      publish();
      throw new Error("Не удалось выйти из режима владелицы. Разрешите локальное хранилище и повторите выход.");
    }
    publish();
  }

  const storageChanged = (event: Event) => {
    const key = (event as StorageEvent).key;
    if (key === null || RELEVANT_KEYS.includes(key)) refresh();
  };

  function subscribeOwnerAuth(listener: Listener): () => void {
    if (!listeners.size) {
      events.addEventListener(OWNER_AUTH_EVENT, refresh);
      events.addEventListener("storage", storageChanged);
      events.addEventListener("focus", refresh);
    }
    const state = getOwnerAuth();
    if (!sameState(lastState, state)) listeners.forEach(existing => existing(state));
    lastState = state;
    listeners.add(listener);
    scheduleExpiry(state);
    listener(state);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) {
        events.removeEventListener(OWNER_AUTH_EVENT, refresh);
        events.removeEventListener("storage", storageChanged);
        events.removeEventListener("focus", refresh);
        if (timer !== null) { dependencies.clearTimeout(timer); timer = null; }
        lastState = null;
      }
    };
  }

  return { getOwnerAuth, saveOwnerSession, invalidateOwnerSession, clearOwnerSession, subscribeOwnerAuth };
}

let browserStore: ReturnType<typeof createOwnerSessionStore> | undefined;
function currentStore() {
  return browserStore ??= createOwnerSessionStore({
    storage: () => typeof window === "undefined" ? null : window.localStorage,
    events: typeof window === "undefined" ? new EventTarget() : window,
    now: () => Date.now(),
    setTimeout: (callback, delay) => globalThis.setTimeout(callback, delay),
    clearTimeout: handle => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
  });
}

export const getOwnerAuth = (): OwnerAuthState => currentStore().getOwnerAuth();
export const saveOwnerSession = (token: string, expiresAt: number): void => currentStore().saveOwnerSession(token, expiresAt);
export const invalidateOwnerSession = (expectedToken?: string): void => currentStore().invalidateOwnerSession(expectedToken);
export const clearOwnerSession = (): void => currentStore().clearOwnerSession();
export const subscribeOwnerAuth = (listener: Listener): (() => void) => currentStore().subscribeOwnerAuth(listener);
