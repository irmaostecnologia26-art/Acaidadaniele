import {
  auth, db, storage, functions, isFirebaseConfigured,
  onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword,
  signInAnonymously, linkWithCredential, EmailAuthProvider, sendPasswordResetEmail,
  updateProfile, signOut,
  collection, doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc,
  onSnapshot, query, where, orderBy, serverTimestamp, writeBatch,
  storageRef, uploadBytesResumable, getDownloadURL, deleteObject, httpsCallable
} from "./firebase.js";
import {
  esc, icon, toCents, centsToReais, formatBRL, formatPhone, cleanDigits,
  buildWhatsappUrl, safeStorageUrl, formatDateTime, friendlyError,
  renderCatalogMedia, bindImageFallbacks, showToast, openConfirm,
  calculateCustomPrice, optimizeImageFile, formatBytes, generateIdempotencyKey,
  ORDER_STATUS_META, PAYMENT_LABELS
} from "./ui.js";
import { initAdminPanel, updateAdminCatalog, destroyAdminPanel } from "./admin.js";

const CART_KEY = "acai_daniela_cart_v2";
const DEFAULT_STORE = {
  storeName: "Açaí da Daniela",
  storeAddress: "",
  openingHours: "",
  estimatedTime: "",
  whatsapp: "",
  pixKey: "",
  deliveryFee: 0,
  minOrderValue: 0,
  isOpen: true,
  acceptedPayments: ["pix", "cartao", "dinheiro"]
};

const state = {
  store: { ...DEFAULT_STORE },
  sizes: [],
  ingredients: [],
  products: [],
  user: null,
  profile: null,
  isAdmin: false,
  addresses: [],
  orders: [],
  cart: loadCart(),
  builder: { sizeId: "", ingredientIds: new Set(), note: "", qty: 1 },
  checkout: { fulfillment: "entrega", paymentMethod: "pix", idempotencyKey: generateIdempotencyKey(), submitting: false },
  pendingAvatar: null,
  route: "inicio",
  unsubs: []
};

const $ = (id) => document.getElementById(id);

function loadCart() {
  try {
    const raw = JSON.parse(localStorage.getItem(CART_KEY) || "[]");
    return Array.isArray(raw) ? raw : [];
  } catch { return []; }
}

function saveCart() {
  try { localStorage.setItem(CART_KEY, JSON.stringify(state.cart)); } catch {}
  state.checkout.idempotencyKey = generateIdempotencyKey();
  updateCartBadge();
}

function updateCartBadge() {
  const count = state.cart.reduce((sum, i) => sum + (Number(i.quantity) || 0), 0);
  const badge = $("cartBadge");
  badge.textContent = String(count);
  badge.hidden = count < 1;
}

