/**
 * Schemas de validação usando Zod para o backend
 */

import { z } from 'zod';
import {
  cepValido,
  cnpjValido,
  cpfValido,
  soDigitos,
  UNIDADES_FEDERATIVAS,
} from '../utils/documentos.js';

/*
 * Mensagem padrão do Zod é inglês cru ("Required", "String must contain at
 * least 2 character(s)", "Invalid enum value. Expected 'IMAGEM' | ...") e ela
 * viaja no `errors[]` de toda resposta 400 — ou seja, é copy da interface,
 * só que escrita pela biblioteca. Campo com mensagem própria nos schemas
 * abaixo continua mandando (mensagem explícita vence o errorMap); este mapa
 * cobre o resto: campo ausente, tipo errado, teto sem mensagem, enum sem
 * errorMap. Sem ele, cada schema novo nasce vazando inglês até alguém lembrar.
 */
z.setErrorMap((issue, ctx) => {
  switch (issue.code) {
    case z.ZodIssueCode.invalid_type:
      if (issue.received === 'undefined') return { message: 'Este campo é obrigatório.' };
      return { message: 'Confira este campo: o valor enviado não serve aqui.' };
    case z.ZodIssueCode.invalid_string:
      if (issue.validation === 'email') return { message: 'E-mail inválido. Confira o endereço digitado.' };
      if (issue.validation === 'datetime') return { message: 'Data inválida. Confira a data informada.' };
      if (issue.validation === 'cuid' || issue.validation === 'uuid') {
        return { message: 'Endereço inválido. Confira o link e tente de novo.' };
      }
      return { message: 'Confira o formato deste campo.' };
    case z.ZodIssueCode.too_small:
      if (issue.type === 'string') {
        return { message: `Precisa ter pelo menos ${issue.minimum} caracteres.` };
      }
      if (issue.type === 'array') {
        return { message: `Selecione pelo menos ${issue.minimum} ${issue.minimum === 1 ? 'item' : 'itens'}.` };
      }
      return { message: `Precisa ser pelo menos ${issue.minimum}.` };
    case z.ZodIssueCode.too_big:
      if (issue.type === 'string') {
        return { message: `Precisa ter no máximo ${issue.maximum} caracteres.` };
      }
      if (issue.type === 'array') {
        return { message: `Selecione no máximo ${issue.maximum} itens.` };
      }
      return { message: `Precisa ser no máximo ${issue.maximum}.` };
    case z.ZodIssueCode.invalid_enum_value:
      return { message: 'Escolha uma das opções disponíveis.' };
    case z.ZodIssueCode.unrecognized_keys:
      return { message: 'Confira os dados enviados: há campos que não são aceitos aqui.' };
    case z.ZodIssueCode.invalid_date:
      return { message: 'Data inválida. Confira a data informada.' };
    default:
      // `custom` sem mensagem e o resto: a frase genérica acionável em vez do
      // inglês da biblioteca. Quem escreveu refine com mensagem própria não
      // passa por aqui — a dela vence.
      return { message: ctx.defaultError === 'Invalid input' ? 'Confira este campo.' : ctx.defaultError };
  }
});

// ===== VALIDAÇÃO DE SENHA FORTE =====

// Lista de senhas comuns que devem ser bloqueadas
const commonPasswords = [
  '123456', 'password', '12345678', 'qwerty', '123456789', '12345',
  '1234', '111111', '1234567', 'dragon', '123123', 'baseball',
  'iloveyou', 'trustno1', '1234567890', 'sunshine', 'master',
  'welcome', 'shadow', 'ashley', 'football', 'jesus', 'michael',
  'ninja', 'mustang', 'password1', 'Password1', 'senha123', 'senha',
];

const strongPasswordSchema = z
  .string()
  .min(12, 'Senha deve ter pelo menos 12 caracteres')
  .max(128, 'Senha deve ter no máximo 128 caracteres')
  .refine((senha) => /[a-z]/.test(senha), {
    message: 'Senha deve conter pelo menos uma letra minúscula',
  })
  .refine((senha) => /[A-Z]/.test(senha), {
    message: 'Senha deve conter pelo menos uma letra maiúscula',
  })
  .refine((senha) => /[0-9]/.test(senha), {
    message: 'Senha deve conter pelo menos um número',
  })
  .refine((senha) => /[^a-zA-Z0-9]/.test(senha), {
    message: 'Senha deve conter pelo menos um caractere especial (!@#$%^&*)',
  })
  .refine((senha) => !commonPasswords.includes(senha.toLowerCase()), {
    message: 'Esta senha é muito comum e insegura. Escolha uma senha mais forte.',
  })
  .refine((senha) => !/(.)\1{2,}/.test(senha), {
    message: 'Senha não deve conter mais de 2 caracteres repetidos consecutivos',
  });

