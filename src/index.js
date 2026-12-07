// TorqEvents Worker: serves the team portal, every public form, the email system and the Team Hub.
import * as send from './email/send.js';
import * as preview from './email/preview.js';
import * as templates from './email/templates.js';
import * as log from './email/log.js';
import * as cancel from './email/cancel.js';
import * as notify from './email/notify.js';
import * as unsubscribe from './unsubscribe.js';
import { onRequest as hub } from './hub.js';
import * as qr from './qr.js';
import { json } from './lib/server.js';

// Each public form keeps its own link; portal.torqevents.com is the employee portal.
const SITES = {
  vehiclesubmission: '/sites/vehiclesubmission/',
  careers: '/sites/careers/',
  checkin: '/sites/checkin/',
  vote: '/sites/vote/',
  sponsor: '/sponsors',
  sponsors: '/sponsors',
  ambassador: '/ambassadors',
  ambassadors: '/ambassadors',
};

const EMAIL = { send, preview, templates, log, cancel, notify };

function pick(mod, method) {
  const name = 'onRequest' + method[0] + method.slice(1).toLowerCase();
  return mod[name] || mod.onRequest;
}

export default {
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
    if (p === '/api/qr.png') return qr.onRequestGet(c);
    if (p === '/unsubscribe') {
      const fn = pick(unsubscribe, request.method);
      return fn ? fn(c) : new Response('Method not allowed', { status: 405 });
    }

    // ?site=careers previews a public site on the workers.dev address before the domains are switched.
    const sub = url.searchParams.get('site') || url.hostname.split('.')[0].toLowerCase();
    const target = SITES[sub];
    if (target && (p === '/' || p === '/index.html')) {
      return env.ASSETS.fetch(new Request(new URL(target, url.origin), request));
    }
    return env.ASSETS.fetch(request);
  },
};
