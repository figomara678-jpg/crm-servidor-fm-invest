# Servidor do CRM — Consórcio Servopa · Fm Invest (versão hospedada)

Backend completo do CRM: recebe o webhook da Meta, envia WhatsApp pela API oficial,
**guarda o estado do CRM no servidor** (leads, funil, mensagens e configurações),
protege o acesso com login e senha e **serve o próprio frontend** na mesma origem.

## O que ele faz

- Recebe o webhook da Meta quando chega um lead do anúncio (Lead Ads), busca nome, telefone e e-mail na Graph API e deixa o lead na fila para o CRM buscar. Se o lead já vier com nome e telefone, ele também entra direto no estado do CRM, na etapa de entrada.
- Envia WhatsApp pela API oficial do WhatsApp Business (Cloud API).
- Recebe as respostas dos clientes no WhatsApp e deixa na fila para o CRM mostrar no Chat.
- Guarda a fila em `data/fila.json`, o estado do CRM em `data/crm.json` e o acesso em `data/auth.json` — nada se perde ao reiniciar.
- Serve o frontend do CRM como arquivos estáticos da pasta `public/` (o `index.html` do sistema vai ali), na mesma origem do backend, sem expor a chave da API no navegador.
- Os endpoints antigos (`/leads/pendentes`, `/whatsapp/enviar` etc.) aceitam `x-api-key` **ou** o token de sessão do login (`Authorization: Bearer`), para o frontend hospedado usar os mesmos endpoints.

Contrato com o CRM:
`GET /health`, `GET /leads/pendentes`, `POST /leads/confirmar`, `POST /teste/lead`,
`GET /whatsapp/status`, `POST /whatsapp/enviar`, `GET /mensagens/pendentes`, `POST /mensagens/confirmar`,
`GET/POST /webhook`.

Novos endpoints (ver seção "API" abaixo):
`GET /api/auth/status`, `POST /api/auth/setup`, `POST /api/auth/login`, `POST /api/auth/logout`, `POST /api/auth/change`,
`GET/PUT /api/state`, `GET/POST /api/backup`, `POST /api/leads/import`,
`GET /api/integracao`, `POST /api/integracao/sincronizar`, `POST /api/integracao/lead-teste`.

## 1. Colocar no ar (Railway, plano Hobby)

1. Crie um **Volume** na Railway e monte-o no serviço (ex.: caminho `/data`). O servidor usa o volume automaticamente pela variável `RAILWAY_VOLUME_MOUNT_PATH`; sem volume, os dados ficam na pasta `data/` do projeto e se perdem a cada deploy/redeploy.
2. Comando de início: `node crm_servidor.js` (ou `npm start`).
3. Em **Variables**, preencha as variáveis do `.env.example`.
4. O plano **Hobby (US$ 5/mês, inclui US$ 5 de uso)** cobre este servidor pequeno com folga. Sem plano pago, o crédito de teste expira e o serviço para.
5. Anote a URL pública, ex.: `https://crm-servidor-fm-invest-production.up.railway.app`

Sem hospedagem o servidor só funciona no seu computador, e a Meta não consegue avisar ele quando chega lead. Por isso hospedar é obrigatório para o automático funcionar.

## 2. Variáveis que você precisa pegar na Meta

**Nunca mande tokens no chat. Cole só no painel da Railway, em Variables.**

| Variável | Onde pegar |
|---|---|
| `CRM_API_KEY` | Invente uma senha longa. A mesma vai no CRM, em Integrações › Meta Ads › Chave de acesso do CRM. |
| `META_VERIFY_TOKEN` | Invente um texto. O mesmo vai na configuração do webhook na Meta. |
| `META_PAGE_ACCESS_TOKEN` | Meta for Developers › seu app › Graph API Explorer, ou token da Página com permissão `leads_retrieval`. Sem ele, o servidor recebe o aviso do lead mas não consegue buscar nome/telefone/e-mail. |
| `META_APP_SECRET` | Opcional. Meta for Developers › seu app › Configurações. |
| `WHATSAPP_TOKEN` | Meta for Developers › seu app › WhatsApp › API Setup › Token temporário (24h, só para teste) ou token permanente de usuário do sistema. |
| `WHATSAPP_PHONE_NUMBER_ID` | Na mesma tela API Setup, em Phone number ID. |
| `WHATSAPP_NUMBER` | Seu número do WhatsApp Business, ex.: +55 41 98820-1001. |
| `DATA_DIR` | Opcional. Pasta dos dados (`fila.json`, `crm.json`, `auth.json`). Na Railway deixe vazio: o servidor usa o volume montado (`RAILWAY_VOLUME_MOUNT_PATH`). Localmente, ex.: `DATA_DIR=./data`. |

## 3. Configurar o webhook na Meta

No Meta for Developers, no seu app:

