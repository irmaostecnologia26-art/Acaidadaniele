import {
  db, storage,
  collection, doc, getDocs, setDoc, addDoc, updateDoc, deleteDoc,
  onSnapshot, query, orderBy, limit, serverTimestamp, arrayUnion,
  storageRef, uploadBytesResumable, getDownloadURL, deleteObject
} from "./firebase.js";
import {
  esc, icon, formatBRL, toCents, centsToReais, cleanDigits, formatPhone,
  buildWhatsappUrl, formatDateTime, friendlyError, renderCatalogMedia,
  bindImageFallbacks, showToast, openConfirm, optimizeImageFile, formatBytes,
  ORDER_STATUS_META, PAYMENT_LABELS
} from "./ui.js";

const admState = {
  mounted: false,
  container: null,
  user: null,
  tab: "orders",
  orderFilter: "todos",
  customerQuery: "",
  store: {},
  sizes: [],
  ingredients: [],
  products: [],
  orders: [],
  customers: [],
  ordersLoadedOnce: false,
  unsubs: [],
  editing: { type: "", id: "", data: null },
  pendingPhoto: null
};

function playNewOrderChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.setValueAtTime(880, ctx.currentTime + 0.14);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.45);
  } catch {}
}

function clearPendingPhoto() {
  if (admState.pendingPhoto?.previewUrl) URL.revokeObjectURL(admState.pendingPhoto.previewUrl);
  admState.pendingPhoto = null;
}

export function destroyAdminPanel() {
  clearPendingPhoto();
  while (admState.unsubs.length) {
    const fn = admState.unsubs.pop();
    if (typeof fn === "function") fn();
  }
  admState.mounted = false;
  admState.ordersLoadedOnce = false;
  if (admState.container) admState.container.innerHTML = "";
}

export function updateAdminCatalog(patch) {
  Object.assign(admState, patch);
  if (admState.mounted && ["sizes", "ingredients", "products", "config"].includes(admState.tab) && !admState.editing.type) {
    renderAdminBody();
  }
}

export function initAdminPanel({ container, user, store, sizes, ingredients, products }) {
  if (!container || !user) return;
  admState.container = container;
  admState.user = user;
  admState.store = store || {};
  admState.sizes = sizes || [];
  admState.ingredients = ingredients || [];
  admState.products = products || [];

  if (!admState.mounted) {
    admState.mounted = true;
    admState.ordersLoadedOnce = false;
    admState.unsubs.push(
      onSnapshot(query(collection(db, "orders"), orderBy("createdAt", "desc"), limit(300)), (snap) => {
        if (admState.ordersLoadedOnce) {
          const addedNew = snap.docChanges().some((ch) => ch.type === "added" && ch.doc.data().status === "recebido");
          if (addedNew) {
            playNewOrderChime();
            showToast("Novo pedido recebido!", "success");
          }
        }
        admState.orders = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        admState.ordersLoadedOnce = true;
        if (admState.tab === "orders" || admState.tab === "customers") renderAdminBody();
      })
    );
    admState.unsubs.push(
      onSnapshot(query(collection(db, "users"), limit(250)), (snap) => {
        admState.customers = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
          .sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "pt-BR"));
        if (admState.tab === "customers") renderAdminBody();
      })
    );
    bindAdminDelegation(container);
  }
  renderAdminShell();
}

function renderAdminShell() {
  const tabs = [
    ["orders", "Pedidos", "ic-orders"],
    ["sizes", "Tamanhos", "ic-ruler"],
    ["ingredients", "Ingredientes", "ic-ingredients"],
    ["products", "Produtos", "ic-box"],
    ["customers", "Clientes", "ic-users"],
    ["config", "Configurações", "ic-settings"]
  ];
  admState.container.innerHTML = `
    <div class="admin-tabs" role="tablist">
      ${tabs.map(([id, label, ic]) => `
        <button type="button" class="admin-tab ${admState.tab === id ? "active" : ""}" data-adm-tab="${id}">
          ${icon(ic)}<span>${label}</span>
        </button>`).join("")}
    </div>
    <div id="adminBody" class="form-stack" style="margin-top:12px;"></div>`;
  renderAdminBody();
}

function renderAdminBody() {
  const body = document.getElementById("adminBody");
  if (!body) return;
  if (admState.tab === "orders") body.innerHTML = renderOrdersTab();
  else if (admState.tab === "sizes") body.innerHTML = renderCatalogTab("sizes", "Tamanhos de açaí", "ic-bowl");
  else if (admState.tab === "ingredients") body.innerHTML = renderCatalogTab("ingredients", "Ingredientes e adicionais", "ic-ingredients");
  else if (admState.tab === "products") body.innerHTML = renderCatalogTab("products", "Produtos", "ic-box");
  else if (admState.tab === "customers") body.innerHTML = renderCustomersTab();
  else if (admState.tab === "config") body.innerHTML = renderConfigTab();
  bindImageFallbacks(body);
  bindFormListeners(body);
}

