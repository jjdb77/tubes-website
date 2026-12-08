# Mail bij een aanvraag (en als het misgaat)

- Twee soorten mail, allebei via **Resend** (`stuurMail()` in server.js), dezelfde dienst als 4Relations gebruikt:
  - **Elke complete aanvraag** gaat naar `LEAD_EMAIL` (standaard joachim@tubes.media en chris.arboit@tubes.media): wie het is, alle antwoorden met de vraagtekst erbij, de vrije opmerking, en of hij in 4Relations staat.
  - **Blijft een aanvraag hangen** (drie mislukte pogingen, dus zo'n half uur), dan gaat er één mail naar `ALERT_EMAIL` (standaard alleen joachim@tubes.media) met de foutmelding. Eén per aanvraag: dat wordt vastgelegd als `crm_alert`-regel, dus een herstart levert geen tweede mail op.
- Env op de Railway-service: `RESEND_API_KEY` (als verwijzing `${{appconnected.RESEND_API_KEY}}`, de echte sleutel staat op de appconnected-service), eventueel `LEAD_EMAIL`, `ALERT_EMAIL`, `LOCATION_EMAIL` (locatiesuggesties, standaard joachim@tubes.media) en `MAIL_FROM`. **Zonder sleutel gebeurt er niets** en werkt de rest gewoon.
- ⚠️ Het afzenderadres moet een domein zijn dat **in Resend geverifieerd is**. Dat is `appsolutions.nl` (vandaar de standaard `Tubes site <info@appsolutions.nl>`); tubes.media is dat nog niet. Wil je vanaf tubes.media mailen, dan moet dat domein eerst in Resend erbij, inclusief DNS-records.
- `MAIL_API_URL` bestaat om het te kunnen testen tegen een eigen endpoint; laat die in productie leeg.
- Time-out staat op 8 seconden. Getest met een nep-endpoint: goed pad, mislukt pad (500) en herstel via de knop.
