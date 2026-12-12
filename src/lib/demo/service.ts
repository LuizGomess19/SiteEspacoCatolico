import {
  demoCategories,
  demoReviews,
  demoBanners,
  demoCoupons,
  demoSettings,
} from './data';
import { INITIAL_PHOTO_CATALOG } from '@/lib/catalog/photo-catalog';
import { Product, Category } from '@/types';
import { cloudGetJson, cloudSetJson } from '@/lib/cloud/sync';

const CUSTOM_CATALOG_KEY = 'santo_antonio_catalog_overrides_v2';
const LEGACY_CUSTOM_KEY = 'santo_antonio_custom_catalog_v1';
const REMOVED_IDS_KEY = 'santo_antonio_removed_product_ids_v2';

const CLOUD_STATE_META_V2 = 'sa_cat_state_meta_v2';
const CLOUD_CHUNK_PREFIX = 'sa_cat_chunk_';
const CLOUD_ITEM_PREFIX = 'sa_prod_';
const CHUNK_LIMIT = 36;

export const CATALOG_UPDATED_EVENT = 'santo_antonio_catalog_updated';

export interface CloudCatalogStateV2 {
  chunkCount: number;
  individualIds: string[];
  removedIds: string[];
  updatedAt: string;
}

/**
 * Generates the 415 studio product items uploaded for the Admin,
 * intentionally WITHOUT name and WITHOUT price so the store owner
 * can review each photo and set titles, prices, and categories.
 */
export const getInitialUploadedPhotoProducts = (): Product[] => {
  return INITIAL_PHOTO_CATALOG.map((item) => ({
    id: item.id,
    name: '',
    slug: item.slug,
    photo_code: item.code,
    category_slug: 'imagens-sacras',
    short_description: '',
    description: '',
    price: 0,
    promo_price: null,
    stock: 10,
    images: [item.image],
    is_featured: true,
    is_new: true,
    is_demo: false,
    is_draft: true,
    sales_count: 0,
    rating_avg: 5,
    rating_count: 1,
  }));
};

export const getBaseDemoProducts = (): Product[] => {
  return [];
};

export function isProductPublished(p: Product): boolean {
  return Boolean(
    p &&
      !p.is_demo &&
      typeof p.name === 'string' &&
      p.name.trim().length > 0 &&
      Number(p.price) > 0
  );
}

function normalizeProduct(p: Product): Product {
  const published = isProductPublished(p);
  return {
    ...p,
    is_demo: false,
    is_draft: !published,
  };
}

function readOverrides(): Product[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(CUSTOM_CATALOG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter((p: Product) => p && !p.is_demo).map(normalizeProduct);
      }
    }
    // Migrate legacy v1 custom products if present
    const legacyRaw = localStorage.getItem(LEGACY_CUSTOM_KEY);
    if (legacyRaw) {
      const parsed = JSON.parse(legacyRaw);
      if (Array.isArray(parsed)) {
        return parsed.filter((p: Product) => p && !p.is_demo).map(normalizeProduct);
      }
    }
    return [];
  } catch {
    return [];
  }
}

function writeOverrides(products: Product[]) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(CUSTOM_CATALOG_KEY, JSON.stringify(products));
  } catch (e) {
    console.warn('localStorage writeOverrides warning:', e);
  }
}

function readRemovedIds(): Set<string> {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = localStorage.getItem(REMOVED_IDS_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed : []);
  } catch {
    return new Set();
  }
}

function writeRemovedIds(ids: Set<string>) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(REMOVED_IDS_KEY, JSON.stringify(Array.from(ids)));
  } catch (e) {
    console.warn('localStorage writeRemovedIds warning:', e);
  }
}

function notifyCatalogUpdated() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(CATALOG_UPDATED_EVENT));
  }
}

/**
 * Returns ALL products visible inside the Admin panel:
 * - Newly created custom products
 * - All 415 pre-uploaded studio photo items (with any saved edits applied)
 * - Excluding any products explicitly deleted by the Admin
 */
