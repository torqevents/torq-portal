// TorqEvents Worker: serves the team portal, every public form, the email system and the Team Hub.
import * as send from './email/send.js';
import * as preview from './email/preview.js';
import * as templates from './email/templates.js';
import * as log from './email/log.js';
import * as cancel from './email/cancel.js';
import * as notify from './email/notify.js';
import * as events from './email/events.js';
import * as decision from './email/decision.js';
import * as interview from './email/interview.js';
import * as unsubscribe from './unsubscribe.js';
import { onRequest as hub } from './hub.js';
import * as chat from './chat.js';
import * as agree from './agreements.js';
import * as sales from './sales.js';
import * as trainings from './trainings.js';
import * as onboard from './onboard.js';
import * as qr from './qr.js';
import * as media from './media.js';
import * as live from './live.js';
import * as invoices from './invoices.js';
import * as money from './money.js';
export { ChatLive } from './live.js';
import * as audience from './audience.js';
import { runDueJobs } from './jobs.js';
import * as tix from './tickets.js';
import * as shows from './shows.js';
import * as biz from './business.js';
import { runTicketJobs } from './tickets-mail.js';
import { json, requireTeam, emailScope } from './lib/server.js';

// Each public form keeps its own link; portal.torqevents.com is the employee portal.
const SITES = {
  vehiclesubmission: '/sites/vehiclesubmission/',
  careers: '/sites/careers/',
  checkin: '/sites/checkin/',
  vote: '/sites/vote/',
  sponsor: '/partner',
  sponsors: '/partner',
  ambassador: '/ambassadors',
  ambassadors: '/ambassadors',
  tickets: '/tickets',
  ticket: '/tickets',
  media: '/media',
  join: '/join',
  business: '/business',
  subscribe: '/join',
};

const EMAIL = { send, preview, templates, log, cancel, notify, events, decision, interview };
const TIX = {
  event: tix.event, promo: tix.promo, checkout: tix.checkout, 'demo-pay': tix.demoPay, stripe: tix.stripeHook,
  order: tix.getOrder, ticket: tix.getTicket, offer: tix.offerTrack, find: tix.find, verify: tix.verify,
  scan: tix.scan, stats: tix.stats, orders: tix.orders, 'order-tickets': tix.orderTickets, action: tix.action, setup: tix.setup,
};

function pick(mod, method) {
  const name = 'onRequest' + method[0] + method.slice(1).toLowerCase();
  return mod[name] || mod.onRequest;
}

