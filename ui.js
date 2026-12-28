const ALLOWED_EXTENSIONS = ["jpg", "jpeg", "png", "webp"];
const ALLOWED_MIME = ["image/jpeg", "image/png", "image/webp"];
const MAX_RAW_BYTES = 12 * 1024 * 1024;
const MAX_DIMENSION = 1080;

export function esc(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function icon(id, cls = "ico") {
  return `<svg class="${cls}" aria-hidden="true"><use href="#${id}"/></svg>`;
}

export function toCents(val) {
  const num = Number(String(val ?? "").replace(",", "."));
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.round(num * 100);
}

export function centsToReais(cents) {
  return Math.round(cents) / 100;
}

export function formatBRL(val) {
  const num = Number(val);
  return (Number.isFinite(num) ? num : 0).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL"
  });
}

export function cleanDigits(val) {
  return String(val ?? "").replace(/\D/g, "");
}

export function formatPhone(val) {
  const d = cleanDigits(val).slice(0, 11);
  if (d.length <= 2) return d;
  if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
}

export function buildWhatsappUrl(phone, text = "") {
  let d = cleanDigits(phone);
  if (!d || d.length < 10) return "";
  if (d.length <= 11 && !d.startsWith("55")) d = "55" + d;
  return `https://wa.me/${d}${text ? `?text=${encodeURIComponent(text)}` : ""}`;
}

