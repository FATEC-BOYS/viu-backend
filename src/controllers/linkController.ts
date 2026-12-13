import { RascunhoAudioError } from '../services/audioRascunhoService.js'
import { FastifyRequest, FastifyReply } from 'fastify'
import { LinkIndisponivelError, LinkService } from '../services/linkService.js'
import { FeedbackService } from '../services/feedbackService.js'
import { env } from '../config/env.js'
import { assinarAudioDeFeedback } from '../utils/audioDeFeedback.js'
import { erroInterno } from '../utils/erroInterno.js'

const linkService = new LinkService()
const feedbackService = new FeedbackService()

export async function createSharedLink(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  try {
    const usuario = (request as any).usuario
    if (!usuario?.id) {
      reply.status(401).send({ message: 'Faça login para continuar.', success: false })
      return
    }

    const data = request.body as {
      arteId: string
      expiraEm?: string
      somenteLeitura?: boolean
      limiteTentativas?: number
    }

    const link = await linkService.createSharedLink(
      {
        arteId: data.arteId,
        expiraEm: data.expiraEm,
        somenteLeitura: data.somenteLeitura ?? true,
        limiteTentativas: data.limiteTentativas,
      },
      usuario.id,
      usuario.tipo === 'ADMIN',
    )

    // /l/:token é o resolvedor público no front — ele consulta /preview/:token
    // e redireciona para o viewer da arte. /viewer/:token não existe.
    const url = `${env.FRONTEND_URL}/l/${link.token}`

    reply.status(201).send({
      message: 'Link compartilhado criado com sucesso',
      data: { url, token: link.token, limiteTentativas: link.limiteTentativas },
      success: true,
    })
  } catch (error: any) {
    if (error.message === 'Acesso negado') {
      reply.status(403).send({ message: 'Acesso negado', success: false })
      return
    }
    if (error.message.includes('não encontrad') || error.message.includes('não está nesta arte')) {
      reply.status(400).send({ message: error.message, success: false })
      return
    }
    erroInterno(request, reply, error, 'Erro ao criar link compartilhado')
  }
}

export async function revokeLink(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  try {
    const usuario = (request as any).usuario
    const { id } = request.params as { id: string }
    await linkService.assertLinkOwnership(id, usuario.id, usuario.tipo === 'ADMIN')
    const link = await linkService.revokeLink(id)
    reply.send({ message: 'Link revogado com sucesso', data: link, success: true })
  } catch (error: any) {
    if (error.message === 'Acesso negado') {
      reply.status(403).send({ message: 'Acesso negado', success: false })
      return
    }
    if (error.message.includes('não encontrad') || error.message.includes('não está nesta arte')) {
      reply.status(404).send({ message: error.message, success: false })
      return
    }
    erroInterno(request, reply, error, 'Erro ao revogar link')
  }
}

export async function createFeedbackViaLink(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  try {
    const usuario = (request as any).usuario
    const { token } = request.params as { token: string }
    const arteId = await linkService.resolveArteIdFromToken(token)
    const body = request.body as any

    /*
     * `via: 'link'`: quem comenta por link é revisor externo e não participa
     * do projeto — quem autorizou foi o token, já validado em
     * resolveArteIdFromToken (não revogado, não expirado, dentro do limite,
     * e não somenteLeitura).
     *
     * `parentId` segue junto porque o token autoriza a CONVERSA daquela arte,
     * não só a primeira mensagem. Sem isto, responder só existia pela rota de
     * sessão, que exige vínculo com o projeto: o designer respondia "vou
     * clarear na v2" e o cliente convidado por link não tinha como dizer "não
     * era isso". O laço que o produto existe para fechar morria aí.
     *
     * Quem decide se pode escrever continua sendo o `somenteLeitura` do link
     * — responder é escrever, e obedece à mesma trava que comentar. E
     * `createFeedback` já recusa pai de outra arte, que é exatamente a
     * garantia que falta aqui: o token vale para ESTA arte, e a resposta não
     * pode escapar dela.
     */
    const feedback = await feedbackService.createFeedback(
      {
        conteudo: body.conteudo ?? '',
        tipo: body.tipo ?? 'TEXTO',
        arteId,
        autorId: usuario.id,
        posicaoX: body.posicaoX ?? null,
        posicaoY: body.posicaoY ?? null,
        parentId: body.parentId ?? null,
      },
      { via: 'link' },
    )

    reply.status(201).send({ message: 'Feedback criado', data: feedback, success: true })
  } catch (error: any) {
    if (error.message === 'somenteLeitura') {
      reply.status(403).send({ message: 'Este link é só para ver: comentários não são permitidos aqui.', success: false })
      return
    }
    // Pelo tipo, não pelo texto: a frase do link é copy e muda — foi assim
    // que "Este link expirou" (sem "expirado") virou 500 neste catch.
    if (
      error instanceof LinkIndisponivelError ||
      error.message.includes('não encontrad') || error.message.includes('não está nesta arte')
    ) {
      reply.status(404).send({ message: error.message, success: false })
      return
    }
    erroInterno(request, reply, error, 'Erro ao criar feedback')
  }
}

