import { TOTP, verify as totpVerify } from 'otplib'
import * as QRCode from 'qrcode'
import { randomBytes } from 'crypto'
import bcrypt from 'bcryptjs'
import prisma from '../database/client.js'

const authenticator = new TOTP()

export class TwoFactorService {
  private readonly APP_NAME = 'VIU Platform'

  async generateTwoFactorSecret(userId: string) {
    const usuario = await prisma.usuario.findUnique({
      where: { id: userId },
      select: { id: true, email: true, twoFactorEnabled: true },
    })

    if (!usuario) throw new Error('Usuário não encontrado')
    if (usuario.twoFactorEnabled) {
      throw new Error('2FA já está habilitado. Desabilite primeiro para reconfigurar.')
    }

    const secret = authenticator.generateSecret()
    const otpauthUrl = `otpauth://totp/${encodeURIComponent(this.APP_NAME)}:${encodeURIComponent(usuario.email)}?secret=${secret}&issuer=${encodeURIComponent(this.APP_NAME)}`
    const qrCodeDataUrl = await QRCode.toDataURL(otpauthUrl)

    const backupCodes = this.generateBackupCodes(10)
    const hashedBackupCodes = await Promise.all(backupCodes.map((c) => bcrypt.hash(c, 10)))

    // Store secret server-side (plaintext required for TOTP verification)
    // and pre-hash backup codes; twoFactorEnabled stays false until /2fa/enable
    await prisma.usuario.update({
      where: { id: userId },
      data: {
        twoFactorSecret: secret,
        twoFactorBackupCodes: hashedBackupCodes,
      },
    })

    return {
      qrCode: qrCodeDataUrl,
      manualEntryKey: secret,
      backupCodes, // shown once to user — not returned again
    }
  }

  async enableTwoFactor(userId: string, code: string) {
    const usuario = await prisma.usuario.findUnique({
      where: { id: userId },
      select: { twoFactorSecret: true, twoFactorEnabled: true },
    })

    if (!usuario) throw new Error('Usuário não encontrado')
    if (usuario.twoFactorEnabled) throw new Error('2FA já está habilitado')
    if (!usuario.twoFactorSecret) throw new Error('Configure o 2FA primeiro via /2fa/setup')

    // Secret comes from server-side storage, NOT from the client
    const isValid = totpVerify({ token: code.trim().replace(/\s+/g, ''), secret: usuario.twoFactorSecret })
    if (!isValid) throw new Error('Código 2FA inválido. Verifique e tente novamente.')

    await prisma.usuario.update({
      where: { id: userId },
      data: { twoFactorEnabled: true },
    })

    return { success: true, message: '2FA habilitado com sucesso' }
  }

  async disableTwoFactor(userId: string, password: string) {
    const usuario = await prisma.usuario.findUnique({
      where: { id: userId },
      select: { senha: true, twoFactorEnabled: true },
    })

    if (!usuario) throw new Error('Usuário não encontrado')
    if (!usuario.twoFactorEnabled) throw new Error('2FA não está habilitado')
    if (!usuario.senha) {
      throw new Error('Usuário não possui senha configurada.')
    }

    const senhaValida = await bcrypt.compare(password, usuario.senha)
    if (!senhaValida) throw new Error('Senha incorreta')

    await prisma.usuario.update({
      where: { id: userId },
      data: {
        twoFactorEnabled: false,
        twoFactorSecret: null,
        twoFactorBackupCodes: [],
      },
    })

    return { success: true, message: '2FA desabilitado com sucesso' }
  }

