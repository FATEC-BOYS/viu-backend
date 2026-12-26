import { Resend } from 'resend'
import prisma from '../database/client.js'
import { env } from '../config/env.js'
import { renderEmailViu } from '../utils/emailViu.js'

/**
 * Aviso para a ADM quando alguém se cadastra.
 *
 * Sem `ADMIN_NOTIFICATION_EMAIL` a função é um no-op silencioso: a feature
 * nasce desligada e só liga quando quem opera apontar uma caixa. É opt-in
 * pelo mesmo motivo do `EXIGIR_EMAIL_VERIFICADO` — comportamento novo que
 * depende de e-mail entregando não pode nascer ligado por acidente.
 *
 * Quem chama trata como fire-and-forget (`.catch` com log, igual ao reset
 * de senha): cadastro não pode falhar nem esperar porque o aviso falhou.
 */

export interface NovoCadastro {
  nome: string
  email: string
  tipo: string
  criadoEm?: Date
}

const ROTULO_TIPO: Record<string, string> = {
  DESIGNER: 'Designer',
  CLIENTE: 'Cliente',
  ADMIN: 'Admin',
}

function getResend(): Resend | null {
  if (!env.RESEND_API_KEY) return null
  return new Resend(env.RESEND_API_KEY)
}

export async function notificarAdminNovoCadastro(usuario: NovoCadastro): Promise<void> {
  const destino = env.ADMIN_NOTIFICATION_EMAIL
  if (!destino) return

  const resend = getResend()
  if (!resend) {
    // Mesmo fallback dos outros e-mails: sem chave, o log é o aviso.
    console.info(
      `[NOVO CADASTRO] ${usuario.nome} <${usuario.email}> (${usuario.tipo}) — ` +
        'ADMIN_NOTIFICATION_EMAIL configurado, mas sem RESEND_API_KEY o e-mail não sai.',
    )
    return
  }

  // Contagem é enfeite: se o banco piscar aqui, o aviso sai sem ela.
  const total = await prisma.usuario.count().catch(() => null)

  const quando = (usuario.criadoEm ?? new Date()).toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    dateStyle: 'short',
    timeStyle: 'short',
  })
  const perfil = ROTULO_TIPO[usuario.tipo] ?? usuario.tipo

  const { error } = await resend.emails.send({
    from: env.EMAIL_FROM,
    to: destino,
    subject: 'Novo cadastro no VIU ♡',
    ...renderEmailViu({
      categoria: 'Notificação',
      titulo: 'Novo cadastro no VIU',
      preheader: 'Uma nova conta foi criada no VIU.',
      blocos: [
        { tipo: 'texto', texto: 'Alguém acabou de criar uma conta.' },
        { tipo: 'detalhes', itens: [
          { rotulo: 'Nome', valor: usuario.nome },
          { rotulo: 'E-mail', valor: usuario.email },
          { rotulo: 'Perfil', valor: perfil },
          { rotulo: 'Quando', valor: `${quando} (America/Sao_Paulo)` },
          ...(total !== null ? [{ rotulo: 'Total de contas', valor: String(total) }] : []),
        ] },
      ],
    }),
    text: buildNovoCadastroTexto({ ...usuario, perfil, quando, total }),
  })

  /*
   * O SDK do Resend não lança em erro de API — devolve `{ error }`. Sem
   * olhar, um domínio não verificado ou uma chave revogada fariam o aviso
   * sumir em silêncio e a ADM acharia que ninguém se cadastra. Lançar aqui
   * entrega a falha ao `.catch` de quem chamou, que loga.
   */
  if (error) {
    throw new Error(`Resend recusou o aviso de novo cadastro: ${error.message}`)
  }
}

export interface NovoChamado {
  id: string
  assunto: string
  nome: string
  tipo: string
}

/**
 * Aviso para a ADM quando alguém abre um chamado.
 *
 * Leva o assunto e o caminho, não a mensagem: o que a pessoa contou fica no
 * VIU, atrás do login, e não espalhado numa caixa de e-mail.
 */
export async function notificarAdminNovoChamado(chamado: NovoChamado): Promise<void> {
  const destino = env.ADMIN_NOTIFICATION_EMAIL
  if (!destino) return

  const resend = getResend()
  if (!resend) {
    console.info(
      `[NOVO CHAMADO] ${chamado.id} — ADMIN_NOTIFICATION_EMAIL configurado, ` +
        'mas sem RESEND_API_KEY o e-mail não sai.',
    )
    return
  }

  const link = `${env.FRONTEND_URL}/admin/suporte/${chamado.id}`
  const perfil = ROTULO_TIPO[chamado.tipo] ?? chamado.tipo

  const { error } = await resend.emails.send({
    from: env.EMAIL_FROM,
    to: destino,
    subject: 'Novo chamado no VIU ♡',
    ...renderEmailViu({
      categoria: 'Notificação',
      titulo: 'Alguém pediu ajuda no VIU',
      preheader: 'Um novo chamado está aguardando atendimento.',
      blocos: [
        { tipo: 'detalhes', itens: [
          { rotulo: 'Assunto', valor: chamado.assunto },
          { rotulo: 'Pessoa', valor: chamado.nome },
          { rotulo: 'Perfil', valor: perfil },
        ] },
        { tipo: 'acao', rotulo: 'Abrir o chamado', url: link },
      ],
    }),
    text: [
      'Novo chamado no VIU ♡',
      '',
      `Assunto: ${chamado.assunto}`,
      `De: ${chamado.nome} (${perfil})`,
      '',
      `Responder: ${link}`,
    ].join('\n'),
  })

  // O SDK devolve `{ error }` em vez de lançar — ver o aviso de novo cadastro.
  if (error) throw new Error(`Resend recusou o aviso de novo chamado: ${error.message}`)
}

interface DadosDoAviso extends NovoCadastro {
  perfil: string
  quando: string
  total: number | null
}

function buildNovoCadastroTexto(dados: DadosDoAviso): string {
  const linhas = [
    'Novo cadastro no VIU ♡',
    '',
    `Nome: ${dados.nome}`,
    `E-mail: ${dados.email}`,
    `Perfil: ${dados.perfil}`,
    `Quando: ${dados.quando} (America/Sao_Paulo)`,
  ]
  if (dados.total !== null) linhas.push(`Total de contas: ${dados.total}`)
  linhas.push('', '— Winkie e Abigail, as mascotes de plantão')
  return linhas.join('\n')
}