export async function createAudioFeedbackViaLink(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  try {
    const usuario = (request as any).usuario
    const { token } = request.params as { token: string }
    const arteId = await linkService.resolveArteIdFromToken(token)
    const audioData = (request as any).audioData

    if (!audioData) {
      reply.status(400).send({ message: 'Arquivo de áudio é obrigatório', success: false })
      return
    }

    const fields = audioData.fields as Record<string, any> | undefined
    const posicaoX = fields?.posicaoX?.value ? parseFloat(fields.posicaoX.value) : undefined
    const posicaoY = fields?.posicaoY?.value ? parseFloat(fields.posicaoY.value) : undefined

    const feedback = await feedbackService.createFeedbackComAudio({
      // Mesma justificativa do fluxo de texto por link — ver acima.
      origem: { via: 'link' },
      arteId,
      autorId: usuario.id,
      audioBuffer: audioData.buffer,
      revisado: fields?.revisado?.value === 'true',
      conteudoRevisado: fields?.conteudoRevisado?.value,
      recibo: fields?.recibo?.value,
      versaoEsperada: fields?.versaoNumero?.value !== undefined ? Number(fields.versaoNumero.value) : undefined,
      filename: audioData.filename,
      mimetype: audioData.mimetype,
      posicaoX,
      posicaoY,
    })

    // Assinado já aqui, pelo mesmo motivo do fluxo por sessão: a tela insere
    // este objeto direto na lista, e sem `arquivo_url` o áudio recém-gravado
    // seria o único da página sem endereço tocável.
    reply.status(201).send({
      message: 'Feedback com áudio criado',
      data: await assinarAudioDeFeedback(feedback),
      success: true,
    })
  } catch (error: any) {
    if (error instanceof RascunhoAudioError) { reply.status(409).send({ message: error.message, success: false }); return }
    if (error.message === 'somenteLeitura') {
      reply.status(403).send({ message: 'Este link é só para ver: comentários não são permitidos aqui.', success: false })
      return
    }
    // Pelo tipo, não pelo texto: a frase do link é copy e muda — foi assim
    // que "Este link expirou" (sem "expirado") virou 500 neste catch.
    if (
      error instanceof LinkIndisponivelError ||
      error.message.includes('não encontrad') || error.message.includes('não está nesta arte')
    ) {
      reply.status(404).send({ message: error.message, success: false })
      return
    }
    erroInterno(request, reply, error, 'Erro ao criar feedback com áudio')
  }
}

/**
 * GET /links/:token/feedbacks/:id/audio — o comentário de texto lido em voz alta.
 *
 * Existe porque a mesma leitura por sessão (`GET /feedbacks/:id/audio`) exige
 * vínculo com o projeto, e quem abre o link pode não ter nenhum. Sem esta
 * porta, manter o recurso significaria mantê-lo só na tela do designer — e
 * ouvir em vez de ler serve justamente a quem recebeu o link e está no
 * celular.
 *
 * O `id` é conferido contra a arte DO TOKEN: o token autoriza aquela arte, e
 * não a leitura de qualquer comentário do banco cujo id alguém adivinhe.
 */
export async function getAudioDoFeedbackViaLink(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  try {
    const { token, id } = request.params as { token: string; id: string }
    /*
     * `destinoDoToken`, e não `resolveArteIdFromToken`.
     *
     * Os dois validam o link igual — inválido, expirado, revogado, limite —,
     * mas `resolveArteIdFromToken` serve ao caminho de COMENTAR e por isso
     * recusa link somente-leitura. Ouvir é leitura, e o link que o assistente
     * cria nasce `somenteLeitura: true`: com o resolvedor errado, o botão de
     * ouvir respondia 500 em TODO link padrão — justamente os do WhatsApp,
     * que é onde ouvir em vez de ler mais serve.
     *
     * Medido: 500 no link somente-leitura, 503 (só falta a chave) no link que
     * permite comentar. Eu havia testado só o segundo.
     */
    const { arteId } = await linkService.destinoDoToken(token)

    const feedback = await feedbackService.getFeedbackById(id)
    if (!feedback || feedback.arteId !== arteId || !feedback.publico) {
      reply.status(404).send({ message: 'Feedback não encontrado', success: false })
      return
    }

    const { buffer } = await feedbackService.gerarAudioDoFeedback(id)
    reply
      .header('Content-Type', 'audio/mpeg')
      .header('Content-Disposition', `inline; filename="feedback-${id}.mp3"`)
      .send(buffer)
  } catch (error: any) {
    // Pelo tipo, não pelo texto: a frase do link é copy e muda — foi assim
    // que "Este link expirou" (sem "expirado") virou 500 neste catch.
    if (
      error instanceof LinkIndisponivelError ||
      error.message.includes('não encontrad') || error.message.includes('não está nesta arte')
    ) {
      reply.status(404).send({ message: error.message, success: false })
      return
    }
    if (error.message.includes('não tem texto para ouvir')) {
      reply.status(400).send({ message: error.message, success: false })
      return
    }
    if (error.message.includes('OPENAI_API_KEY')) {
      reply.status(503).send({ message: 'Ouvir este comentário não está disponível agora. Tente de novo mais tarde.', success: false })
      return
    }
    erroInterno(request, reply, error, 'Erro ao gerar áudio do feedback')
  }
}

