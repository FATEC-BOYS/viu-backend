# Mercado Pago em produção

O fluxo usa Checkout Transparente com split 1:1. O código e a migração mantêm as cobranças e o OAuth de produção desligados por padrão. A migração é aditiva.

## Funcionamento

- Uma nova fatura registra se o recebimento será direto. Com o split ativo, o designer precisa ter vínculo OAuth de produção válido e sem indicação de reconexão.
- O backend usa o token cifrado do vendedor e envia a taxa da plataforma como `application_fee` quando ela é maior que zero. O Mercado Pago faz a divisão e aplica suas tarifas. O valor mostrado ao designer é anterior às tarifas do provedor.
- A tentativa é persistida antes da chamada ao provedor. Repetições reutilizam o QR disponível. Uma resposta incerta impede uma nova tentativa até a conciliação.
- A confirmação exige assinatura válida do webhook e consulta autenticada ao pagamento. Valor, moeda, vendedor, referência e comissão esperada são conferidos. Divergências ficam em revisão. Faturas diretas não geram saldo sacável no VIU.
- O estorno integral usa uma chave de idempotência persistida. Antes de solicitar o estorno, o backend consulta e confere o pagamento. Estornos parciais e divergências ficam em revisão.
- Faturas antigas não são convertidas. Com o split ativo, o backend bloqueia a geração ou reapresentação de QR pelo fluxo legado para essas faturas. Confira os pagamentos pendentes antes da ativação.

## Verificação sem cobranças

Após publicar o código e aplicar a migração, execute a verificação local no ambiente de destino com a CLI do Railway já vinculada ao projeto correto.

```bash
railway run --service viu-backend --environment production npm run mercado-pago:preflight -- --alvo=oauth
railway run --service viu-backend --environment production npm run mercado-pago:preflight -- --alvo=pix
```

O comando mostra somente nomes de campos e estados das flags. Ele não altera variáveis, não acessa o banco e não chama o Mercado Pago. A verificação de formato não comprova que as credenciais são válidas ou que a conta pode receber split. Confirme também o deploy, a migração e os logs no Railway.

## Preparação e ativação

1. Confirme no Mercado Pago a aplicação correta, a URL de retorno HTTPS e a disponibilidade do split 1:1 para o marketplace. Confira os requisitos de identificação e as permissões dos vendedores. Se houver uma restrição da conta, aguarde a confirmação do provedor.
2. Confira `API_PUBLIC_URL`, `FRONTEND_URL` e `ALLOWED_ORIGINS`. O callback de `MP_MARKETPLACE_REDIRECT_URI` deve usar a origem HTTPS da API e o caminho `/marketplace/mercado-pago/callback`. Use credenciais de produção e chave de criptografia exclusiva do ambiente. Insira segredos diretamente no gerenciador de variáveis.
3. Configure o evento de pagamentos para `/marketplace/mercado-pago/pix/webhook` na aplicação correta e guarde a assinatura em `MP_MARKETPLACE_PIX_WEBHOOK_SECRET`. Confira também as configurações do webhook legado. Uma notificação simulada com HTTP 200 confirma a entrega, sem comprovar a liquidação do split.
4. Com autorização explícita para habilitar OAuth, configure `MP_MARKETPLACE_OAUTH_ATIVO=true`, `MP_MARKETPLACE_OAUTH_PRODUCAO_ATIVO=true`, `MP_MARKETPLACE_MODO_TESTE=false` e `MP_MARKETPLACE_CHECKOUT_TESTE_ATIVO=false`. Mantenha `COBRANCA_ATIVA` e `MP_MARKETPLACE_PIX_ATIVO` desligadas. Valide o vínculo de uma conta autorizada.
5. Depois de validar a elegibilidade e a configuração com o provedor e obter autorização para cobranças reais, configure `COBRANCA_ATIVA=true` e `MP_MARKETPLACE_PIX_ATIVO=true` na mesma alteração. A flag global também habilita o fluxo legado. Confirme o deploy e acompanhe as primeiras conciliações e as tarifas efetivas. A validação com dinheiro real exige autorização específica.

## Recuperação

O caminho admite uma tentativa por fatura. Pix expirado, recusado ou incerto exige análise operacional antes de emitir uma nova fatura. Preserve o histórico e consulte o provedor antes de repetir uma cobrança. Investigue `INCERTO` e `REVISAR` pelo identificador e pela referência externa. Para divergências de comissão, confirme a liquidação com o provedor antes de liberar a fatura.

A desvinculação é impedida enquanto houver Pix pendente de conciliação. Se a renovação retornar `invalid_grant`, o vínculo preserva a identidade e remove os tokens inválidos. A reconexão da mesma conta permite retomar a conciliação.

Para suspender novas cobranças, desligue `COBRANCA_ATIVA` e `MP_MARKETPLACE_PIX_ATIVO` juntas. Desligar apenas o split com a cobrança global ativa permite o fluxo legado para novas faturas. Mantenha OAuth e os segredos dos webhooks enquanto houver pagamentos ou estornos a conciliar. Notificações e estornos existentes continuam disponíveis após desligar novas cobranças.

O piloto de staging valida OAuth com conta fictícia. A liquidação do split em produção depende de validação no provedor.

## Referências

- https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/prerequisites
- https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/integration-configuration/integrate-marketplace
- https://www.mercadopago.com.br/developers/pt/docs/checkout-api-payments/integration-configuration/integrate-pix
