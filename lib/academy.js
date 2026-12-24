// Tubes Academy: aanmelden met e-mail + code, goedkeuring door de eigenaar
// (in de lokale beheerapp Studoo Beheer), en downloads van de app Studoo en de
// trainingen (boek- en audiozips) voor goedgekeurde deelnemers.
//
// Contract: docs in CLAUDE.md, sectie "Tubes Academy". Kort:
//   bezoeker   GET /academy/, POST /api/academy/code|verify|logout, GET /academy/files/<naam>
//   Studoo     GET /api/academy/catalog, GET /api/academy/download/<naam>  (Bearer = licentiekey)
//              POST /api/academy/ai/v1/responses|chat/completions, GET /api/academy/ai/v1/models (Bearer = licentiekey):
//              AI via OPENAI_API_KEY op deze server (lib/ai-proxy.cjs), maandlimiet per deelnemer
//   toegangscode  POST /api/academy/access {code}: sessie zonder e-mail, alleen voor de video's
//              GET /academy/videos/<naam>.mp4 (sessie: goedgekeurd of toegangscode)
//   beheer     /api/academy/admin/*  (Bearer = ACADEMY_ADMIN_TOKEN, zonder token 503)
//              codes maken en intrekken ook op /beheer/academy (server.js)
//
// Opslag op de volume, map academy/:
//   users.json   [{ email, name, company, role, status, requestedAt, decidedAt, licenceKey, licenceExpires }]
//   files.json   [{ name, kind, bookId?, title?, version?, lang?, size, sha256, uploadedAt }]
//   files/<naam> de bestanden zelf
//   access-codes.json  toegangscodes [{ id, label, hash, createdAt, expires, revokedAt, lastUsedAt, uses }]
//   codes.json   lopende inlogcodes, alleen als HMAC-hash, met vervaltijd en pogingen
//   ai-usage.json  AI-verbruik deze maand per deelnemer (euro, aantal vragen)
//
// Losse module zonder globale toestand, zodat de tests hem met een eigen map,
// geheim en nep-mailfunctie kunnen opstarten.

import express from "express";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import aiProxyModule from "./ai-proxy.cjs";

export const FILE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(dmg|exe|zip)$/;
// Studoo per platform, uit de extensie: .dmg = Mac, .exe = Windows. Eén actuele versie per platform.
const platformOf = (name) => (name.endsWith(".exe") ? "win" : name.endsWith(".dmg") ? "mac" : null);
// Video's van de trainingen: alleen te bekijken met een sessie, nooit in de catalogus van Studoo.
export const VIDEO_NAME_RE = /^[a-z0-9][a-z0-9-]{0,89}\.mp4$/;
export const BOOK_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i;
const LICENCE_KEY_RE = /^[A-Za-z0-9._~+/=-]{8,2000}$/;
const VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,39}$/;
const LANG_RE = /^[a-z]{2}(-[A-Za-z]{2})?$/;
const KINDS = ["app", "book", "audio", "video"];
const storedName = (name) => FILE_NAME_RE.test(name) || VIDEO_NAME_RE.test(name);
// Toegangscode die de eigenaar uitdeelt: 12 tekens uit een alfabet zonder 0/O/1/I/L, getoond als XXXX-XXXX-XXXX.
const ACCESS_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const ACCESS_CODE_RE = /^[A-HJ-KM-NP-Z2-9]{12}$/;
const normAccessCode = (v) => (typeof v === "string" ? v.toUpperCase().replace(/[^A-Z0-9]/g, "") : "");

const CODE_TTL = 15 * 60 * 1000;
const CODE_MAX_ATTEMPTS = 5;
const CODES_PER_EMAIL = 3; // per 15 minuten
const SESSION_DAYS = 30;
const COOKIE = "tubes_academy";
// Publieke sleutel en product-id van Studoo-licenties (license-config.json in Studoo); publiek, dus mag in de repo.
const STUDOO_PRODUCT = "media.tubes.thuisdocent";
const STUDOO_PUBLIC_KEY = "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAQxerSuhybY9BlrUYTTAmyfCpI1C5rI0H/TAMNrnj3lQ=\n-----END PUBLIC KEY-----\n";

export const MAX_UPLOAD = 600 * 1024 * 1024;
const WINDOW = 10 * 60 * 1000;

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Korte tekstvelden: geen stuurtekens, ingekort, getrimd.
function shortText(v, max = 120) {
  if (v == null) return "";
  if (typeof v !== "string") return null;
  return v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
}
function normEmail(v) {
  if (typeof v !== "string") return null;
  const e = v.trim().toLowerCase();
  return e.length <= 200 && EMAIL_RE.test(e) ? e : null;
}
function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}
function clientIp(req) {
  return req.headers["x-forwarded-for"]?.split(",")[0]?.trim() || req.ip || "?";
}
function humanSize(n) {
  if (n >= 1024 * 1024 * 1024) return (n / 1024 / 1024 / 1024).toFixed(1) + " GB";
  if (n >= 1024 * 1024) return Math.round(n / 1024 / 1024) + " MB";
  return Math.max(1, Math.round(n / 1024)) + " KB";
}
function contentTypeFor(name) {
  if (name.endsWith(".mp4")) return "video/mp4";
  return name.endsWith(".dmg") ? "application/x-apple-diskimage" : name.endsWith(".exe") ? "application/vnd.microsoft.portable-executable" : "application/zip";
}