function isSameDay(ts, refDate) {
  if (!ts) return false;
  const d = typeof ts.toDate === "function" ? ts.toDate() : new Date(ts);
  if (Number.isNaN(d.getTime())) return false;
  return d.getFullYear() === refDate.getFullYear() && d.getMonth() === refDate.getMonth() && d.getDate() === refDate.getDate();
}

function filterOrders() {
  const f = admState.orderFilter;
  if (f === "recebidos") return admState.orders.filter((o) => o.status === "recebido");
  if (f === "andamento") return admState.orders.filter((o) => ["aceito", "em_preparo", "saiu_entrega", "pronto_retirada"].includes(o.status));
  if (f === "entregues") return admState.orders.filter((o) => o.status === "entregue");
  if (f === "cancelados") return admState.orders.filter((o) => ["recusado", "cancelado"].includes(o.status));
  return admState.orders;
}

function renderOrdersTab() {
  const now = new Date();
  const validAll = admState.orders.filter((o) => !["recusado", "cancelado"].includes(o.status));
  const todayValid = validAll.filter((o) => isSameDay(o.createdAt, now));
  const todayRevenue = todayValid.reduce((s, o) => s + toCents(o.total), 0);

  const list = filterOrders();
  const filteredValid = list.filter((o) => !["recusado", "cancelado"].includes(o.status));
  const filteredRevenue = filteredValid.reduce((s, o) => s + toCents(o.total), 0);
  const avgTicket = filteredValid.length ? filteredRevenue / filteredValid.length : 0;

  const filters = [
    ["todos", `Todos (${admState.orders.length})`],
    ["recebidos", `Recebidos (${admState.orders.filter((o) => o.status === "recebido").length})`],
    ["andamento", "Em andamento"],
    ["entregues", "Entregues"],
    ["cancelados", "Recusados / Cancelados"]
  ];

  return `
    <div class="stats-grid">
      <div class="stat-card"><span class="stat-label">Pedidos hoje</span><span class="stat-value">${todayValid.length}</span></div>
      <div class="stat-card"><span class="stat-label">Vendas hoje</span><span class="stat-value">${formatBRL(centsToReais(todayRevenue))}</span></div>
      <div class="stat-card"><span class="stat-label">Total no filtro</span><span class="stat-value">${formatBRL(centsToReais(filteredRevenue))}</span></div>
      <div class="stat-card"><span class="stat-label">Ticket médio</span><span class="stat-value">${formatBRL(centsToReais(avgTicket))}</span></div>
    </div>
    <div class="section-head">
      <div class="filter-row">
        ${filters.map(([id, lbl]) => `<button type="button" class="chip-btn ${admState.orderFilter === id ? "active" : ""}" data-adm-filter="${id}">${lbl}</button>`).join("")}
      </div>
      <button type="button" class="btn btn-sm btn-secondary" data-adm-act="export-csv">${icon("ic-download")}<span>Exportar CSV</span></button>
    </div>
    ${list.length === 0 ? `<div class="card empty-state"><p>Nenhum pedido neste filtro.</p></div>` : list.map(renderAdminOrderCard).join("")}`;
}

