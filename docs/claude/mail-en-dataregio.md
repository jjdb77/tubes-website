# Mail en dataregio (uitgezocht 4-9-2026)

De site en het CRM draaien sinds 26-8-2026 in **EU West (Amsterdam)**. Wat er nog
buiten de EU ligt is de mail. Twee knoppen, allebei zonder extra kosten:

**Resend** kent vier regio's: North Virginia, **Ireland (eu-west-1)**, São Paulo en
Tokyo. Je kiest de regio **bij het toevoegen van een domein**; een bestaand domein
verhuizen betekent verwijderen, opnieuw toevoegen in de nieuwe regio en de
DNS-records opnieuw zetten. In de prijslijst staat geen beperking per abonnement.
- Nu geverifieerd: **appsolutions.nl** (DKIM op `resend._domainkey.appsolutions.nl`,
  return-path `send.appsolutions.nl` met `v=spf1 include:amazonses.com ~all`).
  DNS staat bij **TransIP**. In welke regio dat domein staat is alleen in het
  Resend-dashboard te zien.
- ⚠️ Verhuizen van appsolutions.nl raakt **ook 4Relations** (wachtwoordmails), want
  dat gebruikt hetzelfde domein.
- **Advies: voeg `tubes.media` toe als nieuw domein in de regio Ireland** en zet
  `MAIL_FROM` op bijvoorbeeld `Tubes <no-reply@tubes.media>`. Geen onderbreking voor
  appsolutions.nl, een betere afzender voor leads, en in dezelfde DNS-ronde kan het
  **ontbrekende SPF-record** van tubes.media erbij. Let op: DNS van tubes.media staat
  bij **Squarespace** (nsone/squarespacedns) en daar moet Joachim zelf inloggen.

**Google Workspace dataregio's** (mailboxen contact@/joachim@tubes.media, MX wijst
naar Google): je kunt per organisatie-eenheid kiezen tussen **Verenigde Staten en
Europa**. "Fundamental data regions" zit in **Business Standard en Business Plus**
(en Frontline Standard, Education Standard, Enterprise Essentials); "Enterprise data
regions" in Frontline Plus, Enterprise Plus of via de Data Regions-add-on. Het dekt
de inhoud van Gmail, Drive, Agenda, Meet en Chat in rust en tijdens verwerking,
**niet** logs en cache. Instellen: Admin console > Account (Compliance) >
Dataregio's, regel voor de organisatie-eenheid.
- ⚠️ Nog te controleren: **welke Workspace-editie** dit account heeft. De
  Admin console vroeg om een passkey, dus dat kan alleen Joachim zelf bekijken
  (admin.google.com > Facturering > Abonnementen).
