// Tubes website-server: serveert de statische site én vangt
// formulierberichten op, met een beheerpagina op /beheer.
//
// Opslag: JSON-lines in een bestand op de Railway-volume
// (RAILWAY_VOLUME_MOUNT_PATH). Beveiliging beheerpagina: Basic Auth
// met het wachtwoord uit de env-variabele ADMIN_PASSWORD.

import express from "express";
import compression from "compression";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { createAcademy } from "./lib/academy.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;

const DATA_DIR = process.env.RAILWAY_VOLUME_MOUNT_PATH || path.join(__dirname, "data");
const DATA_FILE = path.join(DATA_DIR, "submissions.jsonl");
fs.mkdirSync(DATA_DIR, { recursive: true });

app.disable("x-powered-by");
// HTML en CSS gecomprimeerd versturen: scheelt ruwweg 70% aan laadtijd,
// en laadsnelheid telt mee in de Google-ranking.
app.use(compression());

// Beveiligingsheaders op elke response. HSTS: browsers gaan voortaan meteen
// naar https (alleen meesturen over https, anders negeert de browser het).
// X-Frame-Options: geen andere site mag pagina's van ons in een iframe laden
// (clickjacking op /beheer en /oprichting); onze eigen popups met iframe
// (/demo/embed/) blijven werken. Een volledige CSP voor de hele site staat er
// bewust niet: inline scripts, Leaflet en GoatCounter maken die breekbaar.
// Op /tools/* staat er wel een, verderop.
app.use((req, res, next) => {
  if (req.secure || String(req.headers["x-forwarded-proto"] || "").includes("https")) {
    res.setHeader("Strict-Transport-Security", "max-age=31536000");
  }
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  next();
});

// Oude adressen doorsturen naar www.tubes.media met een 301.
// en.tubes.media was de Weglot-vertaalproxy; Product Hunt, LinkedIn en
// AlternativeTo linken daar nog naartoe en die links lopen nu dood. Een 301
// geeft de waarde van zo'n link door aan de echte site.
// Werkt pas zodra het domein in Railway op deze service staat en de DNS
// erheen wijst. tubes.appconnected.nl blijft bewust het testadres.
const CANONICAL_HOST = "www.tubes.media";
const REDIRECT_HOSTS = new Set(["tubes.media", "en.tubes.media", "www.en.tubes.media"]);

app.use((req, res, next) => {
  const host = String(req.headers.host || "").split(":")[0].toLowerCase();
  if (REDIRECT_HOSTS.has(host)) {
    return res.redirect(301, `https://${CANONICAL_HOST}${req.originalUrl}`);
  }
  next();
});

// Oude Squarespace-adressen. Google kent deze nog (19 stuks in Search Console,
// allemaal 404). Een 301 naar de dichtstbijzijnde nieuwe pagina houdt bezoekers
// binnen en geeft de waarde van die oude links door. /news staat hier bewust
// niet meer bij: dat is sinds september 2026 weer een echte pagina, en de oude
// LinkedIn-link erheen komt dus direct op het nieuwsoverzicht uit.
// Let op: het bestand src/_redirects doet op Railway niets, dat is een
// Netlify/Cloudflare-formaat. Hier is de enige echte plek.
const OLD_PATHS = new Map([
  ["/waarom-tubes", "/platform/"],
  ["/film-crew-roles", "/production-roles/"],
  ["/software/4relations", "/software/category/business-crm/"],
  ["/grip", "/platform/"],
  ["/artificialintelligence", "/platform/"],
  ["/oplossing", "/solutions/"],
  ["/missie", "/company/"],
  ["/home-2", "/company/"],
  ["/handleiding", "/academy/"],
  ["/product-videos", "/academy/"],
  ["/nieuws", "/news/"],
  ["/contact-us", "/contact/"],
  ["/intro", "/"],
  ["/producing", "/produce/"],
]);

app.use((req, res, next) => {
  const clean = req.path.replace(/\/+$/, "").toLowerCase() || "/";
  const target = OLD_PATHS.get(clean);
  if (target) return res.redirect(301, target);
  next();
});

// Uploads voor de Tubes Academy zijn ruwe bestanden (tot 600 MB) die
// lib/academy.js zelf streamt; die body hier dus niet laten inlezen, ook niet
// als de client er een formulier-Content-Type op zet (curl --data-binary).
const urlencoded = express.urlencoded({ extended: false, limit: "64kb" });
app.use((req, res, next) => (req.path === "/api/academy/admin/upload" ? next() : urlencoded(req, res, next)));

// ---------- Formulier ontvangen ----------

const recent = new Map(); // simpele rate-limit per IP en per soort verzoek
const RATE_WINDOW = 10 * 60 * 1000;

// Railway zet X-Forwarded-For zelf (een meegestuurde waarde wordt
// overschreven), dus de eerste waarde is het echte adres van de bezoeker.
const clientIp = (req) => req.headers["x-forwarded-for"]?.split(",")[0]?.trim() || req.ip;

// Max <max> verzoeken per 10 minuten per IP, per bucket. Elk formulier heeft
// een eigen teller: wie vijf keer AI-zoeken gebruikt, mag daarna gewoon nog
// het contactformulier versturen. De Health Check stuurt twee keer (stap 1 en
// stap 2) en krijgt daarom een ruimere marge.
function rateLimited(req, max, bucket = "form") {
  const key = `${bucket}|${clientIp(req)}`;
  const now = Date.now();
  const hits = (recent.get(key) || []).filter((t) => now - t < RATE_WINDOW);
  if (hits.length >= max) return true;
  hits.push(now);
  recent.set(key, hits);
  return false;
}

// Oude tellers opruimen, anders groeit de Map met elk nieuw IP-adres.
setInterval(() => {
  const now = Date.now();
  for (const [key, hits] of recent) if (!hits.some((t) => now - t < RATE_WINDOW)) recent.delete(key);
}, RATE_WINDOW).unref?.();

// ---------- Wachtwoordpagina's: blokkade na te veel foute pogingen ----------
//
// /beheer, /oprichting, /mmg en /freeway hebben alleen een wachtwoord. Zonder
// rem kan iemand onbeperkt raden. Na AUTH_MAX_FAILS foute pogingen binnen
// 15 minuten krijgt dat IP-adres een kwartier lang een 429, ook met het goede
// wachtwoord. Een goede poging telt niet mee.
const AUTH_MAX_FAILS = 10;
const AUTH_WINDOW = 15 * 60 * 1000;
const authFails = new Map();

function authBlocked(req, res) {
  const now = Date.now();
  const hits = (authFails.get(clientIp(req)) || []).filter((t) => now - t < AUTH_WINDOW);
  if (hits.length < AUTH_MAX_FAILS) return false;
  res.set("Retry-After", String(Math.ceil(AUTH_WINDOW / 1000)));
  res.status(429).type("text").send("Te veel foute pogingen. Probeer het over een kwartier opnieuw.");
  return true;
}

function authFailed(req) {
  // Zonder Authorization-header is het geen poging maar de eerste keer openen.
  if (!req.headers.authorization && !(req.method === "POST" && req.body?.password)) return;
  const now = Date.now();
  const hits = (authFails.get(clientIp(req)) || []).filter((t) => now - t < AUTH_WINDOW);
  hits.push(now);
  authFails.set(clientIp(req), hits);
}

setInterval(() => {
  const now = Date.now();
  for (const [ip, hits] of authFails) if (!hits.some((t) => now - t < AUTH_WINDOW)) authFails.delete(ip);
}, AUTH_WINDOW).unref?.();

// Wachtwoord uit een Basic Auth-header (gebruikersnaam leeg of willekeurig).
// Alles na de eerste dubbele punt, zodat een wachtwoord met ":" ook werkt.
function basicPassword(req) {
  const [scheme, encoded] = String(req.headers.authorization || "").split(" ");
  if (scheme !== "Basic" || !encoded) return null;
  return Buffer.from(encoded, "base64").toString().split(":").slice(1).join(":");
}

const sameSecret = (given, wanted) => {
  const a = Buffer.from(String(given ?? ""));
  const b = Buffer.from(String(wanted));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

// Tegen CSRF op de beheerknoppen: de browser stuurt het Basic Auth-wachtwoord
// automatisch mee, ook bij een formulier op een andere site. Een browser zet
// bij een POST altijd Origin (of in elk geval Referer); komt die niet van deze
// host, dan weigeren we. curl stuurt geen van beide en blijft dus werken.
function sameOriginPost(req, res) {
  const from = req.headers.origin || req.headers.referer;
  if (!from) return true;
  let host = "";
  try { host = new URL(from).host; } catch { /* ongeldig = vreemd */ }
  if (host && host === req.headers.host) return true;
  res.status(403).type("text").send("Verzoek van een andere site geweigerd.");
  return false;
}

// ---------- Timing-check tegen bots ----------
//
// Bij het laden van een pagina haalt site.js een getekende tijdstempel op
// (GET /api/contact/token) en stuurt die als form_token mee. Een mens heeft
// minstens een paar seconden nodig om een formulier in te vullen; een spambot
// post binnen een seconde, of post rechtstreeks zonder ooit de pagina te
// laden. De handtekening (HMAC met een geheim) maakt de tijdstempel
// onvervalsbaar: een bot kan er niet zelf een oudere maken.
//
// Het geheim komt uit FORM_SECRET of wordt eenmalig aangemaakt en op de
// volume bewaard, zodat het een deploy overleeft. Anders zou een pagina die
// tijdens een deploy openstond een token dragen dat de nieuwe server niet
// meer herkent. Gebeurt dat toch (geen volume), dan vangt site.js het op:
// vers token halen, drie seconden wachten, nog één keer sturen.
const FORM_SECRET = process.env.FORM_SECRET || laadOfMaakGeheim();
const TOKEN_MIN_AGE = 3 * 1000;
const TOKEN_MAX_AGE = 24 * 60 * 60 * 1000;

function laadOfMaakGeheim() {
  const bestand = path.join(DATA_DIR, "form-secret");
  try {
    const bewaard = fs.readFileSync(bestand, "utf8").trim();
    if (bewaard.length >= 32) return bewaard;
  } catch { /* nog niet aangemaakt */ }
  const nieuw = crypto.randomBytes(32).toString("hex");
  try {
    fs.writeFileSync(bestand, nieuw, { mode: 0o600 });
  } catch (err) {
    console.warn("[token] geheim niet kunnen bewaren, geldt tot de volgende herstart:", err.message);
  }
  return nieuw;
}

function tekenTijd(ts) {
  return crypto.createHmac("sha256", FORM_SECRET).update(String(ts)).digest("base64url");
}

// Leeftijd van het token in milliseconden, of null als het ontbreekt of vervalst is.
function tokenLeeftijd(token) {
  const [ts, sig = ""] = String(token || "").split(".");
  if (!/^\d{12,14}$/.test(ts)) return null;
  const a = Buffer.from(sig);
  const b = Buffer.from(tekenTijd(ts));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return Date.now() - Number(ts);
}

app.get("/api/contact/token", (req, res) => {
  const ts = Date.now();
  res.set("Cache-Control", "no-store");
  res.json({ token: `${ts}.${tekenTijd(ts)}` });
});

// Willekeurige lettergrepen als "YMozIQQXxkjGsEEVclE": zo vult de spambot die
// formulieren aftast alle velden. Echte namen wisselen hooguit één of twee keer
// van kleine letter naar hoofdletter binnen een woord (McDonald, DiCaprio);
// drie of meer wissels komt in de praktijk niet voor.
function lijktWillekeurig(tekst) {
  return String(tekst || "")
    .split(/\s+/)
    .some((woord) => (woord.match(/[a-z][A-Z]/g) || []).length >= 3);
}

// Waarom een bericht als spam is gemarkeerd, voor de tag op /beheer.
const SPAM_REDENEN = {
  honeypot: "verborgen veld ingevuld",
  timing: "binnen 3 seconden na laden verstuurd",
  gibberish: "willekeurige lettergrepen als naam",
};

app.post("/api/contact", (req, res) => {
  if (rateLimited(req, 5, "contact")) {
    return res.status(429).json({ ok: false, error: "Too many requests" });
  }

  const b = req.body || {};

  // Zonder geldig token geen bericht: dat is een bot die rechtstreeks post, of
  // een pagina met een verlopen token. De foutcode "token" laat site.js een
  // vers token halen en het nog één keer proberen, dus een echte bezoeker
  // merkt er hooguit een paar seconden van.
  const leeftijd = tokenLeeftijd(b.form_token);
  if (leeftijd === null || leeftijd > TOKEN_MAX_AGE) {
    return res.status(400).json({ ok: false, error: "token" });
  }

  const first = String(b.first_name || "").trim().slice(0, 100);
  const last = String(b.last_name || "").trim().slice(0, 100);
  const email = String(b.email || "").trim().slice(0, 200);
  const phone = String(b.phone || "").trim().slice(0, 50);
  const message = String(b.message || "").trim().slice(0, 5000);
  // Waar het formulier voor dient; bepaalt naar wie de mail gaat. Alleen
  // bekende waarden, anders leeg.
  const topic = ["per-production"].includes(b.topic) ? b.topic : "";

  if (!first || !last || !email || !message || !email.includes("@")) {
    return res.status(400).json({ ok: false, error: "Missing fields" });
  }

  // Verdachte berichten gooien we niet weg maar merken we; op /beheer staan ze
  // apart (?spam=1). Te snel verstuurd of een willekeurige naam is met
  // zekerheid een bot, dus die gaan niet per mail door. Het honeypot-veld
  // (display:none, dus onzichtbaar) vult soms een wachtwoordmanager tóch in;
  // zo'n bericht gaat wel door, gemarkeerd, want een echte aanvraag mag nooit
  // stil verdwijnen.
  const spamReden = leeftijd < TOKEN_MIN_AGE ? "timing"
    : lijktWillekeurig(`${first} ${last}`) ? "gibberish"
    : String(b.company_website || "").trim() ? "honeypot"
    : "";

  const entry = {
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    first_name: first,
    last_name: last,
    email,
    phone,
    message,
    page: String(b.page || "").slice(0, 200),
    ...(topic ? { topic } : {}),
    ...(spamReden ? { spam: true, spam_reason: spamReden } : {}),
  };
  fs.appendFileSync(DATA_FILE, JSON.stringify(entry) + "\n");
  res.json({ ok: true });

  if (spamReden && spamReden !== "honeypot") {
    console.log(`[contact] als spam bewaard (${SPAM_REDENEN[spamReden]}): ${email}`);
    return;
  }

  // Alles gaat per mail door. Een suggestie voor een van de lijsten krijgt zijn
  // eigen opmaak en onderwerp, een bericht uit het blok "Per production" gaat
  // naar de sales-adressen; al het andere gaat als contactbericht naar
  // CONTACT_EMAIL.
  if (LOCATIE_PREFIX.test(String(entry.message || ""))) {
    meldLocatieSuggestie(entry).catch((err) => console.error("[mail] locatiesuggestie:", err.message));
  } else if (entry.topic === "per-production") {
    meldPerProductie(entry).catch((err) => console.error("[mail] per production:", err.message));
  } else {
    meldContactbericht(entry).catch((err) => console.error("[mail] contactbericht:", err.message));
  }
});

// ---------- Health Check-aanvragen ----------
//
// De pagina /production-finance-health-check/ vraagt in twee stappen. Stap 1
// stuurt alleen het e-mailadres (stage "email"), stap 2 de rest (stage
// "complete") met lead_id erbij. Zo blijft een half ingevulde aanvraag toch
// zichtbaar in de trechter, en telt hij niet dubbel: /beheer laat de regel van
// stap 1 weg zodra de bijbehorende stap 2 binnen is.
//
// Opslag: hetzelfde JSONL-bestand op de volume als het contactformulier, geen
// tweede systeem ernaast.

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;

// Gratis e-maildomeinen blokkeren we niet: veel producenten werken zelfstandig
// en gebruiken hun eigen adres. We markeren ze alleen, zodat op /beheer te zien
// is welke aanvragen van een bedrijfsdomein komen.
const FREE_EMAIL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "hotmail.com", "hotmail.co.uk", "outlook.com",
  "live.com", "live.nl", "yahoo.com", "yahoo.co.uk", "icloud.com", "me.com",
  "aol.com", "proton.me", "protonmail.com", "gmx.com", "gmx.net", "msn.com",
  "ziggo.nl", "kpnmail.nl", "telfort.nl", "home.nl", "planet.nl", "xs4all.nl",
]);

