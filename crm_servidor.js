// crm_servidor.js — Servidor do CRM Consórcio Servopa – Fm Invest
// Node.js sem dependências externas (só módulos nativos).
// Rode com:  node crm_servidor.js
// Variáveis de ambiente (ver .env.example):
//   PORT, CRM_API_KEY, META_VERIFY_TOKEN, META_PAGE_ACCESS_TOKEN,
//   META_APP_SECRET (opcional), WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_NUMBER,
//   META_GRAPH_VERSION, DATA_DIR (ou RAILWAY_VOLUME_MOUNT_PATH)
//
// Contrato com o CRM (arquivo HTML / versão hospedada):
//   GET  /health               -> { ok, meta, whatsapp }
//   GET  /leads/pendentes      -> { leads: [...] }            (x-api-key OU sessão)
//   POST /leads/confirmar      <- { ids: [...] }              (x-api-key OU sessão)
//   POST /teste/lead           -> cria um lead fictício na fila (x-api-key OU sessão)
//   GET  /whatsapp/status      -> { conectado, numero }       (x-api-key OU sessão)
//   POST /whatsapp/enviar      <- { telefone, text }          (x-api-key OU sessão)
//   GET  /mensagens/pendentes  -> { mensagens: [...] }        (x-api-key OU sessão)
//   POST /mensagens/confirmar  <- { ids: [...] }              (x-api-key OU sessão)
//   GET  /webhook  (verificação da Meta)   POST /webhook (leadgen + mensagens WhatsApp)
//   GET  /api/auth/status      -> { setup, loggedIn, user }
//   POST /api/auth/setup       <- { user, password }          -> { token, user }
//   POST /api/auth/login       <- { user, password }          -> { token, user }
//   POST /api/auth/logout      -> { ok: true }
//   POST /api/auth/change      <- { currentPassword, newUser?, newPassword? }
//   GET  /api/state            -> { etapas, leads, msgs, seq, config }   (sessão)
//   PUT  /api/state            <- { etapas?, leads?, msgs?, seq?, config? } (sessão)
//   GET  /api/backup           -> { versao, exportado, etapas, leads, msgs, seq, config } (sessão)
//   POST /api/backup           <- { versao, etapas, leads, msgs, seq, config? } (sessão)
//   POST /api/leads/import     <- { leads: [...] }            -> { add, skip } (sessão)
//   GET  /api/integracao       -> { url, meta, whatsapp, pendentes } (sessão)
//   POST /api/integracao/sincronizar -> { leads, msgs }       (sessão)
//   POST /api/integracao/lead-teste  -> { ok, leads }         (sessão)
//   GET  /                     -> public/index.html (frontend hospedado)
//   GET  /<arquivo>            -> arquivo estático de public/

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { criarRobo } = require('./robo');
const comissoes = require('./comissoes');
const alertas = require('./alertas');

const PORT = Number(process.env.PORT || 3000);
const CRM_API_KEY = process.env.CRM_API_KEY || '';
const META_VERIFY_TOKEN = process.env.META_VERIFY_TOKEN || 'fm-invest-verify';
const META_PAGE_ACCESS_TOKEN = process.env.META_PAGE_ACCESS_TOKEN || '';
const META_APP_SECRET = process.env.META_APP_SECRET || '';
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN || '';
const WHATSAPP_PHONE_NUMBER_ID = process.env.WHATSAPP_PHONE_NUMBER_ID || '';
const WHATSAPP_NUMBER = process.env.WHATSAPP_NUMBER || '';
const GRAPH = process.env.META_GRAPH_VERSION || 'v21.0';

// Dados persistentes: DATA_DIR > volume da Railway > pasta data/ ao lado do script.
const DATA_DIR = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || path.join(__dirname, 'data');
const PUBLIC_DIR = path.join(__dirname, 'public');
const QUEUE_FILE = path.join(DATA_DIR, 'fila.json');
const STATE_FILE = path.join(DATA_DIR, 'crm.json');
const AUTH_FILE = path.join(DATA_DIR, 'auth.json');
fs.mkdirSync(DATA_DIR, { recursive: true });

// ---------- Persistência atômica (escreve tmp + rename) ----------
function atomicWrite(file, obj) {
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}
function persistQueue() { try { atomicWrite(QUEUE_FILE, queue); } catch (e) { console.error('persist fila falhou:', e.message); } }
function persistState() { try { atomicWrite(STATE_FILE, state); } catch (e) { console.error('persist estado falhou:', e.message); } }
function persistAuth() { try { atomicWrite(AUTH_FILE, auth); } catch (e) { console.error('persist auth falhou:', e.message); } }

// ---------- Fila (contrato atual) ----------
let queue = { leads: [], mensagens: [] };
try {
  if (fs.existsSync(QUEUE_FILE)) queue = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf8'));
} catch { queue = { leads: [], mensagens: [] }; }
queue.leads = queue.leads || [];
queue.mensagens = queue.mensagens || [];

