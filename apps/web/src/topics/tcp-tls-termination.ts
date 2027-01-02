import type { Trace } from '@structura/shared'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// Written for Structura. AWS details checked against the Elastic Load Balancing and ACM
// documentation on 2 January 2027: ALB HTTPS listeners terminate TLS with an ACM or IAM
// certificate, ALBs don't validate target certificates, an NLB TCP listener on 443 passes
// encrypted traffic through unchanged, and non-exportable ACM public certificates are free.

const URLS = ['https://shop.example.com', 'http://shop.example.com'] as const
const MODES = [
  'At the ALB (SSL termination)',
  'At the ALB, then re-encrypt to the server',
  'On the server (NLB passes TLS through)',
] as const
const DISTANCE: Record<string, number> = {
  'Nearby server (round trip 20 ms)': 20,
  'Far server, India to the US (round trip 200 ms)': 200,
}

/** Round trips before the first byte of the page arrives. DNS is assumed cached. */
export function roundTrips(o: { startsWithHttp: boolean; tls13: boolean }) {
  const redirect = o.startsWithHttp ? 2 : 0 // TCP to :80, then GET → 301
  const tcp = 1 // SYN → SYN-ACK; the ACK goes out with the next message
  const tls = o.tls13 ? 1 : 2
  const http = 1 // GET → first byte
  return { redirect, tcp, tls, http, total: redirect + tcp + tls + http }
}

