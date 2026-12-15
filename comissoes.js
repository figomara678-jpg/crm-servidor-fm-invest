// comissoes.js — Sisteminha de comissões do CRM Consórcio Servopa – Fm Invest
// Regras corrigidas pelo Fernando em 2026-12-14: desconsiderar a regra da
// imagem do Musado sobre 12ª/18ª parcela. O incentivo vem na 4ª parcela
// fechando os 3,5% por venda. Em imóvel, ele recebe na parcela 1, não
// recebe na parcela 2 e volta a receber nas parcelas 3, 4, 5, 6 e 7.
//
// Percentual do crédito por parcela paga pelo cliente:
// - Imóvel: comissão da tabela de 0,5% nas parcelas 1, 3, 4, 5, 6 e 7,
//   sem comissão na parcela 2, somando 3,0%, mais incentivo de 0,5% na 4ª
//   parcela. Total 3,5%.
// - Móvel: comissão de 1,0% nas parcelas 1, 3 e 5, somando 3,0%, mais
//   incentivo de 0,5% na 4ª parcela. Total 3,5%, sem parcela 10ª.
// - Calendário oficial Servopa de emissão do relatório em 2026, enviado por
//   Fernando em 2026-12-14, sempre de manhã e também dia de enviar a nota
//   fiscal. Pagamento do cliente até a véspera da emissão entra nesse
//   relatório, por exemplo pagamento em 16/12 entra no relatório mensal de
//   21/12/2026. O crédito em conta continua só estimado, usando a defasagem
//   observada de 6 dias depois do relatório, sem data oficial de crédito.
// - Para anos sem calendário oficial, como 2027, os dias de relatório são
//   estimativa editável em REGRAS.diasFechamentoComissao e na configuração,
//   sempre sinalizados como estimados, nunca como oficiais.
// - Parcela reduzida Flex: metade do total de 3,5% no fluxo normal, tabela
//   e incentivo pela metade, e a outra metade retida até o faturamento do
//   bem. Premissa visível e fácil de ajustar em REGRAS.fatorReduzida.
// - Incentivo que fecha os 3,5%: 0,5% na 4ª parcela, apurado no fim do mês
//   da parcela e agrupado no relatório mensal oficial seguinte quando esse
//   relatório existe no calendário de 2026. Sem relatório mensal oficial
//   seguinte, como na virada para 2027, mantém o fechamento estimado de fim
//   de mês. As faixas verde, azul, marrom e preta continuam como
//   botões e metas do Musado e o percentual e a parcela do incentivo são
//   editáveis por faixa, sem recriar recebimento em 12ª ou 18ª parcela.
//   Faixa amarela não recebe incentivo.
// - Sem recebimento futuro programado até 2028 pela regra antiga: a agenda
//   futura vai até a 7ª parcela de imóvel e a 5ª de móvel, salvo a metade
//   retida aguardando faturamento, fora da previsão mensal.
const REGRAS = {
  diaRecebimento: 8,
  diasFechamentoComissao: [8, 24],
  diasCreditoAposFechamento: 6,
  diasCreditoAposIncentivo: 6,
  fatorReduzida: 0.5,
  taxaIncentivo: 0.005,
  parcelaIncentivo: 4,
  tabela: {
    imovel: [
      { parcela: 1, taxa: 0.005 },
      { parcela: 3, taxa: 0.005 },
      { parcela: 4, taxa: 0.005 },
      { parcela: 5, taxa: 0.005 },
      { parcela: 6, taxa: 0.005 },
      { parcela: 7, taxa: 0.005 },
    ],
    automovel: [
      { parcela: 1, taxa: 0.01 },
      { parcela: 3, taxa: 0.01 },
      { parcela: 5, taxa: 0.01 },
    ],
  },
};
// Cronograma Comercial Servopa, calendário de emissão do relatório em 2026,
// horário manhã. Cada mês tem relatório quinzena e relatório mensal.
const CALENDARIO_OFICIAL = {
  2026: {
    1: { quinzena: 12, mensal: 22 },
    2: { quinzena: 5, mensal: 20 },
    3: { quinzena: 10, mensal: 23 },
    4: { quinzena: 9, mensal: 24 },
    5: { quinzena: 8, mensal: 21 },
    6: { quinzena: 10, mensal: 23 },
    7: { quinzena: 10, mensal: 23 },
    8: { quinzena: 10, mensal: 21 },
    9: { quinzena: 11, mensal: 24 },
    10: { quinzena: 8, mensal: 22 },
    11: { quinzena: 11, mensal: 25 },
    12: { quinzena: 9, mensal: 21 },
  },
};
const VERSAO_REGRAS = 'calendario-oficial-2026-pravato-11-09-2026-12-15';
const VERSAO_REGRAS_ANTERIOR = 'calendario-oficial-2026-antigos-recebidos-2026-12-15';
const VERSOES_REGRAS_INCENTIVO_4A = [
  VERSAO_REGRAS,
  VERSAO_REGRAS_ANTERIOR,
  'calendario-oficial-2026-incentivo-4a-sem-duplicar-2026-12-15',
  'calendario-oficial-2026-incentivo-4a-2026-12-14',
  'musado-imovel-sem-2a-incentivo-4a-2026-12-14',
  'musado-incentivo-4a-2026-12-14',
];

