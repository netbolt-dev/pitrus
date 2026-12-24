// The browser that remembers the keys, at the simple level (docs/adr/0054). It keeps in IndexedDB two keys that no
// script can export: a device key, which closes the vault with the server's half, and a signing key, which signs each
// request that writes. The account key lies next to them, encrypted: it opens in this browser only, and only while the
// server keeps the half of this session. What is opened lives as long as one action, as at the strict level.

import { signRequestsWith } from "../api.js";
import { fromBase64url, randomBytes, toBase64url, utf8 } from "./encoding.js";

/** The HKDF info and the first line of the vault's additional data: versioned, and naming what it closes. */
const VAULT_LABEL = "pitrus browser vault v1";
const PROOF_LABEL = "pitrus browser proof v1";

/** What the vault is bound to: moved to another account or installation, it does not open. */
export interface VaultContext {
  readonly installationId: string;
  readonly accountId: string;
}

export interface VaultRecord {
  readonly deviceKey: CryptoKey;
  readonly signingKey: CryptoKey;
  /** The public key of the signing key, as the server knows it: an uncompressed point, base64url. */
  readonly publicKey: string;
  /** The account key, once closed. Absent when the person signed in without opening their keys. */
  readonly closed?: { readonly nonce: Uint8Array<ArrayBuffer>; readonly ciphertext: ArrayBuffer };
}

/** Where the record is kept: IndexedDB in a browser, a map in the tests. */
export interface VaultStore {
  get(name: string): Promise<VaultRecord | undefined>;
  put(name: string, record: VaultRecord): Promise<void>;
  delete(name: string): Promise<void>;
}

const OBJECTS = "vault";
/** The keys of the session, and the place where a browser is tried before it is trusted with any. */
const CURRENT = "current";
const TRIAL = "trial";

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open("pitrus", 1);
    opening.onupgradeneeded = () => {
      opening.result.createObjectStore(OBJECTS);
    };
    opening.onsuccess = () => {
      resolve(opening.result);
    };
    opening.onerror = () => {
      reject(opening.error ?? new Error("IndexedDB is refused."));
    };
  });
}

async function run<T>(mode: IDBTransactionMode, action: (objects: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const database = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(OBJECTS, mode);
      const request = action(transaction.objectStore(OBJECTS));
      transaction.oncomplete = () => {
        resolve(request.result);
      };
      transaction.onabort = transaction.onerror = () => {
        reject(transaction.error ?? new Error("IndexedDB refused the change."));
      };
    });
  } finally {
    database.close();
  }
}

const browserStore: VaultStore = {
  get: (name) => run("readonly", (objects) => objects.get(name) as IDBRequest<VaultRecord | undefined>),
  put: async (name, record) => {
    await run("readwrite", (objects) => objects.put(record, name));
  },
  delete: async (name) => {
    await run("readwrite", (objects) => objects.delete(name));
  },
};

let store = browserStore;

/** Another store, for the tests, where IndexedDB does not exist. */
export function useVaultStore(other: VaultStore): void {
  store = other;
}

async function current(): Promise<VaultRecord | undefined> {
  return store.get(CURRENT).catch(() => undefined);
}

/** The keys of a browser about to be bound to a session. */
export interface PreparedBrowser {
  readonly publicKey: string;
  /** Makes them the keys of the session, once the server bound them to it. */
  adopt(): Promise<void>;
}

/**
 * Makes the keys of this browser, and checks that it can keep them. Undefined when it cannot, as in some private
 * windows: the session is then a short one, which asks for the passkey at each gesture.
 */
export async function prepareBrowser(): Promise<PreparedBrowser | undefined> {
  try {
    const [deviceKey, pair] = await Promise.all([
      crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256", length: 256 }, false, ["sign"]),
      crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]),
    ]);
    const point = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    const record = { deviceKey, signingKey: pair.privateKey, publicKey: toBase64url(point) };
    await store.put(TRIAL, record);
    await store.delete(TRIAL);
    return {
      publicKey: record.publicKey,
      adopt: async () => {
        await store.put(CURRENT, record);
        bound = true;
      },
    };
  } catch {
    return undefined;
  }
}

async function vaultKey(deviceKey: CryptoKey, half: string): Promise<CryptoKey> {
  const mixed = await crypto.subtle.sign("HMAC", deviceKey, fromBase64url(half));
  const material = await crypto.subtle.importKey("raw", mixed, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: utf8(VAULT_LABEL) },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

function additionalData(context: VaultContext): Uint8Array<ArrayBuffer> {
  return utf8([VAULT_LABEL, context.installationId, context.accountId, "account-key"].join("\n"));
}

/** Closes the account key in the vault, with the half the server keeps for this session. */
export async function closeInVault(accountKey: string, half: string, context: VaultContext): Promise<void> {
  const record = await store.get(CURRENT);
  if (record === undefined) return;
  const nonce = randomBytes(12);
  const text = utf8(accountKey);
  try {
    const ciphertext = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce, additionalData: additionalData(context) },
      await vaultKey(record.deviceKey, half),
      text,
    );
    await store.put(CURRENT, { ...record, closed: { nonce, ciphertext } });
  } finally {
    text.fill(0);
  }
}

/** Opens the account key of the vault; undefined when it holds none, or does not open with this half. */
export async function openVault(half: string, context: VaultContext): Promise<string | undefined> {
  const record = await current();
  if (record?.closed === undefined) return undefined;
  try {
    const bytes = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: record.closed.nonce, additionalData: additionalData(context) },
        await vaultKey(record.deviceKey, half),
        record.closed.ciphertext,
      ),
    );
    const text = new TextDecoder().decode(bytes);
    bytes.fill(0);
    return text;
  } catch {
    return undefined;
  }
}

/** What the vault of this browser holds: nothing, the keys of its session alone, or the account key too. */
export async function vaultState(): Promise<{ readonly publicKey: string; readonly holdsKey: boolean } | undefined> {
  const record = await current();
  return record === undefined ? undefined : { publicKey: record.publicKey, holdsKey: record.closed !== undefined };
}

/** Forgets the keys of this browser; with `publicKey`, only if they are still those, and no newer ones. */
export async function forgetVault(publicKey?: string): Promise<void> {
  if (publicKey !== undefined && (await current())?.publicKey !== publicKey) return;
  bound = false;
  await store.delete(CURRENT).catch(() => undefined);
}

/** Whether the session is bound to this browser, as the server last said: its requests are then signed. */
let bound = false;

export function setBound(value: boolean): void {
  bound = value;
}

/** The message the server rebuilds (security/browser-proof.ts). */
export async function proofMessage(request: {
  readonly challenge: string;
  readonly method: string;
  readonly path: string;
  readonly body: string;
}): Promise<Uint8Array<ArrayBuffer>> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(request.body)));
  const hex = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return utf8([PROOF_LABEL, request.challenge, request.method, request.path, hex].join("\n"));
}

signRequestsWith(async (request, challenge, refused) => {
  // Refused without a signature: another tab bound the session to this browser meanwhile.
  if (!bound && !refused) return undefined;
  const record = await current();
  if (record === undefined) return undefined;
  bound = true;
  const once = await challenge();
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    record.signingKey,
    await proofMessage({ ...request, challenge: once }),
  );
  return `${once}.${toBase64url(new Uint8Array(signature))}`;
});
