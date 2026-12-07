// Branded TorqEvents email layout.
// Message bodies are written in a tiny, staff-friendly format:
//   ## Heading        -> section heading
//   **bold**          -> bold text
//   - item / 1. item  -> lists
//   [Button](url)     -> red button (on its own line)
//   {{name}}          -> filled from the recipient's data

const C = { bg: '#0a0908', card: '#141210', line: '#2a2622', text: '#f3efe9', dim: '#a39d95', red: '#e2222c' };
const FONT = "'Helvetica Neue',Helvetica,Arial,sans-serif";

export const LINKS = {
  website: 'https://torqevents.com',
  linktree: 'https://linktr.ee/torqevents',
  instagram: 'https://instagram.com/thetorqevents',
  tiktok: 'https://www.tiktok.com/@thetorqevents',
  facebook: 'https://facebook.com/torqevents',
  phone: '+1 470-935-1840',
};

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function fill(text, data = {}) {
  return String(text ?? '').replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (m, k) => {
    const v = data[k.toLowerCase()];
    return v === undefined || v === null || v === '' ? '' : String(v);
  });
}

function inline(s) {
  return esc(s)
    .replace(/\*\*(.+?)\*\*/g, `<strong style="color:${C.text}">$1</strong>`)
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, `<a href="$2" style="color:${C.red};text-decoration:underline">$1</a>`)
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, `$1<a href="$2" style="color:${C.red};text-decoration:underline">$2</a>`);
}

function bodyHtml(body) {
  const lines = String(body).replace(/\r/g, '').split('\n');
  const out = [];
  let list = null, para = [];
  const flushPara = () => { if (para.length) { out.push(`<p style="margin:0 0 16px;font:16px/1.6 ${FONT};color:${C.text}">${para.map(inline).join('<br>')}</p>`); para = []; } };
  const flushList = () => {
    if (list) {
      const tag = list.type;
      out.push(`<${tag} style="margin:0 0 18px;padding-left:22px;font:16px/1.6 ${FONT};color:${C.text}">${list.items.map(i => `<li style="margin:0 0 6px">${inline(i)}</li>`).join('')}</${tag}>`);
      list = null;
    }
  };
  for (const raw of lines) {
    const line = raw.trim();
    let m;
    if (!line) { flushPara(); flushList(); continue; }
    if ((m = line.match(/^##\s+(.*)/))) {
      flushPara(); flushList();
      out.push(`<h2 style="margin:26px 0 10px;font:700 13px/1.3 ${FONT};letter-spacing:.14em;text-transform:uppercase;color:${C.red}">${inline(m[1])}</h2>`);
      continue;
    }
    if ((m = line.match(/^!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)$/))) {
      // Image on its own line (used for the check-in QR code): white tile so phones' scanners read it.
      flushPara(); flushList();
      out.push(`<table role="presentation" cellpadding="0" cellspacing="0" align="center" style="margin:6px auto 14px"><tr><td style="background:#ffffff;border-radius:12px;padding:14px"><img src="${esc(m[2])}" width="220" height="220" alt="${esc(m[1])}" style="display:block;width:220px;height:220px;border:0"></td></tr></table>`);
      continue;
    }
    if ((m = line.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/))) {
      flushPara(); flushList();
      out.push(`<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 22px"><tr><td style="background:${C.red};border-radius:6px"><a href="${esc(m[2])}" style="display:inline-block;padding:14px 26px;font:700 15px ${FONT};color:#ffffff;text-decoration:none;letter-spacing:.03em">${esc(m[1])}</a></td></tr></table>`);
      continue;
    }
    if ((m = line.match(/^[-•]\s+(.*)/))) { flushPara(); if (!list || list.type !== 'ul') { flushList(); list = { type: 'ul', items: [] }; } list.items.push(m[1]); continue; }
    if ((m = line.match(/^\d+[.)]\s+(.*)/))) { flushPara(); if (!list || list.type !== 'ol') { flushList(); list = { type: 'ol', items: [] }; } list.items.push(m[1]); continue; }
    flushList();
    para.push(line);
  }
  flushPara(); flushList();
  return out.join('\n');
}

export function toText(body, { unsubscribeUrl } = {}) {
  const t = String(body)
    .replace(/^!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)$/gm, '')
    .replace(/^##\s+(.*)$/gm, (m, h) => `\n${h.toUpperCase()}`)
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/gm, '$1: $2')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '$1 ($2)');
  return `${t.trim()}\n\n—\nTorqEvents, LLC\n${LINKS.website} · ${LINKS.linktree}\nInstagram & TikTok: @thetorqevents · ${LINKS.phone}` +
    (unsubscribeUrl ? `\n\nUnsubscribe: ${unsubscribeUrl}` : '');
}

export function renderEmail({ subject, body, preheader = '', logoUrl, unsubscribeUrl, mailingAddress }) {
  const social = [['Website', LINKS.website], ['Instagram', LINKS.instagram], ['TikTok', LINKS.tiktok], ['Facebook', LINKS.facebook], ['All links', LINKS.linktree]]
    .map(([n, u]) => `<a href="${u}" style="color:${C.text};text-decoration:none;font:600 12px ${FONT};letter-spacing:.06em;text-transform:uppercase">${n}</a>`)
    .join(`<span style="color:${C.line}">&nbsp;&nbsp;|&nbsp;&nbsp;</span>`);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark light"><meta name="supported-color-schemes" content="dark light"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:${C.bg};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.bg}"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px">
  <tr><td style="height:4px;background:${C.red};border-radius:4px 4px 0 0;font-size:0;line-height:0">&nbsp;</td></tr>
  <tr><td align="center" style="background:${C.card};padding:30px 32px 22px;border-left:1px solid ${C.line};border-right:1px solid ${C.line}">
    <a href="${LINKS.website}"><img src="${esc(logoUrl)}" width="180" alt="TorqEvents" style="display:block;width:180px;max-width:60%;height:auto;border:0"></a>
  </td></tr>
  <tr><td style="background:${C.card};padding:8px 36px 30px;border-left:1px solid ${C.line};border-right:1px solid ${C.line}">
    ${bodyHtml(body)}
  </td></tr>
  <tr><td style="background:#0f0d0c;padding:24px 32px;border:1px solid ${C.line};border-top:1px solid ${C.line};border-radius:0 0 6px 6px" align="center">
    <div style="margin:0 0 12px">${social}</div>
    <p style="margin:0 0 6px;font:13px/1.5 ${FONT};color:${C.dim}">Questions? Just reply to this email · ${LINKS.phone}</p>
    <p style="margin:0;font:12px/1.5 ${FONT};color:${C.dim}">${esc(mailingAddress || 'TorqEvents, LLC')}</p>
    ${unsubscribeUrl ? `<p style="margin:10px 0 0;font:12px/1.5 ${FONT};color:${C.dim}">Don't want these emails? <a href="${esc(unsubscribeUrl)}" style="color:${C.dim};text-decoration:underline">Unsubscribe</a></p>` : ''}
  </td></tr>
</table></td></tr></table></body></html>`;
}
