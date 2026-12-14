# Clipéalo.ai — MVP

Convierte un tema de IA en un Short vertical (1080×1920) con guion, subtítulos karaoke y voz.
El vídeo se graba en el navegador del usuario: cero coste de servidor por render.

## Qué hay
- `public/index.html` — toda la app (generar guion, editar escenas, vista previa, descargar MP4/WebM, paywall).
- `src/worker.js` — API en Cloudflare Workers:
  - `POST /api/script` — guion con Workers AI (Llama 3.3 70B). 3 gratis al día por IP (KV `LIMITS`).
  - `POST /api/voice` — voz en español con Workers AI (Deepgram Aura-2 es).
  - `POST /api/checkout` + `GET /api/activate` — suscripción Pro con Stripe Checkout; devuelve un token firmado (35 días).
- Sin backend activo la app entra en **modo demo** (guiones de plantilla, sin voz).

## Desplegar (10 min)
```bash
npm i -g wrangler && wrangler login
# KV LIMITS ya creado (clipealo-LIMITS), id puesto en wrangler.toml
wrangler secret put TOKEN_SECRET           # cualquier texto largo aleatorio
wrangler secret put STRIPE_SECRET_KEY      # sk_live_… (o sk_test_… para probar)
wrangler secret put STRIPE_PRICE_ID        # price_… de un producto de 9,90 €/mes
wrangler deploy
```
Luego en Cloudflare: Workers → clipealo → Domains → añade `clips.andresrendon.com`.

## Probar en local
`wrangler dev --remote` (Workers AI necesita `--remote`).

## Pendiente (v2)
- Login por email y portal de cliente de Stripe (o reutilizar PagoListo).
- Comprobar renovación de la suscripción al caducar el token (webhook de Stripe).
- Imágenes de fondo con IA por escena, música, más voces, plantillas por nicho.
- Modo "aprende": mini-lección y quiz del tema junto al vídeo (lo que diferencia de QuickTok).
