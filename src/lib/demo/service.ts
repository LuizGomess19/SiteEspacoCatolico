import {
  demoCategories,
  demoReviews,
  demoBanners,
  demoCoupons,
  demoSettings,
} from './data';
import { Product, Category } from '@/types';
import { cloudGetJson, cloudSetJson } from '@/lib/cloud/sync';

const CUSTOM_CATALOG_KEY = 'santo_antonio_custom_catalog_v1';
const REMOVED_IDS_KEY = 'santo_antonio_removed_product_ids_v1';
const CLOUD_CATALOG_META_KEY = 'sa_catalog_meta_v1';
const CLOUD_ITEM_PREFIX = 'sa_prod_';

export const CATALOG_UPDATED_EVENT = 'santo_antonio_catalog_updated';

export interface CloudCatalogMeta {
  customIds: string[];
  removedIds: string[];
  updatedAt: string;
}

/**
 * Todos os produtos de exemplo foram removidos.
 * O catálogo exibe exclusivamente os produtos reais cadastrados pelo Administrador.
 */
export const getBaseDemoProducts = (): Product[] => {
  return [];
};

function readCustomProducts(): Product[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(CUSTOM_CATALOG_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((p: Product) => !p.is_demo) : [];
  } catch {
    return [];
  }
}

function writeCustomProducts(products: Product[]) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(CUSTOM_CATALOG_KEY, JSON.stringify(products));
  } catch (e) {
    console.warn('localStorage writeCustomProducts warning:', e);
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

export const getDemoProducts = (): Product[] => {
  if (typeof window === 'undefined') return [];
  const custom = readCustomProducts();
  const removed = readRemovedIds();
  return custom.filter((p) => !p.is_demo && !removed.has(p.id));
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

async function syncMetaToCloud(custom: Product[], removed: Set<string>): Promise<boolean> {
  const meta: CloudCatalogMeta = {
    customIds: custom.map((p) => p.id),
    removedIds: Array.from(removed),
    updatedAt: new Date().toISOString(),
  };
  return await cloudSetJson(CLOUD_CATALOG_META_KEY, meta);
}

async function syncProductItemToCloud(product: Product): Promise<boolean> {
  const safeId = product.id.replace(/[^a-zA-Z0-9_-]/g, '_');
  return await cloudSetJson(`${CLOUD_ITEM_PREFIX}${safeId}`, product);
}

let cloudSyncInFlight: Promise<Product[]> | null = null;

export const demoStore = {
  getProducts: () => getDemoProducts(),
  getProductBySlug: (slug: string) => getDemoProducts().find((p) => p.slug === slug),
  getCategories: () => getDemoCategories(),
  getMainCategories: () => demoCategories.filter((c) => !c.parent),
  getBanners: () => demoBanners,
  getReviews: (slug?: string) => demoReviews.filter((r) => !slug || r.product === slug),
  getSettings: () => demoSettings,
  getCoupons: () => demoCoupons,

  /**
   * Busca os produtos reais cadastrados no Firebase Cloud Firestore
   * para exibir em qualquer celular ou computador.
   */
  syncFromCloud: async (): Promise<Product[]> => {
    if (typeof window === 'undefined') return [];
    if (cloudSyncInFlight) return cloudSyncInFlight;

    cloudSyncInFlight = (async () => {
      try {
        const meta = await cloudGetJson<CloudCatalogMeta>(CLOUD_CATALOG_META_KEY);
        if (!meta) return getDemoProducts();

        const localCustom = readCustomProducts();
        const localMap = new Map<string, Product>(localCustom.map((p) => [p.id, p]));

        const fetchedProducts = await Promise.all(
          (meta.customIds || []).map(async (id) => {
            // Ignora antigos overrides de demo se houver
            if (id.startsWith('demo-')) return null;
            const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '_');
            const remoteProd = await cloudGetJson<Product>(`${CLOUD_ITEM_PREFIX}${safeId}`);
            return remoteProd || localMap.get(id) || null;
          })
        );

        const validCustom = fetchedProducts.filter(
          (p): p is Product => p !== null && !p.is_demo
        );
        writeCustomProducts(validCustom);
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
   * Cadastra um novo produto ou atualiza um existente, salvando localmente e no Cloud Firestore.
   */
  saveProduct: async (product: Product): Promise<Product[]> => {
    const cleanProduct: Product = { ...product, is_demo: false };
    if (typeof window !== 'undefined') {
      const current = readCustomProducts();
      const existingIdx = current.findIndex((p) => p.id === cleanProduct.id);
      let updated: Product[];
      if (existingIdx >= 0) {
        updated = [...current];
        updated[existingIdx] = cleanProduct;
      } else {
        updated = [cleanProduct, ...current];
      }
      writeCustomProducts(updated);

      const removed = readRemovedIds();
      if (removed.has(cleanProduct.id)) {
        removed.delete(cleanProduct.id);
        writeRemovedIds(removed);
      }

      notifyCatalogUpdated();
      await Promise.all([
        syncProductItemToCloud(cleanProduct),
        syncMetaToCloud(updated, removed),
      ]);
    }
    return getDemoProducts();
  },

  addCustomProduct: (product: Product): Product[] => {
    const cleanProduct: Product = { ...product, is_demo: false };
    if (typeof window !== 'undefined') {
      const current = readCustomProducts();
      const updated = [cleanProduct, ...current.filter((p) => p.id !== cleanProduct.id)];
      writeCustomProducts(updated);
      const removed = readRemovedIds();
      notifyCatalogUpdated();
      void Promise.all([
        syncProductItemToCloud(cleanProduct),
        syncMetaToCloud(updated, removed),
      ]);
    }
    return getDemoProducts();
  },

  bulkAddProducts: async (newProducts: Product[]): Promise<Product[]> => {
    const cleanNew = newProducts.map((p) => ({ ...p, is_demo: false }));
    if (typeof window !== 'undefined' && cleanNew.length > 0) {
      const current = readCustomProducts();
      const newIds = new Set(cleanNew.map((p) => p.id));
      const updated = [...cleanNew, ...current.filter((p) => !newIds.has(p.id))];
      writeCustomProducts(updated);
      const removed = readRemovedIds();
      notifyCatalogUpdated();

      await Promise.all([
        ...cleanNew.map((p) => syncProductItemToCloud(p)),
        syncMetaToCloud(updated, removed),
      ]);
    }
    return getDemoProducts();
  },

  deleteProduct: (id: string): Product[] => {
    if (typeof window !== 'undefined') {
      const current = readCustomProducts().filter((p) => p.id !== id);
      writeCustomProducts(current);
      const removed = readRemovedIds();
      removed.add(id);
      writeRemovedIds(removed);
      notifyCatalogUpdated();
      void syncMetaToCloud(current, removed);
    }
    return getDemoProducts();
  },

  removeDemoProducts: (): Product[] => {
    return getDemoProducts();
  },

  restoreDemoProducts: (): Product[] => {
    return getDemoProducts();
  },
};
