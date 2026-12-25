# Checkout de projetos — piloto fechado
NÃO MERGEAR nem ativar em produção. O recurso permanece desligado por padrão e só funciona quando Railway identifica o ambiente como staging. Não altera faturas, saldo, saques ou assinaturas. A preferência é emitida com token OAuth do vendedor fictício e confirmada com /users/me (ID, tag test_user e site MLB); a URL de retorno aprovada deve ser o preview Vercel de staging.

Configuração manual exclusivamente em staging:
- MP_MARKETPLACE_CHECKOUT_TESTE_ATIVO=true (somente após CI aprovado e verificação do ambiente)
- MP_MARKETPLACE_TEST_BUYER_ID: ID da conta compradora de teste, diferente do vendedor autorizado
- MP_MARKETPLACE_CHECKOUT_WEBHOOK_SECRET: assinatura secreta da aplicação de teste, inserida diretamente no Railway (nunca no GitHub/chat)
- MP_MARKETPLACE_CHECKOUT_FRONTEND_URL: URL HTTPS do preview isolado de staging
- Mercado Pago: evento payment no endpoint /marketplace/mercado-pago/checkout-teste/webhook do backend staging. Não mude o webhook de assinaturas da aplicação real.

Uma preferência de teste por projeto, orçamento entre R$ 1 e R$ 100 fictícios, 30 min de validade, sem comissão de plataforma no piloto. Se a criação for ambígua, não é retentada automaticamente. A consulta server-side exige comprador e vendedor permitidos (vendedor confirmado como test_user; live_mode não é usado, porque pagamento entre contas de teste pode vir como true), moeda e valor, e referência. Reentregas são idempotentes; dois IDs distintos aprovados para a mesma referência exigem revisão manual. Não há garantia de que um link Checkout Pro não possa ser pago duas vezes no provedor: a trava protege a criação e o estado local, e não é autorização para liberar pagamentos reais.

Em staging, o vínculo usa a credencial de produção da conta de teste (sem test_token), que é a que combina com o init_point. Vínculos feitos antes disso precisam ser refeitos: desvincule e conecte de novo no perfil da designer.
