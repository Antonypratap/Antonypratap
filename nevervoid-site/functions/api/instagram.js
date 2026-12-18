// GET /api/instagram: the newest posts from Nevervoid's Instagram accounts,
// for the moving strip on the homepage. Cached at the edge for 30 minutes.
//
// Each account is connected with a feed widget's JSON feed (Behold:
// behold.so → connect the account → create a JSON feed → copy its URL).
// Put the feed URLs in FEEDS below, or as Cloudflare Pages variables named
// IG_FEED_HEADSHOT_PHOTOGRAPHER, IG_FEED_FITNESS_PORTRAITS,
// IG_FEED_NEVERVOIDPHOTOGRAPHY and IG_FEED_NEVERVOIDSTORE.
// As a fallback, an Instagram API access token per account also works
// (IG_TOKEN_<SAME NAME>, a Pages secret). Accounts with neither are skipped.
export const ACCOUNTS = ['headshot.photographer', 'fitness.portraits', 'nevervoidphotography', 'nevervoidstore'];
const FEEDS = {
  'headshot.photographer': '',
  'fitness.portraits': '',
  nevervoidphotography: '',
  nevervoidstore: '',
};
const suffix = (h) => h.replace(/\W+/g, '_').toUpperCase();
const PER_ACCOUNT = 8;

const clean = (s) => String(s || '').split('\n')[0].replace(/\s+/g, ' ').trim().slice(0, 120);

async function fromFeed(handle, url) {
  const r = await fetch(url, { cf: { cacheTtl: 900 } });
  if (!r.ok) return null;
  const j = await r.json();
  const list = Array.isArray(j) ? j : j.posts || [];
  const posts = list
    .map((m) => ({
      handle,
      url: m.permalink,
      img: m.sizes?.medium?.mediaUrl || m.sizes?.small?.mediaUrl || (m.mediaType === 'VIDEO' ? m.thumbnailUrl : m.mediaUrl) || m.thumbnailUrl,
      caption: clean(m.prunedCaption || m.caption),
      at: m.timestamp,
    }))
    .filter((p) => p.img && p.url);
  return { posts, avatar: j.profilePictureUrl || null };
}

async function fromToken(handle, token) {
  const r = await fetch(`https://graph.instagram.com/me/media?fields=media_type,media_url,thumbnail_url,permalink,caption,timestamp&limit=${PER_ACCOUNT * 2}&access_token=${encodeURIComponent(token)}`);
  if (!r.ok) return null;
  const { data = [] } = await r.json();
  const posts = data.map((m) => ({ handle, url: m.permalink, img: m.media_type === 'VIDEO' ? m.thumbnail_url : m.media_url, caption: clean(m.caption), at: m.timestamp })).filter((p) => p.img && p.url);
  return { posts, avatar: null };
}

async function load(handle, env) {
  try {
    const feed = env[`IG_FEED_${suffix(handle)}`] || FEEDS[handle];
    if (feed) return await fromFeed(handle, feed);
    const token = env[`IG_TOKEN_${suffix(handle)}`];
    if (token) return await fromToken(handle, token);
  } catch {}
  return null;
}

export async function onRequestGet({ request, env, waitUntil }) {
  const cache = caches.default;
  const key = new Request(new URL('/api/instagram?v=2', request.url).toString());
  const hit = await cache.match(key);
  if (hit) return hit;
  const results = await Promise.all(ACCOUNTS.map((h) => load(h, env)));
  const avatars = {};
  ACCOUNTS.forEach((h, i) => results[i]?.avatar && (avatars[h] = results[i].avatar));
  // Newest first across all accounts, at most PER_ACCOUNT from each.
  const posts = results
    .flatMap((r) => (r?.posts || []).slice(0, PER_ACCOUNT))
    .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
  const res = new Response(JSON.stringify({ avatars, posts }), {
    headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=1800' },
  });
  waitUntil(cache.put(key, res.clone()));
  return res;
}
