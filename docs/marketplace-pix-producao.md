# Pix com divisão para o designer

O código prepara o Checkout Transparente com split 1:1. Nenhuma cobrança é habilitada pela migração. A flag `MP_MARKETPLACE_PIX_ATIVO` tem padrão `false`. Faturas existentes continuam no fluxo anterior.

## Funcionamento

- A emissão de uma nova fatura registra se ela usa recebimento direto. Com a funcionalidade ativa, o designer precisa ter um vínculo OAuth de produção válido.
- O backend utiliza o token cifrado do vendedor e envia o valor da taxa do plano como `application_fee`. O Mercado Pago realiza a divisão e aplica suas próprias tarifas. O valor mostrado ao designer é anterior às tarifas do provedor.
- O QR é associado a uma tentativa persistida antes da chamada ao provedor. Repetições reutilizam o QR disponível. Uma resposta incerta bloqueia uma nova cobrança até a conciliação.
- A confirmação exige assinatura válida do webhook e consulta autenticada ao pagamento. Valor, moeda, vendedor e referência são conferidos. Faturas de recebimento direto não geram saldo sacável no VIU.
- O estorno integral usa uma chave de idempotência persistida e só é confirmado após consulta ao provedor. Estornos parciais e divergências ficam em revisão. O vínculo não pode ser removido enquanto houver Pix pendente de conciliação.

## Preparação operacional

1. Revisar o código e a migração, executar os testes com PostgreSQL e conferir o processo de recuperação de incidentes. A migração é aditiva e não ativa cobrança.
2. Configurar OAuth de produção conforme `docs/mercado-pago-oauth-producao.md`. Manter `MP_MARKETPLACE_MODO_TESTE=false` e `MP_MARKETPLACE_CHECKOUT_TESTE_ATIVO=false` em produção.
3. Na aplicação correta do Mercado Pago, configurar o evento de pagamentos para o endpoint HTTPS `/marketplace/mercado-pago/pix/webhook` da API. Inserir a assinatura em `MP_MARKETPLACE_PIX_WEBHOOK_SECRET` no gerenciador de segredos. Não compartilhar tokens em mensagens ou logs.
4. Conferir `API_PUBLIC_URL`, as credenciais e o webhook da cobrança legada exigidos por `COBRANCA_ATIVA`, além das permissões financeiras e de acesso dos usuários. `FINANCEIRO_APENAS_ADMIN` mantém o financeiro restrito quando está ativo.
5. Validar com o provedor a disponibilidade de split para a conta, os valores efetivamente liquidados, as tarifas e o procedimento de estorno. A validação real exige autorização específica. Somente depois avaliar a ativação de `COBRANCA_ATIVA` e `MP_MARKETPLACE_PIX_ATIVO`. A cobrança global também afeta o fluxo legado.

## Limitações e recuperação

Este caminho admite uma tentativa por fatura. Pix expirado, recusado ou incerto exige análise e resolução operacional antes de emitir uma nova fatura. Não apagar tentativas nem repetir cobranças com outra chave sem consultar o Mercado Pago. Investigar estados `INCERTO` e `REVISAR` pelo identificador e pela referência externa, preservando o histórico. Se o vínculo for revogado no provedor, reconectar a mesma conta para conciliar ou estornar.

Se a renovação OAuth falhar com `invalid_grant` enquanto houver Pix pendente, o vínculo preserva a identidade do vendedor e remove os tokens inválidos. A reconexão da mesma conta restaura as credenciais necessárias à conciliação.

Desligar a flag impede novas faturas diretas e novos Pix desse fluxo. Para conciliar pagamentos existentes, manter OAuth, credenciais e segredo do webhook configurados até resolver as pendências. O piloto de staging valida OAuth com conta fictícia e não comprova a liquidação do split em produção.

## Referências

- https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/integration-configuration/integrate-marketplace
- https://www.mercadopago.com.br/developers/pt/docs/checkout-api-payments/integration-configuration/integrate-pix
