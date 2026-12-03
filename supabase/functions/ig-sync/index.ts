// ig-sync: pulls Shira's new Instagram posts (official Instagram API with Instagram Login, never scraping),
// copies the photos into the `photos` bucket and drops each post into public.ig_inbox for "publish / skip" in the admin.
// A caption containing #לאתר is published straight to the site.
//
// Called by:
//   - pg_cron once a day, with header x-sync-secret = ig_state.sync_secret
//   - the admin (signed-in editor), with body {action: "status" | "sync" | "set_token", token?}
// Deploy with --no-verify-jwt (auth is checked here).

import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const IG = "https://graph.instagram.com";
const PUBLISH_TAG = "#לאתר";
const PER_RUN = 8; // new posts handled per call; the rest wait for the next run (keeps under the time limit)

const db = createClient(SB_URL, SERVICE, { auth: { persistSession: false } });

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-sync-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

type State = {
  token: string | null;
  token_expires_at: string | null;
  username: string | null;
  sync_secret: string;
  last_sync_at: string | null;
  last_error: string | null;
};

async function getState(): Promise<State> {
  const { data, error } = await db.from("ig_state").select("*").eq("id", 1).single();
  if (error) throw new Error("ig_state: " + error.message);
  return data as State;
}
const setState = (patch: Partial<State>) => db.from("ig_state").update(patch).eq("id", 1);

