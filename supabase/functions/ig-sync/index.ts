// ig-sync: pulls Shira's new Instagram posts (official Instagram API with Instagram Login, never scraping),
// copies the photos into the `photos` bucket and drops each post into public.ig_inbox for "publish / skip" in the admin.
// Publishing goes through the WhatsApp bot (it asks Shira about every new post). The old "#לאתר publishes by itself"
// shortcut is off (AUTO_PUBLISH), so nothing reaches the site without her answer.
//
// Called by:
//   - pg_cron once a day, with header x-sync-secret = ig_state.sync_secret
//   - the admin (signed-in editor), with body {action: "status" | "sync" | "set_token" | "restore", token?, ig_id?}
// On first connect, posts already on Instagram are recorded as skipped (baseline); only later posts arrive as new.
//
// Two kinds of token work:
//   - Instagram Login (older apps): "IG..." token, graph.instagram.com, 60 days, refreshed here.
//   - Unified Login (Meta apps created from late 2026): system-user "EAA..." token from a Facebook Login for Business
//     configuration, graph.facebook.com, no expiry. /me is the system user, so the Instagram account id is looked up.
// Deploy with --no-verify-jwt (auth is checked here).

import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const IG = "https://graph.instagram.com";
const FB = "https://graph.facebook.com/v21.0";
const SHIRA_IG_ID = "17841401378989780"; // shiragolan_interiordesigner, as shown in the Meta dashboard (fallback lookup)
const isIgToken = (t: string) => t.startsWith("IG");
const PUBLISH_TAG = "#לאתר";
const AUTO_PUBLISH = false; // 7.12.2026: off, everything goes through the bot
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

async function ig(path: string, token: string, base = IG) {
  const sep = path.includes("?") ? "&" : "?";
  const r = await fetch(`${base}${path}${sep}access_token=${encodeURIComponent(token)}`);
  const body = await r.json().catch(() => ({}));
  if (!r.ok || body.error) throw new Error("Instagram: " + (body.error?.message || r.status));
  return body;
}

