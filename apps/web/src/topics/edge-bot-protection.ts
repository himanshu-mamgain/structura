import type { Trace } from '@structura/shared'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// Written for Structura. Facts from Cloudflare's docs (checked December 2026): the cf_clearance
// cookie lasts 30 minutes by default (Challenge Passage); Turnstile tokens last 300 seconds and
// are single-use, verified with Siteverify; Bot Fight Mode is on the Free plan; JA3/JA4 fields are
// Enterprise Bot Management only. CSRF defences follow the OWASP CSRF Prevention Cheat Sheet.

type Client = 'browser' | 'postman' | 'script' | 'evil'
type Method = 'get' | 'post'
type Guard = 'all' | 'csrf' | 'edge' | 'none'

const CLIENTS: Record<string, Client> = {
  'Chrome, signed in on the real site': 'browser',
  'Postman with a copied curl': 'postman',
  'Python script, no cookies': 'script',
  "Evil site, in the victim's browser": 'evil',
}
const METHODS: Record<string, Method> = {
  'GET /api/orders (read)': 'get',
  'POST /api/orders (place an order)': 'post',
}
const GUARDS: Record<string, Guard> = {
  'Edge bot check + CSRF token + SameSite=Lax': 'all',
  'CSRF token only (no edge, SameSite=None)': 'csrf',
  'Edge bot check only (no token, SameSite=None)': 'edge',
  'Nothing (SameSite=None)': 'none',
}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0'

/** What each client really sends, and what it looks like on the wire. */
function profile(client: Client, lax: boolean, method: Method) {
  const crossSite = client === 'evil'
  // SameSite=Lax: the browser leaves the cookie off cross-site POSTs and cross-site fetches.
  const cookieSent = client === 'browser' || client === 'postman' || (crossSite && !lax)
  return {
    tls: client === 'browser' || client === 'evil' ? 'Chrome' : client === 'postman' ? 'Postman (Node.js TLS)' : 'Python (OpenSSL)',
    userAgent: client === 'script' ? 'python-requests/2.32' : UA,
    clearance: client === 'browser' || client === 'postman' || client === 'evil',
    cookieSent,
    csrfHeader: client === 'browser' || client === 'postman',
    origin: crossSite ? 'https://free-prizes.example' : client === 'browser' ? 'https://shop.example' : '(none)',
    readsAnswer: !(crossSite && method === 'get'),
  }
}

export function decide(client: Client, method: Method, guard: Guard) {
  const edge = guard === 'all' || guard === 'edge'
  const csrf = guard === 'all' || guard === 'csrf'
  const p = profile(client, guard === 'all', method)
  const looksHuman = p.tls === 'Chrome' && p.clearance
  if (edge && !looksHuman) return { status: 403, by: 'edge' as const, p }
  if (!p.cookieSent) return { status: 401, by: 'session' as const, p }
  if (method === 'post' && csrf && !p.csrfHeader) return { status: 403, by: 'csrf' as const, p }
  return { status: method === 'post' ? 201 : 200, by: 'app' as const, p }
}

