# Tubes website (tubes.media)

Marketingsite van Tubes (productie-managementplatform van Appsolutions, Joachim de Blois). Live op **https://www.tubes.media** sinds 29-7-2026. Squarespace is verlaten; zie "Domein & DNS" voor wat daar nog loopt.

## Let op: parallelle sessies

Er werken soms **meerdere Claude-sessies tegelijk** in deze repo. Doe daarom altijd eerst `git pull` en herlees bestanden vlak voor je ze wijzigt. Commit en push na elke afgeronde wijziging (Railway deployt automatisch bij elke push naar main).

## Onderwerpgidsen

Achtergrond per onderdeel staat in `docs/claude/`, niet in dit bestand. Lees de gids
van een onderwerp voordat je eraan werkt. Leer je iets dat bewaard moet
worden, zet het dan in die gids (of maak een nieuwe gids en zet die hier met
één regel bij) in plaats van een sectie aan CLAUDE.md toe te voegen: dit
bestand wordt in elke sessie geladen en moet klein blijven.

- Formulier & beheerpagina: `docs/claude/formulier-beheerpagina.md`
- Mail bij een aanvraag (en als het misgaat): `docs/claude/mail-bij-een-aanvraag.md`
- Budget, Plan en Produce: /budget/, /planning/ en /produce/: `docs/claude/budget-plan-en-produce-budget-planning-en-produce.md`
- Health Check-landingspagina: `docs/claude/health-check-landingspagina.md`
- Health Check-aanvragen naar 4Relations: `docs/claude/health-check-aanvragen-naar-4relations.md`
- Helpcentrum (/help/): `docs/claude/helpcentrum.md`
- Boekingen (Book a call): `docs/claude/boekingen.md`
- Artikelen (Insights): `docs/claude/artikelen.md`
- Nieuws (/news/): `docs/claude/nieuws.md`
- SEO: `docs/claude/seo.md`
- Bezoekersstatistieken: `docs/claude/bezoekersstatistieken.md`
- Doorverwijzingen (301): `docs/claude/doorverwijzingen.md`
- Gratis tools: /tools/: `docs/claude/gratis-tools-tools.md`
- Budgetteren als instap (/budgeting/): `docs/claude/budgetteren-als-instap.md`
- Kostenbegrippen: één definitie op de hele site: `docs/claude/kostenbegrippen-een-definitie-op-de-hele-site.md`
- Rollen in mediaproductie (/production-roles/) en /how-a-film-is-made/: `docs/claude/rollen-in-mediaproductie-en-how-a-film-is-made.md`
- Budget · Plan · Produce (/budget-plan-produce/): `docs/claude/budget-plan-produce.md`
- Emmy (AI-assistent) op de site: `docs/claude/emmy-op-de-site.md`
- Besloten klantpagina's: /mmg/ (Motion Media Group): `docs/claude/besloten-klantpagina-s-mmg.md`
- Tubes Academy (/academy/, sinds 12-10-2026, branch academy): `docs/claude/tubes-academy.md`
- Presentatiepagina's: /vfx-studios/, /responsible-ai/ en /freeway/: `docs/claude/presentatiepagina-s-vfx-studios-responsible-ai-en-freeway.md`
- Locatiegids, bedrijvengids en incentive-vergelijking: `docs/claude/locatiegids-bedrijvengids-en-incentive-vergelijking.md`
- Beveiliging (pentest 13-11-2026): `docs/claude/beveiliging.md`
- Mail en dataregio (uitgezocht 4-9-2026): `docs/claude/mail-en-dataregio.md`
- Openstaand: `docs/claude/openstaand.md`


## Stack & structuur

