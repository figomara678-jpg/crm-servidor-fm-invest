// crm_servidor.js — Servidor do CRM Consórcio Servopa – Fm Invest
// Node.js sem dependências externas (só módulos nativos).
// Rode com:  node crm_servidor.js
// Variáveis de ambiente (ver .env.example):
//   PORT, CRM_API_KEY, META_VERIFY_TOKEN, META_PAGE_ACCESS_TOKEN,
//   META_APP_SECRET (opcional), WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_NUMBER
//
// Contrato com o CRM (arquivo HTML):
//   GET  /health               -> { ok, meta, whatsapp }
//   GET  /leads/pendentes      -> { leads: [{ ext_id, nome, telefone, email, campanha, anuncio, formulario, plataforma, criado }] }
//   POST /leads/confirmar      <- { ids: [...] }
//   POST /teste/lead           -> cria um lead fictício na fila
//   GET  /whatsapp/status      -> { conectado, numero }
//   POST /whatsapp/enviar      <- { telefone, text }  -> { ok, id }
//   GET  /mensagens/pendentes  -> { mensagens: [{ ext_id, telefone, nome, text, ts }] }
//   POST /mensagens/confirmar  <- { ids: [...] }
//   GET  /webhook  (verificação da Meta)   POST /webhook (leadgen + mensagens WhatsApp)

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 3000);
const CRM_API_KEY = process.env.CRM_API_KEY || '';
const META_VERIFY_TOKEN = process.env.META_VERIFY_TOKEN || 'fm-invest-verify';
const META_PAGE_ACCESS_TOKEN = process.env.META_PAGE_ACCESS_TOKEN || '';
const META_APP_SECRET = process.env.META_APP_SECRET || '';
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN || '';
const WHATSAPP_PHONE_NUMBER_ID = process.env.WHATSAPP_PHONE_NUMBER_ID || '';
const WHATSAPP_NUMBER = process.env.WHATSAPP_NUMBER || '';
const GRAPH = process.env.META_GRAPH_VERSION || 'v21.0';

const DATA_DIR = path.join(__dirname, 'data');
const QUEUE_FILE = path.join(DATA_DIR, 'fila.json');
fs.mkdirSync(DATA_DIR, { recursive: true });

let queue = { leads: [], mensagens: [] };
try {
  if (fs.existsSync(QUEUE_FILE)) queue = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf8'));
} catch { queue = { leads: [], mensagens: [] }; }
queue.leads = queue.leads || [];
queue.mensagens = queue.mensagens || [];

function persist() {
  try { fs.writeFileSync(QUEUE_FILE, JSON.stringify(queue, null, 2)); } catch (e) { console.error('persist falhou:', e.message); }
}
function nowISO() { return new Date().toISOString(); }
function onlyDigits(s) { return String(s || '').replace(/\D/g, ''); }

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
function checkApiKey(req, res) {
  if (!CRM_API_KEY) { send(res, 500, { ok: false, erro: 'CRM_API_KEY não configurada no servidor' }); return false; }
  if (req.headers['x-api-key'] !== CRM_API_KEY) { send(res, 401, { ok: false, erro: 'x-api-key inválida' }); return false; }
  return true;
}
function verifySignature(req, raw) {
  // Opcional: se META_APP_SECRET estiver configurado, valida X-Hub-Signature-256.
  if (!META_APP_SECRET) return true;
  const sig = req.headers['x-hub-signature-256'] || '';
  const expected = 'sha256=' + crypto.createHmac('sha256', META_APP_SECRET).update(raw).digest('hex');
  try { return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected)); } catch { return false; }
}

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
        for (const entry of (body.entry || [])) {
          for (const ch of (entry.changes || [])) {
            // Lead Ads
            if (ch.field === 'leadgen' && ch.value && ch.value.leadgen_id) {
              const lead = await fetchLeadDetails(ch.value.leadgen_id);
              if (lead) {
                lead.campanha = String(ch.value.ad_id || lead.campanha || '');
                lead.anuncio = String(ch.value.ad_id || '');
                if (!queue.leads.find((l) => l.ext_id === lead.ext_id)) queue.leads.push(lead);
              } else {
                // Sem token da Página não dá para buscar os dados: guarda o ID para tentar depois.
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
        persist();
      } catch (e) { console.error('webhook erro:', e); }
      return send(res, 200, { ok: true });
    });
    return;
  }

  // --- Contrato do CRM (exige x-api-key) ---
  if (p === '/health' && req.method === 'GET') {
    return send(res, 200, { ok: true, meta: Boolean(META_PAGE_ACCESS_TOKEN), whatsapp: Boolean(WHATSAPP_TOKEN && WHATSAPP_PHONE_NUMBER_ID) });
  }
  if (p === '/leads/pendentes' && req.method === 'GET') {
    if (!checkApiKey(req, res)) return;
    return send(res, 200, { leads: queue.leads });
  }
  if (p === '/leads/confirmar' && req.method === 'POST') {
    if (!checkApiKey(req, res)) return;
    const b = await readBody(req);
    const ids = new Set((b.ids || []).map(String));
    queue.leads = queue.leads.filter((l) => !ids.has(String(l.ext_id)));
    persist();
    return send(res, 200, { ok: true, restantes: queue.leads.length });
  }
  if (p === '/teste/lead' && req.method === 'POST') {
    if (!checkApiKey(req, res)) return;
    const lead = { ext_id: 'teste-' + Date.now(), nome: 'Lead de Teste', telefone: '5541999999999', email: 'teste@exemplo.com', campanha: 'TESTE', anuncio: '', formulario: '', plataforma: 'Meta Ads', criado: nowISO() };
    queue.leads.push(lead);
    persist();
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
    const r = await sendWhatsAppCloud(b.telefone, b.text);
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
    persist();
    return send(res, 200, { ok: true, restantes: queue.mensagens.length });
  }

  if (p === '/' && req.method === 'GET') {
    return send(res, 200, { ok: true, servico: 'crm_servidor.js — Consórcio Servopa Fm Invest', endpoints: ['GET /health', 'GET /leads/pendentes', 'POST /leads/confirmar', 'POST /teste/lead', 'GET /whatsapp/status', 'POST /whatsapp/enviar', 'GET /mensagens/pendentes', 'POST /mensagens/confirmar', 'GET/POST /webhook'] });
  }
  return send(res, 404, { ok: false, erro: 'rota não encontrada: ' + p });
});

server.listen(PORT, () => {
  console.log(`crm_servidor rodando na porta ${PORT}`);
  console.log(`Meta configurado: ${Boolean(META_PAGE_ACCESS_TOKEN)} | WhatsApp configurado: ${Boolean(WHATSAPP_TOKEN && WHATSAPP_PHONE_NUMBER_ID)}`);
});
