# Health Check-aanvragen naar 4Relations

- Aanvragen blijven **altijd** in de eigen opslag staan (JSONL op de Railway-volume, zichtbaar op /beheer). 4Relations is een kopie, geen vervanging: het versturen gebeurt ná het antwoord aan de bezoeker, dus een storing daar kan nooit een lead kosten.
- Aanzetten met env-variabelen op de Railway-service **tubes-website**. Zolang `CRM_URL` leeg is gebeurt er niets en werkt de rest gewoon. De vier waarden voor de intake van 4RelationTubes:
  - `CRM_URL` = `https://4relationstubes.appconnected.nl/api/assessments/intake`
  - `CRM_AUTH_HEADER` = `x-assessment-token`
  - `CRM_AUTH_PREFIX` = leeg (die intake wil een kale sleutel, geen `Bearer `)
  - `CRM_TOKEN` = de waarde van `ASSESSMENT_TOKEN` op de 4RelationTubes-service (Railway > Variables > oogje). Nooit in de repo, die is publiek.
  - `CRM_STATUS` — gaat mee in de opslag maar bepaalt niets meer: de intake zet nieuwe relaties en contacten zelf op `Lead`.
- **Het doel is `POST /api/assessments/intake`** in 4RelationTubes (code: `server.js`, `verwerkAssessment()` in de repo `jjdb77/4relations-tubes`). Die verwacht de velden **plat**: `name`, `email`, `telephone`, `company`, `title`, `summary`, `answers`, `source`. Daarom stuurt `crmPayload()` in server.js precies dat: `title` is "Production Health Check" (de kolom "Assessment" in de lijst), `summary` is de leesbare regel met rol, antwoorden en de vrije opmerking, en `answers` is de volledige inzending als JSON (vraagtekst per antwoord, plus rol, notes, pagina en het id van de aanvraag). Bewust **geen `score`**: die kan pas uit het gesprek komen.
- 4Relations maakt er zelf een **relatie** (op bedrijfsnaam) en een **contactpersoon** (op e-mailadres) bij, allebei find-or-create met status `Lead`. Twee keer dezelfde persoon geeft dus geen dubbele relatie.
- Een los e-mailadres uit stap 1 gaat er bewust **niet** heen, dat is nog geen lead. Spam-gemarkeerde regels ook niet.
- ⚠️ Verandert die intake van veldnamen, dan is alleen `crmPayload()` in server.js aan te passen. Getest op een lokale kopie van 4Relations: goed pad (relatie + contact + assessment aangemaakt), fout token (401 wordt bewaard als "4Relations mislukt") en herstel via de knop opnieuw proberen.
- Elke poging wordt bewaard. Op /beheer staat per aanvraag "in 4Relations", "4Relations mislukt" (met de foutmelding erin) of "nog niet doorgezet", plus onderaan een knop **opnieuw proberen** die alles wat nog openstaat alsnog verstuurt.
- **Achtervang plus mail**: mislukte doorzendingen gaan elke tien minuten vanzelf opnieuw de deur uit, en elke aanvraag levert een mailtje op. Zie de sectie "Mail bij een aanvraag (en als het misgaat)".
- Time-out staat op 8 seconden. Getest met een nep-endpoint: goed pad, mislukt pad (500) en herstel via de knop.
