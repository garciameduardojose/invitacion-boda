import { getStore } from "@netlify/blobs";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

// The verifier hashes a randomly generated 128-bit link token. Never commit the actual token.
// Changing this digest also invalidates prior sessions, without affecting check-ins.
const DIGEST = "9b3be43d4f88d7b5645ff513ac07a09812c08c45011814edf002f6b007693feb";
const ORIGIN = "https://boda-garciahernandez.netlify.app";
const CLOSES = Date.parse("2026-12-14T00:00:00-04:00");
const COOKIE = "__Secure-boda-protocolo";
const PATH = "/.netlify/functions/protocolo";
const STATE = "estado-v1";
const EMPTY = { titular: false, acompanantes: 0, noLlegaron: false, version: 0 };
const sha256 = s => createHash("sha256").update(s).digest("hex");
const idOf = g => g.codigo + "-" + (g.creado || "original");
const cookie = (token, age) => `${COOKIE}=${token}; Max-Age=${age}; Path=${PATH}; Secure; HttpOnly; SameSite=Strict`;
const respond = (body, status=200, headers={}) => new Response(JSON.stringify(body), {
  status, headers: {
    "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex, nofollow", ...headers,
  },
});
const fail = (error, status) => respond({ error }, status);
const readJSON = async req => {
  if (req.headers.get("content-type")?.split(";")[0] !== "application/json") return null;
  const reader = req.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let size = 0, text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if ((size += value.length) > 2048) { await reader.cancel(); return null; }
      text += decoder.decode(value, {stream: true});
    }
    return JSON.parse(text + decoder.decode());
  } catch { return null; }
};
async function mapLimited(items, fn) {
  const out = [];
  for (let i = 0; i < items.length; i += 24) out.push(...await Promise.all(items.slice(i, i + 24).map(fn)));
  return out;
}
function rosterRow(g, table) {
  return {
    codigo: g.codigo, id: idOf(g), nombre: g.nombre,
    pases: Math.max(1, Math.min(20, Number.parseInt(g.pases,10) || 1)),
    mesa: typeof table?.mesa === "string" ? table.mesa : "",
  };
}
const readStore = (s,k) => s.get(k, {type: "json"});

