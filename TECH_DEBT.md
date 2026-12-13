# Tech Debt

Decisões arquiteturais pendentes, riscos conhecidos e trabalho intencionalmente adiado.
Atualizar este arquivo ao abrir ou fechar um item. Cada entrada deve ter contexto suficiente
para que alguém novo entenda o problema sem ler o histórico de PRs.

> Dívidas de frontend em `/home/user/viu-frontend/TECH_DEBT.md`.

---

## 🔴 Crítico

### Segredo TOTP em repouso sem criptografia
**Risco:** `Usuario.twoFactorSecret` fica em texto puro no banco — é o que a
verificação TOTP exige (precisa do segredo, não de um hash dele). Quem ler a
tabela (backup vazado, acesso de leitura indevido) clona o segundo fator de
todo mundo com 2FA.

**Por que não foi fechado na auditoria de 2026-12-13:** não existe chave de
criptografia configurável no ambiente hoje, e inventar uma derivada do
`JWT_SECRET` ou fixa no código seria teatro — quem tem o banco geralmente tem
o ambiente junto. Fechar de verdade exige uma chave fora do banco
(`TOTP_ENCRYPTION_KEY` via secret manager/KMS), AES-256-GCM com IV por linha
e migração que cifre os segredos existentes sem derrubar quem já tem 2FA.
Códigos de backup já são hasheados (bcrypt) e o consumo é atômico.

---

## 🟠 Alto

### Upload de arquivos — falta o que vem depois da validação
**Feito:** magic bytes conferidos além do `Content-Type` declarado
(`src/middleware/fileUploadMiddleware.ts`), limite de corpo via `bodyLimit` do Fastify.

**Falta:**
- Limite de armazenamento por usuário/projeto (hoje só existe o limite por arquivo)
- Scan antivírus (ClamAV via clamdscan ou serviço externo)
- Job de limpeza: `Arte` sem projeto ativo, e arquivos no storage sem registro no banco
- ZIP bomb: se aceitar ZIP/RAR, descomprimir com limite de tamanho de saída

Localização: `src/controllers/arteController.ts`, `src/utils/storage.ts`.

---

### Autenticação social (Google) não existe no backend
**Risco:** funcionalidade prometida pela interface e ausente no servidor.

O frontend tem `components/auth/SocialAuthButtons.tsx` pronto e um `TODO` nas telas de login
e cadastro esperando `GET /auth/google` + `/auth/google/callback`. Não há nenhuma rota OAuth
aqui — nem provider, nem callback, nem vínculo de conta social a `Usuario`.

Decidir entre implementar (Google OAuth 2.0, vincular por e-mail verificado, tratar conflito
com conta que já existe por senha) ou remover o componente do frontend. Manter o botão pronto
e o backend ausente é o pior dos dois mundos.

---

### Convite enviado não pode ser cancelado
`criarConvite` cancela o convite pendente anterior do mesmo par projeto/usuário, mas não há
`DELETE`/`PUT .../cancelar` para revogar um convite em aberto. Quem convidou por engano só
consegue esperar os 7 dias de expiração.

O painel de pessoas do projeto (frontend) já lista os convites e o botão de cancelar depende
só disso.

Localização: `src/services/conviteService.ts`, `src/routes/convites.ts`.

---

### Soft delete parcial
Hoje só `Aprovacao` tem `deletedAt` (evidência contratual — ver `tests/services/aprovacaoSoftDelete.test.ts`).

`Pagamento`, `Fatura`, `Saque` e `AceiteContratual` não têm. O risco está mitigado por
acidente e não por desenho: `DELETE /faturas/:id` chama `cancelarFatura` (muda status, não
apaga) e não existe rota de exclusão para pagamento nem para saque. Se alguém adicionar uma,
o registro fiscal some de vez.

Prisma não tem soft delete nativo; usar `deletedAt DateTime?` + extension global ou
`prisma-soft-delete-middleware`.

---

### Monitoramento de segurança com lógica pendente
`src/services/securityMonitoringService.ts` tem três `TODO` que deixam o serviço menos capaz
do que a interface sugere:
- geolocalização real (hoje o evento registra o IP sem resolver origem)
- rate limiting inteligente (o limite por rota existe; o adaptativo, não)
- sistema de alertas (e-mail, Slack, PagerDuty) para eventos críticos

Há também um `TODO` em `src/controllers/securityController.ts:237`: falta `getUserEvents` no
serviço para a rota de eventos por usuário.