// De vragen staan in src/_data/healthcheck.json, te wijzigen via het CMS.
// Die lezen we hier ook, zodat een vraag die daar wordt toegevoegd meteen
// wordt opgeslagen en op /beheer verschijnt, zonder dat hier iets hoeft te
// veranderen. Alleen bekende sleutels en bekende labels komen erin, dus er
// belandt geen losse tekst in de opslag.
const HC_CONFIG_FILE = path.join(__dirname, "src", "_data", "healthcheck.json");

function readHealthCheckConfig() {
  try {
    const config = JSON.parse(fs.readFileSync(HC_CONFIG_FILE, "utf8"));
    const keys = [];
    const labels = {};
    const allowed = {};
    const max = {};
    for (const question of config.questions || []) {
      if (!question.key) continue;
      keys.push(question.key);
      labels[question.key] = question.label || question.key;
      allowed[question.key] = new Set(question.options || []);
      if (question.max) max[question.key] = question.max;
    }
    if (keys.length) return { keys, labels, allowed, max };
  } catch {
    console.warn("healthcheck.json niet te lezen, vragen worden niet opgeslagen");
  }
  return { keys: [], labels: {}, allowed: {}, max: {} };
}

const { keys: HC_KEYS, labels: HC_LABELS, allowed: HC_ALLOWED, max: HC_MAX } = readHealthCheckConfig();

// Zoekt het e-mailadres dat bij een eerder opgeslagen aanvraag hoort. Zo hoeft
// het niet mee in de link naar de vragenlijst.
function emailForEntry(id) {
  if (!id || !fs.existsSync(DATA_FILE)) return "";
  for (const line of fs.readFileSync(DATA_FILE, "utf8").split("\n")) {
    if (!line.includes(id)) continue;
    try {
      const entry = JSON.parse(line);
      if (entry.id === id) return String(entry.email || "");
    } catch { /* stukke regel overslaan */ }
  }
  return "";
}

app.post("/api/health-check", (req, res) => {
  if (rateLimited(req, 12, "health-check")) {
    return res.status(429).json({ ok: false, error: "Too many requests" });
  }

  const b = req.body || {};

  // Zie het contactformulier: markeren, niet weggooien.
  const flagged = Boolean(String(b.company_website || "").trim());

  const STAGES = new Set(["email", "details"]);
  const stage = STAGES.has(b.stage) ? b.stage : "email";
  const leadId = String(b.lead_id || "").slice(0, 64);

  let email = String(b.email || "").trim().slice(0, 200);
  if (stage === "details" && !EMAIL_RE.test(email) && leadId) {
    email = emailForEntry(leadId);
  }
  if (!EMAIL_RE.test(email)) {
    return res.status(400).json({ ok: false, error: "Invalid email" });
  }
  const entry = {
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    kind: "health_check",
    stage,
    email,
    free_email: FREE_EMAIL_DOMAINS.has(email.split("@")[1].toLowerCase()),
    page: String(b.page || "").slice(0, 200),
    ...(flagged ? { spam: true, spam_reason: "honeypot" } : {}),
  };

  // De ingevulde vragenlijst: wie je bent plus de antwoorden. Alleen bekende
  // sleutels en bekende keuzes komen erin, dus er belandt geen losse tekst in
  // de opslag.
  if (stage === "details") {
    const name = String(b.name || "").trim().slice(0, 120);
    const company = String(b.company || "").trim().slice(0, 160);
    if (!name || !company) {
      return res.status(400).json({ ok: false, error: "Missing fields" });
    }
    entry.lead_id = leadId;
    entry.name = name;
    entry.company = company;
    entry.role = String(b.role || "").trim().slice(0, 120);

    // Sommige vragen laten meer antwoorden toe; die komen als lijst binnen.
    // Alleen bekende keuzes worden bewaard, één of meer.
    const answers = {};
    for (const key of HC_KEYS) {
      const binnen = Array.isArray(b[key]) ? b[key] : [b[key]];
      const geldig = binnen
        .map((v) => String(v || "").trim())
        .filter((v) => HC_ALLOWED[key]?.has(v));
      // Een vraag kan een maximum hebben; meer dan dat bewaren we niet.
      const max = HC_MAX[key] || geldig.length;
      if (geldig.length) answers[key] = geldig.slice(0, max).join(", ");
    }
    if (Object.keys(answers).length) entry.answers = answers;

    const notes = String(b.notes || "").trim().slice(0, 2000);
    if (notes) entry.notes = notes;

    fs.appendFileSync(DATA_FILE, JSON.stringify(entry) + "\n");
    res.json({ ok: true, id: entry.id });
    // Eerst doorzetten, dan de mail: dan staat er meteen in of het gelukt is.
    pushToCrm(entry, answers).then((ok) => meldNieuweAanvraag(entry, answers, ok));
    return;
  }

  // Blijft over: stage "email", het adres dat bij het doorklikken wordt
  // vastgelegd. Dat is nog geen lead om in het CRM te zetten.
  fs.appendFileSync(DATA_FILE, JSON.stringify(entry) + "\n");
  res.json({ ok: true, id: entry.id });
});

// ---------- Doorzetten naar 4Relations ----------
//
// Aanvragen blijven altijd hier staan (JSONL op de volume); 4Relations is een
// kopie, geen vervanging. Daarom gebeurt het versturen ná het antwoord aan de
// bezoeker en kan een storing daar nooit een aanvraag kosten. Mislukt het,
// dan onthouden we dat en kun je het op /beheer opnieuw proberen.
//
// Aanzetten op Railway met env-variabelen:
//   CRM_URL           de intake van 4Relations (verplicht), in de praktijk
//                     https://4relationstubes.appconnected.nl/api/assessments/intake
//   CRM_TOKEN         de sleutel (env ASSESSMENT_TOKEN aan de 4Relations-kant)
//   CRM_AUTH_HEADER   naam van de header; voor die intake "x-assessment-token"
//   CRM_AUTH_PREFIX   wat vóór de sleutel komt; voor die intake leeg laten
// Zonder CRM_URL gebeurt er niets en werkt de rest gewoon.

const CRM_URL = process.env.CRM_URL || "";
const CRM_TOKEN = process.env.CRM_TOKEN || "";
const CRM_AUTH_HEADER = process.env.CRM_AUTH_HEADER || "Authorization";
const CRM_AUTH_PREFIX = process.env.CRM_AUTH_PREFIX ?? "Bearer ";
const CRM_STATUS = process.env.CRM_STATUS || "prospect";

// Waarschuwing per e-mail als een aanvraag blijft vastzitten. Verstuurd via
// Resend (dezelfde dienst als 4Relations gebruikt); zonder RESEND_API_KEY
// gebeurt er niets en blijft het bij de regel in de serverlog. Het afzender-
// adres moet een domein zijn dat in Resend geverifieerd is: appsolutions.nl is
// dat, tubes.media (nog) niet.
const MAIL_KEY = process.env.RESEND_API_KEY || "";
const MAIL_API = process.env.MAIL_API_URL || "https://api.resend.com/emails";
const MAIL_FROM = process.env.MAIL_FROM || "Tubes site <info@appsolutions.nl>";
// Twee lijsten, want het zijn twee soorten bericht: een aanvraag is nieuws voor
// wie het gesprek voert, een storing is iets om te repareren. Komma's ertussen.
const LEAD_EMAIL = process.env.LEAD_EMAIL || "joachim@tubes.media, chris.arboit@tubes.media";
const ALERT_EMAIL = process.env.ALERT_EMAIL || "joachim@tubes.media";
const adressen = (lijst) => String(lijst).split(",").map((a) => a.trim()).filter(Boolean);
// Pas na drie mislukte pogingen (een half uur proberen) is het meer dan een
// hikje en is een mailtje op zijn plaats.
const ALERT_NA_POGINGEN = 3;

// Wat we naar 4Relations sturen: de assessment-intake
// (POST /api/assessments/intake). Die verwacht de velden plat, maakt van het
// bedrijf een relatie en van de persoon een contactpersoon (beide find-or-create,
// dus geen dubbelen), en bewaart de rest als JSON onder "answers".
function crmPayload(entry, answers) {
  const vragen = Object.entries(answers || {}).map(([key, answer]) => ({
    key,
    question: HC_LABELS[key] || key,
    answer,
  }));
  // De samenvatting is wat er in de lijst te lezen valt zonder doorklikken.
  const regels = [
    entry.role ? `Role: ${entry.role}` : "",
    ...vragen.map((v) => `${v.question} ${v.answer}`),
    entry.notes ? `Wants to discuss: ${entry.notes}` : "",
  ].filter(Boolean);

  return {
    source: "tubes.media",
    name: entry.name || "",
    email: entry.email || "",
    telephone: "",
    company: entry.company || "",
    // "title" is het soort assessment; in de lijst staat die kolom als
    // "Assessment". Bewust geen score: die kan pas uit het gesprek komen.
    title: "Production Health Check",
    summary: regels.join(" · ").slice(0, 1000),
    answers: {
      reference: entry.id,
      received_at: entry.at,
      page: entry.page || "",
      role: entry.role || "",
      notes: entry.notes || "",
      status: CRM_STATUS,
      questions: vragen,
    },
  };
}

function recordPush(entry, ok, error) {
  fs.appendFileSync(
    DATA_FILE,
    JSON.stringify({
      id: crypto.randomUUID(),
      at: new Date().toISOString(),
      kind: "crm_push",
      lead_id: entry.id,
      ok,
      ...(error ? { error: String(error).slice(0, 300) } : {}),
    }) + "\n"
  );
}

