// robo-mensagens.js — Modelos do CRM + motor de variação combinatória do robô.
//
// Os 14 MODELOS abaixo são cópia fiel dos modelos do CRM (public/index.html,
// linhas ~2856-2870), com os mesmos placeholders {nome}, {interesse}, {valor}.
//
// MOTOR DE VARIAÇÃO (regra do Fernando: 800 variantes diferentes por etapa):
//   Cada etapa de envio tem 4 slots (abertura, ângulo, pergunta, chamada) e a
//   mensagem é a combinação de um item de cada slot. O número de variantes
//   únicas da etapa é o PRODUTO dos tamanhos dos slots, sempre >= 800:
//     - form (primeiro contato): 6 saudações x 4 apresentações x 10 filtros x 6 chamadas = 1440
//     - demais etapas: 10 aberturas x 5 ângulos x 6 perguntas x 6 chamadas = 1800
//   Os slots de abertura, pergunta e chamada são compartilhados entre as
//   etapas; o slot de ÂNGULO é específico de cada etapa (é ele que dá o tom
//   da etapa: patrimônio, contemplação, grupo novo, encerramento etc.), então
//   nenhuma variante se repete entre etapas diferentes.
//
// CONTROLE GLOBAL (ajuste do Fernando: variar também ENTRE leads diferentes):
//   A variante é identificada por uma CHAVE ("etapa:a-b-c-d", os índices dos
//   slots), não pelo texto preenchido. O robô registra cada variante enviada
//   num registro GLOBAL em robo.json (variantesUsadasGlobal[etapa][chave] =
//   { leadId, ts, data }), com data e hora, e ao escolher a mensagem prefere
//   variantes que ainda não foram usadas por NINGUÉM. Com 800+ variantes por
//   etapa e o limite de 20 envios/dia, uma etapa fica 40 dias sem repetir
//   variante. A regra por lead continua valendo: como todo envio é registrado
//   globalmente, uma variante já enviada a um lead nunca volta para ele
//   enquanto houver variante nova, e a escolha também consulta a lista do
//   próprio lead (variantesUsadas por lead).
//
// REGRAS DE MENSAGEM (Fernando): nunca pedir desculpas; nunca vender o
// consórcio como "guardar dinheiro"; sempre como produto, investimento e
// construção de patrimônio (carta contemplada pode ser vendida, imóvel pode
// gerar aluguel); sempre com o contexto real do lead (nome, interesse, valor).
// Saudação e apresentação completa só no primeiro contato (etapa form).
// Depois disso é follow-up de retomada, sem se apresentar de novo, sem dois
// pontos no texto de venda e perguntando do momento da pessoa quando couber.

const crypto = require('crypto');