export const getAllAdminProducts = (): Product[] => {
  const basePhotos = getInitialUploadedPhotoProducts();
  if (typeof window === 'undefined') return basePhotos;

  const overrides = readOverrides();
  const removed = readRemovedIds();

  const overrideMap = new Map<string, Product>();
  for (const ov of overrides) {
    overrideMap.set(ov.id, normalizeProduct(ov));
  }

  const baseIdSet = new Set(basePhotos.map((b) => b.id));

  // Brand-new custom products added manually in Admin (not in base 415)
  const purelyNew = overrides
    .filter((p) => !baseIdSet.has(p.id) && !removed.has(p.id))
    .map(normalizeProduct);

  // Base 415 photo items merged with any Admin edits (name, price, category, etc.)
  const mergedPhotos = basePhotos
    .filter((b) => !removed.has(b.id))
    .map((b) => {
      const ov = overrideMap.get(b.id);
      if (!ov) return b;
      return normalizeProduct({
        ...b,
        ...ov,
        images: ov.images && ov.images.length > 0 ? ov.images : b.images,
      });
    });

  return [...purelyNew, ...mergedPhotos];
};

/**
 * Returns ONLY published products (with a Name and Price > 0)
 * for the public storefront (home, /produtos, categories, cart).
 */
export const getDemoProducts = (): Product[] => {
  return getAllAdminProducts().filter(isProductPublished);
};

export const getDemoCategories = (): Category[] => {
  return demoCategories.map((c, idx) => ({
    id: `cat-${idx + 1}`,
    slug: c.slug,
    name: c.name,
    description: c.description,
    icon: c.icon,
    parent_id: c.parent ? `parent-${c.parent}` : null,
    sort_order: c.sort,
  }));
};

function hasEmbeddedBase64Image(p: Product): boolean {
  return Boolean(p.images && p.images.some((img) => img.startsWith('data:image/')));
}

async function persistOverridesToCloud(overrides: Product[], removed: Set<string>): Promise<boolean> {
  try {
    const lightItems: Product[] = [];
    const heavyItems: Product[] = [];

    for (const p of overrides) {
      if (hasEmbeddedBase64Image(p)) {
        heavyItems.push(p);
      } else {
        lightItems.push(p);
      }
    }

    // Split lightweight items (with /produtos/*.webp or https:// URLs) into safe chunks (< 25KB each)
    const chunks: Product[][] = [];
    for (let i = 0; i < lightItems.length; i += CHUNK_LIMIT) {
      chunks.push(lightItems.slice(i, i + CHUNK_LIMIT));
    }

    const writeTasks: Promise<boolean>[] = [];

    chunks.forEach((chunk, idx) => {
      writeTasks.push(cloudSetJson(`${CLOUD_CHUNK_PREFIX}${idx}`, chunk));
    });

    const individualIds: string[] = [];
    for (const hp of heavyItems) {
      const safeId = hp.id.replace(/[^a-zA-Z0-9_-]/g, '_');
      individualIds.push(hp.id);
      writeTasks.push(cloudSetJson(`${CLOUD_ITEM_PREFIX}${safeId}`, hp));
    }

    await Promise.all(writeTasks);

    const meta: CloudCatalogStateV2 = {
      chunkCount: chunks.length,
      individualIds,
      removedIds: Array.from(removed),
      updatedAt: new Date().toISOString(),
    };
    return await cloudSetJson(CLOUD_STATE_META_V2, meta);
  } catch (e) {
    console.warn('persistOverridesToCloud warning:', e);
    return false;
  }
}

let cloudSyncInFlight: Promise<Product[]> | null = null;