---

## 🟡 Médio

### Busca cobre só projetos e artes
`GET /buscar` faz full-text em português (`to_tsvector` + `ts_rank`) sobre nome e descrição de
`projetos` e `artes`, e filtra pelos projetos do usuário. A paleta Ctrl/Cmd+K do frontend
consome exatamente isso.

Falta: equipes, clientes e feedbacks; filtro por tags (quando existirem); e um índice GIN
materializado — hoje o `to_tsvector` é calculado a cada consulta.

---

### Entidade de contato não existe
O `ClienteWizard` do frontend espera `POST /contatos` para registrar alguém que ainda não é
usuário da plataforma. Não há modelo `Contato` no schema — só `Usuario`.

Hoje o typeahead resolve por `GET /usuarios/buscar`, que só encontra quem já tem conta.
Decidir: criar a entidade (contato vira usuário quando aceita um convite) ou assumir que todo
participante precisa de conta e ajustar o wizard.

---

### `status` é ignorado silenciosamente ao criar projeto
`CreateProjetoRequestSchema` não declara `status` — por desenho, todo projeto começa em
`EM_ANDAMENTO` (ou `RASCUNHO`, quando há convite). Como o Zod remove chaves desconhecidas em
vez de recusar, o `status` que o formulário envia some sem erro nenhum.

Ou aceitar e validar a transição, ou recusar explicitamente com 400. Ignorar em silêncio é o
comportamento que engana quem integra.

---

### Permissões finas por equipe
Os papéis de equipe (`LIDER`, `DESIGNER`, `REVISOR`, `CLIENTE`) são organizacionais.
`equipeId` em projeto é agrupamento visual e **não** concede acesso — está documentado em
`src/controllers/projetoController.ts:114` e no `TODO(fase-b)` de
`src/middleware/authorizationMiddleware.ts:175`.

`src/utils/permissions.ts` já dá permissões por ação (`requirePermission`). A fase seguinte é
fazer o papel de equipe conceder acesso a projeto — o que depende da decisão de workspace
abaixo.

---

## 🟢 Futuro

### Workspace (multi-tenant)
Preparação para migrar de "usuário dono de projetos" para "workspace dono de projetos".
Necessário antes de lançar planos empresariais. Não implementar antes de validar demanda.

`TODO(architecture)` em `prisma/schema.prisma:10` e `TODO(fase-b)` em
`src/middleware/authorizationMiddleware.ts`.

---

### Integrações externas
- Figma: importar frames como artes
- Google Drive: exportar aprovações e briefings
- Slack/Discord: notificações de aprovação
- Zapier/Make: webhooks de saída para automações do cliente

---

### IA e automação
- EvalForge já integrado para avaliação de briefing (`src/services/evalForgeService.ts`)
- Transcrição de áudio já integrada (`src/services/transcricaoService.ts`)
- OCR em artes (extrair texto de imagens para busca)
- Resumo automático de threads de feedback
- Sugestão de revisão baseada em histórico de feedbacks recorrentes

---

## ✅ Resolvido

Mantido aqui porque estas entradas ficaram abertas por muito tempo depois de prontas — e
alguém voltou a implementar o que já existia.

- **Convite designer ↔ cliente**: `ConviteProjeto` com token hasheado, expiração de 7 dias,
  e-mail via Resend e aceite que move o projeto de `RASCUNHO` para `EM_ANDAMENTO`. Responder
  também funciona pelo id do convite, para quem perdeu o e-mail.
- **Convites de equipe**: `EquipeConvite`, mesmo desenho, com papel proposto.
- **Máquina de estados**: `src/utils/stateMachine.ts` com as transições válidas de projeto,
  arte e fatura, validadas no service antes de qualquer `update`.
- **Webhooks do Mercado Pago**: assinatura HMAC-SHA256 conferida em tempo
  constante e com frescor do `ts` (`src/services/mercadoPagoService.ts`);
  processamento antes do 200 com reprocessamento de evento em ERRO
  (`src/services/webhookLogService.ts`), CAS na confirmação de
  pagamento/assinatura, valor/moeda conferidos contra a cobrança e
  `LedgerEntry.referencia` única (auditoria 2026-12-13).
