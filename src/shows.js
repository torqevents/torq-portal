// Events manager: create a show once in the portal and choose where it appears.
// The show lives in D1 (tix_events) and is mirrored to Supabase "events" (supa_id), which the
// vehicle submission form, check-in, media passes, voting, Team Hub and Email Center already read.
//   GET  /api/shows          public: published shows and the parts they're open for
//   GET  /api/shows/all      team: every show with ticket numbers
//   POST /api/shows/save     admin: create or update a show + its VIP ticket
//   POST /api/shows/archive  admin: hide a show everywhere
import { json, requireTeam } from './lib/server.js';
import { rid } from './tickets.js';

const s = (v, n = 300) => String(v ?? '').trim().slice(0, n);
const sectorsOf = e => { try { return { tickets: 0, vehicles: 0, media: 0, ...JSON.parse(e.sectors || '{}') }; } catch { return { tickets: 0, vehicles: 0, media: 0 }; } };
const gallery = e => { try { return JSON.parse(e.gallery || '[]'); } catch { return []; } };

export async function publicList({ env }) {
  const rows = (await env.DB.prepare("SELECT * FROM tix_events WHERE COALESCE(archived,0) = 0 ORDER BY starts_at").all()).results || [];
  const shows = rows.map(e => ({ id: e.id, supa_id: e.supa_id, slug: e.slug, name: e.name, starts_at: e.starts_at, ends_at: e.ends_at, venue: e.venue, city: e.city, image: e.image, sectors: { ...sectorsOf(e), tickets: e.status === 'on_sale' ? 1 : 0 } }))
    .filter(x => x.sectors.tickets || x.sectors.vehicles || x.sectors.media);
  return new Response(JSON.stringify({ shows }), { headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=60', 'access-control-allow-origin': '*' } });
}

export async function all({ request, env }) {
  if (!(await requireTeam(request, env))) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const rows = (await env.DB.prepare('SELECT * FROM tix_events ORDER BY starts_at DESC').all()).results || [];
  const types = (await env.DB.prepare('SELECT * FROM tix_types ORDER BY sort').all()).results || [];
  const sold = (await env.DB.prepare("SELECT event_id, COALESCE(SUM(qty),0) tickets, COALESCE(SUM(total_cents),0) gross FROM tix_orders WHERE status = 'paid' AND demo = 0 GROUP BY event_id").all()).results || [];
  return json({ shows: rows.map(e => ({ ...e, gallery: gallery(e), sectors: { ...sectorsOf(e), tickets: e.status === 'on_sale' ? 1 : 0 }, types: types.filter(t => t.event_id === e.id), sales: sold.find(x => x.event_id === e.id) || { tickets: 0, gross: 0 } })) });
}

export async function save({ request, env }) {
  const me = await requireTeam(request, env);
  if (!me) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  if (!me.admin) return json({ error: 'Only admins can publish shows.' }, 403);
  const p = await request.json().catch(() => ({}));
  const name = s(p.name, 120);
  if (!name || !p.starts_at) return json({ error: 'Add a show name and a start date and time.' }, 400);
  const id = s(p.id, 80) || 'evt_' + rid(10);
  const sec = p.sectors || {};
  const sectors = JSON.stringify({ vehicles: sec.vehicles ? 1 : 0, media: sec.media ? 1 : 0 });
  const slug = (s(p.slug, 60) || name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || id;
  const clash = await env.DB.prepare('SELECT id FROM tix_events WHERE slug = ? AND id != ?').bind(slug, id).first();
  const fin = clash ? `${slug}-${rid(4).toLowerCase()}` : slug;
  const photos = (Array.isArray(p.gallery) ? p.gallery : []).map(u => s(u, 500)).filter(u => /^(https:\/\/|\/api\/img\/)/.test(u)).slice(0, 40);
  await env.DB.prepare(`INSERT INTO tix_events (id, slug, name, tagline, about, starts_at, ends_at, venue, address, city, image, gallery, fee_cents, status, supa_id, sectors, confirmed_link, archived)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0)
    ON CONFLICT(id) DO UPDATE SET slug=excluded.slug, name=excluded.name, tagline=excluded.tagline, about=excluded.about, starts_at=excluded.starts_at, ends_at=excluded.ends_at,
      venue=excluded.venue, address=excluded.address, city=excluded.city, image=excluded.image, gallery=excluded.gallery, status=excluded.status,
      supa_id=COALESCE(excluded.supa_id, tix_events.supa_id), sectors=excluded.sectors, confirmed_link=excluded.confirmed_link, archived=0`)
    .bind(id, fin, name, s(p.tagline, 200), s(p.about, 2000), s(p.starts_at, 40), s(p.ends_at, 40) || null, s(p.venue, 120), s(p.address, 200), s(p.city, 120),
      photos[0] || null, JSON.stringify(photos), 0, sec.tickets ? 'on_sale' : 'draft', s(p.supa_id, 80) || null, sectors, s(p.confirmed_link, 500) || null).run();

  // The VIP ticket for this show (one paid ticket type, editable in Tickets → Setup for anything more).
  if (p.vip) {
    const v = p.vip, tid = s(v.id, 40) || 'tt_' + rid(10);
    const num = (x, d = null) => x === '' || x == null ? d : Math.round(Number(x));
    await env.DB.prepare(`INSERT INTO tix_types (id, event_id, name, description, perks, price_cents, capacity, max_per_order, sales_end, badge, sort, active) VALUES (?,?,?,?,?,?,?,?,?,?,1,1)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, description=excluded.description, perks=excluded.perks, price_cents=excluded.price_cents, capacity=excluded.capacity, max_per_order=excluded.max_per_order, sales_end=excluded.sales_end, badge=excluded.badge`)
      .bind(tid, id, s(v.name, 60) || 'VIP', s(v.description, 300) || 'Early entry and VIP extras. Limited.', s(v.perks, 1000), num(v.price_cents, 0), num(v.capacity), num(v.max_per_order, 6), s(v.sales_end, 40) || null, s(v.badge, 30) || 'Limited').run();
  }
  return json({ ok: true, id, slug: fin });
}

export async function archive({ request, env }) {
  const me = await requireTeam(request, env);
  if (!me) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  if (!me.admin) return json({ error: 'Only admins can archive shows.' }, 403);
  const p = await request.json().catch(() => ({}));
  await env.DB.prepare("UPDATE tix_events SET archived = ?, status = CASE WHEN ? = 1 THEN 'ended' ELSE status END, sectors = CASE WHEN ? = 1 THEN '{\"vehicles\":0,\"media\":0}' ELSE sectors END WHERE id = ?")
    .bind(p.restore ? 0 : 1, p.restore ? 0 : 1, p.restore ? 0 : 1, s(p.id, 80)).run();
  return json({ ok: true });
}