// ===== SCHEMAS DE USUÁRIO =====

/**
 * O designer apontando quem é o cliente do projeto.
 *
 * Sem `senha` — o backend gera a temporária quando precisa criar a conta, e
 * quem cadastra não escolhe credencial de outra pessoa. Sem `tipo` — a rota
 * só resolve cliente, então deixar o campo aberto seria oferecer uma escolha
 * que não existe.
 */
export const ResolverClienteRequestSchema = z.object({
  email: z.string().trim().toLowerCase().email('E-mail inválido'),
  nome: z.string().min(2, 'Nome deve ter pelo menos 2 caracteres'),
  telefone: z.string().optional(),
});

export const CreateUsuarioRequestSchema = z.object({
  email: z.string().trim().toLowerCase().email('E-mail inválido'),
  senha: strongPasswordSchema,
  nome: z.string().min(2, 'Nome deve ter pelo menos 2 caracteres'),
  telefone: z.string().optional(),
  tipo: z.enum(['DESIGNER', 'CLIENTE'], {
    required_error: 'Escolha se a conta é de designer ou de cliente.'
  }),
  /*
   * O aceite dos termos da plataforma. Opcional AQUI e obrigatório na porta
   * pública, por `exigirAceiteDosTermos`.
   *
   * O motivo de não ser obrigatório no schema: ele também valida `POST
   * /usuarios`, que é o designer cadastrando o cliente dele pelo wizard. O
   * cliente não está na frente da tela para aceitar nada, e exigir aqui
   * faria o designer aceitar os termos EM NOME DE OUTRA PESSOA — que é pior
   * do que não ter aceite, porque pareceria um.
   */
  aceiteTermos: z.boolean().optional(),
});

export const UpdateUsuarioRequestSchema = z.object({
  email: z.string().trim().toLowerCase().email('E-mail inválido').optional(),
  nome: z.string().min(2, 'Nome deve ter pelo menos 2 caracteres').optional(),
  telefone: z.string().optional(),
  avatar: z.string().optional(),
  // "ativo" e "tipo" são campos administrativos — use endpoints dedicados
}).refine(data => Object.keys(data).length > 0, {
  message: 'Pelo menos um campo deve ser fornecido para atualização'
});

export const LoginRequestSchema = z.object({
  email: z.string().trim().toLowerCase().email('E-mail inválido'),
  senha: z.string().min(1, 'Senha é obrigatória'),
});

export const ForgotPasswordRequestSchema = z.object({
  email: z.string().trim().toLowerCase().email('E-mail inválido'),
});

export const ResetPasswordRequestSchema = z.object({
  token: z.string().min(64, 'Este link não vale mais. Peça um novo para continuar.').max(64, 'Este link não vale mais. Peça um novo para continuar.'),
  password: strongPasswordSchema,
});

export const ResendVerificationSchema = z.object({
  email: z.string().trim().toLowerCase().email('E-mail inválido'),
});

export const RefreshTokenSchema = z.object({
  refreshToken: z.string().min(1, 'Sua sessão expirou. Faça login de novo.'),
});

export const TwoFactorLoginSchema = z.object({
  // O desafio assinado emitido pelo login com senha é a credencial; userId
  // sozinho não prova nada e não é mais aceito como substituto.
  desafio2FA: z.string().min(1, 'Faça login de novo para continuar a verificação.'),
  userId: z.string().min(1).optional(),
  code: z.string().trim().min(6).max(10),
});

/** Só os dígitos importam: colar "123 456" do e-mail precisa funcionar. */
export const EntrarComCodigoSchema = z.object({
  codigo: z
    .string()
    .transform((v) => v.replace(/\D/g, ''))
    .pipe(z.string().length(6, 'O código tem 6 números.')),
});

// ===== SCHEMAS DE PROJETO =====

// Aceita tanto data pura vinda de <input type="date"> ("2026-08-20") quanto ISO
// completo. O .datetime() do zod rejeitava a primeira, que é o que a UI envia.
const dataFlexivel = z
  .string()
  .refine((v) => !Number.isNaN(Date.parse(v)), 'Data de prazo inválida')
  // o Prisma exige ISO-8601 completo, então normaliza aqui — o middleware
  // sobrescreve o body com a saída do parse
  .transform((v) => new Date(v))