function renderAdminOrderCard(o) {
  const meta = ORDER_STATUS_META[o.status] || { label: o.status, tone: "pending" };
  const waUrl = buildWhatsappUrl(o.customerPhone, `Olá, ${o.customerName}! Sobre seu pedido #${o.orderNumber || ""} no ${admState.store.storeName || "Açaí da Daniela"}:`);
  const actions = [];
  if (o.status === "recebido") {
    actions.push(`<button type="button" class="btn btn-sm btn-primary" data-adm-act="order-status" data-id="${esc(o.id)}" data-status="aceito">Aceitar</button>`);
    actions.push(`<button type="button" class="btn btn-sm btn-danger" data-adm-act="order-refuse" data-id="${esc(o.id)}">Recusar</button>`);
  } else if (o.status === "aceito") {
    actions.push(`<button type="button" class="btn btn-sm btn-primary" data-adm-act="order-status" data-id="${esc(o.id)}" data-status="em_preparo">Em preparo</button>`);
    actions.push(`<button type="button" class="btn btn-sm btn-danger" data-adm-act="order-status" data-id="${esc(o.id)}" data-status="cancelado">Cancelar</button>`);
  } else if (o.status === "em_preparo") {
    const next = o.fulfillment === "retirada" ? "pronto_retirada" : "saiu_entrega";
    actions.push(`<button type="button" class="btn btn-sm btn-primary" data-adm-act="order-status" data-id="${esc(o.id)}" data-status="${next}">${esc(ORDER_STATUS_META[next].label)}</button>`);
    actions.push(`<button type="button" class="btn btn-sm btn-danger" data-adm-act="order-status" data-id="${esc(o.id)}" data-status="cancelado">Cancelar</button>`);
  } else if (o.status === "saiu_entrega" || o.status === "pronto_retirada") {
    actions.push(`<button type="button" class="btn btn-sm btn-primary" data-adm-act="order-status" data-id="${esc(o.id)}" data-status="entregue">Marcar entregue</button>`);
  }

  return `<article class="card order-card">
    <div class="order-head">
      <div>
        <strong class="num">#${esc(o.orderNumber || o.id.slice(-6).toUpperCase())} — ${esc(o.customerName)}</strong>
        <div class="card-sub">${esc(formatDateTime(o.createdAt))} · ${o.fulfillment === "entrega" ? "Entrega" : "Retirada"} · ${esc(formatPhone(o.customerPhone))}</div>
      </div>
      <span class="status-pill ${meta.tone}">${esc(meta.label)}</span>
    </div>
    ${o.fulfillment === "entrega" && o.address ? `<div class="card-sub"><strong>Endereço:</strong> ${esc(o.address.street)}, ${esc(o.address.number)} — ${esc(o.address.neighborhood)}${o.address.complement ? `, ${esc(o.address.complement)}` : ""}${o.address.reference ? ` (${esc(o.address.reference)})` : ""}</div>` : ""}
    <div class="order-items-mini">
      ${(o.items || []).map((it) => {
        if (it.type === "product") return `<div>${it.quantity}× ${esc(it.name)} — <strong class="num">${formatBRL(it.lineTotal)}</strong>${it.note ? ` <em>(${esc(it.note)})</em>` : ""}</div>`;
        const ings = (it.ingredients || []).map((g) => g.name).join(", ");
        return `<div>${it.quantity}× Açaí ${esc(it.sizeName || "")}${ings ? `: ${esc(ings)}` : ""} — <strong class="num">${formatBRL(it.lineTotal)}</strong>${it.note ? ` <em>(${esc(it.note)})</em>` : ""}</div>`;
      }).join("")}
      ${o.notes ? `<div><strong>Obs.:</strong> ${esc(o.notes)}</div>` : ""}
    </div>
    <div class="summary-row">
      <span>${esc(PAYMENT_LABELS[o.paymentMethod] || o.paymentMethod)}${o.cashChangeFor ? ` (troco p/ ${formatBRL(o.cashChangeFor)})` : ""}</span>
      <strong class="num">${formatBRL(o.total)}</strong>
    </div>
    <div class="inline-actions">
      ${actions.join("")}
      ${waUrl ? `<a href="${esc(waUrl)}" target="_blank" rel="noopener" class="btn btn-sm btn-whatsapp">${icon("ic-whatsapp")}<span>WhatsApp</span></a>` : ""}
    </div>
  </article>`;
}

function renderCatalogTab(col, title, fallbackIcon) {
  const list = admState[col] || [];
  const editingHere = admState.editing.type === col;
  const item = editingHere ? (admState.editing.data || {}) : null;

  return `
    <div class="section-head">
      <h2>${esc(title)}</h2>
      <button type="button" class="btn btn-sm btn-primary" data-adm-act="new-item" data-col="${col}">${icon("ic-plus")}<span>Novo</span></button>
    </div>
    ${editingHere ? renderItemEditor(col, item, fallbackIcon) : ""}
    ${list.length === 0 ? `<div class="card empty-state"><p>Nenhum item cadastrado ainda.</p></div>` : list.map((it) => `
      <div class="admin-item-row ${it.active ? "" : "inactive-row"}">
        <div class="admin-item-main">
          ${renderCatalogMedia(it, fallbackIcon, "admin-thumb")}
          <div class="admin-item-info">
            <div class="card-title">${esc(it.name)}</div>
            <div class="card-sub">
              ${col === "sizes" ? esc([it.volume, it.includedCount > 0 ? `${it.includedCount} inclusos` : ""].filter(Boolean).join(" · ")) : ""}
              ${col === "ingredients" ? esc([it.category || "Acompanhamentos", it.freeEligible !== false ? "Incluso na cota" : "Adicional pago"].join(" · ")) : ""}
              ${col === "products" ? esc([it.category || "Geral", it.description || ""].filter(Boolean).join(" · ")) : ""}
            </div>
            <div class="card-price">${formatBRL(it.price)} ${it.active ? "" : `<span class="meta-chip">Inativo</span>`}</div>
          </div>
        </div>
        <div class="inline-actions">
          <button type="button" class="btn btn-sm btn-secondary" data-adm-act="toggle-active" data-col="${col}" data-id="${esc(it.id)}">${it.active ? "Desativar" : "Ativar"}</button>
          <button type="button" class="icon-btn" data-adm-act="edit-item" data-col="${col}" data-id="${esc(it.id)}" aria-label="Editar">${icon("ic-edit")}</button>
          <button type="button" class="icon-btn" data-adm-act="delete-item" data-col="${col}" data-id="${esc(it.id)}" aria-label="Excluir">${icon("ic-trash")}</button>
        </div>
      </div>`).join("")}`;
}

