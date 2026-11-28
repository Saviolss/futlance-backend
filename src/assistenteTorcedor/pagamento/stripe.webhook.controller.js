import Stripe from "stripe"
import { prisma } from "../../lib/prisma.js"

const stripe = new Stripe(process.env.STRIPE_KEY)
const VALOR_PIX_ANUAL = Number(process.env.STRIPE_VALOR_PIX_ANUAL)

function obterIdSubscription(subscription) {
  if (!subscription) return null
  return typeof subscription === "string" ? subscription : subscription.id
}

function obterDataPeriodo(timestamp) {
  return timestamp ? new Date(timestamp * 1000) : null
}

function obterPeriodoAssinatura(subscription) {
  const inicioEm = obterDataPeriodo(subscription.current_period_start) || new Date()
  const fimEm = obterDataPeriodo(subscription.current_period_end)

  return { inicioEm, fimEm }
}

function metadataValida(metadata, assinatura) {
  return Boolean(
    metadata?.assinaturaId === assinatura.id &&
    metadata?.usuarioId === assinatura.usuarioId
  )
}

async function buscarAssinaturaPorMetadata(metadata) {
  if (!metadata?.assinaturaId || !metadata?.usuarioId) return null

  return prisma.assinatura.findFirst({
    where: {
      id: metadata.assinaturaId,
      usuarioId: metadata.usuarioId
    }
  })
}

/**
 * Vincula a assinatura Stripe à assinatura Futlance.
 * Só permite vincular a sessão que está salva como tentativa atual.
 */
async function vincularSubscriptionDaSessao(session, subscription) {
  const assinatura = await buscarAssinaturaPorMetadata(session.metadata)

  if (!assinatura || !metadataValida(session.metadata, assinatura)) {
    console.warn("Webhook Stripe: assinatura não encontrada para Checkout.")
    return null
  }

  if (assinatura.formaPagamento !== "cartao" || assinatura.plano !== "MENSAL") {
    console.warn("Webhook Stripe: Checkout não corresponde a plano de cartão mensal.")
    return null
  }

  if (assinatura.status === "CANCELADA") {
    console.warn("Webhook Stripe: tentativa de ativar assinatura cancelada ignorada.")
    return null
  }

  if (assinatura.stripeCheckoutSessionId !== session.id) {
    console.warn("Webhook Stripe: sessão antiga ou não vinculada ignorada.")
    return null
  }

  if (
    subscription.metadata?.assinaturaId !== assinatura.id ||
    subscription.metadata?.usuarioId !== assinatura.usuarioId
  ) {
    console.warn("Webhook Stripe: metadata da subscription não corresponde.")
    return null
  }

  if (
    assinatura.stripeSubscriptionId &&
    assinatura.stripeSubscriptionId !== subscription.id
  ) {
    console.warn("Webhook Stripe: subscription diferente da já vinculada.")
    return null
  }

  await prisma.assinatura.updateMany({
    where: {
      id: assinatura.id,
      usuarioId: assinatura.usuarioId,
      formaPagamento: "cartao",
      status: { in: ["PENDENTE", "ATIVA"] },
      stripeCheckoutSessionId: session.id,
      OR: [
        { stripeSubscriptionId: null },
        { stripeSubscriptionId: subscription.id }
      ]
    },
    data: {
      stripeSubscriptionId: subscription.id
    }
  })

  return prisma.assinatura.findUnique({
    where: { id: assinatura.id }
  })
}

/**
 * Ativa uma assinatura de cartão somente quando a subscription
 * está ativa e vinculada à tentativa de Checkout atual.
 */
async function ativarAssinaturaCartao(session) {
  const subscriptionId = obterIdSubscription(session.subscription)

  if (!subscriptionId) {
    console.warn("Webhook Stripe: Checkout não possui subscription.")
    return
  }

  const assinatura = await buscarAssinaturaPorMetadata(session.metadata)

  if (!assinatura || !metadataValida(session.metadata, assinatura)) {
    console.warn("Webhook Stripe: assinatura de cartão não encontrada.")
    return
  }

  if (assinatura.status === "CANCELADA") {
    console.warn("Webhook Stripe: assinatura cancelada não será reativada.")
    return
  }

  if (assinatura.stripeCheckoutSessionId !== session.id) {
    console.warn("Webhook Stripe: Checkout antigo ignorado.")
    return
  }

  if (
    assinatura.formaPagamento !== "cartao" ||
    assinatura.plano !== "MENSAL"
  ) {
    console.warn("Webhook Stripe: tipo de plano incompatível com cartão.")
    return
  }

  const subscription = await stripe.subscriptions.retrieve(subscriptionId)

  const assinaturaVinculada = await vincularSubscriptionDaSessao(
    session,
    subscription
  )

  if (!assinaturaVinculada) return

  if (!["active", "trialing"].includes(subscription.status)) {
    console.log(
      `Checkout confirmado, aguardando subscription ativa: ${subscription.status}`
    )
    return
  }

  const { inicioEm, fimEm } = obterPeriodoAssinatura(subscription)

  const resultado = await prisma.assinatura.updateMany({
    where: {
      id: assinatura.id,
      usuarioId: assinatura.usuarioId,
      formaPagamento: "cartao",
      status: "PENDENTE",
      stripeCheckoutSessionId: session.id,
      stripeSubscriptionId: subscription.id
    },
    data: {
      status: "ATIVA",
      inicioEm,
      fimEm
    }
  })

  if (resultado.count > 0) {
    console.log(`Assinatura Futlance ativada: ${assinatura.id}`)
  }
}

