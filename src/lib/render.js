// TorqEvents email layouts.
// Message bodies are written in a tiny, staff-friendly format:
//   ## Heading        -> section heading
//   **bold**          -> bold text
//   - item / 1. item  -> lists
//   [Button](url)     -> red button (on its own line)
//   ![alt](url)       -> image on its own line (check-in QR codes)
//   {{name}}          -> filled from the recipient's data
//   ::feature | 01 | Title | text      -> feature cards, two across (one per row on phones)
//   ::buttons | Label | url | Label | url  -> a red button and an outline button side by side
//   ::invoice | number | amount due | due line | billed to | issued   -> invoice card (followed by the lines below)
//   ::iline | what it's for | amount     ::ipay | Payment 1 of 2 · due Jan 5 | amount | paid/next     ::itotal | label | amount
//
// Two styles:
//   branded  - TORQ header, red accents, buttons. Light by default; switches to TORQ black in dark mode.
//   personal - looks like a normal email from a person: no header image, plain links. Best for cold
//              outreach, because Gmail is much more likely to put it in Primary instead of Promotions.
//
// Dark mode: the design is light by default (what Gmail and most apps expect). Apple Mail, iOS Mail and
// Outlook get a real dark version through the media query below. Gmail's app inverts colours itself, so
// the logo lives inside a header image with its own black background; images are never inverted.

const L = { bg: '#f3f1ee', card: '#ffffff', line: '#e6e1db', text: '#151312', dim: '#6b6460', red: '#d81f29', soft: '#faf8f6' };
const D = { bg: '#0a0908', card: '#141210', line: '#2a2622', text: '#f3efe9', dim: '#a39d95', red: '#ff4d55', soft: '#1b1816' };
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI','Helvetica Neue',Helvetica,Arial,sans-serif";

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
    .replace(/\*\*(.+?)\*\*/g, `<strong class="tx" style="color:${L.text};font-weight:700">$1</strong>`)
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, `<a class="lk" href="$2" style="color:${L.red};text-decoration:underline">$1</a>`)
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, `$1<a class="lk" href="$2" style="color:${L.red};text-decoration:underline">$2</a>`);
}