function renderItemEditor(col, item, fallbackIcon) {
  const isEdit = Boolean(admState.editing.id);
  const pending = admState.pendingPhoto;
  const hasCurrent = Boolean(item.imageUrl);
  return `
    <form id="admItemForm" class="card form-stack" data-col="${col}" novalidate>
      <h3>${isEdit ? "Editar item" : "Novo item"}</h3>
      <div class="form-grid">
        <label class="field"><span>Nome</span><input type="text" id="admItemName" maxlength="80" value="${esc(item.name || "")}" required /></label>
        <label class="field"><span>Preço (R$)</span><input type="number" id="admItemPrice" min="0" max="10000" step="0.01" inputmode="decimal" value="${esc(item.price ?? 0)}" required /></label>
        ${col === "sizes" ? `
          <label class="field"><span>Volume / descrição (ex.: 500 ml)</span><input type="text" id="admItemVolume" maxlength="40" value="${esc(item.volume || "")}" /></label>
          <label class="field"><span>Acompanhamentos inclusos</span><input type="number" id="admItemIncluded" min="0" max="30" step="1" value="${esc(item.includedCount ?? 3)}" /></label>
        ` : ""}
        ${col === "ingredients" ? `
          <label class="field"><span>Categoria</span>
            <select id="admItemCategory">
              ${["Frutas", "Acompanhamentos", "Coberturas", "Adicionais"].map((c) => `<option value="${c}" ${(item.category || "Acompanhamentos") === c ? "selected" : ""}>${c}</option>`).join("")}
            </select>
          </label>
          <label class="check-row" style="align-self:end;"><input type="checkbox" id="admItemFreeEligible" ${item.freeEligible !== false ? "checked" : ""} /><span>Entra na cota inclusa do tamanho</span></label>
        ` : ""}
        ${col === "products" ? `
          <label class="field"><span>Categoria</span><input type="text" id="admItemCategory" maxlength="40" value="${esc(item.category || "Especiais")}" /></label>
          <label class="field span-2"><span>Descrição</span><textarea id="admItemDescription" rows="2" maxlength="280">${esc(item.description || "")}</textarea></label>
        ` : ""}
        <label class="field"><span>Ordem de exibição</span><input type="number" id="admItemOrder" min="0" max="9999" step="1" value="${esc(item.sortOrder ?? 0)}" /></label>
        <label class="check-row" style="align-self:end;"><input type="checkbox" id="admItemActive" ${item.active !== false ? "checked" : ""} /><span>Ativo e visível na loja</span></label>
      </div>

      <div class="photo-uploader">
        <strong>Foto do item</strong>
        <div class="inline-actions">
          <input type="file" id="admPhotoGallery" accept="image/jpeg,image/png,image/webp" hidden />
          <input type="file" id="admPhotoCamera" accept="image/jpeg,image/png,image/webp" capture="environment" hidden />
          <button type="button" class="btn btn-sm btn-secondary" data-adm-act="pick-gallery">${icon("ic-gallery")}<span>${hasCurrent ? "Substituir pela galeria" : "Escolher da galeria"}</span></button>
          <button type="button" class="btn btn-sm btn-secondary" data-adm-act="pick-camera">${icon("ic-camera")}<span>Tirar foto</span></button>
          ${isEdit && hasCurrent ? `<button type="button" class="btn btn-sm btn-danger" data-adm-act="remove-item-photo" data-col="${col}" data-id="${esc(admState.editing.id)}">Remover foto</button>` : ""}
        </div>
        ${pending ? `
          <div class="preview-box" style="padding:10px;border-radius:10px;">
            <img src="${esc(pending.previewUrl)}" alt="Pré-visualização" class="preview-thumb" />
            <div class="preview-meta">
              <p>Foto selecionada (${formatBytes(pending.size)}) — clique em confirmar para salvar.</p>
              <div class="progress-track" id="admPhotoProgressWrap" hidden><div class="progress-bar" id="admPhotoProgressBar"></div></div>
              <div class="inline-actions">
                ${isEdit ? `<button type="button" class="btn btn-sm btn-primary" data-adm-act="upload-photo-now" data-col="${col}" data-id="${esc(admState.editing.id)}">Confirmar foto</button>` : `<span class="meta-chip">Será enviada ao salvar</span>`}
                <button type="button" class="btn btn-sm btn-secondary" data-adm-act="cancel-photo">Cancelar</button>
              </div>
            </div>
          </div>` : (hasCurrent ? `<div class="preview-box" style="padding:8px;border-radius:10px;">${renderCatalogMedia(item, fallbackIcon, "admin-thumb")}<span class="card-sub">Foto atual publicada</span></div>` : `<span class="card-sub">Sem foto enviada.</span>`)}
      </div>

      <div class="inline-actions">
        <button type="submit" class="btn btn-primary" id="admItemSaveBtn">Salvar</button>
        <button type="button" class="btn btn-secondary" data-adm-act="cancel-edit">Cancelar</button>
      </div>
    </form>`;
}