export const CreateProjetoRequestSchema = z.object({
  nome: z.string().min(2, 'Nome do projeto deve ter pelo menos 2 caracteres'),
  // colunas nullable no schema Prisma — a UI envia null quando o campo fica vazio
  descricao: z.string().nullable().optional(),
  clienteId: z.string().cuid('Cliente inválido. Selecione o cliente de novo.'),
  designerId: z.string().cuid('Designer inválido. Selecione o designer de novo.').optional(),
  // 0 é válido: projeto sem orçamento definido ainda
  orcamento: z.number().int().nonnegative('Orçamento não pode ser negativo').optional(),
  prazo: dataFlexivel.nullable().optional(),
  // status omitted — always starts as EM_ANDAMENTO; callers cannot pre-set it
  // equipeId is organizational only and does not grant project access
  equipeId: z.string().cuid('Equipe inválida. Selecione a equipe de novo.').optional(),
});

/*
 * Primeira entrega (onboarding): cliente + projeto numa chamada só.
 *
 * As regras de cada campo são as MESMAS dos endpoints que ela substitui —
 * nome do projeto como em `CreateProjetoRequestSchema`, nome e e-mail do
 * cliente como em `ResolverClienteRequestSchema` (e-mail canônico: trim +
 * minúsculas). Divergir aqui faria o onboarding aceitar o que o wizard
 * recusa, ou o contrário, para a mesma pessoa.
 *
 * `descricao` aceita `null` além de ausente porque é assim que a interface
 * manda campo vazio (ver o comentário em `CreateProjetoRequestSchema`).
 */
export const PrimeiraEntregaRequestSchema = z.object({
  projeto: z.object({
    nome: z.string().min(2, 'Nome do projeto deve ter pelo menos 2 caracteres'),
    descricao: z.string().nullable().optional(),
  }),
  cliente: z.object({
    nome: z.string().min(2, 'Nome deve ter pelo menos 2 caracteres'),
    email: z.string().trim().toLowerCase().email('E-mail inválido'),
  }),
});

export type PrimeiraEntregaRequest = z.infer<typeof PrimeiraEntregaRequestSchema>;

export const UpdateProjetoRequestSchema = z.object({
  nome: z.string().min(2, 'Nome do projeto deve ter pelo menos 2 caracteres').optional(),
  descricao: z.string().nullable().optional(),
  status: z.enum(['EM_ANDAMENTO', 'CONCLUIDO', 'PAUSADO', 'CANCELADO']).optional(),
  orcamento: z.number().int().nonnegative('Orçamento não pode ser negativo').optional(),
  prazo: dataFlexivel.nullable().optional(),
  // equipeId is organizational only and does not grant project access; null removes the link
  equipeId: z.string().cuid('Equipe inválida. Selecione a equipe de novo.').nullable().optional(),
}).refine(data => Object.keys(data).length > 0, {
  message: 'Pelo menos um campo deve ser fornecido para atualização'
});

// ===== SCHEMAS DE ARTE =====

export const CreateArteRequestSchema = z.object({
  nome: z.string().min(1, 'Nome da arte é obrigatório'),
  descricao: z.string().optional(),
  tipo: z.enum(['IMAGEM', 'VIDEO', 'DOCUMENTO', 'AUDIO']),
  projetoId: z.string().cuid('Projeto inválido. Selecione o projeto de novo.'),
});

// ===== SCHEMAS DE FEEDBACK =====

export const CreateFeedbackRequestSchema = z.object({
  conteudo: z.string().min(1, 'Conteúdo do feedback é obrigatório'),
  tipo: z.enum(['TEXTO', 'AUDIO', 'POSICIONAL']).default('TEXTO'),
  arteId: z.string().cuid('Arte inválida. Abra a arte de novo.'),
  posicaoX: z.number().optional(),
  posicaoY: z.number().optional(),
  parentId: z.string().cuid('Comentário inválido. Reabra a conversa e tente de novo.').optional(),
});

// ===== SCHEMAS DE TAREFA =====

export const CreateTarefaRequestSchema = z.object({
  titulo: z.string().min(1, 'Título da tarefa é obrigatório'),
  descricao: z.string().optional(),
  status: z.enum(['PENDENTE', 'EM_ANDAMENTO', 'CONCLUIDA', 'CANCELADA']).default('PENDENTE'),
  prioridade: z.enum(['BAIXA', 'MEDIA', 'ALTA', 'URGENTE']).default('MEDIA'),
  projetoId: z.string().cuid('Projeto inválido. Selecione o projeto de novo.'),
  responsavelId: z.string().cuid('Responsável inválido. Selecione o responsável de novo.').optional(),
  prazo: z.string().datetime('Data de prazo inválida').optional(),
});

/*
 * `trim` antes do mínimo: dez espaços não são um pedido de ajuda. `tela` só
 * aceita caminho interno e sem query — é contexto para quem atende, e a query
 * pode carregar token de convite ou de verificação.
 */
