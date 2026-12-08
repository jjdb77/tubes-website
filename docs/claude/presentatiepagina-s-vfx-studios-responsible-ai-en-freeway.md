# Presentatiepagina's: /vfx-studios/, /responsible-ai/ en /freeway/

Presentaties als losse pagina, zodat een deck met een gewone link gedeeld kan worden (bijvoorbeeld in Zoom) in plaats van als bestand.

- **Opmaak staat op één plek**: `src/_includes/deck.njk`. Een pagina levert alleen de dia's (1920x1080, inline opmaak) en zet `layout: deck.njk` in de front matter. De layout schaalt de dia naar het venster en regelt het bladeren: pijltjestoetsen, spatie, de knoppen of vegen; `F` is volledig scherm; `/<pagina>/#4` opent dia 4. Op een smalle telefoon rechtop staan alle dia's onder elkaar. Afdrukken geeft een dia per pagina. Los van layout.njk en het CMS.
- **Alleen met de link te bereiken**: `noindex: true` en `eleventyExcludeFromCollections: true`, dus niet in sitemap.xml of llms.txt, en niet in menu of footer. /vfx-studios/ en /responsible-ai/ hebben **geen wachtwoord** (anders dan /mmg/), want er staan geen prijzen of afspraken in; /freeway/ wel (zie daar). De repo is publiek, dus de inhoud is ook op GitHub te lezen.
- De dia's komen uit Claude-artifacts. Daar staan ook de sprekersnotities, die bewust **niet** op de pagina's staan. Kleine tekstwijzigingen kunnen direct in het njk-bestand; wijzig dan ook het artifact, anders lopen de twee uiteen.
- Beelden zijn de bestaande marketingscreenshots via `imgSrc`. De covers gebruiken `example-tubes-05-clean.png`: dezelfde schermafbeelding als `example-tubes-05.png` zonder de "VMS"-badge in de zijbalk (verzoek Joachim).
- Een volgende presentatie krijgt een eigen bestand naar dit voorbeeld (`src/<naam>.njk`, eigen permalink, `layout: deck.njk`). Joachim wil **algemene namen** in de URL, geen naam van een prospect of fonds.

### /vfx-studios/ (`src/vfx-studios.njk`)

- Pitchdeck voor VFX-studio's, tien dia's. Gemaakt voor een pitch aan Trimaran VFX (Parijs, oktober 2026). De pagina heette de eerste minuten `/trimaran/`; die naam bestaat niet meer en stuurt niet door, en de naam Trimaran is uit de tekst gehaald zodat de pagina ook voor een volgende VFX-studio bruikbaar is.
- Artifact: https://claude.ai/artifact/Nj6s1YyAwSdhvFcaYZSWpM. Dat is nog de versie voor Trimaran, met de naam op de cover en op dia 8.
- Gaat hij ooit publiek, dan noindex weghalen en eerst de claims over VFX nalopen: de rest van de site noemt VFX nergens als doelgroep.
- Timesheets staan in het overzicht op dia 2 als bestaand onderdeel; die functie is er nog niet en wordt gebouwd zodra een klant erom vraagt (besluit Joachim, 5-10-2026).

### /responsible-ai/ (`src/responsible-ai.njk`)

- Conceptdeck bij het voorstel voor **EIT Culture & Creativity, Innovation Projects 2026** (oproep 26-INN-MAI-011-X, deadline fase 1 op 30-10-2026 17.00 uur): één platform voor budget, planning en kostenbewaking van Europese film- en tv-producenten. Twaalf dia's in de volgorde van het EIT-pitchsjabloon.
- **AI is niet het hoofdpunt** (Joachim, 5-10-2026: "AI is er, maar is niet hoofdpunt"). De cover en de paginatitel gaan over het platform; AI komt als hulp terug op één dia. De URL heet nog `/responsible-ai/` uit de eerste opzet. Let op de spanning met de oproep: die noemt verantwoorde AI als prioriteit voor de audiovisuele sector, dus in het aanvraagformulier moet het AI-deel wel duidelijk blijven.
- Artifact: https://claude.ai/artifact/PXDLe1hd2GDmsZyUKPptaW. Dat heeft twee dia's meer: het team (nog met invulvelden) en een interne lijst met open punten. Die twee staan bewust niet op de site.
- **Zonder cijfers, op verzoek van Joachim** (5-10-2026): geen marktomvang, geen financiële tabel, geen aantallen. Het deck vertelt het concept en laat het product zien. De richtlijnen staan dat toe: fase 1 is een kort conceptvoorstel en het uitgewerkte businessplan hoort bij fase 2.
- ⚠️ **De pagina claimt geen TRL 7.** De oproep eist bij instap een prototype dat in een operationele omgeving is gedemonstreerd, met bewijs (pilotresultaten, testgegevens). Er heeft nog geen echte productie op Tubes gedraaid, dus er staat "a working product, ready for its first pilots". Pas die zin pas aan als er een gedocumenteerde pilot is.
- De cover zegt "Proposal for EIT Culture & Creativity": het is een voorstel van Tubes, geen samenwerking met of goedkeuring door EIT. Hou dat zo.

### /freeway/ (`src/freeway.njk`)

- Heet sinds 19-10-2026 /freeway/ (wens Joachim); stond eerst op /partnership/, en die link stuurt in server.js door (302).