// Faixas do Programa Musado: botões e metas. Incentivo padrão de 0,5% na
// 4ª parcela em todas, editável por faixa sem recriar 12ª ou 18ª parcela.
const FAIXAS = [
  { id: 'verde', nome: 'Faixa verde', cor: '#1E9E4A', metaVendaImovel: 250000, retencaoImovel36m: 0.60, parcelasPagasPct: 0.60, metaVendaMovel: 150000, retencaoMovel18m: 0.79, tempoParceriaMeses: 0, taxaIncentivo: 0.005, parcelaIncentivo: 4 },
  { id: 'azul', nome: 'Faixa azul', cor: '#1D5FBF', metaVendaImovel: 500000, retencaoImovel36m: 0.65, parcelasPagasPct: 0.65, metaVendaMovel: 300000, retencaoMovel18m: 0.84, tempoParceriaMeses: 6, taxaIncentivo: 0.005, parcelaIncentivo: 4 },
  { id: 'marrom', nome: 'Faixa marrom', cor: '#7A4A21', metaVendaImovel: 600000, retencaoImovel36m: 0.70, parcelasPagasPct: 0.70, metaVendaMovel: 400000, retencaoMovel18m: 0.89, tempoParceriaMeses: 12, taxaIncentivo: 0.005, parcelaIncentivo: 4 },
  { id: 'preta', nome: 'Faixa preta', cor: '#111111', metaVendaImovel: 700000, retencaoImovel36m: 0.75, parcelasPagasPct: 0.75, metaVendaMovel: 500000, retencaoMovel18m: 0.94, tempoParceriaMeses: 18, taxaIncentivo: 0.005, parcelaIncentivo: 4 },
];
function numeroValido(v, padrao, min, max) {
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : padrao;
}
function taxaValida(v, padrao) { return numeroValido(v, padrao, 0, 1); }
function normalizarConfigComissoes(input) {
  const cfg = input && typeof input === 'object' ? input : {};
  // Configuração anterior à correção do incentivo carrega a regra da
  // imagem, 5ª, 3ª, 2ª parcela e percentuais por faixa. Na migração ele é
  // substituído por 0,5% na 4ª, preservando metas e demais dados da faixa.
  // A versão imediatamente anterior já tinha incentivo na 4ª, então suas
  // edições manuais são preservadas ao migrar só a tabela de imóvel.
  const regraAtual = VERSOES_REGRAS_INCENTIVO_4A.includes(cfg.versaoRegras);
  const faixasIn = cfg.faixas && typeof cfg.faixas === 'object' ? cfg.faixas : {};
  const faixas = {};
  for (const f of FAIXAS) {
    const atual = faixasIn[f.id] && typeof faixasIn[f.id] === 'object' ? faixasIn[f.id] : {};
    faixas[f.id] = {
      id: f.id, nome: f.nome, cor: f.cor,
      metaVendaImovel: numeroValido(atual.metaVendaImovel, f.metaVendaImovel, 0, 100000000),
      retencaoImovel36m: taxaValida(atual.retencaoImovel36m, f.retencaoImovel36m),
      parcelasPagasPct: taxaValida(atual.parcelasPagasPct, f.parcelasPagasPct),
      metaVendaMovel: numeroValido(atual.metaVendaMovel, f.metaVendaMovel, 0, 100000000),
      retencaoMovel18m: taxaValida(atual.retencaoMovel18m, f.retencaoMovel18m),
      tempoParceriaMeses: Math.round(numeroValido(atual.tempoParceriaMeses, f.tempoParceriaMeses, 0, 600)),
      taxaIncentivo: regraAtual ? taxaValida(atual.taxaIncentivo, f.taxaIncentivo) : f.taxaIncentivo,
      parcelaIncentivo: regraAtual ? Math.round(numeroValido(atual.parcelaIncentivo, f.parcelaIncentivo, 1, 60)) : f.parcelaIncentivo,
      observacao: typeof atual.observacao === 'string'
        && !atual.observacao.includes('calibrado pela imagem')
        && atual.observacao !== 'Incentivo de 0,5% na 4ª parcela fechando 3,5%, regra corrigida pelo Fernando em 2026-12-14.'
        ? atual.observacao
        : 'Imóvel sem comissão na parcela 2. Incentivo de 0,5% na 4ª parcela fechando 3,5%, regra corrigida pelo Fernando em 2026-12-14.',
      aguardandoMusado: false,
    };
  }
  const faixaAtual = FAIXAS.some((f) => f.id === cfg.faixaAtual) ? cfg.faixaAtual : 'verde';
  const calIn = cfg.calendario && typeof cfg.calendario === 'object' ? cfg.calendario : {};
  const diasFechamento = Array.isArray(calIn.diasFechamentoComissao)
    ? calIn.diasFechamentoComissao.map((d) => Math.round(Number(d))).filter((d) => d >= 1 && d <= 28)
    : [];
  const diasEstimados = diasFechamento.length
    ? [...new Set(diasFechamento)].sort((a, b) => a - b)
    : [...REGRAS.diasFechamentoComissao];
  const calendario = {
    // Nome antigo mantido por compatibilidade: estes dias só valem como
    // estimativa editável em anos sem calendário oficial, como 2027.
    diasFechamentoComissao: diasEstimados,
    diasRelatorioEstimado: diasEstimados,
    calendarioOficial: JSON.parse(JSON.stringify(CALENDARIO_OFICIAL)),
    anosCalendarioOficial: Object.keys(CALENDARIO_OFICIAL).map(Number),
    periodoRelatorioOficial: 'manhã',
    diasCreditoAposFechamento: Math.round(numeroValido(calIn.diasCreditoAposFechamento, REGRAS.diasCreditoAposFechamento, 0, 60)),
    diasCreditoAposIncentivo: Math.round(numeroValido(calIn.diasCreditoAposIncentivo, REGRAS.diasCreditoAposIncentivo, 0, 60)),
  };
  return { faixaAtual, faixas, calendario, versaoRegras: VERSAO_REGRAS, avisoFaixaAmarela: 'Faixa amarela não recebe incentivo.' };
}
function regrasDaFaixa(config) {
  const cfg = normalizarConfigComissoes(config);
  return cfg.faixas[cfg.faixaAtual];
}
function tabelaDaVenda(venda) {
  return REGRAS.tabela[venda.segmento].map((item) => ({ parcela: item.parcela, taxa: item.taxa }));
}

function arredondar(v) { return Math.round(Number(v || 0) * 100) / 100; }