const mensagemDeChamado = z.string().trim()
  .min(2, 'Escreva a sua mensagem.')
  .max(4000, 'A mensagem passou de 4.000 caracteres. Resuma um pouco e tente de novo.')

export const AbrirChamadoRequestSchema = z.object({
  assunto: z.string().trim()
    .min(3, 'Diga em poucas palavras qual é o assunto.')
    .max(120, 'O assunto passou de 120 caracteres. Deixe os detalhes para a mensagem.'),
  mensagem: mensagemDeChamado,
  tela: z.string().max(200).regex(/^\/[^?#\s]*$/, 'Tela inválida. Atualize a página e tente de novo.').optional(),
}).strict()

export const MensagemChamadoRequestSchema = z.object({ mensagem: mensagemDeChamado }).strict()

/** A conversa vem inteira do navegador a cada pergunta: nada dela é guardado. */
export const PerguntaAoAssistenteSchema = z.object({
  mensagens: z.array(z.object({
    de: z.enum(['pessoa', 'assistente']),
    texto: z.string().trim().min(1, 'Escreva a sua pergunta.')
      .max(800, 'A mensagem ficou longa. Conte em menos palavras ou abra um chamado.'),
  }).strict()).min(1).max(12),
}).strict().refine((c) => c.mensagens.at(-1)?.de === 'pessoa', { message: 'Escreva a sua pergunta.' })

export const StatusChamadoRequestSchema = z.object({
  status: z.enum(['ABERTO', 'EM_ATENDIMENTO', 'RESOLVIDO']),
}).strict()

export const ListarChamadosQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  status: z.enum(['ABERTO', 'EM_ATENDIMENTO', 'RESOLVIDO']).optional(),
})

export const UpdateTarefaRequestSchema = z.object({
  titulo: z.string().min(1, 'Título da tarefa é obrigatório').optional(),
  descricao: z.string().optional(),
  status: z.enum(['PENDENTE', 'EM_ANDAMENTO', 'CONCLUIDA', 'CANCELADA']).optional(),
  prioridade: z.enum(['BAIXA', 'MEDIA', 'ALTA', 'URGENTE']).optional(),
  responsavelId: z.string().cuid('Responsável inválido. Selecione o responsável de novo.').optional(),
  prazo: z.string().datetime('Data de prazo inválida').optional(),
}).refine(data => Object.keys(data).length > 0, {
  message: 'Pelo menos um campo deve ser fornecido para atualização'
});

// ===== SCHEMAS DE APROVAÇÃO =====

export const CreateAprovacaoRequestSchema = z.object({
  status: z.enum(['PENDENTE', 'APROVADO', 'REJEITADO']).default('PENDENTE'),
  comentario: z.string().optional(),
  arteId: z.string().cuid('Arte inválida. Abra a arte de novo.'),
  versaoNumero: z.number().int().positive().optional(),
});

// Solicitar não carrega decisão: só diz qual entrega vai ser julgada. Sem
// versão informada, o service usa a versão corrente da arte.
export const SolicitarAprovacaoRequestSchema = z.object({
  versaoNumero: z.number().int().positive().optional(),
});

// ===== SCHEMAS UTILITÁRIOS =====

export const PaginationSchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(10),
});

export const IdParamSchema = z.object({
  id: z.string().cuid('Endereço inválido. Confira o link e tente de novo.'),
});

// Schema para validar query strings de busca
export const SearchQuerySchema = z.object({
  search: z.string()
    .max(100, 'Termo de busca muito longo')
    .regex(/^[a-zA-Z0-9\s\-_áéíóúâêîôûãõçÁÉÍÓÚÂÊÎÔÛÃÕÇ]*$/, 'Termo de busca contém caracteres inválidos')
    .optional(),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(10),
  status: z.string().optional(),
  tipo: z.string().optional(),
});

// Schema para validar parâmetros de ID em paths
export const CuidParamSchema = z.object({
  id: z.string()
    .cuid('Endereço inválido. Confira o link e tente de novo.')
    .min(1, 'Endereço inválido. Confira o link e tente de novo.'),
});

// Schema para validar múltiplos IDs
export const MultipleIdsSchema = z.object({
  ids: z.array(z.string().cuid('Há um item inválido na lista. Atualize a página e tente de novo.'))
    .min(1, 'Selecione pelo menos um item.')
    .max(100, 'Selecione no máximo 100 itens de cada vez.'),
});

// ===== SCHEMAS DE 2FA =====

export const EnableTwoFactorRequestSchema = z.object({
  code: z.string()
    .length(6, 'Código 2FA deve ter 6 dígitos')
    .regex(/^\d{6}$/, 'Código 2FA deve conter apenas números'),
  // "secret" e "backupCodes" não são aceitos do cliente — o servidor gerencia esses dados
});

