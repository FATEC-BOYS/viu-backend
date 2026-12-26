import { describe, expect, it } from 'vitest'
import { renderEmailViu } from '../../src/utils/emailViu.js'

describe('modelo de e-mail do VIU', () => {
  it('inclui a marca inline, conteúdo responsivo e alternativa em texto', () => {
    const email = renderEmailViu({
      categoria: 'Conta',
      titulo: 'Confirme seu e-mail',
      preheader: 'Confirmação de conta',
      saudacao: 'Olá, Ale!',
      blocos: [
        { tipo: 'texto', texto: 'Confirme sua conta.' },
        { tipo: 'acao', rotulo: 'Confirmar', url: 'https://viu.example/verificar?token=abc' },
      ],
    })
    const logo = email.attachments[0]!
    expect(email.html).toContain(`src="cid:${logo.contentId}"`)
    expect(logo.contentType).toBe('image/png')
    expect(Buffer.from(logo.content, 'base64').subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    expect(email.html).toContain('#b93a76')
    expect(email.html).toContain('@media')
    expect(email.text).toContain('Confirmar: https://viu.example/verificar?token=abc')
  })

  it('escapa conteúdo de usuários, atributos e rótulos no HTML', () => {
    const email = renderEmailViu({
      categoria: '<script>',
      titulo: '<img src=x>',
      preheader: '<script>alert(1)</script>',
      saudacao: 'Olá, <b>Ale</b>',
      blocos: [
        { tipo: 'texto', texto: '<script>alert(1)</script>' },
        { tipo: 'codigo', codigo: '<123>' },
        { tipo: 'detalhes', itens: [{ rotulo: '<b>Nome</b>', valor: 'Ana & Bia' }] },
        { tipo: 'acao', rotulo: 'Abrir "agora"', url: 'https://viu.example/?a=1&b="2"', secundaria: true },
      ],
    })
    expect(email.html).not.toContain('<script>')
    expect(email.html).not.toContain('<img src=x>')
    expect(email.html).toContain('&lt;b&gt;Nome&lt;/b&gt;')
    expect(email.html).toContain('Ana &amp; Bia')
    expect(email.html).toContain('a=1&amp;b=&quot;2&quot;')
    expect(email.text).toContain('Ana & Bia')
    expect(email.text).toContain('<123>')
  })
})