function bodyHtml(body, style) {
  const personal = style === 'personal';
  const P = `margin:0 0 16px;font:${personal ? '15px/1.6' : '16px/1.65'} ${FONT};color:${L.text}`;
  const lines = String(body).replace(/\r/g, '').split('\n');
  const out = [];
  let list = null, para = [];
  const flushPara = () => { if (para.length) { out.push(`<p class="tx" style="${P}">${para.map(inline).join('<br>')}</p>`); para = []; } };
  const flushList = () => {
    if (list) {
      out.push(`<${list.type} class="tx" style="margin:0 0 18px;padding-left:22px;font:${personal ? '15px/1.6' : '16px/1.6'} ${FONT};color:${L.text}">${list.items.map(i => `<li style="margin:0 0 6px">${inline(i)}</li>`).join('')}</${list.type}>`);
      list = null;
    }
  };
  let products = [], features = [], inv = null;
  const flushInv = () => { if (inv) { out.push(invoiceCard(inv)); inv = null; } };
  const flushProducts = () => { flushInv(); if (products.length) { out.push(productGrid(products)); products = []; } if (features.length) { out.push(featureGrid(features)); features = []; } };
  for (const raw of lines) {
    const line = raw.trim();
    let m;
    if (line.startsWith('::product')) { flushPara(); flushList(); products.push(pipes(line)); continue; }
    if (line.startsWith('::feature')) { flushPara(); flushList(); features.push(pipes(line)); continue; }
    if (line.startsWith('::invoice')) { flushPara(); flushList(); flushInv(); inv = { head: pipes(line), rows: [] }; continue; }
    if (inv && /^::(iline|ipay|itotal)\b/.test(line)) { inv.rows.push([line.match(/^::(\w+)/)[1], ...pipes(line)]); continue; }
    flushProducts();
    if (!line) { flushPara(); flushList(); continue; }
    if (line.startsWith('::image')) {
      // ::image | picture | link (optional) | caption (optional)
      flushPara(); flushList();
      const [src, href, cap] = pipes(line);
      if (!/^https?:/.test(src || '')) continue;
      const img = `<img src="${esc(src)}" width="520" alt="${esc(cap || 'TorqEvents')}" style="display:block;width:100%;max-width:520px;height:auto;border:0;border-radius:12px">`;
      out.push(`<div style="margin:4px 0 ${cap ? 8 : 22}px">${/^https?:/.test(href || '') ? `<a href="${esc(href)}">${img}</a>` : img}</div>${cap ? `<p class="dm" style="margin:0 0 22px;font:13px/1.5 ${FONT};color:${L.dim};text-align:center">${inline(cap)}</p>` : ''}`);
      continue;
    }
    if (line.startsWith('::event')) {
      // ::event | name | date | time | venue  -> event details card
      flushPara(); flushList();
      const [name, date, time, venue] = pipes(line);
      const row = (k, v) => v ? `<tr><td class="dm" style="padding:6px 0;font:700 11px ${FONT};letter-spacing:.12em;text-transform:uppercase;color:${L.dim};width:80px;vertical-align:top">${k}</td><td class="tx" style="padding:6px 0;font:600 15px ${FONT};color:${L.text}">${esc(v)}</td></tr>` : '';
      out.push(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="ln" style="margin:6px 0 24px;border:1px solid ${L.line};border-left:4px solid ${L.red};border-radius:10px"><tr><td style="padding:16px 20px">${name ? `<p class="tx" style="margin:0 0 6px;font:800 18px ${FONT};color:${L.text}">${esc(name)}</p>` : ''}<table role="presentation" cellpadding="0" cellspacing="0">${row('Date', date)}${row('Time', time)}${row('Venue', venue)}</table></td></tr></table>`);
      continue;
    }
    if (line.startsWith('::buttons')) {
      flushPara(); flushList();
      const b = pipes(line), btn = (label, href, primary) => /^https?:/.test(href || '') ? `<a ${primary ? 'class="btn" ' : 'class="lk ln" '}href="${esc(href)}" style="display:inline-block;margin:0 8px 10px 0;padding:14px 22px;border-radius:8px;font:800 13px ${FONT};letter-spacing:.06em;text-transform:uppercase;text-decoration:none;${primary ? `background:${L.red};color:#ffffff;border:2px solid ${L.red}` : `background:transparent;color:${L.red};border:2px solid ${L.red}`}">${esc(label)}</a>` : '';
      out.push(`<div style="margin:8px 0 18px">${btn(b[0], b[1], true)}${btn(b[2], b[3], false)}</div>`);
      continue;
    }
    if (line === '---') { flushPara(); flushList(); out.push(`<hr class="ln" style="border:0;border-top:1px solid ${L.line};margin:26px 0">`); continue; }
    if ((m = line.match(/^#\s+(.*)/))) {
      flushPara(); flushList();
      out.push(`<h1 class="tx" style="margin:6px 0 14px;font:800 32px/1.12 ${FONT};letter-spacing:-.02em;color:${L.text}">${inline(m[1])}</h1>`);
      continue;
    }
    if ((m = line.match(/^##\s+(.*)/))) {
      flushPara(); flushList();
      out.push(personal
        ? `<p class="tx" style="margin:22px 0 8px;font:700 15px ${FONT};color:${L.text}">${inline(m[1])}</p>`
        : `<h2 class="rd" style="margin:28px 0 10px;font:800 12px/1.3 ${FONT};letter-spacing:.16em;text-transform:uppercase;color:${L.red}">${inline(m[1])}</h2>`);
      continue;
    }
    if ((m = line.match(/^!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)$/)) && !/qr/i.test(m[1])) {
      // Full-width picture (merch, flyers, event photos).
      flushPara(); flushList();
      out.push(`<img src="${esc(m[2])}" width="520" alt="${esc(m[1])}" style="display:block;width:100%;max-width:520px;height:auto;border:0;border-radius:10px;margin:4px 0 20px">`);
      continue;
    }
    if ((m = line.match(/^!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)$/))) {
      flushPara(); flushList();
      out.push(`<table role="presentation" cellpadding="0" cellspacing="0" align="center" style="margin:6px auto 14px"><tr><td style="background:#ffffff;border:1px solid ${L.line};border-radius:12px;padding:14px"><img src="${esc(m[2])}" width="220" height="220" alt="${esc(m[1])}" style="display:block;width:220px;height:220px;border:0"></td></tr></table>`);
      continue;
    }
    if ((m = line.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/))) {
      flushPara(); flushList();
      out.push(personal
        ? `<p class="tx" style="${P}"><a class="lk" href="${esc(m[2])}" style="color:${L.red};font-weight:700;text-decoration:underline">${esc(m[1])} &rarr;</a></p>`
        : `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 22px"><tr><td class="btn" style="background:${L.red};border-radius:8px"><a href="${esc(m[2])}" style="display:inline-block;padding:14px 26px;font:700 15px ${FONT};color:#ffffff;text-decoration:none;letter-spacing:.02em">${esc(m[1])}</a></td></tr></table>`);
      continue;
    }
    if ((m = line.match(/^[-•]\s+(.*)/))) { flushPara(); if (!list || list.type !== 'ul') { flushList(); list = { type: 'ul', items: [] }; } list.items.push(m[1]); continue; }
    if ((m = line.match(/^\d+[.)]\s+(.*)/))) { flushPara(); if (!list || list.type !== 'ol') { flushList(); list = { type: 'ol', items: [] }; } list.items.push(m[1]); continue; }
    flushList();
    para.push(line);
  }
  flushProducts(); flushPara(); flushList();
  return out.join('\n');
}