- Deck voor een verkennend gesprek met Freeway Entertainment (16-10-2026): waar Tubes en Freeway op elkaar aansluiten, een pilot met Hongaarse klanten, volgende stappen. Negentien dia's. Algemene URL; de naam Freeway staat wel in de tekst.
- 19-10-2026 herzien naar een adviesmail aan Joachim: verkennend gesprek in plaats van pitch, cover "Connecting production and finance", agendadia weg (wens Joachim), nieuwe donkere introdia "Why now" over een sector die sneller verandert dan haar verdienmodellen. Geen ontslagcijfers op de dia: die zijn niet gecontroleerd.
- **Wachtwoordpagina** in server.js (sinds 20-10-2026, geen Basic Auth-venster meer omdat dat ook om een gebruikersnaam vraagt): alleen een wachtwoordveld, POST naar /freeway/login zet de cookie `tubes_freeway` (HMAC van het wachtwoord, 30 dagen). Basic Auth met lege gebruikersnaam werkt nog voor curl. Wachtwoord = env `FREEWAY_PASSWORD` (of het oude `PARTNERSHIP_PASSWORD`), met fallback `FreewayTubes26!` in de code (zoals /mmg/). Die fallback staat in deze publieke repo; Joachim vond dat goed genoeg, het is geen geheime informatie (16-10-2026). Het wachtwoord houdt toevallige bezoekers weg, maar de tekst staat in deze publieke repo en de screenshots (`deck-partnership-*.png`, `deck-freeway-*.png`) zijn zonder wachtwoord op te vragen.
- Artifact: https://claude.ai/artifact/9Ua2GzA5qBn9iPXPi1Q9Qw. De pagina is daaruit gegenereerd zonder sprekersnotities; blob-URL's vervangen door `imgSrc`-paden.
- Screenshots komen uit de demo-omgeving (demo.tubesmedia.online, 16-10-2026): de Produce-hoofdpagina op de cover (navigatiemenu open, Emmy zichtbaar, VMS-badge verborgen; wens Joachim), forecast van The Morning Show (zonder variance-kolom), finance-overzicht.
- Freeway zag Tubes al eerder. De uitlegdia heet daarom "What has improved since we last met" en markeert het nieuwe: de indeling in Budget, Plan en Produce zelf (op de dia "pillars", de taal van het Tubes Production Framework), AI stelt een eerste budget op, Expected costs vanuit de planning, Emmy (AI-assistent), en als "In development" een rapportagemodule waarmee je met Emmy rapporten en documenten opstelt (nog niet beschikbaar; besluit Joachim 19-10-2026).
- 19-10-2026: productdeel volgens teksten van Joachim: What's new (Budget. Plan. Produce.), Why Tubes has changed, Budget, Plan, Produce, Connect (Magic Links), Ask Emmy, Accounting integration (Xero direct, Exact Online, Excel-export) en een samenvatting Budget. Plan. Produce. Connect. Screenshots Connect en Emmy uit de demo; Emmy antwoordde daar in het Nederlands op een Engelse vraag.
- Na de uitleg van de drie stappen volgen dia's per stap in die volgorde: Budget (budgeteditor uit de demo, 19-10-2026), Plan (`tubes-planning-board.png`, oudere demodata: de demo heeft nu geen ingeplande dagen), Produce (forecast).
- 19-10-2026: deck ingekort tot 12 dia's voor een live demo erna; de dia's over samenwerking (fit t/m next) staan nog in het artifact, alleen niet in de volgorde.
- **Klikbare punten** (wens Joachim): op de dia's Budget, Produce en Connect toont elk punt bij een klik het bijbehorende scherm (`deck-freeway-budget-*.png`, uit de demo 19-10-2026; "Change with confidence" toont het tabblad Saved versions van het panel Saved & Global; "Compare versions" de budgetvergelijking Morning Show 2025 8 vs 12 EPS, waarin de als ruwe HTML getoonde bedragen per aflevering voor de screenshot zijn rechtgezet); nog eens klikken zet de budgeteditor terug. Markup: lijst met `data-shots="<accentkleur>"`, punten met `data-shot="<dia>-<naam>"`, afbeelding met `data-shot-target` (de screenshot, niet het logo); het generatiescript voegt `data-shot-src` toe (`deck-freeway-<dia>-<naam>.png`) en de JS staat in `_includes/deck.njk`, die onder de punten ook de hint "Click a point to see it in Tubes" zet. Alleen op de website: het artifact toont het standaardscherm.
- Vanaf dia 4, na de uitleg van de drie stappen, staat rechtsboven een balk "Part of: Budget · Plan · Produce" (wens Joachim). Het onderdeel waar de dia over gaat is in kleur, de rest gedimd; dia's over de samenwerking tonen alle drie.

### /presentation/ (`src/presentation.njk`)

- Algemene presentatie voor productiebedrijven (22-10-2026, wens Joachim): kopie van /freeway/ zonder Freeway, zonder wachtwoord. Niet in menu, footer, sitemap of llms.txt; noindex.
- Verschillen met /freeway/: cover-ondertitel "Production management software for film, TV and entertainment.", label "Meet Tubes" in plaats van "What's new in Tubes", slotdia "Let's talk about your next production." met contact@tubes.media, telefoon en tubes.media (tekst Joachim). Zelfde screenshots en klikbare punten (`deck-freeway-*.png`).
- De cover toont de datum van vandaag (`data-today`, gezet door een inline script bij het openen; wens Joachim 22-10-2026), dus niet bijwerken.
- Wijzigingen aan /freeway/ komen hier niet vanzelf in: twee losse bestanden.
