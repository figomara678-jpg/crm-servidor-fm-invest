// robo.js — Cérebro do robô de atendimento por WhatsApp (CRM Servopa – Fm Invest).
//
// O robô nasce DESLIGADO (ativo=false) e em SIMULAÇÃO (simular=true): nada é
// enviado de verdade até o Fernando ligar o robô E desligar a simulação.
// Envio real só acontece com simular=false E ativo=true E WhatsApp conectado.
//
// Estado em DATA_DIR/robo.json (leitura/escrita atômica, tmp + rename):
//   { ativo, simular, intervalos[500], indice, enviadosHoje:{data,total},
//     leads:{ [leadId]: { passo, tentativas, proximoEnvioISO, ultimoEnvioISO,
//       optOut, pausado, falhasEnvio, confirmacaoPendenteWaId,
//       filtro:{valor,objetivo,parcela}, entrouEtapaISO,
//       variantesUsadas:{ [etapa]: [chave,...] }, aguardandoReuniao,
//       perguntouReuniaoDeNovo } },
//     log:[{ts,leadId,nome,acao,texto,resultado}],
//     avisos:[{ts,tipo,leadId,texto}],
//     variantesUsadasGlobal:{ [etapa]: { chave: { leadId, ts, data } } } }
//
// O registro global de variantes (variantesUsadasGlobal) é a regra do Fernando
// para não repetir mensagem ENTRE leads diferentes: cada variante enviada é
// registrada com data/hora e lead, e a escolha prefere variantes nunca usadas
// por ninguém (ver robo-mensagens.js: escolherVariante).
//
// Fuso: America/Sao_Paulo. O Brasil não tem horário de verão desde 2019, então
// o deslocamento é fixo em UTC-3; a janela de envio é 8h-20h nesse fuso.

const fs = require('fs');
const path = require('path');
const { gerarIntervalos, proximoIntervalo, validarIntervalos, QUANTIDADE } = require('./robo-intervalos');
const msgs = require('./robo-mensagens');

const LIMITE_DIARIO = 20;
const ACK_TIMEOUT_MS = 45000; // espera da confirmação do WhatsApp (SERVER_ACK)
const RETRY_FALHA_MS = 15 * 60 * 1000; // nova tentativa após falha sem confirmação
const MAX_FALHAS_ENVIO = 3; // falhas consecutivas até pausar o lead
const JANELA_INICIO_H = 8;
const JANELA_FIM_H = 20; // envia até 19:59
const TZ_OFFSET_MIN = -180; // America/Sao_Paulo = UTC-3

// Baileys e qrcode são opcionais em tempo de carga: sem eles o servidor sobe
// normalmente, só a sessão WhatsApp Web fica indisponível.
let Baileys = null;
let QRCodeLib = null;
try { Baileys = require('@whiskeysockets/baileys'); } catch (e) { console.error('[robo] Baileys não carregado:', e.message); }
try { QRCodeLib = require('qrcode'); } catch (e) { console.error('[robo] qrcode não carregado:', e.message); }

// ---------- Tempo em America/Sao_Paulo (UTC-3 fixo) ----------
function agoraSP(agora) {
  const d = agora ? new Date(agora) : new Date();
  return new Date(d.getTime() + TZ_OFFSET_MIN * 60 * 1000);
}
function dataSP(agora) {
  const sp = agoraSP(agora);
  return sp.toISOString().slice(0, 10); // YYYY-MM-DD
}
function horaSP(agora) {
  return agoraSP(agora).getUTCHours();
}
function dentroJanela(agora) {
  const h = horaSP(agora);
  return h >= JANELA_INICIO_H && h < JANELA_FIM_H;
}

// ---------- Cadência por etapa (offsets em dias após entrar na etapa) ----------
// Sem resposta, ao esgotar as tentativas o lead avança sozinho de etapa.
const CADENCIA = {
  form: [0, 1, 3],
  insta: [0, 1, 3, 5],
  whats5: [0, 1, 2, 4, 7],
  whats2: [10, 14],
  reaq: [15],
  reaq2: [30],
  ultima: [7],
  proposta: [2],
  digital: [1],
  geladeira: [30], // nutrição mensal; repete enquanto estiver na Geladeira
};
const PROXIMA_ETAPA = {
  form: 'insta', insta: 'whats5', whats5: 'whats2', whats2: 'reaq',
  reaq: 'reaq2', reaq2: 'ultima', ultima: 'geladeira',
  proposta: 'proposta', digital: 'digital', geladeira: 'geladeira',
};
const ETAPAS_SEM_TELEFONE_AVISO = ['form', 'insta', 'whats5', 'whats2', 'reaq', 'reaq2', 'ultima'];

// ---------- Opt-out ----------
const OPT_OUT_TERMOS = [
  'não quero', 'nao quero', 'não me chama', 'nao me chama', 'não me chame', 'nao me chame',
  'para', 'pare', 'remova', 'remover', 'sair', 'cancelar', 'chega', 'me exclui',
  'me exclua', 'descadastrar', 'não me procure', 'nao me procure', 'não quero mais', 'nao quero mais',
];
function normalizarTexto(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}
function isOptOut(texto) {
  const t = ' ' + normalizarTexto(texto).replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ') + ' ';
  return OPT_OUT_TERMOS.some((termo) => t.includes(' ' + normalizarTexto(termo) + ' '));
}