export function safeStorageUrl(url) {
  const s = String(url ?? "").trim();
  if (!s) return "";
  if (/^https:\/\/firebasestorage\.googleapis\.com\//.test(s)) return s;
  if (/^https:\/\/[^/]+\.firebasestorage\.app\//.test(s)) return s;
  return "";
}

export function formatDateTime(ts) {
  if (!ts) return "";
  let d = null;
  if (typeof ts.toDate === "function") d = ts.toDate();
  else if (ts instanceof Date) d = ts;
  else d = new Date(ts);
  if (!d || Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("pt-BR", {
    day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit"
  });
}

export function friendlyError(err) {
  const code = String(err?.code || "");
  const msg = String(err?.message || "");
  if (code.includes("invalid-credential") || code.includes("wrong-password") || code.includes("user-not-found")) {
    return "E-mail ou senha incorretos.";
  }
  if (code.includes("invalid-email")) return "Confira o e-mail digitado.";
  if (code.includes("email-already-in-use") || code.includes("credential-already-in-use")) {
    return "Esse e-mail já tem conta cadastrada. Tente entrar.";
  }
  if (code.includes("weak-password")) return "Use uma senha com pelo menos 6 caracteres.";
  if (code.includes("too-many-requests") || code.includes("resource-exhausted")) {
    return msg && !msg.includes("Firebase") && msg.length < 120
      ? msg
      : "Muitas tentativas em sequência. Aguarde alguns segundos.";
  }
  if (code.includes("network-request-failed") || code.includes("unavailable") || code.includes("deadline-exceeded")) {
    return "Sem conexão no momento. Verifique sua internet e tente novamente.";
  }
  if (code.includes("operation-not-allowed")) return "Entre com sua conta ou cadastre-se para continuar.";
  if (code.includes("permission-denied")) return "Você não tem permissão para fazer essa ação.";
  if (code.includes("storage/unauthorized")) return "Sem permissão para enviar esta imagem.";
  if (code.includes("storage/canceled")) return "Envio da imagem cancelado.";
  if ((code.includes("invalid-argument") || code.includes("failed-precondition")) && msg && !msg.includes("Firebase") && msg.length < 140) {
    return msg;
  }
  if (code.includes("not-found")) return "Serviço ou item não encontrado no momento. Atualize a página.";
  return "Não foi possível concluir agora. Tente novamente.";
}

export function normalizeText(str) {
  return String(str ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
}

export function matchToppingSprite(name) {
  const n = normalizeText(name);
  if (n.includes("morango")) return { x: 33, y: 38, iconId: "ic-ing-morango" };
  if (n.includes("banana")) return { x: 145, y: 38, iconId: "ic-ing-banana" };
  if (n.includes("granola")) return { x: 257, y: 38, iconId: "ic-ing-granola" };
  if (n.includes("pacoca")) return { x: 33, y: 152, iconId: "ic-ing-pacoca" };
  if (n.includes("condensado")) return { x: 145, y: 152, iconId: "ic-ing-leite-condensado" };
  if (n.includes("em po") || n.includes("ninho")) return { x: 257, y: 152, iconId: "ic-ing-leite-po" };
  return null;
}

export function renderCatalogMedia(item, fallbackIcon = "ic-ingredients", extraClass = "") {
  const url = safeStorageUrl(item?.imageUrl);
  const name = esc(item?.name || "Item");
  if (url) {
    return `<div class="media-box ${extraClass}"><img src="${esc(url)}" alt="${name}" loading="lazy" decoding="async" data-fallback-icon="${fallbackIcon}" /></div>`;
  }
  const sprite = matchToppingSprite(item?.name);
  if (sprite) {
    const leftPct = -(sprite.x / 110 * 100).toFixed(1);
    const topPct = -(sprite.y / 110 * 100).toFixed(1);
    return `<div class="media-box media-sprite ${extraClass}" role="img" aria-label="${name}">
      <img src="assets/ingredientes-grid-3x2.webp" alt="${name}" loading="lazy" decoding="async"
           style="width:363.6%;height:272.7%;max-width:none;object-fit:fill;position:absolute;left:${leftPct}%;top:${topPct}%;"
           data-fallback-icon="${sprite.iconId}" />
    </div>`;
  }
  return `<div class="media-box media-icon ${extraClass}">${icon(fallbackIcon, "ico ico-xl")}</div>`;
}

export function bindImageFallbacks(root = document) {
  root.querySelectorAll("img[data-fallback-icon]").forEach((img) => {
    if (img.dataset.fbBound) return;
    img.dataset.fbBound = "1";
    const applyFallback = () => {
      const box = img.closest(".media-box") || img.parentElement;
      const ic = img.dataset.fallbackIcon || "ic-bowl";
      if (box) {
        box.classList.remove("media-sprite");
        box.classList.add("media-icon");
        box.innerHTML = icon(ic, "ico ico-xl");
      }
    };
    if (img.complete && img.naturalWidth === 0) applyFallback();
    else img.addEventListener("error", applyFallback, { once: true });
  });
}

let toastTimer = null;
export function showToast(message, type = "info") {
  const el = document.getElementById("appToast");
  if (!el) return;
  el.textContent = message;
  el.className = `toast show ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = "toast"; }, 3600);
}

export function openConfirm({ title, message, confirmLabel = "Confirmar", danger = false }) {
  return new Promise((resolve) => {
    const modal = document.getElementById("confirmModal");
    if (!modal) { resolve(false); return; }
    const okBtn = document.getElementById("confirmOkBtn");
    const cancelBtn = document.getElementById("confirmCancelBtn");
    document.getElementById("confirmTitle").textContent = title;
    document.getElementById("confirmMessage").textContent = message;
    okBtn.textContent = confirmLabel;
    okBtn.className = danger ? "btn btn-danger" : "btn btn-primary";
    modal.hidden = false;
    const cleanup = (val) => {
      modal.hidden = true;
      okBtn.removeEventListener("click", onOk);
      cancelBtn.removeEventListener("click", onCancel);
      modal.removeEventListener("click", onBackdrop);
      resolve(val);
    };
    const onOk = () => cleanup(true);
    const onCancel = () => cleanup(false);
    const onBackdrop = (e) => { if (e.target === modal) cleanup(false); };
    okBtn.addEventListener("click", onOk);
    cancelBtn.addEventListener("click", onCancel);
    modal.addEventListener("click", onBackdrop);
  });
}

export function calculateCustomPrice(size, selectedIngredients) {
  if (!size) return { unitCents: 0, baseCents: 0, extrasCents: 0, breakdown: [] };
  const baseCents = toCents(size.price);
  const includedCount = Number.isInteger(size.includedCount) && size.includedCount >= 0 ? size.includedCount : 0;
  const eligible = [];
  const paidOnly = [];
  const seen = new Set();
  for (const ing of selectedIngredients) {
    if (!ing || !ing.id || seen.has(ing.id)) continue;
    seen.add(ing.id);
    if (ing.freeEligible !== false) eligible.push(ing);
    else paidOnly.push(ing);
  }
  eligible.sort((a, b) => toCents(a.price) - toCents(b.price) || String(a.name).localeCompare(String(b.name), "pt-BR"));
  paidOnly.sort((a, b) => String(a.name).localeCompare(String(b.name), "pt-BR"));
  let extrasCents = 0;
  const breakdown = [];
  eligible.forEach((ing, idx) => {
    const included = idx < includedCount;
    const priceCents = included ? 0 : toCents(ing.price);
    extrasCents += priceCents;
    breakdown.push({ id: ing.id, name: ing.name, included, priceCents });
  });
  for (const ing of paidOnly) {
    const priceCents = toCents(ing.price);
    extrasCents += priceCents;
    breakdown.push({ id: ing.id, name: ing.name, included: false, priceCents });
  }
  return { unitCents: baseCents + extrasCents, baseCents, extrasCents, breakdown };
}

export function validateImageFile(file) {
  if (!file) return "Nenhum arquivo selecionado.";
  const ext = String(file.name || "").split(".").pop().toLowerCase();
  const mime = String(file.type || "").toLowerCase();
  if (!ALLOWED_MIME.includes(mime) && !(mime === "" && ALLOWED_EXTENSIONS.includes(ext))) {
    return "Escolha uma imagem nos formatos JPG, JPEG, PNG ou WEBP.";
  }
  if (file.size > MAX_RAW_BYTES) return "A imagem é muito grande. Escolha uma foto de até 12 MB.";
  return "";
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export async function optimizeImageFile(file) {
  const err = validateImageFile(file);
  if (err) throw new Error(err);
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error("Não foi possível ler esta imagem."));
      i.src = objectUrl;
    });
    let width = img.naturalWidth || img.width;
    let height = img.naturalHeight || img.height;
    if (width > MAX_DIMENSION || height > MAX_DIMENSION) {
      if (width >= height) {
        height = Math.round((height * MAX_DIMENSION) / width);
        width = MAX_DIMENSION;
      } else {
        width = Math.round((width * MAX_DIMENSION) / height);
        height = MAX_DIMENSION;
      }
    }
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d").drawImage(img, 0, 0, width, height);
    const blob = await new Promise((resolve) => {
      canvas.toBlob((b) => {
        if (b && b.type === "image/webp") resolve(b);
        else canvas.toBlob((jb) => resolve(jb), "image/jpeg", 0.82);
      }, "image/webp", 0.82);
    });
    if (!blob) throw new Error("Falha ao otimizar a imagem.");
    const isWebp = blob.type === "image/webp";
    return {
      blob,
      ext: isWebp ? "webp" : "jpg",
      contentType: isWebp ? "image/webp" : "image/jpeg",
      size: blob.size,
      previewUrl: URL.createObjectURL(blob)
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function generateIdempotencyKey() {
  if (crypto && typeof crypto.randomUUID === "function") return crypto.randomUUID().replace(/-/g, "");
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export const ORDER_STATUS_META = {
  recebido: { label: "Recebido", tone: "pending" },
  aceito: { label: "Aceito", tone: "active" },
  em_preparo: { label: "Em preparo", tone: "active" },
  saiu_entrega: { label: "Saiu para entrega", tone: "active" },
  pronto_retirada: { label: "Pronto para retirada", tone: "active" },
  entregue: { label: "Entregue", tone: "done" },
  recusado: { label: "Recusado", tone: "bad" },
  cancelado: { label: "Cancelado", tone: "bad" }
};

export const PAYMENT_LABELS = {
  pix: "Pix",
  cartao: "Cartão na entrega",
  dinheiro: "Dinheiro"
};