export async function listLinks(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  try {
    const usuario = (request as any).usuario
    const links = await linkService.listLinks(usuario.id, usuario.tipo === 'ADMIN')
    reply.send({ data: links, success: true })
  } catch (erro) {
    request.log.error({ err: erro }, 'Erro ao listar links')
    reply.status(500).send({ message: 'Erro ao listar links', success: false })
  }
}

export async function updateLink(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  try {
    const usuario = (request as any).usuario
    const { id } = request.params as { id: string }
    await linkService.assertLinkOwnership(id, usuario.id, usuario.tipo === 'ADMIN')
    const body = request.body as { expiraEm?: string | null; somenteLeitura?: boolean; limiteTentativas?: number | null }
    const link = await linkService.updateLink(id, body)
    reply.send({ message: 'Link atualizado', data: link, success: true })
  } catch (error: any) {
    if (error.message === 'Acesso negado') {
      reply.status(403).send({ message: 'Acesso negado', success: false })
      return
    }
    if (error.message.includes('não encontrad') || error.message.includes('não está nesta arte')) {
      reply.status(404).send({ message: error.message, success: false })
      return
    }
    erroInterno(request, reply, error, 'Erro ao atualizar link')
  }
}

export async function deleteLink(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  try {
    const usuario = (request as any).usuario
    const { id } = request.params as { id: string }
    await linkService.assertLinkOwnership(id, usuario.id, usuario.tipo === 'ADMIN')
    await linkService.deleteLink(id)
    reply.send({ message: 'Link removido', success: true })
  } catch (error: any) {
    if (error.message === 'Acesso negado') {
      reply.status(403).send({ message: 'Acesso negado', success: false })
      return
    }
    if (error.message.includes('não encontrad') || error.message.includes('não está nesta arte')) {
      reply.status(404).send({ message: error.message, success: false })
      return
    }
    erroInterno(request, reply, error, 'Erro ao remover link')
  }
}

/**
 * Para onde o link leva — sem contar visita.
 *
 * Existe para `/l/<token>`, que só redireciona. Ver `destinoDoToken`.
 *
 * O corpo do erro é o MESMO do preview (motivo + expiraEm, 410/404), porque é
 * a mesma tela que o consome: `LinkIndisponivel` decide o que dizer a partir
 * do motivo, e duas formas de recusar dariam duas telas para o mesmo fato.
 */
export async function getDestinoByToken(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  try {
    const { token } = request.params as { token: string }
    const destino = await linkService.destinoDoToken(token)
    reply.send({ data: destino, success: true })
  } catch (error: any) {
    if (error instanceof LinkIndisponivelError) {
      const status = error.motivo === 'NAO_ENCONTRADO' ? 404 : 410
      reply.status(status).send({
        message: error.message,
        motivo: error.motivo,
        ...(error.expiraEm ? { expiraEm: error.expiraEm.toISOString() } : {}),
        success: false,
      })
      return
    }
    request.log.error({ err: error }, 'Erro ao resolver destino do link')
    reply.status(500).send({ message: 'Erro ao abrir o link', success: false })
  }
}

export async function getPreviewByToken(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  try {
    const { token } = request.params as { token: string }
    const preview = await linkService.getPreviewByToken(token)
    reply.send({ data: preview, success: true })
  } catch (error: any) {
    /*
     * O MOTIVO vai junto — e isto derruba de propósito uma decisão anterior,
     * que era responder 404 genérico "para nunca revelar se o token existe mas
     * foi revogado/expirado".
     *
     * A preocupação não se sustenta neste formato de token. São 192 bits: não
     * dá para pescar um. Quem segura um token RECEBEU de alguém, então o
     * público da revelação é exatamente quem o designer — ou quem encaminhou —
     * quis que tivesse o link. E "este link expirou" é menos informação do que
     * um link que funciona entrega.
     *
     * Do outro lado da balança estava o cliente abrindo no celular, vendo
     * página em branco e voltando para o WhatsApp dizendo "não abriu" — sem o
     * designer saber se foi link errado, vencido ou revogado.
     *
     * 410 para o que existiu e acabou; 404 só para o que nunca existiu.
     */
    if (error instanceof LinkIndisponivelError) {
      const status = error.motivo === 'NAO_ENCONTRADO' ? 404 : 410
      reply.status(status).send({
        message: error.message,
        motivo: error.motivo,
        ...(error.expiraEm ? { expiraEm: error.expiraEm.toISOString() } : {}),
        success: false,
      })
      return
    }
    erroInterno(request, reply, error, 'Erro ao buscar preview')
  }
}
