// The early public version leaves out what a stranger's Studio shouldn't do yet: submitting by itself, LinkedIn, reading
// or sending Gmail, making accounts on job sites, and startup outreach. The server refuses them here, whatever a page or
// the extension asks. STUDIO_FULL=1 turns them back on for the tests of those parts; it isn't a setting.
export const beta = () => process.env.STUDIO_FULL !== '1';
const OUT = [
  /^\/(startups|posts|apify|bluesky|sending|sends|send-rule|lanes|accounts|mail-receipts)(\/|$)/, /^\/outreach\/linkedin/,
  /^\/extension\/(account\/|linkedin-applied)/, /^\/messages\/:id\/approve-send$/, /^\/contacts\/:id\/find-email$/, /^\/auto\/trust\//,
];
// route: the address as the server registered it ("/api/v1/messages/:id/approve-send"), so no spelling gets around it.
export const leftOut = (route = '') => beta() && OUT.some(r => r.test(route.replace(/^\/api\/v1/, '')));
export const NOT_YET = "This early version doesn't do that yet.";