const simulator: Simulator = {
  fields: [
    { id: 'client', label: 'Who sends the request', options: Object.keys(CLIENTS) },
    { id: 'method', label: 'Request', options: Object.keys(METHODS) },
    { id: 'guard', label: 'Protection', options: Object.keys(GUARDS) },
  ],
  defaults: {
    client: 'Postman with a copied curl',
    method: 'POST /api/orders (place an order)',
    guard: 'Edge bot check + CSRF token + SameSite=Lax',
  },
  run(values): Trace {
    const client = CLIENTS[values.client] ?? 'postman'
    const method = METHODS[values.method] ?? 'post'
    const guard = GUARDS[values.guard] ?? 'all'
    const edge = guard === 'all' || guard === 'edge'
    const csrf = guard === 'all' || guard === 'csrf'
    const d = decide(client, method, guard)
    const p = d.p
    const path = method === 'post' ? 'POST /api/orders' : 'GET /api/orders'
    const from = client === 'browser' ? 'Browser (Chrome)' : client === 'evil' ? 'Evil Website' : 'Script or Postman'
    const steps: Trace['steps'] = []

    steps.push({
      text:
        client === 'evil'
          ? `The victim is signed in to shop.example and opens a page on another site. That page quietly sends ${path} to shop.example. It runs in the victim's real Chrome, so it looks like the victim.`
          : client === 'postman'
            ? `You copied the request from Chrome's DevTools as curl and pasted it into Postman: the same URL, the same cookies, the same headers. Only the program sending it is different.`
            : client === 'script'
              ? `A Python script calls ${path} directly, with no cookies and its own User-Agent.`
              : `The shop's own page, in Chrome, sends ${path}. The user signed in a few minutes ago.`,
      nodes: [from],
      data: [
        `${path} HTTP/2`,
        'Host: shop.example',
        `User-Agent: ${p.userAgent}`,
        `Origin: ${p.origin}`,
        `Cookie: ${[p.clearance ? 'cf_clearance=…' : '', p.cookieSent ? 'session=s_9f2c…' : ''].filter(Boolean).join('; ') || '(none)'}`,
        method === 'post' ? `X-CSRF-Token: ${p.csrfHeader ? 'b71e02…' : '(none: this sender can\'t read it)'}` : '',
      ].filter(Boolean).join('\n'),
    })

    if (edge) {
      const tlsOk = p.tls === 'Chrome'
      steps.push({
        text: tlsOk
          ? 'The edge server checks the TLS handshake. It is Chrome\'s, which matches the Chrome User-Agent, and the cf_clearance cookie from an earlier challenge is valid (30 minutes by default). The edge lets it through.'
          : p.userAgent.includes('Chrome')
            ? `The edge server checks the TLS handshake. The User-Agent says Chrome, but the handshake is ${p.tls}'s, so it doesn't match. The copied cf_clearance cookie isn't enough: the edge treats the request as a bot.`
            : `The edge server checks the TLS handshake (${p.tls}) and finds no cf_clearance cookie: this client has never passed a challenge.`,
        nodes: ['Edge Server', 'TLS Fingerprint Check', 'Bot Score & Rules'],
        data: [
          `TLS fingerprint:   ${p.tls}`,
          `User-Agent says:   ${p.userAgent.includes('Chrome') ? 'Chrome' : 'python-requests'}`,
          `cf_clearance:      ${p.clearance ? 'present' : 'missing'}`,
          `verdict:           ${tlsOk && p.clearance ? 'looks like a browser → pass' : 'likely automated → challenge'}`,
        ].join('\n'),
      })
      if (d.by === 'edge') {
        steps.push({
          text: 'The edge answers with a challenge page instead of forwarding the request. A real browser would run its JavaScript and earn a cookie; a script or Postman can\'t, so the request never reaches the app.',
          nodes: ['Challenge Page', from],
          data: 'HTTP/2 403\ncf-mitigated: challenge\ncontent-type: text/html\n\n<title>Just a moment...</title>',
        })
      }
    } else {
      steps.push({
        text: 'No edge protection: the request goes straight to the app, whoever sent it.',
        nodes: ['Edge Server', 'Origin App'],
        data: 'edge: pass-through (no bot check)',
      })
    }

    if (d.by !== 'edge') {
      steps.push({
        text: p.cookieSent
          ? client === 'postman'
            ? 'The app finds the session cookie you copied. It is still valid, so the app thinks this is you: the session cookie is the real credential.'
            : client === 'evil'
              ? 'The cookie has SameSite=None, so the browser attached it to the cross-site request. The app sees a valid session: it thinks the victim sent this.'
              : 'The app finds a valid session cookie and loads the user.'
          : client === 'evil'
            ? 'The session cookie has SameSite=Lax, so the browser left it off this cross-site request. The app sees no session and refuses.'
            : 'There is no session cookie, so the app doesn\'t know who is calling.',
        nodes: ['Origin App', 'Session Check', 'Session Store'],
        data: p.cookieSent ? 'session s_9f2c… → user 38 (Asha), expires in 25 min' : 'session: none → 401 Unauthorized',
      })
    }

    if (d.by === 'app' || d.by === 'csrf') {
      if (method === 'post') {
        steps.push({
          text: !csrf
            ? 'There is no CSRF check, so a request that carries the cookie is trusted, wherever it came from.'
            : p.csrfHeader
              ? 'The CSRF check compares the X-CSRF-Token header with the token stored in the session. They match.'
              : 'The CSRF check finds no X-CSRF-Token header. The evil page could make the browser send the cookie, but it can\'t read the token from shop.example\'s pages, so it can\'t send it.',
          nodes: ['CSRF Token Check'],
          data: !csrf ? 'csrf: not checked' : p.csrfHeader ? 'header b71e02… == session token b71e02… → ok' : 'header: missing → 403 Forbidden',
        })
      }
    }

    if (d.by === 'app') {
      steps.push({
        text:
          method === 'post'
            ? client === 'evil'
              ? 'The order is placed in the victim\'s name. This is a successful CSRF attack: the edge passed it (it was a real browser) and nothing in the app could tell it apart.'
              : 'The order is saved and the app answers 201 Created.'
            : p.readsAnswer
              ? 'The app reads the orders and answers 200 OK.'
              : 'The app answers, but the browser won\'t let the evil page read a response from another site (CORS, the same-origin rule). Reading is safe; only changes need the CSRF token.',
        nodes: method === 'post' ? ['Orders Database', 'Origin App'] : ['Orders Database'],
        data: method === 'post' ? 'INSERT INTO orders (customer_id, total) VALUES (38, 49900) → 201 Created' : p.readsAnswer ? '200 OK [{"id": 1, "status": "pending"}]' : '200 OK, but blocked from the evil page: no Access-Control-Allow-Origin',
      })
    }

    const verdict =
      d.by === 'edge'
        ? 'stopped at the edge (403 challenge)'
        : d.by === 'session'
          ? 'refused by the app (401: no session)'
          : d.by === 'csrf'
            ? 'refused by the CSRF check (403)'
            : client === 'evil' && method === 'post'
              ? 'went through: CSRF attack succeeded'
              : `allowed (${d.status})`
    return { input: `${values.client} · ${values.method} · ${values.guard} → ${verdict}`, steps }
  },
}

