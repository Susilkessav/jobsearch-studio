// Capture hiring posts (phase 21): the posts already shown on the LinkedIn or X page you have open, read when you
// press "Capture hiring posts" in the side panel. It only reads: no clicks, no scrolling, no profile visits, no
// "see more". Each post: its site's id and link, the poster's name, headline and profile link as shown, the text,
// the links inside it and its date. Injected by the side panel; nothing runs on these sites otherwise.
(() => {
  const clean = t => String(t || '').replace(/\s+/g, ' ').trim();
  const first = (root, sels) => { for (const s of sels) { const el = root.querySelector(s); if (el && clean(el.innerText)) return el; } return null; };
  const linksIn = el => el ? [...new Set([...el.querySelectorAll('a[href]')].map(a => a.href).filter(h => /^https?:/.test(h) && !/linkedin\.com\/(feed\/hashtag|search)|x\.com\/(hashtag|search)|\/(in|company)\/[^/]+\/?$/.test(h)))] : [];

  function linkedin() {
    const URN = /urn:li:(activity|share|ugcPost):\d+/;
    const boxes = [...document.querySelectorAll('[data-urn], [data-id]')].filter(b => URN.test(b.getAttribute('data-urn') || b.getAttribute('data-id') || ''));
    const out = [];
    for (const b of boxes) {
      if (boxes.some(o => o !== b && o.contains(b))) continue; // a reshare inside a post: the outer post holds it
      const urn = URN.exec(b.getAttribute('data-urn') || b.getAttribute('data-id'))[0];
      const actor = b.querySelector('.update-components-actor, .feed-shared-actor') || b;
      const name = first(actor, ['.update-components-actor__title span[aria-hidden="true"]', '.update-components-actor__name', '.feed-shared-actor__name', '.update-components-actor__title']);
      const head = first(actor, ['.update-components-actor__description span[aria-hidden="true"]', '.update-components-actor__description', '.feed-shared-actor__description']);
      const when = first(actor, ['.update-components-actor__sub-description span[aria-hidden="true"]', '.update-components-actor__sub-description', '.feed-shared-actor__sub-description']);
      const textEl = first(b, ['.update-components-text', '.feed-shared-update-v2__description', '.feed-shared-text', '.feed-shared-inline-show-more-text']);
      const profile = actor.querySelector('a[href*="/in/"], a[href*="/company/"]');
      if (!textEl) continue;
      out.push({postId: urn, url: `https://www.linkedin.com/feed/update/${urn}/`, author: clean(name?.innerText).split(/\s*[•·]\s*/)[0] || undefined, headline: clean(head?.innerText) || undefined,
        profileUrl: profile ? profile.href.split('?')[0] : undefined, text: textEl.innerText.trim(), links: linksIn(textEl), posted: clean(when?.innerText).split(/\s*[•·]\s*/)[0] || undefined});
    }
    return out;
  }

  function x() {
    const out = [];
    for (const a of document.querySelectorAll('article[data-testid="tweet"]')) {
      if (/reposted/i.test(a.querySelector('[data-testid="socialContext"]')?.innerText || '')) continue; // a repost: the original is its own post
      const time = a.querySelector('a[href*="/status/"] time'), link = time?.closest('a'), m = link && /\/([^/]+)\/status\/(\d+)/.exec(link.getAttribute('href'));
      const textEl = a.querySelector('[data-testid="tweetText"]');
      if (!m || !textEl) continue;
      // "Priya K @priyak · 3h", in separate elements or one line: the name is what comes before the @handle.
      const user = clean(a.querySelector('[data-testid="User-Name"]')?.innerText), handle = /@[A-Za-z0-9_]{1,15}/.exec(user)?.[0];
      out.push({postId: m[2], url: `https://x.com/${m[1]}/status/${m[2]}`, author: clean(handle ? user.slice(0, user.indexOf(handle)) : user) || undefined, headline: handle,
        profileUrl: `https://x.com/${m[1]}`, text: textEl.innerText.trim(), links: linksIn(textEl), posted: time.getAttribute('datetime') || undefined});
    }
    return out;
  }

  globalThis.studioCapturePosts = () => {
    const h = location.hostname;
    const site = /(^|\.)linkedin\.com$/.test(h) ? 'linkedin' : /(^|\.)(x|twitter)\.com$/.test(h) ? 'x' : null;
    if (!site) return {site: null, posts: [], error: 'Open a LinkedIn or X search for posts first.'};
    const seen = new Set();
    const posts = (site === 'linkedin' ? linkedin() : x()).filter(p => !seen.has(p.postId) && seen.add(p.postId));
    return {site, url: location.href, posts};
  };
})();
