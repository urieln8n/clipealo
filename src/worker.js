// Clipéalo.ai — Worker de Cloudflare (API + estáticos)
// Rutas: POST /api/script · POST /api/voice · POST /api/checkout · GET /api/activate · GET /api/me

const enc = new TextEncoder();

const SYS = `Eres guionista de Shorts y Reels en español de España para creadores que aprenden y enseñan inteligencia artificial.
Devuelves SOLO JSON válido, sin texto antes ni después, con esta forma:
{"title":"...","hashtags":["#..."],"scenes":[{"screen":"...","voice":"..."}]}
Reglas:
- Entre 5 y 7 escenas. La primera es un gancho que para el scroll en 2 segundos. La última es una llamada a seguir la cuenta.
- "screen": texto grande en pantalla, máximo 6 palabras, sin emojis.
- "voice": lo que dice el narrador, máximo 22 palabras, frases cortas, tono cercano, sin tecnicismos innecesarios.
- Nada inventado: si no sabes un dato concreto, explica el concepto sin cifras.
- 4 a 6 hashtags.`;

const TPL = {
  herramienta: 'Explica qué es y cómo usar esta herramienta o función de IA, con 2 pasos y un truco.',
  trucos: 'Da 3 trucos prácticos y concretos sobre el tema, uno por escena.',
  noticia: 'Explica una novedad de IA: qué ha pasado, por qué importa y qué puede hacer el espectador hoy.',
  mito: 'Formato mito contra realidad: desmonta 2 creencias falsas sobre el tema.',
  prompt: 'Formato prompt antes/después: muestra un prompt flojo, uno bueno y por qué funciona.',
};

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) {
      try {
        return await api(req, env, url);
      } catch (e) {
        return json({ error: 'server', message: e.message || 'Error' }, 500);
      }
    }
    return env.ASSETS.fetch(req);
  },
};

async function api(req, env, url) {
  const path = url.pathname;
  const pro = await getPro(req, env);

  if (path === '/api/me') return json({ pro: !!pro, freePerDay: Number(env.FREE_PER_DAY || 3) });

  if (path === '/api/script' && req.method === 'POST') {
    const body = await req.json().catch(() => ({}));
    const topic = String(body.topic || '').slice(0, 220).trim();
    if (!topic) return json({ error: 'bad', message: 'Escribe de qué va tu vídeo.' }, 400);
    const tpl = TPL[body.template] ? body.template : 'herramienta';
    const secs = [20, 30, 45].includes(Number(body.duration)) ? Number(body.duration) : 30;
    if (!pro) {
      const q = await useQuota(req, env, 'script', Number(env.FREE_PER_DAY || 3));
      if (!q.ok) return json({ error: 'limit', message: `Has usado tus ${q.max} vídeos gratis de hoy. Con Pro son ilimitados.` }, 402);
    }
    if (!env.AI) return json({ error: 'no_ai', message: 'IA no configurada' }, 503);
    const user = `Tema: ${topic}\nFormato: ${TPL[tpl]}\nDuración objetivo: unos ${secs} segundos en total.`;
    const out = await env.AI.run(env.MODEL || '@cf/meta/llama-3.3-70b-instruct-fp8-fast', {
      messages: [{ role: 'system', content: SYS }, { role: 'user', content: user }],
      max_tokens: 1000,
      temperature: 0.7,
    });
    const data = clean(parseJSON(out.response ?? out));
    if (!data) return json({ error: 'parse', message: 'La IA no devolvió un guion válido. Prueba otra vez.' }, 502);
    return json({ ...data, pro: !!pro });
  }

  if (path === '/api/voice' && req.method === 'POST') {
    const body = await req.json().catch(() => ({}));
    const text = String(body.text || '').slice(0, 1500).trim();
    if (!text) return json({ error: 'bad', message: 'Sin texto' }, 400);
    if (!pro) {
      const q = await useQuota(req, env, 'voice', Number(env.FREE_PER_DAY || 3) * 3);
      if (!q.ok) return json({ error: 'limit', message: 'Límite de voces gratis de hoy alcanzado.' }, 402);
    }
    if (!env.AI) return json({ error: 'no_ai', message: 'IA no configurada' }, 503);
    const out = await env.AI.run(env.TTS_MODEL || '@cf/deepgram/aura-2-es', { text, encoding: 'mp3' }, { returnRawResponse: true });
    let bytes;
    if (out instanceof Response) {
      if (!out.ok) return json({ error: 'tts', message: 'No se pudo generar la voz' }, 502);
      bytes = new Uint8Array(await out.arrayBuffer());
    } else if (out && out.audio) {
      return json({ audio: out.audio });
    } else if (out instanceof ReadableStream) {
      bytes = new Uint8Array(await new Response(out).arrayBuffer());
    }
    if (!bytes || !bytes.length) return json({ error: 'tts', message: 'No se pudo generar la voz' }, 502);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return json({ audio: btoa(bin) });
  }

  if (path === '/api/checkout' && req.method === 'POST') {
    if (!env.STRIPE_SECRET_KEY || !env.STRIPE_PRICE_ID) return json({ error: 'no_stripe', message: 'Los pagos aún no están activados.' }, 503);
    const form = new URLSearchParams({
      mode: 'subscription',
      'line_items[0][price]': env.STRIPE_PRICE_ID,
      'line_items[0][quantity]': '1',
      success_url: `${url.origin}/?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${url.origin}/?cancel=1`,
      allow_promotion_codes: 'true',
      locale: 'es',
    });
    const r = await stripe(env, 'checkout/sessions', { method: 'POST', body: form });
    if (!r.ok) return json({ error: 'stripe', message: r.data.error?.message || 'Error de Stripe' }, 502);
    return json({ url: r.data.url });
  }

  if (path === '/api/activate') {
    const id = url.searchParams.get('session_id') || '';
    if (!/^cs_[A-Za-z0-9_]+$/.test(id)) return json({ error: 'bad', message: 'Sesión no válida' }, 400);
    if (!env.STRIPE_SECRET_KEY || !env.TOKEN_SECRET) return json({ error: 'no_stripe', message: 'Pagos no configurados' }, 503);
    const r = await stripe(env, `checkout/sessions/${id}`);
    if (!r.ok) return json({ error: 'stripe', message: 'No encuentro ese pago' }, 404);
    const s = r.data;
    if (s.status !== 'complete' || !['paid', 'no_payment_required'].includes(s.payment_status)) {
      return json({ error: 'unpaid', message: 'El pago no está completado.' }, 402);
    }
    const token = await sign({ c: s.customer, s: s.subscription, exp: Date.now() + 35 * 864e5 }, env.TOKEN_SECRET);
    return json({ token });
  }

  return json({ error: 'not_found' }, 404);
}

