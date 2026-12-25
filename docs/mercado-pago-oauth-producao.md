# Preparação do OAuth de produção

O vínculo OAuth de produção permanece desligado por padrão. Esta alteração não implementa checkout real, emissão de Pix, repasses ou recebimento de webhooks de pagamento.

## Proteções

- O modo real exige `NODE_ENV=production`, `RAILWAY_ENVIRONMENT_NAME=production`, `MP_MARKETPLACE_OAUTH_ATIVO=true`, `MP_MARKETPLACE_OAUTH_PRODUCAO_ATIVO=true`, `MP_MARKETPLACE_MODO_TESTE=false` e `MP_MARKETPLACE_CHECKOUT_TESTE_ATIVO=false`.
- A flag específica de produção tem padrão `false`. Manter todas as flags atuais do Railway durante a revisão.
- O callback deve corresponder à origem HTTPS de `API_PUBLIC_URL` e ao caminho `/marketplace/mercado-pago/callback`. A origem de `FRONTEND_URL` deve constar em `ALLOWED_ORIGINS`.
- Usar a aplicação de produção do Mercado Pago e uma chave de criptografia exclusiva do ambiente. Os valores devem ser inseridos diretamente no gerenciador de segredos.
- O servidor exige `live_mode=true` na resposta OAuth de produção. O modo de teste mantém sua validação própria. Os estados OAuth são vinculados ao modo e os tokens permanecem cifrados.
- A desvinculação remove os dados locais. A revogação da autorização no Mercado Pago deve ser feita no provedor.

## Validação antes de qualquer ativação

1. Revisar os testes de OAuth, renovação, isolamento de modos e desvinculação. Confirmar o build do backend e da interface.
2. Conferir no painel do Mercado Pago o aplicativo, a URL de retorno e as permissões. Conferir o ambiente e o banco do Railway sem expor segredos.
3. Validar o vínculo de uma conta autorizada e verificar logs sem credenciais. A autorização para habilitar OAuth deve ser explícita.
4. Implementar e validar separadamente o checkout real, sua reconciliação e a assinatura dos webhooks. Definir comissão, estornos, disputas e prevenção de pagamentos duplicados antes de habilitar cobranças.

A ativação do OAuth permite vincular contas e armazenar tokens cifrados. Ela não habilita cobranças de projetos. Não há alteração de `COBRANCA_ATIVA` nesta preparação.