- **Eleventy 3** bouwt de site (`npm run build` → `_site/`), **server.js** (Express, ESM) serveert hem én verzorgt het contactformulier. Start: `npm start`.
- Lokaal ontwikkelen: `npm run dev` → http://localhost:8080 (let op: dev-server serveert alleen de statische site, formulier-endpoint /api/contact werkt dan niet).
- Content: `src/content/pages/*.md` — elke pagina is een lijst "sections" (hero, pricing, compare, cards, feature, textblock, tour, faq, cta, contactform, images, split). Site-instellingen: `src/_data/settings.json`.
- CMS: Sveltia op `/admin/` (lokaal: "Work with Local Repository" in Chrome). Config: `src/admin/config.yml` (labels in het Nederlands).
- Menu staat in settings.json → nav. Platform- en Plans-pagina's bestaan maar staan bewust NIET in het menu.
- **Footer bestaat sinds 1-9-2026 uit twee delen** (`src/_includes/partials/footer.njk`): een donkere sitemap-band ("Explore", 4 kolommen: Platform/Company/Resources/Get Started) boven de lichte info-footer (logo, contact, legal, social). De 4 kolommen zijn **handmatig** in de template ingedeeld, niet gekoppeld aan `settings.footer_nav` — dat CMS-veld ("Footer-navigatie") wordt dus nergens meer weergegeven en aanpassen daar heeft geen zichtbaar effect. Een nieuwe pagina die in Google gevonden moet worden, moet je in de Explore-footer zelf toevoegen.
- **Connect-blok op de homepage** (9-10-2026, tekst van Joachim), onder "Got Xero? Supercharge it." en boven het Health Check-blok: feature zonder beeld; de eerste zin zegt dat Connect een hoofdonderdeel in het menu van Tubes is, naast Budget, Plan en Produce (anders lijkt het een losse functie). Rechts een kaart "Send. Receive. Done." (Magic Links). Het stuk "Connect works across Tubes" (kop, introzin, Budget/Plan/Produce, slotzin) is dezelfde dag op verzoek weer weggehaald; de velden `steps_heading`/`steps_intro`/`steps`/`closing` bestaan nog. Nieuwe optionele velden op `feature`: `aside` (kaart rechts, alleen zonder beeld), `steps_heading`, `steps_intro`, `steps` en `closing`; opmaak `.feature-aside` en `.feature-steps*`, de stappen hergebruiken `.hero-steps`.
- **Homepage-hero, onder het screenshot** (9-10-2026, tekst van Joachim): het kopje "AI workflow automation" (veld `heading_below`, 20-10-2026), de AI-zin en een knop Request a Demo (naar /contact/, opent de demo-popup). Daarvoor kent de hero twee nieuwe dingen: veld `text_below` (markdown onder het beeld) en `buttons_position: below` (knoppen onder het beeld in plaats van onder de tekst), opmaak `.hero-after`. Bewust Request a Demo en niet de Health Check: de knop rechtsboven op de homepage is al de Health Check.
- **Homepage-hero**: de chips onder het beeld (29-9-2026 nog omgezet naar Budget → Plan → Produce) zijn op 30-9-2026 **weggehaald** op verzoek van Joachim: de drie blokjes met icoon boven het beeld zeggen hetzelfde. De hero-sectie kent het veld `chips` nog wel; wat hieronder over de chips staat geldt alleen als ze ooit terugkomen. Het hero-screenshot (`example-tubes-05.png`) is op 29-9-2026 (twee keer) vervangen door het nieuwe dashboard met de menu-items Budget/Plan/Produce, verkleind naar 2200 px breed. Op 30-9-2026 opnieuw vervangen door een bijgewerkte versie van Joachim (`ProjectDashboard.png`, zelfde scherm; enige verschil is dat het streepje onder "Owner" in het detailpaneel weg is). De witte zoeker-hoekjes (`.viewfinder`) op het hero-beeld zijn op 30-9-2026 helemaal weggehaald, op alle pagina's (Joachim: een nieuwe generatie weet niet meer waar die vandaan komen); niet terugzetten. Staat in `home.md` onder `chips`; de chips in `.chip-row` zijn ongeveer 20% groter dan de losse `.chip` (regels `.chip-row .chip` in style.css). Ze lichten cumulatief op: Budget wordt groter, dan ook Plan, dan ook Produce, dan begint het opnieuw (site.js, `is-current`).
- **/news/ heet sinds 9-10-2026 "The Daily Tubes"** (was "Industry news"): kop van de pagina, footer, `settings.footer_nav` en de tegel op /resources/.
- **Resources** (`/resources/`, pagina met twee klikbare tegels: locatiegids en incentives per land; kaarten met `url` zijn klikbaar via cards.njk) en **News** (`/news/`, `src/news.njk` + collectie `news` uit `src/content/news/*.md`; items zonder eigen pagina, CMS-collectie "Nieuws") staan sinds 1-9-2026 in het hoofdmenu op verzoek van Joachim.