// Long-lived tokens last 60 days; refresh once fewer than 20 days are left (needs the token to be 24h+ old).
async function freshToken(s: State): Promise<string> {
  if (!s.token) throw new Error("no token");
  if (!isIgToken(s.token)) return s.token; // system-user tokens do not expire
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
  // Instagram wraps text in invisible direction marks (U+2066-2069, U+200E/F, U+202A-202E): drop them first
  let t = l.replace(/[\u2066-\u2069\u200e\u200f\u202a-\u202e]/g, "").replace(/[#@][^\s#@]+/g, "").replace(/\p{Extended_Pictographic}|️|‍/gu, "").replace(/\s+/g, " ").trim();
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

// Which API to call and which Instagram account the token belongs to.
type Acct = { base: string; id: string; username: string };
async function account(token: string): Promise<Acct> {
  if (isIgToken(token)) {
    const me = await ig("/me?fields=user_id,username", token);
    return { base: IG, id: "me", username: me.username };
  }
  const tries: (() => Promise<Acct | null>)[] = [
    async () => {
      const r = await ig("/me/assigned_instagram_accounts?fields=id,username", token, FB);
      const a = (r.data || [])[0];
      return a ? { base: FB, id: a.id, username: a.username } : null;
    },
    async () => {
      const r = await ig("/me/accounts?fields=instagram_business_account{id,username}", token, FB);
      const a = (r.data || []).map((p: { instagram_business_account?: { id: string; username: string } }) => p.instagram_business_account).find(Boolean);
      return a ? { base: FB, id: a.id, username: a.username } : null;
    },
    async () => {
      const a = await ig(`/${SHIRA_IG_ID}?fields=id,username`, token, FB);
      return { base: FB, id: a.id, username: a.username };
    },
  ];
  let last = "";
  for (const t of tries) {
    try {
      const a = await t();
      if (a) return a;
    } catch (e) {
      last = String((e as Error).message);
    }
  }
  throw new Error("no Instagram account for this token" + (last ? ` (${last})` : ""));
}

const FIELDS = "id,caption,media_type,media_url,permalink,timestamp,children{media_type,media_url}";
const feed = async (token: string, a?: Acct): Promise<Media[]> => {
  a = a || (await account(token));
  return (await ig(`/${a.id}/media?fields=${encodeURIComponent(FIELDS)}&limit=25`, token, a.base)).data || [];
};

// Publish an inbox row as a project, on top of the list.
async function publish(igId: string, title: string, titleEn: string, images: string[]) {
  const { data: first } = await db.from("projects").select("sort").order("sort", { ascending: true }).limit(1);
  const sort = (first?.[0]?.sort ?? 1) - 1;
  const { data: p, error } = await db.from("projects").insert({
    title: title || titleEn || "פרויקט חדש",
    title_en: titleEn,
    place: "",
    place_en: "",
    images,
    hidden: false,
    big: false,
    sort,
  }).select("id").single();
  if (error) throw new Error("projects insert: " + error.message);
  await db.from("ig_inbox").update({ status: "published", project_id: p.id }).eq("ig_id", igId);
}

// First connection: remember what is already on Instagram without importing it (no inbox flood, no surprise
// auto-publish of old #לאתר posts). Older posts can still be brought in from "skipped" in the admin.
async function baseline(token: string) {
  const { count } = await db.from("ig_inbox").select("ig_id", { count: "exact", head: true });
  if (count) return 0;
  const rows = (await feed(token)).map((m) => ({
    ig_id: m.id,
    caption: m.caption || "",
    permalink: m.permalink || "",
    media_type: m.media_type,
    taken_at: m.timestamp || null,
    images: [],
    ...suggestTitles(m.caption || ""),
    status: "skipped",
  }));
  if (rows.length) {
    const { error } = await db.from("ig_inbox").upsert(rows, { onConflict: "ig_id", ignoreDuplicates: true });
    if (error) throw new Error("baseline: " + error.message);
  }
  return rows.length;
}

// Bring a skipped post back into the inbox (copies its photos if they were never copied).
async function restore(s: State, igId: string) {
  const { data: row, error } = await db.from("ig_inbox").select("*").eq("ig_id", igId).single();
  if (error || !row) throw new Error("not found");
  let images: string[] = row.images || [];
  if (!images.length) {
    const token = await freshToken(s);
    const m: Media = await ig(`/${encodeURIComponent(igId)}?fields=${encodeURIComponent(FIELDS)}`, token, isIgToken(token) ? IG : FB);
    images = await copyPhotos(m);
  }
  if (!images.length) throw new Error("no photos in this post");
  await db.from("ig_inbox").update({ images, status: "new" }).eq("ig_id", igId);
  return { restored: igId, images: images.length };
}

async function sync(s: State) {
  const token = await freshToken(s);
  const items = await feed(token);

  const { data: known, error } = await db.from("ig_inbox").select("ig_id,status,images,title,title_en")
    .in("ig_id", items.map((m) => m.id));
  if (error) throw new Error("ig_inbox: " + error.message);
  const byId = new Map((known || []).map((k) => [k.ig_id, k]));

  let added = 0, published = 0;

  // #לאתר added to a caption after the post was already pulled into the inbox
  for (const m of items) {
    const k = byId.get(m.id);
    if (AUTO_PUBLISH && k?.status === "new" && (m.caption || "").includes(PUBLISH_TAG) && k.images?.length) {
      await db.from("ig_inbox").update({ caption: m.caption }).eq("ig_id", m.id);
      await publish(m.id, k.title, k.title_en, k.images);
      published++;
    }
  }

  // new posts: the feed is newest-first; handle oldest-first so the newest ends on top of the site
  const unseen = items.filter((m) => !byId.has(m.id));
  const batch = unseen.slice(0, PER_RUN).reverse();
  for (const m of batch) {
    const caption = m.caption || "";
    const images = photoUrls(m).length ? await copyPhotos(m) : [];
    const sug = suggestTitles(caption);
    const { error: e1 } = await db.from("ig_inbox").insert({
      ig_id: m.id,
      caption,
      permalink: m.permalink || "",
      media_type: m.media_type,
      taken_at: m.timestamp || null,
      images,
      ...sug,
      status: images.length ? "new" : "skipped", // video-only posts are remembered but not shown
    });
    if (e1) throw new Error("ig_inbox insert: " + e1.message);
    if (!images.length) continue;
    added++;
    if (AUTO_PUBLISH && caption.includes(PUBLISH_TAG)) {
      await publish(m.id, sug.title, sug.title_en, images);
      published++;
    }
  }
  await setState({ last_sync_at: new Date().toISOString(), last_error: null });
  return { checked: items.length, added, published, more: unseen.length > batch.length };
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
      const a = await account(token); // throws if the token is wrong
      const days = isIgToken(token) ? 60 : 3650; // system-user tokens do not expire
      await setState({ token, username: a.username, token_expires_at: new Date(Date.now() + days * 864e5).toISOString(), last_error: null });
      const existing = await baseline(token);
      return json({ connected: true, username: a.username, existing });
    }
    if (!s.token) return json({ error: "not connected" }, 400);
    if (!viaCron && body.action === "restore") return json(await restore(s, String(body.ig_id || "")));
    return json(await sync(s));
  } catch (e) {
    const msg = String((e as Error).message || e);
    await setState({ last_error: msg });
    return json({ error: msg }, 500);
  }
});
