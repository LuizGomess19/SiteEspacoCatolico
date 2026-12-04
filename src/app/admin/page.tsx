'use client';

import React, { useState, useEffect, useRef } from 'react';
import { demoStore, CATALOG_UPDATED_EVENT } from '@/lib/demo/service';
import { Product, Category } from '@/types';
import { useAuth, CustomerOrder } from '@/context/AuthContext';
import {
  fetchAllStoreOrdersFromCloud,
  updateStoreOrderInCloud,
} from '@/lib/cloud/sync';
import Link from 'next/link';
import {
  Plus,
  Trash2,
  Sparkles,
  Building2,
  QrCode,
  CreditCard,
  FileText,
  CheckCircle2,
  ShieldCheck,
  Lock,
  Upload,
  Pencil,
  Cloud,
  FileSpreadsheet,
  Search,
  Image as ImageIcon,
  ExternalLink,
  X,
  ShoppingBag,
  MapPin,
  User as UserIcon,
  Phone,
  Mail,
  Clock,
  XCircle,
  Copy,
  Check,
  RefreshCw,
  Truck,
  Package,
  AlertCircle,
  Eye,
  EyeOff,
} from 'lucide-react';
import { createSicrediPayment } from '@/lib/sicredi/client';
import { SicrediPaymentMethod, SicrediPaymentResponse } from '@/lib/sicredi/types';
import { SicrediPaymentResultCard } from '@/components/SicrediPaymentWidgets';

const SICREDI_ADMIN_SETTINGS_KEY = 'santo_antonio_sicredi_admin_config';

const ORDER_STATUS_META: Record<
  CustomerOrder['status'],
  { label: string; isPaid: boolean; badgeClass: string }
> = {
  awaiting_payment: {
    label: 'NÃO PAGO (Aguardando Pagamento)',
    isPaid: false,
    badgeClass: 'bg-amber-100 border-amber-400 text-amber-900',
  },
  paid: {
    label: 'PAGO (Pagamento Confirmado)',
    isPaid: true,
    badgeClass: 'bg-emerald-100 border-emerald-500 text-emerald-900',
  },
  preparing: {
    label: 'PAGO • Em Preparação',
    isPaid: true,
    badgeClass: 'bg-blue-100 border-blue-400 text-blue-900',
  },
  shipped: {
    label: 'PAGO • Enviado ao Cliente',
    isPaid: true,
    badgeClass: 'bg-indigo-100 border-indigo-400 text-indigo-900',
  },
  delivered: {
    label: 'PAGO • Entregue',
    isPaid: true,
    badgeClass: 'bg-emerald-100 border-emerald-600 text-emerald-900',
  },
  cancelled: {
    label: 'CANCELADO (Não Pago)',
    isPaid: false,
    badgeClass: 'bg-red-100 border-red-400 text-red-800',
  },
};

function formatPaymentMethodLabel(method: CustomerOrder['paymentMethod']): string {
  if (method === 'pix') return 'PIX Sicredi';
  if (method === 'credit_card' || method === 'credit') return 'Cartão de Crédito';
  if (method === 'debit_card') return 'Cartão de Débito';
  if (method === 'boleto') return 'Boleto Híbrido (748)';
  return method;
}

/**
 * Redimensiona e comprime uma imagem enviada do computador/celular para JPEG otimizado (~20-35KB),
 * permitindo salvar fotos reais diretamente no Cloud Firestore e carregar instantaneamente no site.
 */
async function compressImageFileToDataUrl(
  file: File,
  maxSize = 520,
  quality = 0.78
): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Falha ao ler o arquivo de imagem.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Formato de imagem inválido.'));
      img.onload = () => {
        let width = img.width;
        let height = img.height;
        if (width > height) {
          if (width > maxSize) {
            height = Math.round((height * maxSize) / width);
            width = maxSize;
          }
        } else {
          if (height > maxSize) {
            width = Math.round((width * maxSize) / height);
            height = maxSize;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Não foi possível processar a imagem.'));
          return;
        }
        ctx.fillStyle = '#FAF4EB';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        resolve(dataUrl);
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  });
}

