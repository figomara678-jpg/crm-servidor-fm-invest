// alertas.js — Central de alertas do CRM: nota fiscal, follow-up e retornos.
// Pedido do Fernando em 2026-12-14. Nenhum alerta envia mensagem automática:
// ele só sinaliza, ordena por urgência e guarda feito, adiado ou dispensado.
const comissoes = require('./comissoes');

const CONFIG_PADRAO = {
  diasFollowup: 3,        // lead ativo parado sem contato ou sem resposta
  diasEtapaFollowup: 2,   // etapas de follow-up e reaquecimento
  diasEntradaQuente: 1,   // lead quente em Entrada sem primeiro contato
};
const ETAPAS_FOLLOWUP = ['form', 'insta', 'whats5', 'whats2', 'reaq', 'reaq2', 'ultima'];
const ETAPAS_FORA = ['fechamento', 'geladeira'];

function parseData(s) {
  const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? { ano: +m[1], mes: +m[2], dia: +m[3] } : null;
}
function iso(ano, mes, dia) {
  return ano + '-' + String(mes).padStart(2, '0') + '-' + String(dia).padStart(2, '0');
}
function somarDias(dataISO, dias) {
  const d = parseData(dataISO);
  if (!d) return null;
  const dt = new Date(Date.UTC(d.ano, d.mes - 1, d.dia + dias));
  return iso(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}
function diffDias(deISO, ateISO) {
  const a = parseData(deISO); const b = parseData(ateISO);
  if (!a || !b) return null;
  return Math.round((Date.UTC(b.ano, b.mes - 1, b.dia) - Date.UTC(a.ano, a.mes - 1, a.dia)) / 864e5);
}
function hojePadrao() {
  // Data no fuso de São Paulo, para o alerta virar no dia certo do Fernando.
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
}
function normalizarAlertas(input) {
  const a = input && typeof input === 'object' ? input : {};
  const cfgIn = a.config && typeof a.config === 'object' ? a.config : {};
  const config = {};
  for (const [k, padrao] of Object.entries(CONFIG_PADRAO)) {
    const n = Math.round(Number(cfgIn[k]));
    config[k] = Number.isFinite(n) && n >= 0 && n <= 90 ? n : padrao;
  }
  return {
    config,
    itens: a.itens && typeof a.itens === 'object' && !Array.isArray(a.itens) ? a.itens : {},
    notasFiscais: a.notasFiscais && typeof a.notasFiscais === 'object' && !Array.isArray(a.notasFiscais) ? a.notasFiscais : {},
  };
}

// Relatórios de um ano: oficial quando o calendário Servopa existe no
// comissoes.js, estimado nos dias configurados quando não existe, como 2027.
function relatoriosDoAno(ano, configComissoes) {
  const cfg = comissoes.normalizarConfigComissoes(configComissoes);
  const oficial = cfg.calendario.calendarioOficial[ano];
  const lista = [];
  for (let mes = 1; mes <= 12; mes++) {
    if (oficial && oficial[mes]) {
      lista.push({ data: iso(ano, mes, oficial[mes].quinzena), tipo: 'quinzena', oficial: true });
      lista.push({ data: iso(ano, mes, oficial[mes].mensal), tipo: 'mensal', oficial: true });
    } else {
      for (const dia of cfg.calendario.diasRelatorioEstimado) {
        lista.push({ data: iso(ano, mes, dia), tipo: 'estimado', oficial: false });
      }
    }
  }
  return lista.sort((a, b) => a.data.localeCompare(b.data));
}
function relatoriosProximos(hoje, configComissoes) {
  const ano = parseData(hoje).ano;
  const todos = [...relatoriosDoAno(ano - 1, configComissoes), ...relatoriosDoAno(ano, configComissoes), ...relatoriosDoAno(ano + 1, configComissoes)];
  const proximo = todos.find((r) => r.data >= hoje) || null;
  const anterior = [...todos].reverse().find((r) => r.data < hoje) || null;
  return { proximo, anterior, todos };
}
// Valor aberto do relatório: somente fechamentos cuja data de relatório é
// exatamente a data cobrada, somando só a parte ainda aberta (a receber mais
// previsto), nunca a parte já recebida e nunca valor de relatório vizinho.
// Bug corrigido em 2026-12-14: a janela antiga a partir de 09/12 capturava o
// fechamento de 21/12 e cobrava R$ 3.438,61 como nota atrasada de 09/12,
// relatório já recebido. Com a data exata, 09/12 recebido retorna null e o
// alerta cai no próximo relatório, 21/12, com o valor dele.
function valorDoRelatorio(relatorio, resumo) {
  if (!relatorio || !resumo || !Array.isArray(resumo.fechamentos)) return null;
  const doRelatorio = resumo.fechamentos.filter((x) =>
    (x.dataRelatorio || x.dataFechamento) === relatorio.data);
  if (!doRelatorio.length) return null;
  const aberto = doRelatorio.reduce((t, x) =>
    t + Math.round((Number(x.aReceber || 0) + Number(x.previsto || 0)) * 100), 0) / 100;
  return aberto > 0 ? aberto : null;
}

function alertaNotaFiscal(state, hoje, resumo) {
  const { proximo, anterior, todos } = relatoriosProximos(hoje, state.comissoes && state.comissoes.config);
  const notas = state.alertas.notasFiscais;
  const notaEnviada = (r) => Boolean(r && notas[r.data] && notas[r.data].enviadaEm);
  // Próximo relatório com nota já marcada some e o alerta avança para o
  // relatório seguinte, sem cobrar de novo o que já foi enviado.
  let alvo = proximo;
  while (alvo && notaEnviada(alvo)) {
    const idxAtual = todos.findIndex((r) => r.data === alvo.data && r.tipo === alvo.tipo);
    alvo = todos[idxAtual + 1] || null;
  }
  let vencido = false;
  // Só cobra relatório passado se o fechamento exato dele ainda está aberto
  // e sem nota enviada. Relatório já recebido, como o quinzena de 09/12/2026
  // com crédito em 14/12, não vira falso atraso nem herda valor do próximo.
  if (anterior && diffDias(anterior.data, hoje) <= 7 && !notaEnviada(anterior)
    && valorDoRelatorio(anterior, resumo) != null) {
    alvo = anterior; vencido = true;
  }
  if (!alvo) return null;
  const enviada = notaEnviada(alvo) ? notas[alvo.data] : null;
  const diasPara = diffDias(hoje, alvo.data);
  const urgencia = vencido ? 0 : diasPara === 0 ? 1 : diasPara === 1 ? 2 : 5;
  return {
    id: 'nota-fiscal:' + alvo.data,
    tipo: 'nota-fiscal',
    titulo: vencido ? 'Nota fiscal atrasada do relatório' : diasPara === 0 ? 'Enviar a nota fiscal hoje' : diasPara === 1 ? 'Amanhã sai o relatório, prepare a nota fiscal' : 'Próximo relatório para nota fiscal',
    detalhe: 'Relatório ' + (alvo.tipo === 'mensal' ? 'mensal' : alvo.tipo === 'quinzena' ? 'quinzena' : 'estimado')
      + ' de manhã' + (alvo.oficial ? '' : ', data estimada sem calendário oficial'),
    data: alvo.data,
    diasPara,
    urgencia,
    oficial: alvo.oficial,
    valorPrevisto: valorDoRelatorio(alvo, resumo),
    notaEnviadaEm: enviada ? enviada.enviadaEm : null,
    acao: 'nota-fiscal',
  };
}

function ultimaAtividade(lead, msgs) {
  const datas = [lead.movido, lead.atualizado, lead.criado].filter(Boolean);
  const lista = msgs && msgs[lead.id] ? msgs[lead.id] : [];
  if (lista.length) datas.push(lista[lista.length - 1].ts);
  return datas.sort().pop() || null;
}
function alertasFollowup(state, hoje) {
  const cfg = state.alertas.config;
  const etapaNome = new Map((state.etapas || []).map((e) => [e.id, e.nome]));
  const out = [];
  for (const lead of state.leads || []) {
    if (ETAPAS_FORA.includes(lead.etapa)) continue;
    const lista = state.msgs && state.msgs[lead.id] ? state.msgs[lead.id] : [];
    const ultima = lista.length ? lista[lista.length - 1] : null;
    const atividade = ultimaAtividade(lead, state.msgs);
    if (!atividade) continue;
    const diasParado = diffDias(String(atividade).slice(0, 10), hoje);
    if (diasParado == null) continue;
    const quenteEntrada = lead.etapa === 'entrada' && !lista.length
      && (Number(lead.valor) > 0 || lead.interesse || lead.obs);
    const limite = quenteEntrada ? cfg.diasEntradaQuente
      : ETAPAS_FOLLOWUP.includes(lead.etapa) ? cfg.diasEtapaFollowup : cfg.diasFollowup;
    if (diasParado < limite) continue;
    // Resposta recente do lead não é follow-up vencido, é conversa ativa.
    if (ultima && ultima.dir === 'in' && diasParado < cfg.diasFollowup) continue;
    out.push({
      id: 'followup:' + lead.id,
      tipo: 'followup',
      titulo: quenteEntrada ? 'Lead quente sem primeiro contato' : ultima && ultima.dir === 'out' ? 'Sem resposta, fazer follow-up' : 'Lead parado, fazer follow-up',
      detalhe: (etapaNome.get(lead.etapa) || lead.etapa || '') + ' · ' + diasParado + (diasParado === 1 ? ' dia parado' : ' dias parado'),
      leadId: lead.id,
      nome: lead.nome || 'Sem nome',
      etapa: etapaNome.get(lead.etapa) || lead.etapa || '',
      diasParado,
      data: somarDias(hoje, -diasParado),
      urgencia: diasParado >= 7 ? 0 : diasParado >= 3 ? 1 : 3,
      acao: 'chat',
    });
  }
  return out;
}
function alertasRetorno(state, hoje) {
  const etapaNome = new Map((state.etapas || []).map((e) => [e.id, e.nome]));
  const amanha = somarDias(hoje, 1);
  const out = [];
  for (const lead of state.leads || []) {
    if (ETAPAS_FORA.includes(lead.etapa)) continue;
    const base = { tipo: 'retorno', leadId: lead.id, nome: lead.nome || 'Sem nome', etapa: etapaNome.get(lead.etapa) || lead.etapa || '', acao: 'lead' };
    if (lead.proximoRetorno && String(lead.proximoRetorno).slice(0, 10) <= amanha) {
      const data = String(lead.proximoRetorno).slice(0, 10);
      out.push({
        ...base, id: 'retorno:' + lead.id + ':' + data,
        titulo: data < hoje ? 'Retorno vencido' : data === hoje ? 'Retorno hoje' : 'Retorno amanhã',
        detalhe: base.etapa, data, diasPara: diffDias(hoje, data),
        urgencia: data < hoje ? 0 : data === hoje ? 1 : 2,
      });
    }
    (lead.tarefas || []).forEach((t, i) => {
      if (!t || t.feita || !t.data || String(t.data).slice(0, 10) > amanha) return;
      const data = String(t.data).slice(0, 10);
      out.push({
        ...base, id: 'tarefa:' + lead.id + ':' + data + ':' + i,
        titulo: data < hoje ? 'Tarefa vencida' : data === hoje ? 'Tarefa hoje' : 'Tarefa amanhã',
        detalhe: String(t.txt || 'Tarefa') + ' · ' + base.etapa, data, diasPara: diffDias(hoje, data),
        urgencia: data < hoje ? 0 : data === hoje ? 1 : 2, tarefaIndice: i,
      });
    });
  }
  return out;
}

function gerarAlertas(stateBruto, hojeISO) {
  const state = stateBruto || {};
  state.alertas = normalizarAlertas(state.alertas);
  const hoje = hojeISO || hojePadrao();
  const resumo = state.comissoes
    ? comissoes.resumoPainel(state.comissoes.recebimentos, hoje, state.comissoes.vendas, state.comissoes.config)
    : null;
  const todos = [];
  const nf = alertaNotaFiscal(state, hoje, resumo);
  if (nf) todos.push(nf);
  todos.push(...alertasRetorno(state, hoje));
  todos.push(...alertasFollowup(state, hoje));
  const visiveis = todos.filter((a) => {
    const item = state.alertas.itens[a.id];
    if (!item) return true;
    if (item.status === 'feito' || item.status === 'dispensado') return false;
    if (item.adiadoAte && item.adiadoAte > hoje) return false;
    return true;
  }).sort((a, b) => a.urgencia - b.urgencia
    || String(a.data || '').localeCompare(String(b.data || ''))
    || (b.diasParado || 0) - (a.diasParado || 0));
  const contadores = { total: visiveis.length, notaFiscal: 0, followup: 0, retorno: 0, urgentes: 0 };
  for (const a of visiveis) {
    if (a.tipo === 'nota-fiscal') contadores.notaFiscal += 1;
    if (a.tipo === 'followup') contadores.followup += 1;
    if (a.tipo === 'retorno') contadores.retorno += 1;
    if (a.urgencia <= 2) contadores.urgentes += 1;
  }
  return { hoje, alertas: visiveis, contadores, config: state.alertas.config, proximoRelatorio: nf };
}

// Ações persistidas: feito, adiar 1 dia, dispensar e nota fiscal enviada.
function aplicarAcao(stateBruto, body, hojeISO) {
  const state = stateBruto || {};
  state.alertas = normalizarAlertas(state.alertas);
  const hoje = hojeISO || hojePadrao();
  const id = String((body && body.id) || '');
  const acao = String((body && body.acao) || '');
  if (!id || !['feito', 'adiar', 'dispensar', 'nota-enviada'].includes(acao)) {
    return { ok: false, erro: 'alerta ou ação inválida' };
  }
  if (acao === 'nota-enviada' || (acao === 'feito' && id.startsWith('nota-fiscal:'))) {
    const data = id.replace('nota-fiscal:', '');
    if (!parseData(data)) return { ok: false, erro: 'data do relatório inválida' };
    state.alertas.notasFiscais[data] = { enviadaEm: hoje, valor: body.valor != null ? Number(body.valor) : null };
  }
  if (acao === 'feito' && id.startsWith('retorno:')) {
    const leadId = id.split(':')[1];
    const lead = (state.leads || []).find((l) => String(l.id) === leadId);
    if (lead) lead.proximoRetorno = '';
  }
  if (acao === 'feito' && id.startsWith('tarefa:')) {
    const partes = id.split(':');
    const lead = (state.leads || []).find((l) => String(l.id) === partes[1]);
    const tarefa = lead && lead.tarefas ? lead.tarefas[Number(partes[partes.length - 1])] : null;
    if (tarefa) tarefa.feita = true;
  }
  state.alertas.itens[id] = acao === 'adiar'
    ? { status: 'adiado', adiadoAte: somarDias(hoje, 1), atualizadoEm: hoje }
    : { status: acao === 'dispensar' ? 'dispensado' : 'feito', atualizadoEm: hoje };
  return { ok: true, ...gerarAlertas(state, hoje) };
}
function atualizarConfig(stateBruto, body) {
  const state = stateBruto || {};
  state.alertas = normalizarAlertas({ ...normalizarAlertas(state.alertas), config: { ...normalizarAlertas(state.alertas).config, ...(body || {}) } });
  return { ok: true, config: state.alertas.config };
}

module.exports = {
  CONFIG_PADRAO, normalizarAlertas, relatoriosDoAno, relatoriosProximos, valorDoRelatorio,
  gerarAlertas, aplicarAcao, atualizarConfig, somarDias, diffDias,
};