// ---------- Os 14 modelos do CRM (cópia fiel de public/index.html) ----------
const MODELOS = [
  { cat: 'Apresentação', tit: 'Primeiro contato', txt: 'Olá, {nome}! Aqui é o Fernando Mattos, especialista em consórcios e representante Servopa. Vi o seu interesse em {interesse} e queria entender melhor o que você está buscando, para te mostrar como o consórcio pode funcionar no seu caso.' },
  { cat: 'Apresentação', tit: 'Apresentação e objetivo', txt: 'Olá, {nome}! Sou o Fernando Mattos, especialista em consórcios e representante Servopa. Trabalho com planejamento de patrimônio através do consórcio, e queria conversar com você sobre o seu objetivo com {interesse}. Quando seria um bom momento para falarmos?' },
  { cat: 'Validação de interesse', tit: 'Uso próprio ou investimento?', txt: '{nome}, só para eu direcionar a simulação certa para você, o seu objetivo com {interesse} é para uso próprio, como investimento, ou os dois? E o crédito ideal seria perto de {valor}?' },
  { cat: 'Validação de interesse', tit: 'Nível de conhecimento', txt: 'Olá, {nome}! Antes de montar a proposta, me confirma uma coisa, você já conhece o consórcio ou é a primeira vez que avalia? Assim eu explico no nível certo e já deixo a simulação de {valor} pronta para você.' },
  { cat: 'Validação de interesse', tit: 'Confirmar valor e objetivo', txt: '{nome}, o crédito de {valor} para {interesse} continua sendo o que você tem em mente? Se o valor ou o prazo mudou, me fala que eu ajusto a simulação antes de te enviar.' },
  { cat: 'Explicando o consórcio', tit: 'Como funciona', txt: '{nome}, o consórcio é um produto de planejamento, um grupo de pessoas contribui mensalmente e, a cada mês, alguns participantes são contemplados com a carta de crédito de {valor} para {interesse}. Você pode ser contemplado por sorteio ou ofertando um lance, e usa o crédito quando for contemplado.' },
  { cat: 'Explicando o consórcio', tit: 'Consórcio como investimento', txt: 'Uma coisa importante, {nome}, o consórcio não é só uma forma de comprar. A carta contemplada é um ativo, ela pode ser vendida, e o crédito pode virar um imóvel que gera renda. É por isso que eu trabalho o consórcio como investimento e construção de patrimônio, não só como compra.' },
  { cat: 'Explicando o consórcio', tit: 'Sem juros, com parcelas claras', txt: '{nome}, no consórcio de {interesse} você não paga juros, paga taxa de administração, e a parcela é calculada sobre o crédito de {valor}. Posso te mostrar na simulação como ficam a parcela reduzida antes da contemplação e a parcela depois dela, sem compromisso.' },
  { cat: 'Simulação e proposta', tit: 'Proposta pronta', txt: '{nome}, montei a simulação para o crédito de {valor} em {interesse}. Te envio a proposta com os grupos, as parcelas e o lance estimado. Quer que eu explique ponto a ponto ou prefere olhar primeiro e depois falarmos?' },
  { cat: 'Simulação e proposta', tit: 'Enviar proposta e revisar juntos', txt: 'Olá, {nome}! A proposta para {valor} em {interesse} está pronta. Separei os grupos com as melhores condições de parcela e lance para o seu objetivo. Posso te enviar agora e marcarmos uma conversa rápida para revisar juntos?' },
  { cat: 'Follow-up sem retorno', tit: 'Retomar a conversa', txt: 'Olá, {nome}! Passando para retomar nossa conversa sobre {interesse}. A simulação de {valor} continua valendo, e os grupos mudam de condição ao longo do mês. Quer que eu atualize os números para você?' },
  { cat: 'Follow-up sem retorno', tit: 'Ajustar crédito ou prazo', txt: '{nome}, sei que a rotina aperta. Quando você tiver um momento, me diz se o plano de {valor} para {interesse} ainda faz sentido, ou se prefere que eu ajuste o crédito ou o prazo. Fico à disposição.' },
  { cat: 'Reunião', tit: 'Marcar conversa de 15 minutos', txt: 'Olá, {nome}! Que tal marcarmos uma conversa rápida, de 15 minutos, para revisar a proposta de {valor} para {interesse}? Eu te mostro os grupos e as parcelas, e você tira todas as dúvidas. Qual dia e horário funcionam melhor para você?' },
  { cat: 'Reunião', tit: 'Confirmar horário', txt: '{nome}, para a nossa reunião sobre {interesse}, já deixo a simulação de {valor} separada. É uma conversa direta, sem compromisso, a ideia é você sair dela sabendo exatamente como o consórcio funcionaria no seu caso. Me confirma o melhor horário.' },
];

// ---------- Preenchimento de placeholders ----------
function primeiroNome(lead) {
  return ((lead && lead.nome) || '').trim().split(' ')[0] || 'tudo bem';
}
function valorTexto(lead) {
  if (lead && lead.valor !== undefined && lead.valor !== null && String(lead.valor).trim() !== '') {
    const n = Number(String(lead.valor).replace(/\./g, '').replace(',', '.'));
    if (!Number.isNaN(n) && n > 0) return 'R$ ' + n.toLocaleString('pt-BR', { maximumFractionDigits: 0 });
    return 'R$ ' + String(lead.valor).trim();
  }
  return 'o crédito que você está avaliando';
}
function preencher(txt, lead) {
  const nome = primeiroNome(lead);
  const inter = (lead && lead.interesse) || 'consórcio';
  const valor = valorTexto(lead);
  return String(txt).replace(/\{nome\}/g, nome).replace(/\{interesse\}/g, inter).replace(/\{valor\}/g, valor);
}

