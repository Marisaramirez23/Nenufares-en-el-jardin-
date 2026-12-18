import process from "node:process";
import { Buffer } from "node:buffer";
import express from "express";
import cors from "cors";
import bcrypt from "bcryptjs";
import { randomBytes, createHash, randomInt, createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import pool from "./db.js";
import { seed } from "./seed.js";
import { installCommerce, migrateCommerce, productRow } from "./commerce.js";
import { effectivePolicyVersion } from "../shared/commerce.js";
import { orderDeliveryMethods, deliveryType, shipmentSteps, shipmentStage } from "../shared/delivery.js";

export const app = express();
const origin =
  process.env.FRONTEND_URL ||
  process.env.RENDER_EXTERNAL_URL ||
  "http://localhost:5173";
if (process.env.RENDER) app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(self), microphone=(), geolocation=()");
  if (process.env.RENDER || process.env.NODE_ENV === "production")
    res.setHeader("Strict-Transport-Security", "max-age=31536000");
  res.setHeader("Content-Security-Policy", "object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
  if (req.path.startsWith("/api/")) res.setHeader("Cache-Control", "no-store");
  next();
});
app.use(cors({ origin, credentials: true }));
app.use(express.json({ limit: "1mb" }));
app.use((req, res, next) => {
  if (
    ["POST", "PUT", "PATCH", "DELETE"].includes(req.method) &&
    req.headers.origin &&
    req.headers.origin !== origin
  )
    return res.status(403).json({ message: "Origen no permitido." });
  next();
});
const hash = (x) => createHash("sha256").update(x).digest("hex");
const fail = (message, status = 400) => {
  const e = new Error(message);
  e.status = status;
  throw e;
};
const text = (v, max = 200) =>
  typeof v === "string" && v.trim().length > 0 && v.trim().length <= max;
const emailOK = (v) => text(v, 254) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
const wrap = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res)).catch(next);
const portalRole = req => req.get("X-Nenufares-Portal") === "admin" ? "admin" : "client";
const cookieName = req => portalRole(req) === "admin" ? "nenufares_admin_session" : "nenufares_session";
const cookie = (req, res, token, age = 86400) =>
  res.setHeader(
    "Set-Cookie",
    `${cookieName(req)}=${token}; HttpOnly; SameSite=${portalRole(req) === "admin" ? "Strict" : "Lax"}; Path=/api; Max-Age=${age}${(process.env.RENDER || process.env.NODE_ENV === "production") ? "; Secure" : ""}`,
  );
// Limit authentication attempts per local client without logging passwords.
const attempts = new Map();
setInterval(() => {
  for (const [k, v] of attempts) if (v.until < Date.now()) attempts.delete(k);
}, 60000).unref();
const authLimit = (req, res, next) => {
  const k = req.ip + ":" + portalRole(req);
  let v = attempts.get(k);
  if (!v || v.until < Date.now()) {
    v = { count: 0, until: Date.now() + 900000 };
    attempts.set(k, v);
  }
  if (++v.count > (portalRole(req) === "admin" ? 15 : 50))
    return res
      .status(429)
      .json({ message: "Demasiados intentos. Espera 15 minutos." });
  next();
};
app.get("/robots.txt", (req,res) => {
  res.type("text/plain").send("User-agent: *\nDisallow: /gestion-privada\nDisallow: /api/\n");
});
app.use("/api", (req, res, next) => {
  (async () => {
    const token = (req.headers.cookie || "")
      .split(";")
      .map((x) => x.trim())
      .find((x) => x.startsWith(cookieName(req) + "="))
      ?.split("=")[1];
    if (token && /^[a-f0-9]{64}$/.test(token)) {
      const q = await pool.query(
        `SELECT u.id,u.nombre,u.apellido,u.email,u.rol AS role FROM sesiones s JOIN usuarios u ON u.id=s.usuario_id WHERE s.token_hash=$1 AND s.vence_en>NOW()`,
        [hash(token)],
      );
      if (q.rows[0]?.role === portalRole(req)) {
        req.user = q.rows[0];
        req.sessionHash = hash(token);
      }
    }
    // This middleware deliberately passes to routes below.
    next();
  })().catch(next);
});
const signedIn = (req, res, next) =>
  req.user
    ? next()
    : res.status(401).json({ message: "Inicia sesión para continuar." });
const admin = (req, res, next) =>
  !req.user
    ? res.status(401).json({ message: "Inicia sesión." })
    : req.user.role !== "admin"
      ? res.status(403).json({ message: "Se requiere administrador." })
      : next();