function getRouteFromHash() {
  const h = location.hash.replace(/^#/, "").split("?")[0].trim().toLowerCase();
  return ["inicio", "montar", "carrinho", "pedidos", "perfil", "admin"].includes(h) ? h : "inicio";
}

function navigate(route) {
  location.hash = `#${route}`;
}

function applyRoute() {
  const route = getRouteFromHash();
  state.route = route;
  const viewMap = {
    inicio: "view-home",
    montar: "view-builder",
    carrinho: "view-cart",
    pedidos: "view-orders",
    perfil: "view-profile",
    admin: "view-admin"
  };
  Object.values(viewMap).forEach((id) => { $(id).hidden = true; });
  $(viewMap[route]).hidden = false;
  document.querySelectorAll("[data-nav]").forEach((el) => {
    if (el.dataset.nav === route) el.setAttribute("aria-current", "page");
    else el.removeAttribute("aria-current");
  });
  if (route === "carrinho") {
    $("orderConfirmedCard").hidden = true;
    renderCartAndCheckout();
  } else if (route === "pedidos") {
    renderOrders();
  } else if (route === "admin") {
    renderAdminGate();
  } else if (route === "montar") {
    renderBuilder();
  }
  window.scrollTo({ top: 0, behavior: "instant" });
}

function renderStoreMeta() {
  const s = state.store;
  const pill = $("storeStatusPill");
  pill.hidden = false;
  pill.textContent = s.isOpen !== false ? "Aberta agora" : "Fechada no momento";
  pill.className = `status-pill ${s.isOpen !== false ? "open" : "closed"}`;

  const eta = $("storeEtaChip");
  eta.textContent = s.estimatedTime ? `Tempo estimado: ${s.estimatedTime}` : "";
  eta.hidden = !s.estimatedTime;

  const waUrl = buildWhatsappUrl(s.whatsapp, `Olá! Gostaria de fazer um pedido no ${s.storeName || "Açaí da Daniela"}.`);
  const heroWa = $("heroWhatsappBtn");
  const footWa = $("footerWhatsapp");
  heroWa.href = waUrl || "#";
  heroWa.hidden = !waUrl;
  footWa.href = waUrl || "#";
  footWa.hidden = !waUrl;

  $("footerStoreName").textContent = s.storeName || "Açaí da Daniela";
  $("footerHours").textContent = s.openingHours || "";
  $("footerAddress").textContent = s.storeAddress || "";
  $("coPickupAddress").textContent = s.storeAddress ? `(${s.storeAddress})` : "";
}

function renderHome() {
  const activeSizes = state.sizes.filter((s) => s.active);
  const sizesSec = $("homeSizesSection");
  sizesSec.hidden = activeSizes.length === 0;
  $("homeSizesGrid").innerHTML = activeSizes.map((s) => `
    <div class="product-card">
      ${renderCatalogMedia(s, "ic-bowl")}
      <div class="card-title">${esc(s.name)}</div>
      ${s.volume ? `<div class="card-sub">${esc(s.volume)}</div>` : ""}
      <div class="card-price">${formatBRL(s.price)}</div>
      <button type="button" class="btn btn-sm btn-secondary" data-action="pick-size-go" data-id="${esc(s.id)}">Montar</button>
    </div>`).join("");

  const activeProducts = state.products.filter((p) => p.active);
  const prodSec = $("homeProductsSection");
  prodSec.hidden = activeProducts.length === 0;
  $("homeProductsGrid").innerHTML = activeProducts.map((p) => `
    <div class="product-card">
      ${renderCatalogMedia(p, "ic-box")}
      <div class="card-title">${esc(p.name)}</div>
      ${p.description ? `<div class="card-sub">${esc(p.description)}</div>` : ""}
      <div class="card-price">${formatBRL(p.price)}</div>
      <button type="button" class="btn btn-sm btn-primary" data-action="add-product" data-id="${esc(p.id)}">Adicionar</button>
    </div>`).join("");

  bindImageFallbacks($("view-home"));
}

function getSelectedSize() {
  const activeSizes = state.sizes.filter((s) => s.active);
  return activeSizes.find((s) => s.id === state.builder.sizeId) || activeSizes[0] || null;
}

function renderBuilder() {
  const activeSizes = state.sizes.filter((s) => s.active);
  const activeIngs = state.ingredients.filter((i) => i.active);
  $("builderEmpty").hidden = activeSizes.length > 0;
  $("builderContent").hidden = activeSizes.length === 0;
  if (!activeSizes.length) return;

  const size = getSelectedSize();
  state.builder.sizeId = size.id;
  for (const id of [...state.builder.ingredientIds]) {
    if (!activeIngs.some((i) => i.id === id)) state.builder.ingredientIds.delete(id);
  }

  $("builderSizesGrid").innerHTML = activeSizes.map((s) => {
    const sel = s.id === size.id;
    const quota = s.includedCount > 0 ? `${s.includedCount} inclusos` : "";
    return `<button type="button" class="option-card ${sel ? "selected" : ""}" data-action="select-size" data-id="${esc(s.id)}" aria-pressed="${sel}">
      ${sel ? `<span class="option-check">${icon("ic-check-plain")}</span>` : ""}
      ${renderCatalogMedia(s, "ic-bowl")}
      <div class="card-title">${esc(s.name)}</div>
      <div class="card-sub">${esc([s.volume, quota].filter(Boolean).join(" · "))}</div>
      <div class="card-price">${formatBRL(s.price)}</div>
    </button>`;
  }).join("");

  const selectedList = activeIngs.filter((i) => state.builder.ingredientIds.has(i.id));
  const eligibleSelected = selectedList.filter((i) => i.freeEligible !== false).length;
  const quotaChip = $("builderQuotaChip");
  if (size.includedCount > 0) {
    quotaChip.hidden = false;
    quotaChip.textContent = `${Math.min(eligibleSelected, size.includedCount)}/${size.includedCount} inclusos`;
  } else {
    quotaChip.hidden = true;
  }

  const priceCalc = calculateCustomPrice(size, selectedList);
  const freeSet = new Set(priceCalc.breakdown.filter((b) => b.included).map((b) => b.id));

  const ingWrap = $("builderIngredientsWrap");
  ingWrap.hidden = activeIngs.length === 0;
  const groups = new Map();
  for (const ing of activeIngs) {
    const cat = ing.category || "Acompanhamentos";
    if (!groups.has(cat)) groups.set(cat, []);
    groups.get(cat).push(ing);
  }

  $("builderIngredientsGroups").innerHTML = [...groups.entries()].map(([cat, list]) => `
    <div class="ing-group">
      <div class="ing-group-title">${esc(cat)}</div>
      <div class="option-grid">
        ${list.map((ing) => {
          const sel = state.builder.ingredientIds.has(ing.id);
          const isFree = sel
            ? freeSet.has(ing.id)
            : (ing.freeEligible !== false && (toCents(ing.price) === 0 || eligibleSelected < (size.includedCount || 0)));
          const priceLabel = isFree
            ? (toCents(ing.price) === 0 || ing.freeEligible !== false ? "Incluso" : formatBRL(ing.price))
            : `+ ${formatBRL(ing.price)}`;
          return `<button type="button" class="option-card ${sel ? "selected" : ""}" data-action="toggle-ing" data-id="${esc(ing.id)}" aria-pressed="${sel}">
            ${sel ? `<span class="option-check">${icon("ic-check-plain")}</span>` : ""}
            ${renderCatalogMedia(ing, "ic-ingredients")}
            <div class="card-title">${esc(ing.name)}</div>
            <div class="card-price ${isFree ? "included" : ""}">${priceLabel}</div>
          </button>`;
        }).join("")}
      </div>
    </div>`).join("");

  $("builderQtyValue").textContent = String(state.builder.qty);
  $("builderTotalLabel").textContent = formatBRL(centsToReais(priceCalc.unitCents * state.builder.qty));
  $("builderNote").value = state.builder.note;
  bindImageFallbacks($("view-builder"));
}

function addCustomBowlToCart() {
  const size = getSelectedSize();
  if (!size) return;
  const activeIngs = state.ingredients.filter((i) => i.active);
  const ingIds = [...state.builder.ingredientIds].filter((id) => activeIngs.some((i) => i.id === id));
  const note = $("builderNote").value.trim().slice(0, 200);
  state.cart.push({
    cartId: generateIdempotencyKey().slice(0, 12),
    type: "custom",
    sizeId: size.id,
    ingredientIds: ingIds,
    quantity: state.builder.qty,
    note
  });
  saveCart();
  state.builder.ingredientIds.clear();
  state.builder.note = "";
  state.builder.qty = 1;
  renderBuilder();
  showToast("Açaí adicionado ao carrinho.", "success");
  navigate("carrinho");
}

function addProductToCart(productId) {
  const prod = state.products.find((p) => p.id === productId && p.active);
  if (!prod) return;
  const existing = state.cart.find((c) => c.type === "product" && c.productId === productId && !c.note);
  if (existing && existing.quantity < 20) existing.quantity += 1;
  else {
    state.cart.push({
      cartId: generateIdempotencyKey().slice(0, 12),
      type: "product",
      productId,
      quantity: 1,
      note: ""
    });
  }
  saveCart();
  showToast(`${prod.name} adicionado ao carrinho.`, "success");
}

function resolveCartLine(item) {
  if (item.type === "product") {
    const prod = state.products.find((p) => p.id === item.productId && p.active);
    if (!prod) return { valid: false, title: "Produto indisponível", unitCents: 0, lineCents: 0, details: "" };
    const unitCents = toCents(prod.price);
    return { valid: true, title: prod.name, unitCents, lineCents: unitCents * item.quantity, details: prod.description || "" };
  }
  const size = state.sizes.find((s) => s.id === item.sizeId && s.active);
  if (!size) return { valid: false, title: "Tamanho indisponível", unitCents: 0, lineCents: 0, details: "" };
  const ingMap = new Map(state.ingredients.filter((i) => i.active).map((i) => [i.id, i]));
  const picked = (item.ingredientIds || []).map((id) => ingMap.get(id)).filter(Boolean);
  const calc = calculateCustomPrice(size, picked);
  const details = calc.breakdown.map((b) => b.included ? b.name : `${b.name} (+${formatBRL(centsToReais(b.priceCents))})`).join(", ");
  return {
    valid: true,
    title: `Açaí ${size.name}${size.volume ? ` (${size.volume})` : ""}`,
    unitCents: calc.unitCents,
    lineCents: calc.unitCents * item.quantity,
    details
  };
}

function renderCartAndCheckout() {
  const empty = state.cart.length === 0;
  $("cartEmpty").hidden = !empty || !$("orderConfirmedCard").hidden;
  $("cartContent").hidden = empty || !$("orderConfirmedCard").hidden;
  if (empty) return;

  let subtotalCents = 0;
  $("cartItemsList").innerHTML = state.cart.map((item) => {
    const info = resolveCartLine(item);
    if (info.valid) subtotalCents += info.lineCents;
    return `<div class="cart-item">
      <div class="cart-item-top">
        <div>
          <div class="card-title">${esc(info.title)}</div>
          ${info.details ? `<div class="cart-ing-list">${esc(info.details)}</div>` : ""}
          ${item.note ? `<div class="cart-ing-list">Obs.: ${esc(item.note)}</div>` : ""}
          ${!info.valid ? `<div class="cart-ing-list danger-text">Remova este item indisponível para continuar.</div>` : ""}
        </div>
        <button type="button" class="icon-btn" data-action="cart-remove" data-id="${esc(item.cartId)}" aria-label="Remover item">
          ${icon("ic-trash")}
        </button>
      </div>
      <div class="cart-item-bottom">
        <div class="qty-stepper">
          <button type="button" class="qty-btn" data-action="cart-dec" data-id="${esc(item.cartId)}" aria-label="Diminuir">${icon("ic-minus")}</button>
          <span class="num">${item.quantity}</span>
          <button type="button" class="qty-btn" data-action="cart-inc" data-id="${esc(item.cartId)}" aria-label="Aumentar">${icon("ic-plus")}</button>
        </div>
        <strong class="num">${formatBRL(centsToReais(info.lineCents))}</strong>
      </div>
    </div>`;
  }).join("");

  const isClosed = state.store.isOpen === false;
  $("checkoutClosedNotice").hidden = !isClosed;
  const isPermanentUser = Boolean(state.user && !state.user.isAnonymous);
  $("checkoutGuestBanner").hidden = isPermanentUser;
  $("coSaveAddrWrap").hidden = !isPermanentUser;

  if (!$("coName").value && state.profile?.name) $("coName").value = state.profile.name;
  if (!$("coPhone").value && state.profile?.phone) $("coPhone").value = formatPhone(state.profile.phone);

  const isDelivery = state.checkout.fulfillment === "entrega";
  $("fulfillEntregaBtn").classList.toggle("active", isDelivery);
  $("fulfillRetiradaBtn").classList.toggle("active", !isDelivery);
  $("coAddressWrap").hidden = !isDelivery;
  $("coPickupInfo").hidden = isDelivery;

  const savedWrap = $("coSavedAddressesWrap");
  if (isDelivery && isPermanentUser && state.addresses.length > 0) {
    savedWrap.hidden = false;
    $("coSavedAddressSelect").innerHTML = `<option value="">Digitar outro endereço</option>` +
      state.addresses.map((a) => `<option value="${esc(a.id)}">${esc(a.label)} — ${esc(a.street)}, ${esc(a.number)}</option>`).join("");
    if (!$("coStreet").value) {
      const def = state.addresses.find((a) => a.isDefault) || state.addresses[0];
      if (def) fillCheckoutAddress(def);
    }
  } else {
    savedWrap.hidden = true;
  }

  const accepted = Array.isArray(state.store.acceptedPayments) && state.store.acceptedPayments.length
    ? state.store.acceptedPayments
    : ["pix", "cartao", "dinheiro"];
  if (!accepted.includes(state.checkout.paymentMethod)) state.checkout.paymentMethod = accepted[0];

  const payIconMap = { pix: "ic-pix", cartao: "ic-card", dinheiro: "ic-cash" };
  $("coPaymentOptions").innerHTML = accepted.map((pm) => `
    <button type="button" class="pay-btn ${state.checkout.paymentMethod === pm ? "active" : ""}" data-action="pick-payment" data-pm="${pm}">
      ${icon(payIconMap[pm] || "ic-cash")}
      <span>${PAYMENT_LABELS[pm] || pm}</span>
    </button>`).join("");

  $("coCashChangeWrap").hidden = state.checkout.paymentMethod !== "dinheiro";
  $("coPixNote").hidden = state.checkout.paymentMethod !== "pix";
  $("coPixKeyText").textContent = state.store.pixKey ? `Chave Pix da loja: ${state.store.pixKey}` : "";

  const deliveryFeeCents = isDelivery ? toCents(state.store.deliveryFee || 0) : 0;
  const totalCents = subtotalCents + deliveryFeeCents;
  const minOrderCents = toCents(state.store.minOrderValue || 0);

  $("coSubtotal").textContent = formatBRL(centsToReais(subtotalCents));
  $("coDeliveryFee").textContent = isDelivery ? formatBRL(centsToReais(deliveryFeeCents)) : "Grátis";
  $("coTotal").textContent = formatBRL(centsToReais(totalCents));

  const minWarn = $("coMinOrderWarn");
  if (minOrderCents > 0 && subtotalCents < minOrderCents) {
    minWarn.hidden = false;
    minWarn.textContent = `Pedido mínimo de ${formatBRL(centsToReais(minOrderCents))} em produtos.`;
  } else {
    minWarn.hidden = true;
  }
  $("coSubmitBtn").disabled = isClosed || state.checkout.submitting || (minOrderCents > 0 && subtotalCents < minOrderCents);
}

function fillCheckoutAddress(addr) {
  $("coStreet").value = addr.street || "";
  $("coNumber").value = addr.number || "";
  $("coNeighborhood").value = addr.neighborhood || "";
  $("coComplement").value = addr.complement || "";
  $("coReference").value = addr.reference || "";
  $("coSavedAddressSelect").value = addr.id || "";
}

async function handleCheckoutSubmit(e) {
  e.preventDefault();
  if (state.checkout.submitting) return;
  const errBox = $("checkoutError");
  errBox.hidden = true;

  if (!isFirebaseConfigured() || !auth || !functions) {
    errBox.textContent = "Configure o Firebase em firebase-config.js antes de finalizar pedidos.";
    errBox.hidden = false;
    return;
  }
  if (state.store.isOpen === false) {
    errBox.textContent = "A loja está fechada no momento.";
    errBox.hidden = false;
    return;
  }
  if (state.cart.some((c) => !resolveCartLine(c).valid)) {
    errBox.textContent = "Remova os itens indisponíveis do carrinho antes de confirmar.";
    errBox.hidden = false;
    return;
  }

  const customerName = $("coName").value.trim();
  const customerPhone = cleanDigits($("coPhone").value);
  const fulfillment = state.checkout.fulfillment;
  const paymentMethod = state.checkout.paymentMethod;
  const notes = $("coNotes").value.trim();
  const cashChangeRaw = $("coCashChange").value.trim();

  if (customerName.length < 2) {
    errBox.textContent = "Informe seu nome completo.";
    errBox.hidden = false;
    return;
  }
  if (customerPhone.length < 10 || customerPhone.length > 13) {
    errBox.textContent = "Informe um telefone válido com DDD.";
    errBox.hidden = false;
    return;
  }

  let address = null;
  if (fulfillment === "entrega") {
    address = {
      street: $("coStreet").value.trim(),
      number: $("coNumber").value.trim(),
      neighborhood: $("coNeighborhood").value.trim(),
      complement: $("coComplement").value.trim(),
      reference: $("coReference").value.trim()
    };
    if (address.street.length < 2 || address.number.length < 1 || address.neighborhood.length < 2) {
      errBox.textContent = "Preencha rua, número e bairro para entrega.";
      errBox.hidden = false;
      return;
    }
  }

  state.checkout.submitting = true;
  const btn = $("coSubmitBtn");
  btn.disabled = true;
  btn.textContent = "Confirmando...";

  try {
    if (!auth.currentUser) {
      await signInAnonymously(auth);
    }

    const itemsPayload = state.cart.map((c) =>
      c.type === "product"
        ? { type: "product", productId: c.productId, quantity: c.quantity, note: c.note || "" }
        : { type: "custom", sizeId: c.sizeId, ingredientIds: c.ingredientIds || [], quantity: c.quantity, note: c.note || "" }
    );

    const createOrderFn = httpsCallable(functions, "createOrder");
    const res = await createOrderFn({
      idempotencyKey: state.checkout.idempotencyKey,
      customerName,
      customerPhone,
      fulfillment,
      address,
      paymentMethod,
      cashChangeFor: paymentMethod === "dinheiro" && cashChangeRaw ? Number(cashChangeRaw.replace(",", ".")) : null,
      notes,
      items: itemsPayload
    });

    const data = res.data;
    if (fulfillment === "entrega" && $("coSaveAddress").checked && auth.currentUser && !auth.currentUser.isAnonymous) {
      try {
        await addDoc(collection(db, "users", auth.currentUser.uid, "addresses"), {
          label: "Entrega",
          ...address,
          isDefault: state.addresses.length === 0
        });
      } catch {}
    }

    const summaryLines = [
      `Pedido #${data.orderNumber} - ${state.store.storeName || "Açaí da Daniela"}`,
      `Nome: ${customerName}`,
      `Recebimento: ${fulfillment === "entrega" ? "Entrega" : "Retirada"}`,
      fulfillment === "entrega" && address ? `Endereço: ${address.street}, ${address.number} - ${address.neighborhood}${address.complement ? `, ${address.complement}` : ""}` : "",
      `Pagamento: ${PAYMENT_LABELS[paymentMethod] || paymentMethod}`,
      `Total conferido: ${formatBRL(data.total)}`
    ].filter(Boolean).join("\n");

    const waUrl = buildWhatsappUrl(state.store.whatsapp, summaryLines);
    $("confirmedOrderNumber").textContent = `#${data.orderNumber}`;
    $("confirmedOrderTotal").textContent = formatBRL(data.total);
    const waBtn = $("confirmedWhatsappBtn");
    waBtn.href = waUrl || "#";
    waBtn.hidden = !waUrl;

    state.cart = [];
    saveCart();
    $("coNotes").value = "";
    $("coCashChange").value = "";
    $("cartEmpty").hidden = true;
    $("cartContent").hidden = true;
    $("orderConfirmedCard").hidden = false;
    showToast("Pedido enviado com sucesso!", "success");
  } catch (err) {
    errBox.textContent = friendlyError(err);
    errBox.hidden = false;
  } finally {
    state.checkout.submitting = false;
    btn.disabled = false;
    btn.textContent = "Confirmar pedido";
  }
}

function renderOrders() {
  const listEl = $("ordersList");
  if (!state.user) {
    listEl.innerHTML = `<div class="card empty-state">
      ${icon("ic-orders", "ico ico-xl muted-ico")}
      <p>Nenhum pedido encontrado neste aparelho.</p>
      <a href="#montar" class="btn btn-primary">Montar pedido</a>
    </div>`;
    return;
  }
  if (!state.orders.length) {
    listEl.innerHTML = `<div class="card empty-state">
      ${icon("ic-orders", "ico ico-xl muted-ico")}
      <p>Você ainda não fez nenhum pedido.</p>
      <a href="#montar" class="btn btn-primary">Montar pedido</a>
    </div>`;
    return;
  }
  listEl.innerHTML = state.orders.map((o) => {
    const meta = ORDER_STATUS_META[o.status] || { label: o.status, tone: "pending" };
    const flow = o.fulfillment === "retirada"
      ? ["recebido", "aceito", "em_preparo", "pronto_retirada", "entregue"]
      : ["recebido", "aceito", "em_preparo", "saiu_entrega", "entregue"];
    const curIdx = flow.indexOf(o.status);
    const badState = o.status === "recusado" || o.status === "cancelado";

    return `<article class="card order-card">
      <div class="order-head">
        <div>
          <strong class="num">Pedido #${esc(o.orderNumber || o.id.slice(-6).toUpperCase())}</strong>
          <div class="card-sub">${esc(formatDateTime(o.createdAt))} · ${o.fulfillment === "entrega" ? "Entrega" : "Retirada"}</div>
        </div>
        <span class="status-pill ${meta.tone}">${esc(meta.label)}</span>
      </div>
      ${badState && o.statusReason ? `<div class="notice error">${esc(o.statusReason)}</div>` : ""}
      ${!badState ? `<div class="timeline">${flow.map((st, idx) => `
        <span class="step-dot ${idx < curIdx ? "done" : idx === curIdx ? "current" : ""}">${esc(ORDER_STATUS_META[st].label)}</span>`).join("")}</div>` : ""}
      <div class="order-items-mini">
        ${(o.items || []).map((it) => {
          if (it.type === "product") return `<div>${it.quantity}× ${esc(it.name)} — <span class="num">${formatBRL(it.lineTotal)}</span></div>`;
          const ings = (it.ingredients || []).map((g) => g.name).join(", ");
          return `<div>${it.quantity}× Açaí ${esc(it.sizeName || "")}${ings ? ` (${esc(ings)})` : ""} — <span class="num">${formatBRL(it.lineTotal)}</span></div>`;
        }).join("")}
      </div>
      <div class="summary-row">
        <span>${esc(PAYMENT_LABELS[o.paymentMethod] || o.paymentMethod)}</span>
        <strong class="num">${formatBRL(o.total)}</strong>
      </div>
    </article>`;
  }).join("");
}

function renderProfile() {
  const signedPermanent = Boolean(state.user && !state.user.isAnonymous);
  $("authCard").hidden = signedPermanent;
  $("profileArea").hidden = !signedPermanent;
  $("navAdminDesktop").hidden = !state.isAdmin;
  $("profileGoAdmin").hidden = !state.isAdmin;
  if (!signedPermanent) return;

  const p = state.profile || {};
  $("profileDisplayName").textContent = p.name || state.user.displayName || "Cliente";
  $("profileDisplayEmail").textContent = state.user.email || "";
  $("profName").value = p.name || state.user.displayName || "";
  $("profPhone").value = formatPhone(p.phone || "");

  const photoUrl = safeStorageUrl(p.photoUrl);
  const avatarWrap = $("profileAvatarWrap");
  avatarWrap.innerHTML = photoUrl
    ? `<img src="${esc(photoUrl)}" alt="Foto de perfil" />`
    : icon("ic-profile", "ico ico-lg");
  $("profileRemovePhotoBtn").hidden = !photoUrl;

  const addrList = $("profileAddressesList");
  if (!state.addresses.length) {
    addrList.innerHTML = `<p class="card-sub">Nenhum endereço salvo ainda.</p>`;
  } else {
    addrList.innerHTML = state.addresses.map((a) => `
      <div class="addr-item">
        <div>
          <div class="card-title">${esc(a.label)} ${a.isDefault ? `<span class="meta-chip">Padrão</span>` : ""}</div>
          <div class="card-sub">${esc(a.street)}, ${esc(a.number)} — ${esc(a.neighborhood)}</div>
          ${a.complement || a.reference ? `<div class="card-sub">${esc([a.complement, a.reference].filter(Boolean).join(" · "))}</div>` : ""}
        </div>
        <div class="inline-actions">
          <button type="button" class="icon-btn" data-action="addr-edit" data-id="${esc(a.id)}" aria-label="Editar endereço">${icon("ic-edit")}</button>
          <button type="button" class="icon-btn" data-action="addr-del" data-id="${esc(a.id)}" aria-label="Excluir endereço">${icon("ic-trash")}</button>
        </div>
      </div>`).join("");
  }
}

function clearPendingAvatar() {
  if (state.pendingAvatar?.previewUrl) URL.revokeObjectURL(state.pendingAvatar.previewUrl);
  state.pendingAvatar = null;
  $("profilePhotoPreviewBox").hidden = true;
  $("profilePhotoProgressWrap").hidden = true;
  $("profilePhotoProgressBar").style.width = "0%";
  $("profilePhotoGallery").value = "";
  $("profilePhotoCamera").value = "";
}

async function handleAvatarPicked(file) {
  if (!file) return;
  clearPendingAvatar();
  try {
    const opt = await optimizeImageFile(file);
    state.pendingAvatar = opt;
    $("profilePhotoPreviewImg").src = opt.previewUrl;
    $("profilePhotoPreviewInfo").textContent = `Pronta para enviar (${formatBytes(opt.size)})`;
    $("profilePhotoPreviewBox").hidden = false;
  } catch (err) {
    showToast(err.message || "Arquivo inválido.", "error");
  }
}

async function confirmAvatarUpload() {
  if (!state.pendingAvatar || !state.user || state.user.isAnonymous || !storage) return;
  const confirmBtn = $("profilePhotoConfirmBtn");
  confirmBtn.disabled = true;
  $("profilePhotoProgressWrap").hidden = false;
  try {
    const uid = state.user.uid;
    const oldPath = state.profile?.photoPath || "";
    const newPath = `users/${uid}/avatar/${Date.now()}.${state.pendingAvatar.ext}`;
    const ref = storageRef(storage, newPath);
    const task = uploadBytesResumable(ref, state.pendingAvatar.blob, { contentType: state.pendingAvatar.contentType });
    await new Promise((resolve, reject) => {
      task.on(
        "state_changed",
        (snap) => {
          const pct = Math.round((snap.bytesTransferred / Math.max(1, snap.totalBytes)) * 100);
          $("profilePhotoProgressBar").style.width = `${pct}%`;
        },
        reject,
        resolve
      );
    });
    const url = await getDownloadURL(ref);
    await setDoc(doc(db, "users", uid), { photoUrl: url, photoPath: newPath }, { merge: true });
    if (oldPath && oldPath !== newPath) {
      deleteObject(storageRef(storage, oldPath)).catch(() => {});
    }
    state.profile = { ...(state.profile || {}), photoUrl: url, photoPath: newPath };
    clearPendingAvatar();
    renderProfile();
    showToast("Foto atualizada.", "success");
  } catch (err) {
    showToast(friendlyError(err), "error");
  } finally {
    confirmBtn.disabled = false;
  }
}

async function removeAvatarPhoto() {
  if (!state.user || !state.profile?.photoUrl) return;
  const ok = await openConfirm({
    title: "Remover foto",
    message: "Deseja remover sua foto de perfil?",
    confirmLabel: "Remover",
    danger: true
  });
  if (!ok) return;
  try {
    const oldPath = state.profile.photoPath || "";
    await setDoc(doc(db, "users", state.user.uid), { photoUrl: "", photoPath: "" }, { merge: true });
    if (oldPath) deleteObject(storageRef(storage, oldPath)).catch(() => {});
    state.profile = { ...state.profile, photoUrl: "", photoPath: "" };
    renderProfile();
    showToast("Foto removida.", "success");
  } catch (err) {
    showToast(friendlyError(err), "error");
  }
}

function renderAdminGate() {
  const allowed = Boolean(state.isAdmin && state.user && !state.user.isAnonymous);
  $("adminDenied").hidden = allowed;
  $("adminRoot").hidden = !allowed;
  if (allowed) {
    initAdminPanel({
      container: $("adminRoot"),
      user: state.user,
      store: state.store,
      sizes: state.sizes,
      ingredients: state.ingredients,
      products: state.products
    });
  } else {
    destroyAdminPanel();
  }
}

function unsubscribeUserListeners() {
  while (state.unsubs.length) {
    const fn = state.unsubs.pop();
    if (typeof fn === "function") fn();
  }
}

function subscribePublicCatalog() {
  if (!db) return;
  onSnapshot(doc(db, "config", "store"), (snap) => {
    state.store = snap.exists() ? { ...DEFAULT_STORE, ...snap.data() } : { ...DEFAULT_STORE };
    renderStoreMeta();
    if (state.route === "carrinho") renderCartAndCheckout();
    if (state.isAdmin) updateAdminCatalog({ store: state.store });
  });
  onSnapshot(collection(db, "sizes"), (snap) => {
    state.sizes = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999) || String(a.name).localeCompare(String(b.name), "pt-BR"));
    renderHome();
    if (state.route === "montar") renderBuilder();
    if (state.route === "carrinho") renderCartAndCheckout();
    if (state.isAdmin) updateAdminCatalog({ sizes: state.sizes });
  });
  onSnapshot(collection(db, "ingredients"), (snap) => {
    state.ingredients = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999) || String(a.name).localeCompare(String(b.name), "pt-BR"));
    if (state.route === "montar") renderBuilder();
    if (state.route === "carrinho") renderCartAndCheckout();
    if (state.isAdmin) updateAdminCatalog({ ingredients: state.ingredients });
  });
  onSnapshot(collection(db, "products"), (snap) => {
    state.products = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999) || String(a.name).localeCompare(String(b.name), "pt-BR"));
    renderHome();
    if (state.route === "carrinho") renderCartAndCheckout();
    if (state.isAdmin) updateAdminCatalog({ products: state.products });
  });
}

