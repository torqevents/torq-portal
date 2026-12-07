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
    subject: "Sponsorship Opportunity: TorqEvents' Biggest Show Yet, January 2027",
    body: `Hello,

I'm reaching out on behalf of the team at **TorqEvents**, Metro Atlanta's ultra-premium automotive event. We are now accepting sponsorship partners for our first and largest show of 2027, and we would welcome the opportunity to feature your business.

## About TorqEvents
- Ultra-premium car shows held **eight times a year**, two per season
- **2,000 to 3,000 attendees** per event, with steady growth at every show
- An audience of automotive enthusiasts, builders, content creators and families from across Metro Atlanta

## Upcoming Event
- **Date:** {{event_date}}
- **Time:** {{event_time}}
- **Venue:** {{event_venue}}
- Our first event of 2027, and our biggest to date

## Sponsorship Benefits
1. **Dedicated Vendor Space:** Present your brand, products and team directly to thousands of attendees on event day.
2. **Post-Purchase Sponsor Offers:** With our new ticketing technology, every attendee who buys a ticket receives a thank-you message along with a list of offers from our sponsors to redeem. Your business reaches customers before they even arrive.
3. **Social Media Features:** Branded content and promotional coverage for your business across TorqEvents' social media channels.
4. **Ongoing Brand Visibility:** Your business is associated with one of the fastest-growing automotive events in Metro Atlanta.

## Sponsorship Deadline
Sponsorship commitments close on **{{deadline}}**. If you receive this message after the deadline, we still encourage you to reply, and we will do our best to accommodate you.

[Become a Sponsor](https://sponsor.torqevents.com)

To discuss sponsorship packages and pricing, simply reply to this email and a member of our team will follow up with you.

Thank you for your time and consideration. We look forward to the possibility of partnering with you.

${SIGN}`,
  },
  {
    id: 'sponsor_followup', group: 'Sponsors', name: 'Sponsorship follow-up (bulk)', marketing: true,
    subject: 'Following up: TorqEvents sponsorship for {{event_date}}',
    body: `Hello,

We recently reached out about sponsoring **TorqEvents** at our first and biggest show of 2027, and wanted to follow up in case it got buried.

- **Date:** {{event_date}}
- **Venue:** {{event_venue}}
- **Audience:** 2,000 to 3,000 automotive enthusiasts and families

Sponsors receive dedicated vendor space, placement in our post-ticket-purchase sponsor offers, and social media features across our channels.

[View Sponsorship Details](https://sponsor.torqevents.com)

If you're interested, just reply to this email and we'll send over packages and pricing.

${SIGN}`,
  },
  {
    id: 'sponsor_received', group: 'Sponsors', name: 'Inquiry received', auto: true,
    subject: 'We received your TorqEvents partnership inquiry',
    body: `Hi {{first_name}},

Thank you for your interest in partnering with **TorqEvents**. We've received the inquiry for **{{company}}**, and our team is reviewing it now.

We'll follow up with next steps, packages and pricing shortly. If you have anything to add in the meantime, just reply to this email.

${SIGN}`,
  },
  {
    id: 'sponsor_approved', group: 'Sponsors', name: 'Inquiry approved',
    subject: 'Your TorqEvents partnership inquiry has been approved',
    body: `Hi {{first_name}},

Great news: your partnership inquiry for **{{company}}** has been approved. We'd love to move forward and get you set up with a sponsorship package.

## Next Steps
1. Our team will send over package options and pricing.
2. Once you choose a package, we'll send your sponsorship agreement.
3. We'll coordinate your vendor space, activation and social media features.

Looking forward to working together.

${SIGN}`,
  },
  {
    id: 'sponsor_declined', group: 'Sponsors', name: 'Inquiry declined',
    subject: 'An update on your TorqEvents partnership inquiry',
    body: `Hi {{first_name}},

Thank you for your interest in partnering with **TorqEvents**. After review, we're not able to move forward with a partnership at this time.

We appreciate you reaching out and welcome you to contact us again for a future season.

${SIGN}`,
  },
  {
    id: 'sponsor_payment', group: 'Sponsors', name: 'Payment reminder',
    subject: 'Reminder: TorqEvents sponsorship payment',
    body: `Hi {{first_name}},

This is a friendly reminder that the sponsorship payment for **{{company}}** is due so we can lock in your placement for **{{event_date}}**.

If you've already sent it, thank you, and please disregard this message. If you have any questions, just reply to this email.

${SIGN}`,
  },

  // ── Vehicle submissions ─────────────────────────────────
  {
    id: 'vehicle_received', group: 'Vehicle Submissions', name: 'Submission received', auto: true,
    subject: 'We received your TorqEvents vehicle submission',
    body: `Hi {{first_name}},

Thanks for submitting your **{{vehicle}}** for **{{event_name}}**. Our team reviews every submission, and you'll hear back from us by email once a decision is made.

In the meantime, follow **@thetorqevents** on Instagram and TikTok for lineup announcements.

${SIGN}`,
  },
  {
    id: 'vehicle_approved', group: 'Vehicle Submissions', name: 'Vehicle approved',
    subject: "You're confirmed for {{event_name}}",
    body: `Hi {{first_name}},

Your **{{vehicle}}** has been approved for **{{event_name}}**. We're excited to have you on the lineup.

## Event Details
- **Date:** {{event_date}}
- **Time:** {{event_time}}
- **Venue:** {{event_venue}}

We'll send arrival times and your check-in pass closer to the date. Please remember: **no drifting, burnouts or takeovers.** We have zero tolerance.

See you there.

${SIGN}`,
  },
  {
    id: 'vehicle_waitlisted', group: 'Vehicle Submissions', name: 'Vehicle waitlisted',
    subject: 'Your {{event_name}} submission is on our waitlist',
    body: `Hi {{first_name}},

Thanks for submitting your **{{vehicle}}** for **{{event_name}}**. Our lineup is currently full, so we've placed your vehicle on the **waitlist**.

If a spot opens up, we'll email you right away. No action is needed from you.

${SIGN}`,
  },
  {
    id: 'vehicle_declined', group: 'Vehicle Submissions', name: 'Vehicle declined',
    subject: 'An update on your {{event_name}} submission',
    body: `Hi {{first_name}},

Thanks for registering your **{{vehicle}}** for **{{event_name}}**. After review, we're not able to confirm your vehicle for this show.

You're welcome to apply again for a future TorqEvents show.

${SIGN}`,
  },
  {
    id: 'vehicle_event_details', group: 'Vehicle Submissions', name: 'Event-day details (approved cars)',
    subject: 'Event-day details: {{event_name}}',
    body: `Hi {{first_name}},

Here's everything you need for **{{event_name}}**.

## Event Details
- **Date:** {{event_date}}
- **Show hours:** {{event_time}}
- **Venue:** {{event_venue}}

## Arrival
- Arrive at your assigned time and have your check-in pass ready to scan.
- Follow staff directions to your spot.
- **No drifting, burnouts or takeovers.** Anyone who breaks this rule will be removed.

Reply to this email if you have any questions.

${SIGN}`,
  },

  // ── Brand ambassadors ───────────────────────────────────
  {
    id: 'ambassador_received', group: 'Brand Ambassadors', name: 'Application received', auto: true,
    subject: 'We received your TorqEvents ambassador application',
    body: `Hi {{first_name}},

Thanks for applying to represent **TorqEvents** as a brand ambassador. Our team is reviewing your application, and we'll be in touch by email soon.

${SIGN}`,
  },
  {
    id: 'ambassador_accepted', group: 'Brand Ambassadors', name: 'Ambassador accepted',
    subject: 'Welcome to the TorqEvents ambassador team',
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
    subject: 'An update on your TorqEvents ambassador application',
    body: `Hi {{first_name}},

Thank you for applying to be a TorqEvents brand ambassador. After review, we're not able to move forward with your application at this time.

We appreciate your support and encourage you to apply again in a future season.

${SIGN}`,
  },

  // ── Careers ─────────────────────────────────────────────
  {
    id: 'careers_received', group: 'Careers', name: 'Application received', auto: true,
    subject: 'We received your application for {{role}}',
    body: `Hi {{first_name}},

Thank you for applying for the **{{role}}** position at **TorqEvents**. Our team is reviewing your application and will reach out by email about next steps.

${SIGN}`,
  },
  {
    id: 'careers_interview', group: 'Careers', name: 'Interview invitation',
    subject: 'Interview invitation: {{role}} at TorqEvents',
    body: `Hi {{first_name}},

Thank you for your interest in the **{{role}}** position. We'd like to invite you to an interview with our team.

Please reply to this email with a few times that work for you this week, and we'll send a confirmation.

${SIGN}`,
  },
  {
    id: 'careers_offer', group: 'Careers', name: 'Offer / welcome',
    subject: 'Welcome to TorqEvents, {{first_name}}',
    body: `Hi {{first_name}},

We're excited to offer you the **{{role}}** position at **TorqEvents**. Welcome to the team.

Our team will follow up with onboarding details, your team portal login and next steps.

${SIGN}`,
  },
  {
    id: 'careers_declined', group: 'Careers', name: 'Application declined',
    subject: 'An update on your TorqEvents application',
    body: `Hi {{first_name}},

Thank you for applying for the **{{role}}** position at TorqEvents. After careful review, we've decided not to move forward with your application at this time.

We appreciate your interest and encourage you to apply for future openings.

${SIGN}`,
  },

  // ── Media passes ────────────────────────────────────────
  {
    id: 'media_accepted', group: 'Media Passes', name: 'Media pass approved',
    subject: "You're In! TorqEvents Media Pass Approved",
    body: `Hello,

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
    subject: 'An update on your TorqEvents media pass request',
    body: `Hello,

Thank you for applying for a media pass for our upcoming TorqEvents show. We've reached capacity for media at this event and aren't able to approve your request this time.

We'd love to have you apply again for a future show.

${SIGN}`,
  },

  // ── Volunteers, vendors, attendees ──────────────────────
  {
    id: 'volunteer_accepted', group: 'TeamTORQ Volunteers', name: 'Volunteer accepted',
    subject: "Welcome to TeamTORQ, {{first_name}}",
    body: `Hi {{first_name}},

You've been accepted as a **TeamTORQ volunteer**. We're excited to have you help at **{{event_name}}**.

## Before Event Day
- A parent or guardian must sign the **TeamTORQ consent form** before you can volunteer.
- We'll send your role, arrival time and what to bring closer to the date.

${SIGN}`,
  },
  {
    id: 'vendor_confirmation', group: 'Vendors', name: 'Vendor confirmation',
    subject: 'Your vendor space is confirmed for {{event_name}}',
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
    subject: '{{event_name}} is coming: {{event_date}}',
    body: `Hello,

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
    subject: 'Thanks for getting your ticket to {{event_name}}',
    body: `Hi {{first_name}},

Thanks for getting your ticket to **{{event_name}}** on **{{event_date}}**. We can't wait to see you there.

## Exclusive Offers From Our Sponsors
- **Sponsor name:** offer details

Show this email at the sponsor's booth or use the code listed to redeem.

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
