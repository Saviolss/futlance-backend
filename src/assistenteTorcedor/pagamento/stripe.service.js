import Stripe from "stripe"

const stripe = new Stripe(process.env.STRIPE_KEY)
const FRONTEND_URL = process.env.FRONTEND_URL
const STRIPE_PRICE_ID_CARTAO = process.env.STRIPE_PRICE_ID_CARTAO
const VALOR_PIX_ANUAL = Number(process.env.STRIPE_VALOR_PIX_ANUAL)

function validarConfiguracao() {
  if (!process.env.STRIPE_KEY) throw new Error("STRIPE_KEY não configurada.")
  if (!FRONTEND_URL) throw new Error("FRONTEND_URL não configurada.")
}

function obterMetadata({ assinaturaId, usuarioId, timeId, pagamento }) {
  return {
    assinaturaId: String(assinaturaId),
    usuarioId: String(usuarioId),
    timeId: timeId ? String(timeId) : "",
    plano: pagamento === "pix" ? "ANUAL" : "MENSAL",
    formaPagamento: pagamento
  }
}

async function criarCheckoutCartao({ assinaturaId, usuarioId, email, timeId }) {
  if (!STRIPE_PRICE_ID_CARTAO) throw new Error("STRIPE_PRICE_ID_CARTAO não configurado.")

  const metadata = obterMetadata({
    assinaturaId,
    usuarioId,
    timeId,
    pagamento: "cartao"
  })

  const session = await stripe.checkout.sessions.create({
    ui_mode: "embedded_page",
    redirect_on_completion: "if_required",
    mode: "subscription",
    payment_method_types: ["card"],
    line_items: [{ price: STRIPE_PRICE_ID_CARTAO, quantity: 1 }],
    customer_email: email,
    metadata,
    subscription_data: { metadata },
    return_url: `${FRONTEND_URL}/torcedor/pagamento/retorno?session_id={CHECKOUT_SESSION_ID}`
  })

  if (!session.client_secret) {
    throw new Error("O Stripe não retornou o client_secret do Checkout.")
  }

  return {
    sucesso: true,
    pagamento: "cartao",
    plano: "MENSAL",
    sessionId: session.id,
    clientSecret: session.client_secret
  }
}

async function criarPix({ assinaturaId, usuarioId, email, timeId }) {
  if (!Number.isInteger(VALOR_PIX_ANUAL) || VALOR_PIX_ANUAL <= 0) {
    throw new Error("STRIPE_VALOR_PIX_ANUAL inválido ou não configurado.")
  }

  const metadata = obterMetadata({
    assinaturaId,
    usuarioId,
    timeId,
    pagamento: "pix"
  })

  const intent = await stripe.paymentIntents.create({
    amount: VALOR_PIX_ANUAL,
    currency: "brl",
    payment_method_types: ["pix"],
    payment_method_data: {
      type: "pix",
      billing_details: { email }
    },
    confirm: true,
    return_url: `${FRONTEND_URL}/torcedor/pagamento/retorno`,
    metadata,
    description: "Assistente do Torcedor Futlance — Plano Anual"
  })

  return formatarPix(intent)
}

function formatarPix(intent) {
  const qr = intent.next_action?.pix_display_qr_code

  if (!qr && intent.status !== "succeeded") {
    throw new Error("O Stripe não retornou o QR Code Pix.")
  }

  return {
    sucesso: true,
    pagamento: "pix",
    plano: "ANUAL",
    paymentIntentId: intent.id,
    statusPagamento: intent.status,
    pix: qr ? {
      imagem: qr.image_url_png || qr.image_url_svg || "",
      codigo: qr.data || "",
      expiracao: qr.expires_at || null,
      instrucoes: qr.hosted_instructions_url || ""
    } : null
  }
}

export async function criarCheckoutStripe({
  assinaturaId,
  usuarioId,
  email,
  timeId,
  pagamento = "cartao"
}) {
  validarConfiguracao()

  if (!assinaturaId || !usuarioId || !email) {
    throw new Error("Dados obrigatórios do pagamento não informados.")
  }

  if (pagamento === "cartao") {
    return criarCheckoutCartao({ assinaturaId, usuarioId, email, timeId })
  }

  if (pagamento === "pix") {
    return criarPix({ assinaturaId, usuarioId, email, timeId })
  }

  throw new Error("Forma de pagamento inválida.")
}

export async function recuperarCheckoutStripe({
  sessionId,
  assinaturaId,
  usuarioId,
  email,
  timeId
}) {
  validarConfiguracao()

  if (sessionId) {
    const session = await stripe.checkout.sessions.retrieve(sessionId)

    if (
      session.metadata?.assinaturaId !== String(assinaturaId) ||
      session.metadata?.usuarioId !== String(usuarioId)
    ) {
      throw new Error("Checkout não pertence a esta assinatura.")
    }

    if (session.status === "open" && session.client_secret) {
      return {
        sucesso: true,
        pagamento: "cartao",
        plano: "MENSAL",
        sessionId: session.id,
        clientSecret: session.client_secret
      }
    }
  }

  return criarCheckoutCartao({
    assinaturaId,
    usuarioId,
    email,
    timeId
  })
}

export async function recuperarPixStripe({
  paymentIntentId,
  assinaturaId,
  usuarioId,
  email,
  timeId
}) {
  validarConfiguracao()

  if (paymentIntentId) {
    const intent = await stripe.paymentIntents.retrieve(paymentIntentId)

    if (
      intent.metadata?.assinaturaId !== String(assinaturaId) ||
      intent.metadata?.usuarioId !== String(usuarioId) ||
      intent.metadata?.formaPagamento !== "pix"
    ) {
      throw new Error("Pagamento Pix não pertence a esta assinatura.")
    }

    if (intent.status === "succeeded") {
      return {
        sucesso: true,
        pagamento: "pix",
        plano: "ANUAL",
        paymentIntentId: intent.id,
        statusPagamento: intent.status,
        pix: null
      }
    }

    const qr = intent.next_action?.pix_display_qr_code
    const expirado = qr?.expires_at && qr.expires_at * 1000 <= Date.now()

    if (
      qr &&
      !expirado &&
      !["canceled", "requires_payment_method"].includes(intent.status)
    ) {
      return formatarPix(intent)
    }
  }

  return criarPix({
    assinaturaId,
    usuarioId,
    email,
    timeId
  })
}

export async function cancelarAssinaturaStripe(stripeSubscriptionId) {
  validarConfiguracao()

  if (!stripeSubscriptionId) {
    throw new Error("ID da assinatura Stripe não informado.")
  }

  const subscription = await stripe.subscriptions.retrieve(stripeSubscriptionId)

  if (["canceled", "incomplete_expired"].includes(subscription.status)) {
    return subscription
  }

  if (subscription.cancel_at_period_end) return subscription

  return stripe.subscriptions.update(stripeSubscriptionId, {
    cancel_at_period_end: true
  })
}