// ::invoice card: a small paper invoice inside the email. Amount due is the hero; lines and the plan sit below it.
function invoiceCard({ head, rows }) {
  const [number, due, dueLine, billed, issued] = head;
  const mono = `font:700 10px ${FONT};letter-spacing:.16em;text-transform:uppercase`;
  const line = r => {
    const [kind, label, amount, flag] = r;
    if (kind === 'itotal') return `<tr><td class="tx" style="padding:14px 0 0;border-top:2px solid ${L.text};font:800 14px ${FONT};color:${L.text}">${esc(label)}</td><td class="tx" align="right" style="padding:14px 0 0;border-top:2px solid ${L.text};font:800 16px ${FONT};color:${L.text};white-space:nowrap">${esc(amount)}</td></tr>`;
    const sub = kind === 'ipay';
    const tag = flag === 'paid' ? `<span style="display:inline-block;margin-left:8px;padding:2px 7px;border-radius:99px;background:#e7f6ec;color:#16803c;font:800 10px ${FONT};letter-spacing:.08em;text-transform:uppercase">Paid</span>`
      : flag === 'next' ? `<span class="rd" style="display:inline-block;margin-left:8px;padding:2px 7px;border-radius:99px;background:#fde8e9;color:${L.red};font:800 10px ${FONT};letter-spacing:.08em;text-transform:uppercase">Due next</span>` : '';
    return `<tr><td class="${sub ? 'dm' : 'tx'}" style="padding:${sub ? '7px 0 7px 14px' : '10px 0'};border-bottom:1px solid ${L.line};font:${sub ? '500 13.5px' : '700 15px'}/1.4 ${FONT};color:${sub ? L.dim : L.text}">${esc(label)}${tag}</td><td class="${sub ? 'dm' : 'tx'}" align="right" style="padding:${sub ? '7px 0' : '10px 0'};border-bottom:1px solid ${L.line};font:${sub ? '600 13.5px' : '700 15px'} ${FONT};color:${sub ? L.dim : L.text};white-space:nowrap">${esc(amount)}</td></tr>`;
  };
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="ln" style="margin:4px 0 22px;border:1px solid ${L.line};border-radius:14px;border-collapse:separate;overflow:hidden">
<tr><td style="padding:0;background:#0a0908;border-radius:13px 13px 0 0">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
    <td style="padding:16px 22px;${mono};color:#a39d95">Invoice</td>
    <td align="right" style="padding:16px 22px;font:700 13px ui-monospace,Menlo,monospace;color:#f3efe9;letter-spacing:.04em">${esc(number)}</td>
  </tr></table>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="padding:2px 22px 22px">
    <p style="margin:0 0 4px;${mono};color:#a39d95">Amount due</p>
    <p style="margin:0;font:800 40px/1.05 ${FONT};letter-spacing:-.02em;color:#ffffff">${esc(due)}</p>
    <p style="margin:8px 0 0;font:700 14px ${FONT};color:#ff4d55">${esc(dueLine)}</p>
  </td></tr></table>
</td></tr>
<tr><td class="card" style="padding:18px 22px 20px;background:${L.card}">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 10px"><tr>
    <td valign="top" style="padding:0 12px 12px 0;width:50%"><p class="dm" style="margin:0 0 3px;${mono};color:${L.dim}">Billed to</p><p class="tx" style="margin:0;font:700 14px/1.4 ${FONT};color:${L.text}">${esc(billed)}</p></td>
    <td valign="top" style="padding:0 0 12px;width:50%"><p class="dm" style="margin:0 0 3px;${mono};color:${L.dim}">From</p><p class="tx" style="margin:0;font:700 14px/1.4 ${FONT};color:${L.text}">TorqEvents, LLC</p><p class="dm" style="margin:2px 0 0;font:12.5px ${FONT};color:${L.dim}">Issued ${esc(issued)}</p></td>
  </tr></table>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows.map(line).join('')}</table>
