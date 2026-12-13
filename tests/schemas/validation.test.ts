import { describe, it, expect } from 'vitest'
import {
  CreateUsuarioRequestSchema,
  UpdateUsuarioRequestSchema,
  LoginRequestSchema,
  CreateProjetoRequestSchema,
  UpdateProjetoRequestSchema,
  CreateArteRequestSchema,
  CreateFeedbackRequestSchema,
  CreateAprovacaoRequestSchema,
  PaginationSchema,
  IdParamSchema,
  PrimeiraEntregaRequestSchema,
} from '../../src/schemas/validation.js'

describe('CreateUsuarioRequestSchema', () => {
  it('deve validar dados corretos', () => {
    const data = {
      email: 'test@example.com',
      // a política exige 12+ com maiúscula, minúscula, número e símbolo
      senha: 'Viu#Teste2026x',
      nome: 'Test User',
      tipo: 'DESIGNER' as const,
    }
    const result = CreateUsuarioRequestSchema.safeParse(data)
    expect(result.success).toBe(true)
  })

  it('deve rejeitar email inválido', () => {
    const data = { email: 'invalid', senha: '123456', nome: 'Test', tipo: 'DESIGNER' }
    const result = CreateUsuarioRequestSchema.safeParse(data)
    expect(result.success).toBe(false)
  })

  it('deve rejeitar senha curta', () => {
    const data = { email: 'a@b.com', senha: '12', nome: 'Test', tipo: 'DESIGNER' }
    const result = CreateUsuarioRequestSchema.safeParse(data)
    expect(result.success).toBe(false)
  })

  it('deve rejeitar nome curto', () => {
    const data = { email: 'a@b.com', senha: '123456', nome: 'T', tipo: 'DESIGNER' }
    const result = CreateUsuarioRequestSchema.safeParse(data)
    expect(result.success).toBe(false)
  })

  it('deve rejeitar tipo inválido', () => {
    const data = { email: 'a@b.com', senha: '123456', nome: 'Test', tipo: 'ADMIN' }
    const result = CreateUsuarioRequestSchema.safeParse(data)
    expect(result.success).toBe(false)
  })

  it('deve aceitar campo telefone opcional', () => {
    const data = {
      email: 'test@example.com', senha: 'Viu#Teste2026x', nome: 'Test',
      tipo: 'CLIENTE' as const, telefone: '11999999999',
    }
    const result = CreateUsuarioRequestSchema.safeParse(data)
    expect(result.success).toBe(true)
  })
})

describe('UpdateUsuarioRequestSchema', () => {
  it('deve validar atualização parcial', () => {
    const result = UpdateUsuarioRequestSchema.safeParse({ nome: 'Novo Nome' })
    expect(result.success).toBe(true)
  })

  it('deve rejeitar objeto vazio', () => {
    const result = UpdateUsuarioRequestSchema.safeParse({})
    expect(result.success).toBe(false)
  })
})

describe('LoginRequestSchema', () => {
  it('deve validar login correto', () => {
    const result = LoginRequestSchema.safeParse({ email: 'a@b.com', senha: '123' })
    expect(result.success).toBe(true)
  })

  it('deve rejeitar sem senha', () => {
    const result = LoginRequestSchema.safeParse({ email: 'a@b.com', senha: '' })
    expect(result.success).toBe(false)
  })
})