export const edgeBotProtection: StaticTopic = {
  kind: 'static',
  difficulty: 'Intermediate',
  id: 'edge-bot-protection',
  title: 'Edge Security: Bot Challenges and CSRF Tokens',
  blurb: 'Why a copied curl fails in Postman: edge bot checks, challenge cookies, TLS fingerprints, Turnstile and CSRF tokens, layer by layer',
  guides: ['primer-content-delivery-network', 'primer-security', 'top-12-tips-for-api-security'],
  takeaways: [
    'Two layers guard a website: the edge asks "is this a real browser?", and the app asks "is this a real, signed-in user on our own page?".',
    'A passed challenge leaves a cf_clearance cookie, but the edge also checks the TLS handshake, so the cookie alone doesn\'t make Postman look like Chrome.',
    'The session cookie is the real credential: with no edge check, a copied curl works until the session expires.',
    'CSRF tokens stop other sites from using your cookies, because a cross-site page can make the browser send cookies but can\'t read the token.',
    'Edge checks don\'t stop CSRF: a forged request comes from the victim\'s real browser, so only SameSite cookies and CSRF tokens stop it.',
    'You can add this for free: Cloudflare\'s Free plan with Bot Fight Mode, Turnstile on sign-up and login, and rate limits in your app.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'edge', label: 'Edge (CDN)' },
      { id: 'app', label: 'Your app' },
    ],
    nodes: [
      { id: 'browser', label: 'Browser (Chrome)', shape: 'ellipse', color: 'blue', group: null },
      { id: 'script', label: 'Script or Postman', shape: 'ellipse', color: 'blue', group: null },
      { id: 'evil', label: 'Evil Website', shape: 'ellipse', color: 'red', group: null },
      { id: 'edgesrv', label: 'Edge Server', shape: 'cloud', color: 'violet', group: 'edge' },
      { id: 'tls', label: 'TLS Fingerprint Check', shape: 'diamond', color: 'violet', group: 'edge' },
      { id: 'score', label: 'Bot Score & Rules', shape: 'diamond', color: 'violet', group: 'edge' },
      { id: 'challenge', label: 'Challenge Page', shape: 'rectangle', color: 'orange', group: 'edge' },
      { id: 'turnstile', label: 'Turnstile Siteverify', shape: 'rectangle', color: 'violet', group: null },
      { id: 'origin', label: 'Origin App', shape: 'rectangle', color: 'violet', group: 'app' },
      { id: 'session', label: 'Session Check', shape: 'diamond', color: 'violet', group: 'app' },
      { id: 'csrf', label: 'CSRF Token Check', shape: 'diamond', color: 'violet', group: 'app' },
      { id: 'store', label: 'Session Store', shape: 'rectangle', color: 'red', group: 'app' },
      { id: 'db', label: 'Orders Database', shape: 'rectangle', color: 'green', group: 'app' },
    ],
    edges: [
      { from: 'browser', to: 'edgesrv', label: 'HTTPS', dashed: false },
      { from: 'script', to: 'edgesrv', label: 'HTTPS', dashed: false },
      { from: 'evil', to: 'browser', label: 'hidden form', dashed: true },
      { from: 'edgesrv', to: 'tls', label: 'handshake', dashed: false },
      { from: 'tls', to: 'score', label: 'signals', dashed: false },
      { from: 'score', to: 'challenge', label: 'suspicious', dashed: false },
      { from: 'challenge', to: 'browser', label: 'cf_clearance', dashed: true },
      { from: 'score', to: 'origin', label: 'looks human', dashed: false },
      { from: 'origin', to: 'session', label: 'cookie', dashed: false },
      { from: 'session', to: 'store', label: 'look up', dashed: false },
      { from: 'session', to: 'csrf', label: 'POST', dashed: false },
      { from: 'csrf', to: 'db', label: 'token ok', dashed: false },
      { from: 'origin', to: 'turnstile', label: 'verify token', dashed: true },
    ],
  },
  database: null,
  explanation: {
    title: 'Edge Security: Bot Challenges and CSRF Tokens',
    summary:
      'Copy a request from your browser, paste it into Postman, and it often fails. Two layers are at work. At the edge, a CDN (content delivery network) checks whether the client is a real browser: its TLS handshake, its reputation, and a cf_clearance cookie earned by passing a challenge. Behind it, the app checks the session cookie and, for anything that changes data, a CSRF (cross-site request forgery) token that only its own pages can read.',
    sections: [
      {
        heading: 'Overview',
        body: 'An edge server is a CDN server close to users that every request passes through first. Besides caching, it can filter traffic: block known-bad addresses, apply firewall rules, rate-limit, and challenge clients that look automated. A challenge runs JavaScript in the browser; if it passes, the edge sets a cf_clearance cookie so the browser isn\'t challenged again for a while. The edge also looks at how the client opens its TLS connection, which differs between Chrome, Postman and Python. Behind the edge, the app has its own checks: a session cookie says who you are, and a CSRF token proves the request came from the app\'s own page, not from another site using your cookies.',
      },
      {
        heading: 'Requirements',
        body: 'What the protection must do:\n- Let real users through with no puzzle most of the time.\n- Slow down or stop scripts that scrape, spam sign-ups or guess passwords.\n- Stop other websites from making changes with a signed-in user\'s cookies.\n- Keep the app\'s server from seeing junk traffic at all.\n- Cost nothing for a small project.',
      },
      {
        heading: 'Capacity estimates',
        body: '- A cf_clearance cookie lasts 30 minutes by default (Cloudflare recommends 15 to 45), so a user passes at most about 2 challenges an hour of browsing.\n- A Turnstile token lasts 300 seconds (5 minutes) and works once: a form left open for 6 minutes needs a fresh token.\n- A login form limited to 5 attempts per 10 seconds per IP address allows at most 30 guesses a minute from one address, instead of thousands.\n- Turnstile on the Free plan allows up to 20 widgets: plenty for login, sign-up and contact forms on several sites.',
      },
      {
        heading: 'Step by step',
        body: '1. The Browser (Chrome) sends a request over HTTPS to the Edge Server.\n2. The TLS Fingerprint Check reads how the client opened the connection and compares it with the User-Agent it claims.\n3. Bot Score & Rules combines that with the IP address\'s reputation, firewall rules and the cf_clearance cookie.\n4. Suspicious traffic gets the Challenge Page; a real browser solves it and receives a cf_clearance cookie.\n5. Traffic that looks human goes to the Origin App.\n6. The Session Check reads the session cookie and finds the user in the Session Store.\n7. For a POST, the CSRF Token Check compares the token header with the one in the session, then the Orders Database is changed.\n8. On sign-up or login forms, the Origin App sends the Turnstile token to Turnstile Siteverify before accepting the form.\n9. A request from Script or Postman is usually stopped at step 2 or 4. A request forged by an Evil Website passes the edge, because it comes from the victim\'s real browser, and is stopped at step 6 or 7.',
      },
      {
        heading: 'Components',
        body: '- Browser (Chrome): a real user on the real site.\n- Script or Postman: a program sending HTTP requests without a browser.\n- Evil Website: another site that makes the victim\'s browser send requests to yours.\n- Edge Server: the CDN server nearest the user; every request passes through it first.\n- TLS Fingerprint Check: identifies the client software from its TLS handshake (the JA3/JA4 idea).\n- Bot Score & Rules: firewall rules, IP reputation and bot signals that decide pass, challenge or block.\n- Challenge Page: a page with JavaScript that a real browser solves, earning a cf_clearance cookie.\n- Turnstile Siteverify: Cloudflare\'s API your server calls to check a Turnstile token from a form.\n- Origin App: your own server behind the edge.\n- Session Check: reads the session cookie and finds the signed-in user.\n- CSRF Token Check: requires a secret token, sent in a header, that only your own pages can read.\n- Session Store: where sessions and their CSRF tokens live, often Redis.\n- Orders Database: the data a forged request would change.',
      },
      {
        heading: 'Key decisions',
        body: '- Edge protection or not: put your domain behind a CDN with bot checks when you face scraping, credential stuffing or spam sign-ups.\n- Challenge everyone, or only risky paths: challenge logins and sign-ups, not every page view.\n- Turnstile on forms that bots love: sign-up, login, password reset, contact.\n- CSRF tokens whenever cookies authenticate requests that change data; SameSite=Lax cookies as a second line.\n- APIs called by other servers use API keys or OAuth tokens in a header, not cookies, so they don\'t need CSRF tokens and shouldn\'t face browser challenges.',
      },
      {
        heading: 'Scaling and failure',
        body: '- Bots adapt: they rotate IP addresses and imitate browsers, so edge checks combine many signals rather than trusting any one.\n- False positives: real users on VPNs or shared mobile IP addresses can get challenged; keep challenges for risky actions.\n- If the edge is bypassed (someone finds the origin\'s address), every edge check disappears: allow only the CDN\'s addresses to reach the origin.\n- An XSS (cross-site scripting) hole lets an attacker\'s script read the CSRF token from your own page, which defeats CSRF protection entirely.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- Why does a copied curl fail in Postman but work in the browser?\n- What is CSRF, and how does a CSRF token stop it? Why doesn\'t CORS?\n- Does SameSite=Lax replace CSRF tokens?\n- How would you design bot detection for a sign-up form?\n- An API used by mobile apps and partners: does it need CSRF tokens?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'CSRF tokens in an Express app (synchronizer token)',
        language: 'javascript',
        source: `import crypto from 'node:crypto'

// One random token per session, created when the session starts.
export function issueCsrfToken(req) {
  req.session.csrf ??= crypto.randomBytes(32).toString('base64url')
  return req.session.csrf // put it in the page or return it from GET /api/csrf
}

// Every request that changes data must send it back in a header.
export function requireCsrf(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next() // reads never change data
  const sent = Buffer.from(req.get('X-CSRF-Token') ?? '')
  const expected = Buffer.from(req.session.csrf ?? '')
  // timingSafeEqual: comparing byte by byte in constant time leaks nothing about the token
  if (expected.length === 0 || sent.length !== expected.length || !crypto.timingSafeEqual(sent, expected)) {
    return res.status(403).json({ error: 'CSRF token missing or wrong' })
  }
  next()
}`,
        versions: [
          {
            language: 'java',
            source: `// Spring Security checks CSRF tokens by default for POST, PUT, PATCH and DELETE.
// For a JavaScript front end, keep the token in a cookie the page can read and send back
// as the X-XSRF-TOKEN header (the "double-submit" pattern).
@Bean
SecurityFilterChain web(HttpSecurity http) throws Exception {
    return http
        .csrf(csrf -> csrf
            .csrfTokenRepository(CookieCsrfTokenRepository.withHttpOnlyFalse())
            .csrfTokenRequestHandler(new CsrfTokenRequestAttributeHandler()))
        .authorizeHttpRequests(a -> a.anyRequest().authenticated())
        .formLogin(Customizer.withDefaults())
        .build();
}`,
          },
        ],
      },
      {
        title: 'Check a Turnstile token on your server',
        language: 'javascript',
        source: `// The form sends the token Turnstile put in the hidden field "cf-turnstile-response".
export async function verifyTurnstile(token, ip) {
  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      secret: process.env.TURNSTILE_SECRET, // never in the browser
      response: token,
      remoteip: ip, // optional: the visitor's address
    }),
  })
  const result = await res.json()
  // Tokens last 300 seconds and work once: a reused one fails with "timeout-or-duplicate".
  return result.success === true && result.hostname === 'shop.example'
}

app.post('/signup', async (req, res) => {
  if (!(await verifyTurnstile(req.body['cf-turnstile-response'], req.ip))) {
    return res.status(400).json({ error: 'Please complete the check again' })
  }
  // … create the account
})`,
        versions: [
          {
            language: 'java',
            source: `public record SiteverifyResult(boolean success, String hostname,
        @JsonProperty("error-codes") List<String> errorCodes) {}

public boolean verifyTurnstile(String token, String ip) {
    SiteverifyResult r = RestClient.create()
        .post()
        .uri("https://challenges.cloudflare.com/turnstile/v0/siteverify")
        .contentType(MediaType.APPLICATION_JSON)
        .body(Map.of("secret", turnstileSecret, "response", token, "remoteip", ip))
        .retrieve()
        .body(SiteverifyResult.class);
    // Tokens last 300 seconds and work once; check the hostname too.
    return r != null && r.success() && "shop.example".equals(r.hostname());
}`,
          },
        ],
      },
      {
        title: 'What each layer sees when a copied curl is replayed (bash)',
        language: 'bash',
        source: `# In Chrome: DevTools → Network → right-click a request → Copy → Copy as cURL.
# It carries the cookies (cf_clearance, session) and headers (User-Agent, X-CSRF-Token).
curl 'https://shop.example/api/orders' -X POST \\
  -H 'User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0' \\
  -H 'X-CSRF-Token: b71e02…' \\
  -H 'Cookie: cf_clearance=…; session=s_9f2c…' \\
  --data '{"productId": 7, "quantity": 1}' -i

# Behind a bot check, the answer is usually the challenge, not your API:
#   HTTP/2 403
#   cf-mitigated: challenge
#   <title>Just a moment...</title>
# The headers match Chrome, but curl's TLS handshake doesn't, and the clearance
# was earned by a different client. The session cookie never reaches the app.`,
      },
    ],
    related: ['CDN', 'Authentication', 'Rate Limiter', 'API Gateway', 'Load Balancer'],
  },
  simulator,
}
