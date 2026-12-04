import { getDemoProducts } from '@/lib/demo/service';
import { CartItem, Product } from '@/types';
import type { User, SavedAddress, CustomerOrder } from '@/context/AuthContext';
import {
  getFirebaseInstances,
  getFirebaseConfig,
  doc,
  getDoc,
  setDoc,
} from '@/lib/firebase/client';

const CLOUD_KV_APP_KEY = 'rshh5l53';
const CLOUD_KV_BASE = `https://keyvalue.immanuel.co/api/KeyVal`;
const CHUNK_SIZE = 800;

async function firestoreRestSet(key: string, jsonPayload: string): Promise<boolean> {
  const cfg = getFirebaseConfig();
  if (!cfg?.projectId || !cfg?.apiKey) return false;
  try {
    const url = `https://firestore.googleapis.com/v1/projects/${cfg.projectId}/databases/(default)/documents/espaco_catolico_sync/${encodeURIComponent(
      key
    )}?key=${cfg.apiKey}`;
    const res = await fetch(url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          payload: { stringValue: jsonPayload },
          updatedAt: { stringValue: new Date().toISOString() },
        },
      }),
    });
    return res.ok;
  } catch (e) {
    console.warn('Firestore REST write error:', e);
    return false;
  }
}

async function firestoreRestGet(key: string): Promise<string | null> {
  const cfg = getFirebaseConfig();
  if (!cfg?.projectId || !cfg?.apiKey) return null;
  try {
    const url = `https://firestore.googleapis.com/v1/projects/${cfg.projectId}/databases/(default)/documents/espaco_catolico_sync/${encodeURIComponent(
      key
    )}?key=${cfg.apiKey}`;
    const res = await fetch(url, { method: 'GET', cache: 'no-store' });
    if (!res.ok) return null;
    const data = await res.json();
    return data?.fields?.payload?.stringValue || null;
  } catch (e) {
    console.warn('Firestore REST read error:', e);
    return null;
  }
}