export default {
  // Every minute: send any scheduled emails that are due.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runDueJobs(env)); ctx.waitUntil(runTicketJobs(env)); ctx.waitUntil(chat.runChatJobs(env, new Date(event.scheduledTime || Date.now())));
    // Once a day: touch the Brevo key so it never expires from 90 days of no use (it is only a backup).
    const t = new Date(event.scheduledTime || Date.now());
    // Once a day at 8:05 AM Eastern: tell the team about sponsorships that are ending (30 days, 7 days, ended).
    if (t.getUTCHours() === 13 && t.getUTCMinutes() === 5) ctx.waitUntil(invoices.sponsorEndAlerts(env).catch(() => {}));
    if (env.BREVO_API_KEY && t.getUTCHours() === 0 && t.getUTCMinutes() === 7) {
      ctx.waitUntil(fetch('https://api.brevo.com/v3/smtp/statistics/aggregatedReport?days=1', { headers: { 'api-key': env.BREVO_API_KEY, accept: 'application/json' } }).catch(() => {}));
    }
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const p = url.pathname;
    const c = { request, env, ctx, params: {} };

    if (p.startsWith('/api/email/')) {
      const mod = EMAIL[p.slice('/api/email/'.length).replace(/\/$/, '')];
      const fn = mod && pick(mod, request.method);
      return fn ? fn(c) : json({ error: 'Not found' }, 404);
    }
    if (p.startsWith('/api/hub/')) {
      c.params.path = p.slice('/api/hub/'.length).split('/').filter(Boolean);
      return hub(c);
    }
    // Team Hub Messages and Meetings (encrypted)
    if (p === '/api/chat/live') return live.connect(request, env);
    if (p.startsWith('/api/chat/')) return chat.route(c, p.slice(10).replace(/\/$/, ''));
    if (p === '/api/meet-ics') return chat.ics(c);
    // Sponsorship agreements (made in Business Manager, signed online by both sides)
    if (p.startsWith('/api/inv/')) return invoices.route(c, p.slice(9).replace(/\/$/, ''));
    if (p.startsWith('/api/money/')) return money.route(c, p.slice(11).replace(/\/$/, ''));
    if (p.startsWith('/api/agree/')) return agree.route(c, p.slice(11).replace(/\/$/, ''));
    // Team Hub Sponsor sales tracker (access by the "sales.leads" permission)
    if (p.startsWith('/api/sales/')) return sales.route(c, p.slice(11).replace(/\/$/, ''));
    if (p.startsWith('/api/train/')) return trainings.route(c, p.slice(11).replace(/\/$/, ''));
    // Careers onboarding documents + team account creation (Team Hub → Hiring)
    if (p.startsWith('/api/onboard/')) return onboard.route(c, p.slice(13).replace(/\/$/, ''));
    if (p === '/api/qr.png') return qr.onRequestGet(c);
    // Careers interview invites: the applicant picks one of the two times the team offered.
    if (p === '/api/interview') return request.method === 'POST' ? interview.publicPick(c) : interview.publicInfo(c);
    if (p === '/api/interview/ics') return interview.publicIcs(c);

    // Events manager (one show record for tickets and every form)
    if (p === '/api/shows') return shows.publicList(c);
    if (p === '/api/shows/all') return shows.all(c);
    if (p === '/api/shows/save' && request.method === 'POST') return shows.save(c);
    if (p === '/api/shows/archive' && request.method === 'POST') return shows.archive(c);
    if (p === '/api/shows/delete' && request.method === 'POST') return shows.remove(c);
    if (p === '/api/shows/announce' && request.method === 'POST') return shows.announce(c);

    // TORQ Business Manager (sponsor logins, leads, results) and its team controls
    if (p.startsWith('/api/biz/')) return biz.route(c, p.slice(9).replace(/\/$/, ''));

    // TORQ Tickets
    if (p.startsWith('/api/tix/')) {
      const r = TIX[p.slice(9).replace(/\/$/, '')];
      return r ? r(c) : json({ error: 'Not found' }, 404);
    }
    // Ticket pages: /t/<token> (single ticket) and /order/<id> (after checkout) both open the ticket site.
    if (/^\/(t|order)\/[A-Za-z0-9_]+\/?$/.test(p)) return env.ASSETS.fetch(new Request(new URL('/tickets', url.origin), request));

    // Media pass applications
    if (p === '/api/media/apply' && request.method === 'POST') return media.apply(c);
    if (p === '/api/media/list') return media.list(c);
    if (p === '/api/media/status' && request.method === 'POST') return media.status(c);

    // Subscribers, campaigns and campaign images
    if (p === '/api/subscribe' && request.method === 'POST') return audience.subscribe(c);
    // Subscriber lists and campaigns are for people with full Email Center access only.
    if ((p.startsWith('/api/subscribers') || p === '/api/campaigns') && (await emailScope(env, await requireTeam(request, env))) !== 'all') return json({ error: 'You don’t have access to subscriber lists and campaigns.' }, 403);
    if (p === '/api/subscribers') return audience.listSubs(c);
    if (p === '/api/subscribers/import' && request.method === 'POST') return audience.importSubs(c);
    if (p === '/api/subscribers/remove' && request.method === 'POST') return audience.removeSubs(c);
    if (p === '/api/subscribers/sync' && request.method === 'POST') return audience.syncLists(c);
    if (p === '/api/campaigns') return request.method === 'POST' ? audience.createCampaign(c) : audience.listCampaigns(c);
    if (p === '/api/email/image' && request.method === 'POST') return audience.uploadImage(c);
    if (p.startsWith('/api/img/')) { c.params.id = p.slice(9); return audience.serveImage(c); }
    if (p === '/unsubscribe') {
      const fn = pick(unsubscribe, request.method);
      return fn ? fn(c) : new Response('Method not allowed', { status: 405 });
    }

    // ?site=careers previews a public site on the workers.dev address before the domains are switched.
    const sub = url.searchParams.get('site') || url.hostname.split('.')[0].toLowerCase();
    const target = SITES[sub];
    // sponsor.torqevents.com: the info page lives at / and the application form at /apply.
    if ((sub === 'sponsor' || sub === 'sponsors') && (p === '/apply' || p === '/apply/')) {
      return env.ASSETS.fetch(new Request(new URL('/sponsors', url.origin), request));
    }
    if (target && p === '/') {
      return env.ASSETS.fetch(new Request(new URL(target, url.origin), request));
    }
    return env.ASSETS.fetch(request);
  },
};