function parseDataISO(s) {
  const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  return { ano: Number(m[1]), mes: Number(m[2]), dia: Number(m[3]) };
}
function iso(ano, mes, dia) {
  return ano + '-' + String(mes).padStart(2, '0') + '-' + String(dia).padStart(2, '0');
}
// Dia de recebimento `offset` meses depois do mês da data base.
function dataRecebimento(dataBaseISO, offsetMeses, diaRecebimento) {
  const d = parseDataISO(dataBaseISO);
  if (!d) return null;
  const total = (d.ano * 12 + (d.mes - 1)) + offsetMeses;
  const ano = Math.floor(total / 12);
  const mes = (total % 12) + 1;
  const ultimoDia = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
  return iso(ano, mes, Math.min(diaRecebimento || REGRAS.diaRecebimento, ultimoDia));
}
// Próxima data de recebimento depois do faturamento (dia 8 estritamente depois,
// ou no próprio dia 8 se faturar antes dele no mesmo mês).
function proximaDataRecebimento(dataISO, diaRecebimento) {
  const d = parseDataISO(dataISO);
  if (!d) return null;
  const dia = diaRecebimento || REGRAS.diaRecebimento;
  if (d.dia < dia) return iso(d.ano, d.mes, dia);
  return dataRecebimento(dataISO, 1, dia);
}
function somarDias(dataISO, dias) {
  const d = parseDataISO(dataISO);
  if (!d) return null;
  const dt = new Date(Date.UTC(d.ano, d.mes - 1, d.dia + dias));
  return iso(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}
function somarMeses(dataISO, meses, diaPreferido) {
  const d = parseDataISO(dataISO);
  if (!d) return null;
  const total = (d.ano * 12 + (d.mes - 1)) + meses;
  const ano = Math.floor(total / 12);
  const mes = (total % 12) + 1;
  const ultimoDia = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
  return iso(ano, mes, Math.min(diaPreferido || d.dia, ultimoDia));
}
// Data estimada em que o cliente paga a parcela: a primeira na entrada ou
// venda e as seguintes mês a mês no dia de vencimento, quando conhecido.
function dataPagamentoCliente(venda, parcelaCliente) {
  // Com último pagamento conhecido da base Servopa, ancorar nele: a parcela
  // futura cai tantos meses depois quantas faltam, e a já paga, antes dele.
  if (venda.dataUltimoPagamento && venda.parcelasPagas > 0) {
    return somarMeses(venda.dataUltimoPagamento, parcelaCliente - venda.parcelasPagas);
  }
  if (parcelaCliente <= 1) return venda.dataEntrada || venda.dataVenda;
  return somarMeses(venda.dataVenda, parcelaCliente - 1, venda.diaVencimento || undefined);
}
// Relatórios de um mês: em 2026 valem as datas oficiais quinzena e mensal,
// de manhã. Em ano sem calendário oficial, os dias configurados são só uma
// estimativa editável e vêm sinalizados como estimados.
function relatoriosDoMes(ano, mes, calendario) {
  const cal = calendario || REGRAS;
  const oficialAno = (cal.calendarioOficial || CALENDARIO_OFICIAL)[ano]
    || (cal.calendarioOficial || CALENDARIO_OFICIAL)[String(ano)];
  const oficialMes = oficialAno && (oficialAno[mes] || oficialAno[String(mes)]);
  if (oficialMes) {
    return [
      { data: iso(ano, mes, oficialMes.quinzena), tipoRelatorio: 'quinzena', oficial: true, estimado: false, periodo: 'manhã' },
      { data: iso(ano, mes, oficialMes.mensal), tipoRelatorio: 'mensal', oficial: true, estimado: false, periodo: 'manhã' },
    ];
  }
  const dias = (cal.diasRelatorioEstimado || cal.diasFechamentoComissao || REGRAS.diasFechamentoComissao)
    .map((dia) => Math.round(Number(dia))).filter((dia) => dia >= 1 && dia <= 28);
  const diasValidos = dias.length ? [...new Set(dias)].sort((a, b) => a - b) : [...REGRAS.diasFechamentoComissao];
  return diasValidos.map((dia, indice) => ({
    data: iso(ano, mes, dia),
    tipoRelatorio: indice === diasValidos.length - 1 ? 'mensal' : 'quinzena',
    oficial: false,
    estimado: true,
    periodo: '',
  }));
}
function relatorioMensalDoMes(ano, mes, calendario) {
  return relatoriosDoMes(ano, mes, calendario).find((r) => r.tipoRelatorio === 'mensal') || null;
}
// Próximo relatório depois do pagamento do cliente. Como o pagamento até a
// véspera entra na emissão, a data do relatório precisa ser estritamente
// posterior ao pagamento: pagar em 16/12 entra em 21/12, pagar em 21/12 só
// entra no relatório seguinte.
function proximoRelatorioComissao(dataPagamentoISO, calendario) {
  const d = parseDataISO(dataPagamentoISO);
  if (!d) return null;
  const candidatos = [
    ...relatoriosDoMes(d.ano, d.mes, calendario),
    ...relatoriosDoMes(d.mes === 12 ? d.ano + 1 : d.ano, d.mes === 12 ? 1 : d.mes + 1, calendario),
  ].sort((a, b) => a.data.localeCompare(b.data));
  return candidatos.find((r) => r.data > dataPagamentoISO) || null;
}
function infoRelatorio(relatorio, diasCredito) {
  if (!relatorio) return null;
  const dataCreditoEstimado = somarDias(relatorio.data, diasCredito);
  return {
    dataRelatorio: relatorio.data,
    dataFechamento: relatorio.data,
    dataEnvioNotaFiscal: relatorio.data,
    tipoRelatorio: relatorio.tipoRelatorio,
    relatorioOficial: Boolean(relatorio.oficial),
    relatorioEstimado: Boolean(relatorio.estimado),
    periodoRelatorio: relatorio.periodo || '',
    dataCreditoEstimado,
    data: dataCreditoEstimado,
  };
}
// Comissão: relatório oficial de 2026 ou estimado em ano sem calendário,
// mais a defasagem observada até o crédito estimado em conta.
function infoCreditoComissao(dataPagamentoISO, calendario) {
  const cal = calendario || REGRAS;
  return infoRelatorio(
    proximoRelatorioComissao(dataPagamentoISO, cal),
    cal.diasCreditoAposFechamento ?? REGRAS.diasCreditoAposFechamento);
}
function dataCreditoComissao(dataPagamentoISO, calendario) {
  const info = infoCreditoComissao(dataPagamentoISO, calendario);
  return info ? info.dataCreditoEstimado : null;
}
// Incentivo da 4ª parcela: apurado no fim do mês da parcela e agrupado no
// relatório mensal oficial seguinte quando ele existe no calendário de
// 2026. Na virada para ano sem calendário oficial, mantém o fechamento
// estimado de fim de mês, para não inventar relatório oficial de 2027 nem
// deslocar os valores reconciliados de janeiro e fevereiro só por estimativa.
function infoCreditoIncentivo(dataPagamentoISO, calendario) {
  const d = parseDataISO(dataPagamentoISO);
  if (!d) return null;
  const cal = calendario || REGRAS;
  const anoSeguinte = d.mes === 12 ? d.ano + 1 : d.ano;
  const mesSeguinte = d.mes === 12 ? 1 : d.mes + 1;
  const mensalSeguinte = relatorioMensalDoMes(anoSeguinte, mesSeguinte, cal);
  const diasCredito = cal.diasCreditoAposIncentivo ?? REGRAS.diasCreditoAposIncentivo;
  if (mensalSeguinte && mensalSeguinte.oficial) return infoRelatorio(mensalSeguinte, diasCredito);
  const ultimoDia = new Date(Date.UTC(d.ano, d.mes, 0)).getUTCDate();
  return infoRelatorio({
    data: iso(d.ano, d.mes, ultimoDia),
    tipoRelatorio: 'incentivo',
    oficial: false,
    estimado: true,
    periodo: '',
  }, diasCredito);
}
function dataCreditoIncentivo(dataPagamentoISO, calendario) {
  const info = infoCreditoIncentivo(dataPagamentoISO, calendario);
  return info ? info.dataCreditoEstimado : null;
}

function normalizarVenda(v, idGen, faixaAtual) {
  const segmento = String(v.segmento || '').toLowerCase().startsWith('auto') || String(v.segmento || '').toUpperCase() === 'MOVEL' ? 'automovel' : 'imovel';
  return {
    id: v.id || idGen(),
    cliente: String(v.cliente || '').trim(),
    dataVenda: String(v.dataVenda || '').slice(0, 10),
    dataEntrada: v.dataEntrada ? String(v.dataEntrada).slice(0, 10) : '',
    diaVencimento: Math.min(28, Math.max(0, parseInt(v.diaVencimento, 10) || 0)),
    dataUltimoPagamento: v.dataUltimoPagamento ? String(v.dataUltimoPagamento).slice(0, 10) : '',
    segmento,
    credito: arredondar(v.credito),
    tipoParcela: v.tipoParcela === 'reduzida' ? 'reduzida' : 'cheia',
    grupo: String(v.grupo || '').trim(),
    cota: String(v.cota || '').trim(),
    contrato: String(v.contrato || '').trim(),
    parcelasPagas: Math.max(0, parseInt(v.parcelasPagas, 10) || 0),
    situacao: v.situacao === 'cancelado' ? 'cancelado' : 'ativo',
    dataFaturamento: v.dataFaturamento ? String(v.dataFaturamento).slice(0, 10) : '',
    contemplado: !!v.contemplado,
    diaRecebimento: Math.min(28, Math.max(1, parseInt(v.diaRecebimento, 10) || REGRAS.diaRecebimento)),
    origem: v.origem || 'manual',
    faixa: FAIXAS.some((f) => f.id === v.faixa) ? v.faixa : (FAIXAS.some((f) => f.id === faixaAtual) ? faixaAtual : 'verde'),
  };
}

// Gera a agenda completa de recebimentos de uma venda.
// Status: recebida (parcela do cliente já paga e crédito vencido, ou evento
// antigo liberado por faturamento, que Fernando confirmou em 2026-12-15 já
// ter recebido mesmo fora dos relatórios enviados), prevista (crédito
// futuro ou parcela do cliente ainda não paga), retida (metade da reduzida
// aguardando faturamento), cancelada (futura de venda cancelada).
function gerarAgenda(venda, hojeISO, config) {
  const hoje = hojeISO || new Date().toISOString().slice(0, 10);
  const cfg = normalizarConfigComissoes(config);
  const faixa = cfg.faixas[cfg.faixaAtual];
  const fator = venda.tipoParcela === 'reduzida' ? REGRAS.fatorReduzida : 1;
  const tabela = tabelaDaVenda(venda);
  const agenda = [];
  // Evento liberado por faturamento com crédito já vencido é recebido,
  // mesmo se o relatório antigo não foi importado.
  function statusPorData(data) { return data && data <= hoje ? 'recebida' : 'prevista'; }
  function statusEvento(parcelaCliente, data) {
    // Parcela do cliente paga nao significa comissao ja creditada: se o
    // relatorio/credito estimado ainda esta no futuro, fica prevista.
    if (venda.parcelasPagas >= parcelaCliente) return data && data > hoje ? 'prevista' : 'recebida';
    if (venda.situacao === 'cancelado') return 'cancelada';
    // Parcela do cliente ainda não paga não é pendência de relatório,
    // mesmo se a data estimada já passou, como Daniele p5 sem pagamento.
    return 'prevista';
  }

  for (const item of tabela) {
    // Faturamento/alienação acelera as parcelas de comissão ainda não pagas
    // junto com a metade retida, como nos fechamentos reais de móvel
    // contemplado em 20/03/2026 e 10/11/2026, com a retida de 3,5% sobre o
    // valor do evento no mesmo fechamento.
    const acelerada = venda.dataFaturamento && venda.parcelasPagas < item.parcela && venda.situacao !== 'cancelado';
    const info = acelerada
      ? infoCreditoComissao(venda.dataFaturamento, cfg.calendario)
      : infoCreditoComissao(dataPagamentoCliente(venda, item.parcela), cfg.calendario);
    const data = info ? info.dataCreditoEstimado : null;
    agenda.push({
      id: venda.id + ':comissao:' + item.parcela,
      vendaId: venda.id, cliente: venda.cliente,
      tipo: 'comissao', indice: item.parcela, parcelaCliente: item.parcela,
      taxa: item.taxa * fator,
      ...info,
      data, valor: arredondar(venda.credito * item.taxa * fator),
      status: acelerada ? statusPorData(data) : statusEvento(item.parcela, data),
    });
  }

  const infoIncentivo = infoCreditoIncentivo(dataPagamentoCliente(venda, faixa.parcelaIncentivo), cfg.calendario);
  const dataIncentivo = infoIncentivo ? infoIncentivo.dataCreditoEstimado : null;
  agenda.push({
    id: venda.id + ':incentivo:1', vendaId: venda.id, cliente: venda.cliente,
    tipo: 'incentivo', indice: 1, parcelaCliente: faixa.parcelaIncentivo,
    taxa: faixa.taxaIncentivo * fator, faixa: faixa.id,
    ...infoIncentivo,
    data: dataIncentivo,
    valor: arredondar(venda.credito * faixa.taxaIncentivo * fator),
    status: statusEvento(faixa.parcelaIncentivo, dataIncentivo),
  });

  if (venda.tipoParcela === 'reduzida') {
    // Retida é a outra metade do total, tabela mais incentivo, para a venda
    // fechar em 3,5% do valor do evento também na parcela reduzida.
    const taxaTotal = tabela.reduce((t, item) => t + item.taxa, 0) + faixa.taxaIncentivo;
    const valorRetido = arredondar(venda.credito * taxaTotal * (1 - REGRAS.fatorReduzida));
    if (venda.situacao === 'cancelado') {
      agenda.push({ id: venda.id + ':retida:1', vendaId: venda.id, cliente: venda.cliente, tipo: 'retida', indice: 1, data: null, valor: valorRetido, status: 'cancelada' });
    } else if (venda.dataFaturamento) {
      const info = infoCreditoComissao(venda.dataFaturamento, cfg.calendario);
      const data = info ? info.dataCreditoEstimado : null;
      agenda.push({ id: venda.id + ':retida:1', vendaId: venda.id, cliente: venda.cliente, tipo: 'retida', indice: 1, ...info, data, valor: valorRetido, status: statusPorData(data) });
    } else {
      agenda.push({ id: venda.id + ':retida:1', vendaId: venda.id, cliente: venda.cliente, tipo: 'retida', indice: 1, data: null, valor: valorRetido, status: 'retida' });
    }
  }
  return agenda;
}

// Regenera a agenda preservando recebimentos já marcados como recebidos.
function regenerarAgenda(venda, recebimentosAtuais, hojeISO, config) {
  const recebidos = new Map((recebimentosAtuais || []).filter((r) => r.status === 'recebida').map((r) => [r.id, r]));
  const temIncentivoHistorico = (recebimentosAtuais || []).some((r) => r.tipo === 'incentivo' && r.origemHistorico);
  const nova = gerarAgenda(venda, hojeISO, config)
    .filter((r) => !(temIncentivoHistorico && r.tipo === 'incentivo'));
  const idsNovos = new Set(nova.map((r) => r.id));
  const resultado = nova.map((r) => (recebidos.has(r.id) ? recebidos.get(r.id) : r));
  // Recebido que não existe mais na nova agenda continua no histórico.
  for (const [id, r] of recebidos) if (!idsNovos.has(id)) resultado.push(r);
  return resultado;
}

// Fechamento de 11/09/2026 sem relatório no sistema: Fernando confirmou em
// 2026-12-15 que as cotas Pravato de imóvel contemplaram e ele recebeu o
// restante. A nota Servopa única foi de R$ 26.828,11. O sistema inferia
// R$ 18.750,13 nesse fechamento, sendo R$ 17.730,13 das retidas Pravato e
// R$ 1.020,00 de outras comissões. O restante de R$ 8.077,98 entra como
// histórico real recebido, distribuído pelas quatro cotas na proporção da
// retida de cada uma, sem inventar linha de relatório e sem duplicar a
// retida já inferida. Valores por contrato fecham o total ao centavo.
const AJUSTE_PRAVATO_2026_09_11 = {
  '42218I10': 973.16,
  '42471I10': 3114.10,
  '42916I10': 1946.32,
  '43756I10': 2044.40,
};
function ajustePravatoContemplacao(venda, recebimentos, calendario) {
  const contrato = String(venda.contrato || '').trim().toUpperCase();
  const valor = AJUSTE_PRAVATO_2026_09_11[contrato];
  if (!valor || venda.segmento !== 'imovel' || venda.tipoParcela !== 'reduzida') return null;
  const id = venda.id + ':historico:retida:pravato-contemplacao-2026-09-11';
  if ((recebimentos || []).some((r) => r.id === id)) return null;
  const diasCredito = (calendario && calendario.diasCreditoAposFechamento) ?? REGRAS.diasCreditoAposFechamento;
  const dataCreditoEstimado = somarDias('2026-09-11', diasCredito);
  return {
    id, vendaId: venda.id, cliente: venda.cliente, tipo: 'retida',
    indice: null, parcelaCliente: null,
    dataRelatorio: '2026-09-11', dataFechamento: '2026-09-11',
    dataEnvioNotaFiscal: '2026-09-11', tipoRelatorio: 'quinzena',
    relatorioOficial: true, relatorioEstimado: false, periodoRelatorio: 'manhã',
    dataCreditoEstimado, data: dataCreditoEstimado,
    valor, status: 'recebida',
    origemHistorico: 'PRAVATO CONTEMPLACAO 11/09 SEM RELATORIO',
    observacao: 'Restante das cotas Pravato contempladas, confirmado por Fernando em 2026-12-15. Sem relatório no sistema, distribuído na proporção da retida de cada cota.',
  };
}

// Recalcula recebimentos ainda não recebidos das vendas ativas com a faixa
// atual da configuração, preservando recebidos e vendas canceladas.
function recalcularRecebimentos(vendas, recebimentos, config, hojeISO) {
  const cfg = normalizarConfigComissoes(config);
  const porVenda = new Map();
  for (const r of recebimentos || []) {
    if (!porVenda.has(r.vendaId)) porVenda.set(r.vendaId, []);
    porVenda.get(r.vendaId).push(r);
  }
  let recalculados = 0;
  const vendasAtualizadas = [];
  const recebimentosAtualizados = [];
  const idsVendas = new Set();
  for (const vendaOriginal of vendas || []) {
    idsVendas.add(vendaOriginal.id);
    if (vendaOriginal.situacao === 'cancelado') {
      vendasAtualizadas.push(vendaOriginal);
      recebimentosAtualizados.push(...(porVenda.get(vendaOriginal.id) || []));
      continue;
    }
    const venda = { ...vendaOriginal, faixa: cfg.faixaAtual };
    const atuaisOriginais = porVenda.get(venda.id) || [];
    // Na migração, a comissão de imóvel da parcela 2 marcada como recebida
    // só por inferência da agenda antiga sai e é substituída pela parcela
    // 3 da regra nova. Linha do histórico importado, com origemHistorico, e
    // recebimento marcado manualmente, com recebidoEm, ficam preservados.
    const temIncentivoHistorico = atuaisOriginais.some((r) => r.tipo === 'incentivo' && r.origemHistorico);
    const atuais = atuaisOriginais.filter((r) => {
      if (venda.segmento === 'imovel' && r.tipo === 'comissao' && r.parcelaCliente === 2
        && r.status === 'recebida' && !r.origemHistorico && !r.recebidoEm) return false;
      // Bonus incentivo real do historico (parcela 5, 8 ou 18 nas vendas
      // antigas) ja e o incentivo recebido; a linha inferida da 4a parcela
      // duplicava o incentivo no ja recebido.
      if (temIncentivoHistorico && r.tipo === 'incentivo' && !r.origemHistorico && !r.recebidoEm) return false;
      // Recebida inferida com credito no futuro volta a ser prevista.
      if (r.status === 'recebida' && !r.origemHistorico && !r.recebidoEm && r.data && hojeISO && r.data > hojeISO) return false;
      return true;
    });
    const agenda = regenerarAgenda(venda, atuais, hojeISO, cfg);
    const ajustePravato = ajustePravatoContemplacao(venda, agenda, cfg.calendario);
    if (ajustePravato) agenda.push(ajustePravato);
    const antigos = new Map(atuaisOriginais.map((r) => [r.id, r]));
    for (const r of agenda) {
      if (r.status === 'recebida') continue;
      const antigo = antigos.get(r.id);
      if (!antigo || antigo.valor !== r.valor || antigo.status !== r.status || antigo.data !== r.data
        || antigo.dataRelatorio !== r.dataRelatorio || antigo.tipoRelatorio !== r.tipoRelatorio) recalculados += 1;
    }
    vendasAtualizadas.push(venda);
    recebimentosAtualizados.push(...agenda);
  }
  // Recebimentos órfãos ficam no histórico.
  for (const r of recebimentos || []) if (!idsVendas.has(r.vendaId)) recebimentosAtualizados.push(r);
  return { vendas: vendasAtualizadas, recebimentos: recebimentosAtualizados, recalculados, config: cfg };
}
function trocarFaixa(config, faixaId, vendas, recebimentos, hojeISO) {
  const cfg = normalizarConfigComissoes(config);
  if (!FAIXAS.some((f) => f.id === faixaId)) throw new Error('faixa inválida');
  cfg.faixaAtual = faixaId;
  return recalcularRecebimentos(vendas, recebimentos, cfg, hojeISO);
}
function atualizarFaixa(config, faixaId, dados, vendas, recebimentos, hojeISO) {
  const cfg = normalizarConfigComissoes(config);
  if (!FAIXAS.some((f) => f.id === faixaId)) throw new Error('faixa inválida');
  const d = dados && typeof dados === 'object' ? dados : {};
  const atual = cfg.faixas[faixaId];
  // A tela manda percentuais, por exemplo 3 para 3% e 0,5 para 0,5%.
  const pct = (v, padrao) => {
    if (v === undefined || v === null || v === '') return padrao;
    const n = Number(String(v).replace(',', '.'));
    if (!Number.isFinite(n) || n < 0 || n > 100) return padrao;
    return Math.round((n / 100) * 1000000) / 1000000;
  };
  atual.taxaIncentivo = pct(d.taxaIncentivo, atual.taxaIncentivo);
  atual.retencaoImovel36m = pct(d.retencaoImovel36m, atual.retencaoImovel36m);
  atual.parcelasPagasPct = pct(d.parcelasPagasPct, atual.parcelasPagasPct);
  atual.retencaoMovel18m = pct(d.retencaoMovel18m, atual.retencaoMovel18m);
  const inteiro = (v, padrao, min, max) => {
    if (v === undefined || v === null || v === '') return padrao;
    const n = Number(String(v).replace(/[^0-9.-]/g, ''));
    return Number.isFinite(n) && n >= min && n <= max ? Math.round(n) : padrao;
  };
  const moeda = (v, padrao) => {
    if (v === undefined || v === null || v === '') return padrao;
    const n = Number(String(v).replace(/\./g, '').replace(',', '.').replace(/[^0-9.-]/g, ''));
    return Number.isFinite(n) && n >= 0 ? arredondar(n) : padrao;
  };
  atual.metaVendaImovel = moeda(d.metaVendaImovel, atual.metaVendaImovel);
  atual.metaVendaMovel = moeda(d.metaVendaMovel, atual.metaVendaMovel);
  atual.tempoParceriaMeses = inteiro(d.tempoParceriaMeses, atual.tempoParceriaMeses, 0, 600);
  atual.parcelaIncentivo = inteiro(d.parcelaIncentivo, atual.parcelaIncentivo, 1, 60);
  if (typeof d.observacao === 'string') atual.observacao = d.observacao;
  atual.aguardandoMusado = false;
  if (cfg.faixaAtual === faixaId) return recalcularRecebimentos(vendas, recebimentos, cfg, hojeISO);
  return { vendas: vendas || [], recebimentos: recebimentos || [], recalculados: 0, config: cfg };
}

function chaveDedupe(venda) {
  if (venda.contrato) return 'contrato:' + venda.contrato.replace(/\s+/g, '').toUpperCase();
  if (venda.grupo || venda.cota) return 'grupo-cota:' + venda.grupo + '|' + venda.cota;
  return null;
}

// --- Importação da base de produção Servopa (CSV ponto e vírgula) ---
function parseCSV(texto) {
  const linhas = String(texto || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim() !== '');
  if (!linhas.length) return [];
  const cabecalho = dividirLinha(linhas[0]).map((c) => c.trim());
  return linhas.slice(1).map((linha) => {
    const cols = dividirLinha(linha);
    const obj = {};
    cabecalho.forEach((c, i) => { obj[c] = (cols[i] || '').trim(); });
    return obj;
  });
}
function dividirLinha(linha) {
  const cols = []; let atual = ''; let aspas = false;
  for (let i = 0; i < linha.length; i++) {
    const ch = linha[i];
    if (aspas) {
      if (ch === '"' && linha[i + 1] === '"') { atual += '"'; i++; }
      else if (ch === '"') aspas = false;
      else atual += ch;
    } else if (ch === '"') aspas = true;
    else if (ch === ';') { cols.push(atual); atual = ''; }
    else atual += ch;
  }
  cols.push(atual);
  return cols;
}
function parseMoeda(s) {
  const limpo = String(s || '').replace(/[^0-9,.-]/g, '');
  if (!limpo) return 0;
  return arredondar(limpo.replace(/\./g, '').replace(',', '.'));
}
function parseDataBR(s) {
  const m = String(s || '').trim().match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  return m ? m[3] + '-' + m[2] + '-' + m[1] : '';
}
// Converte linhas da base em vendas, sem CPF, e-mail ou telefone.
function vendasDaBaseServopa(textoCSV, idGen, faixaAtual) {
  return parseCSV(textoCSV).map((r) => {
    const flex = String(r.ST_FLEX || '').trim().toUpperCase() === 'S' || parseFloat(String(r.TX_FLEX || '').replace(',', '.')) > 0;
    return normalizarVenda({
      cliente: r.NM_CONSORCIADO || '',
      dataVenda: parseDataBR(r.DT_VENDA),
      dataEntrada: parseDataBR(r.DT_ENTRADA),
      diaVencimento: parseInt(r.NR_DIAVENC, 10) || 0,
      dataUltimoPagamento: parseDataBR(r.DT_ULTIMO_PAGAMENTO),
      segmento: String(r.DS_SEGMENTO || '').trim().toUpperCase() === 'MOVEL' ? 'automovel' : 'imovel',
      credito: parseMoeda(r.VL_CREDITO),
      tipoParcela: flex ? 'reduzida' : 'cheia',
      grupo: r.NR_GRUPO || '',
      cota: r.NR_COTA || '',
      contrato: r.NR_CONTRATO || '',
      parcelasPagas: parseInt(r.QT_PARCELAS_PAGAS, 10) || 0,
      situacao: String(r.DS_SITUACAO || '').trim().toUpperCase() === 'CANCELADO' ? 'cancelado' : 'ativo',
      contemplado: String(r.ST_CONTEMPLADO || '').trim().toUpperCase() === 'S',
      dataFaturamento: parseDataBR(r['DT_ALIENA                                                                                                                                                '] || r.DT_ALIENA || ''),
      origem: 'importacao-servopa',
    }, idGen, faixaAtual);
  }).filter((v) => v.cliente && v.dataVenda && v.credito > 0);
}


// --- Importação do histórico de fechamentos Servopa ---
// Aceita CSVs de fechamento de comissão e de bônus incentivo, deduplica por
// contrato, tipo, parcela, data e valor, e nunca lê nome, contato ou e-mail.
// Linha de 3,5% com origem inclusão de plano é a metade retida liberada no
// faturamento. Parcela 000 de inclusão é a primeira parcela da tabela.
function historicoDaServopa(textosCSV) {
  const vistos = new Set();
  const linhas = [];
  for (const entrada of textosCSV || []) {
    const texto = typeof entrada === 'string' ? entrada : entrada && entrada.texto;
    const dataArquivo = entrada && typeof entrada === 'object' ? String(entrada.dataFechamento || '') : '';
    for (const r of parseCSV(texto)) {
      let linha = null;
      if (r['VLR COMISSAO'] !== undefined) {
        const pct = parseFloat(String(r['% COMIS'] || '').replace(',', '.')) || 0;
        const parcelaBruta = parseInt(r.PARCELA, 10) || 0;
        linha = {
          contrato: String(r.CONTRATO || '').trim().toUpperCase(),
          tipo: pct === 3.5 ? 'retida' : 'comissao',
          parcelaCliente: pct === 3.5 ? null : (parcelaBruta === 0 ? 1 : parcelaBruta),
          dataFechamento: parseDataBR(r['DT PAGAM']),
          valor: parseMoeda(r['VLR COMISSAO']),
          origem: String(r.ORIGEM || '').trim(),
        };
      } else if (r['VLR. BONUS'] !== undefined) {
        linha = {
          contrato: String(r.CONTRATO || '').trim().toUpperCase(),
          tipo: 'incentivo',
          parcelaCliente: parseInt(r.PARCELA, 10) || null,
          dataFechamento: dataArquivo,
          valor: parseMoeda(r['VLR. BONUS']),
          origem: 'BONUS INCENTIVO',
        };
      }
      if (!linha || !linha.contrato || !(linha.valor > 0)) continue;
      const chave = [linha.contrato, linha.tipo, linha.parcelaCliente, linha.dataFechamento, linha.valor].join('|');
      if (vistos.has(chave)) continue;
      vistos.add(chave);
      linhas.push(linha);
    }
  }
  return linhas;
}
// Casa o histórico com as vendas por contrato e marca recebidos com data
// real de crédito estimada, fechamento mais dias de crédito. Linha que casa
// com item da agenda substitui o item; linha extra vira histórico próprio.
function aplicarHistoricoServopa(vendas, recebimentos, textosCSV, config) {
  const cfg = normalizarConfigComissoes(config);
  const porContrato = new Map((vendas || []).map((v) => [String(v.contrato || '').trim().toUpperCase(), v]));
  const resultado = (recebimentos || []).slice();
  const indicePorId = new Map(resultado.map((r, i) => [r.id, i]));
  let aplicados = 0; let semVenda = 0; let duplicados = 0;
  for (const linha of historicoDaServopa(textosCSV)) {
    const venda = porContrato.get(linha.contrato);
    if (!venda) { semVenda += 1; continue; }
    const data = linha.dataFechamento
      ? somarDias(linha.dataFechamento, cfg.calendario.diasCreditoAposFechamento)
      : null;
    let id;
    if (linha.tipo === 'retida') id = venda.id + ':retida:1';
    else if (linha.tipo === 'incentivo' && linha.parcelaCliente === cfg.faixas[cfg.faixaAtual].parcelaIncentivo) id = venda.id + ':incentivo:1';
    else if (linha.tipo === 'comissao') id = venda.id + ':comissao:' + linha.parcelaCliente;
    else id = venda.id + ':historico:' + linha.tipo + ':' + linha.parcelaCliente + ':' + linha.valor;
    const dataRelatorioHistorico = linha.dataFechamento || null;
    const parsedHistorico = parseDataISO(dataRelatorioHistorico);
    const relatorioHistorico = parsedHistorico
      ? relatoriosDoMes(parsedHistorico.ano, parsedHistorico.mes, cfg.calendario)
        .find((r) => r.data === dataRelatorioHistorico)
      : null;
    const recebido = {
      id, vendaId: venda.id, cliente: venda.cliente, tipo: linha.tipo,
      indice: linha.parcelaCliente, parcelaCliente: linha.parcelaCliente,
      dataRelatorio: dataRelatorioHistorico,
      dataFechamento: dataRelatorioHistorico,
      dataEnvioNotaFiscal: dataRelatorioHistorico,
      tipoRelatorio: relatorioHistorico ? relatorioHistorico.tipoRelatorio : (linha.tipo === 'incentivo' ? 'incentivo' : 'historico'),
      relatorioOficial: Boolean(relatorioHistorico && relatorioHistorico.oficial),
      relatorioEstimado: Boolean(dataRelatorioHistorico && !(relatorioHistorico && relatorioHistorico.oficial)),
      periodoRelatorio: relatorioHistorico ? relatorioHistorico.periodo : '',
      dataCreditoEstimado: data,
      data, valor: linha.valor, status: 'recebida', origemHistorico: linha.origem,
    };
    if (indicePorId.has(id)) {
      const atual = resultado[indicePorId.get(id)];
      if (atual.status === 'recebida' && atual.valor === linha.valor && atual.origemHistorico) { duplicados += 1; continue; }
      resultado[indicePorId.get(id)] = {
        ...atual, ...recebido,
        data: data || atual.data,
        dataCreditoEstimado: data || atual.dataCreditoEstimado || atual.data || null,
        dataRelatorio: dataRelatorioHistorico || atual.dataRelatorio || null,
        dataFechamento: dataRelatorioHistorico || atual.dataFechamento || atual.dataRelatorio || null,
        dataEnvioNotaFiscal: dataRelatorioHistorico || atual.dataEnvioNotaFiscal || atual.dataRelatorio || null,
      };
    } else {
      indicePorId.set(id, resultado.length);
      resultado.push(recebido);
    }
    aplicados += 1;
  }
  const vendasComBonus = new Set(resultado.filter((r) => r.tipo === 'incentivo' && r.origemHistorico).map((r) => r.vendaId));
  const limpo = resultado.filter((r) => !(vendasComBonus.has(r.vendaId)
    && r.tipo === 'incentivo' && !r.origemHistorico && !r.recebidoEm));
  return { recebimentos: limpo, aplicados, semVenda, duplicados };
}

// Data do relatório que gerou o crédito estimado do recebimento. Agenda nova
// guarda dataRelatorio explicitamente. Recebido antigo ou histórico sem esse
// campo preserva a data derivada do crédito menos a defasagem, sem ser
// reagrupado retroativamente pela tabela oficial.
function dataFechamentoRecebimento(recebimento, calendario) {
  if (!recebimento) return null;
  if (recebimento.dataRelatorio) return recebimento.dataRelatorio;
  if (recebimento.dataFechamento) return recebimento.dataFechamento;
  if (!recebimento.data) return null;
  const cal = calendario || REGRAS;
  const dias = recebimento.tipo === 'incentivo' || recebimento.tipo === 'bonus'
    ? (cal.diasCreditoAposIncentivo ?? REGRAS.diasCreditoAposIncentivo)
    : (cal.diasCreditoAposFechamento ?? REGRAS.diasCreditoAposFechamento);
  return somarDias(recebimento.data, -dias);
}
function infoRelatorioRecebimento(recebimento, calendario) {
  const dataRelatorio = dataFechamentoRecebimento(recebimento, calendario);
  const parsed = parseDataISO(dataRelatorio);
  const correspondente = parsed
    ? relatoriosDoMes(parsed.ano, parsed.mes, calendario).find((r) => r.data === dataRelatorio)
    : null;
  const tipoRelatorio = recebimento.tipoRelatorio
    || (correspondente ? correspondente.tipoRelatorio
      : (recebimento.tipo === 'incentivo' || recebimento.tipo === 'bonus' ? 'incentivo' : 'historico'));
  const relatorioOficial = typeof recebimento.relatorioOficial === 'boolean'
    ? recebimento.relatorioOficial
    : Boolean(correspondente && correspondente.oficial);
  return {
    dataRelatorio,
    dataFechamento: dataRelatorio,
    dataEnvioNotaFiscal: recebimento.dataEnvioNotaFiscal || dataRelatorio,
    tipoRelatorio,
    relatorioOficial,
    relatorioEstimado: typeof recebimento.relatorioEstimado === 'boolean'
      ? recebimento.relatorioEstimado
      : Boolean(dataRelatorio && !relatorioOficial),
    periodoRelatorio: recebimento.periodoRelatorio || (correspondente ? correspondente.periodo : ''),
    dataCreditoEstimado: recebimento.dataCreditoEstimado || recebimento.data || null,
  };
}

// Visão geral dos relatórios: relatórios quinzena e mensal oficiais de 2026,
// relatórios estimados em anos sem calendário oficial e incentivo de fim de
// mês quando não há mensal oficial seguinte, com as vendas de cada um.
// Retida aguardando faturamento e canceladas ficam fora, porque ainda não
// são relatório. Recebido sem data cai num grupo próprio, sem inventar data,
// mas entra nos totais gerais: o universo é um só, então total geral é
// exatamente recebido mais a receber mais previsto, sem sobreposição.
// Próximo relatório é o primeiro de hoje em diante com linha aberta.
// Relatório passado com linha a receber é pendência de conferência,
// provavelmente relatório faltante, nunca o próximo.
function agruparFechamentos(recebimentos, vendas, hojeISO, config) {
  const hoje = hojeISO || new Date().toISOString().slice(0, 10);
  const cfg = normalizarConfigComissoes(config);
  const vendaPorId = new Map((vendas || []).map((v) => [v.id, v]));
  // Soma em centavos para as identidades de total fecharem ao centavo.
  const soma = (lista) => lista.reduce((t, r) => t + Math.round(Number(r.valor || 0) * 100), 0) / 100;
  // Cada linha cai em exatamente um balde de status.
  const balde = (r) => (r.status === 'recebida' ? 'recebido' : r.status === 'a-receber' ? 'aReceber' : 'previsto');
  const porStatus = (lista) => ({
    recebido: soma(lista.filter((r) => balde(r) === 'recebido')),
    aReceber: soma(lista.filter((r) => balde(r) === 'aReceber')),
    previsto: soma(lista.filter((r) => balde(r) === 'previsto')),
  });
  const porTipo = (lista) => ({
    comissao: soma(lista.filter((r) => r.tipo === 'comissao')),
    incentivo: soma(lista.filter((r) => r.tipo === 'incentivo' || r.tipo === 'bonus')),
    retida: soma(lista.filter((r) => r.tipo === 'retida')),
  });
  const elegiveis = (recebimentos || []).filter((r) => r.status !== 'cancelada' && r.status !== 'retida');
  const grupos = new Map();
  for (const r of elegiveis) {
    const info = infoRelatorioRecebimento(r, cfg.calendario);
    const dataFechamento = info.dataRelatorio;
    const dataCredito = info.dataCreditoEstimado;
    // Incentivo agrupado no relatório mensal oficial seguinte entra no mesmo
    // grupo da comissão desse relatório. Incentivo de fim de mês estimado
    // continua em grupo próprio pelo tipoRelatorio incentivo.
    const chave = (dataFechamento || 'sem-data') + '|' + info.tipoRelatorio + '|' + (dataCredito || 'sem-credito');
    if (!grupos.has(chave)) {
      grupos.set(chave, {
        id: chave,
        categoria: 'comissao',
        dataFechamento,
        dataRelatorio: dataFechamento,
        dataEnvioNotaFiscal: info.dataEnvioNotaFiscal,
        tipoRelatorio: info.tipoRelatorio,
        relatorioOficial: info.relatorioOficial,
        relatorioEstimado: info.relatorioEstimado,
        periodoRelatorio: info.periodoRelatorio,
        dataCredito,
        dataCreditoEstimado: dataCredito,
        itens: [],
      });
    }
    const venda = vendaPorId.get(r.vendaId) || {};
    grupos.get(chave).itens.push({
      id: r.id, vendaId: r.vendaId,
      cliente: r.cliente || venda.cliente || '',
      grupo: venda.grupo || '', cota: venda.cota || '',
      segmento: venda.segmento || '',
      parcelaCliente: r.parcelaCliente ?? null,
      tipo: r.tipo, valor: arredondar(r.valor), status: r.status,
      dataCredito,
      dataCreditoEstimado: dataCredito,
      dataRelatorio: dataFechamento,
      tipoRelatorio: info.tipoRelatorio,
      relatorioOficial: info.relatorioOficial,
      relatorioEstimado: info.relatorioEstimado,
    });
  }
  const fechamentos = [...grupos.values()].map((g) => {
    const itens = g.itens.slice().sort((a, b) =>
      String(a.cliente).localeCompare(String(b.cliente)) || String(a.tipo).localeCompare(String(b.tipo)));
    const statusValores = porStatus(itens);
    const baldesComValor = Object.entries(statusValores).filter(([, v]) => v > 0).map(([k]) => k);
    // Status do fechamento derivado das linhas, sem duplicar valor: um balde
    // só vira o status dele, mais de um vira parcial, e os subtotais por
    // status acompanham para a conta fechar linha a linha.
    const status = baldesComValor.length > 1 ? 'parcial'
      : baldesComValor[0] === 'aReceber' ? 'a-receber'
        : baldesComValor[0] === 'previsto' ? 'prevista' : 'recebida';
    const pendenciaConferencia = Boolean(g.dataFechamento && g.dataFechamento < hoje && statusValores.aReceber > 0);
    const temIncentivo = itens.some((i) => i.tipo === 'incentivo' || i.tipo === 'bonus');
    const temComissao = itens.some((i) => i.tipo === 'comissao' || i.tipo === 'retida');
    const categoria = temIncentivo && temComissao ? 'misto' : temIncentivo ? 'incentivo' : 'comissao';
    return {
      ...g, categoria, itens, status, proximo: false, pendenciaConferencia,
      total: soma(itens), ...porTipo(itens), ...statusValores,
      quantidadeItens: itens.length,
      quantidadeVendas: new Set(itens.map((i) => i.vendaId)).size,
    };
  });
  const aberto = (f) => f.aReceber > 0 || f.previsto > 0;
  const porDataAsc = (a, b) => a.dataFechamento.localeCompare(b.dataFechamento)
    || String(a.dataCredito).localeCompare(String(b.dataCredito))
    || a.categoria.localeCompare(b.categoria);
  // Próximo é o primeiro fechamento de hoje em diante com linha aberta.
  const futuros = fechamentos.filter((f) => f.dataFechamento && f.dataFechamento >= hoje && aberto(f))
    .sort(porDataAsc);
  const proximo = futuros.length ? futuros[0] : null;
  if (proximo) proximo.proximo = true;
  // Passado com linha a receber é pendência de conferência, seção própria.
  const pendencias = fechamentos.filter((f) => f.pendenciaConferencia).sort(porDataAsc);
  // Passado ainda aberto só com linha prevista está aguardando o crédito.
  const aguardandoCredito = fechamentos.filter((f) =>
    f.dataFechamento && f.dataFechamento < hoje && aberto(f) && !f.pendenciaConferencia).sort(porDataAsc);
  const recebidos = fechamentos.filter((f) => f.dataFechamento && !aberto(f))
    .sort((a, b) => b.dataFechamento.localeCompare(a.dataFechamento));
  const semData = fechamentos.filter((f) => !f.dataFechamento);
  const ordenados = [...futuros, ...pendencias, ...aguardandoCredito, ...recebidos, ...semData];
  const todosItens = fechamentos.flatMap((f) => f.itens);
  const statusGerais = porStatus(todosItens);
  const proximoResumo = proximo ? {
    id: proximo.id, categoria: proximo.categoria,
    dataFechamento: proximo.dataFechamento,
    dataRelatorio: proximo.dataRelatorio,
    dataEnvioNotaFiscal: proximo.dataEnvioNotaFiscal,
    tipoRelatorio: proximo.tipoRelatorio,
    relatorioOficial: proximo.relatorioOficial,
    relatorioEstimado: proximo.relatorioEstimado,
    periodoRelatorio: proximo.periodoRelatorio,
    dataCredito: proximo.dataCredito,
    dataCreditoEstimado: proximo.dataCreditoEstimado,
    status: proximo.status, total: proximo.total,
    comissao: proximo.comissao, incentivo: proximo.incentivo, retida: proximo.retida,
    recebido: proximo.recebido, aReceber: proximo.aReceber, previsto: proximo.previsto,
    quantidadeVendas: proximo.quantidadeVendas,
  } : null;
  return {
    fechamentos: ordenados,
    relatorios: ordenados,
    proximoFechamento: proximoResumo,
    proximoRelatorio: proximoResumo,
    pendenciasConferencia: {
      quantidadeFechamentos: pendencias.length,
      totalAReceber: soma(pendencias.flatMap((f) => f.itens.filter((i) => balde(i) === 'aReceber'))),
      fechamentos: pendencias.map((f) => ({
        id: f.id, categoria: f.categoria, dataFechamento: f.dataFechamento,
        dataRelatorio: f.dataRelatorio, tipoRelatorio: f.tipoRelatorio,
        relatorioOficial: f.relatorioOficial, relatorioEstimado: f.relatorioEstimado,
        dataCredito: f.dataCredito, dataCreditoEstimado: f.dataCreditoEstimado,
        total: f.total, aReceber: f.aReceber,
        quantidadeVendas: f.quantidadeVendas,
      })),
    },
    totaisGerais: {
      total: soma(todosItens),
      ...porTipo(todosItens),
      ...statusGerais,
      quantidadeFechamentos: fechamentos.length,
      quantidadeVendas: new Set(todosItens.map((i) => i.vendaId)).size,
      totalSemData: soma(semData.flatMap((f) => f.itens)),
      pendenciaConferencia: soma(pendencias.flatMap((f) => f.itens.filter((i) => balde(i) === 'aReceber'))),
      quantidadePendenciasConferencia: pendencias.length,
      retidaAguardandoFaturamento: soma((recebimentos || []).filter((r) => r.status === 'retida')),
      hoje,
    },
  };
}

// --- Painel de previsibilidade ---
function resumoPainel(recebimentos, hojeISO, vendas, config) {
  const hoje = hojeISO || new Date().toISOString().slice(0, 10);
  const mesAtual = hoje.slice(0, 7);
  const proximosMeses = [0, 1, 2].map((offset) => dataRecebimento(hoje, offset, 1).slice(0, 7));
  const abertos = (recebimentos || []).filter((r) => r.status === 'prevista' || r.status === 'a-receber');
  const soma = (lista) => arredondar(lista.reduce((t, r) => t + Number(r.valor || 0), 0));
  const porTipo = (lista) => ({
    comissao: soma(lista.filter((r) => r.tipo === 'comissao')),
    incentivo: soma(lista.filter((r) => r.tipo === 'incentivo')),
    retida: soma(lista.filter((r) => r.tipo === 'retida')),
    bonus: soma(lista.filter((r) => r.tipo === 'bonus')),
  });
  // Mês do painel é mês de crédito, separado em três baldes que não se
  // misturam: crédito previsto ainda por cair no mês, já creditado no mês e
  // pendência antiga com data de crédito no mês mas relatório já passado ou
  // crédito vencido sem recebimento. Antes tudo que estava aberto com data
  // no mês somava junto, então dezembro mostrava R$ 4.127,41 misturando
  // pendência antiga com os R$ 3.438,61 do relatório mensal de 21/12.
  const detalheMes = (mes) => {
    const noMes = (r) => r.data && r.data.slice(0, 7) === mes;
    const pendenciaAntiga = (r) => {
      const relatorio = r.dataRelatorio || r.dataFechamento || null;
      return r.status === 'a-receber' && (r.data < hoje || (relatorio && relatorio < hoje));
    };
    // Prevista vencida de parcela do cliente nao paga fica fora do total do
    // mes e da pendencia de relatorio, aguardando o pagamento do cliente.
    const lista = abertos.filter((r) => noMes(r) && !pendenciaAntiga(r) && r.data >= hoje);
    const pendencias = abertos.filter((r) => noMes(r) && pendenciaAntiga(r));
    const creditados = (recebimentos || []).filter((r) => r.status === 'recebida' && noMes(r));
    return {
      mes, total: soma(lista), ...porTipo(lista),
      recebidoMes: soma(creditados),
      pendenciaAntiga: soma(pendencias),
    };
  };
  const recebidos = (recebimentos || []).filter((r) => r.status === 'recebida');
  const geralFechamentos = agruparFechamentos(recebimentos, vendas, hoje, config);
  return {
    fechamentos: geralFechamentos.fechamentos,
    relatorios: geralFechamentos.relatorios,
    proximoFechamento: geralFechamentos.proximoFechamento,
    proximoRelatorio: geralFechamentos.proximoRelatorio,
    calendario: normalizarConfigComissoes(config).calendario,
    pendenciasConferencia: geralFechamentos.pendenciasConferencia,
    totaisGeraisFechamentos: geralFechamentos.totaisGerais,
    mesAtual: detalheMes(mesAtual),
    proximos3Meses: proximosMeses.map(detalheMes),
    totalRetido: soma((recebimentos || []).filter((r) => r.status === 'retida')),
    totalRecebido: soma(recebidos),
    recebidoPorTipo: porTipo(recebidos),
    totalAReceber: soma(abertos),
    aReceberPorTipo: porTipo(abertos),
    proximosRecebimentos: abertos.slice().sort((a, b) => String(a.data).localeCompare(String(b.data))).slice(0, 30),
  };
}

module.exports = {
  REGRAS, FAIXAS, CALENDARIO_OFICIAL, VERSAO_REGRAS, VERSAO_REGRAS_ANTERIOR, normalizarConfigComissoes, regrasDaFaixa, tabelaDaVenda,
  normalizarVenda, gerarAgenda, regenerarAgenda, recalcularRecebimentos, ajustePravatoContemplacao,
  trocarFaixa, atualizarFaixa, chaveDedupe,
  parseCSV, vendasDaBaseServopa, historicoDaServopa, aplicarHistoricoServopa, resumoPainel, agruparFechamentos, dataFechamentoRecebimento, dataRecebimento, proximaDataRecebimento,
  dataPagamentoCliente, dataCreditoComissao, dataCreditoIncentivo,
  relatoriosDoMes, relatorioMensalDoMes, proximoRelatorioComissao, infoCreditoComissao, infoCreditoIncentivo, infoRelatorioRecebimento,
};