/**
 * Ativa uma assinatura anual Pix somente se o PaymentIntent
 * for o mesmo que está salvo na assinatura pendente.
 */
async function ativarAssinaturaPix(paymentIntent) {
  const metadata = paymentIntent.metadata

  if (
    metadata?.formaPagamento !== "pix" ||
    metadata?.plano !== "ANUAL"
  ) {
    return
  }

  const assinatura = await buscarAssinaturaPorMetadata(metadata)

  if (!assinatura || !metadataValida(metadata, assinatura)) {
    console.warn("Webhook Stripe: assinatura Pix não encontrada.")
    return
  }

  if (
    assinatura.formaPagamento !== "pix" ||
    assinatura.plano !== "ANUAL"
  ) {
    console.warn("Webhook Stripe: plano incompatível com pagamento Pix.")
    return
  }

  if (assinatura.status === "CANCELADA") {
    console.warn("Webhook Stripe: assinatura Pix cancelada não será ativada.")
    return
  }

  if (assinatura.stripePaymentIntentId !== paymentIntent.id) {
    console.warn("Webhook Stripe: PaymentIntent Pix antigo ignorado.")
    return
  }

  if (
    !Number.isInteger(VALOR_PIX_ANUAL) ||
    VALOR_PIX_ANUAL <= 0
  ) {
    throw new Error("STRIPE_VALOR_PIX_ANUAL inválido ou não configurado.")
  }

  if (
    paymentIntent.status !== "succeeded" ||
    paymentIntent.amount_received !== VALOR_PIX_ANUAL ||
    paymentIntent.currency !== "brl"
  ) {
    console.warn("Webhook Stripe: valor ou status do Pix inválido.")
    return
  }

  const inicioEm = new Date()
  const fimEm = new Date(inicioEm)
  fimEm.setFullYear(fimEm.getFullYear() + 1)

  const resultado = await prisma.assinatura.updateMany({
    where: {
      id: assinatura.id,
      usuarioId: assinatura.usuarioId,
      formaPagamento: "pix",
      plano: "ANUAL",
      status: "PENDENTE",
      stripePaymentIntentId: paymentIntent.id
    },
    data: {
      status: "ATIVA",
      inicioEm,
      fimEm
    }
  })

  if (resultado.count > 0) {
    console.log(`Assinatura Pix Futlance ativada: ${assinatura.id}`)
  }
}

/**
 * Sincroniza eventos da subscription Stripe.
 * Só altera uma assinatura que já esteja vinculada ao mesmo ID Stripe.
 */
async function atualizarAssinaturaPorSubscription(subscription) {
  const assinatura = await prisma.assinatura.findFirst({
    where: {
      stripeSubscriptionId: subscription.id
    }
  })

  if (!assinatura) {
    console.warn(
      `Webhook Stripe: subscription ${subscription.id} ainda não está vinculada.`
    )
    return
  }

  if (assinatura.status === "CANCELADA") {
    console.warn("Webhook Stripe: assinatura local cancelada; evento ignorado.")
    return
  }

  if (!["cartao", "pix"].includes(assinatura.formaPagamento)) return

  if (["active", "trialing"].includes(subscription.status)) {
    const { inicioEm, fimEm } = obterPeriodoAssinatura(subscription)

    await prisma.assinatura.updateMany({
      where: {
        id: assinatura.id,
        usuarioId: assinatura.usuarioId,
        status: { in: ["PENDENTE", "ATIVA"] },
        stripeSubscriptionId: subscription.id
      },
      data: {
        status: "ATIVA",
        inicioEm,
        fimEm
      }
    })

    return
  }

  if (subscription.status === "canceled") {
    await prisma.assinatura.updateMany({
      where: {
        id: assinatura.id,
        usuarioId: assinatura.usuarioId,
        status: { in: ["PENDENTE", "ATIVA"] },
        stripeSubscriptionId: subscription.id
      },
      data: {
        status: "CANCELADA",
        canceladaEm: new Date()
      }
    })

    console.log(`Assinatura cancelada no Stripe: ${assinatura.id}`)
  }
}

/**
 * invoice.paid confirma o pagamento recorrente.
 * A assinatura precisa já estar vinculada ao subscription ID.
 */