// ---------- Regras de mensagem: termos proibidos ----------
const TERMOS_PROIBIDOS = ['desculp', 'guardar dinheiro', 'juntar dinheiro', 'guardando dinheiro', 'poupar dinheiro', 'pode ficar tranquilo', 'fique tranquila', 'passa pela minha mão'];
function contemProibido(texto) {
  const t = String(texto || '').toLowerCase();
  return TERMOS_PROIBIDOS.filter((p) => t.includes(p));
}

// ---------- Slots compartilhados ----------
// Aberturas de FOLLOW-UP, usadas em todas as etapas depois do primeiro
// contato. Nenhuma se apresenta de novo: a saudação e a apresentação
// completa já foram na etapa form. Aqui é retomada de conversa.
const ABERTURAS = [
  'Fala, {nome}! Passando para retomar nossa conversa.',
  '{nome}, voltei aqui porque lembrei do seu plano.',
  'Oi, {nome}! Como está o seu momento para tirar esse plano do papel?',
  '{nome}, tudo bem? Queria saber como você está vendo esse projeto hoje.',
  'Fala, {nome}! Retomando o que a gente começou a conversar.',
  '{nome}, passei aqui para dar sequência no seu plano.',
  'Oi, {nome}! Me conta como está o seu momento agora.',
  '{nome}, voltei com uma atualização para o seu caso.',
  'Fala, {nome}! Queria retomar contigo sem enrolação.',
  '{nome}, tudo certo? Segui pensando no melhor caminho para você.',
];
const PERGUNTAS = [
  'Quer que eu atualize os números para o seu momento de hoje?',
  'Faz sentido revisarmos juntos o melhor grupo para o seu objetivo?',
  'Me diz se esse plano ainda está nos seus objetivos.',
  'Qual o melhor momento para falarmos com calma?',
  'Quer que eu te envie a simulação atualizada?',
  'Posso te mostrar como ficam a parcela reduzida e a parcela depois da contemplação?',
];
const CHAMADAS = [
  'Me responde aqui quando puder, que eu monto a simulação para você.',
  'Pode me responder por aqui mesmo.',
  'Quando tiver um minutinho, me responde aqui.',
  'É só me responder nesta conversa.',
  'Me chama aqui quando for melhor para você.',
  'Responde aqui que eu já deixo tudo pronto para você.',
];

