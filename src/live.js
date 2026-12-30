// Instant message alerts for the Team Hub.
// One Durable Object keeps an open WebSocket per signed-in browser. When someone sends a message,
// the server tells this object who's in that conversation, and it pings only their open sockets.
// The ping carries no message text: just "something new in conversation X", then the browser fetches
// it the normal (encrypted) way. Sockets hibernate while idle, so an open Team Hub costs next to nothing.
import { DurableObject } from 'cloudflare:workers';
import { requireTeam, json } from './lib/server.js';

export class ChatLive extends DurableObject {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/notify') {
      const { to = [], data = {} } = await request.json().catch(() => ({}));
      const msg = JSON.stringify(data); let n = 0;
      for (const id of new Set(to)) for (const ws of this.ctx.getWebSockets('u:' + id)) { try { ws.send(msg); n++; } catch (e) {} }
      return json({ sent: n });
    }
    const uid = request.headers.get('x-torq-uid');
    if (!uid || request.headers.get('upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1], ['u:' + uid]);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    return new Response(null, { status: 101, webSocket: pair[0] });
  }
  webSocketMessage() {}
  webSocketClose(ws, code) { try { ws.close(code, 'bye'); } catch (e) {} }
  webSocketError() {}
}

const hub = env => env.LIVE.get(env.LIVE.idFromName('team-hub'));

// GET /api/chat/live?t=<access token> → WebSocket (browsers can't send headers on WebSockets, so the token rides in the URL once).
export async function connect(request, env) {
  if (!env.LIVE) return new Response('Live updates are off', { status: 503 });
  const t = new URL(request.url).searchParams.get('t') || '';
  const me = await requireTeam(new Request(request.url, { headers: { authorization: 'Bearer ' + t } }), env);
  if (!me) return new Response('Sign in again', { status: 401 });
  const h = new Headers(request.headers); h.set('x-torq-uid', me.id);
  return hub(env).fetch(new Request('https://live/connect', { headers: h }));
}

// Tell these people's open Team Hubs that something changed. Never throws.
export async function notify(env, to, data) {
  if (!env.LIVE || !to || !to.length) return;
  try { await hub(env).fetch('https://live/notify', { method: 'POST', body: JSON.stringify({ to, data }) }); } catch (e) {}
}