export const DisableTwoFactorRequestSchema = z.object({
  password: z.string().min(1, 'Senha é obrigatória'),
});

export const VerifyTwoFactorCodeRequestSchema = z.object({
  desafio2FA: z.string().min(1, 'Faça login de novo para continuar a verificação.'),
  // Hífen liberado: código de backup é XXXX-XXXX e a regex antiga o recusava.
  code: z.string().trim().min(6).max(10).regex(/^[A-Za-z0-9-]+$/, 'Código inválido'),
});

export const RegenerateBackupCodesRequestSchema = z.object({
  password: z.string().min(1, 'Senha é obrigatória'),
});

// ===== SCHEMAS DE AUDIT LOGS & SECURITY =====

export const AuditLogsQuerySchema = z.object({
  usuarioId: z.string().cuid('Usuário inválido. Selecione a pessoa de novo.').optional(),
  action: z.string()
    .max(50, 'Ação muito longa')
    .regex(/^[A-Z_]+$/, 'Ação deve conter apenas letras maiúsculas e underscores')
    .optional(),
  resource: z.string()
    .max(50, 'Recurso muito longo')
    .regex(/^[A-Za-z]+$/, 'Recurso deve conter apenas letras')
    .optional(),
  status: z.enum(['SUCCESS', 'FAILURE'], {
    errorMap: () => ({ message: 'Status deve ser SUCCESS ou FAILURE' })
  }).optional(),
  startDate: z.string().datetime('Data inicial inválida').optional(),
  endDate: z.string().datetime('Data final inválida').optional(),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
}).refine(
  (data) => {
    if (data.startDate && data.endDate) {
      return new Date(data.startDate) <= new Date(data.endDate);
    }
    return true;
  },
  {
    message: 'Data inicial deve ser anterior à data final',
    path: ['startDate'],
  }
);

export const AuditStatsQuerySchema = z.object({
  usuarioId: z.string().cuid('Usuário inválido. Selecione a pessoa de novo.').optional(),
  startDate: z.string().datetime('Data inicial inválida').optional(),
  endDate: z.string().datetime('Data final inválida').optional(),
}).refine(
  (data) => {
    if (data.startDate && data.endDate) {
      return new Date(data.startDate) <= new Date(data.endDate);
    }
    return true;
  },
  {
    message: 'Data inicial deve ser anterior à data final',
    path: ['startDate'],
  }
);

export const SecurityEventsQuerySchema = z.object({
  severity: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'], {
    errorMap: () => ({ message: 'Severidade deve ser LOW, MEDIUM, HIGH ou CRITICAL' })
  }).optional(),
  limit: z.coerce.number().int().positive().max(100).default(50),
});

export const SecurityStatsQuerySchema = z.object({
  startDate: z.string().datetime('Data inicial inválida').optional(),
  endDate: z.string().datetime('Data final inválida').optional(),
}).refine(
  (data) => {
    if (data.startDate && data.endDate) {
      return new Date(data.startDate) <= new Date(data.endDate);
    }
    return true;
  },
  {
    message: 'Data inicial deve ser anterior à data final',
    path: ['startDate'],
  }
);

export const RecentActivityQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(100).default(20),
});

export const UserIdParamSchema = z.object({
  userId: z.string()
    .cuid('Endereço inválido. Confira o link e tente de novo.')
    .min(1, 'Endereço inválido. Confira o link e tente de novo.'),
});

// ===== TIPOS INFERIDOS =====

export type ResolverClienteRequest = z.infer<typeof ResolverClienteRequestSchema>;
export type CreateUsuarioRequest = z.infer<typeof CreateUsuarioRequestSchema>;
export type UpdateUsuarioRequest = z.infer<typeof UpdateUsuarioRequestSchema>;
export type LoginRequest = z.infer<typeof LoginRequestSchema>;
export type CreateProjetoRequest = z.infer<typeof CreateProjetoRequestSchema>;
export type UpdateProjetoRequest = z.infer<typeof UpdateProjetoRequestSchema>;
export type CreateArteRequest = z.infer<typeof CreateArteRequestSchema>;
export type CreateFeedbackRequest = z.infer<typeof CreateFeedbackRequestSchema>;
export type CreateAprovacaoRequest = z.infer<typeof CreateAprovacaoRequestSchema>;
export type CreateTarefaRequest = z.infer<typeof CreateTarefaRequestSchema>;
export type UpdateTarefaRequest = z.infer<typeof UpdateTarefaRequestSchema>;