// ---------- Ângulos específicos de cada etapa (o tom da etapa) ----------
const ANGULOS = {
  insta: [
    'Você demonstrou interesse em {interesse} e eu não queria deixar esse plano parado. Como está o seu momento para avançar?',
    'Retomando o seu interesse em {interesse}, o consórcio pode ser o caminho para construir patrimônio com parcela planejada e estratégia de contemplação.',
    'Desde o nosso primeiro contato, segui olhando os grupos de {interesse} pensando no seu caso e no crédito de {valor}.',
    'A carta de {valor} para {interesse} pode virar um ativo de verdade, contemplada ela pode ser vendida ou virar imóvel gerando renda.',
    'O ponto que muda o jogo é escolher o grupo certo para o seu objetivo, inclusive grupo que contempla mais rápido pelo lance de fidelidade quando fizer sentido.',
  ],
  whats5: [
    'Passando para retomar nossa conversa sobre {interesse}, a simulação de {valor} continua valendo.',
    'Os grupos de {interesse} mudam de condição ao longo do mês, e vale revisar os números de {valor}.',
    'O consórcio de {interesse} é uma forma de construir patrimônio, o crédito contemplado pode virar um imóvel que gera renda.',
    'A carta de {valor} para {interesse}, quando contemplada, é um ativo que pode ser vendido.',
    'Sem juros e com parcelas planejadas, o plano de {valor} para {interesse} cabe no seu ritmo.',
  ],
  whats2: [
    'Tivemos contemplações recentes nos grupos de {interesse}, e o plano de {valor} segue com boas condições.',
    'Abriu grupo novo de {interesse}, e eu já separei a simulação de {valor} para você comparar.',
    'Queria só confirmar com você se o plano de {valor} para {interesse} ainda faz sentido?',
    'A condição dos grupos de {interesse} mudou esta semana, e a simulação de {valor} ficou ainda mais interessante.',
    'Antes de encerrar o acompanhamento por aqui, queria te mostrar os números atualizados de {valor} para {interesse}.',
  ],
  reaq: [
    'Passou um tempo desde nossa última conversa, e os grupos de {interesse} tiveram novidades.',
    'Tem grupo novo de {interesse} com condições diferentes, e lembrei do seu plano de {valor}.',
    'As contemplações nos grupos de {interesse} andaram bem neste mês.',
    'Revisei a simulação de {valor} para {interesse} com as condições atuais e vale a pena você ver.',
    'O mercado de {interesse} segue aquecido, e o consórcio continua sendo uma porta de entrada planejada.',
  ],
  reaq2: [
    'Esta é uma das últimas vezes que te procuro sobre {interesse}, e queria deixar a simulação de {valor} atualizada com você.',
    'Se o plano de {valor} para {interesse} ainda estiver nos seus planos, vale revisar os números agora.',
    'Deixo aqui um resumo direto, crédito de {valor} para {interesse}, sem juros, com parcela planejada.',
    'O consórcio de {interesse} pode ser o passo que faltava no seu planejamento de patrimônio.',
    'Quando fizer sentido para você, a proposta de {valor} para {interesse} já está pronta.',
  ],
  ultima: [
    'Vou encerrar meu acompanhamento por aqui, mas a porta fica aberta quando fizer sentido para você.',
    'Não quero te incomodar, então deixo aqui minha última mensagem sobre {interesse}.',
    'Se o plano de {valor} para {interesse} voltar a fazer sentido, é só me chamar.',
    'Fico à disposição para quando você quiser retomar a conversa sobre {interesse}.',
    'O atendimento fica por aqui, mas a simulação de {valor} para {interesse} continua valendo se você quiser.',
  ],
  proposta: [
    'A proposta de {valor} para {interesse} já está pronta, com os grupos e as parcelas.',
    'Montei a simulação para o crédito de {valor} em {interesse} e separei os grupos com as melhores condições.',
    'Revisei os números da proposta de {valor} para {interesse} e ficou bem interessante.',
    'A proposta que te enviei de {valor} para {interesse} segue válida, e posso explicar ponto a ponto.',
    'Deixei a proposta de {valor} para {interesse} separada para revisarmos juntos.',
  ],
  digital: [
    'O contrato do seu consórcio de {interesse} está aguardando a assinatura digital.',
    'Falta só a sua assinatura para avançarmos com o plano de {valor} para {interesse}.',
    'Te enviei o link da assinatura digital do contrato de {interesse}.',
    'Assim que você assinar, a gente dá sequência no seu plano de {valor}.',
    'A assinatura digital é rápida e você resolve em poucos minutos.',
  ],
  geladeira: [
    'Novidade nos grupos de {interesse} este mês, as condições mudaram e vale conferir.',
    'Tivemos contemplações nos grupos de {interesse} e lembrei do seu plano de {valor}.',
    'O mercado de {interesse} segue movimentado, e o consórcio continua sendo um bom planejamento.',
    'Tem grupo novo de {interesse} com parcelas interessantes para o crédito de {valor}.',
    'Passando com uma atualização rápida dos grupos de {interesse} para você acompanhar.',
  ],
};