// ---------- utilidades ----------
function json(d, status = 200) {
  return new Response(JSON.stringify(d), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
}

async function stripe(env, path, init = {}) {
  const r = await fetch(`https://api.stripe.com/v1/${path}`, {
    ...init,
    headers: { authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, 'content-type': 'application/x-www-form-urlencoded' },
  });
  return { ok: r.ok, data: await r.json() };
}

async function useQuota(req, env, kind, max) {
  if (!env.LIMITS) return { ok: true, max };
  const ip = req.headers.get('cf-connecting-ip') || 'anon';
  const key = `${kind}:${new Date().toISOString().slice(0, 10)}:${ip}`;
  const n = parseInt((await env.LIMITS.get(key)) || '0', 10);
  if (n >= max) return { ok: false, max };
  await env.LIMITS.put(key, String(n + 1), { expirationTtl: 90000 });
  return { ok: true, max };
}

function parseJSON(txt) {
  if (txt && typeof txt === 'object') return txt;
  const s = String(txt || '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b < a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}

function clean(d) {
  if (!d || !Array.isArray(d.scenes)) return null;
  const scenes = d.scenes
    .map((x) => ({ screen: String(x.screen || '').trim().slice(0, 60), voice: String(x.voice || '').trim().slice(0, 200) }))
    .filter((x) => x.screen || x.voice)
    .slice(0, 8);
  if (scenes.length < 3) return null;
  const hashtags = (Array.isArray(d.hashtags) ? d.hashtags : []).map((h) => '#' + String(h).replace(/^#+/, '').replace(/\s+/g, '')).slice(0, 6);
  return { title: String(d.title || scenes[0].screen).slice(0, 100), hashtags, scenes };
}

function b64u(bytes) {
  let s = '';
  bytes.forEach((b) => (s += String.fromCharCode(b)));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64u(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  s += '='.repeat((4 - (s.length % 4)) % 4);
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}
async function hmac(secret, data) {
  const k = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64u(new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(data))));
}
async function sign(payload, secret) {
  const p = b64u(enc.encode(JSON.stringify(payload)));
  return `${p}.${await hmac(secret, p)}`;
}
async function getPro(req, env) {
  const tok = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!tok || !env.TOKEN_SECRET) return null;
  const [p, s] = tok.split('.');
  if (!p || !s || (await hmac(env.TOKEN_SECRET, p)) !== s) return null;
  try {
    const d = JSON.parse(new TextDecoder().decode(unb64u(p)));
    return d.exp > Date.now() ? d : null;
  } catch { return null; }
}
