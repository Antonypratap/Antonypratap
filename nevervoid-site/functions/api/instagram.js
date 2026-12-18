// GET /api/instagram: latest posts from Nevervoid's Instagram accounts, for
// the moving strip on the homepage. Cached for an hour at the edge.
//
// Setup (once per account, in the Cloudflare dashboard → Pages project →
// Settings → Variables and secrets, type "Secret"):
//   IG_TOKEN_HEADSHOT_PHOTOGRAPHER   for @headshot.photographer
//   IG_TOKEN_FITNESS_PORTRAITS       for @fitness.portraits
//   IG_TOKEN_NEVERVOIDPHOTOGRAPHY    for @nevervoidphotography
//   IG_TOKEN_NEVERVOIDSTORE          for @nevervoidstore
// Each is a long-lived Instagram access token (Instagram API with Instagram
// Login; the account must be a Business or Creator account). Tokens last 60
// days. If a KV namespace is bound as IG_TOKENS, tokens are refreshed
// automatically and kept there, so they never expire.
// Accounts without a token are skipped; with none, the strip keeps showing
// photos from the website.
export const ACCOUNTS = ['headshot.photographer', 'fitness.portraits', 'nevervoidphotography', 'nevervoidstore'];
const envName = (h) => 'IG_TOKEN_' + h.replace(/\W+/g, '_').toUpperCase();
const PER_ACCOUNT = 6;
const WEEK = 7 * 864e5;

async function tokenFor(handle, env) {
  const kv = env.IG_TOKENS;
  const saved = kv ? JSON.parse((await kv.get(`token:${handle}`)) || 'null') : null;
  const token = saved?.token || env[envName(handle)];
  if (!token) return null;
  if (kv && (!saved || Date.now() - saved.at > WEEK)) {
    try {
      const r = await fetch(`https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(token)}`);
      const j = await r.json();
      if (j.access_token) {
        await kv.put(`token:${handle}`, JSON.stringify({ token: j.access_token, at: Date.now() }));
        return j.access_token;
      }
    } catch {}
  }
  return token;
}

async function postsFor(handle, env) {
  const token = await tokenFor(handle, env);
  if (!token) return [];
  try {
    const r = await fetch(`https://graph.instagram.com/me/media?fields=id,media_type,media_url,thumbnail_url,permalink,caption,timestamp&limit=${PER_ACCOUNT * 2}&access_token=${encodeURIComponent(token)}`);
    if (!r.ok) return [];
    const { data = [] } = await r.json();
    return data
      .map((m) => ({ handle, url: m.permalink, img: m.media_type === 'VIDEO' ? m.thumbnail_url : m.media_url, caption: (m.caption || '').split('\n')[0].slice(0, 120), at: m.timestamp }))
      .filter((p) => p.img && p.url)
      .slice(0, PER_ACCOUNT);
  } catch {
    return [];
  }
}

export async function onRequestGet({ request, env, waitUntil }) {
  const cache = caches.default;
  const key = new Request(new URL('/api/instagram?v=1', request.url).toString());
  const hit = await cache.match(key);
  if (hit) return hit;
  const lists = await Promise.all(ACCOUNTS.map((h) => postsFor(h, env)));
  // Interleave the accounts so the strip mixes headshots, fitness, studio and store.
  const posts = [];
  for (let i = 0; i < PER_ACCOUNT; i++) for (const l of lists) if (l[i]) posts.push(l[i]);
  const res = new Response(JSON.stringify({ posts }), {
    headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${posts.length ? 3600 : 600}` },
  });
  waitUntil(cache.put(key, res.clone()));
  return res;
}