export default function AdminPage() {
  const { user, loading, isAdmin, loginWithEmail, elevateToAdmin, logout } = useAuth();
  const [tab, setTab] = useState<'orders' | 'products' | 'dashboard' | 'sicredi' | 'categories'>(
    'products'
  );

  // Login direto de Administrador na própria página /admin
  const [adminLoginEmail, setAdminLoginEmail] = useState('admin@santoantonio.com');
  const [adminLoginPassword, setAdminLoginPassword] = useState('');
  const [showAdminPass, setShowAdminPass] = useState(false);
  const [adminAuthLoading, setAdminAuthLoading] = useState(false);
  const [adminAuthError, setAdminAuthError] = useState<string | null>(null);
  const [adminPinInput, setAdminPinInput] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);

  // Catálogo de Produtos (somente produtos reais)
  const [productsList, setProductsList] = useState<Product[]>([]);
  const [categoriesList] = useState<Category[]>(demoStore.getCategories());
  const [formFeedback, setFormFeedback] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [syncingCloud, setSyncingCloud] = useState(false);

  // Vendas / Pedidos da Loja (sincronizados na nuvem)
  const [storeOrders, setStoreOrders] = useState<CustomerOrder[]>([]);
  const [loadingOrders, setLoadingOrders] = useState(false);
  const [orderFilter, setOrderFilter] = useState<'all' | 'paid' | 'unpaid' | 'shipped' | 'cancelled'>('all');
  const [orderSearch, setOrderSearch] = useState('');
  const [updatingOrderId, setUpdatingOrderId] = useState<string | null>(null);
  const [trackingDrafts, setTrackingDrafts] = useState<Record<string, string>>({});
  const [copiedAddrId, setCopiedAddrId] = useState<string | null>(null);

  // Filtro e busca de produtos no Admin
  const [adminSearch, setAdminSearch] = useState('');
  const [adminCategoryFilter, setAdminCategoryFilter] = useState('all');

  // Formulário de Cadastro / Edição de Produto
  const [showProductModal, setShowProductModal] = useState(false);
  const [editingProductId, setEditingProductId] = useState<string | null>(null);
  const [prodName, setProdName] = useState('');
  const [prodPrice, setProdPrice] = useState('');
  const [prodPromoPrice, setProdPromoPrice] = useState('');
  const [prodCategory, setProdCategory] = useState(categoriesList[0]?.slug || 'imagens-sacras');
  const [prodStock, setProdStock] = useState('15');
  const [prodMaterial, setProdMaterial] = useState('');
  const [prodVariantsText, setProdVariantsText] = useState('');
  const [prodImageUrl, setProdImageUrl] = useState('');
  const [prodShortDesc, setProdShortDesc] = useState('');
  const [prodDesc, setProdDesc] = useState('');
  const [prodFeatured, setProdFeatured] = useState(true);
  const [prodIsNew, setProdIsNew] = useState(true);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [savingProduct, setSavingProduct] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Importação em Massa
  const [showBulkModal, setShowBulkModal] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [importingBulk, setImportingBulk] = useState(false);

  // Configurações das APIs da Sicredi no Painel Admin
  const [sicrediEnv, setSicrediEnv] = useState<'sandbox' | 'production'>('sandbox');
  const [pixChave, setPixChave] = useState('financeiro@espacocatolicosantoantonio.com.br');
  const [pixClientId, setPixClientId] = useState('');
  const [pixClientSecret, setPixClientSecret] = useState('');
  const [cooperativa, setCooperativa] = useState('0101');
  const [posto, setPosto] = useState('02');
  const [codigoBeneficiario, setCodigoBeneficiario] = useState('12345');
  const [cobrancaApiKey, setCobrancaApiKey] = useState('');
  const [codigoAcesso, setCodigoAcesso] = useState('');
  const [ecommerceMerchantId, setEcommerceMerchantId] = useState('');
  const [ecommerceMerchantKey, setEcommerceMerchantKey] = useState('');
  const [savedSicrediMsg, setSavedSicrediMsg] = useState<string | null>(null);

  // Simulador de Teste Rápido Sicredi
  const [testResult, setTestResult] = useState<SicrediPaymentResponse | null>(null);
  const [testingMethod, setTestingMethod] = useState(false);

  const loadAllStoreOrders = async () => {
    setLoadingOrders(true);
    try {
      const list = await fetchAllStoreOrdersFromCloud();
      setStoreOrders(list);
      const drafts: Record<string, string> = {};
      for (const o of list) {
        if (o.trackingCode) drafts[o.id] = o.trackingCode;
      }
      setTrackingDrafts((prev) => ({ ...drafts, ...prev }));
    } finally {
      setLoadingOrders(false);
    }
  };

  useEffect(() => {
    setProductsList(demoStore.getProducts());

    const handleCatalogUpdate = () => {
      setProductsList(demoStore.getProducts());
    };
    window.addEventListener(CATALOG_UPDATED_EVENT, handleCatalogUpdate);

    // Sincroniza catálogo salvo na nuvem Firebase Cloud Firestore
    setSyncingCloud(true);
    demoStore
      .syncFromCloud()
      .then((list) => setProductsList(list))
      .finally(() => setSyncingCloud(false));

    try {
      const raw = localStorage.getItem(SICREDI_ADMIN_SETTINGS_KEY);
      if (raw) {
        const cfg = JSON.parse(raw);
        if (cfg.sicrediEnv) setSicrediEnv(cfg.sicrediEnv);
        if (cfg.pixChave) setPixChave(cfg.pixChave);
        if (cfg.pixClientId) setPixClientId(cfg.pixClientId);
        if (cfg.cooperativa) setCooperativa(cfg.cooperativa);
        if (cfg.posto) setPosto(cfg.posto);
        if (cfg.codigoBeneficiario) setCodigoBeneficiario(cfg.codigoBeneficiario);
        if (cfg.ecommerceMerchantId) setEcommerceMerchantId(cfg.ecommerceMerchantId);
      }
    } catch {}

    return () => {
      window.removeEventListener(CATALOG_UPDATED_EVENT, handleCatalogUpdate);
    };
  }, []);

  useEffect(() => {
    if (user && isAdmin) {
      void loadAllStoreOrders();
    }
  }, [user, isAdmin]);

  if (loading) {
    return (
      <div className="max-w-xl mx-auto px-4 py-20 text-center text-xs text-[#5C3824]">
        Verificando credenciais de administrador...
      </div>
    );
  }

  // =========================================================================
  // TELA DE LOGIN DO ADMINISTRADOR (ACESSO DIRETO COM SENHA admin1234)
  // =========================================================================
  if (!user || !isAdmin) {
    const handleDirectAdminLogin = async (e: React.FormEvent) => {
      e.preventDefault();
      setAdminAuthError(null);
      setAdminAuthLoading(true);
      const res = await loginWithEmail(adminLoginEmail, adminLoginPassword, true, adminLoginPassword);
      setAdminAuthLoading(false);
      if (!res.ok) {
        setAdminAuthError(res.error || 'Usuário ou senha de administrador inválidos.');
      } else if (res.user?.role !== 'admin') {
        setAdminAuthError('Esta conta não possui permissão de administrador.');
      }
    };

    const handleUnlockAdmin = async (e: React.FormEvent) => {
      e.preventDefault();
      setPinError(null);
      const res = await elevateToAdmin(adminPinInput);
      if (!res.ok) {
        setPinError(res.error || 'Senha/Chave de Administrador inválida.');
      }
    };

    return (
      <div className="max-w-lg mx-auto px-4 py-14">
        <div className="glass-card p-7 sm:p-10 rounded-3xl border-2 border-[#6B4226]/35 shadow-xl space-y-6">
          <div className="text-center">
            <div className="w-16 h-16 rounded-full bg-[#EFE2D0] border-2 border-[#6B4226]/40 text-[#3E2415] flex items-center justify-center mx-auto mb-3 shadow-sm">
              <Lock className="w-7 h-7 text-[#6B4226]" />
            </div>
            <span className="text-[11px] font-bold uppercase tracking-widest text-[#6B4226]">
              Painel Administrativo • Santo Antônio
            </span>
            <h1 className="text-2xl font-serif font-bold text-[#3E2415] mt-1">
              Acesso da Conta Admin
            </h1>
            <p className="text-xs text-[#5C3824] mt-1.5 leading-relaxed">
              Entre com a conta de administrador para cadastrar produtos com foto, título e preço e
              acompanhar todas as vendas, pagamentos e endereços de entrega.
            </p>
          </div>

          {adminAuthError && (
            <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{adminAuthError}</span>
            </div>
          )}

          <form onSubmit={handleDirectAdminLogin} className="space-y-4">
            <div>
              <label className="block text-xs font-bold text-[#3E2415] mb-1">
                Usuário / E-mail do Admin
              </label>
              <input
                type="text"
                required
                placeholder="admin@santoantonio.com ou admin"
                value={adminLoginEmail}
                onChange={(e) => setAdminLoginEmail(e.target.value)}
                className="w-full bg-[#FAF4EB] border border-[#8B5E3C]/35 text-[#2C1A10] rounded-xl p-3 text-xs sm:text-sm focus:outline-hidden focus:border-[#6B4226]"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-[#3E2415] mb-1">
                Senha do Administrador
              </label>
              <div className="relative">
                <input
                  type={showAdminPass ? 'text' : 'password'}
                  required
                  placeholder="Digite a senha do admin"
                  value={adminLoginPassword}
                  onChange={(e) => setAdminLoginPassword(e.target.value)}
                  className="w-full bg-[#FAF4EB] border border-[#8B5E3C]/35 text-[#2C1A10] rounded-xl p-3 pr-10 text-xs sm:text-sm focus:outline-hidden focus:border-[#6B4226]"
                />
                <button
                  type="button"
                  onClick={() => setShowAdminPass(!showAdminPass)}
                  className="absolute right-3 top-3 text-stone-500 hover:text-[#3E2415] cursor-pointer"
                >
                  {showAdminPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={adminAuthLoading}
              className="w-full bg-[#6B4226] hover:bg-[#3E2415] disabled:opacity-60 text-[#FAF4EB] font-extrabold py-3.5 rounded-xl text-xs uppercase tracking-wider shadow-md transition cursor-pointer"
            >
              {adminAuthLoading ? 'Entrando...' : 'Entrar no Painel Administrativo'}
            </button>
          </form>

          {user && !isAdmin && (
            <div className="pt-4 border-t border-[#8B5E3C]/20 space-y-3">
              <p className="text-[11px] text-[#5C3824]">
                Você está conectado como cliente (<strong>{user.email}</strong>). Você também pode
                liberar sua conta atual digitando a senha/chave do lojista abaixo:
              </p>
              <form onSubmit={handleUnlockAdmin} className="flex gap-2">
                <input
                  type="password"
                  required
                  placeholder="Chave do lojista"
                  value={adminPinInput}
                  onChange={(e) => setAdminPinInput(e.target.value)}
                  className="flex-1 bg-[#FAF4EB] border border-[#8B5E3C]/35 text-[#2C1A10] rounded-xl px-3 py-2 text-xs focus:outline-hidden focus:border-[#6B4226]"
                />
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-[#EFE2D0] hover:bg-[#6B4226] text-[#3E2415] hover:text-white border border-[#6B4226]/40 text-xs font-bold transition cursor-pointer"
                >
                  Liberar
                </button>
              </form>
              {pinError && <p className="text-xs text-red-600 font-semibold">{pinError}</p>}
            </div>
          )}
        </div>
      </div>
    );
  }

  // =========================================================================
  // AÇÕES DE PRODUTOS
  // =========================================================================
  const openNewProductForm = () => {
    setEditingProductId(null);
    setProdName('');
    setProdPrice('');
    setProdPromoPrice('');
    setProdCategory(categoriesList[0]?.slug || 'imagens-sacras');
    setProdStock('15');
    setProdMaterial('');
    setProdVariantsText('');
    setProdImageUrl('');
    setProdShortDesc('');
    setProdDesc('');
    setProdFeatured(true);
    setProdIsNew(true);
    setFormError(null);
    setShowProductModal(true);
  };

  const openEditProductForm = (p: Product) => {
    setEditingProductId(p.id);
    setProdName(p.name);
    setProdPrice(String(p.price));
    setProdPromoPrice(p.promo_price ? String(p.promo_price) : '');
    setProdCategory(p.category_slug || categoriesList[0]?.slug || 'imagens-sacras');
    setProdStock(String(p.stock ?? 10));
    setProdMaterial(p.material || '');
    setProdVariantsText(p.variants?.map((v) => v.name).join(', ') || '');
    setProdImageUrl(p.images?.[0] || '');
    setProdShortDesc(p.short_description || '');
    setProdDesc(p.description || '');
    setProdFeatured(Boolean(p.is_featured));
    setProdIsNew(Boolean(p.is_new));
    setFormError(null);
    setShowProductModal(true);
  };

  const handlePhotoFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFormError(null);
    setUploadingPhoto(true);
    try {
      const compressedDataUrl = await compressImageFileToDataUrl(file, 520, 0.78);
      setProdImageUrl(compressedDataUrl);
    } catch (err: any) {
      setFormError(err?.message || 'Não foi possível carregar a foto selecionada.');
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!prodName.trim() || !prodPrice) {
      setFormError('Preencha o título e o preço do produto.');
      return;
    }

    const parsedPrice = parseFloat(String(prodPrice).replace(',', '.'));
    if (Number.isNaN(parsedPrice) || parsedPrice <= 0) {
      setFormError('Informe um preço válido maior que zero.');
      return;
    }

    let parsedPromo: number | null = null;
    if (prodPromoPrice.trim()) {
      const pPromo = parseFloat(String(prodPromoPrice).replace(',', '.'));
      if (!Number.isNaN(pPromo) && pPromo > 0 && pPromo < parsedPrice) {
        parsedPromo = pPromo;
      }
    }

    const cleanImg = prodImageUrl.trim();
    if (cleanImg && !/^https:\/\//i.test(cleanImg) && !/^data:image\//i.test(cleanImg)) {
      setFormError(
        'Envie uma foto do seu computador/celular ou informe um link começando com https://'
      );
      return;
    }

    const existingProd = editingProductId
      ? productsList.find((p) => p.id === editingProductId)
      : undefined;

    const baseSlug = prodName
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');

    const parsedStock = Math.max(0, parseInt(prodStock, 10) || 10);
    const variantNames = prodVariantsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const productToSave: Product = {
      id: existingProd ? existingProd.id : `custom-${Date.now()}`,
      name: prodName.trim(),
      slug: existingProd ? existingProd.slug : `${baseSlug}-${Date.now().toString().slice(-4)}`,
      price: parsedPrice,
      promo_price: parsedPromo,
      stock: parsedStock,
      short_description: prodShortDesc.trim() || prodDesc.trim().slice(0, 120),
      description:
        prodDesc.trim() ||
        prodShortDesc.trim() ||
        `${prodName.trim()} — artigo religioso oficial da loja Santo Antônio.`,
      category_slug: prodCategory,
      material: prodMaterial.trim() || undefined,
      variant_label:
        variantNames.length > 0 ? 'Opção / Tamanho' : existingProd?.variant_label || undefined,
      variants:
        variantNames.length > 0
          ? variantNames.map((vName, idx) => ({
              id: `var-${Date.now()}-${idx}`,
              name: vName,
              stock: parsedStock,
            }))
          : existingProd?.variants,
      images: cleanImg ? [cleanImg] : [],
      is_featured: prodFeatured,
      is_new: prodIsNew,
      is_demo: false,
      rating_avg: existingProd?.rating_avg || 5.0,
      rating_count: existingProd?.rating_count || 1,
      sales_count: existingProd?.sales_count || 0,
    };

    setSavingProduct(true);
    const updated = await demoStore.saveProduct(productToSave);
    setProductsList(updated);
    setSavingProduct(false);
    setShowProductModal(false);

    setFormFeedback(
      editingProductId
        ? `Produto "${productToSave.name}" atualizado e salvo na nuvem!`
        : `Produto "${productToSave.name}" publicado na loja! Já está visível para seus clientes.`
    );
    setTimeout(() => setFormFeedback(null), 5000);
  };

  const handleBulkImport = async (e: React.FormEvent) => {
    e.preventDefault();
    const lines = bulkText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);

    if (lines.length === 0) return;

    const toImport: Product[] = [];
    lines.forEach((line, idx) => {
      const parts = line.split(';').map((p) => p.trim());
      const name = parts[0];
      if (!name) return;
      const rawPrice = parseFloat((parts[1] || '49.90').replace('R$', '').replace(',', '.').trim());
      const price = Number.isNaN(rawPrice) || rawPrice <= 0 ? 49.9 : rawPrice;
      const catInput = (parts[2] || 'imagens-sacras').toLowerCase().trim();
      const matchedCat =
        categoriesList.find(
          (c) => c.slug === catInput || c.name.toLowerCase().includes(catInput)
        )?.slug || 'imagens-sacras';
      const stock = Math.max(1, parseInt(parts[3] || '15', 10) || 15);
      const material = parts[4] || undefined;
      const imageUrl = parts[5] && /^https:\/\//i.test(parts[5]) ? [parts[5]] : [];

      const slug = `${name
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)/g, '')}-${Date.now().toString().slice(-3)}${idx}`;

      toImport.push({
        id: `custom-${Date.now()}-${idx}`,
        name,
        slug,
        price,
        stock,
        category_slug: matchedCat,
        material,
        description: `${name} — artigo religioso oficial da loja Santo Antônio.`,
        short_description: `${name}${material ? ` em ${material}` : ''}.`,
        images: imageUrl,
        is_featured: true,
        is_new: true,
        is_demo: false,
        rating_avg: 5,
        rating_count: 1,
      });
    });

    if (toImport.length === 0) return;

    setImportingBulk(true);
    const updated = await demoStore.bulkAddProducts(toImport);
    setProductsList(updated);
    setImportingBulk(false);
    setBulkText('');
    setShowBulkModal(false);
    setFormFeedback(`${toImport.length} produto(s) importado(s) e publicado(s) na nuvem!`);
    setTimeout(() => setFormFeedback(null), 5000);
  };

  const handleManualCloudSync = async () => {
    setSyncingCloud(true);
    const updated = await demoStore.syncFromCloud();
    setProductsList(updated);
    setSyncingCloud(false);
    setFormFeedback('Catálogo sincronizado com a nuvem Firebase!');
    setTimeout(() => setFormFeedback(null), 3500);
  };

  const handleDeleteProduct = (id: string) => {
    if (confirm('Tem certeza que deseja excluir este produto da loja?')) {
      const updated = demoStore.deleteProduct(id);
      setProductsList(updated);
      setFormFeedback('Produto excluído e sincronizado na nuvem.');
      setTimeout(() => setFormFeedback(null), 3500);
    }
  };

  // =========================================================================
  // AÇÕES DE PEDIDOS / VENDAS
  // =========================================================================
  const handleUpdateOrderStatus = async (
    orderId: string,
    newStatus: CustomerOrder['status']
  ) => {
    setUpdatingOrderId(orderId);
    const updated = await updateStoreOrderInCloud(orderId, { status: newStatus });
    if (updated) {
      setStoreOrders((prev) => prev.map((o) => (o.id === orderId ? updated : o)));
      setFormFeedback(
        `Status do pedido #${updated.orderNumber} atualizado para: ${ORDER_STATUS_META[newStatus].label}`
      );
      setTimeout(() => setFormFeedback(null), 4000);
    }
    setUpdatingOrderId(null);
  };

  const handleSaveTrackingCode = async (orderId: string) => {
    const code = (trackingDrafts[orderId] || '').trim().toUpperCase();
    setUpdatingOrderId(orderId);
    const updated = await updateStoreOrderInCloud(orderId, {
      trackingCode: code || undefined,
      ...(code ? { status: 'shipped' as const } : {}),
    });
    if (updated) {
      setStoreOrders((prev) => prev.map((o) => (o.id === orderId ? updated : o)));
      setFormFeedback(
        code
          ? `Código de rastreio ${code} salvo no pedido #${updated.orderNumber}!`
          : `Código de rastreio atualizado no pedido #${updated.orderNumber}.`
      );
      setTimeout(() => setFormFeedback(null), 4000);
    }
    setUpdatingOrderId(null);
  };

  const handleCopyAddress = (order: CustomerOrder) => {
    const full = `${order.customer.name}\n${order.address.street}, ${order.address.number}${
      order.address.complement ? ` - ${order.address.complement}` : ''
    }\n${order.address.district} - ${order.address.city}/${order.address.state}\nCEP: ${
      order.address.cep
    }\nTel: ${order.customer.phone || 'Não informado'} | CPF: ${order.customer.cpf || '-'}`;
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(full);
    }
    setCopiedAddrId(order.id);
    setTimeout(() => setCopiedAddrId(null), 2500);
  };

  // =========================================================================
  // CONFIGURAÇÃO & TESTE SICREDI
  // =========================================================================
  const handleSaveSicrediConfig = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      localStorage.setItem(
        SICREDI_ADMIN_SETTINGS_KEY,
        JSON.stringify({
          sicrediEnv,
          pixChave,
          pixClientId,
          cooperativa,
          posto,
          codigoBeneficiario,
          ecommerceMerchantId,
        })
      );
      setSavedSicrediMsg(
        'Configurações públicas da API Sicredi (Banco 748) salvas! Chaves secretas de produção devem ser definidas nas variáveis de ambiente da Vercel.'
      );
      setTimeout(() => setSavedSicrediMsg(null), 5000);
    } catch {}
  };

  const handleTestSicrediApi = async (method: SicrediPaymentMethod) => {
    setTestingMethod(true);
    const res = await createSicrediPayment({
      orderNumber: `TESTE-${Math.floor(1000 + Math.random() * 9000)}`,
      amount: 149.9,
      method,
      customer: {
        name: 'Cliente Teste Sicredi',
        email: 'teste@espacocatolicosantoantonio.com.br',
        cpfCnpj: '123.456.789-00',
        phone: '(31) 99999-0000',
        address: {
          cep: '30140-071',
          street: 'Av. Brasil',
          number: '1000',
          district: 'Funcionários',
          city: 'Belo Horizonte',
          state: 'MG',
        },
      },
      card:
        method === 'credit_card' || method === 'debit_card'
          ? {
              holderName: 'CLIENTE TESTE SICREDI',
              number: '6042017480001234',
              expiryMonth: '12',
              expiryYear: '30',
              cvv: '748',
              installments: method === 'debit_card' ? 1 : 3,
            }
          : undefined,
    });
    setTestResult(res);
    setTestingMethod(false);
  };

  // =========================================================================
  // MÉTRICAS REAIS DE VENDAS E FILTROS
  // =========================================================================
  const paidOrders = storeOrders.filter((o) =>
    ['paid', 'preparing', 'shipped', 'delivered'].includes(o.status)
  );
  const unpaidOrders = storeOrders.filter((o) => o.status === 'awaiting_payment');
  const totalPaidRevenue = paidOrders.reduce((acc, o) => acc + (Number(o.total) || 0), 0);
  const totalPendingRevenue = unpaidOrders.reduce((acc, o) => acc + (Number(o.total) || 0), 0);
  const totalUnitsSold = storeOrders
    .filter((o) => o.status !== 'cancelled')
    .reduce(
      (acc, o) => acc + (o.items || []).reduce((s, item) => s + (Number(item.quantity) || 1), 0),
      0
    );

  const filteredOrders = storeOrders.filter((o) => {
    if (orderFilter === 'paid' && !['paid', 'preparing', 'shipped', 'delivered'].includes(o.status)) {
      return false;
    }
    if (orderFilter === 'unpaid' && o.status !== 'awaiting_payment') {
      return false;
    }
    if (orderFilter === 'shipped' && !['preparing', 'shipped', 'delivered'].includes(o.status)) {
      return false;
    }
    if (orderFilter === 'cancelled' && o.status !== 'cancelled') {
      return false;
    }
    if (orderSearch.trim()) {
      const q = orderSearch.toLowerCase();
      const hitOrder =
        o.orderNumber.toLowerCase().includes(q) ||
        o.customer.name.toLowerCase().includes(q) ||
        o.customer.email.toLowerCase().includes(q) ||
        (o.customer.cpf || '').toLowerCase().includes(q) ||
        (o.customer.phone || '').toLowerCase().includes(q) ||
        (o.address.city || '').toLowerCase().includes(q) ||
        o.items.some((i) => i.productName.toLowerCase().includes(q));
      if (!hitOrder) return false;
    }
    return true;
  });

  const filteredAdminProducts = productsList.filter((p) => {
    const matchesCat =
      adminCategoryFilter === 'all' || p.category_slug === adminCategoryFilter;
    const matchesQuery =
      !adminSearch.trim() ||
      p.name.toLowerCase().includes(adminSearch.toLowerCase()) ||
      (p.category_slug || '').toLowerCase().includes(adminSearch.toLowerCase()) ||
      (p.material || '').toLowerCase().includes(adminSearch.toLowerCase());
    return matchesCat && matchesQuery;
  });

  const inputClass =
    'w-full bg-[#FAF4EB] border border-[#8B5E3C]/30 text-[#2C1A10] rounded-xl p-2.5 text-xs focus:outline-hidden focus:border-[#6B4226]';

  return (
    <div className="max-w-7xl mx-auto px-4 py-10">
      {/* Cabeçalho do Painel Admin */}
      <div className="glass-card rounded-2xl p-6 mb-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4 border border-[#8B5E3C]/30">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold tracking-[0.26em] text-[#6B4226] uppercase flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-[#6B4226]" /> Painel Admin • Santo Antônio
            </span>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#EFE2D0] border border-[#6B4226]/35 text-[10px] font-bold text-[#3E2415]">
              <Cloud className="w-3 h-3 text-[#6B4226]" />
              {syncingCloud ? 'Sincronizando Nuvem...' : 'Conectado na Nuvem'}
            </span>
          </div>
          <h1 className="text-2xl sm:text-4xl font-serif font-bold text-sacred-shimmer mt-1">
            Administração da Loja
          </h1>
          <p className="text-xs text-[#5C3824] mt-0.5">
            Conectado como <strong>{user.email}</strong> •{' '}
            <button
              type="button"
              onClick={logout}
              className="text-red-700 hover:underline font-bold cursor-pointer"
            >
              Sair da Conta Admin
            </button>
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {[
            { id: 'products', label: `📦 Produtos (${productsList.length})` },
            { id: 'orders', label: `🛒 Vendas / Pedidos (${storeOrders.length})` },
            { id: 'dashboard', label: 'Visão Geral' },
            { id: 'sicredi', label: 'Sicredi (748)' },
            { id: 'categories', label: 'Categorias' },
          ].map((t) => (
            <button
              key={t.id}
              onClick={() => {
                setTab(t.id as typeof tab);
                if (t.id === 'orders') void loadAllStoreOrders();
              }}
              className={`px-4 py-2.5 rounded-full text-xs font-bold uppercase tracking-wider transition cursor-pointer ${
                tab === t.id
                  ? 'bg-[#6B4226] text-[#FAF4EB] shadow-sm'
                  : 'bg-[#FAF4EB] border border-[#8B5E3C]/30 text-[#3E2415] hover:bg-[#EFE2D0]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {formFeedback && (
        <div className="mb-6 p-4 rounded-2xl bg-[#EFE2D0] border-2 border-[#6B4226] text-[#3E2415] text-xs font-bold flex items-center justify-between gap-3 shadow-sm">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-[#6B4226] shrink-0" />
            <span>{formFeedback}</span>
          </div>
          <button
            type="button"
            onClick={() => setFormFeedback(null)}
            className="text-stone-500 hover:text-[#3E2415] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* =====================================================================
          ABA 1: PAINEL DE VENDAS E PEDIDOS REALIZADOS (PAGO/NÃO PAGO, ENDEREÇO E DADOS DO CLIENTE)
      ===================================================================== */}
      {tab === 'orders' && (
        <div className="space-y-6">
          {/* Cards de Resumo Real de Vendas */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="glass-card p-5 rounded-2xl border border-[#8B5E3C]/30">
              <span className="text-xs font-semibold text-[#5C3824]">Total de Pedidos</span>
              <div className="text-3xl font-extrabold text-[#3E2415] mt-1">
                {storeOrders.length}
              </div>
              <span className="text-[11px] text-[#6B4226] font-bold mt-1 block">
                {totalUnitsSold} unidade(s) vendida(s)
              </span>
            </div>

            <div className="glass-card p-5 rounded-2xl border-2 border-emerald-500/40 bg-emerald-50/40">
              <span className="text-xs font-bold text-emerald-800 flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4" /> Pedidos PAGOS
              </span>
              <div className="text-3xl font-extrabold text-emerald-900 mt-1">
                {paidOrders.length}
              </div>
              <span className="text-[11px] text-emerald-800 font-bold mt-1 block">
                Recebido: R$ {totalPaidRevenue.toFixed(2).replace('.', ',')}
              </span>
            </div>

            <div className="glass-card p-5 rounded-2xl border-2 border-amber-400/50 bg-amber-50/40">
              <span className="text-xs font-bold text-amber-900 flex items-center gap-1.5">
                <Clock className="w-4 h-4" /> NÃO PAGOS (Aguardando)
              </span>
              <div className="text-3xl font-extrabold text-amber-900 mt-1">
                {unpaidOrders.length}
              </div>
              <span className="text-[11px] text-amber-800 font-bold mt-1 block">
                Pendente: R$ {totalPendingRevenue.toFixed(2).replace('.', ',')}
              </span>
            </div>

            <div className="glass-card p-5 rounded-2xl border border-[#8B5E3C]/30 flex flex-col justify-between">
              <div>
                <span className="text-xs font-semibold text-[#5C3824]">Sincronização Nuvem</span>
                <p className="text-[11px] text-[#5C3824] mt-1">
                  Clique abaixo para buscar novas compras feitas agora pelos clientes.
                </p>
              </div>
              <button
                type="button"
                onClick={loadAllStoreOrders}
                disabled={loadingOrders}
                className="mt-3 w-full bg-[#6B4226] hover:bg-[#3E2415] text-[#FAF4EB] text-xs font-extrabold py-2.5 px-4 rounded-xl flex items-center justify-center gap-2 transition cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingOrders ? 'animate-spin' : ''}`} />
                {loadingOrders ? 'Atualizando...' : 'Atualizar Pedidos'}
              </button>
            </div>
          </div>

          {/* Barra de Filtros e Busca de Pedidos */}
          <div className="glass-card p-4 rounded-2xl border border-[#8B5E3C]/25 flex flex-col lg:flex-row items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto">
              {[
                { id: 'all', label: `Todos (${storeOrders.length})` },
                { id: 'paid', label: `✅ Pagos (${paidOrders.length})` },
                { id: 'unpaid', label: `⏳ Não Pagos (${unpaidOrders.length})` },
                { id: 'shipped', label: '📦 Em Preparo / Enviados' },
                { id: 'cancelled', label: '❌ Cancelados' },
              ].map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setOrderFilter(f.id as typeof orderFilter)}
                  className={`px-3.5 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
                    orderFilter === f.id
                      ? 'bg-[#6B4226] text-[#FAF4EB]'
                      : 'bg-[#FAF4EB] text-[#3E2415] border border-[#8B5E3C]/25 hover:bg-[#EFE2D0]'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <div className="relative w-full lg:w-80">
              <input
                type="text"
                placeholder="Buscar por cliente, CPF, e-mail, produto ou #pedido..."
                value={orderSearch}
                onChange={(e) => setOrderSearch(e.target.value)}
                className="w-full bg-[#FAF4EB] border border-[#8B5E3C]/30 text-[#2C1A10] rounded-xl py-2 pl-3.5 pr-9 text-xs focus:outline-hidden focus:border-[#6B4226]"
              />
              <Search className="w-4 h-4 text-[#6B4226] absolute right-3 top-2.5" />
            </div>
          </div>

          {/* Lista Completa de Pedidos Vendidos */}
          {loadingOrders && storeOrders.length === 0 ? (
            <div className="glass-card rounded-2xl p-12 text-center text-xs text-[#5C3824]">
              Carregando vendas e pedidos da nuvem...
            </div>
          ) : filteredOrders.length === 0 ? (
            <div className="glass-card rounded-3xl p-12 text-center border border-[#8B5E3C]/25 space-y-2">
              <ShoppingBag className="w-10 h-10 text-[#6B4226]/60 mx-auto" />
              <h3 className="font-serif font-bold text-lg text-[#3E2415]">
                {storeOrders.length === 0
                  ? 'Nenhuma venda registrada ainda'
                  : 'Nenhum pedido encontrado com este filtro'}
              </h3>
              <p className="text-xs text-[#5C3824] max-w-md mx-auto">
                {storeOrders.length === 0
                  ? 'Assim que um cliente finalizar uma compra no site (via PIX, Cartão ou Boleto), o pedido aparecerá automaticamente aqui com o status de pagamento, dados do cliente e endereço completo para entrega.'
                  : 'Altere o filtro acima ou limpe a busca para ver todos os pedidos.'}
              </p>
            </div>
          ) : (
            <div className="space-y-5">
              {filteredOrders.map((order) => {
                const meta =
                  ORDER_STATUS_META[order.status] || ORDER_STATUS_META.awaiting_payment;
                const cleanWhatsapp = (order.customer.phone || '').replace(/\D/g, '');
                const isUpdating = updatingOrderId === order.id;

                return (
                  <div
                    key={order.id}
                    className="glass-card rounded-3xl border-2 border-[#8B5E3C]/30 overflow-hidden shadow-md"
                  >
                    {/* Topo do Pedido: Número, Data, Pagamento (PAGO / NÃO PAGO) e Valor Total */}
                    <div className="bg-[#EFE2D0]/80 px-5 sm:px-6 py-4 border-b border-[#8B5E3C]/25 flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-3">
                        <span className="font-mono font-extrabold text-sm sm:text-base text-[#3E2415] bg-[#FAF4EB] px-3 py-1 rounded-xl border border-[#6B4226]/30">
                          #{order.orderNumber}
                        </span>
                        <span className="text-xs text-[#5C3824] font-semibold">
                          📅 {order.createdAt}
                        </span>
                        <span className="text-xs font-bold text-[#6B4226] bg-[#FAF4EB] px-2.5 py-1 rounded-lg border border-[#8B5E3C]/25">
                          💳 {formatPaymentMethodLabel(order.paymentMethod)}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-3">
                        <span
                          className={`px-3.5 py-1.5 rounded-full text-xs font-extrabold border flex items-center gap-1.5 ${meta.badgeClass}`}
                        >
                          {meta.isPaid ? (
                            <CheckCircle2 className="w-4 h-4" />
                          ) : order.status === 'cancelled' ? (
                            <XCircle className="w-4 h-4" />
                          ) : (
                            <Clock className="w-4 h-4" />
                          )}
                          {meta.label}
                        </span>

                        <span className="text-base sm:text-lg font-extrabold text-[#3E2415]">
                          R$ {Number(order.total || 0).toFixed(2).replace('.', ',')}
                        </span>
                      </div>
                    </div>

                    {/* Corpo do Pedido em 3 Blocos: Produtos Vendidos | Dados do Cliente | Endereço de Entrega */}
                    <div className="p-5 sm:p-6 grid grid-cols-1 lg:grid-cols-3 gap-6 text-xs">
                      {/* Bloco 1: Produtos Vendidos */}
                      <div className="space-y-3">
                        <h4 className="font-serif font-bold text-sm text-[#3E2415] flex items-center gap-1.5 border-b border-[#8B5E3C]/20 pb-2">
                          <Package className="w-4 h-4 text-[#6B4226]" /> Produtos Vendidos (
                          {order.items.length})
                        </h4>
                        <div className="space-y-2">
                          {order.items.map((item, idx) => (
                            <div
                              key={idx}
                              className="p-3 rounded-xl bg-[#FAF4EB] border border-[#8B5E3C]/20 flex justify-between items-start gap-2"
                            >
                              <div>
                                <div className="font-bold text-[#3E2415]">
                                  {item.quantity}x {item.productName}
                                </div>
                                {item.variantName && (
                                  <span className="text-[11px] text-[#6B4226] font-semibold block">
                                    Opção: {item.variantName}
                                  </span>
                                )}
                                <span className="text-[11px] text-[#5C3824]">
                                  R$ {Number(item.price).toFixed(2).replace('.', ',')} un.
                                </span>
                              </div>
                              <strong className="text-[#3E2415] whitespace-nowrap">
                                R${' '}
                                {(Number(item.price) * Number(item.quantity))
                                  .toFixed(2)
                                  .replace('.', ',')}
                              </strong>
                            </div>
                          ))}
                        </div>

                        <div className="pt-2 border-t border-[#8B5E3C]/15 space-y-1 text-[11px] text-[#5C3824]">
                          <div className="flex justify-between">
                            <span>Subtotal:</span>
                            <span>
                              R$ {Number(order.subtotal || 0).toFixed(2).replace('.', ',')}
                            </span>
                          </div>
                          {order.discount && order.discount > 0 ? (
                            <div className="flex justify-between text-[#6B4226] font-bold">
                              <span>Desconto ({order.couponCode || 'Cupom'}):</span>
                              <span>
                                - R$ {Number(order.discount).toFixed(2).replace('.', ',')}
                              </span>
                            </div>
                          ) : null}
                          <div className="flex justify-between">
                            <span>Frete:</span>
                            <span>
                              {order.shipping === 0
                                ? 'GRÁTIS'
                                : `R$ ${Number(order.shipping || 0).toFixed(2).replace('.', ',')}`}
                            </span>
                          </div>
                          <div className="flex justify-between font-extrabold text-[#3E2415] text-xs pt-1">
                            <span>Total do Pedido:</span>
                            <span>R$ {Number(order.total || 0).toFixed(2).replace('.', ',')}</span>
                          </div>
                        </div>
                      </div>

                      {/* Bloco 2: Dados do Cliente */}
                      <div className="space-y-3">
                        <h4 className="font-serif font-bold text-sm text-[#3E2415] flex items-center gap-1.5 border-b border-[#8B5E3C]/20 pb-2">
                          <UserIcon className="w-4 h-4 text-[#6B4226]" /> Dados do Cliente
                        </h4>
                        <div className="p-4 rounded-xl bg-[#FAF4EB] border border-[#8B5E3C]/20 space-y-2.5 text-[#3E2415]">
                          <div>
                            <span className="text-[10px] uppercase font-bold text-[#6B4226] block">
                              Nome Completo
                            </span>
                            <strong className="text-sm">{order.customer.name}</strong>
                          </div>
                          <div className="flex items-center gap-2">
                            <Mail className="w-3.5 h-3.5 text-[#6B4226] shrink-0" />
                            <span className="break-all">{order.customer.email}</span>
                          </div>
                          <div>
                            <span className="text-[10px] uppercase font-bold text-[#6B4226] block">
                              CPF / CNPJ
                            </span>
                            <strong className="font-mono">
                              {order.customer.cpf || 'Não informado'}
                            </strong>
                          </div>
                          <div className="flex items-center justify-between gap-2 pt-1">
                            <div className="flex items-center gap-1.5">
                              <Phone className="w-3.5 h-3.5 text-[#6B4226] shrink-0" />
                              <strong className="font-mono">
                                {order.customer.phone || 'Não informado'}
                              </strong>
                            </div>
                            {cleanWhatsapp.length >= 10 && (
                              <a
                                href={`https://wa.me/55${cleanWhatsapp}?text=${encodeURIComponent(
                                  `Olá ${order.customer.name}! Aqui é da loja Santo Antônio sobre o seu pedido #${order.orderNumber}.`
                                )}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="px-2.5 py-1 rounded-lg bg-[#6B4226] hover:bg-[#3E2415] text-[#FAF4EB] text-[10px] font-bold transition"
                              >
                                Abrir WhatsApp
                              </a>
                            )}
                          </div>
                        </div>

                        {order.sicrediPayment?.transactionId && (
                          <div className="text-[11px] text-[#5C3824] bg-[#FAF4EB] px-3 py-2 rounded-xl border border-[#8B5E3C]/15 font-mono break-all">
                            <strong className="text-[#3E2415]">ID Transação Sicredi:</strong>{' '}
                            {order.sicrediPayment.transactionId}
                          </div>
                        )}
                      </div>

                      {/* Bloco 3: Endereço de Entrega */}
                      <div className="space-y-3">
                        <div className="flex items-center justify-between border-b border-[#8B5E3C]/20 pb-2">
                          <h4 className="font-serif font-bold text-sm text-[#3E2415] flex items-center gap-1.5">
                            <MapPin className="w-4 h-4 text-[#6B4226]" /> Endereço de Entrega
                          </h4>
                          <button
                            type="button"
                            onClick={() => handleCopyAddress(order)}
                            className="inline-flex items-center gap-1 text-[11px] font-bold text-[#6B4226] hover:text-[#3E2415] cursor-pointer"
                          >
                            {copiedAddrId === order.id ? (
                              <>
                                <Check className="w-3.5 h-3.5" /> Copiado!
                              </>
                            ) : (
                              <>
                                <Copy className="w-3.5 h-3.5" /> Copiar
                              </>
                            )}
                          </button>
                        </div>

                        <div className="p-4 rounded-xl bg-[#FAF4EB] border border-[#8B5E3C]/20 space-y-1.5 text-[#3E2415] leading-relaxed">
                          <p className="font-bold text-sm">
                            {order.address.street}, {order.address.number}
                          </p>
                          {order.address.complement && (
                            <p className="text-[#5C3824]">
                              Complemento: <strong>{order.address.complement}</strong>
                            </p>
                          )}
                          <p>
                            Bairro: <strong>{order.address.district}</strong>
                          </p>
                          <p>
                            Cidade/UF:{' '}
                            <strong>
                              {order.address.city} / {order.address.state}
                            </strong>
                          </p>
                          <p className="font-mono font-bold text-[#6B4226] pt-1">
                            CEP: {order.address.cep}
                          </p>
                        </div>

                        {/* Código de Rastreio */}
                        <div className="space-y-1.5 pt-1">
                          <label className="text-[11px] font-bold text-[#3E2415] flex items-center gap-1">
                            <Truck className="w-3.5 h-3.5 text-[#6B4226]" /> Código de Rastreio
                            (Correios / Transportadora)
                          </label>
                          <div className="flex gap-2">
                            <input
                              type="text"
                              placeholder="Ex: BR123456789BR"
                              value={trackingDrafts[order.id] ?? order.trackingCode ?? ''}
                              onChange={(e) =>
                                setTrackingDrafts((prev) => ({
                                  ...prev,
                                  [order.id]: e.target.value,
                                }))
                              }
                              className="flex-1 bg-white border border-[#8B5E3C]/30 rounded-xl px-3 py-2 text-xs font-mono uppercase focus:outline-hidden focus:border-[#6B4226]"
                            />
                            <button
                              type="button"
                              disabled={isUpdating}
                              onClick={() => handleSaveTrackingCode(order.id)}
                              className="px-3.5 py-2 rounded-xl bg-[#EFE2D0] hover:bg-[#6B4226] text-[#3E2415] hover:text-white border border-[#6B4226]/35 text-[11px] font-bold transition cursor-pointer"
                            >
                              Salvar
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Rodapé de Ações do Admin no Pedido */}
                    <div className="bg-[#FAF4EB] px-5 sm:px-6 py-3.5 border-t border-[#8B5E3C]/20 flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2">
                        {!meta.isPaid ? (
                          <button
                            type="button"
                            disabled={isUpdating}
                            onClick={() => handleUpdateOrderStatus(order.id, 'paid')}
                            className="px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-extrabold flex items-center gap-1.5 transition cursor-pointer shadow-xs"
                          >
                            <CheckCircle2 className="w-4 h-4" /> Confirmar que JÁ FOI PAGO
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={isUpdating}
                            onClick={() => handleUpdateOrderStatus(order.id, 'awaiting_payment')}
                            className="px-3.5 py-2 rounded-xl bg-amber-100 hover:bg-amber-200 text-amber-900 border border-amber-400 text-xs font-bold flex items-center gap-1.5 transition cursor-pointer"
                          >
                            <Clock className="w-3.5 h-3.5" /> Marcar como Não Pago
                          </button>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        <span className="text-[11px] font-bold text-[#5C3824]">
                          Alterar Status:
                        </span>
                        <select
                          disabled={isUpdating}
                          value={order.status}
                          onChange={(e) =>
                            handleUpdateOrderStatus(
                              order.id,
                              e.target.value as CustomerOrder['status']
                            )
                          }
                          className="bg-white border border-[#8B5E3C]/35 text-[#3E2415] rounded-xl px-3 py-2 text-xs font-bold focus:outline-hidden focus:border-[#6B4226]"
                        >
                          <option value="awaiting_payment">⏳ Não Pago (Aguardando)</option>
                          <option value="paid">✅ Pago</option>
                          <option value="preparing">📦 Em Preparação</option>
                          <option value="shipped">🚚 Enviado</option>
                          <option value="delivered">🎉 Entregue</option>
                          <option value="cancelled">❌ Cancelado</option>
                        </select>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* =====================================================================
          ABA 2: GERENCIADOR DE PRODUTOS (COM FOTO, TÍTULO, PREÇO E NUVEM)
      ===================================================================== */}
      {tab === 'products' && (
        <div className="space-y-6">
          <div className="glass-card p-5 sm:p-6 rounded-2xl border border-[#8B5E3C]/25 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1">
              <h2 className="font-serif font-bold text-lg sm:text-xl text-[#3E2415]">
                Produtos Oficiais da Loja ({productsList.length} cadastrados)
              </h2>
              <p className="text-xs text-[#5C3824]">
                Adicione produtos com <strong>foto, título e preço</strong>. Tudo fica salvo na
                nuvem e aparece imediatamente no site para os clientes comprarem.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={openNewProductForm}
                className="bg-[#6B4226] hover:bg-[#3E2415] text-[#FAF4EB] text-xs font-extrabold px-5 py-3 rounded-xl flex items-center gap-2 transition cursor-pointer shadow-md"
              >
                <Plus className="w-4 h-4" /> Adicionar Produto
              </button>

              <button
                type="button"
                onClick={() => setShowBulkModal(!showBulkModal)}
                className="bg-[#EFE2D0] hover:bg-[#E6D3BC] text-[#3E2415] border border-[#6B4226]/35 text-xs font-bold px-4 py-3 rounded-xl flex items-center gap-2 transition cursor-pointer"
              >
                <FileSpreadsheet className="w-4 h-4 text-[#6B4226]" /> Importar Vários
              </button>

              <button
                type="button"
                onClick={handleManualCloudSync}
                disabled={syncingCloud}
                className="bg-[#FAF4EB] hover:bg-[#EFE2D0] text-[#6B4226] border border-[#8B5E3C]/30 text-xs font-bold px-3.5 py-3 rounded-xl flex items-center gap-1.5 transition cursor-pointer"
              >
                <Cloud className="w-4 h-4" />
                <span>{syncingCloud ? 'Sincronizando...' : 'Sincronizar'}</span>
              </button>
            </div>
          </div>

          {/* Formulário de Cadastro / Edição de Produto */}
          {showProductModal && (
            <form
              onSubmit={handleSaveProduct}
              className="glass-card p-6 sm:p-8 rounded-3xl border-2 border-[#6B4226] space-y-5 shadow-xl"
            >
              <div className="flex items-center justify-between border-b border-[#8B5E3C]/20 pb-3">
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-widest text-[#6B4226]">
                    {editingProductId ? 'Editando Produto' : 'Novo Produto na Loja'}
                  </span>
                  <h3 className="font-serif font-bold text-lg sm:text-xl text-[#3E2415]">
                    {editingProductId ? `Editar: ${prodName}` : 'Adicionar Novo Produto'}
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setShowProductModal(false)}
                  className="p-2 rounded-full hover:bg-[#EFE2D0] text-stone-500 hover:text-[#3E2415] cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {formError && (
                <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold">
                  {formError}
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                {/* Foto do Produto */}
                <div className="lg:col-span-1 space-y-3">
                  <label className="block text-xs font-bold text-[#3E2415]">
                    Foto do Produto (Celular, Computador ou Link)
                  </label>

                  <div className="aspect-square rounded-2xl border-2 border-dashed border-[#8B5E3C]/50 bg-[#FAF4EB] flex flex-col items-center justify-center p-4 text-center relative overflow-hidden">
                    {prodImageUrl ? (
                      <>
                        <img
                          src={prodImageUrl}
                          alt="Prévia do Produto"
                          className="w-full h-full object-cover rounded-xl"
                        />
                        <button
                          type="button"
                          onClick={() => setProdImageUrl('')}
                          className="absolute top-3 right-3 bg-[#3E2415]/90 text-white text-[11px] font-bold px-3 py-1 rounded-full hover:bg-red-700 transition cursor-pointer"
                        >
                          Remover Foto
                        </button>
                      </>
                    ) : (
                      <div className="space-y-2">
                        <div className="w-14 h-14 rounded-full bg-[#EFE2D0] text-[#6B4226] flex items-center justify-center mx-auto">
                          <ImageIcon className="w-7 h-7" />
                        </div>
                        <p className="text-xs font-bold text-[#3E2415]">Selecione a foto aqui</p>
                        <p className="text-[11px] text-[#5C3824] max-w-[200px]">
                          Clique no botão abaixo para escolher a imagem do produto
                        </p>
                      </div>
                    )}
                  </div>

                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    onChange={handlePhotoFileChange}
                    className="hidden"
                  />

                  <button
                    type="button"
                    disabled={uploadingPhoto}
                    onClick={() => fileInputRef.current?.click()}
                    className="w-full bg-[#EFE2D0] hover:bg-[#E6D3BC] text-[#3E2415] border border-[#6B4226]/40 font-extrabold py-2.5 px-4 rounded-xl text-xs flex items-center justify-center gap-2 transition cursor-pointer"
                  >
                    <Upload className="w-4 h-4 text-[#6B4226]" />
                    {uploadingPhoto
                      ? 'Processando Foto...'
                      : 'Enviar Foto do Computador / Celular'}
                  </button>

                  <div>
                    <label className="block text-[11px] font-semibold text-[#5C3824] mb-1">
                      Ou cole o link HTTPS da imagem (opcional):
                    </label>
                    <input
                      type="text"
                      placeholder="https://..."
                      value={prodImageUrl.startsWith('data:') ? '' : prodImageUrl}
                      onChange={(e) => setProdImageUrl(e.target.value)}
                      className={inputClass}
                    />
                  </div>
                </div>

                {/* Título, Preço e Detalhes */}
                <div className="lg:col-span-2 space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-bold text-[#3E2415] mb-1">
                        Título / Nome do Produto *
                      </label>
                      <input
                        type="text"
                        required
                        placeholder="Ex: Imagem de Santo Antônio 30cm em Resina"
                        value={prodName}
                        onChange={(e) => setProdName(e.target.value)}
                        className={inputClass}
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-[#3E2415] mb-1">
                        Preço (R$) *
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        required
                        placeholder="Ex: 129.90"
                        value={prodPrice}
                        onChange={(e) => setProdPrice(e.target.value)}
                        className={inputClass}
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-[#3E2415] mb-1">
                        Preço Promocional / Oferta (Opcional)
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        placeholder="Ex: 99.90"
                        value={prodPromoPrice}
                        onChange={(e) => setProdPromoPrice(e.target.value)}
                        className={inputClass}
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-[#3E2415] mb-1">
                        Categoria na Loja *
                      </label>
                      <select
                        value={prodCategory}
                        onChange={(e) => setProdCategory(e.target.value)}
                        className={inputClass}
                      >
                        {categoriesList.map((c) => (
                          <option key={c.slug} value={c.slug}>
                            {c.parent_id ? `↳ ${c.name}` : `✦ ${c.name}`}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-[#3E2415] mb-1">
                        Quantidade em Estoque *
                      </label>
                      <input
                        type="number"
                        required
                        value={prodStock}
                        onChange={(e) => setProdStock(e.target.value)}
                        className={inputClass}
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-[#3E2415] mb-1">
                        Material / Acabamento (Opcional)
                      </label>
                      <input
                        type="text"
                        placeholder="Ex: Madeira Nobre, Resina, Banhado a Ouro"
                        value={prodMaterial}
                        onChange={(e) => setProdMaterial(e.target.value)}
                        className={inputClass}
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-[#3E2415] mb-1">
                        Opções ou Tamanhos (separados por vírgula)
                      </label>
                      <input
                        type="text"
                        placeholder="Ex: 20cm, 30cm, 40cm (ou P, M, G)"
                        value={prodVariantsText}
                        onChange={(e) => setProdVariantsText(e.target.value)}
                        className={inputClass}
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-[#3E2415] mb-1">
                      Resumo Curto (Opcional)
                    </label>
                    <input
                      type="text"
                      placeholder="Ex: Peça artesanal com acabamento fino."
                      value={prodShortDesc}
                      onChange={(e) => setProdShortDesc(e.target.value)}
                      className={inputClass}
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-[#3E2415] mb-1">
                      Descrição do Produto (Opcional)
                    </label>
                    <textarea
                      rows={3}
                      placeholder="Descreva os detalhes, dimensões e acabamento do produto..."
                      value={prodDesc}
                      onChange={(e) => setProdDesc(e.target.value)}
                      className={inputClass}
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-6 pt-1">
                    <label className="flex items-center gap-2 text-xs font-bold text-[#3E2415] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={prodFeatured}
                        onChange={(e) => setProdFeatured(e.target.checked)}
                        className="accent-[#6B4226] w-4 h-4 rounded"
                      />
                      <span>Destacar na Página Inicial</span>
                    </label>

                    <label className="flex items-center gap-2 text-xs font-bold text-[#3E2415] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={prodIsNew}
                        onChange={(e) => setProdIsNew(e.target.checked)}
                        className="accent-[#6B4226] w-4 h-4 rounded"
                      />
                      <span>Exibir Selo &ldquo;Novo&rdquo;</span>
                    </label>
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-3 pt-4 border-t border-[#8B5E3C]/20">
                    <button
                      type="button"
                      onClick={() => setShowProductModal(false)}
                      className="px-5 py-2.5 rounded-xl text-xs font-bold text-[#5C3824] hover:bg-[#EFE2D0] cursor-pointer"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      disabled={savingProduct}
                      className="bg-[#6B4226] hover:bg-[#3E2415] text-[#FAF4EB] font-extrabold px-7 py-3 rounded-xl text-xs uppercase tracking-wider shadow-md cursor-pointer"
                    >
                      {savingProduct
                        ? 'Salvando na Nuvem...'
                        : editingProductId
                        ? 'Salvar Alterações'
                        : 'Publicar Produto na Loja'}
                    </button>
                  </div>
                </div>
              </div>
            </form>
          )}

          {/* Importação Rápida em Lote */}
          {showBulkModal && (
            <form
              onSubmit={handleBulkImport}
              className="glass-card p-6 rounded-3xl border-2 border-[#6B4226] space-y-4 shadow-lg"
            >
              <div className="flex items-center justify-between">
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-widest text-[#6B4226]">
                    Cadastro em Massa
                  </span>
                  <h3 className="font-serif font-bold text-lg text-[#3E2415]">
                    Importar Vários Produtos de Uma Vez
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setShowBulkModal(false)}
                  className="p-1.5 text-stone-500 hover:text-[#3E2415] cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <p className="text-xs text-[#5C3824] leading-relaxed">
                Cole um produto por linha separando por ponto e vírgula (<code>;</code>):{' '}
                <strong className="text-[#3E2415]">
                  Título; Preço; Categoria; Estoque; Material
                </strong>
              </p>

              <textarea
                rows={5}
                required
                placeholder={`Imagem de Santo Antônio 30cm; 149,90; imagens-sacras; 12; Resina\nTerço de Madeira São Bento; 34,90; tercos-e-rosarios; 40; Madeira`}
                value={bulkText}
                onChange={(e) => setBulkText(e.target.value)}
                className="w-full bg-[#FAF4EB] border border-[#8B5E3C]/30 text-[#2C1A10] rounded-xl p-3.5 text-xs font-mono focus:outline-hidden focus:border-[#6B4226]"
              />

              <div className="flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setShowBulkModal(false)}
                  className="px-4 py-2 text-xs font-bold text-[#5C3824] cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={importingBulk}
                  className="bg-[#6B4226] hover:bg-[#3E2415] text-[#FAF4EB] font-extrabold px-6 py-2.5 rounded-xl text-xs uppercase tracking-wider cursor-pointer shadow-sm"
                >
                  {importingBulk ? 'Importando...' : 'Importar Todos'}
                </button>
              </div>
            </form>
          )}

          {/* Barra de Busca de Produtos */}
          <div className="glass-card p-4 rounded-2xl border border-[#8B5E3C]/25 flex flex-col sm:flex-row items-center justify-between gap-3">
            <div className="relative w-full sm:w-80">
              <input
                type="text"
                placeholder="Buscar produto cadastrado..."
                value={adminSearch}
                onChange={(e) => setAdminSearch(e.target.value)}
                className="w-full bg-[#FAF4EB] border border-[#8B5E3C]/30 text-[#2C1A10] rounded-xl py-2 pl-3.5 pr-9 text-xs focus:outline-hidden focus:border-[#6B4226]"
              />
              <Search className="w-4 h-4 text-[#6B4226] absolute right-3 top-2.5" />
            </div>

            <select
              value={adminCategoryFilter}
              onChange={(e) => setAdminCategoryFilter(e.target.value)}
              className="w-full sm:w-64 bg-[#FAF4EB] border border-[#8B5E3C]/30 text-[#3E2415] rounded-xl py-2 px-3 text-xs font-bold focus:outline-hidden"
            >
              <option value="all">Todas as Categorias ({productsList.length})</option>
              {categoriesList.map((c) => (
                <option key={c.slug} value={c.slug}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          {/* Lista / Tabela de Produtos Cadastrados */}
          {filteredAdminProducts.length === 0 ? (
            <div className="glass-card rounded-3xl p-12 text-center border border-[#8B5E3C]/25 space-y-4">
              <Package className="w-10 h-10 text-[#6B4226]/70 mx-auto" />
              <h3 className="font-serif font-bold text-xl text-[#3E2415]">
                Nenhum produto cadastrado ainda
              </h3>
              <p className="text-xs text-[#5C3824] max-w-md mx-auto">
                Todos os produtos de exemplo foram removidos. Clique no botão abaixo para adicionar
                o primeiro produto real da sua loja com foto, título e preço.
              </p>
              <button
                type="button"
                onClick={openNewProductForm}
                className="inline-flex items-center gap-2 bg-[#6B4226] hover:bg-[#3E2415] text-[#FAF4EB] px-6 py-3 rounded-xl text-xs font-extrabold uppercase tracking-wider cursor-pointer shadow-md"
              >
                <Plus className="w-4 h-4" /> Adicionar Primeiro Produto
              </button>
            </div>
          ) : (
            <div className="glass-card rounded-2xl border border-[#8B5E3C]/25 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs text-stone-700">
                  <thead className="bg-[#EFE2D0] uppercase font-bold text-[#3E2415] border-b border-[#8B5E3C]/25">
                    <tr>
                      <th className="p-4">Foto</th>
                      <th className="p-4">Título do Produto</th>
                      <th className="p-4">Categoria</th>
                      <th className="p-4">Preço</th>
                      <th className="p-4">Estoque</th>
                      <th className="p-4 text-right">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#8B5E3C]/15">
                    {filteredAdminProducts.map((p) => (
                      <tr key={p.id} className="hover:bg-[#FAF4EB]/80">
                        <td className="p-3">
                          <div className="w-12 h-12 rounded-xl bg-[#EFE2D0] border border-[#8B5E3C]/35 overflow-hidden flex items-center justify-center shrink-0">
                            {p.images && p.images.length > 0 ? (
                              <img
                                src={p.images[0]}
                                alt={p.name}
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <button
                                type="button"
                                onClick={() => openEditProductForm(p)}
                                className="text-[9px] font-bold text-[#6B4226] text-center leading-tight px-1 hover:underline cursor-pointer"
                              >
                                + Foto
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="p-4">
                          <div className="font-bold text-[#2C1A10]">{p.name}</div>
                          {p.material && (
                            <span className="text-[11px] text-[#5C3824] block">{p.material}</span>
                          )}
                        </td>
                        <td className="p-4 text-[#5C3824]">{p.category_slug}</td>
                        <td className="p-4">
                          {p.promo_price && p.promo_price < p.price ? (
                            <div>
                              <span className="text-[10px] text-stone-400 line-through block">
                                R$ {p.price.toFixed(2).replace('.', ',')}
                              </span>
                              <strong className="text-[#6B4226] font-extrabold">
                                R$ {p.promo_price.toFixed(2).replace('.', ',')}
                              </strong>
                            </div>
                          ) : (
                            <strong className="text-[#3E2415] font-bold">
                              R$ {p.price.toFixed(2).replace('.', ',')}
                            </strong>
                          )}
                        </td>
                        <td className="p-4">
                          <span className="px-2.5 py-0.5 rounded-full font-bold bg-[#EFE2D0] text-[#3E2415] border border-[#6B4226]/30">
                            {p.stock} un.
                          </span>
                        </td>
                        <td className="p-4 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openEditProductForm(p)}
                              className="px-3 py-1.5 rounded-lg bg-[#EFE2D0] hover:bg-[#6B4226] text-[#3E2415] hover:text-white font-bold text-[11px] inline-flex items-center gap-1 transition cursor-pointer"
                            >
                              <Pencil className="w-3.5 h-3.5" /> Editar / Foto
                            </button>
                            <Link
                              href={`/produto/${p.slug}`}
                              className="p-1.5 rounded-lg text-[#5C3824] hover:text-[#3E2415] hover:bg-[#EFE2D0] transition"
                              title="Ver página do produto"
                            >
                              <ExternalLink className="w-4 h-4" />
                            </Link>
                            <button
                              type="button"
                              onClick={() => handleDeleteProduct(p.id)}
                              className="p-1.5 rounded-lg text-stone-400 hover:text-red-600 hover:bg-red-50 transition cursor-pointer"
                              title="Excluir produto"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* =====================================================================
          ABA 3: VISÃO GERAL (MÉTRICAS 100% REAIS)
      ===================================================================== */}
      {tab === 'dashboard' && (
        <div className="space-y-8">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            <div className="glass-card p-6 rounded-2xl border border-[#8B5E3C]/25">
              <span className="text-xs text-[#5C3824] font-medium">Faturamento Confirmado (Pago)</span>
              <div className="text-3xl font-extrabold text-[#3E2415] mt-1">
                R$ {totalPaidRevenue.toFixed(2).replace('.', ',')}
              </div>
              <span className="text-[11px] text-[#6B4226] font-bold mt-2 block">
                ✦ {paidOrders.length} pedido(s) pago(s)
              </span>
            </div>

            <div className="glass-card p-6 rounded-2xl border border-[#8B5E3C]/25">
              <span className="text-xs text-[#5C3824] font-medium">Pedidos Realizados</span>
              <div className="text-3xl font-extrabold text-[#3E2415] mt-1">
                {storeOrders.length}
              </div>
              <span className="text-[11px] text-amber-800 font-semibold mt-2 block">
                {unpaidOrders.length} aguardando pagamento
              </span>
            </div>

            <div className="glass-card p-6 rounded-2xl border border-[#8B5E3C]/25">
              <span className="text-xs text-[#5C3824] font-medium">Produtos na Loja</span>
              <div className="text-3xl font-extrabold text-[#3E2415] mt-1">
                {productsList.length}
              </div>
              <span className="text-[11px] text-[#6B4226] font-bold mt-2 block">
                Sincronizados na nuvem
              </span>
            </div>

            <div className="glass-card p-6 rounded-2xl border border-[#8B5E3C]/25">
              <span className="text-xs text-[#5C3824] font-medium">Gateway Ativo</span>
              <div className="text-2xl font-extrabold text-[#6B4226] mt-1 flex items-center gap-1.5">
                <Building2 className="w-6 h-6" /> SICREDI 748
              </div>
              <span className="text-[11px] text-[#6B4226] font-bold mt-2 block">
                PIX • Crédito/Débito • Boleto
              </span>
            </div>
          </div>

          <div className="glass-card p-6 sm:p-8 rounded-2xl border border-[#8B5E3C]/25">
            <h3 className="font-serif font-bold text-lg text-[#3E2415] mb-4">
              Ações Rápidas do Administrador
            </h3>
            <div className="flex flex-wrap gap-3">
              <button
                onClick={() => {
                  setTab('products');
                  openNewProductForm();
                }}
                className="bg-[#6B4226] hover:bg-[#3E2415] text-[#FAF4EB] font-extrabold px-5 py-3 rounded-xl text-xs uppercase tracking-wider flex items-center gap-2 transition cursor-pointer shadow-sm"
              >
                <Plus className="w-4 h-4" /> Adicionar Produto
              </button>
              <button
                onClick={() => {
                  setTab('orders');
                  void loadAllStoreOrders();
                }}
                className="bg-[#EFE2D0] hover:bg-[#E6D3BC] text-[#3E2415] border border-[#6B4226]/40 font-extrabold px-5 py-3 rounded-xl text-xs uppercase tracking-wider flex items-center gap-2 transition cursor-pointer shadow-sm"
              >
                <ShoppingBag className="w-4 h-4 text-[#6B4226]" /> Ver Produtos Vendidos & Entregas
              </button>
              <button
                onClick={() => setTab('sicredi')}
                className="bg-[#FAF4EB] hover:bg-[#EFE2D0] text-[#3E2415] border border-[#8B5E3C]/30 font-bold px-5 py-3 rounded-xl text-xs uppercase tracking-wider flex items-center gap-2 transition cursor-pointer"
              >
                <Building2 className="w-4 h-4 text-[#6B4226]" /> Configurar API Sicredi
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          ABA 4: PAGAMENTOS SICREDI (748)
      ===================================================================== */}
      {tab === 'sicredi' && (
        <div className="space-y-8">
          <div className="glass-card p-6 sm:p-8 rounded-2xl border border-[#8B5E3C]/25 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#8B5E3C]/15 pb-4">
              <div>
                <span className="text-[11px] font-bold uppercase tracking-widest text-[#6B4226] flex items-center gap-1.5">
                  <Building2 className="w-3.5 h-3.5" /> Portal do Desenvolvedor Sicredi (Banco 748)
                </span>
                <h2 className="text-xl sm:text-2xl font-serif font-bold text-[#3E2415] mt-0.5">
                  Configuração das APIs de Pagamento Sicredi
                </h2>
              </div>
              <span className="px-3.5 py-1.5 rounded-full bg-[#EFE2D0] border border-[#6B4226]/30 text-xs font-bold text-[#3E2415] flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-[#6B4226]" />
                Modo Atual: {sicrediEnv === 'production' ? 'Produção Sicredi' : 'Sandbox / Homologação'}
              </span>
            </div>

            {savedSicrediMsg && (
              <div className="p-4 rounded-xl bg-[#EFE2D0] border border-[#6B4226] text-[#3E2415] text-xs font-bold flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-[#6B4226]" />
                <span>{savedSicrediMsg}</span>
              </div>
            )}

            <form onSubmit={handleSaveSicrediConfig} className="space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-bold text-[#3E2415] mb-1">
                    Ambiente da Integração
                  </label>
                  <select
                    value={sicrediEnv}
                    onChange={(e) => setSicrediEnv(e.target.value as 'sandbox' | 'production')}
                    className={inputClass}
                  >
                    <option value="sandbox">Sandbox / Homologação (Simulação Ativa)</option>
                    <option value="production">Produção (API Oficial Sicredi)</option>
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-bold text-[#3E2415] mb-1">
                    Chave PIX Sicredi Recebedora (CNPJ, E-mail, Telefone ou EVP)
                  </label>
                  <input
                    type="text"
                    value={pixChave}
                    onChange={(e) => setPixChave(e.target.value)}
                    className={inputClass}
                  />
                </div>
              </div>

              <div className="p-5 rounded-2xl bg-[#FAF4EB] border border-[#8B5E3C]/20 space-y-4">
                <h3 className="font-serif font-bold text-sm text-[#3E2415] flex items-center gap-2">
                  <QrCode className="w-4 h-4 text-[#6B4226]" /> 1. API Pix Sicredi
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-stone-700 mb-1">
                      Client ID (SICREDI_PIX_CLIENT_ID)
                    </label>
                    <input
                      type="text"
                      placeholder="Ex: cli_sicredi_pix_..."
                      value={pixClientId}
                      onChange={(e) => setPixClientId(e.target.value)}
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-stone-700 mb-1">
                      Client Secret (SICREDI_PIX_CLIENT_SECRET)
                    </label>
                    <input
                      type="password"
                      placeholder="••••••••••••••••••••"
                      value={pixClientSecret}
                      onChange={(e) => setPixClientSecret(e.target.value)}
                      className={inputClass}
                    />
                  </div>
                </div>
              </div>

              <div className="p-5 rounded-2xl bg-[#FAF4EB] border border-[#8B5E3C]/20 space-y-4">
                <h3 className="font-serif font-bold text-sm text-[#3E2415] flex items-center gap-2">
                  <FileText className="w-4 h-4 text-[#6B4226]" /> 2. API de Cobrança / Boleto Híbrido (748)
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-stone-700 mb-1">
                      Cooperativa (4 dígitos)
                    </label>
                    <input
                      type="text"
                      maxLength={4}
                      value={cooperativa}
                      onChange={(e) => setCooperativa(e.target.value)}
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-stone-700 mb-1">
                      Posto / Agência (2 dígitos)
                    </label>
                    <input
                      type="text"
                      maxLength={2}
                      value={posto}
                      onChange={(e) => setPosto(e.target.value)}
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-stone-700 mb-1">
                      Código do Beneficiário (5 dígitos)
                    </label>
                    <input
                      type="text"
                      maxLength={5}
                      value={codigoBeneficiario}
                      onChange={(e) => setCodigoBeneficiario(e.target.value)}
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-stone-700 mb-1">
                      Token x-api-key
                    </label>
                    <input
                      type="password"
                      placeholder="x-api-key da Cobrança"
                      value={cobrancaApiKey}
                      onChange={(e) => setCobrancaApiKey(e.target.value)}
                      className={inputClass}
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold text-stone-700 mb-1">
                      Código de Acesso (Internet Banking Sicredi)
                    </label>
                    <input
                      type="password"
                      placeholder="Código de Acesso da API Cobrança"
                      value={codigoAcesso}
                      onChange={(e) => setCodigoAcesso(e.target.value)}
                      className={inputClass}
                    />
                  </div>
                </div>
              </div>

              <div className="p-5 rounded-2xl bg-[#FAF4EB] border border-[#8B5E3C]/20 space-y-4">
                <h3 className="font-serif font-bold text-sm text-[#3E2415] flex items-center gap-2">
                  <CreditCard className="w-4 h-4 text-[#6B4226]" /> 3. API Cartão Crédito e Débito
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-stone-700 mb-1">
                      Merchant ID
                    </label>
                    <input
                      type="text"
                      placeholder="ID do Estabelecimento"
                      value={ecommerceMerchantId}
                      onChange={(e) => setEcommerceMerchantId(e.target.value)}
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-stone-700 mb-1">
                      Merchant Key
                    </label>
                    <input
                      type="password"
                      placeholder="••••••••••••••••••••"
                      value={ecommerceMerchantKey}
                      onChange={(e) => setEcommerceMerchantKey(e.target.value)}
                      className={inputClass}
                    />
                  </div>
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  className="bg-[#6B4226] hover:bg-[#3E2415] text-[#FAF4EB] font-extrabold px-6 py-3 rounded-xl text-xs uppercase tracking-wider shadow-sm cursor-pointer"
                >
                  Salvar Credenciais Sicredi
                </button>
              </div>
            </form>
          </div>

          <div className="glass-card p-6 sm:p-8 rounded-2xl border border-[#8B5E3C]/25 space-y-5">
            <div>
              <h3 className="font-serif font-bold text-lg text-[#3E2415]">
                Simulador e Teste de Emissão Sicredi (Sandbox)
              </h3>
              <p className="text-xs text-[#5C3824] mt-0.5">
                Teste a geração de cobrança (R$ 149,90) para conferir o retorno da integração:
              </p>
            </div>

            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                disabled={testingMethod}
                onClick={() => handleTestSicrediApi('pix')}
                className="bg-[#6B4226] hover:bg-[#3E2415] text-white font-bold px-4 py-2.5 rounded-xl text-xs flex items-center gap-2 cursor-pointer transition"
              >
                <QrCode className="w-4 h-4" /> Testar PIX Dinâmico
              </button>
              <button
                type="button"
                disabled={testingMethod}
                onClick={() => handleTestSicrediApi('boleto')}
                className="bg-[#3E2415] hover:bg-[#2C1A10] text-white font-bold px-4 py-2.5 rounded-xl text-xs flex items-center gap-2 cursor-pointer transition"
              >
                <FileText className="w-4 h-4" /> Testar Boleto Híbrido 748
              </button>
              <button
                type="button"
                disabled={testingMethod}
                onClick={() => handleTestSicrediApi('credit_card')}
                className="bg-[#FAF4EB] hover:bg-[#EFE2D0] text-[#3E2415] border border-[#6B4226]/40 font-bold px-4 py-2.5 rounded-xl text-xs flex items-center gap-2 cursor-pointer transition"
              >
                <CreditCard className="w-4 h-4" /> Testar Crédito (3x)
              </button>
              <button
                type="button"
                disabled={testingMethod}
                onClick={() => handleTestSicrediApi('debit_card')}
                className="bg-[#FAF4EB] hover:bg-[#EFE2D0] text-[#3E2415] border border-[#6B4226]/40 font-bold px-4 py-2.5 rounded-xl text-xs flex items-center gap-2 cursor-pointer transition"
              >
                <CreditCard className="w-4 h-4" /> Testar Débito
              </button>
            </div>

            {testResult && (
              <div className="pt-3">
                <SicrediPaymentResultCard
                  orderNumber={testResult.orderNumber}
                  total={testResult.amount}
                  customerName="Cliente Teste Sicredi"
                  customerCpf="123.456.789-00"
                  customerAddress="Av. Brasil, 1000 - Funcionários, Belo Horizonte/MG"
                  paymentMethod={testResult.method}
                  sicrediData={{
                    mode: testResult.mode,
                    pix: testResult.pix,
                    boleto: testResult.boleto,
                    cardTransaction: testResult.cardTransaction,
                  }}
                  orderStatus={testResult.orderStatus}
                  onSimulatePaid={() =>
                    setTestResult({ ...testResult, orderStatus: 'paid' })
                  }
                />
              </div>
            )}
          </div>
        </div>
      )}

      {/* =====================================================================
          ABA 5: CATEGORIAS
      ===================================================================== */}
      {tab === 'categories' && (
        <div className="glass-card p-6 sm:p-8 rounded-2xl border border-[#8B5E3C]/25">
          <h3 className="font-serif font-bold text-xl text-[#3E2415] mb-5">
            Estrutura de Categorias Cadastradas ({categoriesList.length})
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
            {categoriesList.map((c) => (
              <div
                key={c.slug}
                className="p-3.5 bg-[#FAF4EB] rounded-xl border border-[#8B5E3C]/25 flex justify-between items-center text-xs"
              >
                <div>
                  <span className="font-bold text-[#3E2415] block">{c.name}</span>
                  <span className="text-[#6B4226] text-[10px] font-mono">{c.slug}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
