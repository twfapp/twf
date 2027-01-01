# TWF

Statische web-app: `index.html` + `sw.js` (service worker) + `manifest.webmanifest` + iconen. Live op https://twfapp.github.io/twf/.
Data en login via Supabase (online). Geen eigen server.

## Back-up

- Elke zondag 02:30 UTC maakt pg_cron (`twf-backup`) per gebruiker een kopie in `public.backups`; bron:
  `supabase/migrations/20261225_automatische_backup.sql`. Scherm: Instellingen > Back-up (`bk...` in `index.html`).
- Nieuwe soorten in `bt_items` gaan vanzelf mee. Een nieuwe tabel met gegevens van de gebruiker moet je zelf toevoegen
  aan `private.backup_collect` en `private.backup_apply`.
- Terugzetten verwijdert nooit iets en overschrijft rekeningen/instellingen van de MT5-koppeling niet. Foto's zitten er niet in.
- De Mac-app (vanaf 1.1.0, `window.twfBackup`) bewaart de laatste automatische back-up ook in `~/twf/TWF back-ups`; `bkMac` regelt dat.

## Mac-app (TWF.app)

- `TWF.app` = echte Mac-app (Electron 38.8.6, net als ShowCue en RigView; sinds 13-12-2026). Alleen voor de eigen Mac (Intel, x64),
  gratis: geen App Store, geen Apple Developer-account.
- Het venster laadt de live site https://twfapp.github.io/twf/. Updates van de site komen dus vanzelf: na een wijziging aan
  `index.html` hoeft de app NIET opnieuw gebouwd te worden. Alleen bij wijzigingen in `mac/` opnieuw bouwen.
- Bron: `mac/` (main.cjs, preload.cjs, offline.html, package.json, extend-info.plist).
  - Links naar andere sites openen in de gewone browser; vensters/printen van de eigen site blijven in de app.
  - Geen internet = `mac/offline.html` met knop "Opnieuw proberen" (probeert ook elke 5 s vanzelf).
  - Meldingen, klembord en volledig scherm zijn toegestaan voor https://twfapp.github.io.
  - `window.twfApp.isApp` = true in de app (preload).
- Bouwen + installeren: `scripts/maak-app.sh` (in Terminal: `~/Documents/twf-app/scripts/maak-app.sh`).
  - Offline: packager uit `~/Documents/rigview/node_modules`, node uit `~/Documents/ShowCue/runtime/node`, Electron-zip uit de cache.
  - Icoon `scripts/TWF.icns` wordt (eenmalig) gemaakt uit `icon-512.png`. Nieuw icoon? Verwijder TWF.icns en bouw opnieuw.
  - Ondertekend met vast eigen certificaat `certs/twf-sign.p12` (niet in git, wachtwoord "twf", maakt het script zelf aan)
    via een tijdelijke sleutelhanger; de sleutelhanger-zoeklijst wordt daarna teruggezet. Daardoor onthoudt macOS de
    toestemmingen ook na opnieuw bouwen. NOOIT ad-hoc (`codesign -s -`) ondertekenen. Certificaat kwijt = nieuwe wordt gemaakt,
    dan vraagt macOS toestemmingen één keer opnieuw.
  - Stopt een draaiende TWF, zet de oude app in `backups/` (max 2 bewaard, niet in git) en de nieuwe in `/Applications/TWF.app`.
- `*.app`, `backups/` en `certs/` staan in `.gitignore`.
- Inloggen met Touch ID: echte passkeys werken niet in Electron zonder betaald Apple-account. Daarom vervangt
  mac/main.cjs (PASSKEY_JS) navigator.credentials door een Touch ID-vraag (systemPreferences.promptTouchID).
  De passkey van de site is alleen een lokaal slot rond het opgeslagen Supabase-token, dus dit werkt hetzelfde.
  Bij het starten klikt de app zelf op "Inloggen met passkey" als die op deze Mac is ingesteld.

## Scrollen, toetsenbord en meldingen in beeld (vanaf v14.17)

- Verversen op de achtergrond (na laden, nieuwe trades, koersen) altijd via `bgRender()` / `window.TWF.bg()`, nooit direct `render()`:
  opnieuw tekenen terwijl iemand veegt breekt op iOS het scrollen af. Een nieuwe pagina begint bovenaan via `mainTop()`.