async function handleAuthUser(user) {
  unsubscribeUserListeners();
  destroyAdminPanel();
  state.user = user || null;
  state.profile = null;
  state.isAdmin = false;
  state.addresses = [];
  state.orders = [];

  if (!user || !db) {
    renderProfile();
    renderOrders();
    if (state.route === "admin") renderAdminGate();
    return;
  }

  state.unsubs.push(
    onSnapshot(
      query(collection(db, "orders"), where("userId", "==", user.uid), orderBy("createdAt", "desc")),
      (snap) => {
        state.orders = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        if (state.route === "pedidos") renderOrders();
      },
      () => { state.orders = []; }
    )
  );

  if (!user.isAnonymous) {
    state.unsubs.push(
      onSnapshot(doc(db, "users", user.uid), (snap) => {
        state.profile = snap.exists() ? snap.data() : { name: user.displayName || "", email: user.email || "", phone: "" };
        renderProfile();
        if (state.route === "carrinho") renderCartAndCheckout();
      })
    );
    state.unsubs.push(
      onSnapshot(collection(db, "users", user.uid, "addresses"), (snap) => {
        state.addresses = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        renderProfile();
        if (state.route === "carrinho") renderCartAndCheckout();
      })
    );
    try {
      const admSnap = await getDoc(doc(db, "admins", user.uid));
      state.isAdmin = admSnap.exists() && admSnap.data()?.active === true;
    } catch {
      state.isAdmin = false;
    }
  }

  renderProfile();
  if (state.route === "carrinho") renderCartAndCheckout();
  if (state.route === "pedidos") renderOrders();
  if (state.route === "admin") renderAdminGate();
}

