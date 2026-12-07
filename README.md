# Servidor do CRM — Consórcio Servopa · Fm Invest

Liga o seu sistema (o HTML) à Meta e ao WhatsApp **de verdade**.

## O que ele faz

- Recebe o webhook da Meta quando chega um lead do anúncio (Lead Ads), busca nome, telefone e e-mail na Graph API e deixa o lead na fila para o CRM buscar.
- Envia WhatsApp pela API oficial do WhatsApp Business (Cloud API).
- Recebe as respostas dos clientes no WhatsApp e deixa na fila para o CRM mostrar no Chat.
- Guarda a fila em `data/fila.json`, então não perde os leads se reiniciar.

Contrato com o CRM (já implementado no HTML):
`GET /health`, `GET /leads/pendentes`, `POST /leads/confirmar`, `POST /teste/lead`,
`GET /whatsapp/status`, `POST /whatsapp/enviar`, `GET /mensagens/pendentes`, `POST /mensagens/confirmar`,
`GET/POST /webhook`.

## 1. Colocar no ar (recomendado: Render, grátis)

1. Crie uma conta no Render (render.com) e um **Web Service** a partir deste repositório/pasta.
2. Comando de início: `node crm_servidor.js`
3. Em **Environment**, preencha as variáveis do `.env.example` (abaixo).
4. Anote a URL pública, ex.: `https://crm-fm-invest.onrender.com`

Sem hospedagem o servidor só funciona no seu computador, e a Meta não consegue avisar ele quando chega lead. Por isso hospedar é obrigatório para o automático funcionar.

## 2. Variáveis que você precisa pegar na Meta

**Nunca mande tokens no chat. Cole só no painel do Render, em Environment.**

| Variável | Onde pegar |
|---|---|
| `CRM_API_KEY` | Invente uma senha longa. A mesma vai no CRM, em Integrações › Meta Ads › Chave de acesso do CRM. |
| `META_VERIFY_TOKEN` | Invente um texto. O mesmo vai na configuração do webhook na Meta. |
| `META_PAGE_ACCESS_TOKEN` | Meta for Developers › seu app › Graph API Explorer, ou token da Página com permissão `leads_retrieval`. Sem ele, o servidor recebe o aviso do lead mas não consegue buscar nome/telefone/e-mail. |
| `META_APP_SECRET` | Opcional. Meta for Developers › seu app › Configurações. |
| `WHATSAPP_TOKEN` | Meta for Developers › seu app › WhatsApp › API Setup › Token temporário (24h, só para teste) ou token permanente de usuário do sistema. |
| `WHATSAPP_PHONE_NUMBER_ID` | Na mesma tela API Setup, em Phone number ID. |
| `WHATSAPP_NUMBER` | Seu número do WhatsApp Business, ex.: +55 41 98820-1001. |

## 3. Configurar o webhook na Meta

No Meta for Developers, no seu app:

1. **Webhooks › Adicionar assinatura:** URL `https://SUA-URL/webhook`, token de verificação = `META_VERIFY_TOKEN`, assine o campo `leadgen` do objeto **Page**.
2. **WhatsApp › Configuração do webhook:** mesma URL, assine `messages` do objeto **whatsapp_business_account**.
3. Na Página do Facebook, assine o app para receber leads (Webhooks da Página / Lead Ads).

## 4. Ligar no CRM

No sistema, em **Integrações › Meta Ads**:

- URL do servidor: `https://SUA-URL`
- Chave de acesso do CRM: a mesma `CRM_API_KEY`
- Etapa onde o lead entra: Entrada
- Salvar, Testar conexão, depois **Enviar lead de teste** e **Sincronizar agora**.

Na aba **WhatsApp**, ligue o envio e toque em **Testar WhatsApp**.

## 5. Regra importante do WhatsApp

Depois de 24 horas sem resposta do cliente, só dá para iniciar conversa com um **modelo de mensagem aprovado** pela Meta. O envio de texto livre fora dessa janela será recusado e aparece como “falhou” no chat. Para reaquecimento (leads parados), crie um modelo aprovado em WhatsApp Manager › Modelos, ex.: “Olá, {{1}}, aqui é o Fernando Mattos…”.

## Teste local (antes de hospedar)

```bash
node crm_servidor.js
curl http://localhost:3000/health
curl -H "x-api-key: SUA-CHAVE" http://localhost:3000/leads/pendentes
curl -X POST -H "x-api-key: SUA-CHAVE" http://localhost:3000/teste/lead
```

## Arquivos

- `crm_servidor.js` — o servidor (Node.js, sem dependências externas)
- `.env.example` — modelo das variáveis
- `package.json` — `npm start` roda o servidor
- `data/fila.json` — fila de leads/mensagens (criado automaticamente)