- **IDOR (revisão de autorização)**: tentativa cruzada entre dois tenants
  coberta para artes, aprovações, faturas/pagar pix, ledger, equipes e
  payload do preview público (`tests/security/idor-restante.test.ts`,
  `tests/security/idor-two-tenants.test.ts`). Vazamentos fechados: preview
  devolvia ids internos e chave crua do bucket; dono de equipe sem linha de
  membro era trancado fora. `GET /saques/:id` não existe — saque individual
  só sai em listagem escopada.
- **Sessão sem token cru no banco**: `sessoes.token_hash`/`refresh_token_hash`
  guardam SHA-256; a migração hasheia as sessões vivas sem deslogar ninguém.
  `authenticate` relê tipo/ativo do usuário a cada requisição.
- **Ledger financeiro**: `LedgerEntry` como fonte da verdade do saldo, com estorno
  referenciado e idempotência no pagamento por Pix.
- **Auditoria**: `AuditLog` + `src/middleware/auditLogMiddleware.ts`.
- **Rate limiting granular**: limites dedicados por rota — login e reset (5/15min), links
  públicos, uploads, feedbacks, transcrição de áudio.
- **Exclusão de dados (LGPD)**: `DELETE /usuarios/:id` desativa e anonimiza PII, mantendo o
  registro financeiro, e grava a anonimização no log de auditoria.
- **Threads de feedback**: `parentId`, `resolvidoEm` e rotas de resolver/reabrir.
- **Versionamento de arte**: `ArteVersao` com upload, listagem e restauração.
- **Assinaturas**: `Plano`, `Assinatura`, webhook e middleware de limite de plano.
- **Observabilidade**: pino estruturado com `requestId` propagado, e todos os `catch` de
  controller registrando o erro em vez de descartá-lo.
- **Error tracking**: `@sentry/node` opt-in por `SENTRY_DSN` (`src/observability/sentry.ts`).
  Sem DSN nada é enviado. Falta o lado do frontend.

---

*Última atualização: 2026-12-13*

---

### Índice em `Disputa.faturaId`

`getSaldoDisponivel` e `solicitarSaque` agregam `Disputa.saldoBloqueado` filtrando
por `fatura: { designerId }`. A tabela tem índice em `projetoId`, `abertaPorId` e
`status`, mas não em `faturaId`, então esse join varre. Em volume de Closed Beta
não pesa; vale corrigir antes de escalar. Exige migration.

### Saque concorrente com abertura de disputa

Medido contra Postgres real em `tests/concorrencia/saldo-disputa.test.ts`: quando
as duas operações correm ao mesmo tempo, quem chega primeiro leva. Se o saque
chega primeiro, o dinheiro sai e a disputa nasce sobre valor que já foi embora.

Não é falha de isolamento — é execução serial válida, e SERIALIZABLE em
`abrirDisputa` foi tentado sem efeito (só acrescentava P2034 ao fluxo de
disputa). Fechar de verdade exige carência antes de a fatura virar sacável, ou
lock pessimista na linha da `Fatura` nos dois fluxos. Ambas são decisão de
produto, não ajuste técnico.

### Saldo negativo não tem tratamento

Estorno depois de saque concluído deixa o saldo negativo. O cálculo registra
corretamente e novos saques ficam bloqueados (`valor > saldo` com saldo
negativo), mas nada notifica ninguém e a dívida é absorvida em silêncio pela
receita seguinte. É a opção D da análise de integridade financeira.

### Conta de cliente criada por terceiro (convite sem conta)

Quando o designer cadastra o cliente pelo wizard, a conta nasce sem que a
pessoa tenha pedido: nome, e-mail e telefone gravados por decisão de outro.
O beta mitiga isso com transparência e saída — e-mail dizendo quem cadastrou e
por quê, e o botão "não fui eu" que desativa sozinho quando não há atividade.

O desenho limpo é outro: **não criar conta nenhuma até o aceite**. Uma tabela
`ConviteCliente` (nome, e-mail, designer, projeto opcional) guardaria a
intenção, e a conta só existiria quando a pessoa clicasse.

O que segura isso hoje é `Projeto.clienteId`, que é obrigatório e tem FK para
`usuarios`: sem conta não há projeto, e sem projeto o designer não sobe arte.
Afrouxar exige `clienteId` anulável (ou um conceito de "cliente provisório") e
revisão de tudo que hoje assume as duas pontas presentes — acesso, faturas,
aprovações, disputas.

É a troca entre o cadastro por terceiro e a velocidade que o produto vende ao
designer. Fica fora do beta por isso, e não por ser difícil: reavaliar quando
o volume de reclamações ou a exigência de LGPD pedir.