async function processarInvoicePaga(invoice) {
  const subscriptionId = obterIdSubscription(invoice.subscription)

  if (!subscriptionId) return

  const assinatura = await prisma.assinatura.findFirst({
    where: {
      stripeSubscriptionId: subscriptionId
    }
  })

  if (!assinatura || assinatura.status === "CANCELADA") return

  const subscription = await stripe.subscriptions.retrieve(subscriptionId)

  if (!["active", "trialing"].includes(subscription.status)) return

  const { inicioEm, fimEm } = obterPeriodoAssinatura(subscription)

  await prisma.assinatura.updateMany({
    where: {
      id: assinatura.id,
      usuarioId: assinatura.usuarioId,
      status: { in: ["PENDENTE", "ATIVA"] },
      stripeSubscriptionId: subscriptionId
    },
    data: {
      status: "ATIVA",
      inicioEm,
      fimEm
    }
  })

  console.log(`Invoice paga processada para assinatura: ${assinatura.id}`)
}

/**
 * Falha de invoice não cancela imediatamente a assinatura local.
 * O Stripe pode tentar cobrar novamente conforme as regras de retry.
 */
async function processarInvoiceFalha(invoice) {
  const subscriptionId = obterIdSubscription(invoice.subscription)

  if (!subscriptionId) return

  const assinatura = await prisma.assinatura.findFirst({
    where: {
      stripeSubscriptionId: subscriptionId
    },
    select: { id: true, status: true }
  })

  if (!assinatura) return

  console.warn(
    `Falha no pagamento recorrente da assinatura ${assinatura.id}. Status local: ${assinatura.status}`
  )
}

async function processarCheckoutConcluido(session) {
  if (session.mode !== "subscription") {
    console.warn("Webhook Stripe: Checkout não é uma assinatura.")
    return
  }

  const subscriptionId = obterIdSubscription(session.subscription)

  if (!subscriptionId) {
    console.warn("Webhook Stripe: Checkout sem subscription.")
    return
  }

  // Vincula a subscription mesmo que ainda esteja aguardando confirmação.
  const subscription = await stripe.subscriptions.retrieve(subscriptionId)
  const assinatura = await vincularSubscriptionDaSessao(session, subscription)

  if (!assinatura) return

  if (
    session.payment_status === "paid" ||
    session.payment_status === "no_payment_required"
  ) {
    await ativarAssinaturaCartao(session)
  } else {
    console.log(
      `Checkout concluído, aguardando pagamento: ${session.id}`
    )
  }
}

export async function stripeWebhookController(req, res) {
  let evento

  try {
    if (!process.env.STRIPE_WEBHOOK_SECRET) {
      console.error("STRIPE_WEBHOOK_SECRET não configurado.")
      return res.status(500).send("Webhook Stripe não configurado.")
    }

    const assinaturaHeader = req.headers["stripe-signature"]

    if (!assinaturaHeader) {
      return res.status(400).send("Assinatura Stripe ausente.")
    }

    evento = stripe.webhooks.constructEvent(
      req.body,
      assinaturaHeader,
      process.env.STRIPE_WEBHOOK_SECRET
    )
  } catch (error) {
    console.error("Erro ao validar webhook Stripe:", error.message)
    return res.status(400).send(`Webhook inválido: ${error.message}`)
  }

  try {
    switch (evento.type) {
      case "checkout.session.completed": {
        await processarCheckoutConcluido(evento.data.object)
        break
      }

      case "checkout.session.async_payment_succeeded": {
        await processarCheckoutConcluido(evento.data.object)
        break
      }

      case "checkout.session.async_payment_failed": {
        const session = evento.data.object
        const assinatura = await buscarAssinaturaPorMetadata(session.metadata)

        if (
          assinatura &&
          assinatura.status === "PENDENTE" &&
          assinatura.stripeCheckoutSessionId === session.id
        ) {
          console.warn(
            `Pagamento do Checkout falhou; assinatura permanece pendente: ${assinatura.id}`
          )
        }

        // Mantém PENDENTE para permitir retomar ou gerar outra tentativa.
        break
      }

      case "payment_intent.succeeded": {
        await ativarAssinaturaPix(evento.data.object)
        break
      }

      case "invoice.paid": {
        await processarInvoicePaga(evento.data.object)
        break
      }

      case "invoice.payment_failed": {
        await processarInvoiceFalha(evento.data.object)
        break
      }

      case "customer.subscription.updated": {
        await atualizarAssinaturaPorSubscription(evento.data.object)
        break
      }

      case "customer.subscription.deleted": {
        const subscription = evento.data.object

        await prisma.assinatura.updateMany({
          where: {
            stripeSubscriptionId: subscription.id,
            status: { in: ["PENDENTE", "ATIVA"] }
          },
          data: {
            status: "CANCELADA",
            canceladaEm: new Date()
          }
        })

        console.log(
          `Subscription removida no Stripe: ${subscription.id}`
        )
        break
      }

      default:
        console.log(`Evento Stripe ignorado: ${evento.type}`)
    }

    return res.status(200).json({
      recebido: true
    })
  } catch (error) {
    console.error(
      `Erro ao processar evento Stripe ${evento.type}:`,
      error
    )

    // Retornar 500 faz o Stripe tentar entregar o evento novamente.
    return res.status(500).json({
      recebido: false,
      mensagem: "Erro ao processar evento Stripe."
    })
  }
}