// Geeft true/false terug of het doorzetten lukte, en null als de koppeling
// uitstaat: dan valt er ook niets te melden.
async function pushToCrm(entry, answers) {
  if (!CRM_URL || entry.spam) return null;
  if (typeof fetch !== "function") {
    console.warn("Geen fetch beschikbaar in deze Node-versie, 4Relations overgeslagen");
    return null;
  }

  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 8000);
  try {
    const res = await fetch(CRM_URL, {
      method: "POST",
      signal: stop.signal,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        ...(CRM_TOKEN ? { [CRM_AUTH_HEADER]: CRM_AUTH_PREFIX + CRM_TOKEN } : {}),
      },
      body: JSON.stringify(crmPayload(entry, answers)),
    });
    const fout = res.ok ? "" : `HTTP ${res.status} ${await res.text().catch(() => "")}`.slice(0, 300);
    if (fout) console.error("4Relations: doorzetten mislukt:", fout);
    recordPush(entry, res.ok, fout);
    return res.ok;
  } catch (err) {
    const fout = err.name === "AbortError" ? "time-out na 8 seconden" : err.message;
    console.error("4Relations: doorzetten mislukt:", fout);
    recordPush(entry, false, fout);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// Achtervang. Mislukt het doorzetten, dan blijft de aanvraag in de eigen
// opslag staan, maar er is niemand die daar een seintje van krijgt. Daarom
// biedt de server alles wat nog niet is aangekomen vanzelf opnieuw aan: elke
// tien minuten, tot zeven dagen terug en hoogstens twaalf pogingen per
// aanvraag. Een storing bij 4Relations herstelt zichzelf dus binnen een paar
// minuten; is er iets structureels mis (verkeerde sleutel), dan houdt het na
// twee uur op en blijft de aanvraag zichtbaar op /beheer met de foutmelding
// erbij, plus de knop om het met de hand te proberen.
const CRM_RETRY_MS = 10 * 60 * 1000;
const CRM_RETRY_DAGEN = 7;
const CRM_MAX_POGINGEN = 12;

async function verstuurWachtenden({ alles = false } = {}) {
  if (!CRM_URL) return 0;
  const grens = Date.now() - CRM_RETRY_DAGEN * 24 * 60 * 60 * 1000;
  const wachtenden = readSubmissions().filter(
    (s) =>
      s.kind === "health_check" &&
      s.stage !== "email" &&
      !s.spam &&
      !s.crm?.ok &&
      (alles || ((s.crm?.pogingen || 0) < CRM_MAX_POGINGEN && Date.parse(s.at) >= grens))
  );
  for (const entry of wachtenden) {
    await pushToCrm(entry, entry.answers || null);
  }
  if (wachtenden.length) {
    console.warn(`4Relations: ${wachtenden.length} aanvraag${wachtenden.length === 1 ? "" : "en"} opnieuw aangeboden`);
  }
  return wachtenden.length;
}

async function stuurMail(naar, onderwerp, html, antwoordNaar, cc, extra) {
  const ontvangers = adressen(naar);
  const kopie = adressen(cc || "");
  if (!MAIL_KEY || !ontvangers.length) {
    console.warn("[mail] geen sleutel of geen ontvanger, mail niet verstuurd:", onderwerp);
    return false;
  }
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 8000);
  try {
    const res = await fetch(MAIL_API, {
      method: "POST",
      signal: stop.signal,
      headers: { Authorization: `Bearer ${MAIL_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: MAIL_FROM,
        to: ontvangers,
        ...(kopie.length ? { cc: kopie } : {}),
        subject: onderwerp,
        html,
        // Antwoorden gaat zo rechtstreeks naar de afzender van het formulier.
        ...(antwoordNaar ? { reply_to: antwoordNaar } : {}),
        // Bijv. eigen afzender en List-Unsubscribe-kop voor de Daily Tubes-mail.
        ...(extra || {}),
      }),
    });
    if (!res.ok) {
      console.error(`[mail] verzenden mislukt (${onderwerp}):`, res.status, await res.text().catch(() => ""));
      return false;
    }
    return true;
  } catch (err) {
    console.error("[mail] fout:", err.message);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// Mail bij elke complete aanvraag: wie het is, wat er is ingevuld, en of hij
// in 4Relations staat. Zo hoef je niet op /beheer te wachten om te weten dat
// er iemand langs is geweest.
async function meldNieuweAanvraag(entry, answers, crmOk) {
  if (!MAIL_KEY || entry.spam) return;

  const vragen = Object.entries(answers || {})
    .map(([key, antwoord]) => `<tr><td style="padding:4px 12px 4px 0;color:#5C6B74;vertical-align:top">${esc(HC_LABELS[key] || key)}</td><td style="padding:4px 0"><strong>${esc(antwoord)}</strong></td></tr>`)
    .join("");

  const stand =
    crmOk === null
      ? "<p>De koppeling met 4Relations staat uit, dus deze aanvraag staat alleen in de eigen opslag.</p>"
      : crmOk
        ? "<p>Hij staat in 4Relations, met de relatie en de contactpersoon eraan gekoppeld.</p>"
        : "<p><strong>Let op:</strong> doorzetten naar 4Relations lukte nog niet. De server probeert het elke tien minuten opnieuw.</p>";

  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;color:#1C2B33;line-height:1.6">
    <p><strong>${esc(entry.name || entry.email)}</strong>${entry.company ? ` van ${esc(entry.company)}` : ""}${entry.role ? `, ${esc(entry.role)},` : ""} vroeg een Production Health Check aan.</p>
    <p><a href="mailto:${esc(entry.email)}">${esc(entry.email)}</a>${entry.free_email ? " (geen zakelijk domein)" : ""} &middot; ${esc(stamp(entry.at))}</p>
    ${vragen ? `<table style="border-collapse:collapse;margin:16px 0">${vragen}</table>` : ""}
    ${entry.notes ? `<p style="background:#F6F7F9;padding:12px;border-radius:8px"><em>Wil het hebben over:</em><br>${esc(entry.notes)}</p>` : ""}
    ${stand}
    <p><a href="https://www.tubes.media/beheer">Alle aanvragen op /beheer</a></p>
  </div>`;

  await stuurMail(
    LEAD_EMAIL,
    `Health Check-aanvraag: ${entry.name || entry.email}${entry.company ? ` (${entry.company})` : ""}`,
    html
  );
}

// Suggestie voor de locatievergelijking (/compare-film-tv-locations/). Het
// formulier daar zet "Location request: <locatie>" vooraan in het bericht en
// de toelichting eronder. Zo'n bericht gaat meteen naar LOCATION_EMAIL, zodat
// het niet op /beheer blijft liggen tot iemand kijkt.
const LOCATION_EMAIL = process.env.LOCATION_EMAIL || "joachim@tubes.media";
const LOCATIE_PREFIX = /^([A-Za-z][\w &]*?) request:/;

async function meldLocatieSuggestie(entry) {
  const match = String(entry.message || "").match(LOCATIE_PREFIX);
  if (!MAIL_KEY || !match) return;
  const soort = match[1];
  const [kop, ...rest] = entry.message.split("\n");
  const locatie = kop.slice(match[0].length).trim() || "(niet ingevuld)";
  const toelichting = rest.join("\n").trim();
  const naam = `${entry.first_name} ${entry.last_name}`.trim();

  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;color:#1C2B33;line-height:1.6">
    <p><strong>${esc(naam)}</strong> stuurt een suggestie voor de lijst <strong>${esc(soort)}</strong>: <strong>${esc(locatie)}</strong>.</p>
    <p><a href="mailto:${esc(entry.email)}">${esc(entry.email)}</a>${entry.phone ? ` &middot; ${esc(entry.phone)}` : ""} &middot; ${esc(stamp(entry.at))}</p>
    ${toelichting ? `<p style="background:#F6F7F9;padding:12px;border-radius:8px;white-space:pre-line"><em>Toelichting:</em><br>${esc(toelichting)}</p>` : "<p>Geen toelichting meegegeven.</p>"}
    <p>Toevoegen of corrigeren kan in het CMS (Filmlocaties, Festivals & events, Software).</p>
    ${entry.spam ? '<p style="color:#8a6d3b"><em>Let op: het verborgen veld was ingevuld. Meestal een bot, maar soms een wachtwoordmanager, dus deze suggestie kan echt zijn.</em></p>' : ""}
    <p><a href="https://www.tubes.media${esc(entry.page || "/resources/")}">De pagina</a> &middot; <a href="https://www.tubes.media/beheer">Alle berichten op /beheer</a></p>
  </div>`;

  await stuurMail(LOCATION_EMAIL, `${entry.spam ? "Mogelijk spam: " : ""}${soort} suggestion: ${locatie} (${naam})`, html);
}

// Elk gewoon contact- of demobericht gaat meteen per mail door. Eerder stonden
// die alleen in het JSONL-bestand op de volume, zichtbaar via /beheer; zolang
// ADMIN_PASSWORD daar niet staat kwam een aanvraag dus nergens aan.
const CONTACT_EMAIL = process.env.CONTACT_EMAIL || "joachim@tubes.media";

async function meldContactbericht(entry) {
  if (!MAIL_KEY) return;
  const naam = `${entry.first_name} ${entry.last_name}`.trim();
  const vanaf = entry.page ? `https://www.tubes.media${entry.page}` : "https://www.tubes.media/contact/";
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;color:#1C2B33;line-height:1.6">
    <p><strong>${esc(naam)}</strong> heeft het contactformulier ingevuld.</p>
    <p><a href="mailto:${esc(entry.email)}">${esc(entry.email)}</a>${entry.phone ? ` &middot; ${esc(entry.phone)}` : ""} &middot; ${esc(stamp(entry.at))}</p>
    <p style="background:#F6F7F9;padding:12px;border-radius:8px;white-space:pre-line">${esc(entry.message)}</p>
    ${entry.spam ? '<p style="color:#8a6d3b"><em>Let op: het verborgen veld was ingevuld. Meestal een bot, maar soms een wachtwoordmanager, dus dit bericht kan echt zijn.</em></p>' : ""}
    <p><a href="${esc(vanaf)}">De pagina waar het vandaan komt</a> &middot; <a href="https://www.tubes.media/beheer">Alle berichten op /beheer</a></p>
  </div>`;
  const onderwerp = `${entry.spam ? "Mogelijk spam: " : ""}Contactformulier: ${naam}`;
  await stuurMail(CONTACT_EMAIL, onderwerp, html, entry.email);
}

// Het blok "Per production" onder de prijzen (Home en /plans/): een
// onafhankelijke producent die Tubes voor één productie wil. Dat is een
// verkoopvraag, dus die gaat naar contact@ met Chris in de cc (verzoek Joachim
// 16-9-2026), niet naar het gewone contactadres.
const PER_PRODUCTION_EMAIL = process.env.PER_PRODUCTION_EMAIL || "contact@tubes.media";
const PER_PRODUCTION_CC = process.env.PER_PRODUCTION_CC || "chris.arboit@tubes.media";

async function meldPerProductie(entry) {
  if (!MAIL_KEY) return;
  const naam = `${entry.first_name} ${entry.last_name}`.trim();
  const vanaf = entry.page ? `https://www.tubes.media${entry.page}` : "https://www.tubes.media/plans/";
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;color:#1C2B33;line-height:1.6">
    <p><strong>${esc(naam)}</strong> wil Tubes voor één productie gebruiken (knop "Email us" onder de prijzen).</p>
    <p><a href="mailto:${esc(entry.email)}">${esc(entry.email)}</a> &middot; ${esc(stamp(entry.at))}</p>
    <p style="background:#F6F7F9;padding:12px;border-radius:8px;white-space:pre-line">${esc(entry.message)}</p>
    ${entry.spam ? '<p style="color:#8a6d3b"><em>Let op: het verborgen veld was ingevuld. Meestal een bot, maar soms een wachtwoordmanager, dus dit bericht kan echt zijn.</em></p>' : ""}
    <p><a href="${esc(vanaf)}">De pagina waar het vandaan komt</a> &middot; <a href="https://www.tubes.media/beheer">Alle berichten op /beheer</a></p>
  </div>`;
  const onderwerp = `${entry.spam ? "Mogelijk spam: " : ""}Per production: ${naam}`;
  await stuurMail(PER_PRODUCTION_EMAIL, onderwerp, html, entry.email, PER_PRODUCTION_CC);
}

// Eenmalige inhaalslag. Tot 4-9-2026 werden gewone contactberichten alleen naar
// het bestand op de volume geschreven en nooit gemaild, en zonder ADMIN_PASSWORD
// is /beheer onbereikbaar, dus lagen ze daar onzichtbaar. Bij de eerste start na
// die wijziging gaan ze alsnog als een overzicht de deur uit. Het merkbestand op
// de volume zorgt dat dit precies een keer gebeurt, ook na een redeploy.
const BACKLOG_FLAG = path.join(DATA_DIR, "backlog-mailed.json");

async function stuurAchterstandNa() {
  if (!MAIL_KEY) return;
  // Opnieuw laten sturen kan met RESEND_BACKLOG=1 op de Railway-service: handig
  // als de overzichtsmail in de spam is beland. Zet hem daarna weer uit, anders
  // komt hij bij elke deploy langs.
  const opnieuw = /^(1|true|ja)$/i.test(String(process.env.RESEND_BACKLOG || ""));
  if (fs.existsSync(BACKLOG_FLAG) && !opnieuw) return;
  let regels = [];
  try {
    regels = fs.readFileSync(DATA_FILE, "utf8").split("\n").filter(Boolean);
  } catch {
    return; // nog geen berichten, niets na te sturen
  }
  // Suggesties voor de lijsten gingen al meteen per mail door; alleen de rest
  // heeft nooit iemand bereikt.
  const berichten = regels
    .map((r) => { try { return JSON.parse(r); } catch { return null; } })
    .filter((e) => e && e.message && !LOCATIE_PREFIX.test(String(e.message)));
  if (!berichten.length) {
    try { fs.writeFileSync(BACKLOG_FLAG, JSON.stringify({ at: new Date().toISOString(), sent: 0 })); } catch {}
    return;
  }
  const TOON = 200;
  const tonen = berichten.slice(-TOON).reverse();
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;color:#1C2B33;line-height:1.6">
    <p>Deze berichten stonden al op de server maar zijn nooit gemaild: tot nu gingen alleen suggesties voor de lijsten meteen door, de rest bleef op /beheer staan.</p>
    <p><strong>${berichten.length}</strong> bericht${berichten.length === 1 ? "" : "en"} in totaal${berichten.length > TOON ? `, hieronder de laatste ${TOON}` : ""}. Vanaf nu gaat elk nieuw bericht meteen per mail door.</p>
    ${tonen.map((e) => `<div style="border-top:1px solid #E3E7EB;padding:12px 0">
      <p style="margin:0 0 4px"><strong>${esc(`${e.first_name || ""} ${e.last_name || ""}`.trim() || "(geen naam)")}</strong>${e.spam ? ' <span style="color:#8a6d3b">(verborgen veld ingevuld)</span>' : ""}</p>
      <p style="margin:0 0 6px"><a href="mailto:${esc(e.email || "")}">${esc(e.email || "(geen adres)")}</a>${e.phone ? ` &middot; ${esc(e.phone)}` : ""} &middot; ${esc(stamp(e.at))}${e.page ? ` &middot; ${esc(e.page)}` : ""}</p>
      <p style="margin:0;background:#F6F7F9;padding:10px;border-radius:8px;white-space:pre-line">${esc(e.message)}</p>
    </div>`).join("")}
    <p><a href="https://www.tubes.media/beheer">Alles op /beheer</a> (vereist ADMIN_PASSWORD op de Railway-service).</p>
  </div>`;
  const ok = await stuurMail(CONTACT_EMAIL, `Inhaalslag: ${berichten.length} eerder ontvangen bericht${berichten.length === 1 ? "" : "en"}`, html);
  if (opnieuw) console.log("[start] inhaalslag opnieuw verstuurd op verzoek (RESEND_BACKLOG)");
  if (ok) {
    try { fs.writeFileSync(BACKLOG_FLAG, JSON.stringify({ at: new Date().toISOString(), sent: berichten.length })); } catch {}
    console.log(`[start] inhaalslag verstuurd: ${berichten.length} berichten naar ${CONTACT_EMAIL}`);
  } else {
    console.warn("[start] inhaalslag NIET verstuurd; blijft staan voor de volgende start");
  }
}

// Eén mail per aanvraag, en alleen als het na een paar pogingen nog steeds
// misgaat. Zo blijft het stil bij een hikje van een paar minuten, en krijg je
// wel bericht als er echt iets stuk is. Wat gemeld is, wordt vastgelegd, dus
// een herstart levert geen tweede mail op.
async function meldVastzitters() {
  if (!CRM_URL || !MAIL_KEY) return;
  const vast = readSubmissions().filter(
    (s) =>
      s.kind === "health_check" && s.stage !== "email" && !s.spam && !s.crm?.ok &&
      !s.gemeld && (s.crm?.pogingen || 0) >= ALERT_NA_POGINGEN
  );
  if (!vast.length) return;

  const regels = vast
    .map(
      (s) => `<li><strong>${esc(s.name || s.email)}</strong>${s.company ? ` (${esc(s.company)})` : ""}<br>
        <a href="mailto:${esc(s.email)}">${esc(s.email)}</a> &middot; binnengekomen ${esc(stamp(s.at))}<br>
        <span style="color:#8A2E3B">${esc(s.crm?.error || "onbekende fout")}</span></li>`
    )
    .join("");

  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;color:#1C2B33;line-height:1.6">
    <p>${vast.length === 1 ? "Een Health Check-aanvraag komt" : `${vast.length} Health Check-aanvragen komen`} niet in 4Relations aan.</p>
    <ul>${regels}</ul>
    <p>De aanvra${vast.length === 1 ? "ag staat" : "gen staan"} veilig in de eigen opslag van de site en de server blijft het elke tien minuten proberen, tot twaalf keer. Klopt de sleutel of het adres niet, dan lost vanzelf proberen het niet op.</p>
    <p><a href="https://www.tubes.media/beheer">Bekijk de aanvragen op /beheer</a></p>
  </div>`;

  const verstuurd = await stuurMail(
    ALERT_EMAIL,
    vast.length === 1 ? "Health Check-aanvraag komt niet in 4Relations aan" : `${vast.length} Health Check-aanvragen komen niet in 4Relations aan`,
    html
  );
  if (!verstuurd) return;
  for (const entry of vast) {
    fs.appendFileSync(
      DATA_FILE,
      JSON.stringify({ id: crypto.randomUUID(), at: new Date().toISOString(), kind: "crm_alert", lead_id: entry.id }) + "\n"
    );
  }
  console.warn(`4Relations: ${vast.length} vastzittende aanvraag${vast.length === 1 ? "" : "en"} gemeld aan ${adressen(ALERT_EMAIL).join(", ")}`);
}

if (CRM_URL) {
  // Kort na het opstarten (een deploy kan net in een storing gevallen zijn) en
  // daarna op de klok. unref: dit mag het afsluiten nooit tegenhouden.
  const ronde = async () => {
    await verstuurWachtenden();
    await meldVastzitters();
  };
  setTimeout(ronde, 60 * 1000).unref?.();
  setInterval(ronde, CRM_RETRY_MS).unref?.();
}

// ---------- MMG-pitchpagina's (Basic Auth) ----------

const MMG_PASSWORD = process.env.MMG_PASSWORD || "MMGTubes01!";

app.use("/mmg", (req, res, next) => {
  if (authBlocked(req, res)) return;
  if (sameSecret(basicPassword(req), MMG_PASSWORD)) return next();
  authFailed(req);
  res.set("WWW-Authenticate", 'Basic realm="Tubes for Motion Media Group"');
  res.status(401).send("Password required.");
});

// ---------- Freeway-deck /freeway/ (wachtwoordpagina) ----------
//
// Presentatie voor een gesprek met Freeway Entertainment (src/freeway.njk).
// Stond eerst op /partnership/; die oude link stuurt door naar /freeway/.
// Wachtwoord = env FREEWAY_PASSWORD (of het oude PARTNERSHIP_PASSWORD), met een
// fallback in de code zoals bij /mmg/. De repo is publiek, dus die fallback is op
// GitHub te lezen; voor deze pagina vond Joachim dat goed genoeg (16-10-2026).
// Geen Basic Auth-venster meer (dat vraagt ook om een gebruikersnaam, wat verwarde):
// een eigen pagina met alleen een wachtwoordveld zet een cookie met een HMAC van het
// wachtwoord, 30 dagen geldig. Basic Auth met lege gebruikersnaam werkt nog voor curl.

const FREEWAY_PASSWORD =
  process.env.FREEWAY_PASSWORD || process.env.PARTNERSHIP_PASSWORD || "FreewayTubes26!";
const FREEWAY_COOKIE = "tubes_freeway";
const freewayToken = () => crypto.createHmac("sha256", FREEWAY_PASSWORD).update("freeway").digest("base64url");

const freewayLoginPage = (error) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><title>Tubes for Freeway</title>
<link rel="icon" href="/assets/images/t-logo-small.png">
<style>
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; background: #F6F7F9; color: #1A1A1A; font-family: Mulish, Arial, sans-serif; }
  form { width: 100%; max-width: 360px; margin: 16px; padding: 36px 32px; background: #FFFFFF; border: 1px solid #E3E5E9; border-radius: 16px; box-shadow: 0 10px 24px -8px rgba(26, 26, 26, .14); }
  img { height: 40px; margin-bottom: 24px; }
  h1 { margin: 0 0 6px; font-size: 22px; }
  p { margin: 0 0 22px; font-size: 15px; color: #5C5750; }
  label { display: block; margin-bottom: 6px; font-size: 14px; font-weight: 700; }
  input { box-sizing: border-box; width: 100%; padding: 12px 14px; font: inherit; font-size: 16px; border: 1px solid #D5D8DD; border-radius: 10px; }
  input:focus { outline: 3px solid #BFE9E1; border-color: #0E9C88; }
  button { width: 100%; margin-top: 16px; padding: 12px; font: inherit; font-size: 16px; font-weight: 700; color: #FFFFFF; background: #0E9C88; border: 0; border-radius: 10px; cursor: pointer; }
  .error { margin: 10px 0 0; font-size: 14px; color: #B91C1C; }
</style></head>
<body><form method="post" action="/freeway/login">
  <img src="/assets/images/logo-tubes.png" alt="Tubes">
  <h1>Tubes for Freeway</h1>
  <p>Enter the password to view the presentation.</p>
  <label for="password">Password</label>
  <input id="password" name="password" type="password" autocomplete="current-password" autofocus required>
  ${error ? '<p class="error">That password is not correct.</p>' : ""}
  <button type="submit">View presentation</button>
</form></body></html>`;

app.use("/partnership", (req, res) => res.redirect(302, "/freeway/"));

app.use("/freeway", (req, res, next) => {
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method === "POST" && req.path === "/login") {
    if (authBlocked(req, res)) return;
    if (!sameSecret(req.body?.password, FREEWAY_PASSWORD)) {
      authFailed(req);
      return res.status(401).type("html").send(freewayLoginPage(true));
    }
    res.cookie(FREEWAY_COOKIE, freewayToken(), {
      httpOnly: true, secure: req.secure || req.headers["x-forwarded-proto"] === "https",
      sameSite: "lax", path: "/freeway", maxAge: 30 * 24 * 60 * 60 * 1000,
    });
    return res.redirect(303, "/freeway/");
  }
  for (const part of String(req.headers.cookie || "").split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === FREEWAY_COOKIE && sameSecret(rest.join("="), freewayToken())) return next();
  }
  if (req.headers.authorization) {
    if (authBlocked(req, res)) return;
    if (sameSecret(basicPassword(req), FREEWAY_PASSWORD)) return next();
    authFailed(req);
  }
  res.status(401).type("html").send(freewayLoginPage(false));
});

// ---------- Oprichtingsdocumenten Appsolutions (Basic Auth) ----------
//
// /oprichting/ toont de PDF's uit <volume>/oprichting; /oprichting/<naam>.pdf
// opent er één. De bestanden staan bewust NIET in de repo (die is publiek),
// alleen op de volume. Wachtwoord = env OPRICHTING_PASSWORD (gebruikersnaam
// leeg); zonder die variabele geeft alles een 503. Eén document vervangen
// zonder deploy: curl -u ":<wachtwoord>" -T "<naam>.pdf"
// "https://www.tubes.media/oprichting/<naam>.pdf" (PUT overschrijft, DELETE
// verwijdert). /oprichting/alles.zip geeft alle PDF's in één zip.

const OPRICHTING_DIR = path.join(DATA_DIR, "oprichting");
const OPRICHTING_NAME = /^[\w ().,'&-]+\.pdf$/;

app.use("/oprichting", (req, res, next) => {
  const wanted = process.env.OPRICHTING_PASSWORD;
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.setHeader("Cache-Control", "private, no-store");
  if (!wanted) return res.status(503).send("Stel eerst OPRICHTING_PASSWORD in op Railway.");
  if (authBlocked(req, res)) return;
  if (sameSecret(basicPassword(req), wanted)) return next();
  authFailed(req);
  res.set("WWW-Authenticate", 'Basic realm="Appsolutions BV oprichting"');
  res.status(401).send("Password required.");
});

app.get("/oprichting", (req, res) => {
  if (!req.originalUrl.split("?")[0].endsWith("/")) return res.redirect(301, "/oprichting/");
  fs.mkdirSync(OPRICHTING_DIR, { recursive: true });
  const files = fs.readdirSync(OPRICHTING_DIR).filter((f) => OPRICHTING_NAME.test(f)).sort();
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const rows = files.map((f) => {
    const st = fs.statSync(path.join(OPRICHTING_DIR, f));
    const date = st.mtime.toISOString().slice(0, 10);
    const href = encodeURIComponent(f);
    return `<li><a href="${href}" target="_blank" rel="noopener">${esc(f.replace(/\.pdf$/, ""))}</a><span>${date}<button type="button" data-print="${href}">Print</button></span></li>`;
  }).join("");
  res.type("html").send(`<!doctype html><html lang="nl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>Appsolutions BV · Oprichtingsdocumenten</title>
<style>body{font-family:Mulish,system-ui,sans-serif;color:#1A1A1A;background:#F6F7F9;margin:0;padding:48px 20px}
main{max-width:720px;margin:0 auto;background:#fff;border-radius:16px;padding:32px 36px;box-shadow:0 1px 3px rgba(0,0,0,.1)}
.band{height:6px;border-radius:3px;background:linear-gradient(90deg,#D6A339,#7E7A6A 50%,#15284B);margin-bottom:24px}
h1{color:#15284B;font-size:26px;margin:0 0 6px}p{color:#5C5750;margin:0 0 24px}
ul{list-style:none;padding:0;margin:0}li{display:flex;justify-content:space-between;gap:16px;padding:11px 0;border-bottom:1px solid #E3E5E9}
a{color:#0E8C77;text-decoration:none;font-weight:600}a:hover{text-decoration:underline}span{color:#8B8E94;font-size:14px;white-space:nowrap;display:flex;align-items:center;gap:12px}
button{font:inherit;font-size:13px;font-weight:700;color:#0E8C77;background:#DBF3EE;border:0;border-radius:8px;padding:5px 12px;cursor:pointer}button:hover{background:#c6ece4}
.zip{display:inline-block;margin:0 0 20px;padding:9px 16px;color:#fff;background:#0E8C77;border-radius:10px}.zip:hover{background:#0b7462;text-decoration:none}</style>
</head><body><main><div class="band"></div><h1>Oprichtingsdocumenten Appsolutions BV</h1>
<p>Vertrouwelijk. Alleen bedoeld voor de oprichters en de notaris.</p>
${files.length ? '<a class="zip" href="alles.zip" download>Alles downloaden (zip)</a>' : ""}
<ul>${rows || "<li>Nog geen documenten.</li>"}</ul></main>
<script>
document.addEventListener("click", (e) => {
  const b = e.target.closest("button[data-print]");
  if (!b) return;
  document.querySelectorAll("iframe.print-frame").forEach((f) => f.remove());
  const f = document.createElement("iframe");
  f.className = "print-frame";
  f.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  f.src = b.dataset.print;
  f.onload = () => setTimeout(() => { try { f.contentWindow.focus(); f.contentWindow.print(); } catch { window.open(b.dataset.print, "_blank"); } }, 300);
  document.body.appendChild(f);
});
</script></body></html>`);
});

// Alle PDF's in één zip. Kleine eigen zip-schrijver (deflate via zlib), zodat er
// geen extra dependency nodig is.
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

function makeZip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, data, mtime } of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const packed = zlib.deflateRawSync(data);
    const crc = crc32(data);
    const time = (mtime.getHours() << 11) | (mtime.getMinutes() << 5) | (mtime.getSeconds() >> 1);
    const date = ((mtime.getFullYear() - 1980) << 9) | ((mtime.getMonth() + 1) << 5) | mtime.getDate();
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8); local.writeUInt16LE(time, 10); local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(20, 4); dir.writeUInt16LE(20, 6); dir.writeUInt16LE(0x0800, 8);
    dir.writeUInt16LE(8, 10); dir.writeUInt16LE(time, 12); dir.writeUInt16LE(date, 14);
    dir.writeUInt32LE(crc, 16); dir.writeUInt32LE(packed.length, 20); dir.writeUInt32LE(data.length, 24);
    dir.writeUInt16LE(nameBuf.length, 28); dir.writeUInt32LE(offset, 42);
    parts.push(local, nameBuf, packed);
    central.push(dir, nameBuf);
    offset += local.length + nameBuf.length + packed.length;
  }
  const dirBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dirBuf.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dirBuf, end]);
}

