const UPSTREAM = 'https://script.google.com/macros/s/AKfycbybus05wM6T2JzrZ_V-TYEG1zJ3IyQefzs6pWqfIJgIx5jHLX5UW0_dG7KP1vWvJTfe/exec';
const MAX = 4 * 1024 * 1024;
const SITE = 'https://boda-garciahernandez.netlify.app';
const reply = (statusCode, data) => ({
  statusCode, headers: { 'content-type':'application/json; charset=utf-8', 'cache-control':'no-store', 'x-content-type-options':'nosniff' },
  body: JSON.stringify(data)
});
export async function handler(event) {
  if (event.httpMethod !== 'POST') return reply(405,{message:'Método no disponible.'});
  const headers = Object.fromEntries(Object.entries(event.headers || {}).map(([k,v])=>[k.toLowerCase(),v]));
  if (headers.origin && headers.origin !== SITE) return reply(403,{message:'Abre el formulario desde Recuerdos.'});
  if (headers['content-type']?.split(';')[0] !== 'application/octet-stream') return reply(415,{message:'Archivo no válido.'});
  if (!event.isBase64Encoded || typeof event.body !== 'string' || !event.body) return reply(400,{message:'Selecciona una foto.'});
  if (event.body.length > 4 * Math.ceil(MAX / 3) || Buffer.from(event.body,'base64').length > MAX) return reply(413,{message:'El archivo supera 4 MB.'});
  try {
    const signal = AbortSignal.timeout(23000);
    let res = await fetch(UPSTREAM, {method:'POST', headers:{'content-type':'text/plain; charset=utf-8'}, body:event.body, redirect:'manual', signal});
    if ([302,303].includes(res.status)) {
      const to = new URL(res.headers.get('location') || '',UPSTREAM);
      if (to.protocol !== 'https:' || to.hostname !== 'script.googleusercontent.com' || to.port || to.username || to.password) throw Error('Unexpected response destination');
      res = await fetch(to, {redirect:'error',signal});
    }
    if (!res.ok || !res.headers.get('content-type')?.includes('application/json')) throw Error('Unexpected response from Drive connector');
    const result = await res.json();
    if (result.status === 'saved') return reply(201,{ok:true});
    if (result.status === 'invalid') return reply(422,{message:'Usa una foto JPG, PNG, WebP o HEIC de hasta 4 MB.'});
    return reply(503,{message:'No se pudo guardar la foto en este momento. Intenta de nuevo.'});
  } catch(error) {
    console.error('recuerdos: no se confirmó el guardado',error.name);
    return reply(502,{message:'No se pudo confirmar el envío. Intenta de nuevo.'});
  }
}