## Hosting & deploy

- **Railway**, workspace "jjdb77's Projects", project **innovative-healing** (production), service **tubes-website** — naast appsolutions-cloud (de Tubes-app), 4relations en appconnected.
- Auto-deploy bij push naar `main` van **github.com/jjdb77/tubes-website**.
- Domeinen op de service: www.tubes.media en tubes.appconnected.nl (testadres). Het kale tubes.media 301't via Squarespace naar www.
- ⚠️ **Een push wordt niet altijd gebouwd.** Op 20-10-2026 pauzeerde Railway anderhalf uur alle builds (storing, status.railway.com), en een push in die periode wordt daarna **niet** alsnog opgepakt: de deploy moet opnieuw. Zie je na een push geen nieuwe deployment (`railway deployment list --json`, na `railway link --project innovative-healing --service tubes-website --environment production`), kijk dan eerst op status.railway.com. Opnieuw triggeren zonder lege commit: een schone export van main (`git archive origin/main | tar -x -C <map>`) en daar `railway up --detach --service tubes-website`.
- Truc bij "Waiting for DNS update" in Railway: domein verwijderen en direct opnieuw toevoegen forceert een verse DNS-check.

## Domein & DNS (niet slopen)

- tubes.media is geregistreerd bij **Squarespace**; DNS daar bevat: Google Workspace **MX-records (e-mail — NOOIT aanraken)**, TXT google-site-verification, _dmarc, en de www-CNAME naar Railway.
- Squarespace vraagt bij elke DNS-wijziging om opnieuw inloggen via Google. Een agent kan dat niet, dus die laatste klik doet Joachim zelf.
- **Subdomeinen op Railway hebben twee records nodig**: de CNAME (bijv. `en` → `dnmjf7fd.up.railway.app`) én een TXT `_railway-verify.<naam>`. Railway toont beide bij het toevoegen van het domein.
- Sinds 1-8-2026 wijst **en.tubes.media** naar Railway in plaats van de oude Weglot-proxy, en 301't via server.js naar www. Let's Encrypt-certificaat kwam binnen een minuut.
- ⚠️ Squarespace meldt dat het joachim@appsolutions.nl niet kan bereiken, en het domein verloopt **10 mei 2027**. Verlengingsmails komen dus mogelijk niet aan; e-mailadres in het Squarespace-account nakijken.
- Google Workspace levert contact@/joachim@tubes.media. Vóór het opzeggen van Squarespace checken of Workspace via Squarespace gefactureerd wordt.
- Er staat **geen SPF-record** op tubes.media (alleen de google-site-verification-TXT). Toevoegen van `v=spf1 include:_spf.google.com ~all` scheelt spamklassering, ook al vóór de verhuizing naar TransIP.
- Etappe 2 (gepland): domein verhuizen naar TransIP en Squarespace volledig opzeggen. Volledig draaiboek + DNS-kopieerlijst staat in het Claude-geheugen (memory: tubes-website-rebuild).

## Schrijf- en stijlregels

