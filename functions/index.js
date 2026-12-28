const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const crypto = require("crypto");

initializeApp();
const db = getFirestore();

const ALLOWED_FULFILLMENT = new Set(["entrega", "retirada"]);
const ALLOWED_PAYMENTS = new Set(["pix", "cartao", "dinheiro"]);
const RATE_LIMIT_MS = 10000;

function toCents(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.round(num * 100);
}

function centsToReais(cents) {
  return Math.round(cents) / 100;
}

function cleanStr(val, maxLen) {
  return String(val || "").replace(/\s+/g, " ").trim().slice(0, maxLen);
}

function cleanPhone(val) {
  return String(val || "").replace(/\D/g, "").slice(0, 15);
}

function safeIdemKey(val) {
  const s = String(val || "").trim();
  return /^[a-zA-Z0-9_-]{12,80}$/.test(s) ? s : "";
}

exports.createOrder = onCall(
  { region: "southamerica-east1", maxInstances: 10 },
  async (request) => {
    if (!request.auth || !request.auth.uid) {
      throw new HttpsError("unauthenticated", "Faça login ou continue como visitante para confirmar o pedido.");
    }

    const uid = request.auth.uid;
    const payload = request.data || {};
    const idemKey = safeIdemKey(payload.idempotencyKey);
    if (!idemKey) {
      throw new HttpsError("invalid-argument", "Identificador do pedido inválido. Recarregue a página e tente novamente.");
    }

    const customerName = cleanStr(payload.customerName, 100);
    const customerPhone = cleanPhone(payload.customerPhone);
    const fulfillment = String(payload.fulfillment || "").trim();
    const paymentMethod = String(payload.paymentMethod || "").trim();
    const notes = cleanStr(payload.notes, 300);
    const rawItems = Array.isArray(payload.items) ? payload.items : [];

    if (customerName.length < 2) throw new HttpsError("invalid-argument", "Informe seu nome.");
    if (customerPhone.length < 10 || customerPhone.length > 13) throw new HttpsError("invalid-argument", "Informe um telefone válido com DDD.");
    if (!ALLOWED_FULFILLMENT.has(fulfillment)) throw new HttpsError("invalid-argument", "Escolha entrega ou retirada.");
    if (!ALLOWED_PAYMENTS.has(paymentMethod)) throw new HttpsError("invalid-argument", "Escolha uma forma de pagamento válida.");
    if (rawItems.length < 1 || rawItems.length > 30) throw new HttpsError("invalid-argument", "Seu carrinho está vazio ou excede o limite de itens.");

    let address = null;
    if (fulfillment === "entrega") {
      const a = payload.address || {};
      const street = cleanStr(a.street, 120);
      const number = cleanStr(a.number, 20);
      const neighborhood = cleanStr(a.neighborhood, 80);
      const complement = cleanStr(a.complement, 80);
      const reference = cleanStr(a.reference, 120);
      if (street.length < 2 || number.length < 1 || neighborhood.length < 2) {
        throw new HttpsError("invalid-argument", "Preencha rua, número e bairro para entrega.");
      }
      address = { street, number, neighborhood, complement, reference };
    }

    const orderDocId = crypto.createHash("sha256").update(`${uid}:${idemKey}`).digest("hex").slice(0, 40);
    const orderRef = db.collection("orders").doc(orderDocId);
    const rateRef = db.collection("ratelimits").doc(uid);
    const configRef = db.collection("config").doc("store");

    return await db.runTransaction(async (tx) => {
      const existingSnap = await tx.get(orderRef);
      if (existingSnap.exists) {
        const existing = existingSnap.data();
        if (existing.userId !== uid) throw new HttpsError("permission-denied", "Não foi possível confirmar o pedido.");
        return {
          duplicate: true,
          orderId: orderRef.id,
          orderNumber: existing.orderNumber,
          subtotal: existing.subtotal,
          deliveryFee: existing.deliveryFee,
          total: existing.total,
          status: existing.status
        };
      }

      const [rateSnap, configSnap] = await Promise.all([tx.get(rateRef), tx.get(configRef)]);
      const nowMs = Date.now();
      if (rateSnap.exists) {
        const lastTs = rateSnap.data().lastOrderAt;
        const lastMs = lastTs && typeof lastTs.toMillis === "function" ? lastTs.toMillis() : 0;
        if (nowMs - lastMs < RATE_LIMIT_MS) {
          throw new HttpsError("resource-exhausted", "Aguarde alguns segundos antes de enviar outro pedido.");
        }
      }

      const store = configSnap.exists ? configSnap.data() : {};
      if (store.isOpen === false) throw new HttpsError("failed-precondition", "A loja está fechada no momento.");

      const accepted = Array.isArray(store.acceptedPayments) && store.acceptedPayments.length > 0
        ? store.acceptedPayments
        : ["pix", "cartao", "dinheiro"];
      if (!accepted.includes(paymentMethod)) {
        throw new HttpsError("invalid-argument", "Essa forma de pagamento não está disponível agora.");
      }

      const verifiedItems = [];
      let subtotalCents = 0;

      for (const raw of rawItems) {
        const qty = Number(raw && raw.quantity);
        if (!Number.isInteger(qty) || qty < 1 || qty > 20) {
          throw new HttpsError("invalid-argument", "Quantidade inválida em um dos itens.");
        }
        const itemNote = cleanStr(raw.note, 200);
        const type = String(raw.type || "");

        if (type === "product") {
          const productId = cleanStr(raw.productId, 120);
          if (!productId) throw new HttpsError("invalid-argument", "Produto inválido.");
          const prodSnap = await tx.get(db.collection("products").doc(productId));
          if (!prodSnap.exists || prodSnap.data().active !== true) {
            throw new HttpsError("failed-precondition", "Um produto do carrinho não está mais disponível.");
          }
          const prod = prodSnap.data();
          const unitPriceCents = toCents(prod.price);
          const lineTotalCents = unitPriceCents * qty;
          subtotalCents += lineTotalCents;
          verifiedItems.push({
            type: "product",
            productId,
            name: String(prod.name || ""),
            quantity: qty,
            unitPrice: centsToReais(unitPriceCents),
            lineTotal: centsToReais(lineTotalCents),
            note: itemNote
          });
        } else if (type === "custom") {
          const sizeId = cleanStr(raw.sizeId, 120);
          if (!sizeId) throw new HttpsError("invalid-argument", "Tamanho de açaí inválido.");
          const sizeSnap = await tx.get(db.collection("sizes").doc(sizeId));
          if (!sizeSnap.exists || sizeSnap.data().active !== true) {
            throw new HttpsError("failed-precondition", "Um tamanho selecionado não está mais disponível.");
          }
          const size = sizeSnap.data();
          const basePriceCents = toCents(size.price);
          const includedCount = Number.isInteger(size.includedCount) && size.includedCount >= 0 ? size.includedCount : 0;

          const reqIds = Array.isArray(raw.ingredientIds) ? raw.ingredientIds : [];
          const uniqueIds = [...new Set(reqIds.map((id) => cleanStr(id, 120)).filter(Boolean))].slice(0, 30);
          const ingDocs = await Promise.all(uniqueIds.map((id) => tx.get(db.collection("ingredients").doc(id))));

          const eligible = [];
          const paidOnly = [];
          for (const snap of ingDocs) {
            if (!snap.exists || snap.data().active !== true) {
              throw new HttpsError("failed-precondition", "Um ingrediente escolhido não está mais disponível.");
            }
            const ing = snap.data();
            const entry = {
              id: snap.id,
              name: String(ing.name || ""),
              category: String(ing.category || "Acompanhamentos"),
              priceCents: toCents(ing.price),
              freeEligible: ing.freeEligible !== false
            };
            if (entry.freeEligible) eligible.push(entry);
            else paidOnly.push(entry);
          }

          eligible.sort((a, b) => a.priceCents - b.priceCents || a.name.localeCompare(b.name, "pt-BR"));
          paidOnly.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));

          let extrasCents = 0;
          const verifiedIngredients = [];
          eligible.forEach((ing, idx) => {
            const included = idx < includedCount;
            const chargedCents = included ? 0 : ing.priceCents;
            extrasCents += chargedCents;
            verifiedIngredients.push({
              id: ing.id, name: ing.name, category: ing.category,
              included, price: centsToReais(chargedCents)
            });
          });
          for (const ing of paidOnly) {
            extrasCents += ing.priceCents;
            verifiedIngredients.push({
              id: ing.id, name: ing.name, category: ing.category,
              included: false, price: centsToReais(ing.priceCents)
            });
          }

          const unitPriceCents = basePriceCents + extrasCents;
          const lineTotalCents = unitPriceCents * qty;
          subtotalCents += lineTotalCents;
          verifiedItems.push({
            type: "custom",
            sizeId,
            sizeName: String(size.name || ""),
            sizeVolume: String(size.volume || ""),
            basePrice: centsToReais(basePriceCents),
            ingredients: verifiedIngredients,
            quantity: qty,
            unitPrice: centsToReais(unitPriceCents),
            lineTotal: centsToReais(lineTotalCents),
            note: itemNote
          });
        } else {
          throw new HttpsError("invalid-argument", "Tipo de item inválido no carrinho.");
        }
      }

      const minOrderCents = toCents(store.minOrderValue || 0);
      if (minOrderCents > 0 && subtotalCents < minOrderCents) {
        throw new HttpsError(
          "failed-precondition",
          `O pedido mínimo é de R$ ${centsToReais(minOrderCents).toFixed(2).replace(".", ",")}.`
        );
      }

      const deliveryFeeCents = fulfillment === "entrega" ? toCents(store.deliveryFee || 0) : 0;
      const totalCents = subtotalCents + deliveryFeeCents;

      let cashChangeFor = null;
      if (paymentMethod === "dinheiro" && payload.cashChangeFor !== null && payload.cashChangeFor !== undefined && payload.cashChangeFor !== "") {
        const changeCents = toCents(payload.cashChangeFor);
        if (changeCents > 0) {
          if (changeCents < totalCents) {
            throw new HttpsError("invalid-argument", "O valor para troco deve ser maior ou igual ao total do pedido.");
          }
          cashChangeFor = centsToReais(changeCents);
        }
      }

      const orderNumber = crypto.randomBytes(3).toString("hex").toUpperCase();
      const orderDoc = {
        userId: uid,
        isAnonymous: Boolean(request.auth.token && request.auth.token.firebase && request.auth.token.firebase.sign_in_provider === "anonymous"),
        orderNumber,
        idempotencyKey: idemKey,
        status: "recebido",
        statusReason: "",
        statusHistory: [{ status: "recebido", at: new Date().toISOString(), by: uid }],
        customerName,
        customerPhone,
        customerEmail: cleanStr((request.auth.token && request.auth.token.email) || "", 120),
        fulfillment,
        address,
        paymentMethod,
        cashChangeFor,
        notes,
        items: verifiedItems,
        subtotal: centsToReais(subtotalCents),
        deliveryFee: centsToReais(deliveryFeeCents),
        total: centsToReais(totalCents),
        priceVerifiedByServer: true,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        updatedBy: uid
      };

      tx.set(orderRef, orderDoc);
      tx.set(rateRef, { lastOrderAt: FieldValue.serverTimestamp() });

      return {
        duplicate: false,
        orderId: orderRef.id,
        orderNumber,
        subtotal: orderDoc.subtotal,
        deliveryFee: orderDoc.deliveryFee,
        total: orderDoc.total,
        status: orderDoc.status
      };
    });
  }
);