app.get("/oprichting/alles.zip", (req, res) => {
  fs.mkdirSync(OPRICHTING_DIR, { recursive: true });
  const entries = fs.readdirSync(OPRICHTING_DIR).filter((f) => OPRICHTING_NAME.test(f)).sort().map((f) => {
    const file = path.join(OPRICHTING_DIR, f);
    return { name: f, data: fs.readFileSync(file), mtime: fs.statSync(file).mtime };
  });
  if (!entries.length) return res.status(404).send("Nog geen documenten.");
  res.type("application/zip");
  res.setHeader("Content-Disposition", 'attachment; filename="Oprichtingsdocumenten Appsolutions BV.zip"');
  res.send(makeZip(entries));
});

app.get("/oprichting/:name", (req, res) => {
  const name = req.params.name;
  const file = path.join(OPRICHTING_DIR, name);
  if (!OPRICHTING_NAME.test(name) || !fs.existsSync(file)) return res.status(404).send("Not found.");
  res.type("application/pdf");
  res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(name)}`);
  fs.createReadStream(file).pipe(res);
});

app.put("/oprichting/:name", express.raw({ type: () => true, limit: "30mb" }), (req, res) => {
  const name = req.params.name;
  if (!OPRICHTING_NAME.test(name)) return res.status(400).send("Alleen .pdf-namen met letters, cijfers en spaties.");
  if (!Buffer.isBuffer(req.body) || req.body.subarray(0, 5).toString() !== "%PDF-") return res.status(400).send("Geen PDF.");
  fs.mkdirSync(OPRICHTING_DIR, { recursive: true });
  const tmp = path.join(OPRICHTING_DIR, `.${crypto.randomUUID()}.tmp`);
  fs.writeFileSync(tmp, req.body);
  fs.renameSync(tmp, path.join(OPRICHTING_DIR, name));
  res.send(`Opgeslagen: ${name}\n`);
});

app.delete("/oprichting/:name", (req, res) => {
  const name = req.params.name;
  const file = path.join(OPRICHTING_DIR, name);
  if (!OPRICHTING_NAME.test(name) || !fs.existsSync(file)) return res.status(404).send("Not found.");
  fs.unlinkSync(file);
  res.send(`Verwijderd: ${name}\n`);
});

// ---------- AI-zoeken op de locatiegids ----------
//
// De bezoeker typt een zoekvraag in gewone taal; OpenAI maakt er alleen
// FILTERS van (vaste sleutels: terms/country/type). De locatiedatabase gaat
// NIET naar het model, dus het kan geen locaties verzinnen en er lekt geen
// data. Alle instellingen zijn env-variabelen op Railway (net als de andere
// geheimen; niets op de volume, geen formulier):
//   OPENAI_API_KEY         de sleutel (zonder sleutel: 503, pagina zoekt in tekst)
//   AI_MODEL               uit de whitelist hieronder (standaard het eerste)
//   AI_MONTHLY_LIMIT_EUR   harde maandlimiet (standaard 10)
// Verbruik per maand wordt bijgehouden in ai-usage.json op de volume en is te
// zien op /beheer/ai. Calls altijd server-side, rate-limit per IP.

const AI_USAGE_FILE = path.join(DATA_DIR, "ai-usage.json");
const AI_MODELS = ["gpt-4o-mini", "gpt-4.1-mini", "gpt-4.1-nano"];
// Ruwe bovengrens in euro per miljoen tokens; alleen voor de maandteller,
// dus liever te hoog geschat dan te laag.
const AI_PRICES = {
  "gpt-4o-mini": { in: 1, out: 4 },
  "gpt-4.1-mini": { in: 1, out: 4 },
  "gpt-4.1-nano": { in: 0.5, out: 2 },
};
const AI_KEY = process.env.OPENAI_API_KEY || "";
const AI_MODEL = AI_MODELS.includes(process.env.AI_MODEL) ? process.env.AI_MODEL : AI_MODELS[0];
const AI_LIMIT = (() => { const n = Number(process.env.AI_MONTHLY_LIMIT_EUR); return isFinite(n) && n > 0 ? n : 10; })();
// Alleen om lokaal te testen tegen een eigen endpoint; in productie leeg laten.
const AI_API_URL = process.env.AI_API_URL || "https://api.openai.com/v1/chat/completions";

// Landen en types voor de prompt komen uit de gids-data zelf (kleine lijsten,
// niet de locaties).
let AI_COUNTRIES = [], AI_TYPES = [];
try {
  const gids = JSON.parse(fs.readFileSync(path.join(__dirname, "src/_data/filmlocations.json"), "utf8"));
  AI_COUNTRIES = [...new Set(gids.locations.map((l) => l.country))].sort();
  AI_TYPES = [...new Set(gids.locations.map((l) => l.type))].sort();
} catch (err) {
  console.warn("[ai] filmlocations.json niet leesbaar:", err.message);
}

function readAiUsage() {
  const month = new Date().toISOString().slice(0, 7);
  let u = {};
  try { u = JSON.parse(fs.readFileSync(AI_USAGE_FILE, "utf8")); } catch {}
  if (u.month !== month) u = { month, eur: 0, calls: 0 };
  return u;
}
function addAiUsage(tokIn, tokOut) {
  const u = readAiUsage();
  const p = AI_PRICES[AI_MODEL] || { in: 1, out: 4 };
  u.eur += (tokIn * p.in + tokOut * p.out) / 1e6;
  u.calls += 1;
  try { fs.writeFileSync(AI_USAGE_FILE, JSON.stringify(u)); } catch (err) { console.warn("[ai] teller niet opgeslagen:", err.message); }
}

// Alleen of het AI-zoeken aanstaat (sleutel gezet): de pagina toont de knop
// pas als dit true is, dus zonder sleutel is er geen dode knop te zien.
app.get("/api/location-search/status", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ enabled: Boolean(AI_KEY) });
});

app.post("/api/location-search", async (req, res) => {
  if (rateLimited(req, 10, "ai-search")) return res.status(429).json({ ok: false, fallback: true, reason: "rate" });
  const q = String((req.body || {}).q || "").trim().slice(0, 300);
  if (!q) return res.status(400).json({ ok: false, fallback: true, reason: "empty" });
  if (!AI_KEY) return res.status(503).json({ ok: false, fallback: true, reason: "off" });
  if (readAiUsage().eur >= AI_LIMIT) {
    console.warn("[ai] maandlimiet bereikt, terugval op gewoon zoeken");
    return res.status(503).json({ ok: false, fallback: true, reason: "budget" });
  }
  const system =
    "You turn a location scout's search query into filters for a fixed catalogue of European filming locations and studios. " +
    'Reply ONLY with a JSON object with exactly these keys: "terms" (array of 0-4 short lowercase English keywords likely to appear in a matching entry, translated to English; never invent place names that are not in the query), ' +
    `"country" (exactly one of: ${AI_COUNTRIES.join("; ")}; or null), ` +
    `"type" (exactly one of: ${AI_TYPES.join("; ")}; or null). ` +
    "Ignore constraints the catalogue cannot filter on (price, crew size, dates) instead of guessing.";
  try {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), 9000);
    const r = await fetch(AI_API_URL, {
      method: "POST",
      signal: stop.signal,
      headers: { Authorization: `Bearer ${AI_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: AI_MODEL,
        temperature: 0,
        max_tokens: 150,
        response_format: { type: "json_object" },
        messages: [{ role: "system", content: system }, { role: "user", content: q }],
      }),
    }).finally(() => clearTimeout(timer));
    if (!r.ok) {
      console.error("[ai] OpenAI-fout:", r.status, await r.text().catch(() => ""));
      return res.status(502).json({ ok: false, fallback: true, reason: "error" });
    }
    const body = await r.json();
    addAiUsage(body.usage?.prompt_tokens || 0, body.usage?.completion_tokens || 0);
    let f = {};
    try { f = JSON.parse(body.choices?.[0]?.message?.content || "{}"); } catch {}
    res.json({
      ok: true,
      source: "ai",
      filters: {
        terms: Array.isArray(f.terms) ? f.terms.slice(0, 4).map((t) => String(t).toLowerCase().slice(0, 40)).filter(Boolean) : [],
        country: AI_COUNTRIES.includes(f.country) ? f.country : null,
        type: AI_TYPES.includes(f.type) ? f.type : null,
      },
    });
  } catch (err) {
    console.error("[ai] fout:", err.message);
    res.status(502).json({ ok: false, fallback: true, reason: "error" });
  }
});