// ---------- Parsing do filtro e da reunião ----------
function parseValor(texto) {
  // Candidatos a valor do crédito: "300 mil", "R$ 300.000", "1 milhão".
  // Ignora valores que aparecem logo após "parcela" (esses são da parcela,
  // não do crédito) e fica com o MAIOR candidato restante: o crédito é
  // quase sempre maior que a parcela mensal.
  const t = String(texto || '').toLowerCase();
  const candidatos = [];
  const reMil = /(\d[\d.,]*)\s*(mil|milh(?:ão|oes)?|mi|k)\b/g;
  let m;
  while ((m = reMil.exec(t)) !== null) {
    let v = Number(m[1].replace(/\./g, '').replace(',', '.'));
    if (m[2].startsWith('mil')) v *= 1000;
    else if (m[2] === 'k') v *= 1000;
    else v *= 1000000;
    if (v > 0) candidatos.push({ v, i: m.index });
  }
  const reReal = /r\$\s*([\d.]+)/g;
  while ((m = reReal.exec(t)) !== null) {
    const v = Number(m[1].replace(/\./g, ''));
    if (v > 0) candidatos.push({ v, i: m.index });
  }
  if (!candidatos.length) return null;
  const foraParcela = candidatos.filter((c) => !/parcela/.test(t.slice(Math.max(0, c.i - 25), c.i)));
  const lista = foraParcela.length ? foraParcela : candidatos;
  return Math.max(...lista.map((c) => c.v));
}
function parseObjetivo(texto) {
  const t = normalizarTexto(texto);
  if (/\binvest/.test(t)) return 'investir';
  if (/\bcarro\b|\bauto/.test(t)) return 'carro'; // antes de "comprar": "comprar um carro" é carro
  if (/\bcomprar\b|\bcompra\b/.test(t)) return 'comprar';
  if (/\bconstru/.test(t)) return 'construir';
  if (/\breform/.test(t)) return 'reformar';
  if (/\bmorar\b|\bcasa propria\b|\bminha casa\b/.test(t)) return 'comprar';
  if (/\baluguel\b|\brenda\b/.test(t)) return 'investir';
  return null;
}
function parseParcela(texto) {
  const t = String(texto || '').toLowerCase();
  let m = t.match(/(?:parcela|pagar|mensal|por mes)\D{0,20}?r\$\s*([\d.]+)/);
  if (m) { const v = Number(m[1].replace(/\./g, '')); if (v > 0) return v; }
  m = t.match(/r\$\s*([\d.]+)\s*(?:por mes|mensal|de parcela)/);
  if (m) { const v = Number(m[1].replace(/\./g, '')); if (v > 0) return v; }
  m = t.match(/(\d+)\s*mil por mes/);
  if (m) return Number(m[1]) * 1000;
  return null;
}
function parseFiltro(texto, filtroAtual) {
  const f = { ...(filtroAtual || {}) };
  const valor = parseValor(texto);
  if (valor && !f.valor) f.valor = valor;
  const objetivo = parseObjetivo(texto);
  if (objetivo && !f.objetivo) f.objetivo = objetivo;
  const parcela = parseParcela(texto);
  if (parcela && !f.parcela) f.parcela = parcela;
  return f;
}
function filtroCompleto(f) {
  return Boolean(f && f.objetivo && f.valor && f.parcela);
}
const DIAS_SEMANA = { domingo: 0, segunda: 1, terca: 2, quarta: 3, quinta: 4, sexta: 5, sabado: 6 };
function parseReuniao(texto, agora) {
  const t = normalizarTexto(texto);
  const horaM = t.match(/(\d{1,2})\s*(?:h|:)\s*(\d{2})?/);
  if (!horaM) return null;
  const hora = Number(horaM[1]);
  const minuto = horaM[2] ? Number(horaM[2]) : 0;
  if (hora < 0 || hora > 23 || minuto < 0 || minuto > 59) return null;
  const sp = agoraSP(agora);
  const hojeISO = sp.toISOString().slice(0, 10);
  let diaISO = hojeISO;
  let rotulo = 'hoje';
  if (/amanha/.test(t)) {
    const d = new Date(sp.getTime() + 24 * 3600 * 1000);
    diaISO = d.toISOString().slice(0, 10);
    rotulo = 'amanhã';
  } else {
    const dm = t.match(/(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/);
    if (dm) {
      const ano = dm[3] ? (Number(dm[3]) < 100 ? 2000 + Number(dm[3]) : Number(dm[3])) : sp.getUTCFullYear();
      diaISO = `${ano}-${String(dm[2]).padStart(2, '0')}-${String(dm[1]).padStart(2, '0')}`;
      rotulo = `${dm[1]}/${dm[2]}`;
    } else {
      for (const [nome, dow] of Object.entries(DIAS_SEMANA)) {
        if (t.includes(nome)) {
          let delta = (dow - sp.getUTCDay() + 7) % 7;
          if (delta === 0 && (hora < sp.getUTCHours() || (hora === sp.getUTCHours() && minuto <= sp.getUTCMinutes()))) delta = 7;
          const d = new Date(sp.getTime() + delta * 24 * 3600 * 1000);
          diaISO = d.toISOString().slice(0, 10);
          rotulo = nome + '-feira';
          if (nome === 'domingo' || nome === 'sabado') rotulo = nome;
          break;
        }
      }
    }
  }
  const [y, mo, dd] = diaISO.split('-').map(Number);
  const nomeDia = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'][new Date(Date.UTC(y, mo - 1, dd)).getUTCDay()];
  return {
    diaISO, horaTexto: `${String(hora).padStart(2, '0')}:${String(minuto).padStart(2, '0')}`,
    diaTexto: `${nomeDia}, ${dd}/${String(mo).padStart(2, '0')}`,
    rotulo,
    iso: `${diaISO}T${String(hora).padStart(2, '0')}:${String(minuto).padStart(2, '0')}:00-03:00`,
  };
}

// ---------- Telefone ----------
function somenteDigitos(s) { return String(s || '').replace(/\D/g, ''); }
// Valida e normaliza um celular brasileiro. Aceita com ou sem 55 e o formato
// antigo de 10 dígitos, inserindo o 9. Recusa DDD inválido e número que não
// seja celular, para o teste controlado nunca disparar para número torto.
function validarTelefoneBrasil(telefone) {
  let d = somenteDigitos(telefone);
  if (d.startsWith('0055')) d = d.slice(2);
  if (d.length === 13 && d.startsWith('55')) d = d.slice(2);
  else if (d.length === 12 && d.startsWith('55')) d = d.slice(2);
  if (d.length === 10) d = d.slice(0, 2) + '9' + d.slice(2); // formato antigo
  if (d.length !== 11) return { ok: false, erro: 'telefone brasileiro inválido, informe DDD e celular com 9 dígitos' };
  const ddd = Number(d.slice(0, 2));
  if (!(ddd >= 11 && ddd <= 99)) return { ok: false, erro: 'DDD inválido no telefone informado' };
  if (d[2] !== '9') return { ok: false, erro: 'número informado não parece celular brasileiro com 9' };
  const completo = '55' + d;
  return { ok: true, digitos: completo, jid: completo + '@s.whatsapp.net', mascarado: mascararTelefone(completo) };
}
function telefoneParaJid(telefone) {
  const v = validarTelefoneBrasil(telefone);
  if (v.ok) return v.jid;
  // Lead do exterior ou formato fora do padrão brasileiro segue o caminho
  // antigo, sem inventar dígito. O teste controlado usa a validação estrita.
  let d = somenteDigitos(telefone);
  if (d.length === 11) d = '55' + d;
  if (d.length === 10) d = '55' + d.slice(0, 2) + '9' + d.slice(2);
  return d + '@s.whatsapp.net';
}
// Máscara para log e diagnóstico, nunca telefone completo.
function mascararTelefone(telefone) {
  const d = somenteDigitos(telefone);
  if (d.length < 4) return '***';
  return '***' + d.slice(-4);
}
function mascararJid(jid) {
  if (!jid) return '';
  const [user, domain] = String(jid).split('@');
  return mascararTelefone(String(user || '').split(':')[0]) + (domain ? '@' + domain : '');
}
// Normaliza JID como o Baileys faz para indexar ack, usuário sem sufixo de
// dispositivo, mantendo o domínio. LID e PN são domínios diferentes.
function normalizarJid(jid) {
  if (!jid) return '';
  const [userRaw, domainRaw] = String(jid).split('@');
  const user = String(userRaw || '').split(':')[0];
  const domain = domainRaw || 's.whatsapp.net';
  return user ? user + '@' + domain : '';
}
function jidsEquivalentes(a, b) {
  const na = normalizarJid(a);
  const nb = normalizarJid(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  // Mesmo número em formato com e sem 55, só no domínio de telefone.
  const [ua, da] = na.split('@');
  const [ub, db] = nb.split('@');
  if (da === 's.whatsapp.net' && db === 's.whatsapp.net') {
    return somenteDigitos(ua).slice(-11) === somenteDigitos(ub).slice(-11);
  }
  return false;
}
// Rótulo exato do status do WhatsApp. Aceite do servidor não é entrega.
function rotuloStatusWa(status) {
  if (status === 0) return 'recusado pelo WhatsApp';
  if (status === 1) return 'pendente no servidor';
  if (status === 2) return 'aceito pelo servidor, entrega ainda não comprovada';
  if (status === 3) return 'entregue no aparelho do destinatário';
  if (status === 4) return 'lido pelo destinatário';
  if (status === 5) return 'reproduzido pelo destinatário';
  return 'status desconhecido';
}
function telefonesIguais(a, b) {
  const da = somenteDigitos(a);
  const db = somenteDigitos(b);
  if (!da || !db) return false;
  if (da === db) return true;
  // Compara pelos últimos 11 dígitos (DDD + número), tolerando 55 e o 9 extra.
  return da.slice(-11) === db.slice(-11);
}

// ---------- Confirmação de envio pelo WhatsApp (ack) ----------
// O sendMessage do Baileys resolver NÃO prova que o WhatsApp aceitou a
// mensagem, e o ack do servidor NÃO prova entrega no aparelho nem
// sincronização com o celular do Fernando. No Baileys 7.2, messages.update
// com status >= 3 numa conversa comum chega com o recibo de entrega ou
// leitura do destinatário; o ack bruto CB:ack,class:message é o aceite do
// servidor, status 2. A confirmação exige ID e JID batendo com o envio
// esperado, do mesmo jeito que o Baileys indexa ack pendente por JID
// normalizado mais ID. Ack de outro JID, mesmo com o ID certo, não confirma
// nada e fica registrado como diagnóstico mascarado. Ack com phash é aceite
// PARCIAL, a mensagem ainda não alcançou todos os dispositivos, então não
// avança cadência sozinho e espera recibo ou conferência manual.
function criarConfirmadorAck(opcoes) {
  const onDiagnostico = (opcoes && opcoes.onDiagnostico) || null;
  const recentes = new Map(); // chave jid|waId -> { status, ts, diag }
  const pendentes = new Map(); // waId -> { resolve, timer, jidEsperado, inicio }
  const tardios = new Map(); // waId -> { handler, jidEsperado }
  function chave(jid, waId) { return normalizarJid(jid) + '|' + waId; }
  function diagnosticar(tipo, diag) {
    if (!onDiagnostico) return;
    try { onDiagnostico(tipo, diag); } catch (e) { console.error('[robo] diagnóstico ack erro:', e.message); }
  }
  function podarRecentes() {
    const limite = Date.now() - 60 * 60 * 1000;
    for (const [k, ack] of recentes) if (ack.ts < limite) recentes.delete(k);
    while (recentes.size > 500) recentes.delete(recentes.keys().next().value);
  }
  function recenteDe(waId, jidEsperado) {
    if (jidEsperado) {
      const r = recentes.get(chave(jidEsperado, waId));
      if (r) return r;
      for (const ack of recentes.values()) {
        if (ack.waId === waId && jidsEquivalentes(ack.jid, jidEsperado)) return ack;
      }
      return null;
    }
    for (const ack of recentes.values()) if (ack.waId === waId) return ack;
    return null;
  }
  function jidConfere(jidRecebido, jidEsperado) {
    if (!jidEsperado) return true;
    if (!jidRecebido) return false;
    return jidsEquivalentes(jidRecebido, jidEsperado);
  }
  // Registra ack ou recibo. meta: { jid, parcial, diag }.
  // Retorna true só quando confirmou alguma espera ou tratador tardio.
  function registrarAck(waId, status, meta) {
    if (!waId || typeof status !== 'number') return false;
    const m = meta || {};
    const p = pendentes.get(waId);
    const esperado = (p && p.jidEsperado) || (tardios.get(waId) && tardios.get(waId).jidEsperado) || null;
    if (esperado && !jidConfere(m.jid, esperado)) {
      diagnosticar('ack-jid-divergente', {
        waId, status, esperado: mascararJid(esperado), recebido: mascararJid(m.jid || ''),
        parcial: Boolean(m.parcial), ...(m.diag || {}),
      });
      return false;
    }
    if (status === 0) { // ERROR: o WhatsApp recusou a mensagem
      if (p) {
        pendentes.delete(waId);
        clearTimeout(p.timer);
        p.resolve({ ok: false, waId, status, confirmado: false, incerto: false, diag: m.diag || null, erro: 'WhatsApp retornou erro para a mensagem (status 0)' });
        return true;
      }
      return false;
    }
    if (status < 2) return false; // PENDING ainda não confirma nada
    const diag = {
      ...(m.diag || {}),
      jid: mascararJid(m.jid || esperado || ''),
      parcial: Boolean(m.parcial),
      tempoAckMs: p ? Date.now() - p.inicio : (m.diag && m.diag.tempoAckMs) || null,
    };
    recentes.set(chave(m.jid || esperado || '', waId), { waId, jid: m.jid || esperado || '', status, ts: Date.now(), diag });
    podarRecentes();
    let confirmou = false;
    if (p) {
      pendentes.delete(waId);
      clearTimeout(p.timer);
      if (m.parcial && status === 2) {
        // Aceite parcial não avança cadência. Quem chama trata como incerto
        // e um recibo tardio ainda pode confirmar de verdade.
        p.resolve({
          ok: false, waId, status, confirmado: false, incerto: true, parcial: true, diag,
          erro: 'WhatsApp aceitou parcialmente a mensagem (phash no ack), entrega ainda não comprovada',
        });
      } else {
        p.resolve({ ok: true, waId, status, confirmado: true, parcial: false, diag });
      }
      confirmou = true;
    }
    const tardio = tardios.get(waId);
    if (tardio && status >= 2 && !(m.parcial && status === 2)) {
      tardios.delete(waId);
      try { tardio.handler({ waId, status, diag }); } catch (e) { console.error('[robo] confirmação tardia erro:', e.message); }
      confirmou = true;
    }
    return confirmou;
  }
  // Ack bruto do servidor. Aceita o objeto attrs inteiro do stanza ou a
  // chamada antiga registrarAckServidor(waId, erroCodigo).
  function registrarAckServidor(attrsOuWaId, erroCodigoLegado) {
    const attrs = (attrsOuWaId && typeof attrsOuWaId === 'object') ? attrsOuWaId : { id: attrsOuWaId, error: erroCodigoLegado || null };
    const waId = attrs.id;
    if (!waId) return false;
    const candidatos = [attrs.from, attrs.to, attrs.recipient, attrs.participant].filter(Boolean);
    const p = pendentes.get(waId);
    const tardio = tardios.get(waId);
    const esperado = (p && p.jidEsperado) || (tardio && tardio.jidEsperado) || null;
    const jidQueBate = esperado ? candidatos.find((c) => jidsEquivalentes(c, esperado)) : (candidatos[0] || null);
    const diag = {
      origem: 'ack-servidor',
      de: mascararJid(attrs.from || ''), para: mascararJid(attrs.to || ''),
      destinatario: mascararJid(attrs.recipient || ''), participante: mascararJid(attrs.participant || ''),
      phash: Boolean(attrs.phash), erro: attrs.error || null,
      serverId: attrs.server_id || attrs.serverId || null,
      classe: attrs.class || null,
    };
    if (esperado && !jidQueBate) {
      diagnosticar('ack-jid-divergente', { waId, esperado: mascararJid(esperado), ...diag });
      return false;
    }
    if (attrs.error) {
      if (p) {
        pendentes.delete(waId);
        clearTimeout(p.timer);
        p.resolve({
          ok: false, waId, status: 0, confirmado: false, incerto: false, diag,
          erro: `WhatsApp recusou a mensagem no ack do servidor (erro ${attrs.error})`,
        });
        return true;
      }
      diagnosticar('ack-erro-sem-espera', { waId, ...diag });
      return false;
    }
    return registrarAck(waId, 2, { jid: jidQueBate || esperado, parcial: Boolean(attrs.phash), diag });
  }
  function aguardar(waId, timeoutMs, jidEsperado) {
    const ja = recenteDe(waId, jidEsperado);
    if (ja && ja.status >= 2 && !(ja.diag && ja.diag.parcial && ja.status === 2)) {
      return Promise.resolve({ ok: true, waId, status: ja.status, confirmado: true, parcial: false, diag: ja.diag || null });
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendentes.delete(waId);
        resolve({
          ok: false, waId, confirmado: false, incerto: true,
          erro: `WhatsApp não confirmou o aceite pelo servidor em ${Math.round(timeoutMs / 1000)}s`,
        });
      }, timeoutMs);
      pendentes.set(waId, { resolve, timer, jidEsperado: jidEsperado || null, inicio: Date.now() });
    });
  }
  function cancelar(waId, erro, incerto) {
    const p = pendentes.get(waId);
    if (!p) return;
    pendentes.delete(waId);
    clearTimeout(p.timer);
    p.resolve({ ok: false, waId, confirmado: false, incerto: Boolean(incerto), erro });
  }
  function falharPendentes(motivo) {
    for (const [waId, p] of [...pendentes]) {
      pendentes.delete(waId);
      clearTimeout(p.timer);
      p.resolve({ ok: false, waId, confirmado: false, incerto: true, erro: motivo });
    }
  }
  function aoConfirmarTardio(waId, handler, jidEsperado) {
    const ja = recenteDe(waId, jidEsperado);
    if (ja && ja.status >= 2 && !(ja.diag && ja.diag.parcial && ja.status === 2)) {
      try { handler({ waId, status: ja.status, diag: ja.diag || null }); } catch (e) { console.error('[robo] confirmação tardia erro:', e.message); }
      return;
    }
    tardios.set(waId, { handler, jidEsperado: jidEsperado || null });
  }
  return {
    registrarAck, registrarAckServidor, aguardar, cancelar, falharPendentes, aoConfirmarTardio,
    recenteDe,
    _tamanhos: () => ({ recentes: recentes.size, pendentes: pendentes.size, tardios: tardios.size }),
  };
}

