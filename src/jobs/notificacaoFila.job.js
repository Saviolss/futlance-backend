
import cron from "node-cron"
import {
  processarFilaNotificacoes,
  recuperarFalhasNoticias
} from "../assistenteTorcedor/notificacao/fila.notificacao.worker.js"

let executando = false

async function executarFila() {
  if (executando) return

  executando = true
  try {
    await processarFilaNotificacoes()
  } catch (erro) {
    console.error("❌ Erro ao processar fila de notificações:", erro.message)
  } finally {
    executando = false
  }
}

export function iniciarJobFilaNotificacoes() {
  cron.schedule("* * * * *", executarFila)
  void recuperarFalhasNoticias()
    .then(async quantidade => {
      if (quantidade) {
        console.warn(
          `♻️ ${quantidade} notícia(s) com falha recuperada(s) para a fila.`
        )
      }
      await executarFila()
    })
    .catch(erro => {
      console.error("❌ Erro ao recuperar notícias com falha:", erro.message)
    })
  console.log("✅ Job da fila de notificações iniciado.")
}
