# XSplit 💸

**Dividi le spese tra amici — su Web e Android.**

Crea un gruppo, invita chi vuoi con **link, QR code o codice a 6 caratteri**, registra le spese con divisione **equa** o **personalizzata** (importi esatti, percentuali o quote) e sistema i conti con un tocco. Se qualcuno si unisce in ritardo, puoi includerlo **anche nelle spese già aggiunte** in un secondo momento.

## ✨ Funzionalità

- **Gruppi sincronizzati online con Turso** (database cloud) e aggiornati in tempo reale (WebSocket-like via SSE): ogni modifica si riflette subito sugli altri dispositivi.
- **Ingresso in 3 modi**: link `…/g/XXXXXX`, scansione del QR code (fotocamera o foto) oppure codice gruppo digitato a mano.
- **Split personalizzabili** per ogni spesa:
  - *Equa* — tutti pagano la stessa cifra;
  - *Importi* — assegni a ciascuno la cifra esatta;
  - *Percentuali* — assegni le percentuali (somma 100%);
  - *Quote* — pesi proporzionali (es. 1, 2, 3).
- **Spese modificabili in qualsiasi momento**, indicando chi ha anticipato e la data.
- **Categorie spesa** (Cibo e ristoranti, Alimentari, Trasporti, Alloggio, Bollette, Shopping, Salute, Divertimento, Altro): suggerimento automatico mentre scrivi la descrizione, filtro per categoria e riepilogo con barre colorate nella scheda Saldi.
- **Pulsanti con palette a 5 colori morbidi** (viola, teal, cielo, rosa, âmbra) per distinguere le azioni principali.
- **Nuovi membri inclusi a posteriori**: l'app segnala le spese precedenti che escludono chi è arrivato dopo e permette di includerlo con un tocco (automaticamente per le spese eque, manualmente per quelle personalizzate).
- **Saldi chiari**: banner personale ("gli altri ti devono €X" / "devi €X"), elenco debiti semplificato ("Anna → Marco €12") calcolato con il minimo numero di bonifici, saldo per membro.
- **Gestione membri**: rinomina, disattiva/riattiva senza perdere la cronologia, seleziona «chi sei» al primo accesso.
- **PWA installabile** su Android/iPhone dal browser, più **app Android nativa** (Capacitor) con scanner QR da fotocamera.
- **Limiti di privacy semplici**: nessun account; l'identità è un nome scelto e salvato sul dispositivo, chiunque abbia link/codice può entrare.

## 🚀 Avvio rapido (sviluppo)

Prerequisiti: Node.js ≥ 20.

```bash
npm install
npm run dev          # avvia API (porta 3001) + web app (porta 5173)
```

Apri http://localhost:5173, crea un gruppo e condividi il codice.

### Versione di produzione (un solo processo)

```bash
npm run build            # compila web app (dist/) + tipi
npm run build:server     # compila il server (dist-server/)
npm start                # serve API + sito sulla porta 3001 (env PORT)
```

Senza configurazioni aggiuntive il server conserva i dati in `data/xsplit.json`
(modificabile con la variabile `XSPLIT_DATA_DIR`): comodo per prove locali, ma i
dati vivono solo su quella macchina.

### ☁️ Database online Turso (sync gruppi, membri e spese)

Per condividere i dati tra web e telefoni in modo persistente usa **Turso**
(database SQLite online, piano free generoso):

1. Crea un account gratuito su [turso.tech](https://turso.tech) e crea un database, es. `xsplit`
   (da dashboard, oppure con la CLI: `turso db create xsplit`).
2. Genera un token: `turso db tokens create xsplit`.
3. Configura le variabili d'ambiente sul server (vedi `.env.example`):

```bash
TURSO_DATABASE_URL=libsql://xsplit-<tuo-username>.turso.io
TURSO_AUTH_TOKEN=<token>
npm start
```

Lo schema (tabelle `groups`, `members`, `expenses`, con indici) viene creato e
aggiornato automaticamente al primo avvio. Gruppi, membri e spese — incluse
quote di divisione e categorie — sono sincronizzati nel cloud.

**Perché restiamo nei limiti free:** le letture avvengono solo all'avvio del
server (i dati restano in memoria), e ogni modifica scrive nel database solo il
gruppo interessato (un batch transazionale di pochi upsert). Con un uso reale
tra amici si consuma una frazione delle scritture/letture mensili del piano free.

### PWA

La web app è installabile dal browser ("Aggiungi a schermata Home"): manifest + service worker sono inclusi in `public/`.

## 📱 App Android

Il progetto nativo è in `android/` (Capacitor 7, `com.xsplit.app`).

```bash
npm run build               # build web
npx cap sync android        # copia la web app nell'APK
# poi apri il progetto in Android Studio e compila/installa:
npx cap open android
# oppure da terminale (serve Android SDK):
cd android && ./gradlew assembleDebug
```

Nell'app Android puoi:

- usare **modalità locale** (dati solo sul telefono), oppure
- impostare l'**indirizzo del server XSplit** (icona server in home) per condividere i gruppi con gli altri telefoni, es. `http://192.168.1.50:3001` con telefono e PC sulla stessa Wi-Fi;
- **scansionare i QR** con la fotocamera.

> Per pubblicare sul Play Store: crea una keystore, imposta `signingConfig` in `android/app/build.gradle` e compila con `assembleRelease` / `bundleRelease`.

## 🔗 Come si entra in un gruppo

1. Chi crea il gruppo tocca **Invita** (icona QR in alto a destra nella pagina del gruppo).
2. Condivide **link** o **QR code** (o legge il **codice a 6 caratteri**).
3. Gli altri aprono il link / scansionano il QR / inseriscono il codice e scrivono il proprio nome.
   - Nel browser: il link apre direttamente la pagina di ingresso (`/g/XXXXXX`).
   - Nell'app Android: usa *Scansiona QR* oppure incolla codice/link nella home.

## 🧮 Chi arriva dopo: includerlo nelle spese vecchie

Quando una persona si unisce a un gruppo già attivo:

- nelle **Spese**, quelle che non la includono mostrano il badge *«N nuovi non inclusi»*;
- in cima alla pagina appare un avviso con il pulsante **Includi** per aggiornarle in blocco;
- nella scheda **Membri**, per ogni nuovo arrivato puoi includerlo nelle spese precedenti con un tocco;
- aprendo una singola spesa in modifica, i nuovi membri sono evidenziati con il badge *Nuovo*: puoi includerli e impostarne importi/percentuali/quote.

## 🛠 Struttura del progetto

```
shared/            tipi + logica di calcolo (cent-based, condivisa web/server/Android)
server/            API Express + store JSON con persistenza ed eventi SSE
src/               app React (PWA) — provider remoto (API) o locale (offline)
src/components/    form spese, inviti/QR, scanner, UI
android/           progetto Android (Capacitor)
public/            icona, manifest PWA, service worker
```

- Tutti gli importi sono gestiti in **centesimi interi**: le divisioni usano il metodo del *più grande resto*, così la somma delle quote è sempre esattamente il totale.
- In assenza di server, la web app Android passa automaticamente in **modalità locale** (dati in `localStorage` del dispositivo).
- Variabili d'ambiente server: `PORT` (default 3001), `XSPLIT_DATA_DIR`, `XSPLIT_WEB_DIR`, `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`.
- Con Turso configurato, il server carica i dati all'avvio e scrive nel cloud solo il gruppo modificato a ogni salvataggio (batch atomico).

## ✅ Test

```bash
npm test    # logica di divisione (shared/money.test.ts) + API (server/api.test.ts)
```
