import prisma from '../database/client.js'
import bcrypt from 'bcryptjs'
import { SignJWT, jwtVerify } from 'jose'
import { getJWTSecret, env } from '../config/env.js'
import { parseJwtExpiry } from '../utils/jwt.js'
import { randomUUID, randomBytes } from 'crypto'
import { assinarAvatar } from '../utils/storage.js'
import { hashTokenDeSessao } from '../utils/tokenHash.js'
import { normalizarEmail } from '../utils/email.js'

export class RefreshTokenInvalidoError extends Error {
  constructor() {
    super('Sua sessão expirou. Faça login de novo.')
    this.name = 'RefreshTokenInvalidoError'
  }
}

const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000 // 30 days

export interface ListUsuariosParams {
  page?: number
  limit?: number
  tipo?: string
  ativo?: string | boolean
}

/**
 * A conta existe mas não pode participar — desativada ou excluída.
 *
 * Erro tipado, não frase: quem lê é o controller, para escolher o status. A
 * mensagem é copy e vai mudar.
 */
/**
 * Já existe conta com este e-mail.
 *
 * Tipado porque a tela precisa DISTINGUIR este caso dos outros erros de
 * cadastro: é o único em que existe um próximo passo, e ele não é "tente de
 * novo". Acontece bastante com quem nunca pediu conta — o designer cadastrou
 * o cliente, e meses depois o cliente tenta se cadastrar sozinho.
 *
 * Quem escolhe o status é o `codigo`, não a frase — por isso a frase pode
 * dizer o próximo passo sem virar um 500 calado no dia em que mudar.
 */
export class EmailEmUsoError extends Error {
  readonly codigo = 'EMAIL_EM_USO'
  constructor() {
    super('Este e-mail já está em uso em outra conta. Confira o endereço ou use outro e-mail.')
    this.name = 'EmailEmUsoError'
  }
}

export class ContaIndisponivelError extends Error {
  readonly codigo = 'CONTA_INDISPONIVEL'
  constructor() {
    super('Esta conta não está mais ativa no VIU. Confira o e-mail ou use outro endereço.')
    this.name = 'ContaIndisponivelError'
  }
}

/** Credencial recusada no login — uma mensagem só, sem dizer qual parte. */
export class CredenciaisInvalidasError extends Error {
  readonly codigo = 'CREDENCIAIS_INVALIDAS'
  constructor() {
    super('E-mail ou senha incorretos. Confira e tente de novo.')
    this.name = 'CredenciaisInvalidasError'
  }
}

/**
 * Conta existe mas ainda não tem senha (criada pelo designer no wizard).
 * A mensagem antiga falava em "login social", que não existe no produto —
 * e, pior, o controller não reconhecia a frase e respondia 500 "Erro no
 * login". Quem foi cadastrado por terceiro e tentava entrar levava um erro
 * de servidor sem caminho de saída.
 */
export class ContaSemSenhaError extends Error {
  readonly codigo = 'CONTA_SEM_SENHA'
  constructor() {
    super('Esta conta ainda não tem senha. Use "esqueci minha senha" para definir a sua.')
    this.name = 'ContaSemSenhaError'
  }
}

/*
 * Hash descartável para igualar o tempo do login quando o e-mail não existe
 * ou a conta está inativa: sem ele, a resposta rápida denunciava que aquele
 * e-mail não tem conta (enumeração por timing).
 */
const HASH_DESCARTAVEL = '$2a$10$ZTmhHUUmrqDlyx6a5HdkaOWKMU818QCanpbC8zEso2H3Mh9n6HVha'

/*
 * Desafio de 2FA: prova assinada de que a senha já foi conferida.
 *
 * Antes, POST /auth/2fa/login aceitava só { userId, code } — quem soubesse o
 * id de alguém e um código válido (backup vazado, TOTP observado) entrava
 * sem nunca ter apresentado a senha: o segundo fator virava o único. Agora
 * o login com senha emite este JWT curto (5 min, propósito próprio) e a
 * conclusão exige ele, com o sub amarrado ao usuário.
 */
const DESAFIO_2FA_TTL = '5m'

