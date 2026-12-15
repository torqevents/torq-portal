// Every email TorqEvents sends. Staff can edit the subject and message before sending.
// marketing: true  -> bulk/promotional, gets an unsubscribe link and skips unsubscribed people.
// {{first_name}} etc. are filled per recipient; event fields come from the Email Center form.

export const DEFAULT_FIELDS = {
  event_name: 'TorqEvents Winter Show',
  event_date: 'Saturday, January 30, 2027',
  event_time: '12:00 PM – 3:00 PM',
  event_venue: 'The Forum, Peachtree Corners, GA',
  deadline: 'Wednesday, December 10',
};

const SIGN = `Best regards,\n**The TorqEvents Team**`;

export const TEMPLATES = [
  // ── Sponsors ─────────────────────────────────────────────
  {
    id: 'sponsor_outreach', group: 'Sponsors', name: 'Sponsorship outreach (bulk)', marketing: true,
    subject: "Put your brand in front of Atlanta's car scene",
    body: `Hello {{first_name}},

We're reaching out from **TorqEvents**, Metro Atlanta's ultra-premium automotive event, and we'd love to feature your business as a sponsor.

::buttons | See what we can do for you | https://sponsor.torqevents.com | Apply to sponsor | https://sponsor.torqevents.com/apply

## Why TorqEvents
- **2,000 to 3,000 attendees** at every event, and growing
- **Eight events a year**, two every season
- Car owners, builders, enthusiasts, creators and families from across Metro Atlanta

## What We Can Do for Your Brand
::feature | 01 | Your offer in every ticket | Every ticket buyer sees your offer right after checkout, on their ticket page and in their ticket emails.
::feature | 02 | Vendor space | Your own spot at our events to meet thousands of attendees face to face.
::feature | 03 | Social media features | Branded content for your business on **@thetorqevents** across Instagram and TikTok.
::feature | 04 | Signage and placement | Your logo across our event signage and ticketing all day.
::feature | 05 | Custom activations | Giveaways, demos or branded products that people remember.
::feature | 06 | VIP passes for your team | VIP access for your crew, or to give to your best customers.

Every package is built around your business, from a single event to a full season.

## Let's Talk
Reply with the best **point of contact** and **phone number** for your business, or apply online and our team will reach out.

::buttons | See what we can do for you | https://sponsor.torqevents.com | Apply to sponsor | https://sponsor.torqevents.com/apply

${SIGN}`,
  },
  {
    id: 'sponsor_followup', group: 'Sponsors', name: 'Sponsorship follow-up (bulk)', marketing: true,
    subject: "Quick question about {{event_date}}, {{first_name}}",
    body: `Hello {{first_name}},

We recently reached out about sponsoring **TorqEvents** at our first and biggest show of 2027, and wanted to follow up in case it got buried.

- **Date:** {{event_date}}
- **Venue:** {{event_venue}}
- **Audience:** 2,000 to 3,000 automotive enthusiasts and families

Sponsors receive dedicated vendor space, placement in our post-ticket-purchase sponsor offers, and social media features across our channels.

If you're interested, **reply to this email** with the best point of contact and their phone number, and we'll call to walk you through packages and pricing. You can also fill out our sponsorship form directly.

[See What Sponsors Get](https://sponsor.torqevents.com)

${SIGN}`,
  },
  {
    id: 'sponsor_received', group: 'Sponsors', name: 'Inquiry received', auto: true,
    subject: "Got it! Your TorqEvents partnership inquiry is in",
    body: `Hi {{first_name}},

Thank you for your interest in partnering with **TorqEvents**. We've received the inquiry for **{{company}}**, and our team is reviewing it now.

We'll follow up with next steps, packages and pricing shortly. If you have anything to add in the meantime, just reply to this email.

${SIGN}`,
  },
  {
    id: 'sponsor_approved', group: 'Sponsors', name: 'Inquiry approved',
    subject: "Good news, {{first_name}}: let's make this happen",
    body: `Hi {{first_name}},

Great news: your partnership inquiry for **{{company}}** has been approved. We'd love to move forward and get you set up with a sponsorship package.

## Next Steps
1. If you haven't already, complete the sponsorship form so we have your full details.
2. Reply with the best **point of contact** and **phone number** so we can schedule a quick call.
3. We'll send package options, then your sponsorship agreement, and coordinate your vendor space, activation and social media features.

[Complete the Sponsorship Form](https://sponsor.torqevents.com/apply)

Looking forward to working together.

${SIGN}`,
  },
  {
    id: 'sponsor_declined', group: 'Sponsors', name: 'Inquiry declined',
    subject: "About your TorqEvents partnership inquiry",
    body: `Hi {{first_name}},

Thank you for your interest in partnering with **TorqEvents**. After review, we're not able to move forward with a partnership at this time.

We appreciate you reaching out and welcome you to contact us again for a future season.

${SIGN}`,
  },
  {
    id: 'sponsor_payment', group: 'Sponsors', name: 'Payment reminder',
    subject: "One step left to lock in your sponsorship",
    body: `Hi {{first_name}},

This is a friendly reminder that the sponsorship payment for **{{company}}** is due so we can lock in your placement for **{{event_date}}**.

If you've already sent it, thank you, and please disregard this message. If you have any questions, just reply to this email.

${SIGN}`,
  },

  // ── Vehicle submissions ─────────────────────────────────
  {
    id: 'vehicle_received', group: 'Vehicle Submissions', name: 'Submission received', auto: true,
    subject: "Your {{vehicle}} is in the review line",
    body: `Hi {{first_name}},

Thanks for submitting your **{{vehicle}}** for **{{event_name}}**. Our team reviews every submission, and you'll hear back from us by email once a decision is made.

In the meantime, follow **@thetorqevents** on Instagram and TikTok for lineup announcements.

${SIGN}`,
  },
  {
    id: 'vehicle_approved', group: 'Vehicle Submissions', name: 'Vehicle approved',
    subject: "You made the lineup! Your pass for {{event_name}} is inside",
    body: `Hi {{first_name}},

Your **{{vehicle}}** has been approved for **{{event_name}}**. We're excited to have you on the lineup.

## Event Details
- **Date:** {{event_date}}
- **Time:** {{event_time}}
- **Venue:** {{event_venue}}

{{pass_block}}

We'll send your arrival time and parking spot closer to the date. Please remember: **no drifting, burnouts or takeovers.** We have zero tolerance.

See you there.

${SIGN}`,
  },
  {
    id: 'vehicle_waitlisted', group: 'Vehicle Submissions', name: 'Vehicle waitlisted',
    subject: "You're on the {{event_name}} waitlist (here's what that means)",
    body: `Hi {{first_name}},

Thanks for submitting your **{{vehicle}}** for **{{event_name}}**. Our lineup is currently full, so we've placed your vehicle on the **waitlist**.

If a spot opens up, we'll email you right away. No action is needed from you.

${SIGN}`,
  },
  {
    id: 'vehicle_declined', group: 'Vehicle Submissions', name: 'Vehicle declined',
    subject: "About your {{vehicle}} and {{event_name}}",
    body: `Hi {{first_name}},

Thanks for registering your **{{vehicle}}** for **{{event_name}}**. After review, we're not able to confirm your vehicle for this show.

You're welcome to apply again for a future TorqEvents show.

${SIGN}`,
  },
  {
    id: 'vehicle_event_details', group: 'Vehicle Submissions', name: 'Event-day details (approved cars)',
    subject: "Your arrival time and what to bring for {{event_name}}",
    body: `Hi {{first_name}},

Here's everything you need for **{{event_name}}**.

## Event Details
- **Date:** {{event_date}}
- **Show hours:** {{event_time}}
- **Venue:** {{event_venue}}

{{pass_block}}

## Arrival
- Arrive at your assigned time and have your QR pass ready to scan at the gate.
- Follow staff directions to your spot.
- **No drifting, burnouts or takeovers.** Anyone who breaks this rule will be removed.

Reply to this email if you have any questions.

${SIGN}`,
  },
  {
    id: 'vehicle_reminder', group: 'Vehicle Submissions', name: 'Show reminder with pass (day before)',
    subject: "Tomorrow: your QR pass for {{event_name}} is inside",
    body: `Hi {{first_name}},

**{{event_name}}** is tomorrow, and your **{{vehicle}}** is on the lineup.

- **Date:** {{event_date}}
- **Show hours:** {{event_time}}
- **Venue:** {{event_venue}}

{{pass_block}}

## Before You Roll Out
- Clean car, full tank, and your pass saved to your phone.
- Arrive at your arrival time. Late arrivals may lose their spot.
- **No drifting, burnouts or takeovers.**

See you tomorrow.

${SIGN}`,
  },
  {
    id: 'vehicle_spot_open', group: 'Vehicle Submissions', name: 'Waitlist: a spot opened',
    subject: "A spot just opened. You're in for {{event_name}}",
    body: `Hi {{first_name}},

Good news: a spot opened up and your **{{vehicle}}** is now confirmed for **{{event_name}}**.

- **Date:** {{event_date}}
- **Time:** {{event_time}}
- **Venue:** {{event_venue}}

{{pass_block}}

Reply to this email if you can no longer make it so we can offer the spot to someone else.

${SIGN}`,
  },
  {
    id: 'vehicle_thank_you', group: 'Vehicle Submissions', name: 'Thanks for showing (after the show)',
    subject: "Your {{vehicle}} turned heads. Thank you!",
    body: `Hi {{first_name}},

Thank you for showcasing your **{{vehicle}}** at **{{event_name}}**. The lineup wouldn't be the same without you.

- Photos and videos are going up on **@thetorqevents**. Tag us in yours.
- Submissions for our next show open soon, and returning cars get priority review.

${SIGN}`,
  },

  {
    id: 'sponsor_agreement', group: 'Sponsors', name: 'Agreement & invoice sent',
    subject: "Your sponsorship agreement is ready to sign",
    body: `Hi {{first_name}},

Thank you for choosing to sponsor **TorqEvents**. Your sponsorship agreement and invoice for **{{company}}** are attached or linked below.

## Next Steps
1. Review and sign the agreement.
2. Complete payment by the date on the invoice.
3. Send us your logo (PNG or SVG) and any offer you'd like attendees to redeem.

Once everything is in, we'll confirm your vendor space and add you to our post-ticket sponsor offers.

${SIGN}`,
  },
  {
    id: 'sponsor_confirmed', group: 'Sponsors', name: 'Sponsorship confirmed (paid)',
    subject: "It's official: you're a TorqEvents sponsor",
    body: `Hi {{first_name}},

Payment received. Thank you. **{{company}}** is officially confirmed as a sponsor for **{{event_name}}**.

## What Happens Now
- Your offer goes live in our post-ticket sponsor offers.
- Our social team will reach out to schedule your feature.
- We'll send load-in times and your vendor space location before the show.

Welcome to the TorqEvents family.

${SIGN}`,
  },
  {
    id: 'sponsor_assets', group: 'Sponsors', name: 'Request logo & offer',
    subject: "2 quick things we need to feature your brand",
    body: `Hi {{first_name}},

To get **{{company}}** set up across our tickets, social media and event signage, please reply with:

- Your logo (PNG or SVG, transparent background if possible)
- The offer you'd like attendees to redeem (for example, 15% off with a code)
- Your Instagram and TikTok handles

${SIGN}`,
  },
  {
    id: 'sponsor_load_in', group: 'Sponsors', name: 'Event-day load-in details',
    subject: "Your load-in time and vendor spot for {{event_name}}",
    body: `Hi {{first_name}},

Here's everything **{{company}}** needs for event day.

- **Date:** {{event_date}}
- **Venue:** {{event_venue}}
- **Show hours:** {{event_time}}

## Load-in
- Arrive at your load-in time and check in with the TorqEvents team at the entrance.
- Bring your own tent, table and signage unless we've agreed otherwise.
- Your space must be set up before the show opens and stay up until close.

Reply to this email with any questions.

${SIGN}`,
  },
  {
    id: 'sponsor_thank_you', group: 'Sponsors', name: 'Thank you after the show',
    subject: "We couldn't have done {{event_name}} without you",
    body: `Hi {{first_name}},

Thank you for sponsoring **{{event_name}}**. Having **{{company}}** with us made a real difference.

We'll send a short recap with attendance and social numbers soon. If you'd like to lock in your spot for next season before it opens to the public, just reply to this email.

${SIGN}`,
  },

  // ── Brand ambassadors ───────────────────────────────────
  {
    id: 'ambassador_received', group: 'Brand Ambassadors', name: 'Application received', auto: true,
    subject: "You're in the running: ambassador application received",
    body: `Hi {{first_name}},

Thanks for applying to represent **TorqEvents** as a brand ambassador. Our team is reviewing your application, and we'll be in touch by email soon.

${SIGN}`,
  },
  {
    id: 'ambassador_accepted', group: 'Brand Ambassadors', name: 'Ambassador accepted',
    subject: "Welcome to the team, {{first_name}}. You're a TorqEvents ambassador",
    body: `Hi {{first_name}},

Congratulations: you've been accepted as a **TorqEvents Brand Ambassador**.

## What's Next
1. Our team will reach out with onboarding details and your ambassador guidelines.
2. Follow and tag **@thetorqevents** on Instagram and TikTok.
3. Get ready to help us make every show bigger than the last.

Welcome aboard.

${SIGN}`,
  },
  {
    id: 'ambassador_declined', group: 'Brand Ambassadors', name: 'Ambassador declined',
    subject: "About your TorqEvents ambassador application",
    body: `Hi {{first_name}},

Thank you for applying to be a TorqEvents brand ambassador. After review, we're not able to move forward with your application at this time.

We appreciate your support and encourage you to apply again in a future season.

${SIGN}`,
  },

  // ── Careers ─────────────────────────────────────────────
  {
    id: 'careers_received', group: 'Careers', name: 'Application received', auto: true,
    subject: "Thanks for applying for {{role}}. Here's what happens next",
    body: `Hi {{first_name}},

Thank you for applying for the **{{role}}** position at **TorqEvents**. Our team is reviewing your application and will reach out by email about next steps.

${SIGN}`,
  },
  {
    id: 'careers_interview', group: 'Careers', name: 'Interview invitation',
    subject: "{{first_name}}, we'd like to meet you ({{role}})",
    body: `Hi {{first_name}},

Thank you for your interest in the **{{role}}** position. We'd like to invite you to an interview with our team.

Please reply to this email with a few times that work for you this week, and we'll send a confirmation.

${SIGN}`,
  },
  {
    id: 'careers_interview_pick', group: 'Careers', name: 'Interview: pick a time',
    subject: "{{first_name}}, pick a time for your {{role}} interview",
    body: `Hi {{first_name}},

Thank you for applying for the **{{role}}** position at TorqEvents. We'd like to meet you in a virtual interview.

Pick the time that works best for you:

[{{slot_1}}]({{pick_1}})

[{{slot_2}}]({{pick_2}})

The interview takes about {{minutes}} minutes, over video. Times are Eastern Time. If neither time works, open either button and tap **Neither time works**, and we'll send new options.

${SIGN}`,
  },
  {
    id: 'careers_interview_booked', group: 'Careers', name: 'Interview: time confirmed',
    subject: "You're booked: {{role}} interview, {{slot}}",
    body: `Hi {{first_name}},

You're all set. Your virtual interview for the **{{role}}** position is on **{{slot}}** (Eastern Time) and takes about {{minutes}} minutes.

{{join_line}}

[Add to my calendar]({{ics_url}})

Need to change the time? Reply to this email and we'll work it out.

${SIGN}`,
  },
  {
    id: 'careers_offer', group: 'Careers', name: 'Offer / welcome',
    subject: "{{first_name}}, the {{role}} job is yours",
    body: `Hi {{first_name}},

We're excited to offer you the **{{role}}** position at **TorqEvents**. Welcome to the team.

Our team will follow up with onboarding details, your team portal login and next steps.

${SIGN}`,
  },
  {
    id: 'careers_declined', group: 'Careers', name: 'Application declined',
    subject: "About your {{role}} application",
    body: `Hi {{first_name}},

Thank you for applying for the **{{role}}** position at TorqEvents. After careful review, we've decided not to move forward with your application at this time.

We appreciate your interest and encourage you to apply for future openings.

${SIGN}`,
  },

  // ── Media passes ────────────────────────────────────────
  {
    id: 'media_received', group: 'Media Passes', name: 'Request received', auto: true,
    subject: "Your media pass request is in",
    body: `Hi {{first_name}},

Thanks for applying for a media pass for **{{event_name}}**. Our team reviews every request and will email you once a decision is made.

## While You Wait
- Follow **@thetorqevents** on Instagram and TikTok.
- Approved media get check-in details, arrival time and our media guidelines by email.

${SIGN}`,
  },
  {
    id: 'media_waitlist', group: 'Media Passes', name: 'Media pass waitlisted',
    subject: "You're on the media waitlist for {{event_name}}",
    body: `Hi {{first_name}},

Thanks for applying for a media pass for **{{event_name}}**. Our media list is full right now, so we've placed you on the **waitlist**. If a spot opens, we'll email you right away.

${SIGN}`,
  },
  {
    id: 'media_accepted', group: 'Media Passes', name: 'Media pass approved',
    subject: "You're in! Your media pass for {{event_name}} is approved",
    body: `Hello {{first_name}},

Thank you for applying for a media pass for our upcoming TorqEvents show. We're excited to let you know that your team has been **accepted**.

## Event Details
- **Date:** {{event_date}}
- **Time:** {{event_time}}
- **Venue:** {{event_venue}}

Please arrive early so we can check you in, go over media guidelines, and get you set up before things get busy. Bring your camera gear and be ready to capture the cars, the crowd and the energy.

If anything changes or you have questions, just reply to this email.

${SIGN}`,
  },
  {
    id: 'media_declined', group: 'Media Passes', name: 'Media pass declined',
    subject: "About your media pass request for {{event_name}}",
    body: `Hello {{first_name}},

Thank you for applying for a media pass for our upcoming TorqEvents show. We've reached capacity for media at this event and aren't able to approve your request this time.

We'd love to have you apply again for a future show.

${SIGN}`,
  },

  // ── Volunteers, vendors, attendees ──────────────────────
  {
    id: 'volunteer_accepted', group: 'Careers', name: 'TeamTORQ volunteer accepted',
    subject: "Welcome to TeamTORQ, {{first_name}}",
    body: `Hi {{first_name}},

You've been accepted as a **TeamTORQ volunteer**. We're excited to have you help at **{{event_name}}**.

## Before Event Day
- A parent or guardian must sign the **TeamTORQ consent form** before you can volunteer.
- We'll send your role, arrival time and what to bring closer to the date.

${SIGN}`,
  },
  {
    id: 'vendor_confirmation', group: 'Sponsors', name: 'Vendor space confirmed',
    subject: "Your vendor space is locked in for {{event_name}}",
    body: `Hi {{first_name}},

Your vendor space at **{{event_name}}** is confirmed.

## Event Details
- **Date:** {{event_date}}
- **Show hours:** {{event_time}}
- **Venue:** {{event_venue}}

We'll send load-in times, your space location and setup rules before the event. Reply to this email with any questions.

${SIGN}`,
  },
  {
    id: 'attendee_announcement', group: 'Attendees', name: 'Event announcement (bulk)', marketing: true,
    subject: "It's official: {{event_name}} is happening {{event_date}}",
    body: `Hello {{first_name}},

The next **TorqEvents** show is almost here.

## Event Details
- **Date:** {{event_date}}
- **Time:** {{event_time}}
- **Venue:** {{event_venue}}

Ultra-premium builds, the best of the Metro Atlanta car scene, and our biggest crowd yet.

[Get Tickets](https://linktr.ee/torqevents)

See you there.

${SIGN}`,
  },
  {
    id: 'sponsor_offers', group: 'Attendees', name: 'Thanks for your ticket + sponsor offers',
    subject: "Your ticket unlocked perks for {{event_name}}",
    body: `Hi {{first_name}},

Thanks for getting your ticket to **{{event_name}}** on **{{event_date}}**. We can't wait to see you there.

## Exclusive Offers From Our Sponsors
- **Sponsor name:** offer details

Show this email at the sponsor's booth or use the code listed to redeem.

${SIGN}`,
  },

  {
    id: 'volunteer_reminder', group: 'Careers', name: 'TeamTORQ volunteer shift reminder',
    subject: "Your TeamTORQ shift is coming up at {{event_name}}",
    body: `Hi {{first_name}},

Quick reminder that you're volunteering at **{{event_name}}**.

- **Date:** {{event_date}}
- **Venue:** {{event_venue}}

Wear your TeamTORQ shirt if you have one, bring water, and check in with the team lead when you arrive. Make sure your parent or guardian consent form is signed.

${SIGN}`,
  },
  {
    id: 'media_reminder', group: 'Media Passes', name: 'Media day-before reminder',
    subject: "Tomorrow: where media check in at {{event_name}}",
    body: `Hello {{first_name}},

You're on the media list for **{{event_name}}** tomorrow.

- **Date:** {{event_date}}
- **Venue:** {{event_venue}}

Arrive early to check in at the media table. Please tag **@thetorqevents** when you post, and send us your best shots after the show.

${SIGN}`,
  },
  {
    id: 'event_update', group: 'Attendees', name: 'Event update / change (weather, time, venue)',
    subject: "Heads up: something changed for {{event_name}}",
    body: `Hello {{first_name}},

We have an important update about **{{event_name}}**.

## What's Changed
- **Date:** {{event_date}}
- **Time:** {{event_time}}
- **Venue:** {{event_venue}}

Everything else stays the same. Your tickets and passes are still valid. Reply to this email if you have any questions.

${SIGN}`,
  },
  {
    id: 'attendee_thank_you', group: 'Attendees', name: 'Thanks for coming (after the show)',
    subject: "Thanks for pulling up to {{event_name}}",
    body: `Hello {{first_name}},

Thank you for coming out to **{{event_name}}**. Photos and videos are going up on **@thetorqevents** this week, so tag yourself.

Our next show is coming soon. Follow us so you're first to know when tickets drop.

[Follow TorqEvents](https://linktr.ee/torqevents)

${SIGN}`,
  },
  {
    id: 'team_welcome', group: 'Team', name: 'Welcome to the team (portal login)',
    subject: 'Welcome to the TorqEvents team',
    body: `Hi {{first_name}},

Welcome to **TorqEvents**. Your team account is ready.

## Get Started
1. Sign in at the TORQ Team Portal with this email address.
2. Set up two-step sign-in with an authenticator app when it asks.
3. Open the **Team Hub** to see your schedule, tasks and calendar, and to clock in.

[Open the Team Portal](https://portal.torqevents.com)

${SIGN}`,
  },
  {
    id: 'team_announcement', group: 'Team', name: 'Team announcement',
    subject: 'Team update: {{event_name}}',
    body: `Hi {{first_name}},

Here's what the team needs to know for **{{event_name}}** on **{{event_date}}**.

## Key Points
-
-

Check the **Team Hub** for your shift and tasks.

[Open the Team Hub](https://portal.torqevents.com/hub)

${SIGN}`,
  },

  // ── Campaigns (to subscribers) ──────────────────────────
  // Built from design blocks: ::image, # headline, ## label, ::product, ::event, [button](link), ---
  {
    id: 'campaign_merch', group: 'Campaigns', name: 'New merch drop', marketing: true,
    subject: 'The new TORQ drop is live',
    body: `::image | {{asset_base}}/email/hero.jpg | https://torqevents.com/pages/merchandise

## New Drop
# Built for the culture.
The latest **TORQ** collection just landed. Premium fits, limited runs, and once a size is gone, it's gone.

::product | {{asset_base}}/email/product-black.jpg | TORQ Premium Tee · TorqBlack | $29.75 | https://torqevents.com/products/copy-of-torq-premium-t-shirt-ultrawhite-2
::product | {{asset_base}}/email/product-white.jpg | TORQ Premium Tee · UltraWhite | $29.75 | https://torqevents.com/products/torq-premium-t-shirt-ultrawhite

[Shop the Full Drop](https://torqevents.com/pages/merchandise)

---
Rock it at **{{event_name}}** on {{event_date}} and tag **@thetorqevents** for a chance to be featured.

${SIGN}`,
  },
  {
    id: 'campaign_tickets', group: 'Campaigns', name: 'Tickets on sale', marketing: true,
    subject: 'Tickets are live: {{event_name}}',
    body: `::image | {{asset_base}}/email/hero.jpg | https://linktr.ee/torqevents

## Tickets Are Live
# Our biggest show yet.
**{{event_name}}** is coming, and tickets are on sale now. Our shows sell out fast, so lock yours in early.

::event | {{event_name}} | {{event_date}} | {{event_time}} | {{event_venue}}

[Get Tickets](https://linktr.ee/torqevents)

${SIGN}`,
  },
  {
    id: 'campaign_lineup', group: 'Campaigns', name: 'Lineup / car reveal', marketing: true,
    subject: 'First look at the {{event_name}} lineup',
    body: `::image | {{asset_base}}/email/hero.jpg

## Lineup Reveal
# The builds are rolling in.
Here's a first look at some of the cars pulling into **{{event_name}}**.

::product | {{asset_base}}/email/hero.jpg | Car name | Owner · @handle | https://instagram.com/thetorqevents
::product | {{asset_base}}/email/hero.jpg | Car name | Owner · @handle | https://instagram.com/thetorqevents

::event | {{event_name}} | {{event_date}} | {{event_time}} | {{event_venue}}

[Get Tickets](https://linktr.ee/torqevents)

${SIGN}`,
  },
  {
    id: 'campaign_update', group: 'Campaigns', name: 'General update / newsletter', marketing: true,
    subject: "What's new at TorqEvents",
    body: `::image | {{asset_base}}/email/hero.jpg

## The TORQ Report
# What's new at TorqEvents.
Here's everything happening in the TORQ world right now.

- **Headline:** one or two sentences
- **Headline:** one or two sentences

---
## Next Show
::event | {{event_name}} | {{event_date}} | {{event_time}} | {{event_venue}}

[Follow TorqEvents](https://linktr.ee/torqevents)

${SIGN}`,
  },
  {
    id: 'campaign_recap', group: 'Campaigns', name: 'Show recap + photos', marketing: true,
    subject: '{{event_name}} recap: the photos are up',
    body: `::image | {{asset_base}}/email/hero.jpg | https://instagram.com/thetorqevents

## Show Recap
# That was one for the books.
Thank you to every owner, sponsor, creator and fan who pulled up to **{{event_name}}**. The photos and videos are live now. Find yourself and tag **@thetorqevents**.

[See the Photos](https://instagram.com/thetorqevents)

${SIGN}`,
  },

  // ── Anything else ───────────────────────────────────────
  {
    id: 'custom', group: 'Other', name: 'Blank message',
    subject: '',
    body: `Hi {{first_name}},



${SIGN}`,
  },
];

export const byId = id => TEMPLATES.find(t => t.id === id);