const simulator: Simulator = {
  fields: [
    { id: 'url', label: 'What the user types', options: [...URLS] },
    { id: 'mode', label: 'Where TLS is decrypted', options: [...MODES] },
    { id: 'tls', label: 'TLS version', options: ['TLS 1.3', 'TLS 1.2'] },
    { id: 'distance', label: 'How far away', options: Object.keys(DISTANCE) },
    { id: 'sg', label: "Load balancer's security group allows", options: ['Ports 80 and 443', 'Only port 80'] },
  ],
  defaults: {
    url: 'https://shop.example.com',
    mode: 'At the ALB (SSL termination)',
    tls: 'TLS 1.3',
    distance: 'Far server, India to the US (round trip 200 ms)',
    sg: 'Ports 80 and 443',
  },
  run(v) {
    const startsWithHttp = v.url.startsWith('http://')
    const tls13 = v.tls !== 'TLS 1.2'
    const rtt = DISTANCE[v.distance] ?? 200
    const mode = (MODES as readonly string[]).includes(v.mode) ? v.mode : MODES[0]
    const passthrough = mode === MODES[2]
    const reencrypt = mode === MODES[1]
    const only80 = v.sg === 'Only port 80'
    const r = roundTrips({ startsWithHttp, tls13 })
    const steps: Trace['steps'] = []
    let spent = 0

    steps.push({
      text: 'The Browser asks DNS Lookup for the IP address of shop.example.com. It was looked up a minute ago, so the answer comes from the cache: 0 ms. An IP address finds the machine; a port number (80 for HTTP, 443 for HTTPS) will pick the program on it.',
      nodes: ['Browser', 'DNS Lookup'],
      data: `shop.example.com → 13.200.10.11 (cached)\nscheme ${startsWithHttp ? 'http → port 80' : 'https → port 443'}`,
    })

    if (startsWithHttp) {
      spent += rtt * r.redirect
      steps.push({
        text: `The user typed http://, so the Browser opens a TCP connection to port 80 (1 round trip) and sends GET /. The ALB Listener :80 (redirect) never sends this to a server: it answers "301 Moved Permanently" to the https:// address (1 more round trip). Plain HTTP on port 80 is readable by anyone on the path, which is why port 80 only redirects. That cost 2 × ${rtt} ms = ${rtt * 2} ms before anything useful happened. (With HSTS, a header that tells the browser "always use https here", the next visit skips this.)`,
        nodes: ['Browser', 'Internet', 'Security Group (80, 443)', 'ALB Listener :80 (redirect)'],
        data: `→ TCP SYN to 13.200.10.11:80\n← SYN-ACK\n→ ACK + GET / HTTP/1.1  Host: shop.example.com\n← HTTP/1.1 301 Moved Permanently\n  Location: https://shop.example.com/\ntime so far: ${spent} ms`,
      })
    }

    if (only80) {
      steps.push({
        text: `The Browser sends a TCP SYN to port 443, but the Security Group (80, 443) only allows port 80. A security group doesn't answer "no": it drops the packet silently. The Browser gets no SYN-ACK, sends the SYN again a few times, waiting longer each time, and finally shows ERR_CONNECTION_TIMED_OUT. ${startsWithHttp ? 'Notice the trap: the redirect to https worked, so the site looks half-alive.' : ''} Fix: allow inbound TCP 443 from 0.0.0.0/0 on the load balancer's security group.`,
        nodes: ['Browser', 'Internet', 'Security Group (80, 443)'],
        data: '→ SYN to 13.200.10.11:443\n   (dropped by the security group, no reply)\n→ SYN again …\n→ SYN again …\n✗ ERR_CONNECTION_TIMED_OUT',
      })
      return { input: `${v.url} · only port 80 open → timed out on 443`, steps }
    }

    spent += rtt * r.tcp
    steps.push({
      text: `TCP three-way handshake with port 443. The Browser sends SYN ("let's talk, my first sequence number is 1000"), the ${passthrough ? 'NLB' : 'ALB'} answers SYN-ACK ("got it; mine is 5000"), and the Browser sends ACK. Sequence numbers let each side put the bytes back in order and notice what is lost. This takes 1 round trip: ${rtt} ms. The browser picked a random port of its own (51514) for its side.`,
      nodes: ['Browser', 'Internet', 'Security Group (80, 443)', 'Where Is TLS Ended?'],
      data: `→ SYN      seq=1000          203.0.113.7:51514 → 13.200.10.11:443\n← SYN-ACK  seq=5000 ack=1001\n→ ACK      ack=5001\ntime so far: ${spent} ms`,
    })

    spent += rtt * r.tls
    steps.push({
      text: passthrough
        ? `TLS handshake, but the NLB Listener :443 (TCP passthrough) doesn't take part: it forwards the encrypted bytes unchanged. The EC2 Web Server (httpd) answers with its own Server Certificate and does the decryption itself, so the private key lives on the server. ${tls13 ? 'TLS 1.3 needs 1 round trip' : 'TLS 1.2 needs 2 round trips'}: ${rtt * r.tls} ms.`
        : `TLS handshake with the ALB Listener :443 (HTTPS). The Browser says hello and which site it wants (SNI: the name sent at the start of TLS, so one listener can hold certificates for many sites). The ALB answers with the ACM Certificate for shop.example.com. The browser checks that a trusted authority signed it and that the name matches, then both sides agree on a key. ${tls13 ? 'TLS 1.3 needs 1 round trip' : 'TLS 1.2 needs 2 round trips'}: ${rtt * r.tls} ms.`,
      nodes: passthrough
        ? ['Browser', 'Where Is TLS Ended?', 'NLB Listener :443 (TCP passthrough)', 'EC2 Web Server (httpd)', 'Server Certificate']
        : ['Browser', 'Where Is TLS Ended?', 'ALB Listener :443 (HTTPS)', 'ACM Certificate'],
      data: `→ ClientHello  ${tls13 ? 'TLS 1.3' : 'TLS 1.2'}, SNI=shop.example.com, ALPN=h2\n← ServerHello + certificate\n   subject: shop.example.com\n   issuer:  ${passthrough ? "Let's Encrypt (installed on the server)" : 'Amazon (ACM, key never leaves AWS)'}\n← key agreed, handshake finished\ntime so far: ${spent} ms`,
    })

    spent += rtt * r.http
    steps.push({
      text: passthrough
        ? `The Browser sends the encrypted GET. The NLB still can't read it, so it can't route by path or add headers. It sends every connection to a server by a hash of the addresses and ports. The server decrypts it, and because an NLB keeps the client's IP for instance targets, it sees 203.0.113.7 directly. Traffic is encrypted all the way, and every server must hold and renew a certificate.`
        : reencrypt
          ? 'The ALB decrypts the GET, reads the path, adds X-Forwarded-For (the client\'s IP) and X-Forwarded-Proto: https, then opens a new TLS connection to the EC2 Web Server (httpd) on port 443. The ALB does not check that server\'s certificate, so a self-signed one works. Those connections are kept open and reused, so the extra handshake isn\'t paid per request. It is encrypted in both hops, but decrypted in the middle so the ALB can route.'
          : 'SSL termination: the ALB decrypts the GET here, reads the path, adds X-Forwarded-For (the client\'s IP) and X-Forwarded-Proto: https, and sends plain HTTP to the EC2 Web Server (httpd) on port 80, inside your VPC. Your servers hold no certificate and do no encryption work. The cost is that the last hop is unencrypted, which is usually acceptable inside a VPC but not where rules demand encryption end to end.',
      nodes: passthrough
        ? ['NLB Listener :443 (TCP passthrough)', 'EC2 Web Server (httpd)']
        : ['ALB Listener :443 (HTTPS)', 'EC2 Web Server (httpd)'],
      data: passthrough
        ? `ALB? none. NLB → 10.0.2.15:443 (still encrypted)\nserver decrypts: GET / HTTP/2\nserver sees client IP 203.0.113.7\ntime to first byte: ${spent} ms`
        : `ALB → 10.0.2.15:${reencrypt ? '443 (HTTPS, re-encrypted)' : '80 (plain HTTP)'}\nGET / HTTP/1.1\nHost: shop.example.com\nX-Forwarded-For: 203.0.113.7\nX-Forwarded-Proto: https\ntime to first byte: ${spent} ms`,
    })

    const saved = startsWithHttp ? ` The redirect alone cost ${rtt * 2} ms of it.` : ''
    const tlsNote = tls13 ? '' : ` TLS 1.3 would have saved ${rtt} ms.`
    steps.push({
      text: `The first byte of the page arrives after ${r.total} round trips × ${rtt} ms = ${spent} ms.${saved}${tlsNote} Later requests reuse the same connection and pay only 1 round trip each, which is why keep-alive and HTTP/2 matter.`,
      nodes: ['Browser', passthrough ? 'NLB Listener :443 (TCP passthrough)' : 'ALB Listener :443 (HTTPS)'],
      data: `${startsWithHttp ? `redirect  2 × ${rtt} = ${rtt * 2} ms\n` : ''}TCP       1 × ${rtt} = ${rtt} ms\nTLS       ${r.tls} × ${rtt} = ${rtt * r.tls} ms\nHTTP      1 × ${rtt} = ${rtt} ms\ntotal     ${r.total} round trips = ${spent} ms`,
    })

    return {
      input: `${v.url} · ${passthrough ? 'passthrough' : reencrypt ? 're-encrypt' : 'terminate at ALB'} · ${v.tls} · ${rtt} ms round trip → ${spent} ms`,
      steps,
    }
  },
}