1. **Webhooks › Adicionar assinatura:** URL `https://SUA-URL/webhook`, token de verificação = `META_VERIFY_TOKEN`, assine o campo `leadgen` do objeto **Page**.
2. **WhatsApp › Configuração do webhook:** mesma URL, assine `messages` do objeto **whatsapp_business_account**.
3. Na Página do Facebook, assine o app para receber leads (Webhooks da Página / Lead Ads).

## 4. Ligar no CRM

Na versão hospedada, o frontend abre na própria URL do servidor (`https://SUA-URL/`). No primeiro acesso, crie o acesso em **Integrações › Acesso e segurança** (usuário + senha); depois disso, só o login abre o sistema. A senha fica guardada apenas como hash (scrypt) e a sessão dura 30 dias por dispositivo.

Em **Integrações › Meta Ads**:

- URL do servidor: `https://SUA-URL` (mesma origem; o campo pode ficar vazio)
- Etapa onde o lead entra: Entrada
- Salvar, Testar conexão, depois **Enviar lead de teste** e **Sincronizar agora**.

Na aba **WhatsApp**, ligue o envio e toque em **Testar WhatsApp**.

## 5. Regra importante do WhatsApp

Depois de 24 horas sem resposta do cliente, só dá para iniciar conversa com um **modelo de mensagem aprovado** pela Meta. O envio de texto livre fora dessa janela será recusado e aparece como “falhou” no chat. Para reaquecimento (leads parados), crie um modelo aprovado em WhatsApp Manager › Modelos, ex.: “Olá, {{1}}, aqui é o Fernando Mattos…”.

## API (novos endpoints)

Autenticação: `Authorization: Bearer <token>` (token de 30 dias criado no setup/login). A senha é guardada como hash scrypt com salt; após 10 falhas de login em 10 minutos do mesmo IP, o login responde 429.

| Endpoint | Descrição |
|---|---|
| `GET /api/auth/status` | `{ setup, loggedIn, user }` — público |
| `POST /api/auth/setup` | `{ user, password }` (mín. 6 caracteres) — só quando ainda não há acesso; já abre sessão e devolve `{ token, user }` |
| `POST /api/auth/login` | `{ user, password }` → `{ token, user }` |
| `POST /api/auth/logout` | Invalida a sessão atual |
| `POST /api/auth/change` | `{ currentPassword, newUser?, newPassword? }` — exige a senha atual e invalida as outras sessões |
| `GET /api/state` | Estado do CRM `{ etapas, leads, msgs, seq, config }` (config sem `apiKey`) |
| `PUT /api/state` | Atualiza só os campos enviados e persiste em `crm.json` |
| `GET /api/backup` | Backup no formato do CRM original `{ versao: 1, exportado, etapas, leads, msgs, seq, config }` |
| `POST /api/backup` | Restaura o backup (valida que `leads` é array; `apiKey` no config é ignorada) → `{ ok, leads: N }` |
| `POST /api/leads/import` | Importa CSV `{ leads: [{ nome, telefone, email, origem, interesse, valor, obs }] }` → `{ add, skip }` (só entram nome + telefone; sem duplicar por telefone/e-mail) |
| `GET /api/integracao` | `{ url: "mesma origem", meta, whatsapp, pendentes: { leads, mensagens } }` |
| `POST /api/integracao/sincronizar` | Busca detalhes pendentes no Graph, importa leads da fila e mensagens por telefone → `{ leads, msgs }` |
| `POST /api/integracao/lead-teste` | Cria o lead de teste na fila e sincroniza → `{ ok, leads }` |

Estado inicial: 15 etapas do funil (Entrada → Geladeira), `leads: []`, `msgs: {}`, `seq: 1000`, `config: { backend: "", apiKey: "", autoSync: false, intervalo: 30, waAtivo: false, etapaEntrada: "entrada" }`.

## Teste local (antes de hospedar)

```bash
DATA_DIR=/tmp/crm-teste CRM_API_KEY=chave-teste META_VERIFY_TOKEN=verify-teste node crm_servidor.js
curl http://localhost:3000/health
curl http://localhost:3000/api/auth/status
curl -X POST -H "Content-Type: application/json" -d '{"user":"fernando","password":"senha123"}' http://localhost:3000/api/auth/setup
curl -H "Authorization: Bearer TOKEN" http://localhost:3000/api/state
curl -X POST -H "x-api-key: chave-teste" http://localhost:3000/teste/lead
curl -X POST -H "Authorization: Bearer TOKEN" http://localhost:3000/api/integracao/sincronizar
```

## Arquivos

- `crm_servidor.js` — o servidor (Node.js, sem dependências externas)
- `public/` — frontend hospedado (`index.html` do CRM vai aqui)
- `.env.example` — modelo das variáveis
- `package.json` — `npm start` roda o servidor
- `data/fila.json` — fila de leads/mensagens (criado automaticamente)
- `data/crm.json` — estado do CRM (etapas, leads, mensagens, config)
- `data/auth.json` — acesso (usuário, hash da senha, sessões)