async function isEditor(req: Request): Promise<boolean> {
  const auth = req.headers.get("Authorization");
  if (!auth) return false;
  const asUser = createClient(SB_URL, ANON, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const { data, error } = await asUser.rpc("is_editor");
  return !error && data === true;
}

async function ig(path: string, token: string) {
  const sep = path.includes("?") ? "&" : "?";
  const r = await fetch(`${IG}${path}${sep}access_token=${encodeURIComponent(token)}`);
  const body = await r.json().catch(() => ({}));
  if (!r.ok || body.error) throw new Error("Instagram: " + (body.error?.message || r.status));
  return body;
}

// Long-lived tokens last 60 days; refresh once fewer than 20 days are left (needs the token to be 24h+ old).
async function freshToken(s: State): Promise<string> {
  if (!s.token) throw new Error("no token");
  const left = s.token_expires_at ? Date.parse(s.token_expires_at) - Date.now() : 0;
  if (left > 20 * 864e5) return s.token;
  try {
    const r = await ig("/refresh_access_token?grant_type=ig_refresh_token", s.token);
    await setState({ token: r.access_token, token_expires_at: new Date(Date.now() + r.expires_in * 1000).toISOString() });
    return r.access_token;
  } catch (e) {
    if (left > 0) return s.token; // still valid, try again tomorrow
    throw e;
  }
}

// Captions are bilingual: take the first Hebrew line and the first English line as suggested titles.
const HEB = /[֐-׿]/;
function cleanLine(l: string) {
  let t = l.replace(/[#@][^\s#@]+/g, "").replace(/\p{Extended_Pictographic}|️|‍/gu, "").replace(/\s+/g, " ").trim();
  t = t.split(/(?<=[.!?|•])\s/)[0].replace(/[\s.,:;|•\-–—]+$/, "").trim();
  if (t.length > 70) t = t.slice(0, 70).replace(/\s+\S*$/, "") + "…";
  return t;
}
export function suggestTitles(caption: string) {
  const lines = caption.split(/\n+/).map(cleanLine).filter((l) => l.length >= 3);
  const he = lines.find((l) => HEB.test(l)) || "";
  const en = lines.find((l) => !HEB.test(l) && /[A-Za-z]{3}/.test(l)) || "";
  return { title: he, title_en: en };
}

type Media = {
  id: string;
  caption?: string;
  media_type: string;
  media_url?: string;
  permalink?: string;
  timestamp?: string;
  children?: { data: { media_type: string; media_url?: string }[] };
};

function photoUrls(m: Media): string[] {
  if (m.media_type === "IMAGE" && m.media_url) return [m.media_url];
  if (m.media_type === "CAROUSEL_ALBUM") {
    return (m.children?.data || []).filter((c) => c.media_type === "IMAGE" && c.media_url).map((c) => c.media_url!);
  }
  return []; // videos / reels: nothing to put in a photo gallery
}

async function copyPhotos(m: Media): Promise<string[]> {
  const out: string[] = [];
  const urls = photoUrls(m);
  for (let n = 0; n < urls.length; n++) {
    const r = await fetch(urls[n]);
    if (!r.ok) continue;
    const path = `ig/${m.id}/${n + 1}.jpg`;
    const { error } = await db.storage.from("photos").upload(path, await r.arrayBuffer(), {
      contentType: r.headers.get("content-type") || "image/jpeg",
      cacheControl: "31536000",
      upsert: true,
    });
    if (error) throw new Error("storage: " + error.message);
    out.push(db.storage.from("photos").getPublicUrl(path).data.publicUrl);
  }
  return out;
}

async function sync(s: State) {
  const token = await freshToken(s);
  const fields = "id,caption,media_type,media_url,permalink,timestamp,children{media_type,media_url}";
  const feed = await ig(`/me/media?fields=${encodeURIComponent(fields)}&limit=25`, token);
  const items: Media[] = feed.data || [];

  const { data: known, error } = await db.from("ig_inbox").select("ig_id").in("ig_id", items.map((m) => m.id));
  if (error) throw new Error("ig_inbox: " + error.message);
  const seen = new Set((known || []).map((k) => k.ig_id));
  const fresh = items.filter((m) => !seen.has(m.id)).slice(0, PER_RUN);

  let added = 0, published = 0;
  for (const m of fresh) {
    const caption = m.caption || "";
    const images = photoUrls(m).length ? await copyPhotos(m) : [];
    const sug = suggestTitles(caption);
    const row = {
      ig_id: m.id,
      caption,
      permalink: m.permalink || "",
      media_type: m.media_type,
      taken_at: m.timestamp || null,
      images,
      ...sug,
      status: images.length ? "new" : "skipped", // video-only posts are remembered but not shown
    };
    const { error: e1 } = await db.from("ig_inbox").insert(row);
    if (e1) throw new Error("ig_inbox insert: " + e1.message);
    if (images.length) added++;

    if (images.length && caption.includes(PUBLISH_TAG)) {
      // newest on top: one above the current first project
      const { data: first } = await db.from("projects").select("sort").order("sort", { ascending: true }).limit(1);
      const sort = (first?.[0]?.sort ?? 1) - 1;
      const { data: p, error: e2 } = await db.from("projects").insert({
        title: sug.title || sug.title_en || "פרויקט חדש",
        title_en: sug.title_en,
        place: "",
        place_en: "",
        images,
        hidden: false,
        big: false,
        sort,
      }).select("id").single();
      if (e2) throw new Error("projects insert: " + e2.message);
      await db.from("ig_inbox").update({ status: "published", project_id: p.id }).eq("ig_id", m.id);
      published++;
    }
  }
  await setState({ last_sync_at: new Date().toISOString(), last_error: null });
  return { checked: items.length, added, published, more: items.filter((m) => !seen.has(m.id)).length > fresh.length };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const body = await req.json().catch(() => ({}));
  let s: State;
  try {
    s = await getState();
  } catch (e) {
    return json({ error: String((e as Error).message) }, 500);
  }

  const secret = req.headers.get("x-sync-secret");
  const viaCron = !!secret && secret === s.sync_secret;
  if (!viaCron && !(await isEditor(req))) return json({ error: "forbidden" }, 403);

  try {
    if (!viaCron && body.action === "status") {
      return json({
        connected: !!s.token,
        username: s.username,
        token_expires_at: s.token_expires_at,
        last_sync_at: s.last_sync_at,
        last_error: s.last_error,
      });
    }
    if (!viaCron && body.action === "set_token") {
      const token = String(body.token || "").trim();
      if (!token) return json({ error: "missing token" }, 400);
      const me = await ig("/me?fields=user_id,username", token); // throws if the token is wrong
      await setState({ token, username: me.username, token_expires_at: new Date(Date.now() + 60 * 864e5).toISOString(), last_error: null });
      return json({ connected: true, username: me.username });
    }
    if (!s.token) return json({ error: "not connected" }, 400);
    return json(await sync(s));
  } catch (e) {
    const msg = String((e as Error).message || e);
    await setState({ last_error: msg });
    return json({ error: msg }, 500);
  }
});