// 2FA Types
export type EnableTwoFactorRequest = z.infer<typeof EnableTwoFactorRequestSchema>;
export type DisableTwoFactorRequest = z.infer<typeof DisableTwoFactorRequestSchema>;
export type VerifyTwoFactorCodeRequest = z.infer<typeof VerifyTwoFactorCodeRequestSchema>;
export type RegenerateBackupCodesRequest = z.infer<typeof RegenerateBackupCodesRequestSchema>;

// Security Types
export type AuditLogsQuery = z.infer<typeof AuditLogsQuerySchema>;
export type AuditStatsQuery = z.infer<typeof AuditStatsQuerySchema>;
export type SecurityEventsQuery = z.infer<typeof SecurityEventsQuerySchema>;
export type SecurityStatsQuery = z.infer<typeof SecurityStatsQuerySchema>;
export type RecentActivityQuery = z.infer<typeof RecentActivityQuerySchema>;
// ===== SCHEMAS FINANCEIROS =====

export const CriarFaturaSchema = z.object({
  descricao: z.string().max(500).optional(),
  dataVencimento: z.string().datetime('Data de vencimento inválida').optional(),
})

export const PagarFaturaPixSchema = z.object({
  cpf: z.string().regex(/^\d{11}$/, 'CPF deve conter exatamente 11 dígitos numéricos'),
})

export const SolicitarSaqueSchema = z.object({
  chavePixId: z.string().min(1, 'Escolha uma chave PIX para o saque.'),
  valor: z.number().int('Informe o valor do saque em reais e centavos.').positive('Valor deve ser positivo'),
  // Gerada pelo cliente por tentativa de saque (uuid): duplo clique e retry
  // de rede devolvem o mesmo saque em vez de criar outro.
  chaveIdempotencia: z.string().min(8).max(128).optional(),
})

/*
 * A chave precisa ter a cara do tipo que ela diz ser.
 *
 * `chave` era `z.string().min(1).max(256)`, então `tipo: 'CPF'` com
 * `chave: 'banana'` entrava — conferido contra o servidor: os quatro tipos
 * aceitavam lixo. Isto é o fim de um caminho de dinheiro: o designer cadastra,
 * pede o saque, e a transferência falha lá na frente, quando ele já está
 * esperando o dinheiro cair.
 *
 * As regras são as do próprio PIX, não invenção nossa. O CPF confere os
 * dígitos verificadores porque onze dígitos quaisquer não são um CPF — e é
 * justamente o erro de digitação que se quer pegar aqui.
 */
/*
 * `cpfValido` mora em `utils/documentos` desde que os dados fiscais passaram a
 * precisar do mesmo conferidor. Duas cópias do algoritmo seriam duas verdades
 * sobre o que é um CPF válido, com a divergência aparecendo numa nota recusada
 * pela prefeitura.
 */
const SO_DIGITOS = soDigitos

/** Celular brasileiro: DDD (11–99) + 9 + oito dígitos, com ou sem +55. */
function telefoneValido(bruto: string): boolean {
  const n = SO_DIGITOS(bruto).replace(/^55/, '')
  return /^[1-9][1-9]9\d{8}$/.test(n)
}

/** Chave aleatória do PIX é um UUID — 32 hexadecimais, com ou sem hífens. */
function aleatoriaValida(bruto: string): boolean {
  return /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i.test(bruto.trim())
}

const MENSAGEM_POR_TIPO: Record<'CPF' | 'EMAIL' | 'TELEFONE' | 'ALEATORIA', string> = {
  CPF: 'CPF inválido',
  EMAIL: 'E-mail inválido',
  TELEFONE: 'Telefone inválido — use DDD + celular, como 11987654321',
  ALEATORIA: 'Chave aleatória inválida — ela tem o formato de um UUID',
}

export const CadastrarChavePixSchema = z
  .object({
    tipo: z.enum(['CPF', 'EMAIL', 'TELEFONE', 'ALEATORIA'], {
      errorMap: () => ({ message: 'Escolha o tipo da chave PIX.' }),
    }),
    chave: z.string().trim().min(1, 'Chave PIX é obrigatória').max(256),
    titular: z.string().trim().min(1, 'Nome do titular é obrigatório').max(256),
  })
  .superRefine((dados, ctx) => {
    // Indexado pelo tipo do enum, não por `string`: assim o compilador garante
    // que todo tipo aceito tem um conferidor, e um tipo novo sem regra não
    // passa batido.
    const confere: Record<typeof dados.tipo, (v: string) => boolean> = {
      CPF: cpfValido,
      EMAIL: (v) => z.string().email().safeParse(v).success,
      TELEFONE: telefoneValido,
      ALEATORIA: aleatoriaValida,
    }

    if (!confere[dados.tipo](dados.chave)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['chave'],
        message: MENSAGEM_POR_TIPO[dados.tipo],
      })
    }
  })