// ---------- Etapa "form" (primeiro contato): slots próprios ----------
// A apresentação base é o modelo "Primeiro contato" do CRM, com a saudação
// separada no slot de saudação para não duplicar o "Olá, {nome}!".
const FORM_SAUDACOES = [
  'Olá, {nome}!',
  'Oi, {nome}! Tudo bem?',
  'Fala, {nome}! Tudo certo?',
  'Bom dia, {nome}!',
  '{nome}, tudo bem?',
  '👋 Oi, {nome}!',
];
const FORM_APRESENTACOES = [
  'Aqui é o Fernando Mattos, especialista em consórcios e representante Servopa. Vi o seu interesse em {interesse} e queria entender melhor o que você está buscando, para te mostrar como o consórcio pode funcionar no seu caso.',
  'Sou o Fernando Mattos, especialista em consórcios e representante Servopa. Trabalho com planejamento de patrimônio através do consórcio e queria entender o que você busca com {interesse}.',
  'Aqui é o Fernando Mattos, da Servopa. Eu ajudo pessoas a planejar patrimônio com consórcio, e vi o seu interesse em {interesse}.',
  'Sou especialista em consórcios e representante Servopa, e trabalho o consórcio como investimento e construção de patrimônio, não só como compra.',
];
const FORM_FILTROS = [
  'Para direcionar a simulação certa, qual valor de crédito você busca e o objetivo é investir, comprar, construir, reformar ou comprar um carro? E qual parcela mensal cabe no seu orçamento?',
  'Me confirma três coisas para eu montar a simulação, o valor do crédito, se é para investir ou comprar, e a parcela que cabe no seu bolso.',
  'Qual crédito você tem em mente, e para qual objetivo, investir, comprar, construir, reformar ou carro? E quanto você consegue pagar por mês?',
  'Para eu deixar a proposta no ponto, valor do crédito, objetivo e parcela ideal. Pode me passar esses três?',
  'O que você está buscando, crédito para investir, comprar, construir, reformar ou carro? E qual valor e parcela fazem sentido para você?',
  'Me fala o valor do crédito que você imagina, o objetivo e a parcela mensal que cabe no orçamento, que eu já monto a simulação.',
  'Só para direcionar, o seu plano é para investimento ou uso próprio? E qual valor de crédito e parcela você tem em mente?',
  'Qual valor de carta você está avaliando, e a parcela mensal ideal seria em torno de quanto?',
  'Me conta seu objetivo com o consórcio e o valor do crédito, que eu preparo a simulação com a parcela que cabe para você.',
  'Para começar, quanto de crédito, para qual objetivo, e qual parcela mensal? Com isso eu monto tudo para você.',
];

// ---------- Configuração das etapas do motor ----------
// slots: arrays na ordem [abertura, ângulo, pergunta, chamada] (form usa
// [saudação, apresentação, filtro, chamada]). total = produto dos tamanhos.
const ETAPAS_VARIACAO = {
  form: { nome: 'Formulário (primeiro contato)', slots: [FORM_SAUDACOES, FORM_APRESENTACOES, FORM_FILTROS, CHAMADAS] },
  insta: { nome: 'Insta/Face', slots: [ABERTURAS, ANGULOS.insta, PERGUNTAS, CHAMADAS] },
  whats5: { nome: 'WhatsApp 5x', slots: [ABERTURAS, ANGULOS.whats5, PERGUNTAS, CHAMADAS] },
  whats2: { nome: 'WhatsApp 2x', slots: [ABERTURAS, ANGULOS.whats2, PERGUNTAS, CHAMADAS] },
  reaq: { nome: 'Reaquecimento', slots: [ABERTURAS, ANGULOS.reaq, PERGUNTAS, CHAMADAS] },
  reaq2: { nome: 'Reaquecimento 2', slots: [ABERTURAS, ANGULOS.reaq2, PERGUNTAS, CHAMADAS] },
  ultima: { nome: 'Última tentativa', slots: [ABERTURAS, ANGULOS.ultima, PERGUNTAS, CHAMADAS] },
  proposta: { nome: 'Follow-up de proposta', slots: [ABERTURAS, ANGULOS.proposta, PERGUNTAS, CHAMADAS] },
  digital: { nome: 'Lembrete de assinatura', slots: [ABERTURAS, ANGULOS.digital, PERGUNTAS, CHAMADAS] },
  geladeira: { nome: 'Nutrição da Geladeira', slots: [ABERTURAS, ANGULOS.geladeira, PERGUNTAS, CHAMADAS] },
};

function totalCombinacoes(etapa) {
  const cfg = ETAPAS_VARIACAO[etapa];
  if (!cfg) return 0;
  return cfg.slots.reduce((acc, s) => acc * s.length, 1);
}

function resumoCombinacoes() {
  const out = {};
  for (const k of Object.keys(ETAPAS_VARIACAO)) {
    out[k] = { nome: ETAPAS_VARIACAO[k].nome, slots: ETAPAS_VARIACAO[k].slots.map((s) => s.length), total: totalCombinacoes(k) };
  }
  return out;
}