installCommerce(app, { pool, wrap, signedIn, admin });
app.get(
  "/api/health",
  wrap(async (req, res) => {
    const q = await pool.query(
      'SELECT current_database() AS database,NOW() AS "serverTime"',
    );
    res.json({
      success: true,
      message: "API funcionando y PostgreSQL conectado",
      revision: process.env.RENDER_GIT_COMMIT || null,
      ...q.rows[0],
    });
  }),
);
app.post(
  "/api/register",
  authLimit,
  wrap(async (req, res) => {
    const { nombre, apellido, email, password } = req.body;
    if (
      !text(nombre, 100) ||
      !text(apellido, 100) ||
      !emailOK(email) ||
      typeof password !== "string" ||
      password.length < 8 ||
      Buffer.byteLength(password) > 72
    )
      fail(
        "Completa nombre, apellido y correo; contraseña de 8 caracteres como mínimo y máximo 72 bytes.",
      );
    const legalSettings = (
      await pool.query("SELECT datos FROM store_settings WHERE id=1")
    ).rows[0]?.datos || {};
    if (req.body.acceptedTerms !== true)
      fail("Acepta los términos y el aviso de privacidad vigentes.");
    if (req.body.policyVersion !== effectivePolicyVersion(legalSettings))
      fail("Las políticas cambiaron. Revisa y acepta la versión actual.", 409);
    const h = await bcrypt.hash(password, 12);
    const q = await pool.query(
      `INSERT INTO usuarios(nombre,apellido,email,password_hash,consentimiento) VALUES($1,$2,$3,$4,$5) RETURNING id,nombre,apellido,email,rol AS role`,
      [
        nombre.trim(),
        apellido.trim(),
        email.trim().toLowerCase(),
        h,
        {
          version: effectivePolicyVersion(legalSettings),
          at: new Date().toISOString(),
          settings: legalSettings,
        },
      ],
    );
    res
      .status(201)
      .json({
        user: q.rows[0],
        message: "Cuenta creada. Ya puedes iniciar sesión.",
      });
  }),
);
app.post(
  ["/api/login", "/api/admin/login"],
  authLimit,
  wrap(async (req, res) => {
    const expectedRole = req.path === "/api/admin/login" ? "admin" : "client";
    if (portalRole(req) !== expectedRole) fail("Acceso no permitido.", 403);
    const { email, password } = req.body;
    if (
      !emailOK(email) ||
      typeof password !== "string" ||
      Buffer.byteLength(password) > 72
    )
      fail("Correo o contraseña incorrectos.", 401);
    const normalizedEmail = email.trim().toLowerCase();
    // Persistent, atomic attempt budgets shared across instances and restarts.
    // Account-wide budget prevents rotating IPs from bypassing the limit.
    const budgets = expectedRole === "admin"
      ? [[hash("admin:ip:"+req.ip), 6, 900],
         [hash("admin:account:"+normalizedEmail), 3, 1800],
         [hash("admin:daily:"+normalizedEmail), 9, 86400]]
      : [[hash("client:account:"+normalizedEmail), 10, 900],
         [hash("client:ip:"+req.ip), 40, 900]];
    for (const [key, limit, seconds] of budgets) {
      const result = await pool.query(
        `INSERT INTO login_failures(key,attempts,until_at)
          VALUES($1,1,NOW()+$3::int*INTERVAL '1 second')
          ON CONFLICT(key) DO UPDATE SET
            attempts=CASE WHEN login_failures.until_at<=NOW() THEN 1 ELSE login_failures.attempts+1 END,
            until_at=CASE WHEN login_failures.until_at<=NOW() THEN NOW()+$3::int*INTERVAL '1 second' ELSE login_failures.until_at END
          WHERE login_failures.until_at<=NOW() OR login_failures.attempts<$2
          RETURNING attempts`, [key,limit,seconds]);
      if (!result.rowCount) {
        const lock = await pool.query("SELECT GREATEST(1,CEIL(EXTRACT(EPOCH FROM until_at-NOW()))) AS seconds FROM login_failures WHERE key=$1",[key]);
        res.setHeader("Retry-After", String(lock.rows[0]?.seconds || seconds));
        fail("Demasiados intentos. Espera antes de volver a iniciar sesión.",429);
      }
    }
    const q = await pool.query("SELECT * FROM usuarios WHERE LOWER(email)=$1", [normalizedEmail]);
    const u = q.rows[0];
    // Dummy hash for unknown accounts reduces timing-based account discovery.
    const valid = await bcrypt.compare(password, u?.password_hash || "$2b$12$LQv3c1yqBWVHxkd0LHAkCOYz6TtxpD1xqZVg6YqQ3Z4QZ5QZ5QZ5K");
    if (!u || !valid || u.rol !== expectedRole)
      fail("Correo o contraseña incorrectos.",401);
    await pool.query("DELETE FROM login_failures WHERE key = ANY($1::text[])", [expectedRole === "admin" ? [budgets[1][0], budgets[2][0]] : [budgets[0][0]]]);
    const token = randomBytes(32).toString("hex");
    if (expectedRole === "admin") {
      const db = await pool.connect();
      try {
        await db.query("BEGIN");
        await db.query("SELECT id FROM usuarios WHERE id=$1 FOR UPDATE",[u.id]);
        const day = await db.query("SELECT (NOW() AT TIME ZONE 'America/Merida')::date::text AS day");
        const key = hash("admin:success:"+u.id+":"+day.rows[0].day);
        const count = await db.query(`INSERT INTO login_failures(key,attempts,until_at)
          VALUES($1,1,((NOW() AT TIME ZONE 'America/Merida')::date+1)::timestamp AT TIME ZONE 'America/Merida')
          ON CONFLICT(key) DO UPDATE SET attempts=login_failures.attempts+1
          WHERE login_failures.attempts<13 RETURNING attempts`,[key]);
        if (!count.rowCount) fail("Límite diario de accesos alcanzado.",429);
        await db.query("DELETE FROM sesiones WHERE usuario_id=$1",[u.id]);
        await db.query("INSERT INTO sesiones(token_hash,usuario_id,vence_en) VALUES($1,$2,NOW()+INTERVAL '2 hours')",[hash(token),u.id]);
        await db.query("COMMIT");
      } catch(e) { await db.query("ROLLBACK"); throw e; } finally { db.release(); }
      cookie(req,res,token,7200);
      return res.json({user:{id:u.id,nombre:u.nombre,apellido:u.apellido,email:u.email,role:u.rol}});
    }
    await pool.query("DELETE FROM sesiones WHERE vence_en<=NOW()");
    if (req.sessionHash)
      await pool.query("DELETE FROM sesiones WHERE token_hash=$1", [
        req.sessionHash,
      ]);
    await pool.query(
      "INSERT INTO sesiones(token_hash,usuario_id,vence_en) VALUES($1,$2,NOW()+$3::interval)",
      [hash(token), u.id, expectedRole === "admin" ? "2 hours" : "1 day"],
    );
    cookie(req, res, token, expectedRole === "admin" ? 7200 : 86400);
    res.json({
      user: {
        id: u.id,
        nombre: u.nombre,
        apellido: u.apellido,
        email: u.email,
        role: u.rol,
      },
    });
  }),
);
// Optional email delivery pilot; never changes credentials or login requirements.
const gmailReady = () => Boolean(process.env.GMAIL_USER && process.env.GMAIL_CLIENT_ID && process.env.GMAIL_CLIENT_SECRET && process.env.GMAIL_REFRESH_TOKEN);
const mailReady = () => gmailReady() || Boolean(process.env.RESEND_API_KEY && process.env.SECURITY_MAIL_FROM && process.env.SECURITY_CODE_SECRET?.length >= 32);
const codeDigest = (key,code) => createHmac("sha256",process.env.SECURITY_CODE_SECRET?.length >= 32 ? process.env.SECURITY_CODE_SECRET : createHmac("sha256",process.env.GMAIL_CLIENT_SECRET).update("nenufares:email-test:"+process.env.GMAIL_REFRESH_TOKEN).digest()).update(key+":"+code).digest("hex");
async function gmailAccessToken() {
  const client_id = process.env.GMAIL_CLIENT_ID.trim();
  const client_secret = process.env.GMAIL_CLIENT_SECRET.trim();
  const refresh_token = process.env.GMAIL_REFRESH_TOKEN.trim();
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({client_id, client_secret, refresh_token, grant_type: "refresh_token"}),
    signal: AbortSignal.timeout(10000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data?.access_token) {
    const known = ["invalid_client", "invalid_grant", "unauthorized_client", "invalid_request", "invalid_scope", "access_denied", "temporarily_unavailable"];
    const reason = known.includes(data?.error) ? data.error : "unknown";
    console.error("[gmail] OAuth failed", response.status, reason);
    if (!client_id.endsWith(".apps.googleusercontent.com")) console.warn("[gmail] Check client ID format");
    if (!refresh_token.startsWith("1/")) console.warn("[gmail] Check refresh token format");
    if (!client_secret.startsWith("GOCSPX-")) console.warn("[gmail] Check client secret format");
    fail("No se pudo autorizar Gmail.", 502);
  }
  if (typeof data.scope === "string" && !data.scope.split(/\s+/).some(scope =>
    ["https://www.googleapis.com/auth/gmail.send", "https://www.googleapis.com/auth/gmail.compose",
     "https://www.googleapis.com/auth/gmail.modify", "https://mail.google.com/"].includes(scope)
  )) console.warn("[gmail] Missing Gmail send permission");
  return data.access_token;
}

function recoveryLink(role) {
  const base = process.env.RENDER_EXTERNAL_URL || origin;
  const url = new URL(role === "admin" ? "/gestion-privada" : "/", base);
  url.searchParams.set("recuperar", "1");
  return url.href;
}