// ---------- Beheerpagina ----------

function checkAuth(req, res) {
  const wanted = process.env.ADMIN_PASSWORD;
  if (!wanted) {
    res.status(503).send("Stel eerst de env-variabele ADMIN_PASSWORD in op Railway.");
    return false;
  }
  if (authBlocked(req, res)) return false;
  if (sameSecret(basicPassword(req), wanted)) {
    // Knoppen op /beheer zijn POST-formulieren: alleen vanaf deze site zelf.
    return req.method !== "POST" || sameOriginPost(req, res);
  }
  authFailed(req);
  res.set("WWW-Authenticate", 'Basic realm="Tubes beheer"');
  res.status(401).send("Inloggen vereist.");
  return false;
}

function readSubmissions() {
  if (!fs.existsSync(DATA_FILE)) return [];
  const all = fs
    .readFileSync(DATA_FILE, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      try { return JSON.parse(line); } catch { return null; }
    })
    .filter(Boolean);

  // Uitkomst van het doorzetten naar 4Relations, laatste poging telt.
  const pushes = new Map();
  const pogingen = new Map();
  const gemeld = new Set();
  for (const s of all) {
    if (s.kind === "crm_push" && s.lead_id) {
      pushes.set(s.lead_id, s);
      pogingen.set(s.lead_id, (pogingen.get(s.lead_id) || 0) + 1);
    }
    if (s.kind === "crm_alert" && s.lead_id) gemeld.add(s.lead_id);
  }

  // Van één bezoeker kunnen meerdere regels komen: het e-mailadres dat bij het
  // doorklikken wordt vastgelegd, en daarna de ingevulde vragenlijst. Wie
  // terugloopt en opnieuw verstuurt, levert er nog een. Per persoon houden we
  // de rijkste, meest recente regel over; de rest blijft wel in het bestand.
  const berichten = all.filter((s) => s.kind !== "crm_push" && s.kind !== "crm_alert");
  const groepen = new Map();
  const los = [];

  for (const s of berichten) {
    if (s.kind !== "health_check") {
      los.push(s);
      continue;
    }
    const sleutel = (s.email || s.id).toLowerCase();
    const huidig = groepen.get(sleutel);
    // Een ingevulde vragenlijst wint van een kaal e-mailadres; daarna telt de
    // laatste inzending.
    const beter =
      !huidig ||
      (Boolean(s.answers) && !huidig.answers) ||
      (Boolean(s.answers) === Boolean(huidig.answers) && new Date(s.at) > new Date(huidig.at));
    if (beter) groepen.set(sleutel, s);
  }

  const list = [...los, ...groepen.values()];
  for (const entry of list) {
    const push = pushes.get(entry.id);
    if (push) entry.crm = { ok: push.ok, error: push.error || "", at: push.at, pogingen: pogingen.get(entry.id) || 1 };
    if (gemeld.has(entry.id)) entry.gemeld = true;
  }

  return list.sort((a, b) => new Date(a.at) - new Date(b.at)).reverse();
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const stamp = (at) => new Date(at).toLocaleString("nl-NL", { timeZone: "Europe/Amsterdam" });

// Merkje of deze aanvraag in 4Relations staat. Zonder CRM_URL laten we het
// helemaal weg, anders zou elke aanvraag er als "niet doorgezet" bij staan.
function crmTag(entry) {
  if (!CRM_URL || entry.spam || entry.stage === "email") return "";
  if (entry.crm?.ok) return ' <span class="tag">in 4Relations</span>';
  if (entry.crm) return ` <span class="tag tag-warn" title="${esc(entry.crm.error)}">4Relations mislukt</span>`;
  return ' <span class="tag tag-open">nog niet doorgezet</span>';
}

function spamTag(s) {
  if (!s.spam) return "";
  const reden = SPAM_REDENEN[s.spam_reason] || s.spam_reason;
  return `<span class="tag tag-warn">als spam gemarkeerd${reden ? `: ${esc(reden)}` : ""}</span>`;
}

function contactCard(s) {
  return `<article class="msg">
        <header><strong>${esc(s.first_name)} ${esc(s.last_name)}</strong>
          <span>${stamp(s.at)}</span></header>
        <p class="meta">${s.topic === "per-production" ? '<span class="tag">Per production</span> ' : ""}${s.spam ? spamTag(s) + " " : ""}<a href="mailto:${esc(s.email)}">${esc(s.email)}</a>${s.phone ? " &middot; " + esc(s.phone) : ""}${s.page ? " &middot; via " + esc(s.page) : ""}</p>
        <p class="body">${esc(s.message)}</p>
      </article>`;
}

// Health Check-aanvraag. Stap 1 (alleen een e-mailadres) krijgt een eigen
// label: dat is trechterdata, nog geen complete aanvraag.
function healthCheckCard(s) {
  const partial = s.stage !== "details";
  const label =
    s.stage === "details"
      ? "Health Check-aanvraag"
      : s.stage === "details"
        ? "Vragenlijst ingevuld, geen aanvraag gevonden"
        : "Health Check &middot; alleen e-mail (stap 1)";
  const details = [
    ["Bedrijf", s.company],
    ["Rol", s.role],
  ]
    .filter(([, value]) => value)
    .map(([label, value]) => `<span><strong>${esc(label)}:</strong> ${esc(value)}</span>`)
    .join("<br>");

  const selfView = s.answers
    ? `<p class="body selfview"><strong>Antwoorden:</strong><br>${HC_KEYS.filter((k) => s.answers[k])
        .map((k) => `<span>${esc(HC_LABELS[k])}: <em>${esc(s.answers[k])}</em></span>`)
        .join("<br>")}${s.notes ? `<br><br><strong>Wil besproken hebben:</strong><br>${esc(s.notes)}` : ""}</p>`
    : "";

  return `<article class="msg${partial ? " msg-partial" : ""}">
        <header><strong>${esc(s.name || s.email)}</strong>
          <span>${stamp(s.at)}</span></header>
        <p class="meta">
          <span class="tag${partial ? " tag-open" : ""}">${label}</span>
          <a href="mailto:${esc(s.email)}">${esc(s.email)}</a>${s.free_email ? ' <span class="tag tag-warn">geen zakelijk domein</span>' : ""}${s.spam ? " " + spamTag(s) : ""}${crmTag(s)}
        </p>
        ${details ? `<p class="body">${details}</p>` : ""}
        ${selfView}
      </article>`;
}

// Stand van de koppeling onderaan de lijst, met een knop om te herstellen.
function crmLine(items) {
  if (!CRM_URL) {
    return '<p class="count" style="margin-top:20px">4Relations-koppeling staat uit. Zet <code>CRM_URL</code> (en meestal <code>CRM_TOKEN</code>) op de Railway-service om aanvragen automatisch door te zetten.</p>';
  }
  const open = items.filter(
    (s) => s.kind === "health_check" && s.stage !== "email" && !s.spam && !s.crm?.ok
  ).length;
  if (!open) return '<p class="count" style="margin-top:20px">Alle aanvragen staan in 4Relations.</p>';
  return `<form method="POST" action="/beheer/crm-retry" style="margin-top:20px">
    <p class="count">${open} aanvra${open === 1 ? "ag" : "gen"} nog niet in 4Relations. De server probeert het elke tien minuten vanzelf opnieuw.
    <button type="submit" style="font:inherit;color:#0E8C77;background:none;border:0;padding:0;cursor:pointer;text-decoration:underline">opnieuw proberen</button></p>
  </form>`;
}

app.get("/beheer", (req, res) => {
  if (!checkAuth(req, res)) return;
  const all = readSubmissions();
  const showSpam = req.query.spam === "1";
  const spamCount = all.filter((s) => s.spam).length;
  const items = showSpam ? all : all.filter((s) => !s.spam);
  const healthChecks = items.filter((s) => s.kind === "health_check" && s.answers).length;
  const rows = items
    .map((s) => (s.kind === "health_check" ? healthCheckCard(s) : contactCard(s)))
    .join("\n");
  res.send(`<!doctype html>
<html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Berichten — Tubes beheer</title>
<style>
  body{font-family:"Mulish",system-ui,sans-serif;background:#F6F7F9;color:#5C5750;margin:0;padding:40px 20px}
  .wrap{max-width:760px;margin:0 auto}
  h1{color:#1A1A1A;font-size:1.6rem}
  .count{color:#8B8E94;margin-bottom:24px}
  .msg{background:#fff;border:1px solid #E3E5E9;border-radius:16px;padding:22px 24px;margin-bottom:14px;box-shadow:0 1px 3px rgba(0,0,0,.06)}
  .msg header{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap}
  .msg header strong{color:#1A1A1A}
  .msg header span{color:#8B8E94;font-size:.85rem}
  .meta{font-size:.9rem;margin:.4em 0}
  .meta a{color:#0E8C77}
  .body{white-space:pre-wrap;margin:.6em 0 0;color:#1A1A1A}
  .empty{background:#fff;border:1px dashed #E3E5E9;border-radius:16px;padding:40px;text-align:center;color:#8B8E94}
  .msg-partial{border-style:dashed;background:#FCFCFD}
  .tag{display:inline-block;font-size:.78rem;font-weight:700;padding:3px 9px;border-radius:8px;background:#DBF3EE;color:#0E8C77;margin-right:8px}
  .tag-open{background:#FBF0CE;color:#977414}
  .tag-warn{background:#F6E7E9;color:#C23B4B;margin:0 0 0 6px}
  .body span strong{color:#5C5750;font-weight:600}
  .selfview{margin-top:10px;padding-top:10px;border-top:1px dashed #E3E5E9;font-size:.92rem}
  .selfview em{font-style:normal;font-weight:700;color:#5C5750}
</style></head><body><div class="wrap">
<h1>Berichten</h1>
<p class="count">${items.length} bericht${items.length === 1 ? "" : "en"}${healthChecks ? `, waarvan ${healthChecks} Health Check-aanvra${healthChecks === 1 ? "ag" : "gen"}` : ""} &middot; <a href="/beheer/export.csv" style="color:#0E8C77">download als CSV</a> &middot; <a href="/beheer/ai" style="color:#0E8C77">AI-zoeken</a> &middot; <a href="/beheer/academy" style="color:#0E8C77">Academy-codes</a></p>
${rows || '<div class="empty">Nog geen berichten. Zodra iemand het formulier verstuurt, verschijnt het hier.</div>'}
${dailyTubesLine()}
${toolAccountsBlock()}
${crmLine(items)}
${spamCount ? `<p class="count" style="margin-top:20px">${spamCount} bericht${spamCount === 1 ? "" : "en"} als spam gemarkeerd &middot; <a href="/beheer?spam=${showSpam ? "0" : "1"}" style="color:#0E8C77">${showSpam ? "verbergen" : "toch tonen"}</a></p>` : ""}
</div></body></html>`);
});

// Alles wat nog niet (goed) is doorgezet alsnog naar 4Relations sturen.
app.post("/beheer/crm-retry", async (req, res) => {
  if (!checkAuth(req, res)) return;
  if (!CRM_URL) return res.status(503).send("Stel eerst CRM_URL in op Railway.");

  await verstuurWachtenden({ alles: true });
  res.redirect("/beheer");
});