// ---------- Estado robo.json ----------
function atomicWrite(file, obj) {
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}
function roboPadrao() {
  return {
    ativo: false,
    simular: true,
    intervalos: gerarIntervalos(),
    indice: 0,
    enviadosHoje: { data: dataSP(), total: 0 },
    leads: {},
    log: [],
    avisos: [],
    variantesUsadasGlobal: {},
    testesEntrega: [],
  };
}

function criarRobo(opcoes) {
  const dataDir = opcoes.dataDir;
  const getState = opcoes.getState; // () => state (leads, msgs)
  const persistState = opcoes.persistState; // () => void
  const ROBO_FILE = path.join(dataDir, 'robo.json');
  const WA_AUTH_DIR = path.join(dataDir, 'wa-auth');
  fs.mkdirSync(dataDir, { recursive: true });

  let robo = roboPadrao();
  try {
    if (fs.existsSync(ROBO_FILE)) {
      const salvo = JSON.parse(fs.readFileSync(ROBO_FILE, 'utf8'));
      robo = { ...roboPadrao(), ...salvo };
      if (!robo.leads || typeof robo.leads !== 'object' || Array.isArray(robo.leads)) robo.leads = {};
      if (!Array.isArray(robo.log)) robo.log = [];
      if (!Array.isArray(robo.avisos)) robo.avisos = [];
      if (!robo.variantesUsadasGlobal || typeof robo.variantesUsadasGlobal !== 'object') robo.variantesUsadasGlobal = {};
      if (!robo.enviadosHoje || typeof robo.enviadosHoje !== 'object') robo.enviadosHoje = { data: dataSP(), total: 0 };
      if (!Array.isArray(robo.testesEntrega)) robo.testesEntrega = [];
      const v = validarIntervalos(robo.intervalos);
      if (!v.ok) { robo.intervalos = gerarIntervalos(); robo.indice = 0; }
      if (typeof robo.indice !== 'number') robo.indice = 0;
    }
  } catch (e) {
    console.error('[robo] robo.json inválido, começando do zero:', e.message);
    robo = roboPadrao();
  }
  // O robô sempre nasce desligado e em simulação a cada boot se nunca foi
  // configurado? Não: respeita o arquivo salvo, mas um boot nunca liga nada
  // sozinho que estivesse desligado. (ativo/simular vêm do arquivo.)

  function saveRobo() {
    try { atomicWrite(ROBO_FILE, robo); } catch (e) { console.error('[robo] persist robo.json falhou:', e.message); }
  }
  saveRobo(); // garante o arquivo (e os 500 intervalos) desde o primeiro boot

  // ---------- WhatsApp Web (Baileys) ----------
  const wa = { sock: null, conectado: false, numero: '', qr: null, qrTexto: '', conectando: false, tentativasReconexao: 0, ultimoAvisoDesconexao: 0 };
  const confirmadorAck = criarConfirmadorAck({
    onDiagnostico: (tipo, diag) => {
      registrarLog(null, 'diagnostico-ack', '', `${tipo} waId=${diag.waId || ''} esperado=${diag.esperado || ''} recebido=${diag.recebido || diag.de || ''} phash=${Boolean(diag.phash)} erro=${diag.erro || ''}`);
      saveRobo();
    },
  });
  // Logger do Baileys em nível warn, resumido e sem conteúdo sensível.
  // Erros internos de sessão, retry e descriptografia antes ficavam
  // invisíveis. Só a mensagem curta e códigos saem, com dígitos mascarados.
  function resumirLogBaileys(nivel, args) {
    const partes = [];
    for (const a of args) {
      if (typeof a === 'string') partes.push(a);
      else if (a && typeof a === 'object') {
        const codigo = a.statusCode || a.code || (a.output && a.output.statusCode) || (a.error && a.error.output && a.error.output.statusCode);
        if (codigo) partes.push('codigo ' + codigo);
        else if (a.msg && typeof a.msg === 'string') partes.push(a.msg);
        else if (a.message && typeof a.message === 'string') partes.push(a.message);
      }
    }
    const texto = partes.join(' ').replace(/\d{8,}/g, (d) => mascararTelefone(d)).slice(0, 300);
    if (texto) console.log(`[robo][baileys:${nivel}] ${texto}`);
  }
  function criarLoggerBaileys() {
    const logger = { level: 'warn' };
    for (const nivel of ['fatal', 'error', 'warn']) {
      logger[nivel] = (...args) => resumirLogBaileys(nivel, args);
    }
    for (const nivel of ['info', 'debug', 'trace']) logger[nivel] = () => {};
    logger.child = () => logger;
    return logger;
  }
  // getMessage para retry de descriptografia, a partir do histórico salvo
  // no CRM e dos testes de entrega. Sem isso o Baileys não consegue
  // reenviar a mensagem quando um dispositivo pede retry.
  async function buscarMensagemSalva(key) {
    if (!key || !key.id) return undefined;
    const state = getState();
    for (const lista of Object.values(state.msgs || {})) {
      const m = (lista || []).find((x) => x.wa_id === key.id || x.ext_id === 'robo-' + key.id || x.id === key.id);
      if (m && m.text) return { conversation: m.text };
    }
    const teste = (robo.testesEntrega || []).find((t) => t.waId === key.id);
    if (teste && teste.texto) return { conversation: teste.texto };
    return undefined;
  }

  // IDs das mensagens que o próprio servidor enviou. O Baileys emite essas
  // mensagens de volta em messages.upsert com fromMe=true; sem este registro
  // elas eram confundidas com mensagem manual do celular, poluíam o chat
  // como manual-fone e pausavam a cadência antes da confirmação.
  const enviosProprios = new Map(); // waId -> ts
  function registrarEnvioProprio(waId) {
    if (!waId) return;
    const limite = Date.now() - 30 * 60 * 1000;
    for (const [id, ts] of enviosProprios) if (ts < limite) enviosProprios.delete(id);
    enviosProprios.set(waId, Date.now());
  }
  function ehEnvioProprio(waId) {
    return Boolean(waId && enviosProprios.has(waId));
  }
  function waNumero() {
    if (!wa.sock || !wa.sock.user) return '';
    return String(wa.sock.user.id || '').split(':')[0].split('@')[0];
  }
  // Aviso de desconexão no máximo 1x a cada 10 min, para o loop de
  // reconexão não inundar a lista de avisos do Fernando.
  function avisarDesconexao(texto) {
    const agora = Date.now();
    if (agora - wa.ultimoAvisoDesconexao < 10 * 60 * 1000) return;
    wa.ultimoAvisoDesconexao = agora;
    adicionarAviso('whatsapp', null, texto);
  }
  async function iniciarWhatsApp() {
    if (!Baileys || wa.conectando || wa.sock) return;
    wa.conectando = true;
    try {
      const { state: authState, saveCreds } = await Baileys.useMultiFileAuthState(WA_AUTH_DIR);
      let version = undefined;
      try { const v = await Baileys.fetchLatestBaileysVersion(); version = v.version; } catch { /* offline: segue sem versão */ }
      const sock = Baileys.makeWASocket({
        auth: authState,
        version,
        printQRInTerminal: false,
        browser: ['CRM Servopa Fm Invest', 'Chrome', '1.0'],
        syncFullHistory: false,
        logger: criarLoggerBaileys(),
        getMessage: buscarMensagemSalva,
      });
      wa.sock = sock;
      sock.ev.on('creds.update', saveCreds);
      sock.ev.on('connection.update', async (upd) => {
        const { connection, lastDisconnect, qr } = upd;
        if (qr) {
          wa.qrTexto = qr;
          wa.qr = QRCodeLib ? await QRCodeLib.toDataURL(qr).catch(() => null) : null;
          console.log('[robo] QR do WhatsApp gerado; escaneie no app para conectar.');
        }
        if (connection === 'open') {
          wa.conectado = true;
          wa.conectando = false;
          wa.tentativasReconexao = 0;
          wa.numero = waNumero();
          wa.qr = null;
          wa.qrTexto = '';
          console.log('[robo] WhatsApp conectado como', wa.numero);
        }
        if (connection === 'close') {
          const estavaConectado = wa.conectado;
          wa.conectado = false;
          wa.conectando = false;
          // Envio aguardando confirmação não fica pendurado: falha agora e
          // o passo é reagendado para nova tentativa automática.
          confirmadorAck.falharPendentes('WhatsApp desconectou durante a confirmação do envio');
          const code = lastDisconnect && lastDisconnect.error && lastDisconnect.error.output
            ? lastDisconnect.error.output.statusCode : null;
          const foiLogout = code === 401 || (Baileys.DisconnectReason && code === Baileys.DisconnectReason.loggedOut);
          wa.sock = null;
          if (foiLogout) {
            adicionarAviso('whatsapp', null, 'WhatsApp desconectou (logout, código 401). Escaneie o QR novamente para reconectar.');
            console.log('[robo] WhatsApp deslogado (401); limpando sessão antiga e gerando novo QR em 5s.');
            try { fs.rmSync(WA_AUTH_DIR, { recursive: true, force: true }); } catch (e) { console.error('[robo] falha ao limpar sessão:', e.message); }
            setTimeout(() => { iniciarWhatsApp().catch(() => {}); }, 5000);
          } else {
            // Backoff exponencial: 5s, 10s, 20s, 40s, teto de 60s.
            wa.tentativasReconexao += 1;
            const atraso = Math.min(60000, 5000 * 2 ** (wa.tentativasReconexao - 1));
            const codigoTxt = code ? ` (código ${code})` : ' (sem código de desconexão)';
            if (estavaConectado) avisarDesconexao(`WhatsApp desconectou${codigoTxt}. Tentando reconectar automaticamente.`);
            else avisarDesconexao(`Não foi possível conectar o WhatsApp Web${codigoTxt}. Tentando novamente automaticamente; escaneie o QR quando ele aparecer.`);
            console.log(`[robo] WhatsApp caiu (código ${code}); reconectando em ${atraso / 1000}s.`);
            setTimeout(() => { iniciarWhatsApp().catch(() => {}); }, atraso);
          }
          saveRobo();
        }
      });
      // Confirmação principal: ack bruto do servidor do WhatsApp. No
      // Baileys 7.2 esse ack não vira messages.update SERVER_ACK em
      // conversa comum, então ele precisa ser ouvido no socket bruto.
      if (sock.ws && typeof sock.ws.on === 'function') {
        sock.ws.on('CB:ack,class:message', (node) => {
          const attrs = (node && node.attrs) || {};
          if (attrs.id && !attrs.edit) confirmadorAck.registrarAckServidor(attrs);
        });
      }
      // Recibo de entrega ou leitura. Atualiza wa_status no histórico e
      // confirma espera ou tratador tardio só com ID e JID batendo.
      sock.ev.on('messages.update', (updates) => {
        for (const u of updates || []) {
          const waId = u && u.key && u.key.id;
          const status = u && u.update && u.update.status;
          if (waId && typeof status === 'number') {
            processarRecibo({ waId, jid: u.key.remoteJid || '', status, fromMe: Boolean(u.key.fromMe) });
          }
        }
      });
      if (typeof sock.ev.on === 'function') {
        sock.ev.on('message-receipt.update', (recibos) => {
          for (const r of recibos || []) {
            const waId = r && r.key && r.key.id;
            const receipt = (r && r.receipt) || {};
            const status = receipt.readTimestamp ? 4 : (receipt.receiptTimestamp ? 3 : null);
            if (waId && status) {
              processarRecibo({ waId, jid: r.key.remoteJid || receipt.userJid || '', status, fromMe: Boolean(r.key.fromMe) });
            }
          }
        });
      }
      sock.ev.on('messages.upsert', async ({ messages }) => {
        for (const m of messages || []) {
          try { await processarInboundBaileys(m); } catch (e) { console.error('[robo] inbound erro:', e.message); }
        }
      });
    } catch (e) {
      wa.conectando = false;
      wa.sock = null;
      console.error('[robo] falha ao iniciar WhatsApp Web:', e.message);
    }
  }
  async function processarInboundBaileys(m) {
    if (!m || m.key.remoteJid === 'status@broadcast') return;
    // Eco da mensagem enviada por este servidor, não mensagem do celular.
    if (m.key.fromMe && ehEnvioProprio(m.key.id)) return;
    const texto = (m.message && (m.message.conversation || (m.message.extendedTextMessage && m.message.extendedTextMessage.text))) || '';
    if (!texto) return;
    const telefone = String(m.key.remoteJid || '').split('@')[0];
    // Mensagem enviada pelo próprio Fernando no celular: registra no chat
    // do lead (antes era descartada) e pausa a cadência do robô nesse lead.
    if (m.key.fromMe) {
      processarPropriaBaileys({ telefone, texto });
      return;
    }
    const nome = (m.pushName) || '';
    processarInbound({ telefone, texto, nome });
  }

  // Mensagem enviada pelo Fernando no celular (fromMe). Só registra no
  // histórico do lead; não dispara nenhuma lógica do robô. Ignora grupos
  // e o eco do próprio envio do robô (mesmo texto enviado há poucos min).
  // Só funciona enquanto a sessão do robô estiver conectada: mensagem
  // enviada com o robô desconectado não chega ao servidor e não pode ser
  // recuperada depois (o WhatsApp não entrega histórico antigo).
  function processarPropriaBaileys({ telefone, texto }) {
    if (!telefone || String(telefone).includes('-')) return; // grupo
    const state = getState();
    const lead = state.leads.find((l) => telefonesIguais(l.telefone, telefone));
    if (!lead) return;
    const agora = new Date();
    const lista = state.msgs[lead.id] || [];
    const recentes = lista.slice(-5);
    const ecoRobo = recentes.some((x) => x.de === 'robo' && x.text === texto && (agora - new Date(x.ts)) < 10 * 60 * 1000);
    if (ecoRobo) return;
    const duplicada = recentes.some((x) => (x.de === 'voce' || x.dir === 'out') && x.text === texto && (agora - new Date(x.ts)) < 10 * 60 * 1000);
    if (duplicada) return;
    state.msgs[lead.id] = lista;
    state.msgs[lead.id].push({ ext_id: 'voce-fone-' + Date.now(), de: 'voce', nome: 'Fernando Mattos', text: texto, ts: agora.toISOString() });
    lead.atualizado = agora.toISOString();
    lead.historico = lead.historico || [];
    lead.historico.push({ ts: agora.toISOString(), texto: 'Fernando enviou mensagem manual pelo WhatsApp; robô pausado neste lead.' });
    const entry = entradaLead(lead.id);
    entry.proximoEnvioISO = null;
    registrarLog(lead, 'manual-fone', texto, 'mensagem enviada pelo celular; robô pausado neste lead');
    persistState();
    saveRobo();
  }

  // ---------- Recibos de entrega e leitura ----------
  const esperasRecibo = new Map(); // waId -> [{ resolve, timer, jidEsperado }]
  function aguardarRecibo(waId, jidEsperado, timeoutMs) {
    const ja = confirmadorAck.recenteDe(waId, jidEsperado);
    if (ja && ja.status >= 3) return Promise.resolve({ recebido: true, status: ja.status, rotulo: rotuloStatusWa(ja.status) });
    if (!timeoutMs || timeoutMs <= 0) return Promise.resolve({ recebido: false, status: ja ? ja.status : null, rotulo: rotuloStatusWa(ja ? ja.status : null) });
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const lista = (esperasRecibo.get(waId) || []).filter((e) => e.resolve !== resolve);
        if (lista.length) esperasRecibo.set(waId, lista); else esperasRecibo.delete(waId);
        const atual = confirmadorAck.recenteDe(waId, jidEsperado);
        resolve({ recebido: false, status: atual ? atual.status : null, rotulo: rotuloStatusWa(atual ? atual.status : null) });
      }, timeoutMs);
      const lista = esperasRecibo.get(waId) || [];
      lista.push({ resolve, timer, jidEsperado });
      esperasRecibo.set(waId, lista);
    });
  }
  // Recibo só conta com ID e JID batendo. Atualiza wa_status da mensagem no
  // histórico do lead certo e do teste de entrega, e registra no log de
  // forma resumida. Status 2 é aceite, 3 entregue, 4 lido.
  function processarRecibo({ waId, jid, status, fromMe }) {
    if (!waId || typeof status !== 'number') return { ok: false };
    confirmadorAck.registrarAck(waId, status, { jid, diag: { origem: 'recibo', fromMe: Boolean(fromMe) } });
    const state = getState();
    let atualizou = false;
    const telefoneJid = String(jid || '').split('@')[0].split(':')[0];
    const lead = (state.leads || []).find((l) => telefonesIguais(l.telefone, telefoneJid));
    if (lead) {
      const lista = state.msgs[lead.id] || [];
      const m = lista.find((x) => x.wa_id === waId || x.ext_id === 'robo-' + waId || x.id === waId);
      if (m && (typeof m.wa_status !== 'number' || status > m.wa_status)) {
        m.wa_status = status;
        m.wa_status_ts = new Date().toISOString();
        atualizou = true;
        registrarLog(lead, 'recibo', '', `status ${status}, ${rotuloStatusWa(status)}`);
      }
    }
    const teste = (robo.testesEntrega || []).find((t) => t.waId === waId && jidsEquivalentes(t.jid, jid));
    if (teste && (typeof teste.status !== 'number' || status > teste.status)) {
      teste.status = status;
      teste.rotulo = rotuloStatusWa(status);
      teste.reciboEm = new Date().toISOString();
      atualizou = true;
      registrarLog(null, 'teste-entrega-recibo', '', `destino ${teste.destinoMascarado}, status ${status}, ${rotuloStatusWa(status)}`);
    }
    if (status >= 3) {
      const lista = esperasRecibo.get(waId) || [];
      const restantes = [];
      for (const e of lista) {
        if (jidsEquivalentes(jid, e.jidEsperado)) {
          clearTimeout(e.timer);
          e.resolve({ recebido: true, status, rotulo: rotuloStatusWa(status) });
        } else restantes.push(e);
      }
      if (restantes.length) esperasRecibo.set(waId, restantes); else esperasRecibo.delete(waId);
    }
    if (atualizou) { persistState(); saveRobo(); }
    return { ok: true, atualizou };
  }

  // Envia e SÓ retorna ok quando o servidor do WhatsApp confirma o aceite
  // pelo ack bruto, ou quando chega recibo de entrega/leitura. Timeout e
  // desconexão durante a espera são incertos: a mensagem pode ter sido
  // aceita, então quem chama não deve repetir automaticamente.
  async function enviarWhatsApp(telefone, texto) {
    if (!wa.sock || !wa.conectado) return { ok: false, erro: 'WhatsApp não conectado', incerto: false };
    const jid = telefoneParaJid(telefone);
    const waId = Baileys && typeof Baileys.generateMessageIDV2 === 'function'
      ? Baileys.generateMessageIDV2(wa.sock.user && wa.sock.user.id)
      : null;
    if (!waId) return { ok: false, erro: 'Não foi possível gerar o ID da mensagem; envio não tentado', incerto: false };

    registrarEnvioProprio(waId);
    // Registra a espera antes de enviar para não perder um ack rápido.
    const ackPromise = confirmadorAck.aguardar(waId, ACK_TIMEOUT_MS, jid);
    let ackResultado = null;
    ackPromise.then((r) => { ackResultado = r; });
    let enviada;
    let timerEnvio = null;
    try {
      enviada = await Promise.race([
        wa.sock.sendMessage(jid, { text: texto }, { messageId: waId }),
        new Promise((_, reject) => {
          timerEnvio = setTimeout(() => reject(new Error(`sendMessage não respondeu em ${ACK_TIMEOUT_MS / 1000}s`)), ACK_TIMEOUT_MS);
        }),
      ]);
    } catch (e) {
      if (ackResultado && ackResultado.ok) {
        return { ok: true, waId, status: ackResultado.status, confirmado: true, parcial: false, diag: ackResultado.diag || null, jid, destinoMascarado: mascararJid(jid) };
      }
      const incerto = /não respondeu/.test(e.message);
      confirmadorAck.cancelar(waId, 'Falha ao enviar pelo WhatsApp: ' + e.message, incerto);
      return { ok: false, erro: 'Falha ao enviar pelo WhatsApp: ' + e.message, waId, confirmado: false, incerto, jid, destinoMascarado: mascararJid(jid) };
    } finally {
      if (timerEnvio) clearTimeout(timerEnvio);
    }
    const idRetornado = enviada && enviada.key && enviada.key.id;
    if (idRetornado && idRetornado !== waId) {
      registrarEnvioProprio(idRetornado);
      confirmadorAck.cancelar(waId, 'ID retornado diferente do ID enviado', false);
      const ackRetornado = await confirmadorAck.aguardar(idRetornado, ACK_TIMEOUT_MS, jid);
      if (!ackRetornado.ok) {
        return { ok: false, erro: ackRetornado.erro, waId: idRetornado, confirmado: false, incerto: Boolean(ackRetornado.incerto), parcial: Boolean(ackRetornado.parcial), diag: ackRetornado.diag || null, jid, destinoMascarado: mascararJid(jid) };
      }
      return { ok: true, waId: idRetornado, status: ackRetornado.status, confirmado: true, parcial: false, diag: ackRetornado.diag || null, jid, destinoMascarado: mascararJid(jid) };
    }
    const ack = await ackPromise;
    if (!ack.ok) {
      return { ok: false, erro: ack.erro, waId, confirmado: false, incerto: Boolean(ack.incerto), parcial: Boolean(ack.parcial), diag: ack.diag || null, status: ack.status || null, jid, destinoMascarado: mascararJid(jid) };
    }
    return { ok: true, waId, status: ack.status, confirmado: true, parcial: false, diag: ack.diag || null, jid, destinoMascarado: mascararJid(jid) };
  }

  // Envio manual do chat (botão Enviar) pela sessão do robô, com a mesma
  // exigência de confirmação. Independente de robo.ativo/simular: é o
  // Fernando enviando na mão pelo servidor, como a tela do chat promete.
  // Como o eco desse envio é suprimido pelo ID, a pausa da cadência que
  // antes acontecia pelo manual-fone é feita aqui explicitamente.
  function pausarCadenciaPorEnvioManual(telefone, texto, resultado) {
    const state = getState();
    const lead = state.leads.find((l) => telefonesIguais(l.telefone, telefone));
    if (!lead) return;
    const agora = new Date();
    lead.atualizado = agora.toISOString();
    lead.historico = lead.historico || [];
    lead.historico.push({ ts: agora.toISOString(), texto: 'Fernando enviou mensagem manual pelo CRM; robô pausado neste lead.' });
    entradaLead(lead.id).proximoEnvioISO = null;
    registrarLog(lead, 'manual-servidor', texto, resultado);
    persistState();
    saveRobo();
  }
  async function enviarManual(telefone, texto) {
    if (!somenteDigitos(telefone)) return { ok: false, erro: 'telefone inválido' };
    if (!String(texto || '').trim()) return { ok: false, erro: 'texto vazio' };
    const r = await enviarWhatsApp(telefone, texto);
    if (!r.ok) {
      if (r.incerto) {
        pausarCadenciaPorEnvioManual(telefone, texto, 'envio manual incerto sem confirmação do servidor; robô pausado neste lead');
      }
      return {
        ok: false,
        erro: r.incerto
          ? `${r.erro}. Confira a conversa no celular antes de reenviar, para não duplicar.`
          : r.erro,
        id: r.waId || '', confirmado: false, incerto: Boolean(r.incerto),
      };
    }
    pausarCadenciaPorEnvioManual(telefone, texto, `mensagem manual ${rotuloStatusWa(r.status)}; robô pausado neste lead`);
    return { ok: true, id: r.waId, confirmado: true, status: r.status, rotulo: rotuloStatusWa(r.status), diag: r.diag || null, via: 'robo' };
  }

  // ---------- Teste controlado de entrega ----------
  // Envia UMA mensagem curta para um número controlado informado pelo
  // Fernando, sem criar lead, sem avançar cadência de ninguém e sem ligar
  // a fila do robô. Funciona com o robô pausado. Em modo simulação não
  // envia de verdade. Número de lead existente é recusado, teste não é
  // feito em lead. No máximo 5 testes reais por dia.
  let testeEmAndamento = false;
  const LIMITE_TESTES_DIA = 5;
  async function enviarTesteControlado(telefone, opcoes) {
    const opts = opcoes || {};
    const validacao = validarTelefoneBrasil(telefone);
    if (!validacao.ok) return { ok: false, erro: validacao.erro };
    const state = getState();
    const leadExistente = (state.leads || []).find((l) => telefonesIguais(l.telefone, validacao.digitos));
    if (leadExistente) {
      return { ok: false, erro: 'número pertence a um lead do CRM, teste controlado não é feito em lead', destinoMascarado: validacao.mascarado };
    }
    if (testeEmAndamento) return { ok: false, erro: 'já existe um teste de entrega em andamento' };
    const texto = 'Teste de entrega do CRM Fm Invest. Se você recebeu esta mensagem, me avisa por aqui.';
    if (robo.simular) {
      return {
        ok: true, simulado: true, enviado: false, destinoMascarado: validacao.mascarado,
        rotulo: 'simulação ligada, nenhuma mensagem real foi enviada',
        roboAtivo: robo.ativo,
      };
    }
    if (!wa.sock || !wa.conectado) return { ok: false, erro: 'WhatsApp não conectado, conecte pelo QR antes do teste', destinoMascarado: validacao.mascarado };
    const hoje = dataSP();
    const testesHoje = (robo.testesEntrega || []).filter((t) => dataSP(t.ts) === hoje && !t.simulado).length;
    if (testesHoje >= LIMITE_TESTES_DIA) {
      return { ok: false, erro: `limite de ${LIMITE_TESTES_DIA} testes de entrega por dia atingido`, destinoMascarado: validacao.mascarado };
    }
    const timeoutReciboMs = Math.max(0, Math.min(120000, Number(opts.timeoutReciboMs != null ? opts.timeoutReciboMs : 60000) || 0));
    testeEmAndamento = true;
    const registro = {
      ts: new Date().toISOString(), waId: '', jid: validacao.jid,
      destinoMascarado: validacao.mascarado, texto, status: null,
      rotulo: 'enviando', parcial: false, diag: null, reciboEm: null,
    };
    robo.testesEntrega = robo.testesEntrega || [];
    robo.testesEntrega.push(registro);
    if (robo.testesEntrega.length > 50) robo.testesEntrega = robo.testesEntrega.slice(-50);
    saveRobo();
    try {
      const r = await enviarWhatsApp(validacao.digitos, texto);
      registro.waId = r.waId || '';
      registro.diag = r.diag || null;
      registro.parcial = Boolean(r.parcial);
      if (!r.ok && !r.parcial) {
        registro.status = typeof r.status === 'number' ? r.status : 0;
        registro.rotulo = r.incerto ? 'envio incerto sem confirmação do servidor' : rotuloStatusWa(registro.status);
        registrarLog(null, 'teste-entrega', texto, `destino ${validacao.mascarado}, ${registro.rotulo}, ${r.erro || ''}`);
        saveRobo();
        return {
          ok: false, enviado: false, incerto: Boolean(r.incerto), parcial: false,
          destinoMascarado: validacao.mascarado, waId: registro.waId,
          status: registro.status, rotulo: registro.rotulo, erro: r.erro,
          diag: registro.diag, roboAtivo: robo.ativo,
        };
      }
      registro.status = typeof r.status === 'number' ? r.status : 2;
      registro.rotulo = r.parcial
        ? 'aceite parcial pelo servidor (phash), entrega ainda não comprovada'
        : rotuloStatusWa(registro.status);
      registrarLog(null, 'teste-entrega', texto,
        `destino ${validacao.mascarado}, ${registro.rotulo}`
        + (registro.diag && registro.diag.tempoAckMs != null ? `, ack em ${registro.diag.tempoAckMs}ms` : '')
        + (registro.diag && registro.diag.serverId ? `, server_id ${registro.diag.serverId}` : ''));
      saveRobo();
      const recibo = await aguardarRecibo(registro.waId, validacao.jid, timeoutReciboMs);
      if (recibo.recebido) {
        registro.status = recibo.status;
        registro.rotulo = recibo.rotulo;
        registro.reciboEm = registro.reciboEm || new Date().toISOString();
      }
      saveRobo();
      return {
        ok: true, enviado: true, aceito: true, parcial: Boolean(r.parcial),
        entregue: registro.status >= 3, lido: registro.status >= 4,
        destinoMascarado: validacao.mascarado, waId: registro.waId,
        status: registro.status, rotulo: registro.rotulo,
        diag: registro.diag, reciboAguardadoMs: timeoutReciboMs,
        reciboRecebido: Boolean(recibo.recebido), roboAtivo: robo.ativo,
      };
    } finally {
      testeEmAndamento = false;
    }
  }

  // ---------- Avisos e log ----------
  function adicionarAviso(tipo, leadId, texto) {
    robo.avisos.push({ ts: new Date().toISOString(), tipo, leadId: leadId || null, texto });
    if (robo.avisos.length > 50) robo.avisos = robo.avisos.slice(-50);
  }
  function registrarLog(lead, acao, texto, resultado) {
    robo.log.push({
      ts: new Date().toISOString(), leadId: lead ? lead.id : null,
      nome: lead ? lead.nome : '', acao, texto: String(texto || '').slice(0, 500), resultado,
    });
    if (robo.log.length > 200) robo.log = robo.log.slice(-200);
  }

  // ---------- Contador diário ----------
  function resetContadorSeVirouDia(agora) {
    const hoje = dataSP(agora);
    if (!robo.enviadosHoje || robo.enviadosHoje.data !== hoje) {
      robo.enviadosHoje = { data: hoje, total: 0 };
    }
  }

  // ---------- Entradas de lead no robô ----------
  function entradaLead(leadId) {
    if (!robo.leads[leadId]) {
      robo.leads[leadId] = {
        passo: 0, tentativas: 0, proximoEnvioISO: null, ultimoEnvioISO: null,
        optOut: false, pausado: false, falhasEnvio: 0, confirmacaoPendenteWaId: null,
        filtro: {}, entrouEtapaISO: null,
        variantesUsadas: {}, aguardandoReuniao: false, perguntouReuniaoDeNovo: false,
      };
    }
    return robo.leads[leadId];
  }

  // Agenda (ou reagenda) o passo 0 quando o lead entra numa etapa de envio.
  function agendarEtapa(lead, agora) {
    const etapa = lead.etapa;
    if (!CADENCIA[etapa]) return false;
    const entry = entradaLead(lead.id);
    if (entry.optOut || entry.pausado) return false;
    entry.passo = 0;
    entry.tentativas = 0;
    entry.falhasEnvio = 0; // etapa nova (ou avanço) zera as falhas consecutivas
    entry.confirmacaoPendenteWaId = null;
    entry.entrouEtapaISO = (agora ? new Date(agora) : new Date()).toISOString();
    const offsets = CADENCIA[etapa];
    const base = agora ? new Date(agora) : new Date();
    if (offsets[0] === 0) {
      entry.proximoEnvioISO = base.toISOString(); // envia no próximo tick (≤60s)
    } else {
      entry.proximoEnvioISO = new Date(base.getTime() + offsets[0] * 86400 * 1000).toISOString();
    }
    entry.aguardandoReuniao = false;
    if (!somenteDigitos(lead.telefone) && ETAPAS_SEM_TELEFONE_AVISO.includes(etapa)) {
      adicionarAviso('sem-telefone', lead.id, `Lead ${lead.nome} entrou em ${etapa} sem telefone; o robô não pode enviar.`);
    }
    registrarLog(lead, 'agendado', `Lead entrou em ${etapa}; passo 0 agendado.`, 'ok');
    return true;
  }
  // Chamado pelo PUT /api/state quando a etapa de um lead muda.
  function aoMudarEtapa(lead, etapaAntiga, agora) {
    if (!lead || lead.etapa === etapaAntiga) return;
    if (CADENCIA[lead.etapa]) agendarEtapa(lead, agora);
    // Saiu de uma etapa de envio para conexão/qualificação/etc.: cancela envios.
    if (!CADENCIA[lead.etapa]) {
      const entry = robo.leads[lead.id];
      if (entry) entry.proximoEnvioISO = null;
    }
  }

  // ---------- Escolha da mensagem do passo ----------
  // Retorna { texto, chaveVariante, etapaVariante, acao } ou null.
  function montarMensagemPasso(lead, entry, agora) {
    const etapa = lead.etapa;
    // Confirmação de reunião pendente tem prioridade sobre qualquer cadência.
    if (entry._confirmarReuniao) {
      return { texto: msgs.textoReuniaoConfirmada(lead, entry._confirmarReuniao.diaTexto, entry._confirmarReuniao.horaTexto), chaveVariante: null, etapaVariante: null, acao: 'confirmacao-reuniao' };
    }
    if (entry.aguardandoReuniao) {
      return { texto: msgs.perguntaReuniao(lead), chaveVariante: null, etapaVariante: null, acao: 'pergunta-reuniao' };
    }
    if (entry.passo === 0 && etapa === 'form') {
      const hoje = dataSP(agora);
      const usadas = (entry.variantesUsadas && entry.variantesUsadas.form) || [];
      const v = msgs.escolherVariante('form', lead, robo.variantesUsadasGlobal, usadas, hoje);
      return { texto: v.texto, chaveVariante: v.chave, etapaVariante: 'form', acao: 'primeiro-contato', origemVariante: v.origem };
    }
    // Filtro em andamento (lead respondeu, falta dado): pergunta direcionada.
    const f = entry.filtro || {};
    if ((lead.etapa === 'conexao' || lead.etapa === 'qualif') && !filtroCompleto(f)) {
      const falta = { valor: !f.valor, objetivo: !f.objetivo, parcela: !f.parcela };
      const p = msgs.perguntaFiltro(falta, lead);
      if (p.texto) return { texto: p.texto, chaveVariante: null, etapaVariante: null, acao: 'pergunta-filtro' };
    }
    if (CADENCIA[etapa]) {
      const hoje = dataSP(agora);
      const usadas = (entry.variantesUsadas && entry.variantesUsadas[etapa]) || [];
      const v = msgs.escolherVariante(etapa, lead, robo.variantesUsadasGlobal, usadas, hoje);
      return { texto: v.texto, chaveVariante: v.chave, etapaVariante: etapa, acao: 'follow-up', origemVariante: v.origem };
    }
    return null;
  }

  // ---------- Proteções (checadas TODAS antes de cada envio) ----------
  function podeEnviar(lead, entry, agora) {
    if (!robo.ativo) return { ok: false, motivo: 'robô pausado' };
    if (entry.optOut) return { ok: false, motivo: 'opt-out' };
    if (entry.pausado) return { ok: false, motivo: 'lead pausado' };
    if (!somenteDigitos(lead.telefone)) return { ok: false, motivo: 'sem telefone' };
    if (!dentroJanela(agora)) return { ok: false, motivo: 'fora da janela 8h-20h' };
    const hoje = dataSP(agora);
    if (entry.ultimoEnvioISO && dataSP(entry.ultimoEnvioISO) === hoje) {
      return { ok: false, motivo: 'já enviou 1 mensagem hoje para este lead' };
    }
    resetContadorSeVirouDia(agora);
    if (robo.enviadosHoje.total >= LIMITE_DIARIO) return { ok: false, motivo: 'limite diário de 20 envios atingido' };
    if (!robo.simular && !wa.conectado) return { ok: false, motivo: 'WhatsApp desconectado' };
    return { ok: true };
  }

  // Bookkeeping de um envio REAL confirmado pelo WhatsApp: chat, log,
  // variante, contador e cadência só acontecem aqui, depois do ack.
  // Também é o caminho da confirmação tardia (ack depois do timeout).
  function registrarEnvioConfirmado(lead, entry, montada, r, quando, tardio) {
    const state = getState();
    const ts = (quando ? new Date(quando) : new Date()).toISOString();
    state.msgs[lead.id] = state.msgs[lead.id] || [];
    state.msgs[lead.id].push({
      ext_id: 'robo-' + (r.waId || Date.now()), wa_id: r.waId || '',
      wa_status: typeof r.status === 'number' ? r.status : null, confirmado: true,
      de: 'robo', nome: 'Fernando Mattos', text: montada.texto, ts,
    });
    registrarLog(lead, 'enviado', montada.texto,
      `${rotuloStatusWa(r.status)} (${montada.acao})` + (tardio ? ' [confirmação tardia]' : '')
      + (r.diag && r.diag.tempoAckMs != null ? `, ack em ${r.diag.tempoAckMs}ms` : '')
      + (r.diag && r.diag.serverId ? `, server_id ${r.diag.serverId}` : ''));
    if (montada.chaveVariante) {
      msgs.registrarUsoVariante(robo, montada.etapaVariante, montada.chaveVariante, lead.id, ts, dataSP(ts));
    }
    entry.falhasEnvio = 0;
    entry.confirmacaoPendenteWaId = null;
    entry.pausado = false; // pausa por falhas cai quando a confirmação chega
    aposEnvio(lead, entry, ts, true);
    persistState();
    saveRobo();
  }

  // Falha definitiva: NÃO marca enviado, NÃO conta no limite, NÃO avança a
  // cadência e reagenda o mesmo passo para daqui a 15 minutos, pausando o
  // lead após MAX_FALHAS_ENVIO falhas consecutivas.
  // Falha incerta, como timeout do ack: a mensagem pode ter sido aceita.
  // Nesse caso não há nova tentativa automática, para não duplicar. O lead
  // pausa, Fernando confere a conversa no celular e uma confirmação tardia
  // ainda registra o envio e despausa o lead.
  function tratarFalhaEnvio(lead, entry, montada, erro, waId, opcoes) {
    const incerto = Boolean(opcoes && opcoes.incerto);
    entry.falhasEnvio = (entry.falhasEnvio || 0) + 1;
    const falhas = entry.falhasEnvio;
    if (waId) {
      entry.confirmacaoPendenteWaId = waId;
      confirmadorAck.aoConfirmarTardio(waId, (ack) => {
        if (entry.confirmacaoPendenteWaId !== waId) return;
        registrarEnvioConfirmado(lead, entry, montada, { waId, status: ack.status, diag: ack.diag || null }, new Date(), true);
      }, telefoneParaJid(lead.telefone));
    }
    if (incerto) {
      entry.pausado = true;
      entry.proximoEnvioISO = null;
      adicionarAviso('erro-envio', lead.id,
        `Envio para ${lead.nome} ficou sem confirmação do servidor do WhatsApp (${erro}). Robô pausado neste lead e sem nova tentativa automática para não duplicar; confira a conversa no celular antes de reenviar.`);
      registrarLog(lead, 'falha-envio', montada.texto,
        `envio incerto sem confirmação: ${erro}; lead pausado, sem nova tentativa automática`);
      saveRobo();
      return { enviado: false, motivo: 'falha-envio-incerta: ' + erro, falhasEnvio: falhas, reagendado: false, incerto: true };
    }
    if (falhas >= MAX_FALHAS_ENVIO) {
      entry.pausado = true;
      entry.proximoEnvioISO = null;
      adicionarAviso('erro-envio', lead.id,
        `Falha ao enviar para ${lead.nome} ${falhas} vezes seguidas sem confirmação do WhatsApp (${erro}). Robô pausado neste lead; confira a conexão do WhatsApp.`);
      registrarLog(lead, 'falha-envio', montada.texto,
        `falha ${falhas}/${MAX_FALHAS_ENVIO} sem confirmação: ${erro}; lead pausado`);
      saveRobo();
      return { enviado: false, motivo: 'falha-envio: ' + erro, falhasEnvio: falhas, reagendado: false };
    }
    const retry = new Date(Date.now() + RETRY_FALHA_MS);
    entry.proximoEnvioISO = retry.toISOString();
    registrarLog(lead, 'falha-envio', montada.texto,
      `falha ${falhas}/${MAX_FALHAS_ENVIO} sem confirmação: ${erro}; nova tentativa automática em 15 minutos`);
    saveRobo();
    return { enviado: false, motivo: 'falha-envio: ' + erro, falhasEnvio: falhas, reagendado: true, proximoEnvioISO: entry.proximoEnvioISO };
  }

  // ---------- Envio de um passo (real ou simulado) ----------
  async function enviarPasso(lead, entry, montada, agora) {
    const hoje = dataSP(agora);
    const protecao = podeEnviar(lead, entry, agora);
    if (!protecao.ok) return { enviado: false, motivo: protecao.motivo };
    const state = getState();
    if (robo.simular) {
      // Envio simulado também é registrado em state.msgs com de:'robo'
      // (especificação do robô) e no log, mas não conta no limite diário
      // de envios reais nem sai pelo WhatsApp.
      state.msgs[lead.id] = state.msgs[lead.id] || [];
      state.msgs[lead.id].push({ ext_id: 'robo-sim-' + Date.now(), de: 'robo', nome: 'Fernando Mattos', text: montada.texto, ts: new Date().toISOString() });
      registrarLog(lead, 'simulado', montada.texto, `simulação (${montada.acao})`);
      if (montada.chaveVariante) {
        msgs.registrarUsoVariante(robo, montada.etapaVariante, montada.chaveVariante, lead.id, new Date().toISOString(), hoje);
      }
      aposEnvio(lead, entry, agora, false);
      persistState();
      saveRobo();
      return { enviado: true, simulado: true, texto: montada.texto };
    }
    // Nova tentativa assumindo: uma confirmação tardia da tentativa
    // anterior não pode mais registrar o envio por cima desta.
    entry.confirmacaoPendenteWaId = null;
    const r = await enviarWhatsApp(lead.telefone, montada.texto);
    if (!r.ok) {
      // Falha definitiva reagenda em 15 min. Falha incerta pausa o lead
      // sem repetir, porque a mensagem pode já ter sido aceita.
      return tratarFalhaEnvio(lead, entry, montada, r.erro || 'falha no envio', r.waId || null, { incerto: Boolean(r.incerto) });
    }
    registrarEnvioConfirmado(lead, entry, montada, r, new Date(), false);
    return { enviado: true, simulado: false, texto: montada.texto, waId: r.waId, confirmado: true };
  }

  // Atualiza contadores e agenda a próxima tentativa (ou avança de etapa).
  function aposEnvio(lead, entry, agora, contouNoLimite) {
    const now = agora ? new Date(agora) : new Date();
    entry.ultimoEnvioISO = now.toISOString();
    entry.tentativas += 1;
    if (contouNoLimite !== false) {
      resetContadorSeVirouDia(now);
      robo.enviadosHoje.total += 1;
    }
    // Confirmação de reunião enviada: limpa o pendente e não agenda mais nada.
    if (entry._confirmarReuniao) {
      delete entry._confirmarReuniao;
      entry.proximoEnvioISO = null;
      return;
    }
    const etapa = lead.etapa;
    const offsets = CADENCIA[etapa] || [];
    if (entry.aguardandoReuniao) {
      // Pergunta de reunião enviada: aguarda a resposta; sem resposta em 2
      // dias, o tick reenvia a pergunta uma vez (via proximoEnvio).
      entry.proximoEnvioISO = new Date(now.getTime() + 2 * 86400 * 1000).toISOString();
      return;
    }
    if (entry.tentativas >= offsets.length) {
      const proxima = PROXIMA_ETAPA[etapa];
      if (proxima && proxima !== etapa) {
        const state = getState();
        lead.etapa = proxima;
        lead.atualizado = now.toISOString();
        lead.historico = lead.historico || [];
        lead.historico.push({ ts: now.toISOString(), texto: `Robô: sem resposta em ${etapa}; avançou para ${proxima}.` });
        registrarLog(lead, 'avancou-etapa', '', `sem resposta; ${etapa} -> ${proxima}`);
        agendarEtapa(lead, now);
      } else {
        // Geladeira / proposta / digital: repete a cadência (nutrição mensal etc.)
        entry.passo = 0;
        entry.tentativas = 0;
        entry.entrouEtapaISO = now.toISOString();
        const jitter = proximoIntervalo(robo).segundos;
        entry.proximoEnvioISO = new Date(now.getTime() + offsets[0] * 86400 * 1000 + jitter * 1000).toISOString();
      }
      return;
    }
    // Próxima tentativa: offset em dias após entrar na etapa + jitter de um
    // dos 500 intervalos (nunca o mesmo intervalo em sequência).
    const entrou = entry.entrouEtapaISO ? new Date(entry.entrouEtapaISO) : now;
    const jitter = proximoIntervalo(robo).segundos;
    const alvo = new Date(entrou.getTime() + offsets[entry.tentativas] * 86400 * 1000 + jitter * 1000);
    entry.passo = entry.tentativas;
    entry.proximoEnvioISO = alvo.toISOString();
  }

  // ---------- Tick (a cada 60s) ----------
  let tickEmAndamento = false;
  async function tick(agoraOverride) {
    // A espera da confirmação pode passar de 60s; sem esta trava o tick
    // seguinte processaria o mesmo lead de novo e duplicaria o envio.
    if (tickEmAndamento) return { processados: 0, motivo: 'tick anterior ainda em andamento' };
    tickEmAndamento = true;
    try {
      return await tickInterno(agoraOverride);
    } finally {
      tickEmAndamento = false;
    }
  }
  async function tickInterno(agoraOverride) {
    const agora = agoraOverride ? new Date(agoraOverride) : new Date();
    if (!robo.ativo) return { processados: 0, motivo: 'robô desligado' };
    // Watchdog: se o WhatsApp não está conectado e não há tentativa em curso,
    // tenta (re)conectar para gerar um QR novo. Sem isso, um logout 401 deixa
    // o robô sem QR para sempre.
    if (!wa.conectado && !wa.sock && !wa.conectando) iniciarWhatsApp().catch(() => {});
    resetContadorSeVirouDia(agora);
    const state = getState();
    // Primeiro contato em Formulário é IMEDIATO (decisão do Fernando,
    // 2026-12-10): assim que o lead entra em Formulário, a mensagem sai no
    // próximo tick, sem o espaçamento variado. Agendamentos antigos que o
    // espaçamento empurrou para o futuro voltam para agora, então envios de
    // primeiro contato já agendados (vencidos ou ainda futuros) saem no
    // próximo tick após a mudança.
    let puxouPrimeiroContato = false;
    for (const lead of state.leads) {
      const entry = robo.leads[lead.id];
      if (!entry || entry.optOut || entry.pausado || !entry.proximoEnvioISO) continue;
      // Retry de falha sem confirmação (falhasEnvio > 0) NÃO é puxado:
      // ele espera os 15 minutos da nova tentativa automática.
      if (lead.etapa === 'form' && entry.tentativas === 0 && !entry.falhasEnvio && new Date(entry.proximoEnvioISO).getTime() > agora.getTime()) {
        entry.proximoEnvioISO = agora.toISOString();
        puxouPrimeiroContato = true;
      }
    }
    if (puxouPrimeiroContato) saveRobo();
    const devidos = [];
    for (const lead of state.leads) {
      const entry = robo.leads[lead.id];
      if (!entry || entry.optOut || entry.pausado || !entry.proximoEnvioISO) continue;
      if (new Date(entry.proximoEnvioISO).getTime() <= agora.getTime()) devidos.push(lead);
    }
    devidos.sort((a, b) => new Date(robo.leads[a.id].proximoEnvioISO) - new Date(robo.leads[b.id].proximoEnvioISO));
    let enviados = 0;
    let atrasoAcumuladoMs = 0; // espaça envios a leads diferentes no mesmo tick
    for (const lead of devidos) {
      const entry = robo.leads[lead.id];
      // Primeiro contato em Formulário não sofre o espaçamento variado: sai
      // neste tick mesmo que outro lead já tenha enviado. Os follow-ups
      // mantêm o espaçamento. Atenção: se o Fernando mover vários leads para
      // Formulário ao mesmo tempo, os primeiros contatos saem juntos, sem
      // espaçamento — risco de parecer disparo em massa para o WhatsApp.
      const primeiroContatoForm = lead.etapa === 'form' && entry.tentativas === 0;
      if (atrasoAcumuladoMs > 0 && !primeiroContatoForm) {
        // Empurra este lead para daqui a um dos 500 intervalos, em vez de
        // disparar junto com o anterior.
        entry.proximoEnvioISO = new Date(agora.getTime() + atrasoAcumuladoMs).toISOString();
        saveRobo();
        continue;
      }
      const montada = montarMensagemPasso(lead, entry, agora);
      if (!montada) { entry.proximoEnvioISO = null; continue; }
      const r = await enviarPasso(lead, entry, montada, agora);
      if (r.enviado) {
        enviados += 1;
        const prox = proximoIntervalo(robo);
        atrasoAcumuladoMs += prox.segundos * 1000;
        saveRobo();
      } else if (r.motivo && r.motivo.startsWith('falha-envio')) {
        // Sessão instável: para este tick para não queimar falhas dos
        // outros leads. O passo já foi reagendado em 15 min (ou o lead
        // pausado na 3ª falha); o robô continua ligado.
        break;
      } else if (r.motivo === 'limite diário de 20 envios atingido') {
        break;
      } else if (r.motivo === 'WhatsApp desconectado') {
        // Não pausa o robô: o watchdog reconecta e os leads devidos
        // tentam de novo nos próximos ticks, sem contar falha (nenhum
        // envio foi tentado com a sessão caída).
        break;
      }
      // 'fora da janela', 'já enviou hoje' etc.: deixa o proximoEnvio como
      // está; o próximo tick tenta de novo (a janela abre às 8h).
    }
    return { processados: devidos.length, enviados };
  }

  // ---------- Inbound (resposta do lead) ----------
  function processarInbound({ telefone, texto, nome }) {
    const state = getState();
    const lead = state.leads.find((l) => telefonesIguais(l.telefone, telefone));
    if (!lead) {
      console.log('[robo] inbound de número sem lead:', telefone);
      return { ok: false, motivo: 'lead não encontrado' };
    }
    const agora = new Date();
    // Opt-out primeiro: para na hora e nunca mais envia.
    if (isOptOut(texto)) {
      const entry = entradaLead(lead.id);
      entry.optOut = true;
      entry.proximoEnvioISO = null;
      state.msgs[lead.id] = state.msgs[lead.id] || [];
      state.msgs[lead.id].push({ ext_id: 'in-' + Date.now(), de: 'cliente', nome: lead.nome, text: texto, ts: agora.toISOString() });
      lead.historico = lead.historico || [];
      lead.historico.push({ ts: agora.toISOString(), texto: 'Robô: lead pediu para não ser mais contatado (opt-out).' });
      adicionarAviso('opt-out', lead.id, `${lead.nome} pediu para não ser mais contatado. Robô parado neste lead.`);
      registrarLog(lead, 'opt-out', texto, 'robô parado neste lead');
      persistState();
      saveRobo();
      return { ok: true, acao: 'opt-out' };
    }
    // Registra a mensagem do cliente.
    state.msgs[lead.id] = state.msgs[lead.id] || [];
    state.msgs[lead.id].push({ ext_id: 'in-' + Date.now(), de: 'cliente', nome: nome || lead.nome, text: texto, ts: agora.toISOString() });
    const entry = entradaLead(lead.id);
    const etapaAntes = lead.etapa;
    // Traz para Conexão se estava numa etapa de follow-up.
    if (['form', 'insta', 'whats5', 'whats2', 'reaq', 'reaq2', 'ultima', 'geladeira', 'entrada'].includes(lead.etapa)) {
      lead.etapa = 'conexao';
    }
    lead.atualizado = agora.toISOString();
    lead.historico = lead.historico || [];
    lead.historico.push({ ts: agora.toISOString(), texto: `Robô: lead respondeu (estava em ${etapaAntes}).` });
    adicionarAviso('respondeu', lead.id, `${lead.nome} respondeu no WhatsApp.`);
    registrarLog(lead, 'resposta', texto, `lead respondeu; ${etapaAntes} -> ${lead.etapa}`);

    // Se estava aguardando dia/horário da reunião, tenta parsear.
    if (entry.aguardandoReuniao) {
      const reuniao = parseReuniao(texto, agora);
      if (reuniao) {
        entry.aguardandoReuniao = false;
        entry.proximoEnvioISO = null;
        lead.etapa = 'reuniao';
        lead.tarefas = lead.tarefas || [];
        lead.tarefas.push({ tipo: 'reuniao', texto: `Reunião com ${lead.nome} — ${reuniao.diaTexto} às ${reuniao.horaTexto}`, data: reuniao.iso, criado: agora.toISOString() });
        lead.historico.push({ ts: agora.toISOString(), texto: `Robô: reunião confirmada para ${reuniao.diaTexto} às ${reuniao.horaTexto}.` });
        adicionarAviso('reuniao', lead.id, `Reunião confirmada com ${lead.nome}: ${reuniao.diaTexto} às ${reuniao.horaTexto}.`);
        registrarLog(lead, 'reuniao-confirmada', texto, `${reuniao.diaTexto} ${reuniao.horaTexto}`);
        // Confirmação da reunião vai no próximo tick como mensagem direta.
        entry.proximoEnvioISO = agora.toISOString();
        entry._confirmarReuniao = { diaTexto: reuniao.diaTexto, horaTexto: reuniao.horaTexto };
        persistState();
        saveRobo();
        return { ok: true, acao: 'reuniao-confirmada', reuniao };
      }
      if (!entry.perguntouReuniaoDeNovo) {
        entry.perguntouReuniaoDeNovo = true;
        entry.proximoEnvioISO = agora.toISOString(); // pergunta de novo no tick
        persistState();
        saveRobo();
        return { ok: true, acao: 'reuniao-repergunta' };
      }
      entry.aguardandoReuniao = false;
      entry.proximoEnvioISO = null;
      adicionarAviso('reuniao', lead.id, `${lead.nome} respondeu sobre a reunião, mas não deu para entender o dia/horário. Fernando precisa assumir.`);
      persistState();
      saveRobo();
      return { ok: true, acao: 'reuniao-sem-parse' };
    }

    // Continua o filtro com o que o lead disse.
    entry.filtro = parseFiltro(texto, entry.filtro);
    if (filtroCompleto(entry.filtro)) {
      entry.aguardandoReuniao = true;
      entry.perguntouReuniaoDeNovo = false;
      entry.proximoEnvioISO = agora.toISOString(); // pergunta dia/horário no tick
    } else {
      entry.proximoEnvioISO = agora.toISOString(); // próxima pergunta do filtro no tick
    }
    persistState();
    saveRobo();
    return { ok: true, acao: filtroCompleto(entry.filtro) ? 'filtro-completo' : 'filtro-parcial', filtro: entry.filtro };
  }

  // ---------- Pré-visualização de um passo (POST /api/robo/teste) ----------
  // Simulação FORÇADA: nunca envia de verdade e não grava em state.msgs nem
  // no registro global de variantes.
  function simularPasso(leadId) {
    const state = getState();
    const lead = state.leads.find((l) => l.id === leadId);
    if (!lead) return { ok: false, erro: 'lead não encontrado' };
    const entry = robo.leads[leadId] || entradaLead(leadId);
    // Confirmação de reunião pendente tem prioridade na prévia.
    if (entry._confirmarReuniao) {
      return {
        ok: true, simulado: true, acao: 'confirmacao-reuniao',
        texto: msgs.textoReuniaoConfirmada(lead, entry._confirmarReuniao.diaTexto, entry._confirmarReuniao.horaTexto),
        proximoPasso: 'aguardar reunião',
      };
    }
    const montada = montarMensagemPasso(lead, entry, new Date());
    if (!montada) return { ok: false, erro: 'nenhuma ação prevista para este lead agora' };
    return {
      ok: true, simulado: true, acao: montada.acao, texto: montada.texto,
      chaveVariante: montada.chaveVariante || null, origemVariante: montada.origemVariante || null,
      proximoPasso: entry.aguardandoReuniao ? 'aguardar resposta (dia/horário)' : `tentativa ${entry.tentativas + 1} em ${lead.etapa}`,
    };
  }

  // ---------- Status e reagendamento ----------
  function proximoEnvioAgendado() {
    let escolhido = null;
    for (const [id, e] of Object.entries(robo.leads)) {
      if (e.optOut || e.pausado || !e.proximoEnvioISO) continue;
      if (!escolhido || e.proximoEnvioISO < escolhido.entry.proximoEnvioISO) {
        escolhido = { id, entry: e };
      }
    }
    if (!escolhido) return null;
    const lead = getState().leads.find((l) => l.id === escolhido.id);
    return { ...escolhido, lead: lead || null };
  }
  function reagendarProximoEnvio(paraISO, agoraOverride) {
    const agora = agoraOverride ? new Date(agoraOverride) : new Date();
    const para = new Date(paraISO);
    if (!paraISO || Number.isNaN(para.getTime())) return { ok: false, erro: 'data e hora inválidas' };
    if (para.getTime() <= agora.getTime()) return { ok: false, erro: 'o novo horário precisa estar no futuro' };
    if (!dentroJanela(para)) return { ok: false, erro: 'o novo horário precisa estar entre 8h e 20h' };
    const proximo = proximoEnvioAgendado();
    if (!proximo) return { ok: false, erro: 'não há próximo envio agendado' };
    const anteriorISO = proximo.entry.proximoEnvioISO;
    proximo.entry.proximoEnvioISO = para.toISOString();
    saveRobo();
    return {
      ok: true,
      leadId: proximo.id,
      leadNome: proximo.lead ? proximo.lead.nome : '',
      anteriorISO,
      proximoEnvioISO: proximo.entry.proximoEnvioISO,
    };
  }
  function status(agora) {
    resetContadorSeVirouDia(agora);
    let leadsAtivos = 0;
    for (const e of Object.values(robo.leads)) {
      if (e.optOut || e.pausado || !e.proximoEnvioISO) continue;
      leadsAtivos += 1;
    }
    const proximo = proximoEnvioAgendado();
    const proximoEnvioISO = proximo ? proximo.entry.proximoEnvioISO : null;
    const proximoLeadNome = proximo && proximo.lead ? proximo.lead.nome : '';
    const variantesRegistradas = Object.values(robo.variantesUsadasGlobal || {})
      .reduce((acc, porEtapa) => acc + Object.keys(porEtapa || {}).length, 0);
    return {
      ok: true,
      robo: {
        ativo: robo.ativo, simular: robo.simular,
        conectado: wa.conectado, numero: wa.numero || '',
        qrDisponivel: Boolean(wa.qr),
        enviadosHoje: robo.enviadosHoje.total, limiteDiario: LIMITE_DIARIO,
        leadsAtivos, proximoEnvioISO, proximoLeadNome,
        variantesRegistradas,
        ultimoTesteEntrega: (() => {
          const t = (robo.testesEntrega || []).slice(-1)[0];
          return t ? { ts: t.ts, destinoMascarado: t.destinoMascarado, status: t.status, rotulo: t.rotulo, parcial: Boolean(t.parcial) } : null;
        })(),
      },
      avisos: robo.avisos.slice(-5),
    };
  }

  // ---------- Tick automático ----------
  let timer = null;
  function iniciar() {
    if (!timer) {
      timer = setInterval(() => { tick().catch((e) => console.error('[robo] tick erro:', e.message)); }, 60 * 1000);
      if (typeof timer.unref === 'function') timer.unref();
    }
    iniciarWhatsApp().catch(() => {});
  }

  return {
    robo, saveRobo, wa, iniciar, iniciarWhatsApp, tick,
    agendarEtapa, aoMudarEtapa, processarInbound, simularPasso, status, enviarManual, enviarTesteControlado, reagendarProximoEnvio,
    adicionarAviso, registrarLog, entradaLead,
    ligar() { robo.ativo = true; saveRobo(); return { ok: true, ativo: true }; },
    pausar() { robo.ativo = false; saveRobo(); return { ok: true, ativo: false }; },
    setSimular(v) { robo.simular = Boolean(v); saveRobo(); return { ok: true, simular: robo.simular }; },
    get qr() { return wa.qr; },
    // Exportados para testes:
    _internos: {
      dentroJanela, dataSP, podeEnviar, isOptOut, parseFiltro, parseReuniao,
      parseValor, parseObjetivo, parseParcela, CADENCIA, PROXIMA_ETAPA,
      montarMensagemPasso, enviarPasso, LIMITE_DIARIO, telefonesIguais,
      enviarWhatsApp, enviarManual, enviarTesteControlado, confirmadorAck, tratarFalhaEnvio, registrarEnvioConfirmado,
      processarInboundBaileys, ehEnvioProprio, processarRecibo, aguardarRecibo, buscarMensagemSalva,
      validarTelefoneBrasil, telefoneParaJid, normalizarJid, jidsEquivalentes, rotuloStatusWa,
      // Socket falso para testes locais, sem rede. Nunca usar em produção.
      _setWaParaTeste(sock, conectado, numero) {
        wa.sock = sock; wa.conectado = Boolean(conectado); wa.numero = numero || '';
      },
    },
  };
}

module.exports = { criarRobo, roboPadrao, dentroJanela, dataSP, isOptOut, parseFiltro, parseReuniao, CADENCIA, LIMITE_DIARIO, criarConfirmadorAck, ACK_TIMEOUT_MS, RETRY_FALHA_MS, MAX_FALHAS_ENVIO, validarTelefoneBrasil, telefoneParaJid, normalizarJid, jidsEquivalentes, rotuloStatusWa, mascararJid };