</td></tr></table>`;
}

const pipes = line => line.split('|').slice(1).map(x => x.trim());

// ::product | picture | name | price | link   -> two-across product cards (one per row on phones)
function productGrid(items) {
  const card = ([img, name, price, href]) => {
    const link = /^https?:/.test(href || '') ? href : 'https://torqevents.com/pages/merchandise';
    return `<td class="pcell" width="50%" valign="top" style="padding:0 6px 14px;width:50%"><a href="${esc(link)}" style="text-decoration:none">
      ${/^https?:/.test(img || '') ? `<img src="${esc(img)}" width="248" alt="${esc(name || 'Product')}" style="display:block;width:100%;max-width:248px;height:auto;border:0;border-radius:12px;background:#f3f1ee">` : `<div style="height:248px;border-radius:12px;background:#f3f1ee"></div>`}
      <p class="tx" style="margin:12px 0 2px;font:700 15px/1.35 ${FONT};color:${L.text}">${esc(name || '')}</p>
      ${price ? `<p class="dm" style="margin:0 0 6px;font:600 14px ${FONT};color:${L.dim}">${esc(price)}</p>` : ''}
      <p class="lk" style="margin:0;font:800 12px ${FONT};letter-spacing:.12em;text-transform:uppercase;color:${L.red}">Shop now &rarr;</p></a></td>`;
  };
  const rows = [];
  for (let i = 0; i < items.length; i += 2) rows.push(`<tr>${card(items[i])}${items[i + 1] ? card(items[i + 1]) : '<td class="pcell" width="50%" style="width:50%"></td>'}</tr>`);
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px -6px 10px;width:calc(100% + 12px)">${rows.join('')}</table>`;
}