// ---------- Estado do CRM ----------
const ETAPAS_PADRAO = [
  { id: 'entrada', nome: 'Entrada' },
  { id: 'form', nome: 'Formulário' },
  { id: 'insta', nome: 'Insta/Face' },
  { id: 'whats5', nome: 'WhatsApp 5x' },
  { id: 'whats2', nome: 'WhatsApp 2x' },
  { id: 'reaq', nome: 'Reaquecimento' },
  { id: 'reaq2', nome: 'Reaquecimento 2' },
  { id: 'ultima', nome: 'Última tentativa' },
  { id: 'conexao', nome: 'Conexão' },
  { id: 'qualif', nome: 'Qualificação' },
  { id: 'reuniao', nome: 'Reunião' },
  { id: 'proposta', nome: 'Proposta' },
  { id: 'digital', nome: 'Assinatura digital' },
  { id: 'fechamento', nome: 'Fechamento' },
  { id: 'geladeira', nome: 'Geladeira' },
];
function defaultState() {
  return {
    etapas: ETAPAS_PADRAO.map((e) => ({ ...e })),
    leads: [],
    msgs: {},
    seq: 1000,
    comissoes: { vendas: [], recebimentos: [], config: comissoes.normalizarConfigComissoes() },
    alertas: alertas.normalizarAlertas(),
    config: { backend: '', apiKey: '', autoSync: false, intervalo: 30, waAtivo: false, etapaEntrada: 'entrada' },
  };
}
let state = defaultState();
try {
  if (fs.existsSync(STATE_FILE)) {
    const s = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (Array.isArray(s.etapas)) state.etapas = s.etapas;
    if (Array.isArray(s.leads)) state.leads = s.leads;
    if (s.msgs && typeof s.msgs === 'object' && !Array.isArray(s.msgs)) state.msgs = s.msgs;
    if (typeof s.seq === 'number') state.seq = s.seq;
    if (s.comissoes && typeof s.comissoes === 'object') {
      const configAnterior = s.comissoes.config || {};
      state.comissoes = {
        vendas: Array.isArray(s.comissoes.vendas) ? s.comissoes.vendas : [],
        recebimentos: Array.isArray(s.comissoes.recebimentos) ? s.comissoes.recebimentos : [],
        config: comissoes.normalizarConfigComissoes(configAnterior),
      };
      // Migração única de versão de regras, agora com calendário oficial
      // Servopa de emissão do relatório em 2026, de manhã e dia de enviar a
      // nota fiscal, crédito apenas estimado e 2027 sinalizado como
      // estimado: recalcula agrupamentos não recebidos e preserva recebidos
      // e histórico importado.
      if (configAnterior.versaoRegras !== state.comissoes.config.versaoRegras && state.comissoes.vendas.length) {
        const r = comissoes.recalcularRecebimentos(
          state.comissoes.vendas, state.comissoes.recebimentos, state.comissoes.config);
        state.comissoes.vendas = r.vendas;
        state.comissoes.recebimentos = r.recebimentos;
        state.comissoes.config = r.config;
        persistState();
      }
    }
    state.alertas = alertas.normalizarAlertas(s.alertas);
    if (s.config && typeof s.config === 'object') state.config = { ...defaultState().config, ...s.config };
  }
} catch { state = defaultState(); }

// ---------- Robô de atendimento por WhatsApp (robo.js) ----------
// Nasce DESLIGADO e em SIMULAÇÃO; nada é enviado de verdade até o Fernando
// ligar o robô e desligar a simulação. Estado em DATA_DIR/robo.json.
const robo = criarRobo({ dataDir: DATA_DIR, getState: () => state, persistState });

// ---------- Acesso (auth.json) ----------
let auth = { user: null, password: null, sessions: [] };
try {
  if (fs.existsSync(AUTH_FILE)) {
    const a = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8'));
    if (typeof a.user === 'string') auth.user = a.user;
    if (typeof a.password === 'string') auth.password = a.password;
    if (Array.isArray(a.sessions)) auth.sessions = a.sessions;
  }
} catch { auth = { user: null, password: null, sessions: [] }; }
auth.sessions = (auth.sessions || []).filter((s) => s && typeof s.hash === 'string');

function sha256Hex(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }
function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  try { return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b)); } catch { return false; }
}
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64);
  return 'scrypt:' + salt.toString('hex') + ':' + hash.toString('hex');
}
function verifyPassword(pw, stored) {
  if (!stored || typeof stored !== 'string' || !stored.startsWith('scrypt:')) return false;
  const parts = stored.split(':');
  if (parts.length !== 3) return false;
  try {
    const hash = crypto.scryptSync(pw, Buffer.from(parts[1], 'hex'), 64);
    return crypto.timingSafeEqual(hash, Buffer.from(parts[2], 'hex'));
  } catch { return false; }
}
function pruneSessions() {
  const now = Date.now();
  auth.sessions = auth.sessions.filter((s) => s && Date.parse(s.expira || 0) > now);
}
function createSession() {
  const token = crypto.randomBytes(48).toString('hex');
  const now = Date.now();
  pruneSessions();
  auth.sessions.push({ hash: sha256Hex(token), criado: new Date(now).toISOString(), expira: new Date(now + 30 * 24 * 3600 * 1000).toISOString() });
  persistAuth();
  return token;
}
function validSessionToken(token) {
  if (!token || !auth.user) return null;
  pruneSessions();
  const hash = sha256Hex(token);
  const found = auth.sessions.find((s) => safeEqualHex(s.hash, hash));
  return found ? auth.user : null;
}
function bearerToken(req) {
  const h = req.headers['authorization'] || '';
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : '';
}

// Anti-força-bruta no login: após 10 falhas em 10 min do mesmo IP, 429.
const loginFails = new Map(); // ip -> { count, first }
function loginBlocked(ip) {
  const e = loginFails.get(ip);
  if (!e) return false;
  if (Date.now() - e.first > 10 * 60 * 1000) { loginFails.delete(ip); return false; }
  return e.count >= 10;
}
function recordLoginFail(ip) {
  const now = Date.now();
  const e = loginFails.get(ip);
  if (!e || now - e.first > 10 * 60 * 1000) loginFails.set(ip, { count: 1, first: now });
  else e.count += 1;
}
function clientIp(req) { return (req.socket && req.socket.remoteAddress) || 'desconhecido'; }

// ---------- Utilidades ----------
function nowISO() { return new Date().toISOString(); }
function onlyDigits(s) { return String(s || '').replace(/\D/g, ''); }
function normPhone(s) { return onlyDigits(s); }
function normEmail(s) { return String(s || '').trim().toLowerCase(); }

function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 2_000_000) req.destroy(); });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch { resolve({}); }
    });
  });
}

