// Serves every TorqEvents page from one Cloudflare Pages project.
// portal.torqevents.com is the employee portal; each public form keeps its own link.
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

export async function onRequest(context) {
  const url = new URL(context.request.url);
  if (url.pathname.startsWith('/api/') || url.pathname === '/unsubscribe') return context.next();

  // ?site=careers lets you preview a public site on the *.pages.dev address before DNS is switched.
  const sub = url.searchParams.get('site') || url.hostname.split('.')[0].toLowerCase();
  const target = SITES[sub];
  if (target && (url.pathname === '/' || url.pathname === '/index.html')) {
    const res = await context.env.ASSETS.fetch(new URL(target, url.origin));
    return new Response(res.body, res);
  }
  return context.next();
}