export function createHandler({ stores, origin = ORIGIN, digest = DIGEST, closes = CLOSES, now = Date.now } = {}) {
  return async function handle(req) {
    const url = new URL(req.url);
    if (url.origin !== origin) return fail("No disponible en este enlace.",404);
    if (now() >= closes) return fail("El registro de llegadas está cerrado.",410);
    if (!["GET","POST"].includes(req.method)) return fail("Método no permitido.",405);
    if (req.method === "POST" && req.headers.get("origin") !== origin) return fail("Origen no autorizado.",403);
    const action = url.searchParams.get("accion");
    try {
      const cookieValue = (req.headers.get("cookie") || "").split(/;\s*/).find(s => s.startsWith(COOKIE + "="))?.slice(COOKIE.length + 1);
      const db = stores();
      const sessionKey = token => digest.slice(0,16) + "/" + sha256(token);
      if (req.method === "POST" && action === "abrir") {
        const body = await readJSON(req);
        const key = typeof body?.acceso === "string" ? body.acceso : "";
        if (!/^[a-f0-9]{32}$/.test(key) ||
            !timingSafeEqual(Buffer.from(sha256(key), "hex"), Buffer.from(digest, "hex"))) {
          return fail("Este enlace de protocolo no es válido.",401);
        }
        const token = randomBytes(32).toString("base64url");
        const age = Math.max(1, Math.min(43200, Math.ceil((closes-now())/1000)));
        await db.sessions.setJSON(sessionKey(token), { exp: now()+age*1000 });
        return respond({ ok: true },200,{"Set-Cookie":cookie(token, age)});
      }

      const sessionId = cookieValue && /^[A-Za-z0-9_-]{43}$/.test(cookieValue) ? sessionKey(cookieValue) : null;
      if (!sessionId) return fail("Abre el enlace privado de protocolo.",401);
      const session = await readStore(db.sessions,sessionId);
      if (!(session?.exp > now())) return fail("Tu sesión terminó. Vuelve a abrir el enlace privado.",401);

      if (req.method === "POST" && action === "salir") {
        await db.sessions.delete(sessionId);
        return respond({ ok: true },200,{"Set-Cookie":cookie("",0)});
      }
      if (req.method === "GET" && action === "estado") {
        const checkins = await readStore(db.arrivals,STATE);
        return respond({ llegadas: checkins?.llegadas || {}, revision: checkins?.revision || 0 });
      }
      if (req.method === "GET" && action === "lista") {
        const [{blobs}, {blobs: tableKeys}] = await Promise.all([db.guests.list(),db.tables.list()]);
        const guests = (await mapLimited(blobs, b => readStore(db.guests,b.key))).filter(
          g => g && typeof g.nombre === "string" && typeof g.codigo === "string"
        );
        const assigned = new Set(tableKeys.map(b => b.key));
        const rows = await mapLimited(guests, async g => rosterRow(g,assigned.has(idOf(g)) ? await readStore(db.tables,idOf(g)) : null));
        rows.sort((a,b) => a.nombre.localeCompare(b.nombre,"es"));
        return respond({ invitados: rows });
      }
      if (req.method === "POST" && action === "marcar") {
        const body = await readJSON(req);
        if (typeof body?.codigo !== "string" || !/^[a-z0-9_]{1,180}$/.test(body.codigo) ||
            typeof body?.id !== "string" || !Number.isSafeInteger(body.version) ||
            body.version < 0 || typeof body.titular !== "boolean" ||
            typeof body.noLlegaron !== "boolean" || !Number.isInteger(body.acompanantes) ||
            body.acompanantes < 0 || (body.noLlegaron && (body.titular || body.acompanantes))) {
          return fail("Cambio inválido.",400);
        }
        const guest = await readStore(db.guests,body.codigo);
        if (!guest || idOf(guest) !== body.id) return fail("Esta invitación cambió. Actualiza la lista.",404);
        if (body.acompanantes >= rosterRow(guest).pases) return fail("El número de acompañantes supera los pases.",400);
        for (let i=0; i<5; i++) {
          const snapshot = await db.arrivals.getWithMetadata(STATE,{type:"json"});
          const llegadas = snapshot?.data?.llegadas || {};
          const revision = snapshot?.data?.revision || 0;
          const prior = llegadas[body.id] || EMPTY;
          const same = prior.titular === body.titular && prior.acompanantes === body.acompanantes && prior.noLlegaron === body.noLlegaron;
          if (same) return respond({ llegadas, revision });
          if (prior.version !== body.version) {
            return respond({ error: "Esta llegada se actualizó desde otro teléfono. Revisa el estado e inténtalo de nuevo.",llegadas,revision },409);
          }
          llegadas[body.id] = { titular:body.titular, acompanantes:body.acompanantes, noLlegaron:body.noLlegaron,
            version:prior.version+1, actualizado:new Date(now()).toISOString() };
          const out = await db.arrivals.setJSON(STATE,{llegadas,revision:revision+1},
            snapshot ? {onlyIfMatch:snapshot.etag} : {onlyIfNew:true});
          if (out.modified) return respond({ llegadas, revision:revision+1 });
        }
        return fail("Hubo muchos cambios a la vez. Intenta de nuevo.",409);
      }
      return fail("Acción no disponible.",400);
    } catch (e) {
      console.error("Protocolo: no se pudo completar la operación", e?.name);
      return fail("No se pudo conectar con la lista. Intenta de nuevo.",503);
    }
  };
}

export default createHandler({ stores: () => {
  const open = name => getStore({name,consistency:"strong"});
  return {
    guests:open("invitados"), tables:open("asignaciones-mesas"),
    arrivals:open("protocolo-llegadas"), sessions:open("protocolo-sesiones"),
  };
}});
