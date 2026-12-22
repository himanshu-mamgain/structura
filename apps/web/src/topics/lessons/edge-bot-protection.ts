import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'Two layers guard a website',
      text: 'The edge server in front of a site asks: is this a real browser? Behind it, your app asks: is this a signed-in user, on our own page? A copied request can fail at either one.',
      focus: ['Edge Server', 'Origin App'],
      remember: 'Edge: real browser? App: real user, from our page?',
    },
    {
      title: 'The edge sees every request first',
      text: 'With a CDN in front, every request reaches an edge server before your code. It can block bad addresses, apply firewall rules, rate-limit, and challenge clients that look automated. Your app only sees what passes.',
      focus: ['Edge Server', 'Bot Score & Rules'],
      example: 'Rate limit on /login: 5 requests per 10 seconds per IP address',
    },
    {
      title: 'A challenge earns a cookie',
      text: 'A challenge page runs JavaScript in the browser. If it passes, the edge sets a cf_clearance cookie, so the browser is not challenged again for a while. Scripts that cannot run JavaScript never earn it.',
      focus: ['Challenge Page', 'Browser (Chrome)'],
      example: 'HTTP/2 403\ncf-mitigated: challenge\n<title>Just a moment...</title>\n\ncf_clearance lasts 30 minutes by default',
    },
    {
      title: 'The handshake gives Postman away',
      text: 'Before any HTTP, the client opens a TLS connection. Chrome, Postman and Python each do it differently, so the handshake is a fingerprint. Postman can copy Chrome\'s headers and cookies, but not Chrome\'s handshake.',
      focus: ['Script or Postman', 'TLS Fingerprint Check'],
      remember: 'Headers can be copied; the handshake belongs to the program.',
    },
    {
      title: 'The session cookie is the real key',
      text: 'Behind the edge, the app finds the user from the session cookie. With no edge check, a copied curl works until the session expires. That is why session cookies are HttpOnly, Secure and SameSite.',
      focus: ['Session Check', 'Session Store'],
      example: 'Set-Cookie: session=s_9f2c…; HttpOnly; Secure; SameSite=Lax; Max-Age=1800',
    },
    {
      title: 'What CSRF is',
      text: 'Another website makes your browser send a request to a site you are signed in to. The browser attaches your cookie, so the site thinks you sent it. The attacker cannot read the answer, so it targets changes like orders and transfers.',
      focus: ['Evil Website', 'Browser (Chrome)'],
    },
    {
      title: 'The CSRF token stops it',
      text: 'The server gives its own page a random secret. Every change must send it back in a header. Another site can make the browser send your cookie, but it cannot read the secret from your pages.',
      focus: ['CSRF Token Check', 'Orders Database'],
      example: 'POST /api/orders\nCookie: session=s_9f2c…\nX-CSRF-Token: b71e02…   ← the evil page cannot know this',
    },
    {
      title: 'The edge does not stop CSRF',
      text: 'A forged request comes from the victim\'s real Chrome, with a real fingerprint and a valid clearance cookie. Only the app\'s checks catch it: SameSite cookies and the CSRF token. CORS does not stop it either.',
      focus: ['Evil Website', 'Edge Server', 'CSRF Token Check'],
      remember: 'CORS controls who can read; CSRF tokens control who can write.',
    },
    {
      title: 'Turnstile checks forms for humans',
      text: 'Turnstile is a free, usually invisible check for forms. The widget gives a token, and your server must verify it with Siteverify. Tokens last 300 seconds and work only once.',
      focus: ['Turnstile Siteverify', 'Origin App'],
      example: 'POST https://challenges.cloudflare.com/turnstile/v0/siteverify\n{ "secret": "…", "response": "<token>" }  →  { "success": true }',
    },
    {
      title: 'You can add it all for free',
      text: 'Put your own domain behind Cloudflare\'s Free plan and turn on Bot Fight Mode. Add Turnstile to login and sign-up forms, and CSRF tokens and rate limits in your app. A github.io address cannot go behind the edge, but Turnstile still works there.',
      focus: ['Edge Server', 'Turnstile Siteverify', 'CSRF Token Check'],
    },
  ],
  quiz: [
    {
      question: 'You copy a request from Chrome as curl, with every cookie and header. Behind a bot check, why does it still fail?',
      options: ['The CSRF token expired the moment you copied it', 'The edge sees a different TLS handshake and challenges it', 'Postman cannot send cookies', 'Copying a request changes its URL'],
      answer: 1,
      why: 'Headers and cookies can be copied, but the TLS handshake comes from the program sending the request, so the edge can tell it is not Chrome.',
    },
    {
      question: 'Which one stops a CSRF attack?',
      options: ['A CORS policy that allows only your origin', 'An edge bot check', 'A CSRF token sent in a header and checked by the server', 'HTTPS'],
      answer: 2,
      why: 'The attacker\'s page can make the browser send your cookie, but it cannot read the token, so the forged request arrives without it.',
    },
    {
      question: 'You add the Turnstile widget to your sign-up form. What else must you do?',
      options: ['Verify each token on your server with Siteverify', 'Nothing: the widget blocks bots by itself', 'Store the token in a cookie', 'Turn off CSRF tokens'],
      answer: 0,
      why: 'The widget only produces a token. A bot can post any string, so your server must check the token with Siteverify before accepting the form.',
    },
  ],
}

export default lesson