// Decodifica um índice (0..total-1) nos índices de cada slot (base mista).
function indiceParaSlots(etapa, indice) {
  const cfg = ETAPAS_VARIACAO[etapa];
  if (!cfg) return null;
  const idxs = new Array(cfg.slots.length);
  let resto = indice;
  for (let i = cfg.slots.length - 1; i >= 0; i--) {
    const n = cfg.slots[i].length;
    idxs[i] = resto % n;
    resto = Math.floor(resto / n);
  }
  return idxs;
}

function chaveDaVariante(etapa, indice) {
  const idxs = indiceParaSlots(etapa, indice);
  if (!idxs) return null;
  return etapa + ':' + idxs.join('-');
}

function textoDaVariante(etapa, indice, lead) {
  const cfg = ETAPAS_VARIACAO[etapa];
  if (!cfg) return null;
  const idxs = indiceParaSlots(etapa, indice);
  if (!idxs) return null;
  const partes = cfg.slots.map((slot, i) => slot[idxs[i]]);
  return preencher(partes.join(' '), lead);
}

// Enumera TODAS as variantes de uma etapa para um lead (usado nos testes).
function todasAsVariantes(etapa, lead) {
  const total = totalCombinacoes(etapa);
  const out = [];
  for (let i = 0; i < total; i++) {
    out.push({ chave: chaveDaVariante(etapa, i), texto: textoDaVariante(etapa, i, lead) });
  }
  return out;
}

// PRNG determinístico (mulberry32) + Fisher-Yates, para o baralho do dia.
function baralhoDoDia(etapa, dataHoje) {
  const total = totalCombinacoes(etapa);
  const ordem = [];
  for (let i = 0; i < total; i++) ordem.push(i);
  const seedHex = crypto.createHash('sha256').update(etapa + '|' + dataHoje).digest('hex').slice(0, 8);
  let seed = parseInt(seedHex, 16) >>> 0;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = ordem.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = ordem[i];
    ordem[i] = ordem[j];
    ordem[j] = tmp;
  }
  return ordem;
}

// Escolhe uma variante para um lead, com CONTROLE GLOBAL.
//   registroGlobal: robo.variantesUsadasGlobal[etapa] = { chave: { leadId, ts, data } }
//   usadasLead: array de chaves já enviadas a este lead nesta etapa (ou todas).
//   dataHoje: 'YYYY-MM-DD' (America/Sao_Paulo).
// Ordem de preferência:
//   1. variante nunca usada por ninguém (nem hoje, nem antes) -> origem 'nova'
//   2. variante usada antes, mas não hoje -> origem 'reuso-antigo' (a mais antiga)
//   3. se todas foram usadas hoje (só com >800 envios no dia, impossível com
//      o limite de 20/dia), reusa a mais antiga de hoje -> origem 'reuso-hoje'
// O baralho do dia é o MESMO para todos os leads da etapa naquele dia, então o
// primeiro lead pega a primeira carta livre, o segundo pega a próxima, e dois
// leads nunca recebem a mesma variante no mesmo dia.
function escolherVariante(etapa, lead, registroGlobal, usadasLead, dataHoje) {
  const cfg = ETAPAS_VARIACAO[etapa];
  if (!cfg) return null;
  const globalEtapa = (registroGlobal && registroGlobal[etapa]) || {};
  const usadasDoLead = new Set(usadasLead || []);
  const ordem = baralhoDoDia(etapa, dataHoje);
  for (const indice of ordem) {
    const chave = chaveDaVariante(etapa, indice);
    if (usadasDoLead.has(chave)) continue;
    if (!globalEtapa[chave]) {
      return { chave, texto: textoDaVariante(etapa, indice, lead), origem: 'nova', indice };
    }
  }
  // Nenhuma variante nova: reuso da mais antiga que não foi usada hoje.
  let maisAntiga = null;
  let maisAntigaTs = Infinity;
  for (const indice of ordem) {
    const chave = chaveDaVariante(etapa, indice);
    if (usadasDoLead.has(chave)) continue;
    const reg = globalEtapa[chave];
    if (reg && reg.data !== dataHoje && Date.parse(reg.ts || 0) < maisAntigaTs) {
      maisAntigaTs = Date.parse(reg.ts || 0);
      maisAntiga = { chave, texto: textoDaVariante(etapa, indice, lead), origem: 'reuso-antigo', indice };
    }
  }
  if (maisAntiga) return maisAntiga;
  // Último recurso: todas usadas hoje; pega a mais antiga de hoje.
  for (const indice of ordem) {
    const chave = chaveDaVariante(etapa, indice);
    if (usadasDoLead.has(chave)) continue;
    const reg = globalEtapa[chave];
    if (reg && Date.parse(reg.ts || 0) < maisAntigaTs) {
      maisAntigaTs = Date.parse(reg.ts || 0);
      maisAntiga = { chave, texto: textoDaVariante(etapa, indice, lead), origem: 'reuso-hoje', indice };
    }
  }
  return maisAntiga || { chave: chaveDaVariante(etapa, ordem[0]), texto: textoDaVariante(etapa, ordem[0], lead), origem: 'reuso-hoje', indice: ordem[0] };
}