// ===== SCHEMAS DE EQUIPE =====

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export const CriarEquipeSchema = z.object({
  nome: z.string().min(2, 'Nome deve ter ao menos 2 caracteres').max(100),
  slug: z.string()
    .min(2)
    .max(50)
    .regex(SLUG_REGEX, 'O endereço da equipe só pode ter letras minúsculas, números e hífens.'),
})

export const AtualizarEquipeSchema = z.object({
  nome: z.string().min(2).max(100).optional(),
  slug: z.string().min(2).max(50).regex(SLUG_REGEX, 'O endereço da equipe só pode ter letras minúsculas, números e hífens.').optional(),
})

export const AdicionarMembroSchema = z.object({
  usuarioId: z.string().cuid('Usuário inválido. Selecione a pessoa de novo.'),
  papel: z.enum(['LIDER', 'DESIGNER', 'REVISOR', 'CLIENTE'], {
    errorMap: () => ({ message: 'Escolha um papel válido para a equipe.' }),
  }),
})

export const AtualizarPapelSchema = z.object({
  papel: z.enum(['LIDER', 'DESIGNER', 'REVISOR', 'CLIENTE'], {
    errorMap: () => ({ message: 'Escolha um papel válido para a equipe.' }),
  }),
})

export const VincularProjetoSchema = z.object({
  projetoId: z.string().cuid('Projeto inválido. Selecione o projeto de novo.'),
})

/**
 * Plano de assinatura.
 *
 * `createPlanoHandler` mandava `request.body as any` direto para o Prisma. O
 * campo que mais assusta é `taxaPlataforma`: é uma fração (0.10 = 10%) e vai
 * crua para `faturaService`, que calcula quanto o designer recebe. Digitar 10
 * em vez de 0.10 faria a plataforma reter 1000% — e o valor líquido do
 * designer ficaria negativo, em toda fatura nova.
 */
export const PlanoSchema = z.object({
  nome: z.string().min(2, 'Nome deve ter pelo menos 2 caracteres'),
  tipo: z.enum(['DESIGNER', 'CLIENTE'], {
    required_error: 'Escolha se o plano é para designer ou cliente.',
  }),
  // Centavos, como todo dinheiro no schema. 0 = plano gratuito, que ativa na
  // hora sem passar pelo Mercado Pago.
  precoMensal: z.number().int('Informe o preço do plano.').min(0, 'Preço não pode ser negativo'),
  precoAnual: z.number().int('Informe o preço do plano.').min(0).nullable().optional(),
  taxaPlataforma: z
    .number()
    .min(0, 'A taxa não pode ser negativa')
    .max(1, 'A taxa é uma fração: 0,10 significa 10%')
    .optional(),
  limitesProjetos: z.number().int().min(0).nullable().optional(),
  limitesArtes: z.number().int().min(0).nullable().optional(),
  limitesStorageMb: z.number().int().min(0).nullable().optional(),
  descricao: z.string().nullable().optional(),
  ativo: z.boolean().optional(),
})

/** Na edição tudo é opcional, mas mandar um corpo vazio não é uma edição. */
export const PlanoUpdateSchema = PlanoSchema.partial().refine(
  (d) => Object.keys(d).length > 0,
  { message: 'Pelo menos um campo deve ser fornecido para atualização' },
)

// ===== TERMOS DO PROJETO (anexo de revisão, cláusulas 3.1, 4.1 e 7.2) =====

/**
 * Os termos comerciais que o anexo renderiza.
 *
 * Tudo é opcional porque a tela salva aos poucos — combinar prazo hoje e
 * licença amanhã é o uso normal. O que não pode é salvar uma combinação
 * incoerente, e é isso que os dois `superRefine` abaixo impedem.
 *
 * Note que "opcional" aqui não é o mesmo que "pode ficar assim para sempre":
 * `termosCompletos()` é quem decide se está pronto para gerar contrato, e ela
 * exige todos. Um valida a forma, a outra a suficiência.
 */