describe('CreateProjetoRequestSchema', () => {
  it('deve validar projeto com campos obrigatórios', () => {
    const data = {
      nome: 'Projeto X',
      clienteId: 'clxxxxxxxxxxxxxxxxxxxxxxxxx',
    }
    const result = CreateProjetoRequestSchema.safeParse(data)
    expect(result.success).toBe(true)
  })

  it('deve rejeitar nome curto', () => {
    const data = { nome: 'P', clienteId: 'clxxxxxxxxxxxxxxxxxxxxxxxxx' }
    const result = CreateProjetoRequestSchema.safeParse(data)
    expect(result.success).toBe(false)
  })

  // cenário 1: usuário cria projeto sem equipe
  it('deve aceitar projeto sem equipeId', () => {
    const result = CreateProjetoRequestSchema.safeParse({
      nome: 'Projeto Sem Equipe',
      clienteId: 'clxxxxxxxxxxxxxxxxxxxxxxxxx',
    })
    expect(result.success).toBe(true)
    if (result.success) expect(result.data.equipeId).toBeUndefined()
  })

  // cenário 2: usuário cria projeto com equipe — equipeId é aceito pelo schema
  it('deve aceitar equipeId válido (CUID)', () => {
    const result = CreateProjetoRequestSchema.safeParse({
      nome: 'Projeto Com Equipe',
      clienteId: 'clxxxxxxxxxxxxxxxxxxxxxxxxx',
      equipeId: 'clyyyyyyyyyyyyyyyyyyyyyyy',
    })
    expect(result.success).toBe(true)
    if (result.success) expect(result.data.equipeId).toBe('clyyyyyyyyyyyyyyyyyyyyyyy')
  })

  it('deve rejeitar equipeId com formato inválido', () => {
    const result = CreateProjetoRequestSchema.safeParse({
      nome: 'Projeto',
      clienteId: 'clxxxxxxxxxxxxxxxxxxxxxxxxx',
      equipeId: 'not-a-cuid',
    })
    expect(result.success).toBe(false)
  })
})

describe('UpdateProjetoRequestSchema', () => {
  it('deve rejeitar objeto vazio', () => {
    const result = UpdateProjetoRequestSchema.safeParse({})
    expect(result.success).toBe(false)
  })

  it('deve aceitar status válido', () => {
    const result = UpdateProjetoRequestSchema.safeParse({ status: 'CONCLUIDO' })
    expect(result.success).toBe(true)
  })

  it('deve aceitar equipeId nulo para desvincular equipe', () => {
    const result = UpdateProjetoRequestSchema.safeParse({ equipeId: null })
    expect(result.success).toBe(true)
    if (result.success) expect(result.data.equipeId).toBeNull()
  })

  it('deve aceitar equipeId válido para vincular equipe', () => {
    const result = UpdateProjetoRequestSchema.safeParse({ equipeId: 'clyyyyyyyyyyyyyyyyyyyyyyy' })
    expect(result.success).toBe(true)
  })

  it('deve rejeitar equipeId com formato inválido', () => {
    const result = UpdateProjetoRequestSchema.safeParse({ equipeId: 'nao-e-cuid' })
    expect(result.success).toBe(false)
  })
})

describe('CreateArteRequestSchema', () => {
  it('deve validar arte com campos obrigatórios', () => {
    const data = {
      nome: 'Logo v1',
      tipo: 'IMAGEM' as const,
      projetoId: 'clxxxxxxxxxxxxxxxxxxxxxxxxx',
    }
    const result = CreateArteRequestSchema.safeParse(data)
    expect(result.success).toBe(true)
  })

  it('deve rejeitar tipo inválido', () => {
    const data = { nome: 'Logo', tipo: 'INVALIDO', projetoId: 'clxxx' }
    const result = CreateArteRequestSchema.safeParse(data)
    expect(result.success).toBe(false)
  })
})

describe('CreateFeedbackRequestSchema', () => {
  it('deve validar feedback de texto', () => {
    const data = {
      conteudo: 'Bom trabalho',
      arteId: 'clxxxxxxxxxxxxxxxxxxxxxxxxx',
    }
    const result = CreateFeedbackRequestSchema.safeParse(data)
    expect(result.success).toBe(true)
  })

  it('deve aceitar coordenadas posicionais', () => {
    const data = {
      conteudo: 'Ajustar aqui',
      tipo: 'POSICIONAL' as const,
      arteId: 'clxxxxxxxxxxxxxxxxxxxxxxxxx',
      posicaoX: 100.5,
      posicaoY: 200.3,
    }
    const result = CreateFeedbackRequestSchema.safeParse(data)
    expect(result.success).toBe(true)
  })
})