app.get("/beheer/export.csv", (req, res) => {
  if (!checkAuth(req, res)) return;
  const items = readSubmissions();
  // Een waarde die begint met = + - @ (of tab/CR) maakt Excel tot formule; een
  // bezoeker kan zo via het formulier een formule in de export zetten. Een
  // apostrof ervoor houdt het tekst.
  const q = (s) => {
    let v = String(s ?? "");
    if (/^[=+\-@\t\r]/.test(v)) v = "'" + v;
    return '"' + v.replace(/"/g, '""') + '"';
  };
  const csv = ["datum,soort,naam,email,telefoon,bedrijf,rol,antwoorden,bericht,pagina"]
    .concat(
      items.map((s) => {
        const isHc = s.kind === "health_check";
        const soort = isHc ? (s.answers ? "health check" : "health check (alleen e-mail)") : "contact";
        const naam = isHc ? s.name || "" : `${s.first_name || ""} ${s.last_name || ""}`.trim();
        const zelfbeeld = s.answers
          ? HC_KEYS.filter((k) => s.answers[k])
              .map((k) => `${HC_LABELS[k]}: ${s.answers[k]}`)
              .join("; ")
          : "";
        return [
          s.at, soort, naam, s.email, s.phone || "",
          s.company || "", s.role || "",
          zelfbeeld, s.notes || s.message || "", s.page || "",
        ].map(q).join(",");
      })
    )
    .join("\r\n");
  res.set("Content-Type", "text/csv; charset=utf-8");
  res.set("Content-Disposition", "attachment; filename=tubes-berichten.csv");
  res.send("﻿" + csv);
});

// ---------- Status AI-zoeken (/beheer/ai, alleen lezen) ----------

app.get("/beheer/ai", (req, res) => {
  if (!checkAuth(req, res)) return;
  const usage = readAiUsage();
  const test = req.query.test;
  res.send(`<!doctype html>
<html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>AI-zoeken — Tubes beheer</title>
<style>
  body{font-family:"Mulish",system-ui,sans-serif;background:#F6F7F9;color:#5C5750;margin:0;padding:40px 20px}
  .wrap{max-width:640px;margin:0 auto}
  h1{color:#1A1A1A;font-size:1.6rem}
  .card{background:#fff;border:1px solid #E3E5E9;border-radius:16px;padding:24px;margin-bottom:16px;box-shadow:0 1px 3px rgba(0,0,0,.06)}
  .card p{margin:.4em 0}
  button{font:inherit;font-weight:700;background:#fff;color:#0E8C77;border:1px solid #E3E5E9;border-radius:10px;padding:10px 18px;cursor:pointer;margin-top:12px}
  .hint{font-size:.85rem;color:#8B8E94}
  .ok{color:#1F8A4C;font-weight:700}.fout{color:#C23B4B;font-weight:700}
  a{color:#0E8C77}
  code{background:#F6F7F9;padding:2px 6px;border-radius:6px}
</style></head><body><div class="wrap">
<h1>AI-zoeken op de locatiegids</h1>
<p><a href="/beheer">&larr; terug naar de berichten</a></p>
${test === "ok" ? '<p class="ok">Sleutel getest: OpenAI antwoordt.</p>' : ""}
${test === "fail" ? '<p class="fout">Test mislukt: geen of ongeldige sleutel, of OpenAI niet bereikbaar (zie serverlog).</p>' : ""}
<div class="card">
  <p>Sleutel: <strong>${AI_KEY ? `ingesteld (eindigt op &hellip;${AI_KEY.slice(-4)})` : "niet ingesteld, AI-zoeken staat uit"}</strong></p>
  <p>Model: <strong>${AI_MODEL}</strong> &middot; maandlimiet: <strong>&euro; ${AI_LIMIT.toFixed(2)}</strong></p>
  <p>Deze maand (${usage.month}): <strong>&euro; ${usage.eur.toFixed(2)}</strong> gebruikt in ${usage.calls} zoekopdracht${usage.calls === 1 ? "" : "en"}</p>
  <p class="hint">Ruwe bovengrens op basis van tokengebruik. Boven de limiet valt de pagina automatisch terug op gewoon zoeken tot de volgende maand.</p>
  <form method="POST" action="/beheer/ai/test"><button type="submit">Sleutel testen</button></form>
</div>
<p class="hint">Instellen gebeurt met variabelen op de Railway-service (niet hier): <code>OPENAI_API_KEY</code>, optioneel <code>AI_MODEL</code> (${AI_MODELS.join(", ")}) en <code>AI_MONTHLY_LIMIT_EUR</code>. De zoekvraag van de bezoeker gaat naar OpenAI om er filters van te maken; de locatiedatabase zelf gaat nooit mee. Zonder sleutel werkt de pagina gewoon, met tekstzoeken.</p>
</div></body></html>`);
});

app.post("/beheer/ai/test", async (req, res) => {
  if (!checkAuth(req, res)) return;
  if (!AI_KEY) return res.redirect("/beheer/ai?test=fail");
  try {
    const r = await fetch("https://api.openai.com/v1/models", { headers: { Authorization: `Bearer ${AI_KEY}` } });
    res.redirect("/beheer/ai?test=" + (r.ok ? "ok" : "fail"));
  } catch {
    res.redirect("/beheer/ai?test=fail");
  }
});

// ---------- Statische site ----------

// Alleen www.tubes.media hoort in de zoekresultaten. Het testadres
// tubes.appconnected.nl serveert exact dezelfde pagina's; zonder deze header
// biedt de site zich daar aan als tweede, concurrerende kopie. De canonical in
// de HTML wijst wel naar www, maar dat is voor Google een hint en geen regel.
//
// Let op: robots.txt blijft hier bewust alles toestaan. Een crawler moet de
// pagina kunnen ophalen om deze header te zien; zou robots.txt hem tegenhouden,
// dan zag hij de noindex nooit.
app.use((req, res, next) => {
  const host = String(req.headers.host || "").split(":")[0].toLowerCase();
  if (host !== CANONICAL_HOST) {
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
  }
  next();
});

// ---------- The Daily Tubes: abonneren per e-mail ----------
//
// Inschrijven op /news/ en onder elk artikel (partials/daily-subscribe.njk).
// Dubbele opt-in: eerst een bevestigingsmail, pas na de klik op die link staat
// iemand op de lijst. Elke ochtend vanaf DAILY_HOUR (Amsterdamse tijd) gaat er
// een mail uit met de artikelen die sinds de vorige mail op /news/ zijn
// gekomen; zijn er geen nieuwe, dan gaat er niets uit. De artikelen komen uit
// _site/news/digest.json (src/news-digest.njk), dus een nieuw artikel zit in de
// eerstvolgende mail zodra het gedeployd is.
//
// Opslag op de volume: daily-subscribers.json (e-mail → status, token, data)
// en daily-state.json (welke artikelen al gemaild zijn, laatste verzenddag).
// Bij de eerste start gelden alle bestaande artikelen als verstuurd, zodat een
// nieuwe abonnee niet de hele achterstand krijgt. Afmelden kan met de link in
// elke mail en met de afmeldknop van het mailprogramma (List-Unsubscribe).

const DAILY_SUBS_FILE = path.join(DATA_DIR, "daily-subscribers.json");
const DAILY_STATE_FILE = path.join(DATA_DIR, "daily-state.json");
const DAILY_DIGEST = path.join(__dirname, "_site", "news", "digest.json");
const DAILY_HOUR = Number(process.env.DAILY_HOUR || 9);
const SITE_URL = (process.env.SITE_URL || `https://${CANONICAL_HOST}`).replace(/\/$/, "");
const DAILY_FROM = process.env.DAILY_FROM || MAIL_FROM.replace(/^[^<]*</, "The Daily Tubes <");

const readDailySubs = () => readJsonFile(DAILY_SUBS_FILE, {});
const readDailyDigest = () => readJsonFile(DAILY_DIGEST, { items: [] }).items || [];
const nieuwToken = () => crypto.randomBytes(24).toString("base64url");
const amsterdamDag = (d = new Date()) => d.toLocaleDateString("sv-SE", { timeZone: "Europe/Amsterdam" });
const amsterdamUur = (d = new Date()) => Number(d.toLocaleString("en-GB", { timeZone: "Europe/Amsterdam", hour: "2-digit", hour12: false }));
const vindAbonnee = (subs, token) => Object.entries(subs).find(([, a]) => token && a.token === token);

function dailyMailOpmaak(inhoud, afmeldUrl) {
  return `<!doctype html><html><body style="margin:0;background:#F6F7F9;font-family:Mulish,Helvetica,Arial,sans-serif;color:#1A1A1A">
<div style="max-width:600px;margin:0 auto;padding:28px 20px">
<p style="font-size:22px;font-weight:800;margin:0 0 4px">The Daily <span style="color:#0E9C88">Tubes</span></p>
<p style="font-size:13px;color:#8B8E94;margin:0 0 24px">Film and television news for production teams</p>
${inhoud}
<p style="font-size:12px;color:#8B8E94;margin:28px 0 0;line-height:1.5">You receive this because you subscribed at <a href="${SITE_URL}/news/" style="color:#8B8E94">tubes.media/news</a>.${afmeldUrl ? ` <a href="${afmeldUrl}" style="color:#8B8E94">Unsubscribe</a>.` : ""}<br>Tubes, Appsolutions, Daalwijkdreef 47, 1103 AD Amsterdam, the Netherlands</p>
</div></body></html>`;
}

async function stuurDailyMail(naar, onderwerp, html, afmeldUrl) {
  const extra = { from: DAILY_FROM };
  if (afmeldUrl) {
    extra.headers = { "List-Unsubscribe": `<${afmeldUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
  }
  return stuurMail(naar, onderwerp, html, "contact@tubes.media", "", extra);
}

// Bots vullen hier adressen van echte mensen in (dezelfde adressen komen
// tegelijk als spam binnen via het contactformulier), vaak twee keer kort na
// elkaar en vaak als Gmail-adres met puntjes ertussen. Elke bevestigingsmail
// daarnaar is ongevraagde mail vanaf appsolutions.nl, en dat domein deelt
// 4Relations. Daarom: de bevestiging gaat pas na twee minuten weg en alleen als
// het adres in die tijd niet als spam is gemeld, hoogstens één per adres per
// dag, en hoogstens DAILY_CONFIRM_MAX per dag in totaal. De bezoeker krijgt
// altijd hetzelfde antwoord.
const DAILY_CONFIRM_DELAY = 2 * 60 * 1000;
const DAILY_CONFIRM_MAX = Number(process.env.DAILY_CONFIRM_MAX || 25);
const dailyBevestigdPerDag = new Map();
const maskeer = (email) => email.replace(/^(.)[^@]*@/, "$1***@");
// Strenger dan EMAIL_RE: Resend weigert ook ".." en een punt aan begin of eind.
const geldigAdres = (email) => EMAIL_RE.test(email) && email.length <= 200 && !/\.\.|^\.|\.@|@\./.test(email);
function verdachtAdres(email) {
  const [lokaal, domein] = email.split("@");
  if (/^(gmail|googlemail)\.com$/.test(domein) && (lokaal.match(/\./g) || []).length >= 3) return "gmail met veel puntjes";
  const week = Date.now() - 7 * 864e5;
  const spam = readSubmissions().some((s) => s.spam && String(s.email || "").trim().toLowerCase() === email && Date.parse(s.at) > week);
  return spam ? "zelfde adres als spam in het contactformulier" : "";
}

app.post("/api/daily/subscribe", async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  if (rateLimited(req, 5, "daily")) return res.status(429).json({ ok: false, error: "rate" });
  // Honeypot: een bot vult dit verborgen veld in. Wij doen alsof het lukte.
  if (req.body.company_website) {
    console.log(`[daily] inschrijving genegeerd (verborgen veld ingevuld): ${maskeer(email)}`);
    return res.json({ ok: true });
  }
  const leeftijd = tokenLeeftijd(req.body.form_token);
  if (leeftijd === null || leeftijd > TOKEN_MAX_AGE) return res.status(400).json({ ok: false, error: "token" });
  if (leeftijd < TOKEN_MIN_AGE) {
    console.log(`[daily] inschrijving genegeerd (binnen 3 seconden): ${maskeer(email)}`);
    return res.json({ ok: true });
  }
  if (!geldigAdres(email)) return res.status(400).json({ ok: false, error: "email" });

  const subs = readDailySubs();
  const bestaand = subs[email];
  // Zelfde antwoord voor bestaand en nieuw: verklapt niet wie er al op staat.
  if (bestaand?.status === "active") return res.json({ ok: true });
  // Al een bevestiging gestuurd (of ingepland) in de afgelopen 24 uur: niet nog een.
  if (bestaand?.confirmSentAt && Date.now() - Date.parse(bestaand.confirmSentAt) < 864e5) {
    console.log(`[daily] inschrijving: bevestiging al verstuurd vandaag: ${maskeer(email)}`);
    return res.json({ ok: true });
  }
  const token = bestaand?.token || nieuwToken();
  subs[email] = { status: "pending", token, createdAt: bestaand?.createdAt || new Date().toISOString(), confirmSentAt: new Date().toISOString(), page: String(req.body.page || "").slice(0, 200) };
  writeJsonFile(DAILY_SUBS_FILE, subs);
  res.json({ ok: true });

  setTimeout(() => {
    const reden = verdachtAdres(email);
    if (reden) return console.log(`[daily] geen bevestiging gestuurd (${reden}): ${maskeer(email)}`);
    const dag = amsterdamDag();
    const aantal = dailyBevestigdPerDag.get(dag) || 0;
    if (aantal >= DAILY_CONFIRM_MAX) return console.log(`[daily] geen bevestiging gestuurd (dagplafond ${DAILY_CONFIRM_MAX} bereikt): ${maskeer(email)}`);
    dailyBevestigdPerDag.clear();
    dailyBevestigdPerDag.set(dag, aantal + 1);
    const link = `${SITE_URL}/api/daily/confirm?t=${token}`;
    const html = dailyMailOpmaak(`<p style="font-size:16px;line-height:1.55">Please confirm that you want to receive The Daily Tubes: the film and television news of the day, in your inbox each morning when there is news.</p>
<p style="margin:24px 0"><a href="${link}" style="display:inline-block;background:#0E9C88;color:#fff;font-weight:700;text-decoration:none;padding:12px 22px;border-radius:10px">Yes, subscribe me</a></p>
<p style="font-size:13px;color:#8B8E94;line-height:1.5">Did not ask for this? Then you can ignore this email. Without the click you will not receive anything.</p>`);
    stuurDailyMail(email, "Confirm your subscription to The Daily Tubes", html)
      .then((ok) => console.log(`[daily] bevestiging ${ok ? "verstuurd" : "mislukt"}: ${maskeer(email)}`))
      .catch(() => {});
  }, Number(process.env.DAILY_CONFIRM_DELAY_MS || DAILY_CONFIRM_DELAY)).unref?.();
});

app.get("/api/daily/confirm", (req, res) => {
  const subs = readDailySubs();
  const hit = vindAbonnee(subs, String(req.query.t || ""));
  if (!hit) return res.redirect(303, "/news/?daily=invalid");
  const [email, abonnee] = hit;
  if (abonnee.status !== "active") {
    subs[email] = { ...abonnee, status: "active", confirmedAt: new Date().toISOString() };
    writeJsonFile(DAILY_SUBS_FILE, subs);
  }
  res.redirect(303, "/news/?daily=subscribed");
});

// GET vanuit de link in de mail, POST vanuit de afmeldknop van het mailprogramma.
function dailyAfmelden(req, res) {
  const subs = readDailySubs();
  const hit = vindAbonnee(subs, String(req.query.t || ""));
  if (hit) {
    delete subs[hit[0]];
    writeJsonFile(DAILY_SUBS_FILE, subs);
  }
  if (req.method === "POST") return res.status(200).send("Unsubscribed");
  res.redirect(303, "/news/?daily=unsubscribed");
}
app.get("/api/daily/unsubscribe", dailyAfmelden);
app.post("/api/daily/unsubscribe", dailyAfmelden);

function dailyItemHtml(item) {
  const url = SITE_URL + item.url;
  return `<div style="background:#fff;border:1px solid #E3E5E9;border-radius:14px;padding:20px 22px;margin:0 0 14px">
${item.photo ? `<a href="${url}"><img src="${esc(item.photo)}" alt="" width="556" style="display:block;width:100%;height:auto;border-radius:10px;margin:0 0 14px"></a>` : ""}
<p style="font-size:12px;font-weight:700;color:#0E8C77;text-transform:uppercase;letter-spacing:.06em;margin:0 0 6px">${esc(item.topic || "")}</p>
<p style="font-size:18px;font-weight:800;line-height:1.3;margin:0 0 8px"><a href="${url}" style="color:#1A1A1A;text-decoration:none">${esc(item.title)}</a></p>
<p style="font-size:15px;line-height:1.55;color:#5C5750;margin:0 0 12px">${esc(item.summary || "")}</p>
<a href="${url}" style="font-size:14px;font-weight:700;color:#0E8C77">Read more &rarr;</a>
</div>`;
}

// Eén ronde: vanaf DAILY_HOUR, één keer per dag, alleen als er nieuwe artikelen zijn.
async function dailyRonde({ forceer = false } = {}) {
  const items = readDailyDigest();
  if (!items.length) return { verstuurd: 0, reden: "geen digest" };
  const state = readJsonFile(DAILY_STATE_FILE, null);
  if (!state) {
    // Eerste start: wat er nu staat geldt als verstuurd.
    writeJsonFile(DAILY_STATE_FILE, { sent: items.map((i) => i.slug), lastDay: amsterdamDag() });
    return { verstuurd: 0, reden: "beginstand vastgelegd" };
  }
  const vandaag = amsterdamDag();
  if (!forceer && (state.lastDay === vandaag || amsterdamUur() < DAILY_HOUR)) return { verstuurd: 0, reden: "niet nu" };
  const nieuw = items.filter((i) => !state.sent.includes(i.slug));
  state.lastDay = vandaag;
  if (!nieuw.length) {
    writeJsonFile(DAILY_STATE_FILE, state);
    return { verstuurd: 0, reden: "niets nieuws" };
  }
  const abonnees = Object.entries(readDailySubs()).filter(([, a]) => a.status === "active");
  const onderwerp = `The Daily Tubes: ${nieuw[0].title}${nieuw.length > 1 ? ` (and ${nieuw.length - 1} more)` : ""}`;
  const inhoud = nieuw.map(dailyItemHtml).join("\n");
  let verstuurd = 0;
  for (const [email, a] of abonnees) {
    const afmeldUrl = `${SITE_URL}/api/daily/unsubscribe?t=${a.token}`;
    if (await stuurDailyMail(email, onderwerp, dailyMailOpmaak(inhoud, afmeldUrl), afmeldUrl)) verstuurd++;
    // Resend staat standaard twee verzoeken per seconde toe.
    await new Promise((klaar) => setTimeout(klaar, 600));
  }
  // Ook zonder sleutel of abonnees als verstuurd markeren, anders komt een
  // week achterstand in één keer zodra de eerste abonnee bevestigt.
  state.sent = [...new Set([...state.sent, ...nieuw.map((i) => i.slug)])];
  state.lastRun = { at: new Date().toISOString(), artikelen: nieuw.length, abonnees: abonnees.length, verstuurd };
  writeJsonFile(DAILY_STATE_FILE, state);
  console.log(`[daily] ${nieuw.length} artikel(en) naar ${verstuurd}/${abonnees.length} abonnee(s)`);
  return { verstuurd, artikelen: nieuw.length, abonnees: abonnees.length };
}
setTimeout(() => dailyRonde().catch((err) => console.error("[daily]", err.message)), 30 * 1000).unref?.();
setInterval(() => dailyRonde().catch((err) => console.error("[daily]", err.message)), 10 * 60 * 1000).unref?.();

function dailyTubesLine() {
  const subs = Object.values(readDailySubs());
  const actief = subs.filter((a) => a.status === "active").length;
  const wacht = subs.length - actief;
  const state = readJsonFile(DAILY_STATE_FILE, {});
  const laatste = state.lastRun ? `; laatste mail ${stamp(state.lastRun.at)} (${state.lastRun.artikelen} artikel${state.lastRun.artikelen === 1 ? "" : "en"}, ${state.lastRun.verstuurd} verstuurd)` : "";
  // Knop om de mail meteen te sturen in plaats van op het vaste uur; gaat alleen
  // over artikelen die nog niet gemaild zijn, dus de volgende ochtendmail dubbelt niet.
  const open = state.sent ? readDailyDigest().filter((i) => !state.sent.includes(i.slug)).length : 0;
  const knop = open && actief
    ? ` &middot; ${open} artikel${open === 1 ? "" : "en"} nog niet gemaild <button type="submit" style="font:inherit;color:#0E8C77;background:none;border:0;padding:0;cursor:pointer;text-decoration:underline">nu versturen</button>`
    : "";
  return `<form method="POST" action="/beheer/daily-send" style="margin-top:20px"><p class="count">The Daily Tubes: ${actief} abonnee${actief === 1 ? "" : "s"}${wacht ? `, ${wacht} wacht${wacht === 1 ? "" : "en"} op bevestiging` : ""}${laatste}${knop}</p></form>`;
}

app.post("/beheer/daily-send", async (req, res) => {
  if (!checkAuth(req, res)) return;
  await dailyRonde({ forceer: true });
  res.redirect(303, "/beheer");
});

const SITE = path.join(__dirname, "_site");

// ---------- Tubes Academy (/academy/, /api/academy/*) ----------
//
// Aanmelden met e-mail + code, goedkeuring in Studoo Beheer (Bearer
// ACADEMY_ADMIN_TOKEN), downloads van Studoo en de trainingen. Alle logica en
// opslag (academy/ op de volume) staat in lib/academy.js; zie CLAUDE.md.
const academy = createAcademy({
  dataDir: DATA_DIR,
  secret: FORM_SECRET,
  sendMail: stuurMail,
  siteUrl: SITE_URL,
  pageFile: path.join(SITE, "academy", "index.html"),
});
app.use(academy);

// ---------- Toegangscodes voor de Academy (/beheer/academy) ----------
//
// Een code die je zelf uitdeelt: wie hem op /academy/ invult ziet de video's,
// zonder e-mail. De code staat alleen hier, direct na het maken; bewaard wordt
// alleen een hash. Kwijt = intrekken en een nieuwe maken.
function academyCodesPage(res, { made = null, fout = "" } = {}) {
  const codes = academy.accessCodes.list();
  const datum = (iso) => (iso ? new Date(iso).toLocaleDateString("nl-NL", { day: "numeric", month: "short", year: "numeric", timeZone: "Europe/Amsterdam" }) : "");
  const stand = (c) => (c.revokedAt ? "ingetrokken" : c.active ? "actief" : "verlopen");
  res.set("Cache-Control", "no-store").send(`<!doctype html>
<html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Academy-codes — Tubes beheer</title>
<style>
  body{font-family:"Mulish",system-ui,sans-serif;background:#F6F7F9;color:#5C5750;margin:0;padding:40px 20px}
  .wrap{max-width:760px;margin:0 auto}
  h1{color:#1A1A1A;font-size:1.6rem}
  .card{background:#fff;border:1px solid #E3E5E9;border-radius:16px;padding:24px;margin-bottom:16px;box-shadow:0 1px 3px rgba(0,0,0,.06)}
  label{display:block;font-weight:700;color:#1A1A1A;margin:10px 0 4px}
  input{font:inherit;border:1px solid #E3E5E9;border-radius:10px;padding:9px 12px;width:100%;box-sizing:border-box}
  button{font:inherit;font-weight:700;background:#fff;color:#0E8C77;border:1px solid #E3E5E9;border-radius:10px;padding:9px 16px;cursor:pointer}
  .primary{background:#0E8C77;color:#fff;border-color:#0E8C77;margin-top:14px}
  .hint{font-size:.85rem;color:#8B8E94}
  .code{font-family:ui-monospace,Menlo,monospace;font-size:1.5rem;font-weight:700;color:#1A1A1A;letter-spacing:2px;user-select:all}
  .nieuw{border-color:#0E8C77}
  .fout{color:#C23B4B;font-weight:700}
  table{width:100%;border-collapse:collapse;font-size:.92rem}
  th,td{text-align:left;padding:8px 6px;border-bottom:1px solid #EEF0F2;vertical-align:middle}
  th{color:#8B8E94;font-weight:700;font-size:.8rem}
  a{color:#0E8C77}
</style></head><body><div class="wrap">
<h1>Toegangscodes voor de Academy</h1>
<p><a href="/beheer">&larr; terug naar de berichten</a></p>
${made ? `<div class="card nieuw"><p>Nieuwe code voor <strong>${esc(made.entry.label)}</strong>:</p><p class="code">${esc(made.code)}</p><p class="hint">Kopieer hem nu: hij wordt hierna niet meer getoond. Invullen op www.tubes.media/academy/ onder "Have an access code?".</p></div>` : ""}
${fout ? `<p class="fout">${esc(fout)}</p>` : ""}
<div class="card">
  <form method="POST" action="/beheer/academy/codes">
    <label for="label">Voor wie</label>
    <input id="label" name="label" maxlength="80" required placeholder="Naam of bedrijf">
    <label for="days">Geldig, in dagen</label>
    <input id="days" name="days" type="number" min="0" max="3650" placeholder="leeg = tot je hem intrekt">
    <button class="primary" type="submit">Code maken</button>
  </form>
  <p class="hint">Met een code ziet iemand de video's op de Academy (nu ${academy.videoCount()} video's), niet Studoo of de trainingen. Eén code kan door meer mensen worden gebruikt; intrekken sluit ze allemaal meteen af.</p>
</div>
<div class="card">
  ${codes.length ? `<table><tr><th>Voor wie</th><th>Gemaakt</th><th>Geldig tot</th><th>Gebruikt</th><th>Stand</th><th></th></tr>
  ${codes.map((c) => `<tr><td>${esc(c.label)}</td><td>${datum(c.createdAt)}</td><td>${c.expires ? datum(c.expires) : "geen einde"}</td><td>${c.uses || 0}&times;${c.lastUsedAt ? ", laatst " + datum(c.lastUsedAt) : ""}</td><td>${stand(c)}</td><td>${c.revokedAt ? "" : `<form method="POST" action="/beheer/academy/codes/revoke"><input type="hidden" name="id" value="${esc(c.id)}"><button type="submit">Intrekken</button></form>`}</td></tr>`).join("")}</table>` : `<p class="hint">Nog geen codes.</p>`}
</div>
</div></body></html>`);
}

app.get("/beheer/academy", (req, res) => {
  if (!checkAuth(req, res)) return;
  academyCodesPage(res);
});

app.post("/beheer/academy/codes", (req, res) => {
  if (!checkAuth(req, res)) return;
  const made = academy.accessCodes.create({ label: req.body?.label, days: req.body?.days });
  if (made.error) return academyCodesPage(res, { fout: made.error === "label" ? "Vul in voor wie de code is." : "Het aantal dagen klopt niet." });
  academyCodesPage(res, { made });
});

app.post("/beheer/academy/codes/revoke", (req, res) => {
  if (!checkAuth(req, res)) return;
  academy.accessCodes.revoke(String(req.body?.id || ""));
  res.redirect("/beheer/academy");
});

// ---------- Gratis tool: Budget Builder, accounts en versies ----------
//
// De Budget Builder (/tools/budget-builder/) werkt zonder account; alles staat
// in de browser. Wie wil opslaan maakt een account met e-mailadres en
// wachtwoord. Per account: één budget, hoogstens TOOL_MAX_VERSIONS versies,
// hoogstens TOOL_MAX_LINES regels per versie.
//
// Opslag op de volume: tool-users.json (e-mail → account, wachtwoord als
// scrypt-hash) en tool-budgets/<accountId>.json (versie-id → budget). Sessie =
// cookie met accountId, vervaldatum en HMAC; de sleutel komt uit
// TOOLS_SESSION_SECRET of wordt eenmalig aangemaakt op de volume, zodat
// sessies een redeploy overleven. De accounts staan op /beheer.

const TOOL_USERS_FILE = path.join(DATA_DIR, "tool-users.json");
const TOOL_BUDGETS_DIR = path.join(DATA_DIR, "tool-budgets");
const TOOL_SECRET_FILE = path.join(DATA_DIR, "tool-session-secret");
const TOOL_MAX_VERSIONS = 10;
const TOOL_MAX_LINES = 2000;
const TOOL_SESSION_DAYS = 30;
const TOOL_COOKIE = "tubes_tools";
// Nieuwe accounts alleen als de tool op de variant "account" staat
// (data-storage in budget-builder.njk). Nu staat hij op "local" en praat de
// pagina niet met de server; open registratie zou dan alleen een manier zijn om
// de volume (waar ook de aanvragen staan) vol te schrijven. Terugschakelen:
// TOOLS_ACCOUNTS=1 op Railway. Bestaande accounts kunnen altijd inloggen.
const TOOL_REGISTRATION = process.env.TOOLS_ACCOUNTS === "1";
// Een echte versie van 2000 regels is zo'n 300 kB; meer is geen budget.
const TOOL_MAX_VERSION_BYTES = 512 * 1024;

function toolSessionSecret() {
  if (process.env.TOOLS_SESSION_SECRET) return process.env.TOOLS_SESSION_SECRET;
  try {
    return fs.readFileSync(TOOL_SECRET_FILE, "utf8").trim();
  } catch {
    const secret = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(TOOL_SECRET_FILE, secret, { mode: 0o600 });
    return secret;
  }
}
const TOOL_SECRET = toolSessionSecret();

function readJsonFile(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}
function writeJsonFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}
const readToolUsers = () => readJsonFile(TOOL_USERS_FILE, {});
const toolBudgetsFile = (userId) => path.join(TOOL_BUDGETS_DIR, `${userId}.json`);
const readToolBudgets = (userId) => readJsonFile(toolBudgetsFile(userId), {});

function hashPassword(password, salt) {
  return crypto.scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 }).toString("hex");
}
function makeToolSession(userId) {
  const payload = `${userId}.${Date.now() + TOOL_SESSION_DAYS * 24 * 60 * 60 * 1000}`;
  const sig = crypto.createHmac("sha256", TOOL_SECRET).update(payload).digest("hex");
  return `${payload}.${sig}`;
}
function verifyToolSession(token) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return null;
  const [userId, expires, sig] = parts;
  const expected = crypto.createHmac("sha256", TOOL_SECRET).update(`${userId}.${expires}`).digest("hex");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  if (Number(expires) < Date.now()) return null;
  return userId;
}
function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    // Een kapotte cookie (losse %) mag geen 500 opleveren.
    try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* overslaan */ }
  }
  return out;
}
function setToolSession(req, res, token) {
  const secure = req.secure || String(req.headers["x-forwarded-proto"] || "").includes("https");
  const maxAge = token ? TOOL_SESSION_DAYS * 24 * 60 * 60 : 0;
  res.setHeader("Set-Cookie", `${TOOL_COOKIE}=${token || ""}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`);
}
function currentToolUser(req) {
  const userId = verifyToolSession(parseCookies(req)[TOOL_COOKIE]);
  if (!userId) return null;
  const users = readToolUsers();
  return Object.values(users).find((u) => u.id === userId) || null;
}
const publicToolUser = (user) => ({ email: user.email, createdAt: user.createdAt });

// Samenvatting van de versies van een account, zonder de regels zelf
function toolVersionSummaries(userId) {
  const budgets = readToolBudgets(userId);
  return Object.values(budgets)
    .map((entry) => ({
      id: entry.id,
      name: entry.name,
      production: entry.production,
      updatedAt: entry.updatedAt,
      lines: entry.lines,
      total: entry.total,
    }))
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

// Hoeveel regels en wat is het totaal? Ook de plek om vreemde inhoud te weren.
function inspectToolBudget(budget) {
  if (!budget || typeof budget !== "object" || !Array.isArray(budget.sections)) return null;
  let lines = 0;
  let total = 0;
  for (const section of budget.sections) {
    if (!section || !Array.isArray(section.lines)) return null;
    for (const line of section.lines) {
      lines++;
      const qty = Number(line.qty) || 0;
      const rate = Number(line.rate) || 0;
      total += Math.round(qty * rate * 100) / 100;
    }
  }
  return { lines, total: Math.round(total * 100) / 100 };
}

app.use("/api/tools", express.json({ limit: "1mb" }));
app.use("/api/tools", (req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

app.post("/api/tools/register", (req, res) => {
  if (!TOOL_REGISTRATION) return res.status(403).json({ ok: false, error: "New accounts are closed. The Budget Builder saves in your browser." });
  if (rateLimited(req, 10, "tool-account")) return res.status(429).json({ ok: false, error: "Too many attempts. Try again in a few minutes." });
  const email = String(req.body?.email || "").trim().toLowerCase().slice(0, 200);
  const password = String(req.body?.password || "");
  if (!EMAIL_RE.test(email)) return res.status(400).json({ ok: false, error: "Enter a valid email address." });
  if (password.length < 8) return res.status(400).json({ ok: false, error: "Use a password of at least 8 characters." });
  if (!req.body?.consent) return res.status(400).json({ ok: false, error: "Please agree to the storage of your budget and email address." });
  const users = readToolUsers();
  if (users[email]) return res.status(409).json({ ok: false, error: "There is already an account with this email address. Log in instead." });
  const salt = crypto.randomBytes(16).toString("hex");
  const user = { id: crypto.randomUUID(), email, salt, hash: hashPassword(password, salt), createdAt: new Date().toISOString() };
  users[email] = user;
  writeJsonFile(TOOL_USERS_FILE, users);
  setToolSession(req, res, makeToolSession(user.id));
  res.json({ ok: true, user: publicToolUser(user), versions: [] });
});

app.post("/api/tools/login", (req, res) => {
  if (rateLimited(req, 10, "tool-account")) return res.status(429).json({ ok: false, error: "Too many attempts. Try again in a few minutes." });
  const email = String(req.body?.email || "").trim().toLowerCase().slice(0, 200);
  const password = String(req.body?.password || "");
  const user = readToolUsers()[email];
  const ok = user && (() => {
    const a = Buffer.from(hashPassword(password, user.salt));
    const b = Buffer.from(user.hash);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  })();
  if (!ok) return res.status(401).json({ ok: false, error: "Email address or password is not right." });
  setToolSession(req, res, makeToolSession(user.id));
  res.json({ ok: true, user: publicToolUser(user), versions: toolVersionSummaries(user.id) });
});

app.post("/api/tools/logout", (req, res) => {
  setToolSession(req, res, "");
  res.json({ ok: true });
});

app.get("/api/tools/me", (req, res) => {
  const user = currentToolUser(req);
  if (!user) return res.json({ ok: true, user: null, versions: [] });
  res.json({ ok: true, user: publicToolUser(user), versions: toolVersionSummaries(user.id), limits: { versions: TOOL_MAX_VERSIONS, lines: TOOL_MAX_LINES } });
});

app.get("/api/tools/versions/:id", (req, res) => {
  const user = currentToolUser(req);
  if (!user) return res.status(401).json({ ok: false, error: "Log in first." });
  const entry = readToolBudgets(user.id)[req.params.id];
  if (!entry) return res.status(404).json({ ok: false, error: "This version no longer exists." });
  res.json({ ok: true, budget: entry.budget, updatedAt: entry.updatedAt });
});

app.put("/api/tools/versions/:id", (req, res) => {
  const user = currentToolUser(req);
  if (!user) return res.status(401).json({ ok: false, error: "Log in first." });
  const id = String(req.params.id);
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(id)) return res.status(400).json({ ok: false, error: "Invalid version id." });
  const budget = req.body?.budget;
  const info = inspectToolBudget(budget);
  if (!info) return res.status(400).json({ ok: false, error: "This does not look like a budget." });
  if (Buffer.byteLength(JSON.stringify(budget)) > TOOL_MAX_VERSION_BYTES) return res.status(413).json({ ok: false, error: "This version is too large to save." });
  if (info.lines > TOOL_MAX_LINES) return res.status(400).json({ ok: false, error: `A version can hold up to ${TOOL_MAX_LINES} lines; this one has ${info.lines}.` });
  const budgets = readToolBudgets(user.id);
  if (!budgets[id] && Object.keys(budgets).length >= TOOL_MAX_VERSIONS) {
    return res.status(409).json({ ok: false, error: `You can keep up to ${TOOL_MAX_VERSIONS} versions. Delete one to save a new one.`, limit: true });
  }
  budget.id = id;
  budgets[id] = {
    id,
    name: String(budget.name || "Untitled").slice(0, 120),
    production: String(budget.production || "").slice(0, 120),
    updatedAt: new Date().toISOString(),
    lines: info.lines,
    total: info.total,
    budget,
  };
  writeJsonFile(toolBudgetsFile(user.id), budgets);
  res.json({ ok: true, versions: toolVersionSummaries(user.id), updatedAt: budgets[id].updatedAt });
});

app.delete("/api/tools/versions/:id", (req, res) => {
  const user = currentToolUser(req);
  if (!user) return res.status(401).json({ ok: false, error: "Log in first." });
  const budgets = readToolBudgets(user.id);
  delete budgets[String(req.params.id)];
  writeJsonFile(toolBudgetsFile(user.id), budgets);
  res.json({ ok: true, versions: toolVersionSummaries(user.id) });
});

// Feedback op de Budget Builder: komt als bericht op /beheer (zelfde JSONL als
// het contactformulier) en gaat per mail door zodra RESEND_API_KEY staat.
const TOOL_FEEDBACK_EMAIL = process.env.TOOL_FEEDBACK_EMAIL || LOCATION_EMAIL;
app.post("/api/tools/feedback", (req, res) => {
  if (rateLimited(req, 5, "tool-feedback")) return res.status(429).json({ ok: false, error: "Too many messages. Try again in a few minutes." });
  const message = String(req.body?.message || "").trim().slice(0, 5000);
  const email = String(req.body?.email || "").trim().toLowerCase().slice(0, 200);
  if (message.length < 3) return res.status(400).json({ ok: false, error: "Write a few words first." });
  if (email && !EMAIL_RE.test(email)) return res.status(400).json({ ok: false, error: "That email address does not look right." });
  const user = currentToolUser(req);
  const entry = {
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    kind: "tool_feedback",
    first_name: "Budget Builder",
    last_name: "feedback",
    email: email || (user ? user.email : "no email given"),
    phone: "",
    message,
    page: String(req.body?.page || "/tools/budget-builder/").slice(0, 200),
    ...(user ? { account: user.email } : {}),
  };
  fs.appendFileSync(DATA_FILE, JSON.stringify(entry) + "\n");
  res.json({ ok: true });
  if (MAIL_KEY) {
    const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;color:#1C2B33;line-height:1.6">
      <p>Feedback op de <strong>Budget Builder</strong> (${escapeToolHtml(entry.page)}), ${escapeToolHtml(stamp(entry.at))}.</p>
      <p>Van: ${escapeToolHtml(entry.email)}${user ? ` (account ${escapeToolHtml(user.email)})` : ""}</p>
      <p style="background:#F6F7F9;padding:12px;border-radius:8px;white-space:pre-line">${escapeToolHtml(message)}</p>
      <p><a href="https://www.tubes.media/beheer">Alle berichten op /beheer</a></p></div>`;
    stuurMail(TOOL_FEEDBACK_EMAIL, `Budget Builder feedback (${entry.email})`, html).catch((err) => console.error("[mail] tool feedback:", err.message));
  }
});

// Voor /beheer: wie heeft een account en hoeveel versies staan er
const escapeToolHtml = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function toolAccountsBlock() {
  const users = Object.values(readToolUsers()).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  if (!users.length) return "";
  const rows = users
    .map((u) => {
      const versions = toolVersionSummaries(u.id);
      const latest = versions[0];
      return `<div class="msg"><header><strong>${escapeToolHtml(u.email)}</strong><span>${new Date(u.createdAt).toLocaleString("nl-NL", { timeZone: "Europe/Amsterdam" })}</span></header>` +
        `<p class="meta">${versions.length} versie${versions.length === 1 ? "" : "s"}${latest ? ` &middot; laatste: ${escapeToolHtml(latest.name || "")}${latest.production ? ` (${escapeToolHtml(latest.production)})` : ""}, ${latest.lines} regels, totaal ${Number(latest.total).toLocaleString("nl-NL")}` : ""}</p></div>`;
    })
    .join("\n");
  return `<h2 style="color:#1A1A1A;font-size:1.25rem;margin-top:40px">Budget Builder-accounts</h2><p class="count">${users.length} account${users.length === 1 ? "" : "s"}, aangemaakt via de gratis Budget Builder</p>${rows}`;
}

// Gratis tools op /tools/* beloven dat er niets de browser verlaat. Die belofte
// wordt hier afgedwongen, niet alleen beloofd: connect-src 'none' blokkeert
// elke fetch/XHR/beacon, form-action 'none' elke formulierpost, en scripts
// komen alleen van de eigen host. Ook een latere vergissing in de JavaScript
// kan dus geen gegevens versturen. Te controleren in de Network-tab van de
// browser: die blijft leeg. Inline stijlen blijven toegestaan (de site
// gebruikt style-attributen); dat verstuurt niets.
const TOOLS_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "media-src 'self'",
  "connect-src 'none'",
  "form-action 'none'",
  "object-src 'none'",
  "frame-ancestors 'self'",
  "base-uri 'self'",
].join("; ");
// De Budget Builder mag wél met de eigen server praten (account en versies),
// maar nog steeds met niemand anders. Dus daar connect-src en form-action 'self'.
const TOOLS_CSP_ACCOUNT = TOOLS_CSP.replace("connect-src 'none'", "connect-src 'self'").replace("form-action 'none'", "form-action 'self'");
app.use("/tools", (req, res, next) => {
  res.setHeader("Content-Security-Policy", req.path.startsWith("/budget-builder") ? TOOLS_CSP_ACCOUNT : TOOLS_CSP);
  next();
});

// Cachebeleid.
//
// De CSS-, JS- en afbeeldingslinks in de HTML dragen een ?v=<hash> die bij
// elke wijziging verandert (zie eleventy.config.js, filters "assets" en
// "imgSrc"). Zo'n URL mag een jaar bewaard blijven: na een deploy is het
// simpelweg een ander adres. Zonder die hash blijft de cache kort, anders
// zou een bezoeker na een deploy oude opmaak of een oude schermafbeelding
// blijven zien. Lettertypes en video's veranderen zelden en krijgen geen
// hash, die cachen we gewoon lang. HTML nooit cachen, zodat tekstwijzigingen
// meteen zichtbaar zijn.
const CACHE_YEAR = 60 * 60 * 24 * 365;
const CACHE_LONG = 60 * 60 * 24 * 30; // 30 dagen
const CACHE_SHORT = 60 * 5; // 5 minuten

app.use(
  express.static(SITE, {
    extensions: ["html"],
    setHeaders(res, filePath) {
      const hashed = Boolean(res.req?.query?.v);
      if (/\.(css|js|png|jpe?g|gif|webp|avif|svg|ico)$/i.test(filePath)) {
        res.setHeader(
          "Cache-Control",
          hashed ? `public, max-age=${CACHE_YEAR}, immutable` : `public, max-age=${CACHE_SHORT}, must-revalidate`
        );
      } else if (/\.(woff2?|mp4)$/i.test(filePath)) {
        res.setHeader("Cache-Control", `public, max-age=${CACHE_LONG}`);
      } else {
        res.setHeader("Cache-Control", "public, max-age=0, must-revalidate");
      }
    },
  })
);

app.use((req, res) => {
  res.status(404).sendFile(path.join(SITE, "404.html"));
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Tubes site + formulierbackend op poort ${PORT}, data in ${DATA_FILE}`);
  // Tel de bewaarde berichten en meld of de mail aanstaat. Zonder
  // ADMIN_PASSWORD geeft /beheer een 503 en is het bestand onleesbaar; dan is
  // deze regel in de opstartlog de enige manier om te zien of er iets ligt.
  try {
    const regels = fs.readFileSync(DATA_FILE, "utf8").split("\n").filter(Boolean).length;
    console.log(`[start] ${regels} bewaarde berichten; mail ${MAIL_KEY ? "aan, naar " + CONTACT_EMAIL : "UIT (geen RESEND_API_KEY)"}; /beheer ${process.env.ADMIN_PASSWORD ? "beschikbaar" : "geeft 503 (geen ADMIN_PASSWORD)"}`);
  } catch {
    console.log(`[start] nog geen berichtenbestand; mail ${MAIL_KEY ? "aan, naar " + CONTACT_EMAIL : "UIT (geen RESEND_API_KEY)"}`);
  }
  console.log(`[start] academy: beheer-API ${process.env.ACADEMY_ADMIN_TOKEN ? "aan" : "geeft 503 (geen ACADEMY_ADMIN_TOKEN)"}`);
  stuurAchterstandNa().catch((err) => console.error("[start] inhaalslag mislukt:", err.message));
});