// Autenticação dos endpoints antigos: x-api-key OU token de sessão (em x-api-key ou Bearer).
function checkApiKey(req, res) {
  const token = bearerToken(req) || req.headers['x-api-key'] || '';
  if (token && validSessionToken(token)) return true;
  if (!CRM_API_KEY) { send(res, 500, { ok: false, erro: 'CRM_API_KEY não configurada no servidor' }); return false; }
  if (req.headers['x-api-key'] !== CRM_API_KEY) { send(res, 401, { ok: false, erro: 'x-api-key inválida' }); return false; }
  return true;
}
// Endpoints novos: exigem sessão válida (Bearer).
function requireSession(req, res) {
  const user = validSessionToken(bearerToken(req));
  if (!user) { send(res, 401, { ok: false, erro: 'sessão inválida ou expirada' }); return null; }
  return user;
}
function verifySignature(req, raw) {
  // Opcional: se META_APP_SECRET estiver configurado, valida X-Hub-Signature-256.
  if (!META_APP_SECRET) return true;
  const sig = req.headers['x-hub-signature-256'] || '';
  const expected = 'sha256=' + crypto.createHmac('sha256', META_APP_SECRET).update(raw).digest('hex');
  try { return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected)); } catch { return false; }
}

// ---------- Leads no estado do CRM ----------
function leadExists(extId, telefone, email) {
  const tel = normPhone(telefone);
  const em = normEmail(email);
  return state.leads.some((l) =>
    (extId && l.ext_id && String(l.ext_id) === String(extId)) ||
    (tel && normPhone(l.telefone) === tel) ||
    (em && normEmail(l.email) === em));
}
// Insere no estado do CRM; retorna o lead criado ou null (sem nome/telefone ou duplicado).
function addLeadToState(d) {
  const tel = normPhone(d.telefone);
  if (!d.nome || !tel) return null;
  if (leadExists(d.ext_id, d.telefone, d.email)) return null;
  const lead = {
    id: 'lead-' + (state.seq++),
    ext_id: d.ext_id ? String(d.ext_id) : '',
    nome: String(d.nome).trim(),
    telefone: String(d.telefone).trim(),
    email: normEmail(d.email),
    origem: d.origem || 'Meta Ads',
    interesse: d.interesse || '',
    valor: d.valor || '',
    obs: d.obs || '',
    etapa: (state.config && state.config.etapaEntrada) || 'entrada',
    campanha: d.campanha || '',
    anuncio: d.anuncio || '',
    formulario: d.formulario || '',
    criado: d.criado || nowISO(),
    atualizado: nowISO(),
    proximoRetorno: d.proximoRetorno || '',
    tarefas: Array.isArray(d.tarefas) ? d.tarefas : [],
    historico: [],
  };
  state.leads.push(lead);
  return lead;
}
function publicConfig() {
  const { apiKey, ...rest } = state.config || {};
  return rest;
}
function publicState() {
  return { etapas: state.etapas, leads: state.leads, msgs: state.msgs, seq: state.seq, comissoes: state.comissoes, alertas: state.alertas, config: publicConfig() };
}

// ---------- Meta / WhatsApp ----------
async function fetchLeadDetails(leadgenId) {
  if (!META_PAGE_ACCESS_TOKEN) return null;
  const url = `https://graph.facebook.com/${GRAPH}/${leadgenId}?access_token=${encodeURIComponent(META_PAGE_ACCESS_TOKEN)}`;
  const r = await fetch(url);
  const j = await r.json();
  if (!r.ok) { console.error('Graph leadgen erro:', j); return null; }
  const fields = {};
  for (const f of (j.field_data || [])) fields[f.name] = (f.values && f.values[0]) || '';
  return {
    ext_id: String(leadgenId),
    nome: fields.full_name || fields.nome || fields.name || '',
    telefone: fields.phone_number || fields.telefone || fields.whatsapp || '',
    email: fields.email || '',
    campanha: '', anuncio: '',
    formulario: String(j.form_id || ''),
    plataforma: 'Meta Ads',
    criado: j.created_time || nowISO(),
    _raw: fields,
  };
}