function recoveryHtml(code, link) {
  if (!/^\d{6}$/.test(String(code))) throw new Error("Código inválido");
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#eef3ee;font-family:Arial,sans-serif;color:#193e35">
<div style="display:none;max-height:0;overflow:hidden">Usa tu código para elegir una nueva contraseña. Tienes cinco minutos.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:500px;background:#fffefa;border-radius:20px;overflow:hidden">
<tr><td align="center" bgcolor="#103f37" style="padding:24px;color:#fffefa;border-radius:20px 20px 0 0">
<div style="font-size:28px">🪷</div><div style="font:28px Georgia,serif;margin-top:6px">Nenúfares</div>
<div style="font-size:10px;letter-spacing:4px;color:#cde6d4;margin-top:5px">EN EL JARDÍN</div></td></tr>
<tr><td align="center" style="padding:28px 22px">
<h1 style="font:normal 26px/1.25 Georgia,serif;margin:0 0 12px">Recupera tu contraseña</h1>
<p style="font-size:16px;line-height:1.5;margin:0 0 20px">Copia el código y toca el botón para crear tu nueva contraseña. Si se cerró la página, puedes abrirla de nuevo desde aquí.</p>
<div style="background:#e5f2e9;border:1px solid #c6e1d1;border-radius:14px;padding:18px 4px;color:#103f37">
<div style="font-size:11px;letter-spacing:2px;font-weight:bold">TU CÓDIGO</div>
<div dir="ltr" style="font:bold 32px/1.6 monospace;letter-spacing:4px">${code}</div>
<div style="font-size:14px">Válido durante <b>5 minutos</b></div></div>
<a href="${link}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background:#103f37;color:#ffffff;border:1px solid #729b87;border-radius:28px;padding:15px 26px;margin-top:20px;text-decoration:none;font:bold 16px Arial,sans-serif">Ingresar mi código</a>
<p style="font-size:14px;line-height:1.6;margin:20px 0 0;color:#48665c"><b>No compartas este código con nadie.</b><br>Si no solicitaste el cambio, ignora este correo. Tu contraseña seguirá igual.</p>
</td></tr></table></td></tr></table></body></html>`;
}

function gmailMessage(sender, target, subject, body, html) {
  const encode = value => Buffer.from(value).toString("base64");
  const boundary = "nenufares_" + randomBytes(16).toString("hex");
  const part = (type, value) => [
    "Content-Type: text/" + type + "; charset=UTF-8",
    "Content-Transfer-Encoding: base64", "",
    encode(value).match(/.{1,76}/g).join("\r\n")
  ];
  const lines = [
    "From: =?UTF-8?B?" + encode("Nenúfares en el Jardín") + "?= <" + sender + ">",
    "To: " + target, "Subject: =?UTF-8?B?" + encode(subject) + "?=",
    "MIME-Version: 1.0", "Content-Language: es"
  ];
  if (html) {
    lines.push('Content-Type: multipart/alternative; boundary="' + boundary + '"', "",
      "--" + boundary, ...part("plain", body), "--" + boundary, ...part("html", html), "--" + boundary + "--", "");
  } else lines.push(...part("plain", body));
  return Buffer.from(lines.join("\r\n")).toString("base64url");
}

async function sendSecurityTest(target, code, recovery = false, role = "client", change = false) {
  const link = recovery ? recoveryLink(role) : undefined;
  const subject = change ? "Nenúfares | Confirma tu nuevo correo" : recovery ? "Nenúfares | Recuperación de contraseña" : "Nenúfares | Código de prueba";
  const body = change ? "Tu código para cambiar el correo de administración es "+code+". Vence en 5 minutos. Si no lo solicitaste, ignora este mensaje." : recovery ? "Tu código de recuperación es "+code+". Caduca en 5 minutos.\n\nIngresar mi código: "+link+"\n\nSi no lo solicitaste, ignora este correo." : "Tu código de prueba es "+code+". Caduca en 5 minutos. No modifica tus credenciales.";
  const html = change ? `<div style="max-width:480px;margin:auto;text-align:center;font-family:Arial,sans-serif;color:#12473c;background:#f5faf6;padding:24px"><h2>🪷 Nenúfares en el Jardín</h2><h1>Confirma tu nuevo correo</h1><p>En Seguridad de la cuenta, escribe este código para cambiar el correo de administración.</p><div style="background:#104136;color:white;padding:20px;font-size:32px;letter-spacing:6px;border-radius:12px">${code}</div><p>Válido durante 5 minutos. No compartas el código.</p><p>Si no solicitaste el cambio, ignora este mensaje.</p></div>` : recovery ? recoveryHtml(code, link) : undefined;
  if (gmailReady()) {
    const sender = process.env.GMAIL_USER.trim();
    const safeAddress = value => emailOK(value) && !/[\r\n<>(),;:"\\]/.test(value);
    if (!safeAddress(sender) || !safeAddress(target)) fail("Dirección de correo inválida.",400);
    const access_token = await gmailAccessToken();
    const raw = gmailMessage(sender, target, subject, body, html);
    const response = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send",{method:"POST",headers:{Authorization:"Bearer "+access_token,"Content-Type":"application/json"},body:JSON.stringify({raw}),signal:AbortSignal.timeout(10000)});
    if (!response.ok) { const detail=await response.json().catch(()=>({})); console.error("[gmail] send failed",response.status,String(detail.error?.status||"unknown").replace(/[^a-z_]/gi,"").slice(0,60)); fail("No se pudo enviar el correo por Gmail.",502); }
    console.info("[gmail] message accepted");
    return;
  }
  const response=await fetch("https://api.resend.com/emails",{method:"POST",headers:{Authorization:"Bearer "+process.env.RESEND_API_KEY,"Content-Type":"application/json"},body:JSON.stringify({from:process.env.SECURITY_MAIL_FROM,to:[target],subject,text:body,html}),signal:AbortSignal.timeout(10000)});
  if(!response.ok) fail("No se pudo enviar el código.",502);
}

app.post("/api/password/forgot",authLimit,wrap(async(req,res)=>{
  console.info("[recovery] request",portalRole(req),"gmail configured:",gmailReady());
  if(!mailReady()) fail("Correo no configurado.",503);
  if(!emailOK(req.body?.email)) fail("Correo inválido.");
  const email=req.body.email.trim().toLowerCase(), role=portalRole(req);
  const key=hash("password-reset:"+role+":"+email);
  const budget=await pool.query("INSERT INTO login_failures(key,attempts,until_at) VALUES($1,1,NOW()+INTERVAL '1 hour') ON CONFLICT(key) DO UPDATE SET attempts=CASE WHEN login_failures.until_at<=NOW() THEN 1 ELSE login_failures.attempts+1 END,until_at=CASE WHEN login_failures.until_at<=NOW() THEN NOW()+INTERVAL '1 hour' ELSE login_failures.until_at END WHERE login_failures.until_at<=NOW() OR login_failures.attempts<3 RETURNING attempts",[hash("reset-budget:"+key)]);
  if(!budget.rowCount) fail("Espera antes de solicitar otro código.",429);
  const u=(await pool.query("SELECT id,email FROM usuarios WHERE LOWER(email)=$1 AND rol=$2",[email,role])).rows[0];
  if(u){
    const code=String(randomInt(100000,1000000));
    const q=await pool.query("INSERT INTO admin_email_tests(key,digest,attempts,sent_at,expires_at) VALUES($1,$2,0,NOW(),NOW()+INTERVAL '5 minutes') ON CONFLICT(key) DO UPDATE SET digest=EXCLUDED.digest,attempts=0,sent_at=NOW(),expires_at=EXCLUDED.expires_at WHERE admin_email_tests.sent_at<NOW()-INTERVAL '60 seconds' RETURNING key",[key,codeDigest(key+":"+u.id,code)]);
    if(q.rowCount) { try { await sendSecurityTest(u.email,code,true,role); } catch(e) { await pool.query("DELETE FROM admin_email_tests WHERE key=$1 AND digest=$2",[key,codeDigest(key+":"+u.id,code)]); await pool.query("UPDATE login_failures SET attempts=GREATEST(0,attempts-1) WHERE key=$1",[hash("reset-budget:"+key)]); console.error("[recovery] delivery failed",e.status||500); throw e; } } else console.info("[recovery] resend cooldown");
  }
  if(!u) console.info("[recovery] no matching account");
  res.json({message:"Si el correo está registrado, recibirás un código de recuperación."});
}));
app.post("/api/password/reset",authLimit,wrap(async(req,res)=>{
  if(!mailReady()) fail("Correo no configurado.",503);
  const {email,code,password}=req.body||{},role=portalRole(req);
  if(!emailOK(email)||typeof code!=="string"||!/^\d{6}$/.test(code)||typeof password!=="string"||password.length<(role==="admin"?12:8)||Buffer.byteLength(password)>72) fail("Revisa el código y la nueva contraseña.");
  const normalized=email.trim().toLowerCase(),key=hash("password-reset:"+role+":"+normalized);
  const db=await pool.connect();
  let valid=false;
  try{
    await db.query("BEGIN");
    const u=(await db.query("SELECT id FROM usuarios WHERE LOWER(email)=$1 AND rol=$2 FOR UPDATE",[normalized,role])).rows[0];
    if(u){
      const q=await db.query("UPDATE admin_email_tests SET attempts=attempts+1,expires_at=CASE WHEN digest=$2 THEN NOW() ELSE expires_at END WHERE key=$1 AND expires_at>NOW() AND attempts<3 RETURNING digest=$2 AS valid",[key,codeDigest(key+":"+u.id,code)]);
      valid=Boolean(q.rows[0]?.valid);
      if(valid){
        await db.query("UPDATE usuarios SET password_hash=$1 WHERE id=$2",[await bcrypt.hash(password,12),u.id]);
        await db.query("DELETE FROM sesiones WHERE usuario_id=$1",[u.id]);
        // A verified password reset clears only this account’s login budgets.
        // IP limits and password-recovery limits remain in force.
        const accountKeys = role === "admin"
          ? [hash("admin:account:"+normalized),hash("admin:daily:"+normalized)]
          : [hash("client:account:"+normalized)];
        await db.query("DELETE FROM login_failures WHERE key=ANY($1::text[])",[accountKeys]);
      }
    }
    await db.query("COMMIT");
  }catch(e){await db.query("ROLLBACK");throw e;}finally{db.release();}
  if(!valid) fail("Código incorrecto, vencido o agotado.");
  cookie(req,res,"",0);
  res.json({message:"Contraseña actualizada correctamente."});
}));
app.get("/api/admin/account/email-status",admin,(req,res)=>res.json({configured:mailReady(),required:true}));
app.post(["/api/admin/account/email-test", "/api/admin/account/email-change"],admin,authLimit,wrap(async(req,res)=>{
  if(!mailReady()) fail("El servicio de correo todavía no está configurado.",503);
  const {currentPassword,email}=req.body||{};
  if(typeof currentPassword!=="string" || Buffer.byteLength(currentPassword)>72 || !emailOK(email)) fail("Datos inválidos.");
  const u=(await pool.query("SELECT email,password_hash FROM usuarios WHERE id=$1 AND rol='admin'",[req.user.id])).rows[0];
  if(!u || !(await bcrypt.compare(currentPassword,u.password_hash))) fail("Contraseña actual incorrecta.",401);
  const change = req.path.endsWith("/email-change");
  const target = email.trim().toLowerCase();
  if (change === (target === u.email.toLowerCase()))
    fail(change ? "Escribe un correo distinto del actual." : "Solo puedes probar tu correo actual.");
  const key = hash((change ? "mail-change:" : "mail-test:") + req.user.id);
  const code = String(randomInt(100000,1000000));
  const digest = codeDigest(change ? key + ":" + req.sessionHash + ":" + target : key, code);
  const db=await pool.connect();
  try{
    await db.query("BEGIN");
    await db.query("SELECT id FROM usuarios WHERE id=$1 FOR UPDATE",[req.user.id]);
    if (change && (await db.query("SELECT 1 FROM usuarios WHERE lower(email)=$1",[target])).rowCount)
      fail("Ese correo ya está registrado.",409);
    const budget=await db.query(`INSERT INTO login_failures(key,attempts,until_at) VALUES($1,1,NOW()+INTERVAL '1 hour') ON CONFLICT(key) DO UPDATE SET attempts=CASE WHEN login_failures.until_at<=NOW() THEN 1 ELSE login_failures.attempts+1 END,until_at=CASE WHEN login_failures.until_at<=NOW() THEN NOW()+INTERVAL '1 hour' ELSE login_failures.until_at END WHERE login_failures.until_at<=NOW() OR login_failures.attempts<3 RETURNING attempts`,[hash((change ? "mail-change-budget:" : "mail-budget:")+req.user.id)]);
    if(!budget.rowCount) fail("Máximo de tres envíos por hora.",429);
    const old=(await db.query("SELECT sent_at FROM admin_email_tests WHERE key=$1",[key])).rows[0];
    if(old && Date.now()-new Date(old.sent_at).getTime()<60000) fail("Espera 60 segundos antes de reenviar.",429);
    await db.query(`INSERT INTO admin_email_tests(key,digest,attempts,sent_at,expires_at) VALUES($1,$2,0,NOW(),NOW()+INTERVAL '5 minutes') ON CONFLICT(key) DO UPDATE SET digest=EXCLUDED.digest,attempts=0,sent_at=NOW(),expires_at=EXCLUDED.expires_at`,[key,digest]);
    await db.query("COMMIT");
  }catch(e){await db.query("ROLLBACK");throw e;}finally{db.release();}
  try {
    await sendSecurityTest(target, code, false, "admin", change);
  } catch (error) {
    await pool.query("DELETE FROM admin_email_tests WHERE key=$1 AND digest=$2",[key,digest]);
    throw error;
  }
  res.json({success:true});
}));
app.post("/api/admin/account/email-test/verify",admin,authLimit,wrap(async(req,res)=>{
  if(!mailReady()) fail("Correo no configurado.",503);
  const code=req.body?.code;
  if(typeof code!=="string" || !/^\d{6}$/.test(code)) fail("Introduce seis dígitos.");
  const key=hash("mail-test:"+req.user.id);
  const result=await pool.query(`UPDATE admin_email_tests SET attempts=attempts+1,expires_at=CASE WHEN digest=$2 THEN NOW() ELSE expires_at END WHERE key=$1 AND expires_at>NOW() AND attempts<3 RETURNING digest=$2 AS valid`,[key,codeDigest(key,code)]);
  if(!result.rows[0]?.valid) fail("Código incorrecto, vencido o agotado.",400);
  res.json({success:true});
}));
app.get("/api/admin/account/sessions",admin,wrap(async(req,res)=>{
 const q=await pool.query("SELECT vence_en,token_hash=$2 AS current FROM sesiones WHERE usuario_id=$1 AND vence_en>NOW()",[req.user.id,req.sessionHash]);
 res.json({sessions:q.rows});
}));
app.put("/api/admin/account", admin, authLimit, wrap(async (req,res) => {
  const { currentPassword, email, newPassword } = req.body || {};
  if (typeof currentPassword !== "string" || Buffer.byteLength(currentPassword)>72 ||
      !emailOK(email) || (newPassword && (typeof newPassword !== "string" || newPassword.length<12 || Buffer.byteLength(newPassword)>72)))
    fail("Revisa el correo y las contraseñas. La nueva debe tener al menos 12 caracteres.",400);
  const db=await pool.connect();
  try {
    await db.query("BEGIN");
    const u=(await db.query("SELECT email,password_hash FROM usuarios WHERE id=$1 AND rol='admin' FOR UPDATE",[req.user.id])).rows[0];
    if (!u || !(await bcrypt.compare(currentPassword,u.password_hash))) fail("Contraseña actual incorrecta.",401);
    const normalized=email.trim().toLowerCase();
    if (normalized===u.email.toLowerCase() && !newPassword) fail("No hay cambios.",400);
    if (normalized !== u.email.toLowerCase()) {
      const code = req.body.code;
      if (!mailReady()) fail("Servicio de correo no disponible.",503);
      if (typeof code !== "string" || !/^\d{6}$/.test(code))
        fail("Introduce el código de seis dígitos enviado al nuevo correo.");
      const key = hash("mail-change:" + req.user.id);
      const digest = codeDigest(key + ":" + req.sessionHash + ":" + normalized, code);
      const attempt = await db.query(
        "UPDATE admin_email_tests SET attempts=attempts+1 WHERE key=$1 AND expires_at>clock_timestamp() AND attempts<3 RETURNING digest=$2 AS valid",
        [key,digest]
      );
      if (!attempt.rows[0]?.valid) {
        // Preserve the attempt counter without changing the account.
        await db.query("COMMIT");
        return res.status(400).json({message:"Código incorrecto, vencido o sin intentos disponibles. Revisa el correo o solicita otro código."});
      }
      await db.query("DELETE FROM admin_email_tests WHERE key=$1",[key]);
    }
    const passwordHash=newPassword ? await bcrypt.hash(newPassword,12) : u.password_hash;
    await db.query("UPDATE usuarios SET email=$1,password_hash=$2 WHERE id=$3",[normalized,passwordHash,req.user.id]);
    await db.query("DELETE FROM sesiones WHERE usuario_id=$1",[req.user.id]);
    await db.query("COMMIT");
  } catch(e) { await db.query("ROLLBACK"); throw e; } finally {db.release();}
  cookie(req,res,"",0);
  res.json({success:true});
}));
app.get("/api/me", (req, res) => res.json({ user: req.user || null }));
app.post(
  "/api/logout",
  wrap(async (req, res) => {
    if (req.sessionHash)
      await pool.query("DELETE FROM sesiones WHERE token_hash=$1", [
        req.sessionHash,
      ]);
    cookie(req, res, "", 0);
    res.json({ success: true });
  }),
);
app.get(
  "/api/address",
  signedIn,
  wrap(async (req, res) =>
    res.json(
      (
        await pool.query("SELECT direccion FROM usuarios WHERE id=$1", [
          req.user.id,
        ])
      ).rows[0].direccion,
    ),
  ),
);
app.put(
  "/api/address",
  signedIn,
  wrap(async (req, res) => {
    const a = {};
    for (const k of ["street", "colony", "city", "zip"]) {
      if (typeof req.body[k] !== "string" || req.body[k].length > 200)
        fail("Dirección inválida.");
      a[k] = req.body[k].trim();
    }
    await pool.query("UPDATE usuarios SET direccion=$1 WHERE id=$2", [
      a,
      req.user.id,
    ]);
    res.json(a);
  }),
);
const product = productRow;
const eventCalendarDate = (date) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Merida", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date(date)).map(part => [part.type, part.value]));
  return parts.year+"-"+parts.month+"-"+parts.day;
};
const event = (r) => {
  const localDate = eventCalendarDate(r.inicio);
  const [year, month, day] = localDate.split("-");
  return {
  ...r.datos,
  date: r.datos?.date || localDate,
  finished: r.fin ? new Date(r.fin) <= new Date() : localDate < eventCalendarDate(new Date()),
  day: String(Number(day)),
  month: [
    "ENE",
    "FEB",
    "MAR",
    "ABR",
    "MAY",
    "JUN",
    "JUL",
    "AGO",
    "SEP",
    "OCT",
    "NOV",
    "DIC",
  ][Number(month)-1],
  year,
  id: Number(r.id),
  title: r.titulo,
  description: r.descripcion || "",
  badge: r.tipo,
  location: r.ubicacion,
  image: r.imagen_url,
  numericPrice: Number(r.precio),
  price: Number(r.precio) === 0 ? "Gratis" : `$${r.precio} MXN`,
  capacity: r.capacidad === null ? "Entrada libre" : r.capacidad,
  remaining:
    r.capacidad === null
      ? null
      : Math.max(0, r.capacidad - Number(r.reservados || 0)),
  };
};
const supplier = (r) => ({
  id: Number(r.id),
  name: r.nombre,
  contactPerson: r.persona_contacto || "",
  phone: r.telefono || "",
  email: r.email || "",
  category: r.categoria || "",
  address: r.direccion || "",
  image: r.imagen_logo || "",
});
async function catalog(db = pool) {
  const [p, e] = await Promise.all([
    db.query("SELECT * FROM productos WHERE activo ORDER BY id"),
    db.query(
      "SELECT e.*,(SELECT COALESCE(SUM(lugares),0) FROM reservas r WHERE r.evento_id=e.id) AS reservados FROM eventos e WHERE activo ORDER BY inicio",
    ),
  ]);
  return { products: p.rows.map(product), events: e.rows.map(event) };
}
app.get(
  "/api/catalog",
  wrap(async (req, res) => res.json(await catalog())),
);
const states = {
  pendiente: "Pendiente",
  procesando: "Procesando",
  enviado: "Enviado",
  entregado: "Entregado",
  cancelado: "Cancelado",
};
async function orders(user) {
  const q = await pool.query(
    `SELECT p.*,COALESCE((SELECT json_agg(json_build_object('id',d.producto_id,'title',d.titulo_producto,'quantity',d.cantidad,'price',d.precio_unitario)) FROM pedido_detalles d WHERE d.pedido_id=p.id),'[]'::json) AS items FROM pedidos p WHERE ($1::bigint IS NULL OR (usuario_id=$1 AND NOT p.oculto_cliente)) ORDER BY p.id DESC`,
    [user],
  );
  return q.rows.map((r) => ({
    ...r.datos,
    id: String(r.id),
    customerName: r.nombre_cliente,
    customerEmail: r.email_cliente,
    status: states[r.estado],
    total: Number(r.total),
    date: new Date(r.creado_en).toLocaleDateString("es-MX"),
    items: r.items,
  }));
}
app.get(
  "/api/orders",
  signedIn,
  wrap(async (req, res) =>
    res.json(await orders(req.user.role === "admin" ? null : req.user.id)),
  ),
);

// Endpoints de avisos históricos conservados por compatibilidad. La tienda ya
// no genera avisos para citas ni envíos: su estado se consulta en Mis pedidos.
app.get("/api/notifications", signedIn, wrap(async (req, res) => {
  const result = await pool.query(
    `SELECT id,pedido_id AS "orderId",tipo AS type,titulo AS title,
            mensaje AS message,creado_en AS "createdAt",leido_en AS "readAt"
     FROM customer_notifications
     WHERE usuario_id=$1 ORDER BY creado_en DESC,id DESC LIMIT 100`,
    [req.user.id],
  );
  res.json(result.rows);
}));
app.post("/api/notifications/:id/read", signedIn, wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) fail("Aviso inválido.");
  const result = await pool.query(
    "UPDATE customer_notifications SET leido_en=COALESCE(leido_en,NOW()) WHERE id=$1 AND usuario_id=$2 RETURNING id",
    [id, req.user.id],
  );
  if (!result.rowCount) fail("Aviso no encontrado.", 404);
  res.json({ success: true });
}));

// Cada modalidad que forma parte de una compra se gestiona por separado:
// una misma orden puede combinar recolección y una o más paqueterías.
app.post("/api/admin/orders/:id/delivery", admin, wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) fail("Pedido inválido.");
  const { methodId } = req.body || {};
  if (typeof methodId !== "string" || methodId.length > 80)
    fail("Selecciona un método válido del pedido.");
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const current = await db.query(
      "SELECT id,usuario_id,estado,datos FROM pedidos WHERE id=$1 FOR UPDATE",
      [id],
    );
    if (!current.rowCount) fail("Pedido no encontrado.", 404);
    const row = current.rows[0];
    if (row.datos?.paymentStatus !== "approved")
      fail("Primero debe confirmarse el pago del pedido.", 409);
    if (row.estado === "cancelado" || row.datos?.shippingCancelled)
      fail("No puedes actualizar una entrega cancelada.", 409);
    if (row.estado === "entregado")
      fail("El pedido ya está entregado.", 409);
    const methods = orderDeliveryMethods(row.datos);
    if (!methods.some(method => method.id === methodId))
      fail("Este pedido no incluye el método seleccionado.");
    if (methodId === "air")
      fail("El envío aéreo está deshabilitado.");
    const delivery = row.datos?.delivery && typeof row.datos.delivery === "object"
      ? { ...row.datos.delivery } : {};
    const now = new Date().toISOString();
    let changed = false;
    if (methodId === "pickup") {
      const { pickupDate, pickupTime, pickupNote = "", collected = false } = req.body || {};
      if (typeof pickupDate !== "string" || typeof pickupTime !== "string" ||
          typeof pickupNote !== "string" || pickupNote.length > 500 ||
          typeof collected !== "boolean")
        fail("Revisa la fecha, hora e indicaciones de recolección.");
      if (!new RegExp("^[0-9]{4}-[0-9]{2}-[0-9]{2}$").test(pickupDate) ||
          !new RegExp("^([01][0-9]|2[0-3]):[0-5][0-9]$").test(pickupTime))
        fail("Indica una fecha y una hora válidas.");
      const localAppointment = new Date(pickupDate + "T" + pickupTime + ":00-06:00");
      const calendarDate = new Date(pickupDate + "T12:00:00Z");
      if (Number.isNaN(localAppointment.getTime()) ||
          Number.isNaN(calendarDate.getTime()) ||
          calendarDate.toISOString().slice(0, 10) !== pickupDate)
        fail("La fecha de recolección no es válida.");
      const previous = delivery.pickup || {};
      if (!collected && localAppointment.getTime() <= Date.now())
        fail("La fecha de recolección debe ser futura.");
      if (collected && !previous.pickupDate)
        fail("Primero debes programar la recolección.", 409);
      if (previous.collected && !collected)
        fail("No es posible revertir una recolección completada.", 409);
      const next = {
        pickupDate, pickupTime, pickupNote: pickupNote.trim(), collected,
        updatedAt: previous.updatedAt || now,
      };
      changed = previous.pickupDate !== next.pickupDate ||
        previous.pickupTime !== next.pickupTime ||
        (previous.pickupNote || "") !== next.pickupNote ||
        Boolean(previous.collected) !== collected;
      if (changed) next.updatedAt = now;
      delivery.pickup = next;
    } else {
      if (!["local", "national"].includes(deliveryType(methodId)))
        fail("Este método de envío no se puede actualizar.");
      const { stage, trackingNumber = "", shippingNote = "" } = req.body || {};
      if (!shipmentSteps.some(step => step.id === stage) ||
          typeof trackingNumber !== "string" || trackingNumber.length > 120 ||
          typeof shippingNote !== "string" || shippingNote.length > 500)
        fail("Revisa el estado, número de guía y observaciones.");
      const shipments = delivery.shipments && typeof delivery.shipments === "object"
        ? { ...delivery.shipments } : {};
      const previous = shipments[methodId] || {};
      const currentStage = shipmentStage({ ...row.datos, delivery }, methodId);
      const currentIndex = shipmentSteps.findIndex(step => step.id === currentStage);
      const newIndex = shipmentSteps.findIndex(step => step.id === stage);
      if (newIndex < currentIndex || newIndex > currentIndex + 1)
        fail("Avanza únicamente al siguiente estado de entrega.", 409);
      const next = {
        stage, trackingNumber: trackingNumber.trim(), shippingNote: shippingNote.trim(),
        updatedAt: previous.updatedAt || now,
      };
      changed = previous.stage !== next.stage ||
        (previous.trackingNumber || "") !== next.trackingNumber ||
        (previous.shippingNote || "") !== next.shippingNote;
      if (changed) next.updatedAt = now;
      shipments[methodId] = next;
      delivery.shipments = shipments;
    }
    if (changed) {
      const fullyDelivered = methods.every(method =>
        method.id === "pickup"
          ? delivery.pickup?.collected === true
          : delivery.shipments?.[method.id]?.stage === "entregado"
      );
      const anyTransport = Object.values(delivery.shipments || {}).some(s =>
        ["paqueteria","camino","entregado"].includes(s?.stage)
      );
      const nextStatus = fullyDelivered ? "entregado" : anyTransport ? "enviado" : "procesando";
      await db.query(
        "UPDATE pedidos SET estado=$1,datos=jsonb_set(datos,'{delivery}',$2::jsonb,true) WHERE id=$3",
        [nextStatus, JSON.stringify(delivery), id],
      );
      await db.query(
        "INSERT INTO commerce_audit(actor,accion,referencia) VALUES($1,$2,$3)",
        [req.user.id, "actualizar_entrega", String(id) + ":" + methodId],
      );
    }
    await db.query("COMMIT");
    res.json({ success: true, changed });
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}));

// "Eliminar" en la cuenta solo oculta un pedido entregado al comprador.
// El pedido y sus registros siguen visibles para el administrador.
app.post(
  "/api/my-orders/:id/hide",
  signedIn,
  wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) fail("Pedido no válido.");
    const result = await pool.query(
      "UPDATE pedidos SET oculto_cliente=TRUE WHERE id=$1 AND usuario_id=$2 AND estado='entregado' AND oculto_cliente=FALSE RETURNING id",
      [id, req.user.id],
    );
    if (!result.rowCount) fail("Solo puedes eliminar de tu lista pedidos entregados que aún estén visibles.", 409);
    res.json({ success: true });
  }),
);

app.post(
  "/api/admin/orders/:id/cancel-shipment",
  admin,
  wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1)
      fail("Pedido inválido.");
    // Cancel only the shipment inside this shop. This does not issue a refund
    // or cancel transportation already dispatched by an external carrier.
    const result = await pool.query(
      "UPDATE pedidos SET datos=jsonb_set(datos,'{shippingCancelled}','true'::jsonb,true) WHERE id=$1 AND datos->>'paymentStatus'='approved' AND estado NOT IN ('cancelado','entregado') AND COALESCE((datos->>'shippingCancelled')::boolean,false)=false RETURNING id",
      [id],
    );
    if (!result.rowCount)
      fail("El envío no se puede cancelar desde este panel. Comprueba el estado del pedido.", 409);
    await pool.query(
      "INSERT INTO commerce_audit(actor,accion,referencia) VALUES($1,$2,$3)",
      [req.user.id, "envio_cancelado", String(id)],
    );
    res.json({ success: true });
  }),
);

// Public directory: only names and categories; never expose private contact information.
app.get(
  "/api/public-suppliers",
  wrap(async (req, res) => {
    const q = await pool.query(
      "SELECT id,nombre AS name,categoria AS category,COALESCE(imagen_logo,'') AS image FROM proveedores ORDER BY id"
    );
    res.json(q.rows.map(r => ({ id: Number(r.id), name: r.name, category: r.category || "", image: r.image || "" })));
  }),
);
app.get(
  "/api/suppliers",
  admin,
  wrap(async (req, res) =>
    res.json(
      (await pool.query("SELECT * FROM proveedores ORDER BY id")).rows.map(
        supplier,
      ),
    ),
  ),
);
app.get(
  "/api/attendees",
  admin,
  wrap(async (req, res) => {
    // A reservation can hold multiple independent, single-use QR codes.
    // Keep ticket ordinals and scan timestamps separate; never expose hashes.
    const q = await pool.query(`
      SELECT r.*, e.titulo, e.datos,
        CASE WHEN e.fin IS NOT NULL THEN e.fin <= NOW()
          ELSE (e.inicio AT TIME ZONE 'America/Merida')::date
            < (NOW() AT TIME ZONE 'America/Merida')::date
        END AS evento_finalizado,
        pr.actualizado_en AS comprobante_actualizado_en,
        COALESCE((
          SELECT json_agg(json_build_object(
            'ordinal', t.ordinal, 'scannedAt', t.usado_en
          ) ORDER BY t.ordinal)
          FROM entradas t WHERE t.reserva_id = r.id
        ), '[]'::json) AS entradas_qr
      FROM reservas r
      JOIN eventos e ON e.id = r.evento_id
      LEFT JOIN payment_receipts pr ON pr.payment_id = r.payment_id
      ORDER BY e.inicio, r.creado_en
    `);
    res.json(q.rows.map((r) => {
      const isConfirmed = r.estado === "confirmada";
      const isFree = Number(r.total) === 0;
      const issued = new Map((r.entradas_qr || []).map(t => [Number(t.ordinal), t]));
      const tickets = Array.from({ length: Number(r.lugares) }, (_, index) => {
        const ordinal = index + 1;
        const ticket = issued.get(ordinal);
        const scannedAt = ticket?.scannedAt || null;
        const status = scannedAt ? "Escaneado" :
          !isConfirmed ? "Pendiente de pago" :
          !ticket ? "Sin generar" :
          r.evento_finalizado ? "Evento finalizado (sin escanear)" : "Vigente";
        return { ordinal, status, scannedAt };
      });
      const tally = (status) => tickets.filter(t => t.status === status).length;
      return {
        id: r.id,
        name: r.nombre,
        email: r.email,
        phone: r.telefono,
        eventId: r.evento_id,
        status: r.estado,
        eventTitle: r.titulo,
        date: r.datos?.date || [r.datos?.day, r.datos?.month, r.datos?.year].filter(Boolean).join(" "),
        places: r.lugares,
        totalPaid: `${r.total} MXN · ${isFree ? "gratuito" : r.estado}`,
        reservedAt: r.creado_en,
        // On paid bookings the receipt may be the only available historic evidence.
        // The reservation date is always supplied separately; never mislabel it as payment.
        purchasedAt: isFree ? r.creado_en :
          isConfirmed ? (r.pago_confirmado_en || r.comprobante_actualizado_en || null) : null,
        paymentDateEstimated: !isFree && isConfirmed &&
          !r.pago_confirmado_en && Boolean(r.comprobante_actualizado_en),
        eventFinished: Boolean(r.evento_finalizado),
        tickets,
        scannedCount: tally("Escaneado"),
        validCount: tally("Vigente"),
        finishedCount: tally("Evento finalizado (sin escanear)"),
        notIssuedCount: tally("Sin generar"),
        pendingCount: tally("Pendiente de pago"),
      };
    }));
  }),
);
// Changes are explicit diffs, so a stale administrator view cannot erase new rows.
app.put(
  "/api/manage/:kind",
  admin,
  wrap(async (req, res) => {
    const kind = req.params.kind;
    const allowed = ["events", "suppliers", "orders"];
    if (!allowed.includes(kind)) fail("Módulo no válido.");
    const { upserts = [], deleted = [] } = req.body;
    if (
      !Array.isArray(upserts) ||
      !Array.isArray(deleted) ||
      upserts.length > 500 ||
      deleted.length > 500
    )
      fail("Cambios inválidos.");
    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      await db.query("SELECT pg_advisory_xact_lock(972614)");
      for (const x of upserts) {
        if (!Number.isSafeInteger(Number(x.id)) || Number(x.id) < 1)
          fail("Identificador inválido.");
        if (kind === "orders") {
          const status = Object.keys(states).find(
            (k) => states[k] === x.status,
          );
          if (!status) fail("Estado inválido.");
          const old = await db.query(
            "SELECT estado,datos FROM pedidos WHERE id=$1 FOR UPDATE",
            [x.id],
          );
          if (!old.rowCount) fail("Pedido no encontrado.", 404);
          if (old.rows[0].datos?.shippingCancelled && status !== old.rows[0].estado)
            fail("El envío está cancelado. Contacta al cliente antes de modificar el pedido.");
          if (
            status === "cancelado" &&
            old.rows[0].datos?.paymentStatus === "approved"
          )
            fail("Primero gestiona el reembolso en Mercado Pago.");
          if (
            ["procesando", "enviado", "entregado"].includes(status) &&
            old.rows[0].datos?.paymentStatus !== "approved"
          )
            fail("No se puede despachar un pedido con pago pendiente.");
          if (old.rows[0].estado === "cancelado" && status !== "cancelado")
            fail("Un pedido cancelado no se puede reactivar.");
          if (status === "cancelado" && old.rows[0].estado !== "cancelado") {
            await db.query(
              "UPDATE productos p SET stock=p.stock+d.cantidad FROM (SELECT producto_id,SUM(cantidad)::integer AS cantidad FROM pedido_detalles WHERE pedido_id=$1 GROUP BY producto_id) d WHERE d.producto_id=p.id",
              [x.id],
            );
            for (const line of old.rows[0].datos?.lines || [])
              if (line.packageId)
                await db.query(
                  "UPDATE paquetes SET stock=stock+$1 WHERE id=$2",
                  [line.quantity, line.packageId],
                );
          }
          await db.query("UPDATE pedidos SET estado=$1 WHERE id=$2", [
            status,
            x.id,
          ]);
        } else if (kind === "events") {
          if (
            !text(x.title, 200) ||
            !Number.isFinite(x.numericPrice) ||
            x.numericPrice < 0 ||
            !Number.isInteger(x.capacity) ||
            x.capacity < 1
          )
            fail("Evento inválido: revisa título, precio y cupo.");
          // Preserve the selected calendar date and store both times in local (Yucatán) time.
          const calendarDate = eventDate(x).toISOString().slice(0,10);
          let date = new Date(calendarDate+"T12:00:00Z");
          let finish = null;
          if (x.startTime || x.endTime) {
            if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(x.startTime || "") || !/^([01]\d|2[0-3]):[0-5]\d$/.test(x.endTime || "") || x.endTime <= x.startTime) fail("Horario inválido: la hora final debe ser posterior a la inicial.");
            date = new Date(calendarDate+"T"+x.startTime+":00-06:00");
            finish = new Date(calendarDate+"T"+x.endTime+":00-06:00");
            x.time = x.startTime+" – "+x.endTime+" hrs";
          }
          x.date = calendarDate;
          if (x.image && !(typeof x.image === "string" && ((x.image.length <= 2000 && /^https:\/\//.test(x.image)) || (x.image.length <= 290000 && /^data:image\/(webp|png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(x.image)) || /^\/images\/[\w./-]+$/.test(x.image)))) fail("Imagen de evento inválida.");
          const used = await db.query(
            "SELECT COALESCE(SUM(lugares),0) AS n FROM reservas WHERE evento_id=$1",
            [x.id],
          );
          if (Number(used.rows[0].n) > x.capacity)
            fail("El cupo no puede ser menor que las reservas existentes.");
          await db.query(
            `INSERT INTO eventos(id,titulo,descripcion,tipo,inicio,ubicacion,capacidad,precio,imagen_url,datos,fin) OVERRIDING SYSTEM VALUE VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT(id) DO UPDATE SET titulo=EXCLUDED.titulo,descripcion=EXCLUDED.descripcion,tipo=EXCLUDED.tipo,inicio=EXCLUDED.inicio,fin=EXCLUDED.fin,ubicacion=EXCLUDED.ubicacion,capacidad=EXCLUDED.capacidad,precio=EXCLUDED.precio,imagen_url=EXCLUDED.imagen_url,datos=EXCLUDED.datos,activo=TRUE`,
            [
              x.id,
              x.title,
              x.description || "",
              x.badge || "EVENTO",
              date,
              x.location || "",
              x.capacity,
              x.numericPrice,
              x.image || "",
              x,
              finish,
            ],
          );
        } else {
          if (!text(x.name, 150)) fail("Nombre del proveedor inválido.");
          const logo = x.image || "";
          if (typeof logo !== "string" || logo.length > 360000 ||
              (logo && !/^data:image\/(?:webp|png|jpeg);base64,[a-zA-Z0-9+/]+={0,2}$/.test(logo)))
            fail("Imagen de distribuidor no válida. Sube JPG, PNG o WebP de hasta 250 KB optimizados.");
          await db.query(
            `INSERT INTO proveedores(id,nombre,persona_contacto,telefono,email,categoria,direccion,imagen_logo) OVERRIDING SYSTEM VALUE VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(id) DO UPDATE SET nombre=EXCLUDED.nombre,persona_contacto=EXCLUDED.persona_contacto,telefono=EXCLUDED.telefono,email=EXCLUDED.email,categoria=EXCLUDED.categoria,direccion=EXCLUDED.direccion,imagen_logo=EXCLUDED.imagen_logo`,
            [
              x.id,
              x.name,
              x.contactPerson || "",
              x.phone || "",
              x.email || "",
              x.category || "",
              x.address || "",
              logo,
            ],
          );
        }
      }
      for (const id of deleted) {
        if (!Number.isSafeInteger(Number(id))) fail("Identificador inválido.");
        if (kind === "orders") fail("Los pedidos se cancelan; no se eliminan.");
        if (kind === "suppliers")
          await db.query("DELETE FROM proveedores WHERE id=$1", [id]);
        else
          await db.query(
            `UPDATE ${kind === "products" ? "productos" : "eventos"} SET activo=FALSE WHERE id=$1`,
            [id],
          );
      }
      await db.query("COMMIT");
      res.json({ success: true });
    } catch (e) {
      await db.query("ROLLBACK");
      throw e;
    } finally {
      db.release();
    }
  }),
);
function eventDate(x) {
  const months = {
    ene: 1,
    feb: 2,
    mar: 3,
    abr: 4,
    may: 5,
    jun: 6,
    jul: 7,
    ago: 8,
    sep: 9,
    oct: 10,
    nov: 11,
    dic: 12,
  };
  let y, m, d;
  if (/^\d{4}-\d{2}-\d{2}$/.test(x.date || "")) {
    [y, m, d] = x.date.split("-").map(Number);
  } else {
    const a = (x.date || `${x.day} ${x.month} ${x.year}`)
      .trim()
      .split(/[\s/]+/);
    d = Number(a[0]);
    m = months[a[1]?.toLowerCase().slice(0, 3)];
    y = Number(a[2]);
  }
  const date = new Date(Date.UTC(y, m - 1, d, 12));
  if (
    !m ||
    date.getUTCFullYear() !== y ||
    date.getUTCMonth() !== m - 1 ||
    date.getUTCDate() !== d
  )
    fail("Fecha inválida. Usa AAAA-MM-DD o 25 Oct 2026.");
  return date;
}
if (process.env.NODE_ENV === "production") {
  app.get(["/gestion-privada", "/gestion-privada/"], (req, res) => {
    res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
    res.setHeader("Cache-Control", "no-store");
    res.sendFile(fileURLToPath(new URL("../dist/index.html", import.meta.url)));
  });
  app.use(express.static(fileURLToPath(new URL("../dist/", import.meta.url))));
}
app.use((req, res) => res.status(404).json({ message: "Ruta no encontrada." }));
app.use((e, req, res, next) => {
  void next;
  console.error(e.message);
  res
    .status(e.code === "23505" ? 409 : e.status || 500)
    .json({
      message:
        e.code === "23505"
          ? "Ese correo ya está registrado."
          : e.status
            ? e.message
            : "Error de base de datos. Revisa la terminal del backend.",
    });
});

async function bootstrapRequestedAdmin(db) {
  // One-time owner-requested grant, restricted to the intended Render deployment.
  if (
    process.env.RENDER_EXTERNAL_URL !==
    "https://nenufares-en-el-jardin-3ikt.onrender.com"
  )
    return;
  const marker = "grant-owner-admin-20261108";
  if (
    (await db.query("SELECT id FROM app_migrations WHERE id=$1", [marker]))
      .rowCount
  )
    return;
  const result = await db.query(
    "UPDATE usuarios SET rol='admin' WHERE LOWER(email)=$1 RETURNING id",
    ["admisariteyaflores@gmail.com"],
  );
  if (result.rowCount === 1) {
    await db.query("INSERT INTO app_migrations(id) VALUES($1)", [marker]);
    console.log("Cuenta de administrador habilitada; contraseña conservada.");
  }
}

export async function initialize() {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await db.query("SELECT pg_advisory_xact_lock(972614)");
    await db.query(
      await readFile(new URL("./schema.sql", import.meta.url), "utf8"),
    );
    await db.query("CREATE TABLE IF NOT EXISTS admin_email_tests (key text PRIMARY KEY,digest text NOT NULL,attempts integer NOT NULL,sent_at timestamptz NOT NULL,expires_at timestamptz NOT NULL)");
    await seed(db);
    await migrateCommerce(db);
    await bootstrapRequestedAdmin(db);
    // Owner-authorized, one-time recovery via a private Render environment variable.
    const recovery = process.env.ADMIN_RECOVERY_PASSWORD;
    if (recovery) {
      const marker = "owner-recovery-20261209";
      if (!(await db.query("SELECT id FROM app_migrations WHERE id=$1",[marker])).rowCount) {
        if (recovery.length < 12 || Buffer.byteLength(recovery)>72) throw new Error("Invalid recovery password length");
        const result = await db.query("INSERT INTO usuarios(nombre,apellido,email,password_hash,rol) VALUES('Administración','Nenúfares',$2,$1,'admin') ON CONFLICT (LOWER(email)) DO UPDATE SET password_hash=EXCLUDED.password_hash,rol='admin' RETURNING id",[await bcrypt.hash(recovery,12),"admisariteyaflores@gmail.com"]);
        if(result.rowCount!==1) throw new Error("Recovery account not found");
        await db.query("DELETE FROM sesiones WHERE usuario_id=$1",[result.rows[0].id]);
        const keys=["admin:account:admisariteyaflores@gmail.com","admin:daily:admisariteyaflores@gmail.com"].map(hash);
        await db.query("DELETE FROM login_failures WHERE key=ANY($1::text[])",[keys]);
        await db.query("INSERT INTO app_migrations(id) VALUES($1)",[marker]);
        console.log("Recuperación de administrador aplicada.");
      }
    }
    await db.query(
      await readFile(new URL("./catalog-images.sql", import.meta.url), "utf8"),
    );
    await db.query("COMMIT");
  } catch (e) {
    await db.query("ROLLBACK");
    throw e;
  } finally {
    db.release();
  }
}
if (process.env.NODE_ENV !== "test") {
  initialize()
    .then(() => {
      if (gmailReady()) {
        void gmailAccessToken().then(
          () => console.info("[gmail] OAuth token obtained"),
          error => { if (error?.status !== 502) console.error("[gmail] OAuth check unavailable"); }
        );
      }
      const port = Number(process.env.PORT) || 4000;
      app.listen(port, process.env.APP_HOST || (process.env.RENDER ? "0.0.0.0" : "127.0.0.1"), () =>
        console.log(
          `Servidor iniciado en puerto ${port} | PostgreSQL conectado`,
        ),
      );
    })
    .catch((e) => {
      console.error("No se pudo iniciar:", e.message);
      process.exit(1);
    });
}