let DEFAULT_VIDEO_BOOKS = [];
try { DEFAULT_VIDEO_BOOKS = JSON.parse(fs.readFileSync(new URL("./academy-videos.json", import.meta.url), "utf8")); } catch { /* geen lijst: geen video's */ }

export function createAcademy({
  dataDir,
  secret,
  sendMail = async () => false,
  adminToken = process.env.ACADEMY_ADMIN_TOKEN || "",
  notifyEmail = process.env.ACADEMY_NOTIFY_EMAIL || "joachim@tubes.media",
  siteUrl = "https://www.tubes.media",
  pageFile = null, // het door Eleventy gebouwde _site/academy/index.html
  log = console,
  limits = {}, // per 10 minuten per IP; tests zetten ze hoger
  maxUpload = MAX_UPLOAD,
  openaiKey = process.env.OPENAI_API_KEY || "",
  aiCapEur = Number(process.env.ACADEMY_AI_CAP_EUR || 5),
  aiUpstream = undefined, // alleen tests: een nep-OpenAI
  studooPublicKeyPem = STUDOO_PUBLIC_KEY, // tests: een eigen sleutelpaar
  studooServer = "https://studoo.nl",
  videoBooks = DEFAULT_VIDEO_BOOKS, // titels per boek, uit lib/academy-videos.json
} = {}) {
  const studooPublicKey = studooPublicKeyPem ? crypto.createPublicKey(studooPublicKeyPem) : null;
  const LIMIT = { code: 5, verify: 20, access: 10, catalog: 60, download: 120, adminFail: 20, ai: 200, ...limits };
  if (!dataDir) throw new Error("academy: dataDir ontbreekt");
  if (!secret || String(secret).length < 16) throw new Error("academy: geheim ontbreekt of is te kort");

  const DIR = path.join(dataDir, "academy");
  const FILES_DIR = path.join(DIR, "files");
  const USERS = path.join(DIR, "users.json");
  const MANIFEST = path.join(DIR, "files.json");
  const CODES = path.join(DIR, "codes.json");
  const ACCESS = path.join(DIR, "access-codes.json");
  fs.mkdirSync(FILES_DIR, { recursive: true });

  // Eigen sleutels per doel, afgeleid van het formuliergeheim.
  const sessionKey = crypto.createHmac("sha256", String(secret)).update("academy-session").digest();
  const codeKey = crypto.createHmac("sha256", String(secret)).update("academy-code").digest();

  // ---------- opslag ----------
  const readJson = (file, fallback) => {
    try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
  };
  const writeJson = (file, data) => {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
    fs.renameSync(tmp, file);
  };
  const readUsers = () => { const u = readJson(USERS, []); return Array.isArray(u) ? u : []; };
  const readFiles = () => { const f = readJson(MANIFEST, []); return Array.isArray(f) ? f : []; };
  const findUser = (email) => readUsers().find((u) => u.email === email) || null;

  // ---------- rate-limits (eigen tellers, los van de formulieren) ----------
  const buckets = new Map();
  function limited(req, name, max) {
    const key = `${name}|${clientIp(req)}`;
    const now = Date.now();
    const hits = (buckets.get(key) || []).filter((t) => now - t < WINDOW);
    if (hits.length >= max) { buckets.set(key, hits); return true; }
    hits.push(now);
    buckets.set(key, hits);
    return false;
  }
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [k, hits] of buckets) if (!hits.some((t) => now - t < WINDOW)) buckets.delete(k);
  }, WINDOW);
  sweep.unref?.();

  // ---------- inlogcodes ----------
  const hashCode = (email, code) => crypto.createHmac("sha256", codeKey).update(`${email}\n${code}`).digest("hex");
  function readCodes() {
    const now = Date.now();
    const all = readJson(CODES, {});
    const out = {};
    for (const [email, c] of Object.entries(all && typeof all === "object" ? all : {})) {
      if (c && c.expires > now) out[email] = c;
    }
    return out;
  }

  // ---------- toegangscodes ----------
  // Een code die de eigenaar zelf uitdeelt (aan een klant, voor een demo).
  // Wie hem invult ziet de video's; Studoo en de trainingen blijven voor
  // goedgekeurde aanmeldingen. Alleen de HMAC-hash wordt bewaard.
  const hashAccess = (code) => crypto.createHmac("sha256", codeKey).update(`access\n${code}`).digest("hex");
  const readAccess = () => { const a = readJson(ACCESS, []); return Array.isArray(a) ? a : []; };
  const accessValid = (c, now = Date.now()) => Boolean(c) && !c.revokedAt && (!c.expires || Date.parse(c.expires) > now);
  const formatAccess = (code) => code.replace(/(.{4})(?=.)/g, "$1-");
  function createAccessCode({ label, days } = {}) {
    const text = shortText(label, 80);
    if (!text) return { error: "label" };
    const d = days === "" || days == null ? 0 : Number(days);
    if (!Number.isInteger(d) || d < 0 || d > 3650) return { error: "days" };
    let code = "";
    for (let i = 0; i < 12; i++) code += ACCESS_ALPHABET[crypto.randomInt(0, ACCESS_ALPHABET.length)];
    const entry = {
      id: crypto.randomBytes(6).toString("hex"), label: text, hash: hashAccess(code),
      createdAt: new Date().toISOString(), expires: d ? new Date(Date.now() + d * 864e5).toISOString() : null,
      revokedAt: null, lastUsedAt: null, uses: 0,
    };
    writeJson(ACCESS, [...readAccess(), entry]);
    return { code: formatAccess(code), entry: publicAccess(entry) };
  }
  const publicAccess = ({ hash, ...rest }) => ({ ...rest, active: accessValid(rest) });
  const listAccessCodes = () => readAccess().map(publicAccess).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  function revokeAccessCode(id) {
    const all = readAccess();
    const entry = all.find((c) => c.id === id);
    if (!entry) return false;
    if (!entry.revokedAt) { entry.revokedAt = new Date().toISOString(); writeJson(ACCESS, all); }
    return true;
  }

  // ---------- sessie ----------
  function makeSession(email) {
    const payload = `${Buffer.from(email).toString("base64url")}.${Date.now() + SESSION_DAYS * 864e5}`;
    const sig = crypto.createHmac("sha256", sessionKey).update(payload).digest("base64url");
    return `${payload}.${sig}`;
  }
  function readSession(req) {
    let raw = "";
    for (const part of String(req.headers.cookie || "").split(";")) {
      const i = part.indexOf("=");
      if (i > 0 && part.slice(0, i).trim() === COOKIE) raw = part.slice(i + 1).trim();
    }
    const parts = raw.split(".");
    if (parts.length !== 3) return null;
    const [em, exp, sig] = parts;
    const expected = crypto.createHmac("sha256", sessionKey).update(`${em}.${exp}`).digest("base64url");
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    if (!/^\d+$/.test(exp) || Number(exp) < Date.now()) return null;
    const who = Buffer.from(em, "base64url").toString("utf8");
    // Sessie van een toegangscode: "code:<id>", geen e-mailadres.
    if (/^code:[a-f0-9]{12}$/.test(who)) return who;
    return normEmail(who);
  }
  function setCookie(req, res, value) {
    const secure = req.secure || String(req.headers["x-forwarded-proto"] || "").includes("https");
    const maxAge = value ? SESSION_DAYS * 86400 : 0;
    res.setHeader("Set-Cookie", `${COOKIE}=${value || ""}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`);
  }
  function sessionUser(req) {
    const who = readSession(req);
    if (!who) return null;
    if (!who.startsWith("code:")) return findUser(who);
    // Ingetrokken of verlopen code: de sessie vervalt meteen mee.
    const entry = readAccess().find((c) => c.id === who.slice(5));
    return accessValid(entry) ? { status: "viewer", label: entry.label, email: null } : null;
  }
  const maySeeVideos = (user) => Boolean(user) && (user.status === "viewer" || user.status === "approved");

  // ---------- licentie ----------
  function licenceValid(user, now = Date.now()) {
    if (!user || user.status !== "approved" || !user.licenceKey) return false;
    if (user.licenceExpires) {
      const t = Date.parse(user.licenceExpires);
      if (!Number.isFinite(t) || t < now) return false;
    }
    return true;
  }
  function userForKey(req) {
    const m = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || ""));
    if (!m || !LICENCE_KEY_RE.test(m[1])) return null;
    let found = null;
    for (const u of readUsers()) if (u.licenceKey && safeEqual(u.licenceKey, m[1])) found = u;
    return licenceValid(found) ? found : null;
  }

  // ---------- catalogus ----------
  const latestApp = (platform) => readFiles().filter((f) => f.kind === "app" && platformOf(f.name) === platform).sort((a, b) => String(b.uploadedAt).localeCompare(String(a.uploadedAt)))[0] || null;
  // De nieuwste Studoo per platform (in de catalogus, voor wie het wil weten).
  function appInfo() {
    const out = {};
    for (const p of ["mac", "win"]) { const f = latestApp(p); if (f) out[p] = { name: f.name, version: f.version || "", size: f.size, sha256: f.sha256 }; }
    return out;
  }
  function catalogItems() {
    const files = readFiles();
    const byBook = new Map();
    for (const f of files) {
      if (f.kind !== "book" && f.kind !== "audio") continue;
      const slot = byBook.get(f.bookId) || {};
      slot[f.kind] = f;
      byBook.set(f.bookId, slot);
    }
    const items = [];
    for (const [bookId, slot] of byBook) {
      if (!slot.book) continue;
      const pick = (f) => ({ name: f.name, size: f.size, sha256: f.sha256 });
      items.push({
        bookId,
        title: slot.book.title || bookId,
        version: slot.book.version || "",
        lang: slot.book.lang || "",
        book: pick(slot.book),
        ...(slot.audio ? { audio: pick(slot.audio) } : {}),
      });
    }
    return items.sort((a, b) => a.title.localeCompare(b.title));
  }

  // ---------- mail ----------
  const mailWrap = (inner) => `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#1A1A1A">${inner}<p style="color:#8B8E94;font-size:13px">Tubes Academy, ${esc(siteUrl.replace(/^https?:\/\//, ""))}/academy/</p></div>`;

  const router = express.Router();
  const json = express.json({ limit: "16kb" });
  const noStore = (req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); };
  router.use(["/api/academy", "/academy"], noStore);

  // Body kan JSON of urlencoded zijn (server.js parseert urlencoded al).
  const body = (req) => (req.body && typeof req.body === "object" ? req.body : {});

  // ===== bezoekers =====

  router.post("/api/academy/code", json, async (req, res) => {
    if (limited(req, "code", LIMIT.code)) return res.status(429).json({ ok: false, error: "Too many attempts. Try again in a few minutes." });
    const b = body(req);
    // Honeypot: doen alsof het gelukt is, niets versturen.
    if (b.company_website) return res.json({ ok: true });
    const email = normEmail(b.email);
    if (!email) return res.status(400).json({ ok: false, error: "Enter a valid email address." });
    const codes = readCodes();
    const prev = codes[email];
    const now = Date.now();
    const sent = (prev?.sent || []).filter((t) => now - t < CODE_TTL);
    if (sent.length >= CODES_PER_EMAIL) return res.status(429).json({ ok: false, error: "We already sent you a few codes. Check your inbox or try again later." });
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
    codes[email] = { hash: hashCode(email, code), expires: now + CODE_TTL, attempts: 0, sent: [...sent, now] };
    writeJson(CODES, codes);
    const ok = await sendMail(
      email,
      `Your Tubes Academy code: ${code}`,
      mailWrap(`<p>Your sign-in code for the Tubes Academy is</p><p style="font-size:28px;font-weight:700;letter-spacing:4px">${code}</p><p>The code is valid for 15 minutes. Did you not ask for it? Then you can ignore this email.</p>`)
    );
    if (!ok) return res.status(502).json({ ok: false, error: "We could not send the code right now. Please try again later." });
    res.json({ ok: true });
  });

  router.post("/api/academy/verify", json, async (req, res) => {
    if (limited(req, "verify", LIMIT.verify)) return res.status(429).json({ ok: false, error: "Too many attempts. Try again in a few minutes." });
    const b = body(req);
    const email = normEmail(b.email);
    const code = typeof b.code === "string" ? b.code.replace(/\s+/g, "") : "";
    const name = shortText(b.name), company = shortText(b.company), role = shortText(b.role);
    if (!email || !/^\d{6}$/.test(code) || name === null || company === null || role === null) {
      return res.status(400).json({ ok: false, error: "Enter your email address and the 6 digit code." });
    }
    const codes = readCodes();
    const entry = codes[email];
    if (!entry) return res.status(400).json({ ok: false, error: "This code has expired. Request a new one." });
    if (!safeEqual(entry.hash, hashCode(email, code))) {
      entry.attempts = (entry.attempts || 0) + 1;
      if (entry.attempts >= CODE_MAX_ATTEMPTS) {
        delete codes[email];
        writeJson(CODES, codes);
        return res.status(429).json({ ok: false, error: "Too many wrong codes. Request a new one." });
      }
      writeJson(CODES, codes);
      return res.status(400).json({ ok: false, error: "That code is not right." });
    }
    delete codes[email];
    writeJson(CODES, codes);

    const users = readUsers();
    let user = users.find((u) => u.email === email);
    if (!user) {
      user = { email, name, company, role, status: "pending", requestedAt: new Date().toISOString(), decidedAt: null, licenceKey: null, licenceExpires: null };
      users.push(user);
      writeJson(USERS, users);
      sendMail(
        notifyEmail,
        `Tubes Academy: new sign-up from ${email}`,
        mailWrap(`<p>New sign-up for the Tubes Academy.</p><p><b>${esc(name || "(no name)")}</b><br>${esc(email)}<br>${esc(company || "(no company)")}${role ? ", " + esc(role) : ""}</p><p>Approve or reject the request in Studoo Beheer.</p>`),
        email
      ).catch((err) => log.error?.("[academy] melding mislukt:", err.message));
    } else {
      let changed = false;
      for (const [k, v] of Object.entries({ name, company, role })) if (v && !user[k]) { user[k] = v; changed = true; }
      if (changed) writeJson(USERS, users);
    }
    setCookie(req, res, makeSession(email));
    res.json({ ok: true, status: user.status });
  });

  // Inloggen met een toegangscode, zonder e-mail.
  router.post("/api/academy/access", json, (req, res) => {
    if (limited(req, "access", LIMIT.access)) return res.status(429).json({ ok: false, error: "Too many attempts. Try again in a few minutes." });
    const code = normAccessCode(body(req).code);
    if (!ACCESS_CODE_RE.test(code)) return res.status(400).json({ ok: false, error: "That access code is not right." });
    const all = readAccess();
    const wanted = hashAccess(code);
    let entry = null;
    for (const c of all) if (safeEqual(c.hash, wanted)) entry = c;
    if (!accessValid(entry)) return res.status(400).json({ ok: false, error: entry ? "This access code is no longer valid." : "That access code is not right." });
    entry.lastUsedAt = new Date().toISOString();
    entry.uses = (entry.uses || 0) + 1;
    writeJson(ACCESS, all);
    setCookie(req, res, makeSession(`code:${entry.id}`));
    res.json({ ok: true, status: "viewer" });
  });

  router.post("/api/academy/logout", (req, res) => {
    setCookie(req, res, "");
    if (String(req.headers.accept || "").includes("text/html")) return res.redirect(303, "/academy/");
    res.json({ ok: true });
  });

  router.get("/academy/index.html", (req, res) => res.redirect(301, "/academy/"));
  // Zonder strict routing vangt deze route zowel /academy als /academy/.
  router.get("/academy/", (req, res) => {
    if (!req.path.endsWith("/")) return res.redirect(301, "/academy/");
    const user = sessionUser(req);
    let page;
    try { page = pageFile ? fs.readFileSync(pageFile, "utf8") : null; } catch { page = null; }
    if (!page) page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex, nofollow"><title>Tubes Academy</title></head><body><main><!--AC:SIGNED_OUT--><p>Sign in</p><!--/AC:SIGNED_OUT--><!--AC:STATE--></main></body></html>`;
    if (user) {
      page = page.replace(/<!--AC:SIGNED_OUT-->[\s\S]*?<!--\/AC:SIGNED_OUT-->/, "").replace("<!--AC:STATE-->", stateHtml(user));
    }
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    res.type("html").send(page);
  });

  function stateHtml(user) {
    if (user.status === "viewer") {
      return `${videosHtml()}<p class="ac-who">Signed in with an access code</p>
      <form class="ac-logout" method="post" action="/api/academy/logout"><button class="ac-link" type="submit">Sign out</button></form>`;
    }
    const who = `<p class="ac-who">Signed in as <b>${esc(user.email)}</b></p>
      <form class="ac-logout" method="post" action="/api/academy/logout"><button class="ac-link" type="submit">Sign out</button></form>`;
    if (user.status === "pending") {
      return `<div class="ac-card ac-card-wait"><h2>We review your request</h2>
        <p>Thanks for signing up. We check every request by hand and send you an email as soon as your access is ready. That is usually within one working day.</p>${who}</div>`;
    }
    if (user.status !== "approved") {
      return `<div class="ac-card"><h2>Your access is not active</h2>
        <p>Your Tubes Academy access is not active at the moment. Questions? Mail us at <a href="mailto:contact@tubes.media">contact@tubes.media</a>.</p>${who}</div>`;
    }
    const mac = latestApp("mac"), win = latestApp("win");
    const appLine = (f, label, how) => `<a class="button button-primary" href="/academy/files/${encodeURIComponent(f.name)}" download>${label}</a>
         <p class="ac-meta">${esc(f.version ? "Version " + f.version + ", " : "")}${humanSize(f.size)}. ${how}</p>`;
    const appBlock = mac || win
      ? (mac ? appLine(mac, "Download for Mac", "Open the file and drag Studoo to your Applications folder.") : "")
        + (win ? appLine(win, "Download for Windows", "Run the installer. If Windows warns you, choose More info and Run anyway.") : "")
      : `<p class="ac-meta">The download is almost ready. Check back soon.</p>`;
    const expires = user.licenceExpires ? new Date(user.licenceExpires) : null;
    const expiresText = expires && Number.isFinite(expires.getTime())
      ? `<p class="ac-meta">Valid until ${esc(expires.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Amsterdam" }))}.</p>` : "";
    const keyBlock = licenceValid(user)
      ? `<div class="ac-key"><code class="ac-key-value" id="ac-key">${esc(user.licenceKey)}</code>
           <button class="button button-secondary ac-copy" type="button" data-ac-copy="ac-key">Copy</button></div>
         <div class="button-row"><a class="button button-primary" href="studoo://activate?code=${esc(encodeURIComponent(user.licenceKey))}">Activate Studoo</a></div>
         ${expiresText}<p class="ac-meta">Activate Studoo works once Studoo is installed. You can also paste the key in Studoo yourself.</p>`
      : `<p class="ac-meta">Your licence key has expired. Mail us at <a href="mailto:contact@tubes.media">contact@tubes.media</a> for a new one.</p>`;
    const items = catalogItems();
    const dl = (f, label) => `<a class="ac-file" href="/academy/files/${encodeURIComponent(f.name)}" download>${label} <span>${humanSize(f.size)}</span></a>`;
    const trainings = items.length
      ? `<ul class="ac-trainings">${items.map((it) => `<li class="ac-training">
          <div><h3>${esc(it.title)}</h3><p class="ac-meta">${[it.version && "Version " + esc(it.version), it.lang && esc(it.lang.toUpperCase())].filter(Boolean).join(", ")}</p></div>
          <div class="ac-files">${dl(it.book, "Book")}${it.audio ? dl(it.audio, "Audio") : ""}</div></li>`).join("")}</ul>`
      : `<p class="ac-meta">No trainings yet. They appear here as soon as they are published.</p>`;
    return `<ol class="ac-steps">
      <li class="ac-card"><span class="ac-step-no">1</span><h2>Download Studoo</h2>${appBlock}</li>
      <li class="ac-card"><span class="ac-step-no">2</span><h2>Activate Studoo with your licence key</h2>${keyBlock}</li>
      <li class="ac-card"><span class="ac-step-no">3</span><h2>Trainings</h2>
        <p>Studoo shows your trainings under Books, Tubes Academy. You can also download them here and import them in Studoo.</p>${trainings}</li>
    </ol>${videosHtml()}${who}`;
  }

  // De video's die er staan, per boek in de volgorde van academy-videos.json.
  function videosHtml() {
    const have = new Set(readFiles().filter((f) => f.kind === "video").map((f) => f.name));
    const books = (Array.isArray(videoBooks) ? videoBooks : [])
      .map((b) => ({ title: b.title, videos: (b.videos || []).filter((v) => have.has(v.file)) }))
      .filter((b) => b.videos.length);
    if (!books.length) return `<div class="ac-card"><h2>Videos</h2><p class="ac-meta">The videos are almost ready. Check back soon.</p></div>`;
    const total = books.reduce((n, b) => n + b.videos.length, 0);
    return `<div class="ac-card ac-videos" id="ac-videos"><h2>Videos</h2>
      <p>${total} short videos from the trainings: a tour per screen, and one per step.</p>
      ${books.map((b, i) => `<details class="ac-video-book"${i === 0 ? " open" : ""}><summary>${esc(b.title)} <span>${b.videos.length}</span></summary>
        <ul class="ac-video-grid">${b.videos.map((v) => `<li><video controls playsinline preload="none" data-ac-video src="/academy/videos/${encodeURIComponent(v.file)}"></video><p>${esc(v.title)}</p></li>`).join("")}</ul></details>`).join("")}
    </div>`;
  }

  router.get("/academy/videos/:name", (req, res) => {
    const name = req.params.name;
    if (!VIDEO_NAME_RE.test(name)) return res.status(404).type("text").send("Not found");
    const user = sessionUser(req);
    if (!user) return res.redirect(302, "/academy/");
    if (!maySeeVideos(user)) return res.status(403).type("text").send("Your Tubes Academy access is not active.");
    const entry = readFiles().find((f) => f.name === name && f.kind === "video");
    if (!entry) return res.status(404).type("text").send("Not found");
    res.sendFile(entry.name, {
      root: FILES_DIR,
      dotfiles: "deny",
      headers: { "Content-Type": "video/mp4", "Content-Disposition": "inline", "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" },
    }, (err) => {
      if (err && !res.headersSent) res.status(err.statusCode || 404).type("text").send("Not found");
    });
  });

  router.get("/academy/files/:name", (req, res) => {
    const name = req.params.name;
    if (!FILE_NAME_RE.test(name)) return res.status(404).type("text").send("Not found");
    const user = sessionUser(req);
    if (!user) return res.redirect(302, "/academy/");
    if (user.status !== "approved") return res.status(403).type("text").send("Your Tubes Academy access is not active.");
    const entry = readFiles().find((f) => f.name === name);
    if (!entry) return res.status(404).type("text").send("Not found");
    sendStored(res, entry);
  });

  function sendStored(res, entry) {
    res.sendFile(entry.name, {
      root: FILES_DIR,
      dotfiles: "deny",
      headers: {
        "Content-Type": contentTypeFor(entry.name),
        "Content-Disposition": `attachment; filename="${entry.name}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    }, (err) => {
      if (err && !res.headersSent) res.status(err.statusCode || 404).type("text").send("Not found");
    });
  }

  // ===== Studoo (de app) =====

  router.get("/api/academy/catalog", (req, res) => {
    if (limited(req, "catalog", LIMIT.catalog)) return res.status(429).json({ ok: false, error: "rate" });
    if (!userForKey(req)) return res.status(401).json({ ok: false, error: "licence" });
    res.json({ format: "tubes-academy-catalog", items: catalogItems(), app: appInfo() });
  });

  router.get("/api/academy/download/:name", (req, res) => {
    if (limited(req, "download", LIMIT.download)) return res.status(429).json({ ok: false, error: "rate" });
    if (!userForKey(req)) return res.status(401).json({ ok: false, error: "licence" });
    const name = req.params.name;
    if (!FILE_NAME_RE.test(name)) return res.status(404).json({ ok: false, error: "not found" });
    const entry = readFiles().find((f) => f.name === name && (f.kind === "book" || f.kind === "audio"));
    if (!entry) return res.status(404).json({ ok: false, error: "not found" });
    sendStored(res, entry);
  });

  // Een licentiekey uit Studoo Beheer (tab Licenties) zonder academy-aanmelding: geldig als de Studoo-handtekening klopt,
  // het product Studoo is, hij niet verlopen is en niet op de ingetrokken-lijst van studoo.nl staat (RL1, 10 min gecachet).
  // De laatst opgehaalde lijst staat ook op de volume (revocations.json): start
  // de server terwijl studoo.nl onbereikbaar is, dan gelden de eerder
  // ingetrokken sleutels nog steeds als ingetrokken in plaats van een lege lijst.
  const REVOKED = path.join(DIR, "revocations.json");
  const bewaard = readJson(REVOKED, null);
  let revoked = { at: 0, ids: new Set(Array.isArray(bewaard?.ids) ? bewaard.ids : []) };
  async function revokedIds() {
    if (Date.now() - revoked.at < 10 * 60 * 1000) return revoked.ids;
    revoked.at = Date.now();
    try {
      const r = await fetch(`${studooServer}/revocations.json`, { signal: AbortSignal.timeout(5000) });
      if (r.ok) {
        const d = await r.json();
        if (crypto.verify(null, Buffer.from(`RL1.${d.list}`, "ascii"), studooPublicKey, Buffer.from(String(d.sig), "base64url"))) {
          const l = JSON.parse(Buffer.from(d.list, "base64url").toString("utf8"));
          if (l.p === STUDOO_PRODUCT && Array.isArray(l.ids)) {
            revoked.ids = new Set(l.ids);
            try { writeJson(REVOKED, { at: new Date().toISOString(), ids: l.ids }); } catch { /* volgende keer */ }
          }
        }
      }
    } catch { /* offline: de laatste lijst blijft gelden */ }
    return revoked.ids;
  }
  async function lk1Account(req) {
    const m = /^Bearer\s+(LK1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(String(req.headers.authorization || ""));
    if (!m || !studooPublicKey) return null;
    const [, p, sig] = m[1].split(".");
    let ok = false;
    try { ok = crypto.verify(null, Buffer.from(`LK1.${p}`, "ascii"), studooPublicKey, Buffer.from(sig, "base64url")); } catch { ok = false; }
    if (!ok) return null;
    let k;
    try { k = JSON.parse(Buffer.from(p, "base64url").toString("utf8")); } catch { return null; }
    if (!k || k.v !== 1 || typeof k.id !== "string" || k.p !== STUDOO_PRODUCT) return null;
    if (k.exp != null && String(k.exp) < new Date().toISOString().slice(0, 10)) return null;
    if ((await revokedIds()).has(k.id)) return null;
    return `lk1:${k.id}`;
  }

  // AI voor Studoo: de OpenAI-sleutel staat alleen hier; Studoo toont zijn licentiekey. Ingetrokken of verlopen = 401.
  const ai = aiProxyModule.createAiProxy({ apiKey: () => openaiKey, usageFile: path.join(DIR, "ai-usage.json"), capEur: aiCapEur, upstream: aiUpstream, log });
  const aiJson = express.json({ limit: "1mb" });
  for (const route of ["/v1/responses", "/v1/chat/completions"]) {
    router.post(`/api/academy/ai${route}`, aiJson, async (req, res) => {
      if (limited(req, "ai", LIMIT.ai)) return res.status(429).json({ error: { message: "rate" } });
      const user = userForKey(req);
      const account = user ? `academy:${user.email}` : await lk1Account(req);
      if (!account) return res.status(401).json({ error: { message: "licence" } });
      await ai.forward({ account, route, body: req.body, res });
    });
  }
  router.get("/api/academy/ai/v1/models", async (req, res) => {
    if (!userForKey(req) && !(await lk1Account(req))) return res.status(401).json({ error: { message: "licence" } });
    ai.models(res);
  });

  // ===== beheer (Studoo Beheer) =====

  function admin(req, res, next) {
    if (!adminToken) return res.status(503).json({ ok: false, error: "ACADEMY_ADMIN_TOKEN is not set" });
    const m = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || ""));
    if (!m || !safeEqual(m[1], adminToken)) {
      limited(req, "admin-fail", 1e9);
      return res.status(401).json({ ok: false, error: "unauthorized" });
    }
    next();
  }
  // Te veel mislukte pogingen per IP: dicht, ook voor de juiste token.
  function adminRate(req, res, next) {
    const hits = (buckets.get(`admin-fail|${clientIp(req)}`) || []).filter((t) => Date.now() - t < WINDOW);
    if (hits.length >= LIMIT.adminFail) return res.status(429).json({ ok: false, error: "rate" });
    next();
  }
  router.use("/api/academy/admin", adminRate, admin);

  router.get("/api/academy/admin/requests", (req, res) => {
    const usage = ai.usage().accounts;
    const users = readUsers().sort((a, b) => String(b.requestedAt).localeCompare(String(a.requestedAt)))
      .map((u) => ({ ...u, aiEur: (usage[`academy:${u.email}`] || {}).eur || 0, aiCalls: (usage[`academy:${u.email}`] || {}).calls || 0 }));
    res.json({ users, aiCapEur });
  });

  function updateUser(email, fn) {
    const users = readUsers();
    const user = users.find((u) => u.email === email);
    if (!user) return null;
    fn(user, users);
    writeJson(USERS, users);
    return user;
  }

  router.post("/api/academy/admin/approve", json, async (req, res) => {
    const b = body(req);
    const email = normEmail(b.email);
    const licenceKey = typeof b.licenceKey === "string" ? b.licenceKey.trim() : "";
    const expires = typeof b.licenceExpires === "string" ? b.licenceExpires.trim() : "";
    if (!email) return res.status(400).json({ ok: false, error: "email" });
    if (!LICENCE_KEY_RE.test(licenceKey)) return res.status(400).json({ ok: false, error: "licenceKey" });
    if (!/^\d{4}-\d{2}-\d{2}/.test(expires) || !Number.isFinite(Date.parse(expires))) return res.status(400).json({ ok: false, error: "licenceExpires" });
    const others = readUsers().filter((u) => u.email !== email && u.licenceKey && safeEqual(u.licenceKey, licenceKey));
    if (others.length) return res.status(409).json({ ok: false, error: "licenceKey in use" });
    const user = updateUser(email, (u) => {
      u.status = "approved";
      u.decidedAt = new Date().toISOString();
      u.licenceKey = licenceKey;
      u.licenceExpires = expires;
    });
    if (!user) return res.status(404).json({ ok: false, error: "unknown email" });
    const link = `${siteUrl}/academy/`;
    const mailed = await sendMail(
      email,
      "Your Tubes Academy access is ready",
      mailWrap(`<p>Hi${user.name ? " " + esc(user.name) : ""},</p><p>Your access to the Tubes Academy is ready. Sign in at <a href="${esc(link)}">${esc(link)}</a> to download Studoo and the trainings.</p><p>Your licence key:</p><p style="font-family:monospace;word-break:break-all;background:#F6F7F9;padding:10px;border-radius:8px">${esc(licenceKey)}</p>`)
    ).catch(() => false);
    res.json({ ok: true, user, mailed: Boolean(mailed) });
  });

  for (const action of ["reject", "revoke"]) {
    router.post(`/api/academy/admin/${action}`, json, (req, res) => {
      const email = normEmail(body(req).email);
      if (!email) return res.status(400).json({ ok: false, error: "email" });
      const user = updateUser(email, (u) => {
        u.status = "rejected";
        u.decidedAt = new Date().toISOString();
        if (action === "revoke") u.revokedAt = u.decidedAt;
      });
      if (!user) return res.status(404).json({ ok: false, error: "unknown email" });
      res.json({ ok: true, user });
    });
  }

  router.get("/api/academy/admin/codes", (req, res) => res.json({ codes: listAccessCodes() }));
  router.post("/api/academy/admin/codes", json, (req, res) => {
    const made = createAccessCode(body(req));
    if (made.error) return res.status(400).json({ ok: false, error: made.error });
    res.json({ ok: true, ...made });
  });
  router.post("/api/academy/admin/codes/revoke", json, (req, res) => {
    if (!revokeAccessCode(String(body(req).id || ""))) return res.status(404).json({ ok: false, error: "unknown code" });
    res.json({ ok: true });
  });

  router.get("/api/academy/admin/files", (req, res) => res.json({ files: readFiles() }));

  router.delete("/api/academy/admin/files/:name", (req, res) => {
    const name = req.params.name;
    if (!storedName(name)) return res.status(400).json({ ok: false, error: "name" });
    const files = readFiles();
    if (!files.some((f) => f.name === name)) return res.status(404).json({ ok: false, error: "not found" });
    writeJson(MANIFEST, files.filter((f) => f.name !== name));
    fs.rmSync(path.join(FILES_DIR, name), { force: true });
    res.json({ ok: true });
  });

  router.post("/api/academy/admin/upload", async (req, res) => {
    const q = req.query || {};
    const one = (v) => (typeof v === "string" ? v.trim() : v == null ? "" : null);
    const name = one(q.name), kind = one(q.kind), bookId = one(q.bookId), version = one(q.version), lang = one(q.lang);
    const title = q.title == null ? "" : shortText(q.title, 200);
    if (!KINDS.includes(kind)) return res.status(400).json({ ok: false, error: "kind" });
    const video = kind === "video";
    const zip = kind === "book" || kind === "audio";
    if (!name || !(video ? VIDEO_NAME_RE : FILE_NAME_RE).test(name)) return res.status(400).json({ ok: false, error: "name" });
    if (zip && !name.endsWith(".zip")) return res.status(400).json({ ok: false, error: "name" });
    if (kind === "app" && !platformOf(name)) return res.status(400).json({ ok: false, error: "name" });
    if (zip && !BOOK_ID_RE.test(bookId || "")) return res.status(400).json({ ok: false, error: "bookId" });
    if (!zip && bookId) return res.status(400).json({ ok: false, error: "bookId" });
    if (title === null || version === null || lang === null || bookId === null) return res.status(400).json({ ok: false, error: "query" });
    if (version && !VERSION_RE.test(version)) return res.status(400).json({ ok: false, error: "version" });
    if (lang && !LANG_RE.test(lang)) return res.status(400).json({ ok: false, error: "lang" });
    // Al door een body-parser gelezen: dan is de stream leeg.
    if (req._body) return res.status(400).json({ ok: false, error: "body already parsed" });
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > maxUpload) return res.status(413).json({ ok: false, error: "too large" });

    const tmp = path.join(FILES_DIR, `.upload-${crypto.randomBytes(8).toString("hex")}.tmp`);
    const hash = crypto.createHash("sha256");
    let size = 0;
    let tooLarge = false;
    // Boven de grens: niets meer wegschrijven, wel de rest van de body
    // aflezen, zodat de client een nette 413 krijgt.
    const meter = new Transform({
      transform(chunk, _enc, cb) {
        size += chunk.length;
        if (size > maxUpload) tooLarge = true;
        if (tooLarge) return cb();
        hash.update(chunk);
        cb(null, chunk);
      },
    });
    try {
      await pipeline(req, meter, fs.createWriteStream(tmp, { mode: 0o600 }));
    } catch {
      fs.rmSync(tmp, { force: true });
      if (!res.headersSent) res.status(400).json({ ok: false, error: "upload failed" });
      return;
    }
    if (tooLarge) { fs.rmSync(tmp, { force: true }); return res.status(413).json({ ok: false, error: "too large" }); }
    if (size === 0) { fs.rmSync(tmp, { force: true }); return res.status(400).json({ ok: false, error: "empty" }); }
    fs.renameSync(tmp, path.join(FILES_DIR, name));

    const entry = {
      name, kind,
      ...(zip ? { bookId } : {}),
      ...(title ? { title } : {}),
      ...(version ? { version } : {}),
      ...(lang ? { lang } : {}),
      size, sha256: hash.digest("hex"), uploadedAt: new Date().toISOString(),
    };
    const files = readFiles();
    const keep = [];
    for (const f of files) {
      if (f.name === name) continue; // zelfde naam: vervangen
      if ((zip && f.kind === kind && f.bookId === bookId) || (kind === "app" && f.kind === "app" && platformOf(f.name) === platformOf(name))) {
        // Eén actuele versie per boek en soort, en per platform voor de app: oude regel en bestand weg.
        if (FILE_NAME_RE.test(f.name)) fs.rmSync(path.join(FILES_DIR, f.name), { force: true });
        continue;
      }
      keep.push(f);
    }
    keep.push(entry);
    writeJson(MANIFEST, keep);
    res.json({ ok: true, file: entry });
  });

  // Losse tijdelijke uploads van een onderbroken deploy opruimen.
  try {
    for (const f of fs.readdirSync(FILES_DIR)) if (f.startsWith(".upload-")) fs.rmSync(path.join(FILES_DIR, f), { force: true });
  } catch { /* geen map */ }

  // Voor de beheerpagina van server.js (/beheer/academy).
  router.accessCodes = { list: listAccessCodes, create: createAccessCode, revoke: revokeAccessCode };
  router.videoCount = () => readFiles().filter((f) => f.kind === "video").length;
  router.stop = () => clearInterval(sweep);
  return router;
}
