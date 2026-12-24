import { atualizarNoticias } from "./noticia.servico.js"

/* ======================================================
   JOB NOTÍCIAS
====================================================== */

export function iniciarJobNoticias() {

  console.log(
    "📰 Job de notícias inicializado"
  )

  async function atualizar() {

    try {

      await atualizarNoticias()

      console.log(
        "📰 Notícias atualizadas"
      )

    } catch (erro) {

      console.error(
        "❌ Erro job notícias:",
        erro.message
      )

    }

    /* ==========================================
       24 req/dia
    ========================================== */

    setTimeout(

      atualizar,

      24 * 60 * 60 * 1000

    )

  }

  atualizar()

}