export async function emitirDesafio2FA(usuarioId: string): Promise<string> {
  const secret = new TextEncoder().encode(getJWTSecret())
  return new SignJWT({ proposito: 'desafio-2fa' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(usuarioId)
    .setExpirationTime(DESAFIO_2FA_TTL)
    .setIssuedAt()
    .sign(secret)
}

export async function verificarDesafio2FA(desafio: string): Promise<string> {
  const secret = new TextEncoder().encode(getJWTSecret())
  try {
    const { payload } = await jwtVerify(desafio, secret)
    if (payload['proposito'] !== 'desafio-2fa' || !payload.sub) {
      throw new Error('propósito inválido')
    }
    return payload.sub
  } catch {
    throw new Error('Desafio de 2FA inválido ou expirado. Faça login novamente.')
  }
}

/**
 * Busca por e-mail tolerando conta antiga gravada com maiúsculas: primeiro a
 * forma canônica (índice único), depois insensitive. Sem o fallback, quem se
 * cadastrou como Maria@Exemplo.com nunca mais entrava digitando minúsculas.
 */
export async function buscarUsuarioPorEmail<T extends Record<string, boolean>>(
  email: string,
  select: T,
) {
  const canonico = normalizarEmail(email)
  const exato = await prisma.usuario.findUnique({ where: { email: canonico }, select })
  if (exato) return exato
  return prisma.usuario.findFirst({
    where: { email: { equals: canonico, mode: 'insensitive' } },
    select,
  })
}

export class UsuarioService {
  private async signToken(usuario: {
    id: string
    email: string
    nome: string
    tipo: string
  }): Promise<{ token: string; expiresAt: Date; refreshToken: string; refreshExpiresAt: Date }> {
    const secret = new TextEncoder().encode(getJWTSecret())
    const jti = randomUUID()
    const expiresAt = parseJwtExpiry(env.JWT_EXPIRES_IN)
    const token = await new SignJWT({
      email: usuario.email,
      nome: usuario.nome,
      tipo: usuario.tipo,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(usuario.id)
      .setExpirationTime(env.JWT_EXPIRES_IN)
      .setIssuedAt()
      .setJti(jti)
      .sign(secret)

    const refreshToken = randomBytes(32).toString('hex')
    const refreshExpiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_MS)
    return { token, expiresAt, refreshToken, refreshExpiresAt }
  }

  /**
   * Busca de pessoas, insensível a caixa E a acento.
   *
   * O `mode: 'insensitive'` do Prisma resolve só a caixa: ele vira `ILIKE`,
   * que no Postgres é insensível a maiúscula e SENSÍVEL a acento. Medido no
   * banco: `nome ILIKE '%joao%'` devolvia zero linhas com "João Santos"
   * cadastrado, enquanto `'%João%'` achava.
   *
   * Num produto brasileiro isso quebra a busca de verdade — metade dos nomes
   * de cliente tem acento e ninguém digita acento num campo de busca. Quem
   * procurava "jose" concluía que a pessoa não estava cadastrada.
   *
   * É `$queryRaw` porque o Prisma não expressa `unaccent()` no query builder.
   * A interpolação é por parâmetro (`${...}` em tagged template vira bind do
   * driver, não concatenação), então o termo digitado não vira SQL. O `%` vai
   * no valor do parâmetro, e não no literal, pelo mesmo motivo.
   */
  async buscarUsuarios(q: string, limit = 5) {
    const termo = q.trim()
    /*
     * `%` e `_` digitados são TEXTO, não curinga.
     *
     * Parâmetro de driver protege contra injeção de SQL, não contra
     * metacaractere de LIKE: eles viajam dentro do valor e o `ILIKE` os
     * interpreta do mesmo jeito. Sem escapar, um `%` sozinho casa com a base
     * inteira, e um e-mail com underscore — `joao_silva@` — casa também com
     * `joaoXsilva@`. A barra invertida vai primeiro, senão ela escaparia o
     * escape que as outras duas acabaram de ganhar.
     */
    const literal = termo.replace(/\\/g, '\\\\').replace(/[%_]/g, '\\$&')
    const padrao = `%${literal}%`
    const take = Math.min(limit, 20)

    return prisma.$queryRaw<
      { id: string; nome: string; email: string; avatar: string | null; tipo: string }[]
    >`
      SELECT id, nome, email, avatar, tipo
        FROM usuarios
       WHERE ativo = true
         AND (
              unaccent(nome)  ILIKE unaccent(${padrao})
           OR unaccent(email) ILIKE unaccent(${padrao})
         )
       ORDER BY nome ASC
       LIMIT ${take}
    `
  }

  async listUsuarios({ page = 1, limit = 10, tipo, ativo }: ListUsuariosParams) {
    const skip = (page - 1) * limit
    let ativoFilter: boolean | undefined
    if (ativo !== undefined && ativo !== null) {
      if (typeof ativo === 'string') {
        ativoFilter = ativo === 'true'
      } else {
        ativoFilter = ativo
      }
    }
    const where: any = {
      ...(tipo && { tipo }),
      ...(ativoFilter !== undefined && { ativo: ativoFilter }),
    }
    const [usuarios, total] = await Promise.all([
      prisma.usuario.findMany({
        where,
        skip,
        take: Number(limit),
        select: {
          id: true,
          email: true,
          nome: true,
          telefone: true,
          avatar: true,
          tipo: true,
          ativo: true,
          criadoEm: true,
          /*
           * O que sobra de uma conta excluída, e é o que o painel mostra: a
           * data do pedido, o tipo, quando entrou, e o volume que ficou para
           * trás. Nada disso é PII — nome, e-mail, telefone e avatar já foram
           * anonimizados, e é por isso que estes campos podem continuar
           * visíveis.
           */
          excluidoEm: true,
          _count: {
            select: {
              projetosDesigner: true,
              projetosCliente: true,
              artes: true,
            },
          },
        },
        orderBy: { criadoEm: 'desc' },
      }),
      prisma.usuario.count({ where }),
    ])
    return { usuarios, total }
  }

  /** A primeira data fica: rever o tour não reescreve quando ele foi visto. */
  async dispensarTour(id: string): Promise<void> {
    await prisma.usuario.updateMany({
      where: { id, tourDispensadoEm: null },
      data: { tourDispensadoEm: new Date() },
    })
  }

  async getUsuarioById(id: string) {
    const usuario = await prisma.usuario.findUnique({
      where: { id },
      select: {
        id: true,
        email: true,
        nome: true,
        telefone: true,
        avatar: true,
        tipo: true,
        ativo: true,
        // Alimenta /auth/me, que o AuthProvider consulta em toda carga de
        // página. Sem este campo o perfil voltava sem ele, `emailVerificado`
        // virava undefined no cliente e o aviso de confirmação sumia da tela
        // — inclusive para quem não tinha confirmado nada.
        emailVerificado: true,
        tourDispensadoEm: true,
        criadoEm: true,
        atualizadoEm: true,
        _count: {
          select: {
            projetosDesigner: true,
            projetosCliente: true,
            artes: true,
            feedbacks: true,
            aprovacoes: true,
            tarefas: true,
          },
        },
      },
    })
    if (!usuario) return usuario
    /**
     * O upload guarda a chave do R2, que não carrega em `<img>`. Assinar só
     * na resposta do upload fazia a foto aparecer e sumir no primeiro reload,
     * porque é daqui que vêm /auth/me e a tela de perfil.
     */
    return { ...usuario, avatar: await assinarAvatar(usuario.avatar) }
  }

  async createUsuario(userData: any) {
    const email = normalizarEmail(userData.email)
    // Insensitive: sem isto, Maria@x e maria@x viravam duas contas.
    const existingUser = await prisma.usuario.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
      select: { id: true },
    })
    if (existingUser) {
      throw new EmailEmUsoError()
    }
    const senhaHash = await bcrypt.hash(userData.senha, 10)
    /*
     * Campos listados, não `{ ...userData }`.
     *
     * O spread mandava para o Prisma tudo que viesse no corpo. Qualquer campo
     * novo no schema de validação que não fosse coluna quebrava o cadastro
     * inteiro — foi o que quase aconteceu quando `aceiteTermos` entrou —, e
     * qualquer campo que POR ACASO fosse coluna entrava sem ninguém decidir:
     * `ativo`, `tipo` privilegiado, `emailVerificado`. A lista explícita é a
     * fronteira entre o que o formulário manda e o que o banco aceita.
     */
    let usuario
    try {
      usuario = await prisma.usuario.create({
      data: {
        email,
        senha: senhaHash,
        nome: userData.nome,
        telefone: userData.telefone,
        tipo: userData.tipo,
      },
      select: {
        id: true,
        email: true,
        nome: true,
        telefone: true,
        avatar: true,
        tipo: true,
        ativo: true,
        criadoEm: true,
      },
      })
    } catch (erro: any) {
      // Corrida entre a checagem acima e o insert: o índice único decide, e
      // quem perde recebe o mesmo EMAIL_EM_USO — não um 500.
      if (erro?.code === 'P2002') throw new EmailEmUsoError()
      throw erro
    }
    return usuario
  }

  /**
   * O designer não cria uma conta — ele APONTA uma pessoa.
   *
   * O wizard chamava "criar usuário" e batia em "Email já está em uso" sempre
   * que a pessoa já tinha conta: porque se cadastrou sozinha, ou porque outro
   * designer já a cadastrara. E não havia saída — `GET /usuarios` é ADMIN-only
   * e a busca do produto varre projetos e artes, não pessoas. O designer então
   * inventava um segundo e-mail, e a mesma pessoa ficava com duas contas e a
   * fila de decisões partida ao meio.
   *
   * Aqui a pergunta passa a ser a certa: "quem é `email`?". Se ninguém, cria.
   *
   * Isto NÃO coloca ninguém num projeto: quem faz isso é `POST /projetos`, que
   * nasce em RASCUNHO e dispara convite — a outra parte aceita antes de o
   * projeto andar. O consentimento continua onde sempre esteve.
   *
   * A resposta diz se a conta já existia, e ela precisa dizer: é o que decide
   * a frase na tela e se o designer pode seguir. Isso revela que aquele e-mail
   * tem conta no VIU — limitado a `CLIENTES_MAX_HORA` por designer, que é o
   * mesmo balde que já segurava a criação.
   */
  async resolverCliente(dados: { email: string; nome: string; telefone?: string }) {
    const existente = await buscarUsuarioPorEmail(dados.email, {
      id: true, nome: true, email: true, ativo: true, excluidoEm: true,
    })

    if (existente) {
      if (!existente.ativo || existente.excluidoEm) {
        throw new ContaIndisponivelError()
      }
      // O nome de quem já tem conta é dela, não do formulário: sobrescrever
      // deixaria um terceiro renomear a conta alheia.
      return { usuario: { id: existente.id, nome: existente.nome, email: existente.email }, jaExistia: true }
    }

    /*
     * Senha temporária gerada AQUI, e não no navegador do designer.
     *
     * Antes o wizard sorteava a senha no cliente — quem cadastra escolhendo a
     * credencial de outra pessoa, ainda que descartável. O caminho de entrada
     * da pessoa é o "esqueci minha senha", como já era; esta senha só existe
     * porque a coluna não aceita nulo na criação.
     */
    const senha = `Viu@${randomBytes(18).toString('base64url')}`
    const criado = await this.createUsuario({
      email: dados.email,
      nome: dados.nome,
      telefone: dados.telefone,
      senha,
      tipo: 'CLIENTE',
    })

    return { usuario: { id: criado.id, nome: criado.nome, email: criado.email }, jaExistia: false }
  }

  async updateUsuario(id: string, updateData: any) {
    const existingUser = await prisma.usuario.findUnique({ where: { id } })
    if (!existingUser) {
      throw new Error('Usuário não encontrado')
    }
    if (updateData.email) {
      updateData = { ...updateData, email: normalizarEmail(updateData.email) }
    }
    if (updateData.email && updateData.email !== normalizarEmail(existingUser.email)) {
      const emailExists = await prisma.usuario.findFirst({
        where: { email: { equals: updateData.email, mode: 'insensitive' }, NOT: { id } },
        select: { id: true },
      })
      if (emailExists) {
        throw new EmailEmUsoError()
      }
    }
    // Whitelist-only — never allow tipo, ativo, twoFactor*, id via this endpoint
    const dataToUpdate: Record<string, any> = {}
    const allowedFields = ['email', 'nome', 'telefone', 'avatar'] as const
    for (const field of allowedFields) {
      if (updateData[field] !== undefined) dataToUpdate[field] = updateData[field]
    }
    if (updateData.senha) {
      dataToUpdate.senha = await bcrypt.hash(updateData.senha, 10)
    }
    const usuario = await prisma.usuario.update({
      where: { id },
      data: dataToUpdate,
      select: {
        id: true,
        email: true,
        nome: true,
        telefone: true,
        avatar: true,
        tipo: true,
        ativo: true,
        atualizadoEm: true,
      },
    })
    return { ...usuario, avatar: await assinarAvatar(usuario.avatar) }
  }

  async deactivateUsuario(id: string) {
    const existingUser = await prisma.usuario.findUnique({ where: { id } })
    if (!existingUser) {
      throw new Error('Usuário não encontrado')
    }

    // LGPD Art. 18 IV: anonimiza PII em vez de deletar fisicamente.
    // Email único: usa deleted+<id>@removed.viu.app para preservar a constraint.
    // Registros financeiros e contratuais permanecem intactos (obrigação fiscal de 5 anos).
    await prisma.$transaction([
      prisma.usuario.update({
        where: { id },
        data: {
          ativo: false,
          // A data do atendimento ao pedido. Sem ela ficava só `ativo: false`,
          // que não distingue conta excluída de conta desativada nem diz
          // quando — e é justamente o que o painel precisa mostrar depois.
          excluidoEm: new Date(),
          nome: 'Usuário Removido',
          email: `deleted+${id}@removed.viu.app`,
          telefone: null,
          avatar: null,
          senha: null,
          emailVerificado: false,
          emailVerificacaoToken: null,
          emailVerificacaoExpiresAt: null,
          passwordResetToken: null,
          passwordResetExpiresAt: null,
          twoFactorEnabled: false,
          twoFactorSecret: null,
          twoFactorBackupCodes: [],
        },
      }),
      // Invalida todas as sessões ativas
      prisma.sessao.updateMany({
        where: { usuarioId: id, ativo: true },
        data: { ativo: false },
      }),
      // Não conserve segredos de recebimento nem tentativas OAuth da conta excluída.
      prisma.mercadoPagoOAuthEstado.deleteMany({ where: { usuarioId: id } }),
      prisma.mercadoPagoVinculo.deleteMany({ where: { usuarioId: id } }),
      // Conversa com o suporte é texto livre: pode ter nome, telefone, o que a
      // pessoa quis contar. Não dá para anonimizar, e nada obriga a guardar.
      prisma.chamado.deleteMany({ where: { usuarioId: id } }),
    ])
  }

  async login(loginData: any) {
    const usuario = await buscarUsuarioPorEmail(loginData.email, {
      id: true,
      email: true,
      senha: true,
      nome: true,
      tipo: true,
      avatar: true,
      ativo: true,
      twoFactorEnabled: true,
      emailVerificado: true,
    })

    if (!usuario || !usuario.ativo) {
      // Mesmo custo de bcrypt do caminho com conta: timing não enumera e-mail.
      await bcrypt.compare(loginData.senha, HASH_DESCARTAVEL)
      throw new CredenciaisInvalidasError()
    }

    if (!usuario.senha) {
      throw new ContaSemSenhaError()
    }

    const senhaValida = await bcrypt.compare(loginData.senha, usuario.senha)
    if (!senhaValida) {
      throw new CredenciaisInvalidasError()
    }

    if (usuario.twoFactorEnabled) {
      return {
        requires2FA: true,
        userId: usuario.id,
        // Prova de que a senha passou; sem ele /auth/2fa/login recusa.
        desafio2FA: await emitirDesafio2FA(usuario.id),
        message: 'Verificação de 2FA necessária',
      }
    }

    const { token, expiresAt, refreshToken, refreshExpiresAt } = await this.signToken(usuario)

    await prisma.sessao.create({
      data: {
        tokenHash: hashTokenDeSessao(token),
        expiresAt,
        usuarioId: usuario.id,
        refreshTokenHash: hashTokenDeSessao(refreshToken),
        refreshExpiresAt,
      },
    })

    // Os prazos saem daqui para que o cookie de sessão expire junto com o
    // token no banco — cookie que sobrevive ao token vira 401 silencioso.
    return {
      token,
      refreshToken,
      expiresAt,
      refreshExpiresAt,
      usuario: {
        id: usuario.id,
        email: usuario.email,
        nome: usuario.nome,
        tipo: usuario.tipo,
        avatar: await assinarAvatar(usuario.avatar),
        emailVerificado: usuario.emailVerificado,
      },
    }
  }

  async refresh(refreshToken: string) {
    const sessao = await prisma.sessao.findFirst({
      where: {
        refreshTokenHash: hashTokenDeSessao(refreshToken),
        ativo: true,
        refreshExpiresAt: { gt: new Date() },
      },
      include: {
        usuario: {
          select: { id: true, email: true, nome: true, tipo: true, avatar: true, ativo: true, emailVerificado: true },
        },
      },
    })

    if (!sessao || !sessao.usuario.ativo) {
      throw new RefreshTokenInvalidoError()
    }

    // Resolver dependências externas antes de invalidar a credencial antiga.
    const avatar = await assinarAvatar(sessao.usuario.avatar)

    const { token, expiresAt, refreshToken: newRefresh, refreshExpiresAt } = await this.signToken(sessao.usuario)

    /*
     * Desativar a antiga e criar a nova são uma coisa só.
     *
     * Fora de transação, uma falha na criação (timeout do pool, colisão de
     * token) deixava a sessão antiga já desativada e nenhuma no lugar: o
     * refresh token que o navegador tem em mãos virava inválido para sempre e
     * a pessoa era obrigada a entrar de novo, sem ter feito nada.
     *
     * Assinar o token antes de abrir a transação é de propósito: é trabalho de
     * CPU e não tem por que segurar a conexão do banco.
     */
    /*
     * Compare-and-set na desativação: duas renovações simultâneas com o mesmo
     * refresh (duas abas) liam a mesma sessão ativa e as duas criavam sessão
     * nova — o token rotacionado continuava rendendo. Agora só quem desativa
     * cria; quem perde recebe o mesmo "inválido" de token já rotacionado, e
     * o controller não apaga cookie nenhum nesse caso.
     */
    await prisma.$transaction(async (tx) => {
      const { count } = await tx.sessao.updateMany({
        where: { id: sessao.id, ativo: true },
        data: { ativo: false },
      })
      if (count === 0) throw new RefreshTokenInvalidoError()
      await tx.sessao.create({
        data: {
          tokenHash: hashTokenDeSessao(token),
          expiresAt,
          usuarioId: sessao.usuarioId,
          refreshTokenHash: hashTokenDeSessao(newRefresh),
          refreshExpiresAt,
        },
      })
    })

    return {
      token,
      refreshToken: newRefresh,
      expiresAt,
      refreshExpiresAt,
      usuario: {
        id: sessao.usuario.id,
        email: sessao.usuario.email,
        nome: sessao.usuario.nome,
        tipo: sessao.usuario.tipo,
        avatar,
        emailVerificado: sessao.usuario.emailVerificado,
      },
    }
  }

  async logout(token: string, refreshToken?: string | null) {
    /*
     * Revoga pelos dois tokens. Só pelo de acesso, o logout de quem já tinha
     * o cookie de acesso vencido (o navegador nem o envia) deixava a sessão
     * viva no servidor — o refresh continuava renovando depois do "sair".
     */
    const hashes = [hashTokenDeSessao(token)]
    await prisma.sessao.updateMany({
      where: {
        OR: [
          { tokenHash: { in: hashes } },
          ...(refreshToken ? [{ refreshTokenHash: hashTokenDeSessao(refreshToken) }] : []),
        ],
      },
      data: { ativo: false },
    })
  }

  async completeTwoFactorLogin(userId: string) {
    return this.abrirSessao(userId)
  }

  /**
   * Abre sessão para quem JÁ provou ser dono da conta por outro caminho — o
   * segundo fator, ou o código enviado ao e-mail. Não confere credencial
   * nenhuma: quem chama é responsável por ter conferido.
   */
  async abrirSessao(userId: string) {
    const usuario = await prisma.usuario.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        nome: true,
        tipo: true,
        avatar: true,
        ativo: true,
        emailVerificado: true,
      },
    })

    if (!usuario || !usuario.ativo) {
      throw new Error('Usuário não encontrado ou inativo')
    }

    const { token, expiresAt, refreshToken, refreshExpiresAt } = await this.signToken(usuario)

    await prisma.sessao.create({
      data: {
        tokenHash: hashTokenDeSessao(token),
        expiresAt,
        usuarioId: usuario.id,
        refreshTokenHash: hashTokenDeSessao(refreshToken),
        refreshExpiresAt,
      },
    })

    return {
      token,
      refreshToken,
      expiresAt,
      refreshExpiresAt,
      usuario: {
        id: usuario.id,
        email: usuario.email,
        nome: usuario.nome,
        tipo: usuario.tipo,
        avatar: await assinarAvatar(usuario.avatar),
        emailVerificado: usuario.emailVerificado,
      },
    }
  }

  async statsOverview() {
    const [total, designers, clientes, admins, ativos] = await Promise.all([
      prisma.usuario.count(),
      prisma.usuario.count({ where: { tipo: 'DESIGNER' } }),
      prisma.usuario.count({ where: { tipo: 'CLIENTE' } }),
      prisma.usuario.count({ where: { tipo: 'ADMIN' } }),
      prisma.usuario.count({ where: { ativo: true } }),
    ])
    return {
      total,
      porTipo: { designers, clientes, admins },
      ativos,
      inativos: total - ativos,
      percentualAtivos: total > 0 ? Math.round((ativos / total) * 100) : 0,
    }
  }
}