export const demoStore = {
  /** Public storefront published products (must have Name and Price > 0) */
  getProducts: () => getDemoProducts(),
  /** All products for Admin panel (including all 415 nameless draft photos) */
  getAllAdminProducts: () => getAllAdminProducts(),
  getProductBySlug: (slug: string) =>
    getAllAdminProducts().find((p) => p.slug === slug),
  getCategories: () => getDemoCategories(),
  getMainCategories: () => demoCategories.filter((c) => !c.parent),
  getBanners: () => demoBanners,
  getReviews: (slug?: string) => demoReviews.filter((r) => !slug || r.product === slug),
  getSettings: () => demoSettings,
  getCoupons: () => demoCoupons,

  /**
   * Syncs all Admin edits (names, prices, categories, deletions, custom items)
   * from Firebase Cloud Firestore using fast chunked reads.
   */
  syncFromCloud: async (): Promise<Product[]> => {
    if (typeof window === 'undefined') return [];
    if (cloudSyncInFlight) return cloudSyncInFlight;

    cloudSyncInFlight = (async () => {
      try {
        const meta = await cloudGetJson<CloudCatalogStateV2>(CLOUD_STATE_META_V2);
        if (!meta) return getDemoProducts();

        const chunkPromises: Promise<Product[] | null>[] = [];
        for (let i = 0; i < (meta.chunkCount || 0); i++) {
          chunkPromises.push(cloudGetJson<Product[]>(`${CLOUD_CHUNK_PREFIX}${i}`));
        }

        const individualPromises = (meta.individualIds || []).map((id) => {
          const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '_');
          return cloudGetJson<Product>(`${CLOUD_ITEM_PREFIX}${safeId}`);
        });

        const [chunkResults, individualResults] = await Promise.all([
          Promise.all(chunkPromises),
          Promise.all(individualPromises),
        ]);

        const mergedOverrides: Product[] = [];
        const seen = new Set<string>();

        for (const ch of chunkResults) {
          if (Array.isArray(ch)) {
            for (const p of ch) {
              if (p && p.id && !seen.has(p.id)) {
                seen.add(p.id);
                mergedOverrides.push(normalizeProduct(p));
              }
            }
          }
        }

        for (const ind of individualResults) {
          if (ind && ind.id && !seen.has(ind.id)) {
            seen.add(ind.id);
            mergedOverrides.push(normalizeProduct(ind));
          }
        }

        writeOverrides(mergedOverrides);
        writeRemovedIds(new Set(meta.removedIds || []));
        notifyCatalogUpdated();
      } catch (e) {
        console.warn('Catalog cloud sync warning:', e);
      } finally {
        cloudSyncInFlight = null;
      }
      return getDemoProducts();
    })();

    return cloudSyncInFlight;
  },

  /**
   * Saves a single product edit or new product locally and to Cloud Firestore.
   */
  saveProduct: async (product: Product): Promise<Product[]> => {
    const cleanProduct = normalizeProduct(product);
    if (typeof window !== 'undefined') {
      const current = readOverrides();
      const idx = current.findIndex((p) => p.id === cleanProduct.id);
      let updated: Product[];
      if (idx >= 0) {
        updated = [...current];
        updated[idx] = cleanProduct;
      } else {
        updated = [cleanProduct, ...current];
      }
      writeOverrides(updated);

      const removed = readRemovedIds();
      if (removed.has(cleanProduct.id)) {
        removed.delete(cleanProduct.id);
        writeRemovedIds(removed);
      }

      notifyCatalogUpdated();
      await persistOverridesToCloud(updated, removed);
    }
    return getAllAdminProducts();
  },

  /**
   * Saves multiple edited products at once (batch inline edit in Admin) in a single cloud sync.
   */
  saveManyProducts: async (productsToSave: Product[]): Promise<Product[]> => {
    if (typeof window !== 'undefined' && productsToSave.length > 0) {
      const current = readOverrides();
      const map = new Map<string, Product>(current.map((p) => [p.id, p]));
      const removed = readRemovedIds();

      for (const prod of productsToSave) {
        const clean = normalizeProduct(prod);
        map.set(clean.id, clean);
        removed.delete(clean.id);
      }

      const updated = Array.from(map.values());
      writeOverrides(updated);
      writeRemovedIds(removed);
      notifyCatalogUpdated();
      await persistOverridesToCloud(updated, removed);
    }
    return getAllAdminProducts();
  },

  addCustomProduct: (product: Product): Product[] => {
    const clean = normalizeProduct(product);
    if (typeof window !== 'undefined') {
      const current = readOverrides();
      const updated = [clean, ...current.filter((p) => p.id !== clean.id)];
      writeOverrides(updated);
      const removed = readRemovedIds();
      removed.delete(clean.id);
      writeRemovedIds(removed);
      notifyCatalogUpdated();
      void persistOverridesToCloud(updated, removed);
    }
    return getAllAdminProducts();
  },

  bulkAddProducts: async (newProducts: Product[]): Promise<Product[]> => {
    return await demoStore.saveManyProducts(newProducts);
  },

  deleteProduct: (id: string): Product[] => {
    if (typeof window !== 'undefined') {
      const current = readOverrides().filter((p) => p.id !== id);
      writeOverrides(current);
      const removed = readRemovedIds();
      removed.add(id);
      writeRemovedIds(removed);
      notifyCatalogUpdated();
      void persistOverridesToCloud(current, removed);
    }
    return getAllAdminProducts();
  },

  removeDemoProducts: (): Product[] => {
    return getAllAdminProducts();
  },

  restoreDemoProducts: (): Product[] => {
    return getAllAdminProducts();
  },
};