- Geen luisteraars met `passive:false` voor touch of gesture op `document`; alleen op `#session` (de chart).
- Toetsenbord open op de telefoon = `html.kb` met `--kbt` en `--kbh`; geldt voor `.tvsheet` en `.ov`.
- Meldingen (`#toasts`): op de telefoon over de bovenbalk heen, op de Mac in de hoek rechtsboven.

## Animaties op volledig scherm (vanaf v14.18)

- Alles in `SCN` en `stPlay` tekent elk beeld opnieuw, ook op de iPhone. Dus per beeld geen `shadowBlur`, geen nieuw verloop over het hele
  scherm en geen CSS-stijl aanpassen. Gebruik `stGlow`/`stDraw` (gloed), `stHalo` (gloed om een lijn) en `stLay` (wat stilstaat).
- De tijd komt uit `stClock` (een hapering zet hem stil, hij verspringt nooit). Het canvas alleen opnieuw instellen bij een echt andere maat.
- Testen in de motor van Safari kan met `webkit2gtk-driver` (apt); dat is geen echte iPhone, dus snelheid daar niet uit afleiden.
- Telefoon (`stPh`, v14.19): `SCN` loopt daar NIET per beeld. `stPhone` maakt elke scène uit blokjes en vaste plaatjes die alleen met transform en
  opacity bewegen. Een nieuwe scène hoort dus in allebei. Delen (foto/video) gebruikt overal `SCN`.
- Knoppen in een kaart die op Home én in de Journal staat (zoals `yrBanner`): via de gedeelde klik-luisteraar, niet in `bind...` van één pagina.
- Op de telefoon in `stPlay`: geen `haptic`, geen `focus()` en geen stilstaande versie bij Verminder beweging (Floris wil altijd beweging).
  `stLog` legt elke keer vast wat er gebeurde: `select data from bt_items where kind='jdiag'`. Kijk daar EERST bij een melding over vastlopen.
- Echte iOS-Safari testen kan gratis met een tijdelijke GitHub Actions-workflow op `macos-26` (iPhone-simulator, iOS 26.5): pagina zichzelf laten
  bedienen en laten loggen naar een lokale server; `safaridriver` maakt daar geen verbinding. Haal de workflow daarna weer weg.

## Muziek bij de animaties (vanaf v14.21)

- Opening (`rise`, `hit`, `whoosh`) komt uit `scripts/maak-muziek.py`; die vond Floris "prima", dus niet aanpassen zonder vraag.
- Daarna per soort animatie een eigen thema uit `scripts/maak-themas.py` (jaar, periode, prestatie, ontdekking, persoonlijk): echte opgenomen
  instrumenten uit VSCO 2 Community Edition (CC0, github.com/sgossner/VSCO-2-CE, 2,5 GB, staat niet in deze repo). `stPlay(...,{mus:'...'})` kiest het
  thema, `ST_MUS` bevat de lengtes: verander je een thema, pas die dan ook aan. Nooit opgewekte klanken als melodie: dat klonk "kinderlijk" en "onprofessioneel".
- `snd/bed-a`, `bed-b` en `card` zijn van v14.24 en worden niet meer gebruikt.
- `stSnd` loopt mee met `stPlay`, nooit andersom: niets in de animatie wacht op geluid, en elke fout blijft binnen `stSnd`. `stSndPre(thema)` laadt de
  bestanden alvast zodra er iets af te spelen is. Uit/aan = `twfj_stsnd` (per apparaat). `stLog` legt "geluid" vast (ms, of "niet geladen").
- De klap van het logo valt op 1,25 s (`SCN.logo` en `stPhone`); verschuift die, pas dan ook `stSnd` en `rise` aan.
- Vast TWF-motief: drie zware lage noten D - A - D op 1,25 / 1,58 / 1,92 s, gelijk met de letters T, W en F; 90 bpm. Smaak van Floris: groots en
  stoer. v14.21 klonk als "een soort horror movie" (d-klein, glijtonen, hartslag), v14.23 was "meer kinderachtig" (D-groot, belletjes, handgeklap).