function renderCustomersTab() {
  const q = admState.customerQuery.toLowerCase().trim();
  const list = admState.customers.filter((c) => {
    if (!q) return true;
    return [c.name, c.email, c.phone].some((v) => String(v || "").toLowerCase().includes(q));
  });
  return `
    <div class="search-bar">
      ${icon("ic-search")}
      <input type="search" id="admCustomerSearch" class="field" style="width:100%;min-height:44px;border:1px solid var(--line);border-radius:10px;padding:9px 12px 9px 38px;" value="${esc(admState.customerQuery)}" placeholder="Buscar por nome, e-mail ou telefone" />
    </div>
    ${list.length === 0 ? `<div class="card empty-state"><p>Nenhum cliente encontrado.</p></div>` : list.map((c) => {
      const custOrders = admState.orders.filter((o) => o.userId === c.id);
      const last = custOrders[0];
      return `<div class="card form-stack">
        <div class="order-head">
          <div>
            <div class="card-title">${esc(c.name || "Sem nome")}</div>
            <div class="card-sub">${esc(c.email || "")}${c.phone ? ` · ${esc(formatPhone(c.phone))}` : ""}</div>
          </div>
          <span class="meta-chip">${custOrders.length} pedido(s)</span>
        </div>
        ${last ? `<div class="card-sub">Último pedido: #${esc(last.orderNumber || "")} em ${esc(formatDateTime(last.createdAt))} (${formatBRL(last.total)})</div>` : ""}
        <div class="inline-actions">
          <button type="button" class="btn btn-sm btn-secondary" data-adm-act="view-cust-addr" data-id="${esc(c.id)}">Ver endereços</button>
          ${c.phone && buildWhatsappUrl(c.phone) ? `<a href="${esc(buildWhatsappUrl(c.phone))}" target="_blank" rel="noopener" class="btn btn-sm btn-whatsapp">${icon("ic-whatsapp")}<span>WhatsApp</span></a>` : ""}
        </div>
        <div id="custAddr-${esc(c.id)}" class="card-sub" hidden></div>
      </div>`;
    }).join("")}`;
}

function renderConfigTab() {
  const s = admState.store || {};
  const pm = Array.isArray(s.acceptedPayments) && s.acceptedPayments.length ? s.acceptedPayments : ["pix", "cartao", "dinheiro"];
  return `
    <form id="admConfigForm" class="card form-stack" novalidate>
      <h2>Configurações da loja</h2>
      <div class="form-grid">
        <label class="field"><span>Nome da loja</span><input type="text" id="cfgName" maxlength="80" value="${esc(s.storeName || "Açaí da Daniela")}" required /></label>
        <label class="field"><span>WhatsApp (com DDD)</span><input type="tel" id="cfgWhatsapp" maxlength="20" value="${esc(s.whatsapp || "")}" placeholder="Ex.: 41999990000" /></label>
        <label class="field span-2"><span>Endereço para retirada</span><input type="text" id="cfgAddress" maxlength="200" value="${esc(s.storeAddress || "")}" /></label>
        <label class="field"><span>Horário de funcionamento</span><input type="text" id="cfgHours" maxlength="200" value="${esc(s.openingHours || "")}" placeholder="Ex.: Ter a Dom, 14h às 22h" /></label>
        <label class="field"><span>Tempo médio estimado</span><input type="text" id="cfgEta" maxlength="60" value="${esc(s.estimatedTime || "")}" placeholder="Ex.: 30 a 45 min" /></label>
        <label class="field"><span>Taxa de entrega (R$)</span><input type="number" id="cfgFee" min="0" max="1000" step="0.01" inputmode="decimal" value="${esc(s.deliveryFee ?? 0)}" /></label>
        <label class="field"><span>Pedido mínimo (R$)</span><input type="number" id="cfgMin" min="0" max="1000" step="0.01" inputmode="decimal" value="${esc(s.minOrderValue ?? 0)}" /></label>
        <label class="field span-2"><span>Chave Pix (opcional, exibida para conferência)</span><input type="text" id="cfgPix" maxlength="120" value="${esc(s.pixKey || "")}" /></label>
      </div>
      <div class="field">
        <span>Formas de pagamento aceitas</span>
        <div class="inline-actions">
          <label class="check-row"><input type="checkbox" name="cfgPm" value="pix" ${pm.includes("pix") ? "checked" : ""} /><span>Pix</span></label>
          <label class="check-row"><input type="checkbox" name="cfgPm" value="cartao" ${pm.includes("cartao") ? "checked" : ""} /><span>Cartão na entrega</span></label>
          <label class="check-row"><input type="checkbox" name="cfgPm" value="dinheiro" ${pm.includes("dinheiro") ? "checked" : ""} /><span>Dinheiro</span></label>
        </div>
      </div>
      <label class="check-row"><input type="checkbox" id="cfgIsOpen" ${s.isOpen !== false ? "checked" : ""} /><span>Loja aberta para receber pedidos</span></label>
      <button type="submit" class="btn btn-primary" id="cfgSaveBtn">Salvar configurações</button>
    </form>

    <div class="card form-stack">
      <h3>Backup dos dados</h3>
      <p>Salve uma cópia antes de grandes alterações de cardápio ou preços.</p>
      <div class="inline-actions">
        <button type="button" class="btn btn-secondary" data-adm-act="backup-server">Salvar backup no Firebase</button>
        <button type="button" class="btn btn-secondary" data-adm-act="backup-json">${icon("ic-download")}<span>Baixar backup (.json)</span></button>
      </div>
    </div>`;
}

