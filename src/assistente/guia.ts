/**
 * O que a Winkie e a Abigail sabem.
 *
 * É a única fonte das respostas: o que não está aqui vira chamado. Escrito a
 * partir das telas, então mudar uma tela pede mudar a entrada dela — resposta
 * que manda clicar num botão que saiu é pior do que "não sei".
 */

/** As telas para onde uma resposta pode levar. O caminho é do frontend. */
export const DESTINOS = [
  'DASHBOARD', 'PROJETOS', 'ARTES', 'LINKS', 'FEEDBACKS', 'PERFIL', 'CONFIGURACOES', 'AJUDA',
] as const
export type Destino = (typeof DESTINOS)[number]

export type Publico = 'DESIGNER' | 'CLIENTE'

export interface EntradaDoGuia {
  publico: Publico | 'TODOS'
  pergunta: string
  resposta: string
  destino?: Destino
}

export const GUIA: readonly EntradaDoGuia[] = [
  {
    publico: 'DESIGNER',
    pergunta: 'Por onde eu começo?',
    resposta: 'São três passos: criar o projeto, enviar a arte e mandar o link para o cliente.',
    destino: 'DASHBOARD',
  },
  {
    publico: 'DESIGNER',
    pergunta: 'Como crio um projeto?',
    resposta: 'Em Projetos, clique em "Criar projeto". Dê um nome, escolha o cliente ou adicione pelo e-mail, e coloque a data de entrega se já tiver.',
    destino: 'PROJETOS',
  },
  {
    publico: 'DESIGNER',
    pergunta: 'Como envio uma arte?',
    resposta: 'Em Artes, clique em "Nova arte", escolha o projeto, dê um nome e suba o arquivo. No último passo você já pode criar o link do cliente.',
    destino: 'ARTES',
  },
  {
    publico: 'DESIGNER',
    pergunta: 'Que arquivos posso enviar?',
    resposta: `- Imagem: JPG, PNG, GIF ou WebP, até 10 MB
- Vídeo: MP4, MOV, AVI ou WebM, até 25 MB
- Áudio: MP3, WAV, OGG, M4A ou WebM, até 25 MB
- Documento: PDF, Word, Excel ou ZIP, até 20 MB

SVG não é aceito. Exporte em PNG ou PDF.`,
  },
  {
    publico: 'DESIGNER',
    pergunta: 'Como mando a arte para o cliente?',
    resposta: 'Em Links compartilhados, copie o link ou clique em "Enviar ao cliente" para mandar pelo WhatsApp. O cliente vê a arte sem precisar de conta.',
    destino: 'LINKS',
  },
  {
    publico: 'DESIGNER',
    pergunta: 'Meu cliente não consegue comentar',
    resposta: 'O link nasce como "Apenas visualizar". Em Links compartilhados, abra o menu do link e marque "Revisar e comentar". O link continua o mesmo.',
    destino: 'LINKS',
  },
  {
    publico: 'DESIGNER',
    pergunta: 'O link expirou',
    resposta: 'O link vale 7 dias, se você não mudar o prazo na criação. Em Links compartilhados, abra o menu dele e escolha adiar 7 ou 30 dias, ou tirar a validade.',
    destino: 'LINKS',
  },
  {
    publico: 'DESIGNER',
    pergunta: 'Mandei o link para a pessoa errada',
    resposta: 'Em Links compartilhados, abra o menu do link e escolha "Revogar". Quem tiver o endereço não abre mais.',
    destino: 'LINKS',
  },
  {
    publico: 'DESIGNER',
    pergunta: 'Como peço a aprovação?',
    resposta: 'Mandar o link não pede aprovação sozinho. Abra o projeto, vá na aba Aprovação e clique em "Solicitar aprovação". O cliente é avisado e decide.',
    destino: 'PROJETOS',
  },
  {
    publico: 'DESIGNER',
    pergunta: 'O cliente não respondeu, ou recebeu o link e não aprovou',
    resposta: 'Abra o projeto, na aba Aprovação. Se você só mandou o link, clique em "Solicitar aprovação": o link sozinho não pede nada. Se já pediu, clique em "Enviar lembrete".',
    destino: 'PROJETOS',
  },
  {
    publico: 'DESIGNER',
    pergunta: 'O cliente pediu ajuste. E agora?',
    resposta: 'Abra a arte, clique em "Nova versão" e suba o arquivo novo. Dá para marcar quais comentários essa versão resolve. As versões antigas continuam guardadas. Depois, solicite a aprovação da nova versão.',
    destino: 'ARTES',
  },
  {
    publico: 'DESIGNER',
    pergunta: 'Posso aprovar no lugar do cliente?',
    resposta: 'Não. A decisão é dele e fica registrada com data e hora.',
  },
  {
    publico: 'DESIGNER',
    pergunta: 'Onde vejo os comentários?',
    resposta: 'Em Feedbacks estão os comentários de todos os projetos. Ali você responde, marca como resolvido ou cria uma tarefa.',
    destino: 'FEEDBACKS',
  },
  {
    publico: 'DESIGNER',
    pergunta: 'Não consigo excluir um projeto',
    resposta: 'Projeto com arte ou tarefa não pode ser excluído. Se ele não vai continuar, abra o projeto e use "Cancelar projeto" no menu de ações.',
    destino: 'PROJETOS',
  },
  {
    publico: 'CLIENTE',
    pergunta: 'Recebi um link. Preciso criar conta?',
    resposta: 'Para ver a arte, não. Para comentar ou aprovar, clique em "Receber meu código" e digite os 6 números que chegam no seu e-mail. Sem senha.',
  },
  {
    publico: 'CLIENTE',
    pergunta: 'O código não chegou',
    resposta: 'Olhe o spam. Depois de 1 minuto dá para pedir outro. O código vale 10 minutos. Se o e-mail que aparece não é o seu, avise quem te mandou a arte para corrigir.',
  },
  {
    publico: 'CLIENTE',
    pergunta: 'Aparece "Esta conta entra com senha"',
    resposta: 'Seu e-mail já tem uma conta com senha. Clique em "Entrar com senha". Se não lembrar, use "Esqueci minha senha".',
  },
  {
    publico: 'CLIENTE',
    pergunta: 'Como comento?',
    resposta: 'Abra a arte, clique em "Comentar" e depois no ponto da arte que você quer mostrar. Também dá para gravar um áudio de até 2 minutos.',
  },
  {
    publico: 'CLIENTE',
    pergunta: 'Não aparece onde comentar',
    resposta: 'O link pode estar só para visualizar. Peça ao designer para liberar os comentários; o link continua o mesmo.',
  },
  {
    publico: 'CLIENTE',
    pergunta: 'Como aprovo?',
    resposta: 'Abra a arte e clique em "Amei, aprovado!". Sua decisão fica registrada com data e hora. Se o botão não aparece, o designer ainda não pediu a aprovação.',
    destino: 'DASHBOARD',
  },
  {
    publico: 'CLIENTE',
    pergunta: 'Quero mudar alguma coisa',
    resposta: 'Clique em "Pedir um ajuste" e conte o que precisa mudar. O designer recebe e envia uma nova versão.',
    destino: 'DASHBOARD',
  },
  {
    publico: 'CLIENTE',
    pergunta: 'Onde vejo o que está me esperando?',
    resposta: 'No Dashboard. O que precisa da sua resposta aparece em cima.',
    destino: 'DASHBOARD',
  },
  {
    publico: 'CLIENTE',
    pergunta: 'O link não abre',
    resposta: `- "Expirou" ou "foi desativado": peça um link novo ao designer.
- "Não encontramos esta arte": confira se o link foi copiado inteiro.
- "Não conseguimos abrir agora": o problema é nosso. Tente de novo em alguns instantes.`,
  },
  {
    publico: 'CLIENTE',
    pergunta: 'Como chamo outro designer para o VIU?',
    resposta: 'No Dashboard, clique em "Chamar designer" e mande o link pelo WhatsApp. Cada link serve para um designer. Quem aceitar recebe seu nome e contato.',
    destino: 'DASHBOARD',
  },
  {
    publico: 'TODOS',
    pergunta: 'Como troco minha senha?',
    resposta: 'Em Perfil, na parte Segurança, clique em "Alterar senha".',
    destino: 'PERFIL',
  },
  {
    publico: 'TODOS',
    pergunta: 'Como protejo minha conta?',
    resposta: 'Em Configurações, ative a autenticação de dois fatores (2FA). Guarde os códigos de backup.',
    destino: 'CONFIGURACOES',
  },
  {
    publico: 'TODOS',
    pergunta: 'Como excluo minha conta?',
    resposta: 'Em Configurações, em "Zona de perigo". É definitivo: você perde o acesso na hora.',
    destino: 'CONFIGURACOES',
  },
  {
    publico: 'TODOS',
    pergunta: 'Como falo com uma pessoa?',
    resposta: 'Posso abrir um chamado para você. A resposta chega aqui no VIU, em Ajuda.',
    destino: 'AJUDA',
  },
]

/** Telas do menu do designer que o cliente não tem. */
const SO_DO_DESIGNER: readonly Destino[] = ['PROJETOS', 'ARTES', 'LINKS', 'FEEDBACKS']

export function guiaPara(publico: Publico): EntradaDoGuia[] {
  return GUIA.filter((e) => e.publico === 'TODOS' || e.publico === publico)
}

export function destinosDe(publico: Publico): Destino[] {
  return DESTINOS.filter((d) => publico === 'DESIGNER' || !SO_DO_DESIGNER.includes(d))
}
