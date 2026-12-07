// Showcase check-in passes: the same pass + QR that checkin.torqevents.com shows.
// The QR encodes  https://checkin.torqevents.com/#/scan/<token>  exactly like the check-in page,
// so the team scanner reads the emailed QR the same way.

export const CHECKIN_URL = 'https://checkin.torqevents.com/';
export const scanUrl = token => `${CHECKIN_URL}#/scan/${token}`;
export const shortCode = token => String(token).slice(-6).toUpperCase();

// Uses the same public function the check-in page calls when someone types their email.
export async function findPass(env, contact, { eventId, submissionId } = {}) {
  if (!contact) return null;
  try {
    const r = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/checkin_get_pass`, {
      method: 'POST',
      headers: { apikey: env.SUPABASE_ANON_KEY, authorization: `Bearer ${env.SUPABASE_ANON_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ p_contact: contact }),
    });
    if (!r.ok) return null;
    const rows = await r.json();
    if (!Array.isArray(rows) || !rows.length) return null;
    const match = rows.find(p => submissionId && (p.submission_id === submissionId || p.id === submissionId))
      || rows.find(p => eventId && String(p.event_id) === String(eventId))
      || rows.find(p => !p.checked_in_at) || rows[0];
    return match && match.token ? match : null;
  } catch { return null; }
}

// Markdown block dropped into an email where {{pass_block}} appears.
export function passBlock(origin, pass) {
  if (!pass) {
    return `## Your Check-in Pass\nGet your QR pass at **checkin.torqevents.com** using the email or phone number from your submission. Save it to your phone before the show.\n\n[Get My Check-in Pass](${CHECKIN_URL})`;
  }
  const qr = `${origin}/api/qr.png?d=${encodeURIComponent(scanUrl(pass.token))}`;
  return `## Your Check-in Pass\nShow this QR code at the gate. Screenshot it in case you lose signal.\n\n![Your TorqEvents check-in QR code](${qr})\n\n**Pass code:** ${shortCode(pass.token)}${pass.event_name ? `\n**Event:** ${pass.event_name}` : ''}${pass.zone || pass.spot ? `\n**Parking:** ${[pass.zone, pass.spot].filter(Boolean).join(' · ')}` : ''}${pass.arrival ? `\n**Arrive by:** ${pass.arrival}` : ''}\n\n[Open My Pass](${CHECKIN_URL})`;
}