// ::feature | number | title | text  -> two-across cards (one per row on phones)
function featureGrid(items) {
  const card = ([n, title, text]) => `<td class="pcell" width="50%" valign="top" style="padding:0 6px 12px;width:50%"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="fcard ln" style="background:${L.soft};border:1px solid ${L.line};border-top:3px solid ${L.red};border-radius:12px"><tr><td style="padding:16px 16px 18px">
      <p class="rd" style="margin:0 0 8px;font:800 11px ${FONT};letter-spacing:.16em;color:${L.red}">${esc(n || '')}</p>
      <p class="tx" style="margin:0 0 6px;font:800 16px/1.3 ${FONT};color:${L.text}">${esc(title || '')}</p>
      <p class="dm" style="margin:0;font:14px/1.5 ${FONT};color:${L.dim}">${inline(text || '')}</p></td></tr></table></td>`;
  const rows = [];
  for (let i = 0; i < items.length; i += 2) rows.push(`<tr>${card(items[i])}${items[i + 1] ? card(items[i + 1]) : '<td class="pcell" width="50%" style="width:50%"></td>'}</tr>`);
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px -6px 12px;width:calc(100% + 12px)">${rows.join('')}</table>`;
}

export function toText(body, { unsubscribeUrl } = {}) {
  const t = String(body)
    .replace(/^!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)$/gm, '')
    .replace(/^::product\s*\|(.*)$/gm, (m, r) => { const [, name, price, link] = r.split('|').map(x => x.trim()); return `- ${name}${price ? ' (' + price + ')' : ''}${link ? ': ' + link : ''}`; })
    .replace(/^::event\s*\|(.*)$/gm, (m, r) => r.split('|').map(x => x.trim()).filter(Boolean).join(' · '))
    .replace(/^::feature\s*\|(.*)$/gm, (m, r) => { const [, title, text] = r.split('|').map(x => x.trim()); return `- ${title}: ${String(text || '').replace(/\*\*/g, '')}`; })
    .replace(/^::buttons\s*\|(.*)$/gm, (m, r) => { const b = r.split('|').map(x => x.trim()); return [b[0] && b[1] ? `${b[0]}: ${b[1]}` : '', b[2] && b[3] ? `${b[2]}: ${b[3]}` : ''].filter(Boolean).join('\n'); })
    .replace(/^::invoice\s*\|(.*)$/gm, (m, r) => { const [n, due, dl, billed] = r.split('|').map(x => x.trim()); return `INVOICE ${n}\nAmount due: ${due} (${dl})\nBilled to: ${billed}`; })
    .replace(/^::(iline|ipay|itotal)\s*\|(.*)$/gm, (m, k, r) => { const [label, amount, flag] = r.split('|').map(x => x.trim()); return `${k === 'ipay' ? '  - ' : k === 'itotal' ? '' : '- '}${label}: ${amount}${flag === 'paid' ? ' (paid)' : flag === 'next' ? ' (due next)' : ''}`; })
    .replace(/^::image.*$/gm, '').replace(/^---$/gm, '')
    .replace(/^#\s+(.*)$/gm, (m, h) => h.toUpperCase())
    .replace(/^##\s+(.*)$/gm, (m, h) => `\n${h.toUpperCase()}`)
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/gm, '$1: $2')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '$1 ($2)');
  return `${t.trim()}\n\n—\nTORQ, LLC\n${LINKS.website} · ${LINKS.linktree}\nInstagram & TikTok: @thetorqevents · ${LINKS.phone}` +
    (unsubscribeUrl ? `\n\nUnsubscribe: ${unsubscribeUrl}` : '');
}

const DARK_CSS = `
:root{color-scheme:light dark;supported-color-schemes:light dark}
@media (prefers-color-scheme: dark){
  .bg{background:${D.bg}!important}.card{background:${D.card}!important;border-color:${D.line}!important}
  .ft{background:${D.soft}!important;border-color:${D.line}!important}
  .tx,.tx li,.tx strong{color:${D.text}!important}.dm{color:${D.dim}!important}
  .rd{color:${D.red}!important}.lk{color:${D.red}!important}.btn{background:${D.red}!important}
  .ln{border-color:${D.line}!important}.fcard{background:${D.soft}!important}
}
[data-ogsc] .bg{background:${D.bg}!important}[data-ogsc] .card{background:${D.card}!important}
[data-ogsc] .ft{background:${D.soft}!important}[data-ogsc] .tx,[data-ogsc] .tx strong{color:${D.text}!important}
[data-ogsc] .dm{color:${D.dim}!important}[data-ogsc] .rd,[data-ogsc] .lk{color:${D.red}!important}
@media (max-width:620px){.pad{padding-left:22px!important;padding-right:22px!important}.pcell{display:block!important;width:100%!important;padding:0 0 18px!important}.pcell img{max-width:100%!important}}
`;