export const TermosProjetoSchema = z
  .object({
    // 3.1 — rodadas incluídas. 0 é válido: "nenhuma revisão inclusa" é um
    // acordo possível, e diferente de não ter combinado.
    rodadasIncluidas: z.number().int().min(0, 'Não pode ser negativo').max(99).nullable().optional(),

    // 4.1 — dias úteis. Sem efeito automático: a 4.2 ficou sem aprovação
    // tácita, então este número é combinado e exibido, nunca gatilho.
    prazoRevisaoDiasUteis: z.number().int().min(1, 'Mínimo de 1 dia').max(365).nullable().optional(),

    licencaFinalidade: z.string().trim().min(3, 'Descreva onde a peça pode ser usada').max(500).nullable().optional(),
    licencaTerritorio: z.string().trim().min(2, 'Informe o território').max(200).nullable().optional(),

    licencaPrazo: z.enum(['INDETERMINADO', 'ATE_DATA']).nullable().optional(),
    licencaPrazoAte: z.string().datetime({ offset: true }).nullable().optional(),

    exclusividade: z.boolean().nullable().optional(),
    exclusividadeAte: z.string().datetime({ offset: true }).nullable().optional(),

    arquivosFonte: z
      .enum(['NAO_INCLUSOS', 'INCLUSOS_APOS_QUITACAO', 'TAXA_EXTRA'])
      .nullable()
      .optional(),
  })
  .superRefine((dados, ctx) => {
    // Prazo "até uma data" sem a data é a cláusula 7.2 dizendo "vale até ___".
    if (dados.licencaPrazo === 'ATE_DATA' && !dados.licencaPrazoAte) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['licencaPrazoAte'],
        message: 'Informe até quando a licença vale',
      })
    }
    // E a data sem o prazo deixaria a interface mostrando um valor que o
    // contrato não menciona.
    if (dados.licencaPrazo === 'INDETERMINADO' && dados.licencaPrazoAte) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['licencaPrazoAte'],
        message: 'Licença por prazo indeterminado não tem data de fim',
      })
    }
    if (dados.exclusividade === true && !dados.exclusividadeAte) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['exclusividadeAte'],
        message: 'Exclusividade precisa de prazo — exclusividade eterna é cessão, não licença',
      })
    }
    if (dados.exclusividade !== true && dados.exclusividadeAte) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['exclusividadeAte'],
        message: 'Só faz sentido com exclusividade marcada',
      })
    }
  })


// ===== DADOS FISCAIS =====

/**
 * O que uma nota fiscal precisa de quem a recebe.
 *
 * Nada aqui é enfeite: sem endereço completo e sem documento conferido, o
 * emissor recusa a nota — e a recusa chega depois, fora do produto, quando
 * alguém já está esperando o documento. Validar na entrada é o que mantém o
 * erro perto de quem consegue corrigi-lo.
 *
 * O documento é guardado só com dígitos. A pontuação que a pessoa digita é
 * assunto de quem exibe, e guardar as duas formas seria guardar duas verdades
 * sobre o mesmo CNPJ.
 */
export const DadosFiscaisSchema = z
  .object({
    tipoPessoa: z.enum(['FISICA', 'JURIDICA'], {
      errorMap: () => ({ message: 'Escolha se é pessoa física ou jurídica.' }),
    }),
    documento: z.string().trim().min(1, 'CPF ou CNPJ é obrigatório'),
    razaoSocial: z
      .string()
      .trim()
      .min(2, 'Informe a razão social (ou seu nome completo)')
      .max(256),
    nomeFantasia: z.string().trim().max(256).nullable().optional(),
    inscricaoMunicipal: z.string().trim().max(32).nullable().optional(),

    cep: z.string().trim().min(1, 'CEP é obrigatório'),
    logradouro: z.string().trim().min(2, 'Logradouro é obrigatório').max(256),
    numero: z.string().trim().min(1, 'Número é obrigatório').max(16),
    complemento: z.string().trim().max(128).nullable().optional(),
    bairro: z.string().trim().min(2, 'Bairro é obrigatório').max(128),
    cidade: z.string().trim().min(2, 'Cidade é obrigatória').max(128),
    uf: z
      .string()
      .trim()
      .toUpperCase()
      .refine((v) => (UNIDADES_FEDERATIVAS as readonly string[]).includes(v), {
        message: 'UF inválida',
      }),
  })
  .superRefine((dados, ctx) => {
    /*
     * O documento tem que combinar com o tipo declarado.
     *
     * Aceitar um CPF em conta marcada como jurídica deixaria a nota sair com
     * tomador de um tipo e documento de outro — e quem descobre é a prefeitura,
     * rejeitando. O par é conferido aqui porque é aqui que ele ainda pode ser
     * corrigido por quem digitou.
     */
    const ehValido = dados.tipoPessoa === 'FISICA' ? cpfValido : cnpjValido
    if (!ehValido(dados.documento)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['documento'],
        message:
          dados.tipoPessoa === 'FISICA'
            ? 'CPF inválido'
            : 'CNPJ inválido',
      })
    }

    if (!cepValido(dados.cep)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['cep'],
        message: 'CEP inválido — são oito dígitos',
      })
    }
  })
  .transform((dados) => ({
    ...dados,
    documento: soDigitos(dados.documento),
    cep: soDigitos(dados.cep),
  }))
