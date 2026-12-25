import { Resend } from 'resend'
import prisma from '../database/client.js'
import { env } from '../config/env.js'
import { escapeHtml } from '../utils/html.js'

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
    html: buildNovoCadastroHtml({ ...usuario, perfil, quando, total }),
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
    html: buildNovoChamadoHtml({ ...chamado, perfil, link }),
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

function buildNovoChamadoHtml(dados: NovoChamado & { perfil: string; link: string }): string {
  return `
<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="font-family:'Nunito',system-ui,sans-serif;background:#f3efff;margin:0;padding:40px 16px">
  <div style="max-width:480px;margin:0 auto;background:#fffafc;border:2px dashed #e3b8d8;border-radius:26px;padding:36px;box-shadow:0 4px 0 #ecd9f5">
    <p style="margin:0 0 4px;font-size:22px">♡</p>
    <h2 style="margin:0 0 8px;color:#3d2c54;font-size:22px">Alguém pediu ajuda no VIU</h2>
    <p style="margin:0 0 4px;color:#3d2c54;font-size:16px"><strong>${escapeHtml(dados.assunto)}</strong></p>
    <p style="margin:0 0 24px;color:#6b5b8f;font-size:14px">${escapeHtml(dados.nome)} · ${escapeHtml(dados.perfil)}</p>
    <a href="${escapeHtml(dados.link)}" style="display:inline-block;background:#c23d7d;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 22px;border-radius:999px">Abrir o chamado</a>
  </div>
</body>
</html>`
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

function buildNovoCadastroHtml(dados: DadosDoAviso): string {
  const linha = (rotulo: string, valor: string) => `
        <tr>
          <td style="padding:6px 12px 6px 0;color:#8a7ca8;font-size:13px;white-space:nowrap">${rotulo}</td>
          <td style="padding:6px 0;color:#3d2c54;font-size:14px"><strong>${escapeHtml(valor)}</strong></td>
        </tr>`

  return `
<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="font-family:'Nunito',system-ui,sans-serif;background:#f3efff;margin:0;padding:40px 16px">
  <div style="max-width:480px;margin:0 auto;background:#fffafc;border:2px dashed #e3b8d8;border-radius:26px;padding:36px;box-shadow:0 4px 0 #ecd9f5">
    <p style="margin:0 0 4px;font-size:22px">♡</p>
    <h2 style="margin:0 0 8px;color:#3d2c54;font-size:22px">Novo cadastro no VIU</h2>
    <p style="margin:0 0 20px;color:#6b5b8f;font-size:14px">Alguém acabou de criar uma conta. Viu?</p>
    <table style="border-collapse:collapse">
      ${linha('Nome', dados.nome)}
      ${linha('E-mail', dados.email)}
      ${linha('Perfil', dados.perfil)}
      ${linha('Quando', `${dados.quando} (America/Sao_Paulo)`)}
      ${dados.total !== null ? linha('Total de contas', String(dados.total)) : ''}
    </table>
    <hr style="border:none;border-top:2px dashed #f0d9ec;margin:24px 0">
    <p style="font-size:12px;color:#a08bb8;margin:0">Winkie no claro, Abigail no escuro — as mascotes de plantão</p>
  </div>
</body>
</html>`
}