describe('CreateAprovacaoRequestSchema', () => {
  it('deve validar aprovação', () => {
    const data = {
      arteId: 'clxxxxxxxxxxxxxxxxxxxxxxxxx',
      status: 'APROVADO' as const,
    }
    const result = CreateAprovacaoRequestSchema.safeParse(data)
    expect(result.success).toBe(true)
  })

  it('deve aplicar status default PENDENTE', () => {
    const data = { arteId: 'clxxxxxxxxxxxxxxxxxxxxxxxxx' }
    const result = CreateAprovacaoRequestSchema.safeParse(data)
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.status).toBe('PENDENTE')
    }
  })
})

describe('PaginationSchema', () => {
  it('deve aplicar defaults', () => {
    const result = PaginationSchema.safeParse({})
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.page).toBe(1)
      expect(result.data.limit).toBe(10)
    }
  })

  it('deve rejeitar limit acima de 100', () => {
    const result = PaginationSchema.safeParse({ page: 1, limit: 200 })
    expect(result.success).toBe(false)
  })
})

describe('IdParamSchema', () => {
  it('deve validar CUID', () => {
    const result = IdParamSchema.safeParse({ id: 'clxxxxxxxxxxxxxxxxxxxxxxxxx' })
    expect(result.success).toBe(true)
  })

  it('deve rejeitar string vazia', () => {
    const result = IdParamSchema.safeParse({ id: '' })
    expect(result.success).toBe(false)
  })
})

/*
 * O `errors[]` de toda resposta 400 é copy da interface. Sem o errorMap em
 * pt-BR, campo ausente e enum sem mensagem própria vazavam o inglês do Zod
 * ("Required", "Invalid enum value...").
 */
describe('mensagens de validação em pt-BR', () => {
  it('campo ausente não vaza "Required"', () => {
    const result = CreateArteRequestSchema.safeParse({})
    expect(result.success).toBe(false)
    if (!result.success) {
      const mensagens = result.error.issues.map((i) => i.message).join(' ')
      expect(mensagens).not.toMatch(/Required|Invalid/)
      expect(mensagens).toMatch(/obrigatório/)
    }
  })

  it('enum inválido não lista os valores internos', () => {
    const result = CreateArteRequestSchema.safeParse({
      nome: 'Logo',
      tipo: 'PLANILHA',
      projetoId: 'clxxxxxxxxxxxxxxxxxxxxxxxxx',
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues.map((i) => i.message)).toContain(
        'Escolha uma das opções disponíveis.',
      )
    }
  })

  it('mensagem própria do schema continua vencendo o errorMap', () => {
    const result = CreateUsuarioRequestSchema.safeParse({
      email: 'a@b.com',
      senha: 'curta',
      nome: 'Maria',
      tipo: 'DESIGNER',
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues.map((i) => i.message)).toContain(
        'Senha deve ter pelo menos 12 caracteres',
      )
    }
  })
})

describe('PrimeiraEntregaRequestSchema', () => {
  it('aceita o contrato e canoniza o e-mail do cliente', () => {
    const result = PrimeiraEntregaRequestSchema.safeParse({
      projeto: { nome: 'Logo' },
      cliente: { nome: 'Maria Souza', email: ' Maria@Exemplo.com ' },
    })
    expect(result.success).toBe(true)
    if (result.success) expect(result.data.cliente.email).toBe('maria@exemplo.com')
  })

  it('descricao ausente ou nula é aceita (campo vazio da interface)', () => {
    for (const descricao of [undefined, null]) {
      const result = PrimeiraEntregaRequestSchema.safeParse({
        projeto: { nome: 'Logo', descricao },
        cliente: { nome: 'Maria Souza', email: 'maria@exemplo.com' },
      })
      expect(result.success).toBe(true)
    }
  })
})