async function sendWhatsAppCloud(to, text) {
  if (!WHATSAPP_TOKEN || !WHATSAPP_PHONE_NUMBER_ID) {
    return { ok: false, erro: 'WhatsApp não configurado: defina WHATSAPP_TOKEN e WHATSAPP_PHONE_NUMBER_ID' };
  }
  const r = await fetch(`https://graph.facebook.com/${GRAPH}/${WHATSAPP_PHONE_NUMBER_ID}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to: onlyDigits(to), type: 'text', text: { preview_url: false, body: String(text || '') } }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return { ok: false, erro: j.error ? j.error.message : 'Falha no envio WhatsApp', detalhe: j };
  return { ok: true, id: (j.messages && j.messages[0] && j.messages[0].id) || '' };
}

// Sincroniza a fila com o estado do CRM: busca detalhes pendentes no Graph,
// importa leads para a etapa de entrada e mensagens para o lead por telefone.
async function sincronizarFila() {
  let leadsImportados = 0;
  let msgsImportadas = 0;
  for (const l of queue.leads) {
    if (l._pendente_detalhes && META_PAGE_ACCESS_TOKEN) {
      const det = await fetchLeadDetails(l.ext_id);
      if (det) {
        const keepAnuncio = l.anuncio;
        const keepCampanha = l.campanha;
        Object.assign(l, det);
        if (!l.anuncio) l.anuncio = keepAnuncio;
        if (!l.campanha) l.campanha = keepCampanha;
        delete l._pendente_detalhes;
      }
    }
  }
  const idsConfirmar = [];
  for (const l of [...queue.leads]) {
    if (!l.nome || !normPhone(l.telefone)) continue; // sem dados: fica na fila
    if (leadExists(l.ext_id, l.telefone, l.email)) { idsConfirmar.push(String(l.ext_id)); continue; } // já no CRM: só confirma
    const added = addLeadToState({ ...l, origem: 'Meta Ads' });
    if (added) { leadsImportados += 1; idsConfirmar.push(String(l.ext_id)); }
  }
  if (idsConfirmar.length) {
    const set = new Set(idsConfirmar);
    queue.leads = queue.leads.filter((l) => !set.has(String(l.ext_id)));
  }
  const msgsRestantes = [];
  for (const m of queue.mensagens) {
    const tel = normPhone(m.telefone);
    const lead = tel ? state.leads.find((l) => normPhone(l.telefone) === tel) : null;
    if (lead) {
      state.msgs[lead.id] = state.msgs[lead.id] || [];
      state.msgs[lead.id].push({ ext_id: m.ext_id, de: 'cliente', nome: m.nome || '', text: m.text || '', ts: m.ts || nowISO() });
      msgsImportadas += 1;
    } else {
      msgsRestantes.push(m);
    }
  }
  queue.mensagens = msgsRestantes;
  persistQueue();
  persistState();
  return { leads: leadsImportados, msgs: msgsImportadas };
}

function makeTestLead() {
  return { ext_id: 'teste-' + Date.now(), nome: 'Lead de Teste', telefone: '5541999999999', email: 'teste@exemplo.com', campanha: 'TESTE', anuncio: '', formulario: '', plataforma: 'Meta Ads', criado: nowISO() };
}

// ---------- Arquivos estáticos (frontend hospedado em public/) ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
};
function serveStatic(req, res, p) {
  if (req.method !== 'GET') return false;
  let rel = p === '/' ? 'index.html' : decodeURIComponent(p).replace(/^\/+/, '');
  const file = path.resolve(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep) && file !== PUBLIC_DIR) return false;
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return false;
    const ext = path.extname(file).toLowerCase();
    const body = fs.readFileSync(file);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': body.length });
    res.end(body);
    return true;
  } catch { return false; }
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  const p = u.pathname;

  // --- Verificação do webhook da Meta (GET) ---
  if (req.method === 'GET' && p === '/webhook') {
    const mode = u.searchParams.get('hub.mode');
    const token = u.searchParams.get('hub.verify_token');
    const challenge = u.searchParams.get('hub.challenge');
    if (mode === 'subscribe' && token === META_VERIFY_TOKEN) {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      return res.end(challenge || '');
    }
    return send(res, 403, { ok: false, erro: 'verify_token inválido' });
  }

  // --- Recebimento do webhook da Meta (POST): leadgen + mensagens WhatsApp ---
  if (req.method === 'POST' && p === '/webhook') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', async () => {
      if (!verifySignature(req, raw)) return send(res, 403, { ok: false, erro: 'assinatura inválida' });
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch {}
      try {
        let stateChanged = false;
        for (const entry of (body.entry || [])) {
          for (const ch of (entry.changes || [])) {
            // Lead Ads
            if (ch.field === 'leadgen' && ch.value && ch.value.leadgen_id) {
              const lead = await fetchLeadDetails(ch.value.leadgen_id);
              if (lead) {
                lead.campanha = String(ch.value.ad_id || lead.campanha || '');
                lead.anuncio = String(ch.value.ad_id || '');
                if (!queue.leads.find((l) => l.ext_id === lead.ext_id)) queue.leads.push(lead);
                // Auto-import: com nome e telefone, entra direto no CRM (sem duplicar).
                if (lead.nome && normPhone(lead.telefone)) {
                  if (addLeadToState({ ...lead, origem: 'Meta Ads' })) stateChanged = true;
                }
              } else {
                // Sem token da Página não dá para buscar os dados: guarda o ID para tentar depois.
                // Sem nome/telefone, NÃO entra no CRM agora (só na fila).
                if (!queue.leads.find((l) => l.ext_id === String(ch.value.leadgen_id))) {
                  queue.leads.push({ ext_id: String(ch.value.leadgen_id), nome: '', telefone: '', email: '', campanha: '', anuncio: String(ch.value.ad_id || ''), formulario: String(ch.value.form_id || ''), plataforma: 'Meta Ads', criado: nowISO(), _pendente_detalhes: true });
                }
              }
            }
            // WhatsApp inbound
            if (ch.value && ch.value.messages) {
              for (const m of ch.value.messages) {
                const contato = (ch.value.contacts && ch.value.contacts[0]) || {};
                queue.mensagens.push({ ext_id: String(m.id), telefone: String(m.from || ''), nome: contato.profile ? contato.profile.name : '', text: (m.text && m.text.body) || `[${m.type || 'mensagem'}]`, ts: nowISO() });
              }
            }
          }
        }
        persistQueue();
        if (stateChanged) persistState();
      } catch (e) { console.error('webhook erro:', e); }
      return send(res, 200, { ok: true });
    });
    return;
  }

  // --- Saúde ---
  if (p === '/health' && req.method === 'GET') {
    return send(res, 200, { ok: true, meta: Boolean(META_PAGE_ACCESS_TOKEN), whatsapp: Boolean(WHATSAPP_TOKEN && WHATSAPP_PHONE_NUMBER_ID) });
  }

  // --- Auth (público) ---
  if (p === '/api/auth/status' && req.method === 'GET') {
    const user = validSessionToken(bearerToken(req));
    return send(res, 200, { setup: Boolean(auth.user && auth.password), loggedIn: Boolean(user), user: user || null });
  }
  if (p === '/api/auth/setup' && req.method === 'POST') {
    const b = await readBody(req);
    if (auth.user && auth.password) return send(res, 403, { ok: false, erro: 'acesso já configurado' });
    const user = String(b.user || '').trim();
    const password = String(b.password || '');
    if (!user) return send(res, 400, { ok: false, erro: 'usuário é obrigatório' });
    if (password.length < 6) return send(res, 400, { ok: false, erro: 'senha mínima de 6 caracteres' });
    auth.user = user;
    auth.password = hashPassword(password);
    auth.sessions = [];
    persistAuth();
    const token = createSession();
    return send(res, 200, { token, user });
  }
  if (p === '/api/auth/login' && req.method === 'POST') {
    const ip = clientIp(req);
    if (loginBlocked(ip)) return send(res, 429, { ok: false, erro: 'muitas tentativas falhas; aguarde 10 minutos' });
    const b = await readBody(req);
    const user = String(b.user || '').trim();
    const password = String(b.password || '');
    if (!auth.user || !auth.password || user !== auth.user || !verifyPassword(password, auth.password)) {
      recordLoginFail(ip);
      return send(res, 401, { ok: false, erro: 'usuário ou senha inválidos' });
    }
    loginFails.delete(ip);
    const token = createSession();
    return send(res, 200, { token, user: auth.user });
  }
  if (p === '/api/auth/logout' && req.method === 'POST') {
    const token = bearerToken(req);
    if (token) {
      const hash = sha256Hex(token);
      auth.sessions = auth.sessions.filter((s) => !safeEqualHex(s.hash, hash));
      persistAuth();
    }
    return send(res, 200, { ok: true });
  }
  if (p === '/api/auth/change' && req.method === 'POST') {
    const user = requireSession(req, res);
    if (!user) return;
    const b = await readBody(req);
    if (!verifyPassword(String(b.currentPassword || ''), auth.password)) {
      return send(res, 401, { ok: false, erro: 'senha atual incorreta' });
    }
    const newUser = b.newUser !== undefined ? String(b.newUser || '').trim() : null;
    const newPassword = b.newPassword !== undefined ? String(b.newPassword || '') : null;
    if (newUser !== null && !newUser) return send(res, 400, { ok: false, erro: 'novo usuário inválido' });
    if (newPassword !== null && newPassword.length < 6) return send(res, 400, { ok: false, erro: 'nova senha mínima de 6 caracteres' });
    if (newUser !== null) auth.user = newUser;
    if (newPassword !== null) auth.password = hashPassword(newPassword);
    // Invalida as outras sessões; mantém a sessão atual.
    const currentHash = sha256Hex(bearerToken(req));
    auth.sessions = auth.sessions.filter((s) => safeEqualHex(s.hash, currentHash));
    persistAuth();
    return send(res, 200, { ok: true });
  }

  // --- Estado do CRM (exige sessão) ---
  if (p === '/api/state' && req.method === 'GET') {
    if (!requireSession(req, res)) return;
    return send(res, 200, publicState());
  }
  if (p === '/api/state' && req.method === 'PUT') {
    if (!requireSession(req, res)) return;
    const b = await readBody(req);
    if (b.etapas !== undefined && !Array.isArray(b.etapas)) return send(res, 400, { ok: false, erro: 'etapas deve ser um array' });
    if (b.leads !== undefined && !Array.isArray(b.leads)) return send(res, 400, { ok: false, erro: 'leads deve ser um array' });
    if (b.msgs !== undefined && (typeof b.msgs !== 'object' || b.msgs === null || Array.isArray(b.msgs))) return send(res, 400, { ok: false, erro: 'msgs deve ser um objeto' });
    if (b.seq !== undefined && typeof b.seq !== 'number') return send(res, 400, { ok: false, erro: 'seq deve ser um número' });
    if (b.config !== undefined && (typeof b.config !== 'object' || b.config === null || Array.isArray(b.config))) return send(res, 400, { ok: false, erro: 'config deve ser um objeto' });
    if (b.etapas !== undefined) state.etapas = b.etapas;
    // Gancho do robô: detecta transição de etapa (antiga x nova) antes de trocar os leads.
    const etapasAntigas = new Map((state.leads || []).map((l) => [l.id, l.etapa]));
    if (b.leads !== undefined) state.leads = b.leads;
    if (b.msgs !== undefined) state.msgs = b.msgs;
    if (b.seq !== undefined) state.seq = b.seq;
    if (b.config !== undefined) {
      const { apiKey, ...cfg } = b.config; // apiKey nunca é guardada no servidor
      state.config = { ...state.config, ...cfg };
    }
    persistState();
    // Agenda o passo 0 do robô para leads que entraram numa etapa de envio.
    for (const lead of (state.leads || [])) {
      if (etapasAntigas.has(lead.id)) robo.aoMudarEtapa(lead, etapasAntigas.get(lead.id));
    }
    robo.saveRobo();
    return send(res, 200, { ok: true });
  }

  // --- Backup (exige sessão) ---
  if (p === '/api/backup' && req.method === 'GET') {
    if (!requireSession(req, res)) return;
    return send(res, 200, { versao: 2, exportado: nowISO(), etapas: state.etapas, leads: state.leads, msgs: state.msgs, seq: state.seq, comissoes: state.comissoes, alertas: state.alertas, config: publicConfig() });
  }
  if (p === '/api/backup' && req.method === 'POST') {
    if (!requireSession(req, res)) return;
    const b = await readBody(req);
    if (!Array.isArray(b.leads)) return send(res, 400, { ok: false, erro: 'leads deve ser um array' });
    if (b.etapas !== undefined && !Array.isArray(b.etapas)) return send(res, 400, { ok: false, erro: 'etapas deve ser um array' });
    if (b.msgs !== undefined && (typeof b.msgs !== 'object' || b.msgs === null || Array.isArray(b.msgs))) return send(res, 400, { ok: false, erro: 'msgs deve ser um objeto' });
    state.etapas = Array.isArray(b.etapas) ? b.etapas : defaultState().etapas;
    state.leads = b.leads;
    state.msgs = (b.msgs && typeof b.msgs === 'object') ? b.msgs : {};
    if (typeof b.seq === 'number') state.seq = b.seq;
    if (b.comissoes && typeof b.comissoes === 'object') {
      const configBackup = b.comissoes.config || {};
      state.comissoes = {
        vendas: Array.isArray(b.comissoes.vendas) ? b.comissoes.vendas : [],
        recebimentos: Array.isArray(b.comissoes.recebimentos) ? b.comissoes.recebimentos : [],
        config: comissoes.normalizarConfigComissoes(configBackup),
      };
      // Backup de versão anterior também migra na restauração para o
      // calendário oficial de 2026, sem esperar reiniciar o servidor.
      if (configBackup.versaoRegras !== state.comissoes.config.versaoRegras && state.comissoes.vendas.length) {
        const r = comissoes.recalcularRecebimentos(
          state.comissoes.vendas, state.comissoes.recebimentos, state.comissoes.config);
        state.comissoes.vendas = r.vendas;
        state.comissoes.recebimentos = r.recebimentos;
        state.comissoes.config = r.config;
      }
    }
    state.alertas = alertas.normalizarAlertas(b.alertas);
    if (b.config && typeof b.config === 'object') {
      const { apiKey, ...cfg } = b.config; // apiKey do backup é ignorada
      state.config = { ...defaultState().config, ...cfg };
    }
    persistState();
    return send(res, 200, { ok: true, leads: state.leads.length });
  }

  // --- Importar CSV (exige sessão) ---
  if (p === '/api/leads/import' && req.method === 'POST') {
    if (!requireSession(req, res)) return;
    const b = await readBody(req);
    if (!Array.isArray(b.leads)) return send(res, 400, { ok: false, erro: 'leads deve ser um array' });
    let add = 0;
    let skip = 0;
    for (const item of b.leads) {
      const nome = String((item && item.nome) || '').trim();
      const telefone = String((item && item.telefone) || '').trim();
      if (!nome || !normPhone(telefone)) { skip += 1; continue; }
      const added = addLeadToState({
        nome,
        telefone,
        email: item.email || '',
        origem: item.origem || 'Importação CSV',
        interesse: item.interesse || '',
        valor: item.valor || '',
        obs: item.obs || '',
      });
      if (added) add += 1; else skip += 1;
    }
    if (add) persistState();
    return send(res, 200, { add, skip });
  }

  // --- Integração (exige sessão) ---
  if (p === '/api/integracao' && req.method === 'GET') {
    if (!requireSession(req, res)) return;
    return send(res, 200, {
      url: 'mesma origem',
      meta: Boolean(META_PAGE_ACCESS_TOKEN),
      whatsapp: Boolean(WHATSAPP_TOKEN && WHATSAPP_PHONE_NUMBER_ID),
      pendentes: { leads: queue.leads.length, mensagens: queue.mensagens.length },
    });
  }
  if (p === '/api/integracao/sincronizar' && req.method === 'POST') {
    if (!requireSession(req, res)) return;
    const r = await sincronizarFila();
    return send(res, 200, r);
  }
  if (p === '/api/integracao/lead-teste' && req.method === 'POST') {
    if (!requireSession(req, res)) return;
    queue.leads.push(makeTestLead());
    persistQueue();
    const r = await sincronizarFila();
    return send(res, 200, { ok: true, leads: r.leads });
  }


  // --- Alertas: nota fiscal, follow-up e retornos (exige sessão) ---
  if (p === '/api/alertas' && req.method === 'GET') {
    if (!requireSession(req, res)) return;
    state.alertas = alertas.normalizarAlertas(state.alertas);
    return send(res, 200, { ok: true, ...alertas.gerarAlertas(state) });
  }
  if (p === '/api/alertas/acao' && req.method === 'POST') {
    if (!requireSession(req, res)) return;
    const b = await readBody(req);
    const r = alertas.aplicarAcao(state, b);
    if (!r.ok) return send(res, 400, r);
    persistState();
    return send(res, 200, r);
  }
  if (p === '/api/alertas/config' && req.method === 'POST') {
    if (!requireSession(req, res)) return;
    const b = await readBody(req);
    const r = alertas.atualizarConfig(state, b);
    persistState();
    return send(res, 200, { ...r, ...alertas.gerarAlertas(state) });
  }

  // --- Comissões (exige sessão) ---
  if (p === '/api/comissoes' && req.method === 'GET') {
    if (!requireSession(req, res)) return;
    state.comissoes.config = comissoes.normalizarConfigComissoes(state.comissoes.config);
    return send(res, 200, { ok: true, vendas: state.comissoes.vendas, recebimentos: state.comissoes.recebimentos, config: state.comissoes.config, resumo: comissoes.resumoPainel(state.comissoes.recebimentos, undefined, state.comissoes.vendas, state.comissoes.config) });
  }
  if (p === '/api/comissoes/venda' && req.method === 'POST') {
    if (!requireSession(req, res)) return;
    const b = await readBody(req);
    const idGen = () => 'venda-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
    state.comissoes.config = comissoes.normalizarConfigComissoes(state.comissoes.config);
    const venda = comissoes.normalizarVenda(b.venda || b, idGen, state.comissoes.config.faixaAtual);
    if (!venda.cliente || !venda.dataVenda || !(venda.credito > 0)) {
      return send(res, 400, { ok: false, erro: 'cliente, data da venda e valor do crédito são obrigatórios' });
    }
    const idx = state.comissoes.vendas.findIndex((v) => v.id === venda.id);
    const atuais = state.comissoes.recebimentos.filter((r) => r.vendaId === venda.id);
    const agenda = comissoes.regenerarAgenda(venda, atuais, undefined, state.comissoes.config);
    if (idx >= 0) state.comissoes.vendas[idx] = venda; else state.comissoes.vendas.push(venda);
    state.comissoes.recebimentos = state.comissoes.recebimentos.filter((r) => r.vendaId !== venda.id).concat(agenda);
    persistState();
    return send(res, 200, { ok: true, venda, recebimentos: agenda, resumo: comissoes.resumoPainel(state.comissoes.recebimentos, undefined, state.comissoes.vendas, state.comissoes.config) });
  }
  if (p === '/api/comissoes/venda/excluir' && req.method === 'POST') {
    if (!requireSession(req, res)) return;
    const b = await readBody(req);
    state.comissoes.vendas = state.comissoes.vendas.filter((v) => v.id !== b.id);
    state.comissoes.recebimentos = state.comissoes.recebimentos.filter((r) => r.vendaId !== b.id);
    persistState();
    return send(res, 200, { ok: true, resumo: comissoes.resumoPainel(state.comissoes.recebimentos, undefined, state.comissoes.vendas, state.comissoes.config) });
  }
  if (p === '/api/comissoes/recebimento' && req.method === 'POST') {
    if (!requireSession(req, res)) return;
    const b = await readBody(req);
    const r = state.comissoes.recebimentos.find((x) => x.id === b.id);
    if (!r) return send(res, 404, { ok: false, erro: 'recebimento não encontrado' });
    if (b.recebido) { r.status = 'recebida'; r.recebidoEm = nowISO(); }
    else {
      delete r.recebidoEm;
      r.status = r.tipo === 'retida' && !r.data ? 'retida' : (r.data && r.data <= new Date().toISOString().slice(0, 10) ? 'a-receber' : 'prevista');
    }
    persistState();
    return send(res, 200, { ok: true, recebimento: r, resumo: comissoes.resumoPainel(state.comissoes.recebimentos, undefined, state.comissoes.vendas, state.comissoes.config) });
  }
  if (p === '/api/comissoes/faixa' && req.method === 'POST') {
    if (!requireSession(req, res)) return;
    const b = await readBody(req);
    try {
      const r = comissoes.trocarFaixa(state.comissoes.config, b.faixa, state.comissoes.vendas, state.comissoes.recebimentos);
      state.comissoes.config = r.config;
      state.comissoes.vendas = r.vendas;
      state.comissoes.recebimentos = r.recebimentos;
      persistState();
      return send(res, 200, { ok: true, config: state.comissoes.config, recalculados: r.recalculados, resumo: comissoes.resumoPainel(state.comissoes.recebimentos, undefined, state.comissoes.vendas, state.comissoes.config) });
    } catch (e) { return send(res, 400, { ok: false, erro: e.message }); }
  }
  if (p === '/api/comissoes/faixa/config' && req.method === 'POST') {
    if (!requireSession(req, res)) return;
    const b = await readBody(req);
    try {
      const r = comissoes.atualizarFaixa(state.comissoes.config, b.faixa, b, state.comissoes.vendas, state.comissoes.recebimentos);
      state.comissoes.config = r.config;
      state.comissoes.vendas = r.vendas;
      state.comissoes.recebimentos = r.recebimentos;
      persistState();
      return send(res, 200, { ok: true, config: state.comissoes.config, recalculados: r.recalculados, resumo: comissoes.resumoPainel(state.comissoes.recebimentos, undefined, state.comissoes.vendas, state.comissoes.config) });
    } catch (e) { return send(res, 400, { ok: false, erro: e.message }); }
  }
  if (p === '/api/comissoes/importar' && req.method === 'POST') {
    if (!requireSession(req, res)) return;
    const b = await readBody(req);
    if (!b.csv || typeof b.csv !== 'string') return send(res, 400, { ok: false, erro: 'csv é obrigatório' });
    const idGen = () => 'venda-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
    state.comissoes.config = comissoes.normalizarConfigComissoes(state.comissoes.config);
    const novas = comissoes.vendasDaBaseServopa(b.csv, idGen, state.comissoes.config.faixaAtual);
    const existentes = new Set(state.comissoes.vendas.map((v) => comissoes.chaveDedupe(v)).filter(Boolean));
    let add = 0; let skip = 0;
    for (const venda of novas) {
      const chave = comissoes.chaveDedupe(venda);
      if (chave && existentes.has(chave)) { skip += 1; continue; }
      if (chave) existentes.add(chave);
      state.comissoes.vendas.push(venda);
      state.comissoes.recebimentos.push(...comissoes.gerarAgenda(venda, undefined, state.comissoes.config));
      add += 1;
    }
    if (add) persistState();
    return send(res, 200, { ok: true, add, skip, resumo: comissoes.resumoPainel(state.comissoes.recebimentos, undefined, state.comissoes.vendas, state.comissoes.config) });
  }

  if (p === '/api/comissoes/importar-historico' && req.method === 'POST') {
    if (!requireSession(req, res)) return;
    const b = await readBody(req);
    const csvs = Array.isArray(b.csvs) ? b.csvs.filter((c) => typeof c === 'string') : (typeof b.csv === 'string' ? [b.csv] : []);
    if (!csvs.length) return send(res, 400, { ok: false, erro: 'csv ou csvs é obrigatório' });
    state.comissoes.config = comissoes.normalizarConfigComissoes(state.comissoes.config);
    const r = comissoes.aplicarHistoricoServopa(state.comissoes.vendas, state.comissoes.recebimentos, csvs, state.comissoes.config);
    state.comissoes.recebimentos = r.recebimentos;
    if (r.aplicados) persistState();
    return send(res, 200, { ok: true, aplicados: r.aplicados, semVenda: r.semVenda, duplicados: r.duplicados, resumo: comissoes.resumoPainel(state.comissoes.recebimentos, undefined, state.comissoes.vendas, state.comissoes.config) });
  }

  // --- Robô de atendimento por WhatsApp (exige sessão) ---
  if (p === '/api/robo/status' && req.method === 'GET') {
    if (!requireSession(req, res)) return;
    return send(res, 200, robo.status());
  }
  if (p === '/api/robo/qr' && req.method === 'GET') {
    if (!requireSession(req, res)) return;
    return send(res, 200, { ok: true, qr: robo.wa.qr || null, conectado: robo.wa.conectado, numero: robo.wa.numero || '' });
  }
  if (p === '/api/robo/ligar' && req.method === 'POST') {
    if (!requireSession(req, res)) return;
    // Liga o robô; NÃO dispara envios imediatos: só passa a processar ações
    // vencidas no tick (a cada 60s), com todas as proteções.
    return send(res, 200, robo.ligar());
  }
  if (p === '/api/robo/pausar' && req.method === 'POST') {
    if (!requireSession(req, res)) return;
    return send(res, 200, robo.pausar());
  }
  if (p === '/api/robo/config' && req.method === 'POST') {
    if (!requireSession(req, res)) return;
    const b = await readBody(req);
    if (typeof b.simular !== 'boolean') return send(res, 400, { ok: false, erro: 'simular deve ser true ou false' });
    return send(res, 200, robo.setSimular(b.simular));
  }
  if (p === '/api/robo/reagendar-proximo' && req.method === 'POST') {
    if (!requireSession(req, res)) return;
    const b = await readBody(req);
    const r = robo.reagendarProximoEnvio(b.paraISO);
    return send(res, r.ok ? 200 : 400, r);
  }
  if (p === '/api/robo/teste' && req.method === 'POST') {
    if (!requireSession(req, res)) return;
    const b = await readBody(req);
    if (!b.leadId) return send(res, 400, { ok: false, erro: 'leadId é obrigatório' });
    const r = robo.simularPasso(String(b.leadId));
    if (!r.ok) return send(res, 404, r);
    return send(res, 200, r);
  }
  if (p === '/api/robo/teste-entrega' && req.method === 'POST') {
    if (!requireSession(req, res)) return;
    const b = await readBody(req);
    if (!b.telefone) return send(res, 400, { ok: false, erro: 'telefone do número controlado é obrigatório' });
    const r = await robo.enviarTesteControlado(String(b.telefone), { timeoutReciboMs: b.timeoutReciboMs });
    return send(res, (r.ok || r.destinoMascarado) ? 200 : 400, r);
  }
  if (p === '/api/robo/log' && req.method === 'GET') {
    if (!requireSession(req, res)) return;
    return send(res, 200, { ok: true, log: (robo.robo.log || []).slice(-50) });
  }

  // --- Contrato do CRM (x-api-key OU sessão) ---
  if (p === '/leads/pendentes' && req.method === 'GET') {
    if (!checkApiKey(req, res)) return;
    return send(res, 200, { leads: queue.leads });
  }
  if (p === '/leads/confirmar' && req.method === 'POST') {
    if (!checkApiKey(req, res)) return;
    const b = await readBody(req);
    const ids = new Set((b.ids || []).map(String));
    queue.leads = queue.leads.filter((l) => !ids.has(String(l.ext_id)));
    persistQueue();
    return send(res, 200, { ok: true, restantes: queue.leads.length });
  }
  if (p === '/teste/lead' && req.method === 'POST') {
    if (!checkApiKey(req, res)) return;
    const lead = makeTestLead();
    queue.leads.push(lead);
    persistQueue();
    return send(res, 200, { ok: true, lead });
  }
  if (p === '/whatsapp/status' && req.method === 'GET') {
    if (!checkApiKey(req, res)) return;
    return send(res, 200, { conectado: Boolean(WHATSAPP_TOKEN && WHATSAPP_PHONE_NUMBER_ID), numero: WHATSAPP_NUMBER || '' });
  }
  if (p === '/whatsapp/enviar' && req.method === 'POST') {
    if (!checkApiKey(req, res)) return;
    const b = await readBody(req);
    if (!b.telefone || !b.text) return send(res, 400, { ok: false, erro: 'telefone e text são obrigatórios' });
    // Cloud API configurada: comportamento atual. Sem token/phone id, o
    // envio manual do chat sai pela sessão WhatsApp Web do robô, e só é
    // ok com a confirmação do WhatsApp (ack), como a tela do chat promete.
    const r = (WHATSAPP_TOKEN && WHATSAPP_PHONE_NUMBER_ID)
      ? await sendWhatsAppCloud(b.telefone, b.text)
      : await robo.enviarManual(b.telefone, b.text);
    if (!r.ok) return send(res, 503, r);
    return send(res, 200, r);
  }
  if (p === '/mensagens/pendentes' && req.method === 'GET') {
    if (!checkApiKey(req, res)) return;
    return send(res, 200, { mensagens: queue.mensagens });
  }
  if (p === '/mensagens/confirmar' && req.method === 'POST') {
    if (!checkApiKey(req, res)) return;
    const b = await readBody(req);
    const ids = new Set((b.ids || []).map(String));
    queue.mensagens = queue.mensagens.filter((m) => !ids.has(String(m.ext_id)));
    persistQueue();
    return send(res, 200, { ok: true, restantes: queue.mensagens.length });
  }

  // --- Frontend hospedado (arquivos estáticos em public/) ---
  if (req.method === 'GET' && serveStatic(req, res, p)) return;

  return send(res, 404, { ok: false, erro: 'rota não encontrada: ' + p });
});

server.listen(PORT, () => {
  console.log(`crm_servidor rodando na porta ${PORT}`);
  console.log(`DATA_DIR: ${DATA_DIR}`);
  console.log(`Meta configurado: ${Boolean(META_PAGE_ACCESS_TOKEN)} | WhatsApp configurado: ${Boolean(WHATSAPP_TOKEN && WHATSAPP_PHONE_NUMBER_ID)}`);
  console.log(`Robô: ativo=${robo.robo.ativo} simular=${robo.robo.simular} intervalos=${robo.robo.intervalos.length}`);
  robo.iniciar(); // tick a cada 60s + tentativa de sessão WhatsApp Web (QR)
});