export function renderEmail({ subject, body, preheader = '', assetBase, unsubscribeUrl, mailingAddress, style = 'branded' }) {
  const personal = style === 'personal';
  const head = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${esc(subject)}</title><style>${DARK_CSS}</style></head>`;
  const pre = `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(preheader)}${'&#847; &zwnj; &nbsp; '.repeat(20)}</div>`;

  if (personal) {
    // Plain, letter-style email: no header image, no buttons, one quiet text footer.
    return `${head}<body class="bg" style="margin:0;padding:0;background:#ffffff">${pre}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="bg" style="background:#ffffff"><tr><td style="padding:24px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px"><tr><td class="pad" style="padding:0 8px">
${bodyHtml(body, 'personal')}
<p class="dm" style="margin:22px 0 0;padding-top:14px;border-top:1px solid ${L.line};font:13px/1.6 ${FONT};color:${L.dim}" ><a class="lk" href="${LINKS.website}" style="color:${L.dim}">torqevents.com</a> · <a class="lk" href="${LINKS.instagram}" style="color:${L.dim}">@thetorqevents</a> · ${LINKS.phone}<br>${esc(mailingAddress || '')}${unsubscribeUrl ? ` · <a href="${esc(unsubscribeUrl)}" style="color:${L.dim}">Unsubscribe</a>` : ''}</p>
</td></tr></table></td></tr></table></body></html>`;
  }

  const social = [['Website', LINKS.website], ['Instagram', LINKS.instagram], ['TikTok', LINKS.tiktok], ['Facebook', LINKS.facebook], ['All links', LINKS.linktree]]
    .map(([n, u]) => `<a class="tx" href="${u}" style="color:${L.text};text-decoration:none;font:700 11px ${FONT};letter-spacing:.08em;text-transform:uppercase">${n}</a>`)
    .join(`<span class="dm" style="color:${L.line}">&nbsp;&nbsp;|&nbsp;&nbsp;</span>`);
  return `${head}<body class="bg" style="margin:0;padding:0;background:${L.bg}">${pre}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="bg" style="background:${L.bg}"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px">
  <tr><td style="font-size:0;line-height:0;border-radius:10px 10px 0 0;overflow:hidden"><a href="${LINKS.website}"><img src="${esc(assetBase)}/email/header.png" width="600" alt="TorqEvents" style="display:block;width:100%;max-width:600px;height:auto;border:0;border-radius:10px 10px 0 0;background:#0a0908;color:#ffffff;font:700 22px ${FONT}"></a></td></tr>
  <tr><td class="card pad" style="background:${L.card};padding:30px 40px 30px;border-left:1px solid ${L.line};border-right:1px solid ${L.line}">
    ${bodyHtml(body, 'branded')}
  </td></tr>
  <tr><td class="ft" style="background:${L.soft};padding:22px 32px;border:1px solid ${L.line};border-radius:0 0 10px 10px" align="center">
    <div style="margin:0 0 12px">${social}</div>
    <p class="dm" style="margin:0 0 6px;font:13px/1.5 ${FONT};color:${L.dim}">Questions? Just reply to this email · ${LINKS.phone}</p>
    <p class="dm" style="margin:0;font:12px/1.5 ${FONT};color:${L.dim}">${esc(mailingAddress || 'TORQ, LLC')}</p>
    ${unsubscribeUrl ? `<p class="dm" style="margin:10px 0 0;font:12px/1.5 ${FONT};color:${L.dim}">Don't want these emails? <a href="${esc(unsubscribeUrl)}" style="color:${L.dim};text-decoration:underline">Unsubscribe</a></p>` : ''}
  </td></tr>
</table></td></tr></table></body></html>`;
}
