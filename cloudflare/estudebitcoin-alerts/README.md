# EstudeBitcoin Alerts (`estudebitcoin-alerts`)

Cloudflare Worker isolado responsável pelos **Alertas de Preço-Alvo 24/7 via Telegram** (API autenticada por Firebase JWT + Cron a cada 5 minutos + D1).

## 1. Pré-requisitos

- Node.js 20+
- Wrangler autenticado (`npx wrangler login`)
- Service Binding `QUOTES_SERVICE` apontando para o Worker `bitcoiniciantes-ia` (configurado em `wrangler.toml`)

```bash
cd cloudflare/estudebitcoin-alerts
npm install
```

## 2. Banco D1 e Migrations

Crie o banco D1 (caso ainda não exista) e preencha `database_id` em `wrangler.toml`:

```bash
npx wrangler d1 create estudebitcoin-alerts-db
```

Aplique as migrations localmente (dev) e em produção (`--remote`):

```bash
npx wrangler d1 migrations apply estudebitcoin-alerts-db --local
npx wrangler d1 migrations apply estudebitcoin-alerts-db --remote
```

## 3. Secrets obrigatórios

Defina os secrets no Cloudflare Worker (nunca commitar em código):

```bash
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
```

## 4. Deploy do Worker

```bash
npx wrangler deploy
```

## 5. Registrar Webhook no Telegram

Aponte o bot para `/api/telegram/webhook` enviando o mesmo `secret_token` configurado em `TELEGRAM_WEBHOOK_SECRET`:

```bash
curl -X POST "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://<SEU_WORKER_URL>/api/telegram/webhook",
    "secret_token": "<TELEGRAM_WEBHOOK_SECRET>",
    "allowed_updates": ["message", "edited_message"]
  }'
```

## 6. Testes

```bash
npm test
```