function toBase64Url(str: string): string {
  if (typeof window !== 'undefined') {
    const bytes = new TextEncoder().encode(str);
    let binary = '';
    bytes.forEach((b) => (binary += String.fromCharCode(b)));
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  return Buffer.from(str, 'utf-8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function fromBase64Url(b64Url: string): string {
  const b64 = b64Url.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
  const full = b64 + pad;
  if (typeof window !== 'undefined') {
    const binary = atob(full);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  }
  return Buffer.from(full, 'base64').toString('utf-8');
}

export function hashKey(input: string): string {
  const clean = input.trim().toLowerCase();
  let h1 = 0xdeadbeef ^ clean.length;
  let h2 = 0x41c6ce57 ^ clean.length;
  for (let i = 0, ch; i < clean.length; i++) {
    ch = clean.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

async function cloudSetRaw(key: string, value: string): Promise<boolean> {
  try {
    const safeVal = value || 'EMPTY';
    const res = await fetch(
      `${CLOUD_KV_BASE}/UpdateValue/${CLOUD_KV_APP_KEY}/${encodeURIComponent(key)}?value=${encodeURIComponent(safeVal)}`,
      { method: 'POST' }
    );
    return res.ok;
  } catch (e) {
    console.warn('Cloud KV write error:', e);
    return false;
  }
}

async function cloudGetRaw(key: string): Promise<string | null> {
  try {
    const res = await fetch(
      `${CLOUD_KV_BASE}/GetValue/${CLOUD_KV_APP_KEY}/${encodeURIComponent(key)}`,
      { method: 'GET', cache: 'no-store' }
    );
    if (!res.ok) return null;
    const text = await res.text();
    const cleaned = text.replace(/^"|"$/g, '').trim();
    if (!cleaned || cleaned === 'null' || cleaned === 'EMPTY') return null;
    return cleaned;
  } catch (e) {
    console.warn('Cloud KV read error:', e);
    return null;
  }
}

export async function cloudSetJson(key: string, data: unknown): Promise<boolean> {
  const json = JSON.stringify(data);
  if (json.length > 55000) {
    console.warn('Payload exceeds safe Firestore limit');
    return false;
  }

  // 1. Primary Fast Path: Google Cloud Firestore HTTPS REST API (works on all Desktop & Mobile browsers)
  const restOk = await firestoreRestSet(key, json);
  if (restOk) return true;

  // 2. Firebase SDK Firestore
  const fb = getFirebaseInstances();
  if (fb) {
    try {
      await setDoc(
        doc(fb.db, 'espaco_catolico_sync', key),
        { payload: json, updatedAt: new Date().toISOString() },
        { merge: true }
      );
      return true;
    } catch (e) {
      console.warn('Firestore SDK write fallback to Cloud KV:', e);
    }
  }

  // 3. Fallback: Cloud KV Store
  try {
    const encoded = toBase64Url(json);

    if (encoded.length <= CHUNK_SIZE) {
      return await cloudSetRaw(key, encoded);
    }

    const totalChunks = Math.ceil(encoded.length / CHUNK_SIZE);
    for (let i = 0; i < totalChunks; i++) {
      const part = encoded.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
      const ok = await cloudSetRaw(`${key}_c${i}`, part);
      if (!ok) return false;
    }
    return await cloudSetRaw(key, `CHUNKED:${totalChunks}`);
  } catch (e) {
    console.warn('cloudSetJson failed:', e);
    return false;
  }
}

export async function cloudGetJson<T>(key: string): Promise<T | null> {
  // 1. Primary Fast Path: Google Cloud Firestore HTTPS REST API
  const restPayload = await firestoreRestGet(key);
  if (restPayload) {
    try {
      return JSON.parse(restPayload) as T;
    } catch {}
  }

  // 2. Firebase SDK Firestore
  const fb = getFirebaseInstances();
  if (fb) {
    try {
      const snap = await getDoc(doc(fb.db, 'espaco_catolico_sync', key));
      if (snap.exists()) {
        const docData = snap.data();
        if (docData?.payload) {
          return JSON.parse(docData.payload) as T;
        }
      }
    } catch (e) {
      console.warn('Firestore SDK read fallback to Cloud KV:', e);
    }
  }

  // 3. Secondary: Cloud KV Store
  try {
    const raw = await cloudGetRaw(key);
    if (!raw) return null;

    if (raw.startsWith('CHUNKED:')) {
      const count = parseInt(raw.split(':')[1], 10);
      if (isNaN(count) || count <= 0 || count > 20) return null;
      const parts: string[] = [];
      for (let i = 0; i < count; i++) {
        const part = await cloudGetRaw(`${key}_c${i}`);
        if (!part) return null;
        parts.push(part);
      }
      const decoded = fromBase64Url(parts.join(''));
      return JSON.parse(decoded) as T;
    }

    const decoded = fromBase64Url(raw);
    return JSON.parse(decoded) as T;
  } catch (e) {
    console.warn('cloudGetJson failed:', e);
    return null;
  }
}

// ============================================================================
// 1. CLOUD ACCOUNT CREDENTIALS & PROFILE SYNC (Computer <-> Mobile)
// ============================================================================
export type CloudAccountRecord = User & {
  passwordHash: string;
};

function getAccountCloudKey(email: string): string {
  return `sa_acc_${hashKey(email.trim().toLowerCase())}`;
}

export async function saveAccountToCloud(account: CloudAccountRecord): Promise<boolean> {
  const key = getAccountCloudKey(account.email);
  return await cloudSetJson(key, account);
}

export async function fetchAccountFromCloud(email: string): Promise<CloudAccountRecord | null> {
  const key = getAccountCloudKey(email);
  return await cloudGetJson<CloudAccountRecord>(key);
}

// ============================================================================
// 2. CLOUD PER-USER CART SYNC
// ============================================================================
type CompactCartItem = {
  id: string;
  s: string;
  n?: string;
  cat?: string;
  q: number;
  p: number;
  v?: string;
};

function getCartCloudKey(userId: string): string {
  return `sa_cart_${hashKey(userId)}`;
}

export async function saveUserCartToCloud(userId: string, items: CartItem[]): Promise<boolean> {
  const compact: CompactCartItem[] = items.map((i) => ({
    id: i.product.id,
    s: i.product.slug,
    n: i.product.name,
    cat: i.product.category_slug,
    q: Math.max(1, Math.min(99, Number(i.quantity) || 1)),
    p: Math.max(0, Number(i.price) || 0),
    v: i.variant_name,
  }));
  return await cloudSetJson(getCartCloudKey(userId), compact);
}

export async function fetchUserCartFromCloud(userId: string): Promise<CartItem[] | null> {
  const compact = await cloudGetJson<CompactCartItem[]>(getCartCloudKey(userId));
  if (!compact || !Array.isArray(compact)) return null;

  const catalog = getDemoProducts();
  const hydrated: CartItem[] = [];
  for (const c of compact) {
    const found = catalog.find((p) => p.id === c.id || p.slug === c.s);
    const product: Product | undefined =
      found ||
      (c.n
        ? {
            id: c.id,
            name: c.n,
            slug: c.s || c.id,
            category_slug: c.cat || 'presentes-catolicos',
            price: c.p,
            stock: 10,
            images: [],
          }
        : undefined);

    if (product) {
      hydrated.push({
        product,
        quantity: Math.max(1, Math.min(99, Number(c.q) || 1)),
        price: Number(c.p ?? (product.promo_price ?? product.price)),
        variant_name: c.v,
      });
    }
  }
  return hydrated;
}

// ============================================================================
// 3. CLOUD PER-USER ADDRESSES & ORDERS SYNC
// ============================================================================
function getAddressesCloudKey(userId: string): string {
  return `sa_addr_${hashKey(userId)}`;
}

function getOrdersCloudKey(userId: string): string {
  return `sa_ord_${hashKey(userId)}`;
}

export async function saveUserAddressesToCloud(
  userId: string,
  addresses: SavedAddress[]
): Promise<boolean> {
  return await cloudSetJson(getAddressesCloudKey(userId), addresses.slice(0, 10));
}

export async function fetchUserAddressesFromCloud(
  userId: string
): Promise<SavedAddress[] | null> {
  return await cloudGetJson<SavedAddress[]>(getAddressesCloudKey(userId));
}

export async function saveUserOrdersToCloud(
  userId: string,
  orders: CustomerOrder[]
): Promise<boolean> {
  return await cloudSetJson(getOrdersCloudKey(userId), orders.slice(0, 15));
}

export async function fetchUserOrdersFromCloud(
  userId: string
): Promise<CustomerOrder[] | null> {
  return await cloudGetJson<CustomerOrder[]>(getOrdersCloudKey(userId));
}

// ============================================================================
// 4. GLOBAL STORE ORDERS SYNC (ALL CUSTOMER SALES FOR ADMIN DASHBOARD)
// ============================================================================
const STORE_ORDERS_INDEX_KEY = 'sa_store_orders_index_v1';
const STORE_ORDER_ITEM_PREFIX = 'sa_store_order_';
const LOCAL_STORE_ORDERS_KEY = 'santo_antonio_all_store_orders_v1';

type StoreOrdersIndex = {
  orderIds: string[];
  updatedAt: string;
};

function readLocalStoreOrders(): CustomerOrder[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(LOCAL_STORE_ORDERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalStoreOrders(orders: CustomerOrder[]) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(LOCAL_STORE_ORDERS_KEY, JSON.stringify(orders));
  } catch {}
}

export async function saveStoreOrderToCloud(order: CustomerOrder): Promise<boolean> {
  const safeId = order.id.replace(/[^a-zA-Z0-9_-]/g, '_');

  // Update local mirror immediately
  const localOrders = readLocalStoreOrders();
  const mergedLocal = [order, ...localOrders.filter((o) => o.id !== order.id)];
  writeLocalStoreOrders(mergedLocal);

  // Persist individual order document in Cloud Firestore
  const itemOk = await cloudSetJson(`${STORE_ORDER_ITEM_PREFIX}${safeId}`, order);

  // Merge into global store orders index
  const existingIndex = await cloudGetJson<StoreOrdersIndex>(STORE_ORDERS_INDEX_KEY);
  const currentIds = Array.isArray(existingIndex?.orderIds) ? existingIndex!.orderIds : [];
  const nextIds = [order.id, ...currentIds.filter((id) => id !== order.id)].slice(0, 200);

  const indexOk = await cloudSetJson(STORE_ORDERS_INDEX_KEY, {
    orderIds: nextIds,
    updatedAt: new Date().toISOString(),
  });

  return itemOk && indexOk;
}

export async function fetchAllStoreOrdersFromCloud(): Promise<CustomerOrder[]> {
  const localOrders = readLocalStoreOrders();
  const localMap = new Map<string, CustomerOrder>(localOrders.map((o) => [o.id, o]));

  try {
    const index = await cloudGetJson<StoreOrdersIndex>(STORE_ORDERS_INDEX_KEY);
    if (!index || !Array.isArray(index.orderIds) || index.orderIds.length === 0) {
      return localOrders;
    }

    const fetched = await Promise.all(
      index.orderIds.map(async (id) => {
        const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '_');
        const remote = await cloudGetJson<CustomerOrder>(`${STORE_ORDER_ITEM_PREFIX}${safeId}`);
        return remote || localMap.get(id) || null;
      })
    );

    const cloudOrders = fetched.filter((o): o is CustomerOrder => Boolean(o));
    const cloudIds = new Set(cloudOrders.map((o) => o.id));
    const combined = [
      ...cloudOrders,
      ...localOrders.filter((o) => !cloudIds.has(o.id)),
    ];

    writeLocalStoreOrders(combined);
    return combined;
  } catch (e) {
    console.warn('fetchAllStoreOrdersFromCloud fallback to local:', e);
    return localOrders;
  }
}

export async function updateStoreOrderInCloud(
  orderId: string,
  updates: Partial<Pick<CustomerOrder, 'status' | 'trackingCode'>>
): Promise<CustomerOrder | null> {
  const safeId = orderId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const localOrders = readLocalStoreOrders();
  const remoteOrder = await cloudGetJson<CustomerOrder>(`${STORE_ORDER_ITEM_PREFIX}${safeId}`);
  const baseOrder = remoteOrder || localOrders.find((o) => o.id === orderId);
  if (!baseOrder) return null;

  const updatedOrder: CustomerOrder = {
    ...baseOrder,
    ...updates,
  };

  // Save updated order document to Cloud Firestore
  await cloudSetJson(`${STORE_ORDER_ITEM_PREFIX}${safeId}`, updatedOrder);

  // Update local global mirror
  const nextLocal = [updatedOrder, ...localOrders.filter((o) => o.id !== orderId)];
  writeLocalStoreOrders(nextLocal);

  // Also sync status change back into the customer's own isolated order list if they have an account
  if (updatedOrder.userId && updatedOrder.userId !== 'guest') {
    try {
      const userCloudOrders = await fetchUserOrdersFromCloud(updatedOrder.userId);
      if (userCloudOrders && Array.isArray(userCloudOrders)) {
        const nextUserOrders = userCloudOrders.map((o) =>
          o.id === orderId ? updatedOrder : o
        );
        await saveUserOrdersToCloud(updatedOrder.userId, nextUserOrders);
      }
      if (typeof window !== 'undefined') {
        const rawUserLocal = localStorage.getItem(`santo_antonio_orders_user_${updatedOrder.userId}`);
        if (rawUserLocal) {
          const parsed = JSON.parse(rawUserLocal);
          if (Array.isArray(parsed)) {
            localStorage.setItem(
              `santo_antonio_orders_user_${updatedOrder.userId}`,
              JSON.stringify(parsed.map((o: CustomerOrder) => (o.id === orderId ? updatedOrder : o)))
            );
          }
        }
      }
    } catch {}
  }

  return updatedOrder;
}