- Gedeelde foto's en video's hebben geen geluid. De stilteknop van de iPhone zet de muziek ook uit.

## Tabbalk van de Journal op de telefoon (vanaf v14.22)

- `.jtw` (balk) met `.jtabs` (scrollt). `jtEdge` laat tabs aan de rand krimpen en vervagen, `jtBind` bewaart de stand bij opnieuw tekenen en schuift
  een gekozen tab naar het midden. Tabs nooit hard laten afkappen en niet samenpersen om alles te laten passen.

## Tijden van MT5-trades (vanaf v14.28)

- `trades.date` en `trades.open_time` van MT5-trades zijn BROKERTIJD (New York + 7 uur, meestal Nederland + 1 uur) met een Z erachter. Nooit in de database
  omzetten: de koppeling herkent dubbele trades aan die exacte datum. Omrekenen gebeurt bij het lezen (`srvUtc` in `index.html` en in `notify`)
  en terug bij het opslaan (`utcSrv`). Handmatige trades (zonder EA) staan wel in echte UTC.

## Markttijden (vanaf v14.29)

- Pagina `times` (`mt...` in `index.html`). Tijden staan in `MT_S` in de tijdzone van de beurs; tonen gaat altijd via `mtOff`/`mtZoned` (Intl). Nooit een vast
  verschil met Nederland gebruiken: in maart en eind oktober is het verschil met New York een paar weken 5 uur.
- Feestdagen (`mtH`) lopen tot en met 2027. Vul ze elk jaar in december aan vanaf de officiële beurskalenders en pas `MT_END` aan.
- MT5-servertijd is hier New York + 7 uur (wens van Floris). Keuzes staan in `profile.prefs.mtimes`.
- Tijdlijn (v14.30): dag of week (`twfj_mtw` per apparaat), gekozen dag in `S.mtDay`. Bladeren kan alleen binnen `MT_D0`..`MT_END`, omdat daarbuiten de feestdagen ontbreken.
- `srvOff` in `index.html` en in `notify` (v14) volgen allebei de New Yorkse zomertijd. Altijd samen aanpassen.
- Nieuws (v14.31): rood nieuws en bank holidays uit `news_events` (functie `twf-news`, bron Forex Factory; `mtNews`, `mtNwSet`, `mtNwBox`). Forex Factory geeft alleen de
  lopende week vrij, nieuw op zondag 00:00 New York, en staat maar 2 aanvragen per 5 minuten toe. Verzette tijden laten een oude regel achter; `mtNwSet` toont alleen de
  laatst bewaarde. Geen vaste nieuwstijden tekenen. Een bank holiday hoort bij de datum in het land zelf. Filter staat in `prefs.mtimes.nw`.
- Agenda en maand (v14.32): `mtNwAll` neemt alles van Forex Factory tot het einde van de laatst bekende week (`mtNwEnd`) en daarna `MT_AG` (rood nieuws) en `MT_AGH` (bank holidays), nooit door elkaar.
  Die lijsten zijn met de hand gevuld uit de officiële agenda's (bronnen staan in de opmerking erboven). Pagina's van Forex Factory overnemen mag niet van hun voorwaarden. `MT_AGE` = tot wanneer AUD,
  NZD en CHF compleet zijn. Floris gebruikt alleen USD en EUR: die staan standaard aan (`MT_NWOFF`, v14.33) en een maandelijkse taak kijkt alleen die na. In december alles voor het nieuwe jaar. Maand = `twfj_mtw` '2' (`mtMonth`).

## Ideeën van Orion afvinken (vanaf v14.36)

- `ruleHave(k,v)` kijkt of een voorgestelde regel al in het plan (vrije tekst, `ruleSays`/`rrMin`) of in de dagbewaker staat. Strenger telt ook; bij twijfel "nee".
  Een nieuwe soort regel in `RNUM`/`RLST` hoort dus ook in `ruleSays`. Nieuw idee over een regel = `ruleHave(...)` meegeven aan `add` in `oriAll`.
- `oriIdeas()` = alleen open ideeën (kaart, melding, Orion); `oriDone()` = afgevinkt.
