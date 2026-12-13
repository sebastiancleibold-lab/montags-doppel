// Supabase Edge Function "google-token" für die Scanner-App.
// Tauscht den Google-Anmeldecode gegen ein dauerhaftes Refresh-Token und holt damit
// später neue Zugriffs-Tokens (je 1 Stunde), ohne dass man sich neu anmelden muss.
// Das Client-Secret bleibt hier auf dem Server (Secret GOOGLE_CLIENT_SECRET), nie in der App.
const CLIENT_ID = Deno.env.get('GOOGLE_CLIENT_ID') ?? '84349788271-l7omngcb58oueshf6va4vr1gqbiu4147.apps.googleusercontent.com';
const SECRET = Deno.env.get('GOOGLE_CLIENT_SECRET') ?? '';
const ALLOWED = /^(https:\/\/sebastiancleibold-lab\.github\.io|http:\/\/localhost(:\d+)?|http:\/\/127\.0\.0\.1(:\d+)?)$/;

Deno.serve(async (req) => {
  const origin = req.headers.get('origin') ?? '';
  const cors: Record<string, string> = {
    'Access-Control-Allow-Origin': ALLOWED.test(origin) ? origin : 'https://sebastiancleibold-lab.github.io',
    'Access-Control-Allow-Headers': 'content-type, authorization, apikey, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Content-Type': 'application/json',
  };
  if (req.method === 'OPTIONS') return new Response('{}', { headers: cors });
  if (!ALLOWED.test(origin)) return new Response('{"error":"origin"}', { status: 403, headers: cors });
  let body: { code?: string; refresh_token?: string; ping?: boolean } = {};
  try { body = await req.json(); } catch { /* leer */ }
  if (body.ping) return new Response(JSON.stringify({ ok: true, secret: !!SECRET }), { headers: cors });
  if (!SECRET) return new Response('{"error":"no_secret"}', { status: 500, headers: cors });
  const p = new URLSearchParams({ client_id: CLIENT_ID, client_secret: SECRET });
  if (body.code) { p.set('grant_type', 'authorization_code'); p.set('code', body.code); p.set('redirect_uri', 'postmessage'); }
  else if (body.refresh_token) { p.set('grant_type', 'refresh_token'); p.set('refresh_token', body.refresh_token); }
  else return new Response('{"error":"bad_request"}', { status: 400, headers: cors });
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: p,
  });
  return new Response(await r.text(), { status: r.status, headers: cors });
});
