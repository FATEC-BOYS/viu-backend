/**
 * Controller de Autenticação de Dois Fatores (2FA)
 */

import { FastifyRequest, FastifyReply } from 'fastify'
import { twoFactorService } from '../services/twoFactorService.js'
import { auditLogService } from '../services/auditLogService.js'
import { erroInterno } from '../utils/erroInterno.js'
import { verificarDesafio2FA } from '../services/usuarioService.js'

/**
 * POST /2fa/setup
 * Gera um novo secret 2FA e QR code para o usuário
 */
export async function setupTwoFactor(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  try {
    const usuario = (request as any).usuario

    if (!usuario?.id) {
      reply.status(401).send({
        message: 'Faça login para continuar.',
        success: false,
      })
      return
    }

    const result = await twoFactorService.generateTwoFactorSecret(usuario.id)

    // Log da ação
    await auditLogService.logSuccess('ENABLE_2FA', 'Usuario', {
      usuarioId: usuario.id,
      ipAddress: request.ip,
      userAgent: request.headers['user-agent'],
      details: { step: 'setup_initiated' },
    })

    reply.status(200).send({
      message: 'Escaneie o código com seu aplicativo autenticador e salve os códigos de reserva.',
      data: {
        qrCode: result.qrCode,
        manualEntryKey: result.manualEntryKey,
        backupCodes: result.backupCodes, // shown once; server stores them hashed
      },
      // secret não é retornado — armazenado apenas no servidor
      success: true,
    })
  } catch (error: any) {
    await auditLogService.logFailure('ENABLE_2FA', 'Usuario', error.message, {
      usuarioId: (request as any).usuario?.id,
      ipAddress: request.ip,
    })

    erroInterno(request, reply, error, 'Erro ao configurar 2FA')
  }
}

/**
 * POST /2fa/enable
 * Verifica o código e habilita 2FA
 */
export async function enableTwoFactor(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  try {
    const usuario = (request as any).usuario
    const { code } = request.body as { code: string }

    if (!usuario?.id) {
      reply.status(401).send({
        message: 'Faça login para continuar.',
        success: false,
      })
      return
    }

    if (!code) {
      reply.status(400).send({
        message: 'Informe o código do aplicativo autenticador.',
        success: false,
      })
      return
    }

    // Secret comes from server storage — client cannot control it
    const result = await twoFactorService.enableTwoFactor(usuario.id, code)

    await auditLogService.logSuccess('ENABLE_2FA', 'Usuario', {
      usuarioId: usuario.id,
      resourceId: usuario.id,
      ipAddress: request.ip,
      userAgent: request.headers['user-agent'],
    })

    reply.status(200).send({
      message: result.message,
      success: true,
    })
  } catch (error: any) {
    await auditLogService.logFailure('ENABLE_2FA', 'Usuario', error.message, {
      usuarioId: (request as any).usuario?.id,
      ipAddress: request.ip,
    })

    reply.status(400).send({
      message: error.message,
      success: false,
    })
  }
}

/**
 * POST /2fa/disable
 * Desabilita 2FA
 */
export async function disableTwoFactor(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  try {
    const usuario = (request as any).usuario
    const { password } = request.body as { password: string }

    if (!usuario?.id) {
      reply.status(401).send({
        message: 'Faça login para continuar.',
        success: false,
      })
      return
    }

    if (!password) {
      reply.status(400).send({
        message: 'Informe sua senha para desligar a verificação em duas etapas.',
        success: false,
      })
      return
    }

    const result = await twoFactorService.disableTwoFactor(usuario.id, password)

    await auditLogService.logSuccess('DISABLE_2FA', 'Usuario', {
      usuarioId: usuario.id,
      resourceId: usuario.id,
      ipAddress: request.ip,
      userAgent: request.headers['user-agent'],
    })

    reply.status(200).send({
      message: result.message,
      success: true,
    })
  } catch (error: any) {
    await auditLogService.logFailure('DISABLE_2FA', 'Usuario', error.message, {
      usuarioId: (request as any).usuario?.id,
      ipAddress: request.ip,
    })

    reply.status(400).send({
      message: error.message,
      success: false,
    })
  }
}

/**
 * POST /2fa/verify
 * Verifica um código 2FA (usado durante login)
 */
export async function verifyTwoFactorCode(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  try {
    const { desafio2FA, code } = request.body as { desafio2FA: string; code: string }

    if (!desafio2FA || !code) {
      reply.status(400).send({
        message: 'Faça login de novo e informe o código de verificação.',
        success: false,
      })
      return
    }

    // Usuário sai do desafio assinado (senha já conferida), nunca do corpo;
    // e conferir aqui não consome código de backup — quem consome é
    // POST /auth/2fa/login, uma vez só.
    const userId = await verificarDesafio2FA(desafio2FA)
    const result = await twoFactorService.verifyTwoFactorCode(userId, code, {
      consumirBackup: false,
    })

    if (result.valid) {
      reply.status(200).send({
        message: 'Código 2FA verificado com sucesso',
        data: {
          valid: true,
          usedBackupCode: result.usedBackupCode,
        },
        success: true,
      })
    } else {
      reply.status(400).send({
        message: 'Código 2FA inválido',
        data: { valid: false },
        success: false,
      })
    }
  } catch (error: any) {
    erroInterno(request, reply, error, 'Erro ao verificar código 2FA')
  }
}

/**
 * POST /2fa/regenerate-backup-codes
 * Regenera códigos de backup
 */
export async function regenerateBackupCodes(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  try {
    const usuario = (request as any).usuario
    const { password } = request.body as { password: string }

    if (!usuario?.id) {
      reply.status(401).send({
        message: 'Faça login para continuar.',
        success: false,
      })
      return
    }

    if (!password) {
      reply.status(400).send({
        message: 'Senha é obrigatória',
        success: false,
      })
      return
    }

    const result = await twoFactorService.regenerateBackupCodes(
      usuario.id,
      password,
    )

    await auditLogService.logSuccess('ENABLE_2FA', 'Usuario', {
      usuarioId: usuario.id,
      ipAddress: request.ip,
      userAgent: request.headers['user-agent'],
      details: { action: 'regenerate_backup_codes' },
    })

    reply.status(200).send({
      message: result.message,
      data: {
        backupCodes: result.backupCodes,
      },
      success: true,
    })
  } catch (error: any) {
    reply.status(400).send({
      message: error.message,
      success: false,
    })
  }
}

/**
 * GET /2fa/status
 * Verifica se o usuário tem 2FA habilitado
 */
export async function getTwoFactorStatus(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  try {
    const usuario = (request as any).usuario

    if (!usuario?.id) {
      reply.status(401).send({
        message: 'Faça login para continuar.',
        success: false,
      })
      return
    }

    const enabled = await twoFactorService.isTwoFactorEnabled(usuario.id)

    reply.status(200).send({
      data: {
        enabled,
        userId: usuario.id,
      },
      success: true,
    })
  } catch (error: any) {
    erroInterno(request, reply, error, 'Erro ao verificar status do 2FA')
  }
}

/**
 * GET /2fa/stats
 * Estatísticas de uso de 2FA (apenas admins)
 */
export async function getTwoFactorStats(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  try {
    const stats = await twoFactorService.getTwoFactorStats()

    reply.status(200).send({
      data: stats,
      success: true,
    })
  } catch (error: any) {
    erroInterno(request, reply, error, 'Erro ao obter estatísticas de 2FA')
  }
}