- Sitetaal: **Engels**. **Geen em-dashes (—)** in teksten (Joachim: "typisch AI"); herschrijf met komma's, haakjes of een nieuwe zin.
- **Ook geen dubbele punt midden in een zin** (Joachim 30-9-2026 over het Produce-blok op de homepage: "te lang en te AI-achtig, onder andere gebruik van : is typisch AI"). Dus niet "Process costs as they come in: invoices are ..." maar twee zinnen. En **kort**: een blok op de homepage is twee zinnen, geen opsomming van alles wat het kan. In opsommingen dus ook niet "**Label**: uitleg" maar "**Label.** Uitleg." (zo staan /budgeting/, /planning/ en /produce/ er nu).
- Huisstijl: app-design-system (tokens uit claude.ai/design-project "Tubes Design System"): lichtgrijs canvas #F6F7F9, wit, pastelblauw #EAF1FC, teal #0E9C88 voor acties, goud #E6C263 als accent, Mulish. Logo = origineel goud-navy wordmark (PNG, `logo-tubes.png`) — geen tekstvarianten maken, dat traject is afgesloten.
- Geen klantlogo's/namen als "trusted by" (RTL/Talpa/Tuvalu gebruiken Tubes niet; de ervaring-tekst op Company mag wel).
- **Budgeting-abonnement** (alleen budgetteren; opgegeven door Joachim 30-9-2026): € 29/mnd incl. 2 users, € 19/mnd per extra user. Staat als eerste kaart op /plans/ (drie kaarten: Budgeting, Producer Pro, Enterprise) en als prijsblok met Budgeting + Producer Pro op /budgeting/. Op de homepage staat het als blok "Budgeting only" onder "Per production" (veld `extra_plan` in de pricing-sectie, CMS "Los pakket onder de abonnementen"), met een knop naar /budgeting/; de prijs staat in `.plan-price`, dus de valutaomrekening werkt ook daar. De knop gaat naar `/book-a-call/budgeting/` (booking_plans: zelfde afspraaktype als Producer Pro, met `plan=Budgeting`). Geen productielimiet genoemd: nog niet besloten.
- Prijzen: Producer Pro **vanaf** € 49/mnd incl. 2 users en max. 3 actieve projecten, € 25/mnd per extra user t/m 10; daarboven Enterprise (onbeperkt projecten). "Actief" = tegelijk lopend, niet per jaar. De kaart toont een klein "From" via het veld `price_prefix`.
- **Blok "Per production" onder de prijskaarten** (Home + /plans/, sinds 16-9-2026): voor onafhankelijke producenten die Tubes voor één productie willen gebruiken, geen prijs maar contact. Veld `per_production` in de pricing-sectie (CMS: "Blok onder de abonnementen"): naam, tekst en een vooringevuld WhatsApp-bericht. De knoppen zijn WhatsApp (wa.me-link op `settings.contact.whatsapp`, het WhatsApp Business-nummer +31 20 820 4241; leeg = geen knop) en **Email us**, met daaronder een regel naar het contactformulier (`/contact/#contact-form`, bewust geen `.button`, dus geen demo-popup) en het telefoonnummer. Alle contactgegevens komen uit settings.json, dus dit blok en de contactpagina lopen nooit uiteen. Opmaak: `.plan-extra` in style.css, icoon `assets/icons/whatsapp.svg`.
  - ⚠️ **"Email us" is geen kale mailto**: die doet niets op een computer zonder mailprogramma (Joachim: "doet niks"). De knop opent een popover (`#email-modal`, zelfde opmaak als de demo-popup) met een kort formulier (naam, e-mail, bericht, vooringevuld uit `email_text`) en verborgen veld `topic=per-production`; de mailto staat in de popover als tweede weg. Server: `meldPerProductie()` mailt zo'n bericht naar `PER_PRODUCTION_EMAIL` (standaard contact@tubes.media) met cc `PER_PRODUCTION_CC` (standaard chris.arboit@tubes.media) en de afzender als reply-to; `stuurMail()` kent daarvoor een vijfde argument `cc`. Op /beheer krijgt het bericht de tag "Per production". Getest 16-9-2026 met een nep-mailendpoint: to, cc, reply_to en onderwerp kloppen.
  - WhatsApp staat sinds dezelfde dag ook op /contact/ ("Or contact us directly", `contactform.njk`) en in de demo-popup, allebei uit `settings.contact.whatsapp`.
- Prijskaarten (Home + /plans/) tonen automatisch de lokale valuta: JS in `src/js/site.js` detecteert het land via `ipapi.co` (client-side, geen server-wijziging) en rekent elk `€ NN`-bedrag binnen `.pricing-grid` om. Koersen liggen **vast** (ingevroren op 14-08-2026, niet live): USD 1.1525, GBP 0.8541, CAD 1.6064, AUD 1.6335, DKK 7.4758 — eurolanden houden €, GB/AU/CA/DK krijgen hun eigen valuta, de rest van de wereld valt terug op USD. Bezoeker kan dit overrulen via het valutaveld boven de kaarten (`pricing.njk`); keuze blijft staan via `localStorage`. Koersen bijwerken = alleen de `rate`-waarden in site.js aanpassen, geen contentwijziging nodig.

