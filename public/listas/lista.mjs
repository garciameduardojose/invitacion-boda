export const normalizar = value => String(value).normalize("NFD").replace(/\p{M}+/gu,"")
  .toLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim();
export function coincide(nombre,busqueda) {
  const n = normalizar(nombre);
  return normalizar(busqueda).split(" ").every(palabra => n.includes(palabra));
}

// Keep the invite token out of server URLs and clear it after the page opens.
export const accesoDelEnlace = hash => /^#acceso=([a-f0-9]{32})$/.exec(hash)?.[1] ?? "";

const empty = { titular:false, acompanantes:0, noLlegaron:false, version:0 };
const endpoint = "/.netlify/functions/protocolo";
if (typeof document !== "undefined") iniciar();

function iniciar() {
  const $ = id => document.getElementById(id);
  const access = $("access"), panel = $("panel"), list = $("list"), search = $("buscar");
  const filters = [...document.querySelectorAll("[data-filter]")];
  let guests = [], arrivals = {}, revision = -1, filter = "todos";
  let logged = false, polling = false, online = false, working = null, epoch = 0, lastList = 0;
  let visible = new Map();
  const state = g => Object.hasOwn(arrivals,g.id) ? arrivals[g.id] : empty;
  const detail = g => {
    const s = state(g);
    const entered = Number(s.titular) + s.acompanantes;
    return { s, entered, everyone: entered >= g.pases };
  };
  const message = (id,text,error=false) => {
    const el = $(id);
    el.textContent = text;
    el.classList.toggle("error",error);
  };
  async function request(action,body) {
    const opts = {credentials:"same-origin",cache:"no-store"};
    if (body !== undefined) Object.assign(opts,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(),15000);
    try {
      const r = await fetch(endpoint+"?accion="+action,{...opts,signal:controller.signal});
      return {status:r.status,...await r.json()};
    } catch {
      return {status:0,error:"No hay respuesta del servidor. Verifica tu conexión."};
    } finally { clearTimeout(timer); }
  }
  function lock(error, retry = false) {
    epoch++;
    logged = false; online = false; guests = []; arrivals = {}; revision = -1; lastList = 0; working = null;
    list.replaceChildren(); visible.clear(); search.value = "";
    panel.hidden = true;
    $("loading").hidden = true;
    access.hidden = false;
    $("retry").hidden = !retry;
    message("access-message",error || "Vuelve a abrir el enlace privado que te compartieron.",Boolean(error));
  }
  function closed(error) {
    lock();
    access.hidden = true;
    $("loading").hidden = false;
    message("loading",error,true);
  }
  function expired(r) {
    if (r.status === 410) { closed(r.error); return true; }
    if (r.status === 401) { lock(r.error); return true; }
    return false;
  }
  function unlock() {
    logged = true; access.hidden = true; $("loading").hidden = true; panel.hidden = false;
    message("notice","");
  }
  function apply(r) {
    if (!r.llegadas || !Number.isInteger(r.revision) || r.revision <= revision) return false;
    arrivals = r.llegadas; revision = r.revision;
    return true;
  }
  function elem(tag,t,cls) {
    const e = document.createElement(tag);
    if(t) e.textContent = t;
    if(cls) e.className = cls;
    return e;
  }
  function button(text,cmd,disabled,label,pressed) {
    const b = elem("button",text,pressed === undefined ? "" : "toggle");
    b.type = "button";
    b.dataset.cmd = cmd;
    b.disabled = disabled;
    if(label) b.setAttribute("aria-label",label);
    if(pressed !== undefined) b.setAttribute("aria-pressed",String(pressed));
    return b;
  }
  function entry(g) {
    const {s,entered,everyone} = detail(g);
    const extra = g.pases-1;
    const row = elem("li","","card entry");
    row.dataset.id = g.id;
    const heading = elem("div","","row");
    heading.append(elem("h2",g.nombre),elem("span",g.mesa ? "Mesa "+g.mesa : "Sin mesa asignada",g.mesa ? "table" : "table none"));
    row.append(heading);
    const acomp = extra === 0 ? "Sin acompañante" : extra === 1 ? "1 acompañante" : extra+" acompañantes";
    const label = s.noLlegaron ? "No llegó" : !entered ? "Por llegar" : everyone ? "Llegada registrada" : "Llegada parcial";
    row.append(elem("p",acomp+" · "+(extra ? entered+"/"+g.pases+" llegaron · " : "")+label,"meta"+(entered ? " arrived" : "")));
    const controls = elem("div","","actions");
    const disabled = !online || working !== null;
    controls.append(button(s.titular ? "✓ Llegó" : "Marcar llegada","titular",disabled,
      s.titular ? "Desmarcar llegada de "+g.nombre : "Marcar llegada de "+g.nombre,s.titular));
    if (extra === 1) {
      controls.append(button(s.acompanantes ? "✓ Acompañante llegó" : "Llegó acompañante","acomp",disabled,
        s.acompanantes ? "Desmarcar acompañante de "+g.nombre : "Marcar acompañante de "+g.nombre,Boolean(s.acompanantes)));
    } else if (extra > 1) {
      const step = elem("div","","step");
      step.append(button("−","menos",disabled || s.acompanantes === 0,"Quitar una llegada de acompañante"),
        elem("span",s.acompanantes+"/"+extra+" acomp."),
        button("+","mas",disabled || s.acompanantes >= extra,"Registrar un acompañante más"));
      controls.append(step);
    }
    if (!entered) controls.append(button(s.noLlegaron ? "↶ Volver a por llegar" : "Marcar no llegó","ausente",disabled));
    row.append(controls);
    return row;
  }
  function render() {
    const present = guests.reduce((sum,g) => sum + detail(g).entered,0);
    const cap = guests.reduce((sum,g) => sum + g.pases,0);
    $("summary").textContent = present+" / "+cap+" personas registradas";
    const active = document.activeElement;
    const restoreID = active?.closest("#list [data-id]")?.dataset.id;
    const restoreCmd = active?.dataset.cmd;
    const rows = guests.filter(g => {
      const {s,entered,everyone} = detail(g);
      return coincide(g.nombre,search.value) && (filter === "todos" ||
        (filter === "pendientes" && !s.noLlegaron && !everyone) ||
        (filter === "llegadas" && entered > 0) || (filter === "ausentes" && s.noLlegaron));
    });
    visible = new Map(rows.map(g => [g.id,g]));
    list.replaceChildren(...rows.map(entry));
    if (restoreID && restoreCmd) {
      const restored = [...list.children].find(e => e.dataset.id === restoreID)?.querySelector('[data-cmd="'+restoreCmd+'"]');
      if (restored && !restored.disabled) restored.focus({preventScroll:true});
    }
    const n = $("empty");
    n.hidden = rows.length > 0;
    n.textContent = guests.length ? "No hay coincidencias con esta búsqueda y filtro." : "La lista aún no tiene invitados.";
  }
  function connection(ok) {
    const change = online !== ok;
    online = ok;
    message("connection",ok ? "● Sincronizado entre teléfonos" : "Sin sincronizar · no se pueden guardar cambios",!ok);
    return change;
  }
  async function sync(full=false) {
    if (polling) return;
    polling = true;
    const start = epoch;
    try {
      const r = await request("estado");
      if (start !== epoch || expired(r)) return;
      if (r.status !== 200) {
        if (!logged) {
          lock(r.error,true);
        } else if (connection(false)) render();
        return;
      }
      let changed = apply(r);
      if (full || !logged || Date.now()-lastList >= 90000) {
        const data = await request("lista");
        if (start !== epoch || expired(data)) return;
        if (data.status !== 200) {
          if (!logged) lock(data.error,true);
          else if (connection(false)) render();
          return;
        }
        guests = data.invitados.map(g => ({...g}));
        lastList = Date.now(); changed = true;
        if (!logged) unlock();
      }
      if (connection(true) || changed) render();
    } finally { polling = false; }
  }
  let opening = false;
  async function openLink() {
    if (opening || logged) return;
    opening = true;
    const hash = window.location.hash;
    const token = accesoDelEnlace(hash);
    access.hidden = true;
    $("loading").hidden = false;
    message("loading","Abriendo la lista…");
    try {
      if (token) {
        const r = await request("abrir",{acceso:token});
        if (expired(r)) return;
        if (r.status !== 200) { lock(r.error,true); return; }
      } else if (hash.startsWith("#acceso=")) {
        lock("El enlace parece incompleto. Abre el enlace original.");
        return;
      }
      await sync(true);
      if (logged && token) {
        try { window.history.replaceState(null,"",window.location.pathname); } catch {}
      }
    } finally { opening = false; }
  }
  $("retry").addEventListener("click", openLink);
  window.addEventListener("hashchange", openLink);
  search.addEventListener("input",render);
  filters.forEach(b => b.addEventListener("click",() => {
    filter = b.dataset.filter;
    filters.forEach(el => el.setAttribute("aria-pressed",String(el === b)));
    render();
  }));
  $("refresh").addEventListener("click",() => sync(true));
  $("logout").addEventListener("click",async () => {
    const r = await request("salir",{});
    if (r.status === 200 || r.status === 401) lock();
    else if (!expired(r)) message("notice",r.error,true);
  });
  list.addEventListener("click",async e => {
    const b = e.target.closest("button[data-cmd]");
    if (!b || !online || working !== null) return;
    const g = visible.get(b.closest("li").dataset.id);
    if (!g) return;
    const s = {...state(g)};
    const cmd = b.dataset.cmd;
    if(cmd === "titular") s.titular = !s.titular;
    if(cmd === "acomp") s.acompanantes = s.acompanantes ? 0 : 1;
    if(cmd === "mas") s.acompanantes++;
    if(cmd === "menos") s.acompanantes--;
    if(cmd === "ausente") s.noLlegaron = !s.noLlegaron;
    else s.noLlegaron = false;
    working = g.id;
    const start = epoch;
    message("notice","Guardando…");
    render();
    const r = await request("marcar",{...s,codigo:g.codigo,id:g.id});
    if (start !== epoch || expired(r)) return;
    working = null;
    apply(r);
    if (r.status === 0 || r.status === 503) connection(false);
    message("notice",r.status === 200 ? "Guardado: "+g.nombre : r.error,r.status !== 200);
    render();
    if (r.status === 404) sync(true);
  });
  setInterval(() => { if (logged && !document.hidden) sync(); },8000);
  document.addEventListener("visibilitychange",() => { if (logged && !document.hidden) sync(); });
  window.addEventListener("online",() => { if (logged) sync(); });
  window.addEventListener("offline",() => { if (logged && connection(false)) render(); });
  window.addEventListener("pageshow",e => { if (e.persisted && logged) sync(); });
  openLink();
}