const run = (o: Partial<Record<'url' | 'mode' | 'tls' | 'distance' | 'sg', string>>) => ({ ...simulator.defaults, ...o })

export const tcpTlsTermination: StaticTopic = {
  kind: 'static',
  difficulty: 'Beginner',
  id: 'tcp-tls-termination',
  title: 'TCP, Ports 80 and 443, and SSL Termination',
  blurb: 'How a browser reaches your server: the TCP handshake, what ports 80 and 443 are, how TLS locks the connection, and where the load balancer takes the lock off',
  guides: ['18-common-ports-worth-knowing', 'how-does-https-work', 'https-ssl-handshake-and-data-encryption-explained-to-kids', 'is-https-safe', 'http1-http2-http3'],
  story: {
    title: 'The site that half worked',
    dek: 'A web server on EC2 works on http://, breaks on https://, and the fix teaches every layer between the browser and httpd.',
    chapters: [
      {
        heading: 'It works on port 80',
        body: `Priya ran httpd (the Apache web server) on an EC2 instance. Her security group allowed port 80, and \`http://<public IP>\` showed her page.

Two numbers did that. The **IP address** found her machine. The **port**, 80, picked the program on it: httpd was listening on port 80, and \`sudo ss -tlnp\` showed it. Under the page, **TCP** (Transmission Control Protocol) carried the bytes, reliably and in order.`,
        replay: { label: 'See every layer of one visit', values: run({ distance: 'Nearby server (round trip 20 ms)' }) },
      },
      {
        heading: 'https:// times out',
        body: `She put an Application Load Balancer in front, with a certificate, and made port 80 redirect to https://. Typing \`http://\` now redirected, then spun forever.

The browser was knocking on port **443**, the HTTPS port, and the load balancer's security group still only allowed 80. A security group doesn't say no: it drops the packet, so the browser waits, retries and gives up with ERR_CONNECTION_TIMED_OUT.`,
        replay: { label: 'Follow the redirect', values: run({ url: 'http://shop.example.com', sg: 'Only port 80' }) },
      },
      {
        heading: 'The lock comes off at the ALB',
        body: `With 443 open, the page loaded. The browser and the ALB ran a **TLS** (Transport Layer Security) handshake, the ALB showed its ACM certificate, and the request arrived encrypted.

The ALB decrypted it: that is **SSL termination**. It read the path, added \`X-Forwarded-For\` with the visitor's IP, and sent plain HTTP to httpd on port 80 inside the VPC. Priya's server never needed a certificate.`,
        replay: { label: 'Load the page', values: run({}) },
      },
      {
        heading: 'When the auditor says "encrypt everything"',
        body: `A bank customer asked for encryption all the way to the server. Two ways to do it:
- **Re-encrypt**: the ALB still decrypts to read the request, then opens HTTPS to the server.
- **Passthrough**: a Network Load Balancer with a TCP listener on 443 forwards the encrypted bytes untouched, and the server decrypts them itself. It has no path routing, but the key never leaves the server.`,
        replay: { label: 'Try passthrough', values: run({ mode: 'On the server (NLB passes TLS through)' }) },
      },
    ],
  },
  takeaways: [
    'TCP gives two programs a reliable, ordered connection, opened with a three-way handshake (SYN, SYN-ACK, ACK) that costs one round trip.',
    'An IP address finds the machine and a port picks the program: 80 is plain HTTP, 443 is HTTPS.',
    'TLS encrypts the connection and proves the server\'s identity with a certificate; HTTPS is HTTP inside TLS.',
    'SSL termination means the load balancer decrypts HTTPS, so it can read and route requests and hold the certificates, and sends plain HTTP to servers inside the VPC.',
    'For encryption all the way, re-encrypt from the ALB to the servers, or pass TLS through an NLB TCP listener so the servers decrypt.',
    'A security group that blocks 443 drops packets silently, so the browser times out instead of getting an error.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'lb', label: 'Load balancer' },
      { id: 'vpc', label: 'Your VPC' },
    ],
    nodes: [
      { id: 'browser', label: 'Browser', shape: 'ellipse', color: 'blue', group: null },
      { id: 'dns', label: 'DNS Lookup', shape: 'rectangle', color: 'violet', group: null },
      { id: 'net', label: 'Internet', shape: 'cloud', color: 'blue', group: null },
      { id: 'sg', label: 'Security Group (80, 443)', shape: 'rectangle', color: 'violet', group: null },
      { id: 'mode', label: 'Where Is TLS Ended?', shape: 'diamond', color: 'violet', group: null },
      { id: 'l80', label: 'ALB Listener :80 (redirect)', shape: 'rectangle', color: 'violet', group: 'lb' },
      { id: 'l443', label: 'ALB Listener :443 (HTTPS)', shape: 'rectangle', color: 'violet', group: 'lb' },
      { id: 'acm', label: 'ACM Certificate', shape: 'rectangle', color: 'green', group: 'lb' },
      { id: 'nlb', label: 'NLB Listener :443 (TCP passthrough)', shape: 'rectangle', color: 'violet', group: 'lb' },
      { id: 'server', label: 'EC2 Web Server (httpd)', shape: 'rectangle', color: 'violet', group: 'vpc' },
      { id: 'scert', label: 'Server Certificate', shape: 'rectangle', color: 'green', group: 'vpc' },
    ],
    edges: [
      { from: 'browser', to: 'dns', label: 'name → IP', dashed: false },
      { from: 'browser', to: 'net', label: 'TCP SYN', dashed: false },
      { from: 'net', to: 'sg', label: 'which port?', dashed: false },
      { from: 'sg', to: 'l80', label: 'http:// (80)', dashed: false },
      { from: 'sg', to: 'mode', label: 'https:// (443)', dashed: false },
      { from: 'l80', to: 'browser', label: '301 to https', dashed: true },
      { from: 'mode', to: 'l443', label: 'terminate at ALB', dashed: false },
      { from: 'mode', to: 'nlb', label: 'pass through', dashed: false },
      { from: 'acm', to: 'l443', label: 'certificate', dashed: true },
      { from: 'l443', to: 'server', label: 'HTTP :80 or re-encrypt', dashed: false },
      { from: 'nlb', to: 'server', label: 'still encrypted :443', dashed: false },
      { from: 'scert', to: 'server', label: 'decrypts here', dashed: true },
    ],
  },
  database: null,
  explanation: {
    title: 'TCP, Ports and SSL Termination',
    summary:
      'TCP (Transmission Control Protocol) gives two programs a reliable connection, opened with a three-way handshake. A port picks the program on a machine: 80 for plain HTTP, 443 for HTTPS. TLS (Transport Layer Security, once called SSL) encrypts the connection and proves who the server is with a certificate. SSL termination is where TLS is decrypted: usually the load balancer, which then sends plain HTTP to your servers.',
    related: ['OSI model', 'Application Load Balancer', 'AWS Load Balancer Types', 'AWS VPC networking', 'Load balancing', 'CDN'],
    get trace() {
      return defaultTrace(simulator)
    },
    sections: [
      {
        heading: 'Overview',
        body: 'Every visit to a website starts the same way. DNS turns the name into an IP address. TCP opens a connection to a port on that machine. TLS locks the connection. Then HTTP asks for the page.\n\nIn AWS, the lock is usually taken off at the load balancer: the ALB holds the certificate, decrypts the request, reads it and sends plain HTTP to the servers inside your VPC. That is SSL termination.\n\nThe simulator follows one visit. Choose http:// or https://, where TLS is decrypted, the TLS version, the distance and the security group. It counts the round trips to the first byte, and shows what breaks when port 443 is closed.',
      },
      {
        heading: 'Requirements',
        body: 'What it must do:\n- Reach the right program on the right machine: IP address plus port.\n- Deliver every byte, in order, over a network that loses and reorders packets.\n- Keep the data secret and prove the server is really shop.example.com.\n- Let the load balancer route by path and host, which needs it to read the request.\n\nHow well it must do it:\n- Few round trips before the first byte, because each costs 20 to 200 ms.\n- Certificates that renew without anyone copying files onto servers.',
      },
      {
        heading: 'Capacity estimates',
        body: 'Time to the first byte, counted in round trips (DNS cached):\n- https:// with TLS 1.3: TCP 1 + TLS 1 + HTTP 1 = 3 round trips. At 200 ms (India to the US), that is 600 ms; at 20 ms, 60 ms.\n- With TLS 1.2: 4 round trips, 800 ms at 200 ms.\n- Typing http:// first adds a TCP connection to port 80 and a 301 redirect: 2 more, so 1 second at 200 ms with TLS 1.3.\n\nPorts: a port is a 16-bit number, so there are 65,536 of them (0 to 65,535). Ports under 1,024 are reserved for well-known services (22 SSH, 80 HTTP, 443 HTTPS), and a browser picks a random high port for its own side.',
      },
      {
        heading: 'Step by step',
        body: '1. The Browser asks DNS Lookup for the IP address of the site.\n2. If the user typed http://, the Browser connects to port 80, and the ALB Listener :80 (redirect) answers 301 to the https:// address.\n3. The Browser sends a TCP SYN through the Internet to port 443; the Security Group (80, 443) must allow it, or the packet is dropped.\n4. TCP three-way handshake: SYN, SYN-ACK, ACK.\n5. Where Is TLS Ended? With termination, the ALB Listener :443 (HTTPS) runs the TLS handshake with the ACM Certificate. With passthrough, the NLB Listener :443 (TCP passthrough) forwards the bytes and the EC2 Web Server (httpd) uses its Server Certificate.\n6. The request reaches the EC2 Web Server (httpd): as plain HTTP on port 80 after termination, or still encrypted with re-encryption or passthrough.',
      },
      {
        heading: 'Components',
        body: '- Browser: the client. Opens TCP connections, runs TLS and checks certificates.\n- DNS Lookup: turns shop.example.com into an IP address.\n- Internet: the networks between the browser and AWS, where packets can be lost, delayed or read.\n- Security Group (80, 443): a stateful firewall on the load balancer; allowed ports get in, others are dropped silently.\n- Where Is TLS Ended?: the design choice of where decryption happens: the load balancer, or the server.\n- ALB Listener :80 (redirect): answers plain HTTP with a 301 redirect to https://, so nothing is served unencrypted.\n- ALB Listener :443 (HTTPS): terminates TLS, reads the request, routes it, and adds X-Forwarded-For and X-Forwarded-Proto.\n- ACM Certificate: the site\'s certificate from AWS Certificate Manager (ACM): free, renewed for you, and its private key never leaves AWS.\n- NLB Listener :443 (TCP passthrough): a Network Load Balancer TCP listener that forwards encrypted bytes unchanged.\n- EC2 Web Server (httpd): the Apache web server that builds the page.\n- Server Certificate: a certificate installed on the server itself, needed for passthrough or re-encryption.',
      },
      {
        heading: 'Key decisions',
        body: '- Terminate at the load balancer (the usual choice): certificates in one place, free ACM renewals, less CPU on the servers, and the ALB can route by path and host. The hop to the servers is plain HTTP, inside the VPC.\n- Re-encrypt: the ALB decrypts, routes, then uses HTTPS to the targets. Encrypted on the wire everywhere. The ALB doesn\'t validate target certificates, so self-signed ones work.\n- Passthrough: an NLB TCP listener on 443. End-to-end encryption and the key stays on your servers, but no path routing, no X-Forwarded-For and a certificate on every server.\n- Port 80: keep it open only to redirect to 443, and send an HSTS header so browsers skip it next time.\n- TLS 1.3: one round trip instead of two, and only strong ciphers.',
      },
      {
        heading: 'Scaling and failure',
        body: '- The TLS handshake is the expensive part: asymmetric crypto on every new connection. Terminating at the load balancer takes this off your servers, and keep-alive lets many requests share one handshake.\n- A closed port 443 doesn\'t fail with an error. The security group drops the SYN, so the browser retries and times out. Check the security group first when a site "hangs".\n- An expired certificate breaks every visitor at once. ACM renews its own certificates; certificates you install on servers need your own renewal job, such as certbot for Let\'s Encrypt.\n- With termination, the server sees the load balancer\'s IP, not the visitor\'s: read X-Forwarded-For, and trust it only from the load balancer.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- Walk through what happens when you type https://shop.example.com: DNS, TCP handshake to 443, TLS handshake and certificate check, then HTTP.\n- Why does TCP need three messages and not two? Each side must send its starting sequence number and hear it acknowledged.\n- TCP vs UDP: when would you pick UDP?\n- Where would you terminate TLS, and what does the hop after it look like?\n- How does the server learn the visitor\'s IP after termination?\n- The site works on http:// but hangs on https://. What do you check?',
      },
    ],
    code: [
      {
        title: 'Count the round trips to the first byte',
        language: 'javascript',
        source: `// Each step waits for an answer from the other side: one round trip.
function timeToFirstByte(rttMs, { startsWithHttp = false, tls13 = true } = {}) {
  const redirect = startsWithHttp ? 2 : 0 // connect to :80, then GET → 301
  const trips = redirect + 1 /* TCP */ + (tls13 ? 1 : 2) /* TLS */ + 1 /* HTTP */
  return { trips, ms: trips * rttMs }
}

console.log(timeToFirstByte(200))                           // { trips: 3, ms: 600 }
console.log(timeToFirstByte(200, { tls13: false }))         // { trips: 4, ms: 800 }
console.log(timeToFirstByte(200, { startsWithHttp: true })) // { trips: 5, ms: 1000 }`,
        versions: [
          {
            language: 'java',
            source: `public class FirstByte {
  // Each step waits for an answer from the other side: one round trip.
  static int trips(boolean startsWithHttp, boolean tls13) {
    int redirect = startsWithHttp ? 2 : 0; // connect to :80, then GET -> 301
    return redirect + 1 /* TCP */ + (tls13 ? 1 : 2) /* TLS */ + 1 /* HTTP */;
  }

  public static void main(String[] args) {
    int rtt = 200;
    System.out.println(trips(false, true) * rtt);  // 600
    System.out.println(trips(false, false) * rtt); // 800
    System.out.println(trips(true, true) * rtt);   // 1000
  }
}`,
          },
        ],
      },
      {
        title: 'A tiny TLS-terminating proxy',
        language: 'javascript',
        source: `// What an ALB does at its simplest: accept TLS on 443, decrypt,
// and pipe plain bytes to the app on port 80.
const tls = require('node:tls')
const net = require('node:net')
const fs = require('node:fs')

const server = tls.createServer(
  { key: fs.readFileSync('key.pem'), cert: fs.readFileSync('cert.pem') },
  (secure) => {
    // \`secure\` gives decrypted bytes; the app never sees TLS.
    const plain = net.connect(80, '127.0.0.1')
    secure.pipe(plain).pipe(secure)
    plain.on('error', () => secure.destroy())
  },
)
server.listen(443) // ports under 1024 need root (or setcap) on Linux`,
        versions: [
          {
            language: 'java',
            source: `import javax.net.ssl.*;
import java.io.*;
import java.net.Socket;

// Run with: java -Djavax.net.ssl.keyStore=site.p12 -Djavax.net.ssl.keyStorePassword=... Proxy
public class Proxy {
  public static void main(String[] args) throws IOException {
    SSLServerSocket tlsPort = (SSLServerSocket) SSLServerSocketFactory.getDefault().createServerSocket(443);
    while (true) {
      Socket secure = tlsPort.accept();         // TLS handshake happens on first read
      Socket plain = new Socket("127.0.0.1", 80); // the app, plain HTTP
      pump(secure.getInputStream(), plain.getOutputStream());
      pump(plain.getInputStream(), secure.getOutputStream());
    }
  }

  // Copy bytes one way on its own thread; decrypted already, so the app never sees TLS.
  static void pump(InputStream in, OutputStream out) {
    new Thread(() -> {
      try (in; out) { in.transferTo(out); } catch (IOException ignored) {}
    }).start();
  }
}`,
          },
        ],
      },
      {
        title: 'See each layer with curl, openssl and ss',
        language: 'bash',
        source: `# Which programs listen on which TCP ports (run on the server)
sudo ss -tlnp
# LISTEN 0 511 *:80  *:*  users:(("httpd",pid=2211,fd=4))

# Plain HTTP: only "Connected to … port 80", then the request
curl -v http://<public-ip>/

# HTTPS: TCP connect to 443, then the TLS lines and the certificate
curl -v https://example.com/ 2>&1 | grep -E 'Connected|SSL connection|subject|issuer'

# The certificate the server shows for a name (SNI), and when it expires
openssl s_client -connect example.com:443 -servername example.com </dev/null 2>/dev/null \\
  | openssl x509 -noout -subject -issuer -enddate`,
      },
      {
        title: 'ALB listeners: 80 redirects, 443 terminates',
        language: 'bash',
        source: `# Port 80: answer every request with a redirect to HTTPS
aws elbv2 create-listener --load-balancer-arn "$ALB_ARN" --protocol HTTP --port 80 \\
  --default-actions 'Type=redirect,RedirectConfig={Protocol=HTTPS,Port=443,StatusCode=HTTP_301}'

# Port 443: terminate TLS with an ACM certificate, forward plain HTTP to the targets
aws elbv2 create-listener --load-balancer-arn "$ALB_ARN" --protocol HTTPS --port 443 \\
  --certificates CertificateArn="$CERT_ARN" \\
  --ssl-policy ELBSecurityPolicy-TLS13-1-2-2021-06 \\
  --default-actions Type=forward,TargetGroupArn="$TG_ARN"`,
      },
    ],
  },
}
