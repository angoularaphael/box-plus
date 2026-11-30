# Bot operations Eddy — 37.27.162.36:22468

Bot **ops** Boxing Center (`BOT_ROLE=ops`) : resils, verifs, echeancier, nudges, anniversaires (Brevo + SMS), **job quotidien 15h** (impayes SEPA + migration Balma / Etats-Unis vers Minimes).

Les **inscriptions** restent sur :
- Raphael `BOXPLUS_BOT_URL` (`http://172.81.128.14:22189`)
- Eddy ventes `BOXPLUS_BOT_URL_SALES_2` (`http://37.27.162.36:22490`)

## Deploiement BotHosting

1. Serveur Pterodactyl — port **22468**
2. Uploader a la racine `/home/container/` :
   - `index.js` (ce dossier)
   - `.env` (copier depuis `.env.example`, remplir Eddy + `SYNC_SECRET` + Brevo + SMS)
3. Startup command : `node index.js`

Le dossier doit rester vide sauf ces 2 fichiers. `index.js` clone `box-plus`, installe Playwright, puis lance `node start.js`.

Si la console reste bloquee sur `Cloning into ...` : **Stop**, supprimer le dossier `boxi-deci-bot` (Fichiers), verifier `BOT_REPO_URL=https://github.com/angoularaphael/box-plus.git` (pas `.gita`), re-uploader `index.js` depuis ce depot, **Restart**.

## Variables obligatoires

| Variable | Valeur |
|----------|--------|
| `BOT_ROLE` | `ops` |
| `BOT_ID` | `eddy-ops` |
| `BOT_HTTP_PORT` | `22468` |
| `DECIPLUS_USER` | compte Eddy |
| `BOT_CATALOG_PUSH_ENABLED` | `false` |
| `SYNC_SECRET` | meme secret que Vercel |
| `BREVO_API_KEY` | anniversaires mail |
| `SMS_GATEWAY_URL` | gateway SMS |
| `BOT_DAILY_OPS_HOUR` | `15` (heure Paris, une fois par jour) |
| `DAILY_OPS_APPLY` | `1` (mettre `DRY_RUN=1` pour test sans action) |
| `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` | migration boutique (script Balma/EU) |

## Cote Vercel (boutique)

```env
BOXPLUS_BOT_URL_OPS=http://37.27.162.36:22468
```

Health : `http://37.27.162.36:22468/health` -> `bot_id: "eddy-ops"`.
