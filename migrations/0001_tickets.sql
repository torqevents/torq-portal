-- TORQ Tickets (Cloudflare D1, same database as the email system: torq-email)
CREATE TABLE IF NOT EXISTS tix_events (
  id TEXT PRIMARY KEY, slug TEXT UNIQUE, name TEXT NOT NULL, tagline TEXT, about TEXT,
  starts_at TEXT, ends_at TEXT, venue TEXT, address TEXT, city TEXT, image TEXT,
  gallery TEXT,                            -- JSON list of photo links for the ticket page
  fee_cents INTEGER DEFAULT 0,             -- service fee per ticket (0 = TorqEvents covers fees)
  status TEXT DEFAULT 'on_sale',           -- draft | on_sale | paused | sold_out | ended
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS tix_types (
  id TEXT PRIMARY KEY, event_id TEXT NOT NULL, name TEXT NOT NULL, description TEXT, perks TEXT,
  price_cents INTEGER NOT NULL DEFAULT 0, capacity INTEGER, sold INTEGER NOT NULL DEFAULT 0,
  max_per_order INTEGER DEFAULT 10, sales_end TEXT, badge TEXT, sort INTEGER DEFAULT 0, active INTEGER DEFAULT 1
);
CREATE TABLE IF NOT EXISTS tix_orders (
  id TEXT PRIMARY KEY, key TEXT NOT NULL, event_id TEXT NOT NULL, email TEXT NOT NULL, name TEXT, phone TEXT,
  items TEXT, qty INTEGER DEFAULT 0, subtotal_cents INTEGER DEFAULT 0, fee_cents INTEGER DEFAULT 0,
  discount_cents INTEGER DEFAULT 0, total_cents INTEGER DEFAULT 0, promo TEXT,
  status TEXT DEFAULT 'pending',           -- pending | paid | expired | refunded | canceled
  source TEXT DEFAULT 'web',               -- web | comp | door
  stripe_session TEXT, stripe_pi TEXT, marketing INTEGER DEFAULT 0, demo INTEGER DEFAULT 0, origin TEXT,
  created_at TEXT, paid_at TEXT, refunded_at TEXT, note TEXT
);
CREATE INDEX IF NOT EXISTS tix_orders_event ON tix_orders(event_id, status);
CREATE INDEX IF NOT EXISTS tix_orders_email ON tix_orders(email);
CREATE TABLE IF NOT EXISTS tix_tickets (
  id TEXT PRIMARY KEY, token TEXT UNIQUE NOT NULL, order_id TEXT NOT NULL, event_id TEXT NOT NULL,
  type_id TEXT, type_name TEXT, holder TEXT, status TEXT DEFAULT 'valid',   -- valid | void
  checked_in_at TEXT, checked_in_by TEXT, created_at TEXT
);
CREATE INDEX IF NOT EXISTS tix_tickets_order ON tix_tickets(order_id);
CREATE INDEX IF NOT EXISTS tix_tickets_event ON tix_tickets(event_id);
CREATE TABLE IF NOT EXISTS tix_offers (
  id TEXT PRIMARY KEY, event_id TEXT, sponsor TEXT NOT NULL, title TEXT NOT NULL, details TEXT,
  code TEXT, url TEXT, logo TEXT, cta TEXT, active INTEGER DEFAULT 1, sample INTEGER DEFAULT 0, sort INTEGER DEFAULT 0,
  views INTEGER DEFAULT 0, clicks INTEGER DEFAULT 0, claims INTEGER DEFAULT 0, created_at TEXT
);
CREATE TABLE IF NOT EXISTS tix_offer_claims (offer_id TEXT, order_id TEXT, created_at TEXT, PRIMARY KEY (offer_id, order_id));
CREATE TABLE IF NOT EXISTS tix_promos (
  code TEXT PRIMARY KEY, pct_off INTEGER DEFAULT 0, amount_off_cents INTEGER DEFAULT 0,
  max_uses INTEGER, used INTEGER DEFAULT 0, active INTEGER DEFAULT 1, expires TEXT, note TEXT
);
CREATE TABLE IF NOT EXISTS tix_mail (ref TEXT, kind TEXT, sent_at TEXT, PRIMARY KEY (ref, kind));
CREATE TABLE IF NOT EXISTS tix_scans (id INTEGER PRIMARY KEY AUTOINCREMENT, ticket_id TEXT, code TEXT, result TEXT, by_name TEXT, at TEXT);

-- First show of 2027. General Admission is free (QR ticket for entry); only VIP is paid. VIP price is a placeholder to confirm.
INSERT OR IGNORE INTO tix_events (id, slug, name, tagline, about, starts_at, ends_at, venue, address, city, fee_cents, status) VALUES
 ('evt_winter27', 'winter-2027', 'TORQ: Winter 2027', 'The first and biggest show of 2027.',
  'Exclusive builds and showcase cars, automotive vendors and brand partners, live activations, music and Metro Atlanta''s car community in one place.',
  '2027-01-30T17:00:00Z', '2027-01-30T20:00:00Z', 'The Forum', '5155 Peachtree Pkwy', 'Peachtree Corners, GA 30092', 0, 'on_sale');
INSERT OR IGNORE INTO tix_types (id, event_id, name, description, perks, price_cents, capacity, max_per_order, sales_end, badge, sort) VALUES
 ('tt_ga27', 'evt_winter27', 'General Admission', 'Free entry to the full show, 12:00 – 3:00 PM.', 'Entry to the full show|Every build, vendor and activation|Access to sponsor perks after checkout', 0, 2500, 10, NULL, NULL, 1),
 ('tt_vip27', 'evt_winter27', 'VIP', 'Early entry and VIP extras. Limited.', 'Early entry at 11:30 AM, check in at the TORQ booth|VIP lanyard + surprise gift (while supplies last)|15% off eligible TORQ merch at the show|Every General Admission perk', 2999, 150, 6, '2027-01-30T04:59:00Z', 'Limited', 2);
INSERT OR IGNORE INTO tix_offers (id, event_id, sponsor, title, details, code, url, cta, sample, sort, created_at) VALUES
 ('of_s1', 'evt_winter27', 'CMD Detailing', '15% off any detail package', 'Book within 30 days of the show. One use per customer.', 'TORQ15', 'https://instagram.com/thetorqevents', 'Book now', 1, 1, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('of_s2', 'evt_winter27', 'TorqEvents Merch', '10% off the TORQ online store', 'Valid on torqevents.com through Feb 28.', 'TORQFAM', 'https://torqevents.com/pages/merchandise', 'Shop merch', 1, 2, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('of_s3', 'evt_winter27', 'Your Sponsor Here', 'Free add-on with any service', 'Show your TORQ ticket at the booth on show day.', NULL, 'https://sponsor.torqevents.com', 'See details', 1, 3, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