  async verifyTwoFactorCode(
    userId: string,
    code: string,
    opcoes: { consumirBackup?: boolean } = {},
  ): Promise<{ valid: boolean; usedBackupCode: boolean }> {
    const consumirBackup = opcoes.consumirBackup ?? true
    const usuario = await prisma.usuario.findUnique({
      where: { id: userId },
      select: {
        twoFactorSecret: true,
        twoFactorBackupCodes: true,
        twoFactorEnabled: true,
      },
    })

    if (!usuario || !usuario.twoFactorEnabled || !usuario.twoFactorSecret) {
      throw new Error('2FA não está configurado para este usuário')
    }

    // Espaço do copiar-e-colar e caixa do código de backup não são erro da
    // pessoa: "abcd-1234" é o mesmo código que "ABCD-1234".
    const codigo = code.trim().replace(/\s+/g, '')

    // Verify as TOTP first
    const isTotpValid = await Promise.resolve(
      totpVerify({ token: codigo, secret: usuario.twoFactorSecret }),
    )
    if (isTotpValid) {
      return { valid: true, usedBackupCode: false }
    }

    const codigoBackup = codigo.toUpperCase()
    for (let i = 0; i < usuario.twoFactorBackupCodes.length; i++) {
      const hashedCode = usuario.twoFactorBackupCodes[i]
      if (!hashedCode) continue
      const isBackupValid = await bcrypt.compare(codigoBackup, hashedCode)
      if (!isBackupValid) continue
      if (!consumirBackup) {
        // Só conferir, sem gastar: quem consome é a conclusão do login.
        // Antes a rota pública de verify consumia o código e a conclusão
        // seguinte recusava o mesmo código — backup code nunca entrava.
        return { valid: true, usedBackupCode: true }
      }
      /*
       * Consumo atômico: o updateMany só escreve se o hash ainda estiver na
       * lista. Duas conclusões simultâneas com o mesmo código de backup —
       * uma ganha, a outra recebe count 0 e é recusada.
       */
      const restantes = usuario.twoFactorBackupCodes.filter((c: string) => c !== hashedCode)
      const { count } = await prisma.usuario.updateMany({
        where: { id: userId, twoFactorBackupCodes: { has: hashedCode } },
        data: { twoFactorBackupCodes: restantes },
      })
      return count > 0
        ? { valid: true, usedBackupCode: true }
        : { valid: false, usedBackupCode: false }
    }

    return { valid: false, usedBackupCode: false }
  }

  async regenerateBackupCodes(userId: string, password: string) {
    const usuario = await prisma.usuario.findUnique({
      where: { id: userId },
      select: { senha: true, twoFactorEnabled: true },
    })

    if (!usuario) throw new Error('Usuário não encontrado')
    if (!usuario.twoFactorEnabled) throw new Error('2FA não está habilitado')
    if (!usuario.senha) {
      throw new Error('Usuário não possui senha configurada.')
    }

    const senhaValida = await bcrypt.compare(password, usuario.senha)
    if (!senhaValida) throw new Error('Senha incorreta')

    const backupCodes = this.generateBackupCodes(10)
    const hashedBackupCodes = await Promise.all(backupCodes.map((c) => bcrypt.hash(c, 10)))

    await prisma.usuario.update({
      where: { id: userId },
      data: { twoFactorBackupCodes: hashedBackupCodes },
    })

    return {
      success: true,
      backupCodes,
      message: 'Códigos de backup regenerados. Salve-os em um local seguro!',
    }
  }

  async isTwoFactorEnabled(userId: string): Promise<boolean> {
    const usuario = await prisma.usuario.findUnique({
      where: { id: userId },
      select: { twoFactorEnabled: true },
    })
    return usuario?.twoFactorEnabled ?? false
  }

  private generateBackupCodes(count: number): string[] {
    const codes: string[] = []
    for (let i = 0; i < count; i++) {
      const code = randomBytes(4)
        .toString('hex')
        .toUpperCase()
        .match(/.{1,4}/g)
        ?.join('-')
      if (code) codes.push(code)
    }
    return codes
  }

  async getTwoFactorStats() {
    const [total, enabled, disabled] = await Promise.all([
      prisma.usuario.count(),
      prisma.usuario.count({ where: { twoFactorEnabled: true } }),
      prisma.usuario.count({ where: { twoFactorEnabled: false } }),
    ])
    return {
      total,
      enabled,
      disabled,
      enabledPercentage: total > 0 ? ((enabled / total) * 100).toFixed(2) : '0',
    }
  }
}

export const twoFactorService = new TwoFactorService()
