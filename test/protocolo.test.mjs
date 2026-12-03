import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { createHandler } from "../netlify/functions/protocolo.mjs";
import { coincide, accesoDelEnlace } from "../public/listas/lista.mjs";

class Store {
  data = new Map();
  async list(){ return {blobs:[...this.data.keys()].map(key=>({key}))}; }
  async get(key){ return (await this.getWithMetadata(key))?.data ?? null; }
  async getWithMetadata(key){ return structuredClone(this.data.get(key) ?? null); }
  async setJSON(key,data,opts={}){
    const prior = this.data.get(key);
    if ((opts.onlyIfNew && prior) || (opts.onlyIfMatch && prior?.etag !== opts.onlyIfMatch)) return {modified:false};
    this.data.set(key,{data:structuredClone(data),etag:String(Number(prior?.etag || 0)+1)});
    return {modified:true};
  }
  async delete(key){ this.data.delete(key); }
}

const origin = "https://boda.example.test";
const key = "1234567890abcdef1234567890abcdef"; // test fixture only
const digest = createHash("sha256").update(key).digest("hex");

async function fixture() {
  const stores = { guests:new Store(), tables:new Store(), arrivals:new Store(), sessions:new Store() };
  await stores.guests.setJSON("garcia",{codigo:"garcia",nombre:"María García",pases:2,tel:"123"});
  await stores.guests.setJSON("rojas",{codigo:"rojas",nombre:"Daniel Rojas",pases:1});
  await stores.tables.setJSON("garcia-original",{mesa:"8"});
  const handle = createHandler({stores:()=>stores,origin,digest,closes:9999999999999});
  const call = async (action,{body,cookie,from=origin,site=origin}={}) => {
    const headers = new Headers({"Origin":from});
    if(cookie) headers.set("Cookie",cookie);
    if(body !== undefined) headers.set("Content-Type","application/json");
    const res = await handle(new Request(site+"/.netlify/functions/protocolo?accion="+action,{
      headers,method:body===undefined?"GET":"POST",body:body===undefined?undefined:JSON.stringify(body)
    }));
    return {status:res.status, headers:res.headers, ...(await res.json())};
  };
  const login = async () => {
    const r = await call("abrir",{body:{acceso:key}});
    assert.equal(r.status,200);
    const cookie = r.headers.get("set-cookie");
    assert.match(cookie,/HttpOnly; SameSite=Strict/);
    return cookie.split(";")[0];
  };
  return {call,login};
}

test("García y Garcia dan el mismo resultado; busca por palabras sin importar orden",()=>{
  for(const q of ["García","garcia","GARCIA","Garcia María","mar gar","garci\u0301a"]) assert.ok(coincide("María García",q),q);
  assert.equal(coincide("María García","Rojas"),false);
});

test("la lista exige sesión, no revela teléfonos y muestra mesas cuando hay asignación",async()=>{
  const {call,login} = await fixture();
  assert.equal((await call("lista")).status,401);
  assert.equal((await call("abrir",{body:{acceso:"mala"}})).status,401);
  assert.equal((await call("abrir",{body:{acceso:key},from:"https://otro.test"})).status,403);
  assert.equal((await call("lista",{site:"https://preview.test"})).status,404);
  const cookie = await login();
  const r = await call("lista",{cookie});
  assert.equal(r.headers.get("cache-control"),"private, no-store");
  assert.deepEqual(r.invitados,[
    {codigo:"rojas",id:"rojas-original",nombre:"Daniel Rojas",mesa:"",pases:1},
    {codigo:"garcia",id:"garcia-original",nombre:"María García",mesa:"8",pases:2}
  ]);
  assert.equal((await call("salir",{cookie,body:{}})).status,200);
  assert.equal((await call("lista",{cookie})).status,401);
});

test("dos teléfonos escriben en paralelo sin perder registros; validación en mismo invitado",async()=>{
  const {call,login} = await fixture();
  const [a,b] = await Promise.all([login(),login()]);
  assert.notEqual(a,b);
  const g = {codigo:"garcia",id:"garcia-original",version:0,titular:true,acompanantes:0,noLlegaron:false};
  const d = {...g,codigo:"rojas",id:"rojas-original"};
  const [r,t] = await Promise.all([call("marcar",{cookie:a,body:g}),call("marcar",{cookie:b,body:d})]);
  assert.equal(r.status,200);
  assert.equal(t.status,200);
  const read = await call("estado",{cookie:b});
  assert.equal(read.revision,2);
  assert.equal(read.llegadas[g.id].titular,true);
  assert.equal(read.llegadas[d.id].titular,true);
  const stale = await call("marcar",{cookie:b,body:{...g,acompanantes:1}});
  assert.equal(stale.status,409);
  assert.equal(stale.llegadas[g.id].acompanantes,0);
  const saved = await call("marcar",{cookie:b,body:{...g,version:1,acompanantes:1}});
  assert.equal(saved.status,200);
  assert.equal((await call("estado",{cookie:a})).llegadas[g.id].acompanantes,1);
  assert.equal((await call("marcar",{cookie:a,body:{...d,version:1,acompanantes:1}})).status,400);
  assert.equal((await call("marcar",{cookie:a,body:{...d,version:1,titular:false,noLlegaron:true}})).llegadas[d.id].noLlegaron,true);
});

test("el enlace acepta el token completo sin escribir una clave",async()=>{
  assert.equal(accesoDelEnlace("#acceso="+key),key);
  assert.equal(accesoDelEnlace("#acceso=123"),"");
  assert.equal(accesoDelEnlace(""),"");
  const {call} = await fixture();
  assert.equal((await call("entrar",{body:{clave:key}})).status,401);
});
