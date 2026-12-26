import { escapeHtml } from './html.js'
import { LOGO_VIU_PNG_BASE64 } from './emailViuLogo.js'

type BlocoEmail =
  | { tipo: 'texto'; texto: string }
  | { tipo: 'codigo'; codigo: string }
  | { tipo: 'acao'; rotulo: string; url: string; secundaria?: boolean }
  | { tipo: 'detalhes'; itens: Array<{ rotulo: string; valor: string }> }

interface EmailViu {
  categoria: string
  titulo: string
  preheader: string
  saudacao?: string
  blocos: BlocoEmail[]
}

const LOGO_CID = 'viu-logo'

function renderBloco(bloco: BlocoEmail): { html: string; text: string } {
  switch (bloco.tipo) {
    case 'texto':
      return {
        html: `<p style="margin:0 0 18px;color:#705984;font-size:16px;line-height:25px">${escapeHtml(bloco.texto)}</p>`,
        text: bloco.texto,
      }
    case 'codigo':
      return {
        html: `<p style="margin:0 0 22px;padding:16px;background-color:#f4efff;border:1px solid #d9c6f2;border-radius:15px;color:#5b4370;font-size:32px;line-height:42px;font-weight:700;letter-spacing:7px">${escapeHtml(bloco.codigo)}</p>`,
        text: bloco.codigo,
      }
    case 'acao': {
      const estilo = bloco.secundaria
        ? 'color:#8f285d;text-decoration:underline;padding:8px 0'
        : 'background-color:#b93a76;color:#ffffff;text-decoration:none;padding:13px 24px;border-radius:24px'
      return {
        html: `<p style="margin:4px 0 18px"><a href="${escapeHtml(bloco.url)}" style="display:inline-block;font-size:15px;line-height:20px;font-weight:700;${estilo}">${escapeHtml(bloco.rotulo)}</a></p>`,
        text: `${bloco.rotulo}: ${bloco.url}`,
      }
    }
    case 'detalhes': {
      const linhas = bloco.itens.map(({ rotulo, valor }) =>
        `<tr><td style="padding:5px 14px 5px 0;color:#765c90;font-size:13px;line-height:20px;vertical-align:top">${escapeHtml(rotulo)}</td><td style="padding:5px 0;color:#5b4370;font-size:15px;line-height:22px;font-weight:700;word-break:break-word">${escapeHtml(valor)}</td></tr>`,
      ).join('')
      return {
        html: `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;background-color:#f4efff;border:1px solid #d9c6f2;border-radius:15px;margin:0 0 20px"><tr><td style="padding:14px 18px"><table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%">${linhas}</table></td></tr></table>`,
        text: bloco.itens.map(({ rotulo, valor }) => `${rotulo}: ${valor}`).join('\n'),
      }
    }
  }
}

/**
 * Modelo compartilhado dos e-mails transacionais. O PNG vai como imagem inline
 * via CID do Resend, sem depender de uma URL pública ou de imagens em base64 no HTML.
 * Todo conteúdo recebido é texto, inclusive os rótulos e os links.
 */
export function renderEmailViu(email: EmailViu) {
  const blocos = email.blocos.map(renderBloco)
  const saudacao = email.saudacao ? `<p style="margin:0 0 9px;color:#7a6391;font-size:14px;line-height:21px">${escapeHtml(email.saudacao)}</p>` : ''
  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>@media screen and (max-width:520px){.viu-content{padding:24px 20px !important}.viu-outer{padding:14px 10px !important}.viu-heading{font-size:25px !important}}</style>
</head>
<body style="margin:0;padding:0;background-color:#f3eafa;font-family:Arial,Helvetica,sans-serif;color:#5b4370">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(email.preheader)}</div>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;background-color:#f3eafa">
<tr><td class="viu-outer" align="center" style="padding:24px 12px">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="560" style="width:100%;max-width:560px;border-collapse:separate;background-color:#fffafc;border:1px solid #d9c6f2;border-radius:22px">
<tr><td class="viu-content" style="padding:32px 36px 28px">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%"><tr>
<td align="left" valign="middle"><img src="cid:${LOGO_CID}" width="104" height="52" alt="VIU" style="display:block;border:0;width:104px;height:52px"></td>
<td align="right" valign="middle"><span style="display:inline-block;background-color:#efe8ff;color:#5b4370;border:1px solid #d9c6f2;border-radius:20px;padding:7px 11px;font-size:10px;line-height:14px;font-weight:700;letter-spacing:1.2px">${escapeHtml(email.categoria.toUpperCase())}</span></td>
</tr></table>
<div style="border-top:2px dashed #d9c6f2;margin:23px 0 26px"></div>
${saudacao}
<h1 class="viu-heading" style="margin:0 0 18px;color:#5b4370;font-size:30px;line-height:36px;letter-spacing:-0.8px;font-weight:700">${escapeHtml(email.titulo)} <span style="color:#ff7eb6">✦</span></h1>
${blocos.map((bloco) => bloco.html).join('\n')}
<div style="border-top:1px solid #ecdff5;margin:28px 0 16px"></div>
<p style="margin:0 0 4px;color:#5b4370;font-size:13px;line-height:19px;font-weight:700">VIU · Revisão de design</p>
<p style="margin:0;color:#7a6391;font-size:12px;line-height:18px">Você recebeu este e-mail por uma atividade na sua conta ou em um projeto no VIU.</p>
</td></tr></table></td></tr></table></body></html>`

  const text = [
    'VIU · Revisão de design',
    email.saudacao,
    email.titulo,
    ...blocos.map((bloco) => bloco.text),
  ].filter((parte): parte is string => Boolean(parte)).join('\n\n')

  return {
    html,
    text,
    attachments: [{ filename: 'viu-logo.png', contentType: 'image/png', contentId: LOGO_CID, content: LOGO_VIU_PNG_BASE64 }],
  }
}
