# Preparação do Mercado Pago em produção

Este documento registra a preparação, sem ativar pagamentos. O piloto atual de OAuth e checkout de projetos aceita apenas contas de teste. A presença de credenciais no Railway não comprova que o fluxo real funciona.

## Verificação local

Execute `node --test scripts/mercado-pago-preflight.test.mjs` para testar a verificação de configuração.

O comando `node scripts/mercado-pago-preflight.mjs` lê somente as variáveis do processo e imprime nomes e estados, sem valores. Ele não consulta o Mercado Pago, não modifica variáveis e não se conecta ao banco. Execute apenas em um ambiente autorizado. O código de saída é 1 para bloqueios, 2 para configuração incompleta e 0 quando os formatos verificados estão presentes e as flags permanecem desabilitadas. O resultado não atesta credenciais, acesso externo ou funcionamento real.

## Estado seguro

- Manter `MP_MARKETPLACE_OAUTH_ATIVO=false` e `MP_MARKETPLACE_CHECKOUT_TESTE_ATIVO=false`. O padrão de `MP_MARKETPLACE_MODO_TESTE` é `true`.
- Não copiar credenciais ou IDs de staging para produção. Inserir os segredos diretamente no gerenciador de variáveis autorizado.
- `COBRANCA_ATIVA` controla outro fluxo de cobrança. Esta preparação não altera essa variável.
- Conferir a aplicação de produção, o callback HTTPS `/marketplace/mercado-pago/callback`, a origem do frontend e a chave exclusiva de criptografia. Não reutilizar a chave de staging.
- As verificações de URL e formato não demonstram propriedade do domínio, validade das credenciais ou qualidade da chave.

## Antes da ativação

1. Implementar e revisar o caminho OAuth de produção com separação de ambiente, validação de escopos, renovação, proteção contra reutilização de estado e tratamento de desconexão. Hoje o serviço recusa o modo real.
2. Implementar e revisar o checkout real e a reconciliação de webhooks com verificação de assinatura, idempotência e identificação do recebedor. Definir a política de comissão, reembolso e disputas antes de habilitar transações.
3. Validar as permissões e URLs no painel do Mercado Pago. Confirmar que os segredos pertencem à aplicação de produção e que o banco e as migrações estão preparados.
4. Executar os testes automatizados e revisar a implantação com as flags desligadas. Um pagamento real exige autorização específica e um plano de validação.

Esta alteração não modifica rotas, serviços, migrações ou configurações do Railway. Ela também não autoriza merge ou ativação de pagamentos.