// Registra o uso de uma variante no registro global e na lista do lead.
// robo: objeto robo.json em memória; persiste quem chama (saveRobo).
function registrarUsoVariante(robo, etapa, chave, leadId, tsISO, dataHoje) {
  robo.variantesUsadasGlobal = robo.variantesUsadasGlobal || {};
  robo.variantesUsadasGlobal[etapa] = robo.variantesUsadasGlobal[etapa] || {};
  robo.variantesUsadasGlobal[etapa][chave] = { leadId, ts: tsISO, data: dataHoje };
  const entry = robo.leads && robo.leads[leadId];
  if (entry) {
    entry.variantesUsadas = entry.variantesUsadas || {};
    entry.variantesUsadas[etapa] = entry.variantesUsadas[etapa] || [];
    if (!entry.variantesUsadas[etapa].includes(chave)) entry.variantesUsadas[etapa].push(chave);
  }
}

// ---------- Conversa: filtro e reunião (perguntas direcionadas, não cadência) ----------
function perguntaFiltro(falta, lead) {
  // falta: { valor:boolean, objetivo:boolean, parcela:boolean } (true = falta)
  const nome = primeiroNome(lead);
  if (falta.objetivo && falta.valor && falta.parcela) {
    return { texto: preencher(FORM_FILTROS[1], lead), foco: 'todos' };
  }
  if (falta.valor && falta.parcela) return { texto: `${nome}, só me confirma o valor do crédito e a parcela mensal que cabe no seu orçamento, que eu já monto a simulação.`, foco: 'valor-parcela' };
  if (falta.valor) return { texto: `${nome}, qual valor de crédito você está buscando? Com o valor eu deixo a simulação pronta para você.`, foco: 'valor' };
  if (falta.objetivo) return { texto: `${nome}, me conta, o seu objetivo com ${((lead && lead.interesse) || 'consórcio')} é investir, comprar, construir, reformar ou comprar um carro?`, foco: 'objetivo' };
  if (falta.parcela) return { texto: `${nome}, qual parcela mensal cabe no seu orçamento hoje? Assim eu monto o plano no valor certo para você.`, foco: 'parcela' };
  return { texto: '', foco: 'completo' };
}

function perguntaReuniao(lead) {
  return preencher(MODELOS[12].txt, lead) + ' Qual dia e horário funcionam melhor para você?';
}

function textoReuniaoConfirmada(lead, diaTexto, horaTexto) {
  return `Perfeito, ${primeiroNome(lead)}! Reunião marcada para ${diaTexto} às ${horaTexto}. Já deixo a simulação de ${valorTexto(lead)} para ${((lead && lead.interesse) || 'consórcio')} separada. Qualquer coisa, me chama por aqui. Até lá!`;
}

module.exports = {
  MODELOS, preencher, primeiroNome, valorTexto, contemProibido, TERMOS_PROIBIDOS,
  ETAPAS_VARIACAO, totalCombinacoes, resumoCombinacoes, indiceParaSlots,
  chaveDaVariante, textoDaVariante, todasAsVariantes, baralhoDoDia,
  escolherVariante, registrarUsoVariante, perguntaFiltro, perguntaReuniao,
  textoReuniaoConfirmada,
};