async function saveBackupSnapshot(type, label = "") {
  if (!admState.user) return;
  try {
    await addDoc(collection(db, "backups"), {
      type,
      label,
      createdBy: admState.user.uid,
      createdAt: serverTimestamp(),
      config: admState.store,
      sizes: admState.sizes,
      ingredients: admState.ingredients,
      products: admState.products
    });
  } catch {}
}

async function uploadPhotoToStorage(col, itemId, photoObj) {
  const path = `catalog/${col}/${itemId}/${Date.now()}.${photoObj.ext}`;
  const ref = storageRef(storage, path);
  const task = uploadBytesResumable(ref, photoObj.blob, { contentType: photoObj.contentType });
  const bar = document.getElementById("admPhotoProgressBar");
  const wrap = document.getElementById("admPhotoProgressWrap");
  if (wrap) wrap.hidden = false;
  await new Promise((resolve, reject) => {
    task.on(
      "state_changed",
      (snap) => {
        if (bar) bar.style.width = `${Math.round((snap.bytesTransferred / Math.max(1, snap.totalBytes)) * 100)}%`;
      },
      reject,
      resolve
    );
  });
  const url = await getDownloadURL(ref);
  return { imageUrl: url, imagePath: path };
}

function csvCell(v) {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
}

function exportOrdersCsv() {
  const rows = filterOrders();
  const header = ["Pedido", "Data", "Cliente", "Telefone", "Recebimento", "Status", "Pagamento", "Total"];
  const lines = [header.map(csvCell).join(",")];
  for (const o of rows) {
    lines.push([
      o.orderNumber || o.id,
      formatDateTime(o.createdAt),
      o.customerName || "",
      o.customerPhone || "",
      o.fulfillment || "",
      ORDER_STATUS_META[o.status]?.label || o.status,
      PAYMENT_LABELS[o.paymentMethod] || o.paymentMethod,
      Number(o.total || 0).toFixed(2).replace(".", ",")
    ].map(csvCell).join(","));
  }
  const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `pedidos-acai-daniela-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function bindFormListeners(root) {
  const search = root.querySelector("#admCustomerSearch");
  if (search) {
    search.addEventListener("input", (e) => {
      admState.customerQuery = e.target.value;
      const pos = e.target.selectionStart;
      renderAdminBody();
      const s2 = document.getElementById("admCustomerSearch");
      if (s2) { s2.focus(); s2.setSelectionRange(pos, pos); }
    });
  }

  const gIn = root.querySelector("#admPhotoGallery");
  const cIn = root.querySelector("#admPhotoCamera");
  const onPick = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    clearPendingPhoto();
    try {
      admState.pendingPhoto = await optimizeImageFile(file);
      renderAdminBody();
    } catch (err) {
      showToast(err.message || "Arquivo inválido.", "error");
    }
  };
  if (gIn) gIn.addEventListener("change", onPick);
  if (cIn) cIn.addEventListener("change", onPick);

  const itemForm = root.querySelector("#admItemForm");
  if (itemForm) {
    itemForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const col = itemForm.dataset.col;
      const name = document.getElementById("admItemName").value.trim();
      const price = Math.round(Number(document.getElementById("admItemPrice").value || 0) * 100) / 100;
      const sortOrder = Math.max(0, parseInt(document.getElementById("admItemOrder").value || "0", 10) || 0);
      const active = document.getElementById("admItemActive").checked;
      if (!name || !Number.isFinite(price) || price < 0) {
        showToast("Preencha nome e preço válidos.", "error"); return;
      }
      const data = { name, price, sortOrder, active };
      if (col === "sizes") {
        data.volume = document.getElementById("admItemVolume").value.trim();
        data.includedCount = Math.max(0, parseInt(document.getElementById("admItemIncluded").value || "0", 10) || 0);
      } else if (col === "ingredients") {
        data.category = document.getElementById("admItemCategory").value;
        data.freeEligible = document.getElementById("admItemFreeEligible").checked;
      } else if (col === "products") {
        data.category = document.getElementById("admItemCategory").value.trim() || "Especiais";
        data.description = document.getElementById("admItemDescription").value.trim();
        data.featured = true;
      }
      const btn = document.getElementById("admItemSaveBtn");
      btn.disabled = true;
      try {
        let itemId = admState.editing.id;
        const oldPath = admState.editing.data?.imagePath || "";
        if (itemId) {
          await setDoc(doc(db, col, itemId), data, { merge: true });
        } else {
          const ref = await addDoc(collection(db, col), { ...data, imageUrl: "", imagePath: "" });
          itemId = ref.id;
        }
        if (admState.pendingPhoto) {
          const imgMeta = await uploadPhotoToStorage(col, itemId, admState.pendingPhoto);
          await updateDoc(doc(db, col, itemId), imgMeta);
          if (oldPath && oldPath !== imgMeta.imagePath) deleteObject(storageRef(storage, oldPath)).catch(() => {});
          clearPendingPhoto();
        }
        admState.editing = { type: "", id: "", data: null };
        showToast("Item salvo.", "success");
        renderAdminBody();
      } catch (err) {
        showToast(friendlyError(err), "error");
      } finally { btn.disabled = false; }
    });
  }

  const cfgForm = root.querySelector("#admConfigForm");
  if (cfgForm) {
    cfgForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const acceptedPayments = [...cfgForm.querySelectorAll('input[name="cfgPm"]:checked')].map((el) => el.value);
      if (!acceptedPayments.length) { showToast("Escolha pelo menos uma forma de pagamento.", "error"); return; }
      const payload = {
        storeName: document.getElementById("cfgName").value.trim() || "Açaí da Daniela",
        whatsapp: cleanDigits(document.getElementById("cfgWhatsapp").value),
        storeAddress: document.getElementById("cfgAddress").value.trim(),
        openingHours: document.getElementById("cfgHours").value.trim(),
        estimatedTime: document.getElementById("cfgEta").value.trim(),
        deliveryFee: Math.round(Math.max(0, Number(document.getElementById("cfgFee").value || 0)) * 100) / 100,
        minOrderValue: Math.round(Math.max(0, Number(document.getElementById("cfgMin").value || 0)) * 100) / 100,
        pixKey: document.getElementById("cfgPix").value.trim(),
        isOpen: document.getElementById("cfgIsOpen").checked,
        acceptedPayments
      };
      const btn = document.getElementById("cfgSaveBtn");
      btn.disabled = true;
      try {
        await saveBackupSnapshot("pre_config", "Backup automático antes de alterar configurações");
        await setDoc(doc(db, "config", "store"), payload);
        showToast("Configurações salvas.", "success");
      } catch (err) {
        showToast(friendlyError(err), "error");
      } finally { btn.disabled = false; }
    });
  }
}

function bindAdminDelegation(container) {
  container.addEventListener("click", async (e) => {
    const tabBtn = e.target.closest("[data-adm-tab]");
    if (tabBtn) {
      clearPendingPhoto();
      admState.editing = { type: "", id: "", data: null };
      admState.tab = tabBtn.dataset.admTab;
      renderAdminShell();
      return;
    }
    const filterBtn = e.target.closest("[data-adm-filter]");
    if (filterBtn) {
      admState.orderFilter = filterBtn.dataset.admFilter;
      renderAdminBody();
      return;
    }
    const btn = e.target.closest("[data-adm-act]");
    if (!btn) return;
    const act = btn.dataset.admAct;
    const col = btn.dataset.col;
    const id = btn.dataset.id;

    try {
      if (act === "order-status") {
        const status = btn.dataset.status;
        await updateDoc(doc(db, "orders", id), {
          status,
          updatedAt: serverTimestamp(),
          updatedBy: admState.user.uid,
          statusHistory: arrayUnion({ status, at: new Date().toISOString(), by: admState.user.uid })
        });
        showToast(`Pedido atualizado: ${ORDER_STATUS_META[status]?.label || status}.`, "success");
      } else if (act === "order-refuse") {
        const ok = await openConfirm({
          title: "Recusar pedido",
          message: "Confirmar recusa deste pedido?",
          confirmLabel: "Recusar",
          danger: true
        });
        if (!ok) return;
        await updateDoc(doc(db, "orders", id), {
          status: "recusado",
          statusReason: "Pedido recusado pela loja.",
          updatedAt: serverTimestamp(),
          updatedBy: admState.user.uid,
          statusHistory: arrayUnion({ status: "recusado", at: new Date().toISOString(), by: admState.user.uid })
        });
        showToast("Pedido recusado.", "success");
      } else if (act === "export-csv") {
        exportOrdersCsv();
      } else if (act === "new-item") {
        clearPendingPhoto();
        admState.editing = { type: col, id: "", data: { active: true, sortOrder: (admState[col]?.length || 0) + 1 } };
        renderAdminBody();
      } else if (act === "edit-item") {
        clearPendingPhoto();
        const item = (admState[col] || []).find((x) => x.id === id);
        if (!item) return;
        admState.editing = { type: col, id, data: { ...item } };
        renderAdminBody();
      } else if (act === "cancel-edit") {
        clearPendingPhoto();
        admState.editing = { type: "", id: "", data: null };
        renderAdminBody();
      } else if (act === "toggle-active") {
        const item = (admState[col] || []).find((x) => x.id === id);
        if (!item) return;
        await updateDoc(doc(db, col, id), { active: !item.active });
        showToast(item.active ? "Item desativado." : "Item ativado.", "success");
      } else if (act === "delete-item") {
        const item = (admState[col] || []).find((x) => x.id === id);
        if (!item) return;
        const ok = await openConfirm({
          title: "Excluir item",
          message: `Excluir "${item.name}"? Um backup automático do cardápio será salvo.`,
          confirmLabel: "Excluir",
          danger: true
        });
        if (!ok) return;
        await saveBackupSnapshot("pre_delete", `Antes de excluir ${item.name}`);
        await deleteDoc(doc(db, col, id));
        if (item.imagePath) deleteObject(storageRef(storage, item.imagePath)).catch(() => {});
        if (admState.editing.id === id) admState.editing = { type: "", id: "", data: null };
        showToast("Item excluído.", "success");
      } else if (act === "pick-gallery") {
        document.getElementById("admPhotoGallery")?.click();
      } else if (act === "pick-camera") {
        document.getElementById("admPhotoCamera")?.click();
      } else if (act === "cancel-photo") {
        clearPendingPhoto();
        renderAdminBody();
      } else if (act === "upload-photo-now") {
        if (!admState.pendingPhoto || !id) return;
        btn.disabled = true;
        const oldPath = admState.editing.data?.imagePath || "";
        const imgMeta = await uploadPhotoToStorage(col, id, admState.pendingPhoto);
        await updateDoc(doc(db, col, id), imgMeta);
        if (oldPath && oldPath !== imgMeta.imagePath) deleteObject(storageRef(storage, oldPath)).catch(() => {});
        admState.editing.data = { ...admState.editing.data, ...imgMeta };
        clearPendingPhoto();
        showToast("Foto enviada com sucesso.", "success");
        renderAdminBody();
      } else if (act === "remove-item-photo") {
        const ok = await openConfirm({ title: "Remover foto", message: "Remover a foto deste item?", confirmLabel: "Remover", danger: true });
        if (!ok) return;
        const oldPath = admState.editing.data?.imagePath || "";
        await updateDoc(doc(db, col, id), { imageUrl: "", imagePath: "" });
        if (oldPath) deleteObject(storageRef(storage, oldPath)).catch(() => {});
        admState.editing.data = { ...admState.editing.data, imageUrl: "", imagePath: "" };
        showToast("Foto removida.", "success");
        renderAdminBody();
      } else if (act === "view-cust-addr") {
        const box = document.getElementById(`custAddr-${id}`);
        if (!box) return;
        if (!box.hidden) { box.hidden = true; return; }
        box.hidden = false;
        box.textContent = "Carregando...";
        const snap = await getDocs(collection(db, "users", id, "addresses"));
        box.innerHTML = snap.empty
          ? "Nenhum endereço cadastrado."
          : snap.docs.map((d) => {
              const a = d.data();
              return `<div><strong>${esc(a.label)}:</strong> ${esc(a.street)}, ${esc(a.number)} — ${esc(a.neighborhood)}</div>`;
            }).join("");
      } else if (act === "backup-server") {
        await saveBackupSnapshot("manual", "Backup manual do painel");
        showToast("Backup salvo no Firebase.", "success");
      } else if (act === "backup-json") {
        const data = {
          exportedAt: new Date().toISOString(),
          config: admState.store,
          sizes: admState.sizes,
          ingredients: admState.ingredients,
          products: admState.products,
          orders: admState.orders,
          customers: admState.customers
        };
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `backup-acai-daniela-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(url);
        showToast("Backup JSON baixado.", "success");
      }
    } catch (err) {
      showToast(friendlyError(err), "error");
      btn.disabled = false;
    }
  });
}