function bindEvents() {
  window.addEventListener("hashchange", applyRoute);
  $("btnCartHeader").addEventListener("click", () => navigate("carrinho"));
  $("checkoutLoginBtn").addEventListener("click", () => navigate("perfil"));
  $("continueGuestBtn").addEventListener("click", () => navigate("montar"));
  $("coPhone").addEventListener("input", (e) => { e.target.value = formatPhone(e.target.value); });
  $("profPhone").addEventListener("input", (e) => { e.target.value = formatPhone(e.target.value); });
  $("signupPhone").addEventListener("input", (e) => { e.target.value = formatPhone(e.target.value); });

  $("builderQtyMinus").addEventListener("click", () => {
    if (state.builder.qty > 1) { state.builder.qty -= 1; renderBuilder(); }
  });
  $("builderQtyPlus").addEventListener("click", () => {
    if (state.builder.qty < 20) { state.builder.qty += 1; renderBuilder(); }
  });
  $("builderNote").addEventListener("input", (e) => { state.builder.note = e.target.value; });
  $("builderAddCartBtn").addEventListener("click", addCustomBowlToCart);

  $("clearCartBtn").addEventListener("click", async () => {
    if (!state.cart.length) return;
    const ok = await openConfirm({ title: "Limpar carrinho", message: "Deseja remover todos os itens do carrinho?", confirmLabel: "Limpar", danger: true });
    if (ok) { state.cart = []; saveCart(); renderCartAndCheckout(); }
  });

  $("fulfillEntregaBtn").addEventListener("click", () => { state.checkout.fulfillment = "entrega"; renderCartAndCheckout(); });
  $("fulfillRetiradaBtn").addEventListener("click", () => { state.checkout.fulfillment = "retirada"; renderCartAndCheckout(); });
  $("coSavedAddressSelect").addEventListener("change", (e) => {
    const addr = state.addresses.find((a) => a.id === e.target.value);
    if (addr) fillCheckoutAddress(addr);
  });
  $("checkoutForm").addEventListener("submit", handleCheckoutSubmit);

  $("authTabLogin").addEventListener("click", () => {
    $("authTabLogin").classList.add("active"); $("authTabLogin").setAttribute("aria-selected", "true");
    $("authTabSignup").classList.remove("active"); $("authTabSignup").setAttribute("aria-selected", "false");
    $("loginForm").hidden = false; $("signupForm").hidden = true;
  });
  $("authTabSignup").addEventListener("click", () => {
    $("authTabSignup").classList.add("active"); $("authTabSignup").setAttribute("aria-selected", "true");
    $("authTabLogin").classList.remove("active"); $("authTabLogin").setAttribute("aria-selected", "false");
    $("signupForm").hidden = false; $("loginForm").hidden = true;
  });

  $("loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = $("loginError"); errEl.hidden = true;
    const btn = $("loginSubmitBtn"); btn.disabled = true;
    try {
      await signInWithEmailAndPassword(auth, $("loginEmail").value.trim(), $("loginPassword").value);
      $("loginPassword").value = "";
      showToast("Bem-vindo(a) de volta!", "success");
    } catch (err) {
      errEl.textContent = friendlyError(err); errEl.hidden = false;
    } finally { btn.disabled = false; }
  });

  $("signupForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = $("signupError"); errEl.hidden = true;
    const name = $("signupName").value.trim();
    const phone = cleanDigits($("signupPhone").value);
    const email = $("signupEmail").value.trim();
    const password = $("signupPassword").value;
    if (name.length < 2) { errEl.textContent = "Informe seu nome completo."; errEl.hidden = false; return; }
    if (password.length < 6) { errEl.textContent = "A senha precisa ter pelo menos 6 caracteres."; errEl.hidden = false; return; }
    const btn = $("signupSubmitBtn"); btn.disabled = true;
    try {
      let cred = null;
      if (auth.currentUser && auth.currentUser.isAnonymous) {
        cred = await linkWithCredential(auth.currentUser, EmailAuthProvider.credential(email, password));
      } else {
        cred = await createUserWithEmailAndPassword(auth, email, password);
      }
      await updateProfile(cred.user, { displayName: name });
      await setDoc(doc(db, "users", cred.user.uid), {
        name, phone, email, photoUrl: "", photoPath: ""
      }, { merge: true });
      $("signupPassword").value = "";
      showToast("Conta criada com sucesso!", "success");
    } catch (err) {
      errEl.textContent = friendlyError(err); errEl.hidden = false;
    } finally { btn.disabled = false; }
  });

  $("forgotPasswordBtn").addEventListener("click", () => {
    $("resetEmail").value = $("loginEmail").value.trim();
    $("resetFeedback").hidden = true;
    $("resetModal").hidden = false;
  });
  $("resetCloseBtn").addEventListener("click", () => { $("resetModal").hidden = true; });
  $("resetModal").addEventListener("click", (e) => { if (e.target === $("resetModal")) $("resetModal").hidden = true; });
  $("resetForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fb = $("resetFeedback"); fb.hidden = true;
    const btn = $("resetSubmitBtn"); btn.disabled = true;
    try {
      await sendPasswordResetEmail(auth, $("resetEmail").value.trim());
      fb.className = "notice success";
      fb.textContent = "Se esse e-mail estiver cadastrado, enviamos um link para redefinir sua senha. Confira também a caixa de spam.";
      fb.hidden = false;
    } catch (err) {
      fb.className = "notice error";
      fb.textContent = friendlyError(err);
      fb.hidden = false;
    } finally { btn.disabled = false; }
  });

  $("profileGalleryBtn").addEventListener("click", () => $("profilePhotoGallery").click());
  $("profileCameraBtn").addEventListener("click", () => $("profilePhotoCamera").click());
  $("profilePhotoGallery").addEventListener("change", (e) => handleAvatarPicked(e.target.files?.[0]));
  $("profilePhotoCamera").addEventListener("change", (e) => handleAvatarPicked(e.target.files?.[0]));
  $("profilePhotoConfirmBtn").addEventListener("click", confirmAvatarUpload);
  $("profilePhotoCancelBtn").addEventListener("click", clearPendingAvatar);
  $("profileRemovePhotoBtn").addEventListener("click", removeAvatarPhoto);

  $("profileForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!state.user || state.user.isAnonymous) return;
    const name = $("profName").value.trim();
    const phone = cleanDigits($("profPhone").value);
    if (name.length < 2) { showToast("Informe seu nome.", "error"); return; }
    const btn = $("profSaveBtn"); btn.disabled = true;
    try {
      await updateProfile(state.user, { displayName: name });
      await setDoc(doc(db, "users", state.user.uid), { name, phone, email: state.user.email || "" }, { merge: true });
      showToast("Dados atualizados.", "success");
    } catch (err) {
      showToast(friendlyError(err), "error");
    } finally { btn.disabled = false; }
  });

  $("addAddressBtn").addEventListener("click", () => {
    $("addressForm").reset();
    $("addrId").value = "";
    $("addressForm").hidden = false;
  });
  $("addrCancelBtn").addEventListener("click", () => { $("addressForm").hidden = true; });
  $("addressForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!state.user || state.user.isAnonymous) return;
    const payload = {
      label: $("addrLabel").value.trim(),
      street: $("addrStreet").value.trim(),
      number: $("addrNumber").value.trim(),
      neighborhood: $("addrNeighborhood").value.trim(),
      complement: $("addrComplement").value.trim(),
      reference: $("addrReference").value.trim(),
      isDefault: $("addrDefault").checked
    };
    if (payload.label.length < 1 || payload.street.length < 2 || payload.number.length < 1 || payload.neighborhood.length < 2) {
      showToast("Preencha identificação, rua, número e bairro.", "error"); return;
    }
    const btn = $("addrSaveBtn"); btn.disabled = true;
    try {
      const colRef = collection(db, "users", state.user.uid, "addresses");
      const editId = $("addrId").value;
      if (payload.isDefault) {
        const batch = writeBatch(db);
        state.addresses.forEach((a) => {
          if (a.isDefault && a.id !== editId) batch.update(doc(colRef, a.id), { isDefault: false });
        });
        await batch.commit();
      }
      if (editId) await setDoc(doc(colRef, editId), payload, { merge: true });
      else await addDoc(colRef, payload);
      $("addressForm").hidden = true;
      showToast("Endereço salvo.", "success");
    } catch (err) {
      showToast(friendlyError(err), "error");
    } finally { btn.disabled = false; }
  });

  $("logoutBtn").addEventListener("click", async () => {
    const ok = await openConfirm({ title: "Sair", message: "Deseja sair da sua conta?", confirmLabel: "Sair" });
    if (!ok) return;
    await signOut(auth);
    showToast("Você saiu da conta.");
    navigate("inicio");
  });

  document.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-action]");
    if (!btn) return;
    const act = btn.dataset.action;
    const id = btn.dataset.id;

    if (act === "pick-size-go") {
      state.builder.sizeId = id;
      navigate("montar");
    } else if (act === "add-product") {
      addProductToCart(id);
    } else if (act === "select-size") {
      state.builder.sizeId = id;
      renderBuilder();
    } else if (act === "toggle-ing") {
      if (state.builder.ingredientIds.has(id)) state.builder.ingredientIds.delete(id);
      else if (state.builder.ingredientIds.size < 30) state.builder.ingredientIds.add(id);
      renderBuilder();
    } else if (act === "cart-inc") {
      const item = state.cart.find((c) => c.cartId === id);
      if (item && item.quantity < 20) { item.quantity += 1; saveCart(); renderCartAndCheckout(); }
    } else if (act === "cart-dec") {
      const item = state.cart.find((c) => c.cartId === id);
      if (!item) return;
      if (item.quantity > 1) item.quantity -= 1;
      else state.cart = state.cart.filter((c) => c.cartId !== id);
      saveCart(); renderCartAndCheckout();
    } else if (act === "cart-remove") {
      state.cart = state.cart.filter((c) => c.cartId !== id);
      saveCart(); renderCartAndCheckout();
    } else if (act === "pick-payment") {
      state.checkout.paymentMethod = btn.dataset.pm;
      renderCartAndCheckout();
    } else if (act === "addr-edit") {
      const a = state.addresses.find((x) => x.id === id);
      if (!a) return;
      $("addrId").value = a.id;
      $("addrLabel").value = a.label || "";
      $("addrStreet").value = a.street || "";
      $("addrNumber").value = a.number || "";
      $("addrNeighborhood").value = a.neighborhood || "";
      $("addrComplement").value = a.complement || "";
      $("addrReference").value = a.reference || "";
      $("addrDefault").checked = Boolean(a.isDefault);
      $("addressForm").hidden = false;
    } else if (act === "addr-del") {
      const ok = await openConfirm({ title: "Excluir endereço", message: "Deseja remover este endereço?", confirmLabel: "Excluir", danger: true });
      if (ok && state.user) {
        try {
          await deleteDoc(doc(db, "users", state.user.uid, "addresses", id));
          showToast("Endereço removido.", "success");
        } catch (err) { showToast(friendlyError(err), "error"); }
      }
    }
  });
}

function boot() {
  bindEvents();
  bindImageFallbacks(document);
  updateCartBadge();
  renderStoreMeta();
  if (!isFirebaseConfigured()) {
    $("configNotice").hidden = false;
    applyRoute();
    return;
  }
  subscribePublicCatalog();
  onAuthStateChanged(auth, (user) => {
    handleAuthUser(user);
  });
  applyRoute();
}

boot();
