# Bot ventes Eddy — fi4.bot-hosting.cloud:25180

Bot **inscriptions** Boxing Center, vendeur Deciplus **EDDY**.
Même procédure que Raphaël sur prem-eu1 (`BOXPLUS_BOT_URL`).

Les **resils / verifs / echeancier** vont sur **fi11.bot-hosting.cloud:25238** (`BOXPLUS_BOT_URL_OPS`).

## Déploiement BotHosting

1. Serveur BotHosting — port **25180**
2. Uploader à la racine `/home/container/` :
   - `index.js` (ce dossier)
   - `.env` (copier depuis `.env.example`, remplir **EDDY** + `SYNC_SECRET` identique)
3. Startup command : `node index.js`

## Variables obligatoires

| Variable | Valeur |
|----------|--------|
| `BOT_ROLE` | `sales` |
| `BOT_ID` | `eddy` |
| `BOT_HTTP_PORT` | `25180` |
| `DECIPLUS_USER` | compte Eddy |
| `BOT_CATALOG_PUSH_ENABLED` | `false` |
| `ALERT_EMAIL` | `boxingcentertls@gmail.com` |
| `BREVO_API_KEY` | pour les mails d’échec job |
| `SYNC_SECRET` | même secret que Vercel |

## Côté Vercel (boutique)

```env
BOXPLUS_BOT_URL=http://172.81.128.14:22189
BOXPLUS_BOT_URL_SALES_2=http://fi4.bot-hosting.cloud:25180
BOXPLUS_BOT_URL_OPS=http://fi11.bot-hosting.cloud:25238
```

Sans `BOXPLUS_BOT_URL_SALES_2`, toutes les inscriptions restent sur Raphaël (eu1).

Health : `http://fi4.bot-hosting.cloud:25180/health` -> `bot_id: "eddy"`.
