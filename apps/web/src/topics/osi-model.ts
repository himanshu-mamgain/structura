import type { Trace } from '@structura/shared'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// Written for Structura. Header sizes are the protocols' own: IPv4 20 bytes and TCP 20 bytes
// without options (RFC 791, RFC 9293), UDP 8 (RFC 768), Ethernet 14 + 4-byte check (IEEE 802.3),
// a TLS 1.3 record adds 5 + 1 + 16 bytes with AES-GCM (RFC 8446), RTP 12 (RFC 3550) and an
// SRTP tag 10 (RFC 3711). TCP + TLS 1.3 needs 2 round trips before the request; QUIC needs 1
// (RFC 9000/9001). The QUIC overhead is a typical one (8-byte connection ID), not a fixed size.

type Mode = 'https' | 'http3' | 'http' | 'call'

const MODES: Record<string, Mode> = {
  'HTTPS page: HTTP over TLS 1.3 over TCP': 'https',
  'HTTP/3 page: HTTP over QUIC over UDP': 'http3',
  'Plain http:// page (no TLS)': 'http',
  'Video call audio: RTP over UDP': 'call',
}
const DISTANCES: Record<string, number> = {
  'Server in the same city (round trip 10 ms)': 10,
  'Server in another country (round trip 150 ms)': 150,
}
const VISITS = ['First visit (nothing cached)', 'Repeat visit (DNS cached, connection still open)']
const LOSSES = ['No packet lost', 'One packet lost on the way']

/** A nearby resolver that already has the name cached: an example value. */
const DNS_MS = 20
const ETHERNET = 14 + 4 // header + frame check sequence
const IPV4 = 20
const TCP = 20
const UDP = 8
const TLS13 = 5 + 1 + 16 // record header + inner content type + AES-GCM tag
const QUIC = 1 + 8 + 2 + 4 + 16 // short header (flags, 8-byte connection ID, packet number) + STREAM frame header + tag
const RTP = 12
const SRTP_TAG = 10
const OPUS_20MS = (32_000 * 0.02) / 8 // 32 kb/s for 20 ms = 80 bytes

const REQUEST = 'GET /products?id=42 HTTP/1.1\r\nHost: www.example.com\r\nUser-Agent: Mozilla/5.0\r\nAccept: text/html\r\n\r\n'

export function layerBytes(mode: Mode) {
  const payload = mode === 'call' ? OPUS_20MS : REQUEST.length
  const security = mode === 'https' ? TLS13 : mode === 'call' ? RTP + SRTP_TAG : mode === 'http3' ? QUIC : 0
  const transport = mode === 'https' || mode === 'http' ? TCP : UDP
  const frame = payload + security + transport + IPV4 + ETHERNET
  return { payload, security, transport, ip: IPV4, link: ETHERNET, frame }
}

export function timing(mode: Mode, rtt: number, first: boolean, lost: boolean) {
  const dns = first ? DNS_MS : 0
  if (mode === 'call') return { dns: 0, connect: 0, tls: 0, request: rtt / 2, loss: 0, total: rtt / 2 }
  const connect = first ? rtt : 0 // TCP's SYN / SYN-ACK, or QUIC's first flight
  const tls = first && mode === 'https' ? rtt : 0 // QUIC does TLS inside its first round trip
  const request = rtt
  const loss = lost ? rtt : 0 // about one more round trip to notice and resend
  return { dns, connect, tls, request, loss, total: dns + connect + tls + request + loss }
}

const L7 = '7 Application: HTTP, DNS'
const L6 = '6 Presentation: TLS, encoding'
const L5 = '5 Session: who is talking'
const L4 = '4 Transport: TCP or UDP'
const L3 = '3 Network: IP addresses'
const L2 = '2 Data Link: Ethernet, Wi-Fi'
const L1 = '1 Physical: cable, radio, light'

const simulator: Simulator = {
  fields: [
    { id: 'mode', label: 'What the browser does', options: Object.keys(MODES) },
    { id: 'distance', label: 'How far the server is', options: Object.keys(DISTANCES) },
    { id: 'visit', label: 'Visit', options: VISITS },
    { id: 'loss', label: 'Network', options: LOSSES },
  ],
  defaults: {
    mode: 'HTTPS page: HTTP over TLS 1.3 over TCP',
    distance: 'Server in another country (round trip 150 ms)',
    visit: VISITS[0],
    loss: LOSSES[0],
  },
  run(values): Trace {
    const mode = MODES[values.mode] ?? 'https'
    const rtt = DISTANCES[values.distance] ?? 150
    const first = values.visit !== VISITS[1]
    const lost = values.loss === LOSSES[1]
    const b = layerBytes(mode)
    const t = timing(mode, rtt, first, lost)
    const call = mode === 'call'
    const port = mode === 'http' ? 80 : call ? 49_170 : 443
    const steps: Trace['steps'] = []

    steps.push({
      text: call
        ? 'You are on a video call. Every 20 ms, the app turns 20 ms of your voice into a small audio packet. The call was set up earlier, so no lookup or handshake happens now.'
        : `You type https://www.example.com/products?id=42 and press Enter. The browser splits the URL: the scheme (${mode === 'http' ? 'http, so port 80' : 'https, so port 443'}), the host www.example.com and the path /products?id=42.`,
      nodes: ['Browser'],
      data: call
        ? `audio: Opus codec, 32 kb/s\n32,000 bits/s × 0.02 s = 640 bits = ${OPUS_20MS} bytes per packet`
        : `scheme: ${mode === 'http' ? 'http' : 'https'}\nhost:   www.example.com\nport:   ${port}\npath:   /products?id=42`,
    })

    if (!call) {
      steps.push({
        text: first
          ? `The browser needs the server's IP address. It asks a DNS resolver (layer 7, sent over UDP port 53). Here the resolver has the answer cached and replies in ${DNS_MS} ms.`
          : 'The browser already has the IP address in its DNS cache (until the record\'s TTL, time to live, runs out), so it skips the lookup.',
        nodes: first ? ['Browser', 'DNS Resolver'] : ['Browser'],
        data: first ? `query:  www.example.com  A ?\nanswer: www.example.com  A  93.184.215.14  TTL 300\ntime:   ${DNS_MS} ms` : 'DNS cache hit: www.example.com → 93.184.215.14 (0 ms)',
      })
    }

    steps.push({
      text: call
        ? `Layer 7: the app wraps the audio in RTP (Real-time Transport Protocol), which adds a sequence number and a timestamp so the other side can play packets in order.`
        : `Layer 7: the browser writes the HTTP request. Here it is as HTTP/1.1 text, ${b.payload} bytes; HTTP/2 and HTTP/3 send the same fields in a compressed binary form.`,
      nodes: [L7],
      data: call ? `RTP header: version 2, payload type 111 (Opus), sequence 4021, timestamp 960…\n${RTP} bytes + ${OPUS_20MS} bytes of audio` : REQUEST.replace(/\r\n/g, '\\r\\n\n').trim(),
    })

    steps.push({
      text:
        mode === 'http'
          ? 'Layer 6: nothing is encrypted. Anyone on the path (the café Wi-Fi, the internet provider) can read and change this request. This is why browsers mark http:// pages "Not secure".'
          : mode === 'call'
            ? `Layer 6: SRTP (Secure RTP) encrypts the audio and adds a ${SRTP_TAG}-byte tag that proves nobody changed it.`
            : mode === 'http3'
              ? `Layer 6: TLS 1.3 encrypts it, but inside QUIC: QUIC packets carry the encryption themselves. Header, connection ID and tag add about ${QUIC} bytes.`
              : `Layer 6: TLS 1.3 encrypts the request. A TLS record adds ${TLS13} bytes: a 5-byte header, 1 byte for the content type and a 16-byte tag that proves nobody changed it.`,
      nodes: [L6],
      data:
        mode === 'http'
          ? `encryption: none\noverhead: 0 bytes`
          : `${b.payload} bytes in → ${b.payload + b.security} bytes out (+${b.security})`,
    })

    steps.push({
      text: call
        ? 'Layer 5: the call session (who is in the call, which streams) was agreed when the call started. In the TCP/IP model there is no separate session layer: the app does this itself.'
        : `Layer 5: the browser keeps the conversation going: one ${mode === 'http3' ? 'QUIC' : 'TCP'} connection can carry many requests, and a TLS session can be resumed later. TCP/IP has no separate session layer; the app and TLS do this.`,
      nodes: [L5],
      data: call ? 'session: call #7731, 3 people, audio + video' : `connection: ${first ? 'new' : 'reused (keep-alive)'}`,
    })

    const handshake =
      mode === 'https' || mode === 'http'
        ? first
          ? `First the TCP handshake: SYN, SYN-ACK, ACK. That costs one round trip (${rtt} ms).${mode === 'https' ? ` Then the TLS 1.3 handshake costs another (${rtt} ms).` : ''}`
          : 'The connection is still open, so there is no handshake.'
        : mode === 'http3'
          ? first
            ? `QUIC runs over UDP and does its own handshake and TLS together: one round trip (${rtt} ms) instead of TCP + TLS's two.`
            : 'The QUIC connection is still open, so there is no handshake.'
          : 'UDP has no handshake and no resending: each packet is sent once and on its own.'
    steps.push({
      text: `Layer 4: ${mode === 'https' || mode === 'http' ? 'TCP' : 'UDP'} adds port numbers (from a random port on your laptop to port ${port}). ${handshake}`,
      nodes: [L4],
      data:
        mode === 'https' || mode === 'http'
          ? `TCP header: ${TCP} bytes (ports, sequence number, ACK number, flags, window)\nsrc port 52144 → dst port ${port}\n${first ? `handshake: SYN → SYN-ACK → ACK  (${rtt} ms)` : 'handshake: none (reused)'}${mode === 'https' && first ? `\nTLS 1.3: ClientHello → ServerHello…Finished  (${rtt} ms)` : ''}`
          : `UDP header: ${UDP} bytes (ports, length, checksum)\nsrc port 52144 → dst port ${port}${mode === 'http3' && first ? `\nQUIC handshake + TLS together: ${rtt} ms` : ''}`,
    })

    steps.push({
      text: `Layer 3: IP adds the source and destination addresses. Routers only read this header to pass the packet on, hop by hop, towards ${call ? 'the other side' : '93.184.215.14'}.`,
      nodes: [L3],
      data: `IPv4 header: ${IPV4} bytes\nsrc 192.168.1.23 → dst ${call ? '203.0.113.40' : '93.184.215.14'}\nTTL 64 (each router takes 1 off, so a lost packet can't loop forever)\nprotocol: ${mode === 'https' || mode === 'http' ? '6 (TCP)' : '17 (UDP)'}`,
    })

    steps.push({
      text: `Layers 2 and 1: the laptop puts the packet in a frame addressed to the home router's MAC address (the network card's own hardware address), then sends it as Wi-Fi radio waves. The whole frame is ${b.frame} bytes; the useful part is ${b.payload}.`,
      nodes: [L2, L1],
      data: [
        `${call ? 'audio' : 'HTTP request'}        ${b.payload} bytes`,
        mode === 'http' ? '' : `${mode === 'call' ? 'RTP + SRTP tag' : mode === 'http3' ? 'QUIC + TLS' : 'TLS record'}   +${b.security}`,
        `${mode === 'https' || mode === 'http' ? 'TCP' : 'UDP'} header        +${b.transport}`,
        `IPv4 header        +${b.ip}`,
        `Ethernet/Wi-Fi     +${b.link} (header 14 + check 4)`,
        `frame total        ${b.frame} bytes, ${Math.round(((b.frame - b.payload) / b.frame) * 100)}% overhead`,
      ].filter(Boolean).join('\n'),
    })

    steps.push({
      text: 'The Home Router takes the frame apart, reads the IP header, swaps your private address for its public one (NAT, network address translation) and sends the packet into the Internet. Each router on the way repeats layers 1 to 3 only.',
      nodes: ['Home Router', 'Internet'],
      data: 'src 192.168.1.23:52144 → (NAT) → 49.36.12.7:61022\nhops: home router → provider → … → server\'s network',
    })

    if (lost) {
      steps.push({
        text:
          mode === 'call'
            ? 'One audio packet is lost. UDP does not resend it, and resending would arrive too late anyway. The receiver hides the 20 ms gap (packet loss concealment) and the call carries on.'
            : mode === 'http3'
              ? `One packet is lost. QUIC notices from the gap in packet numbers and resends it: about one more round trip (${rtt} ms). Only that one stream waits; other files on the same connection keep flowing.`
              : `One packet is lost. TCP notices (duplicate ACKs, or a timer) and resends it: about one more round trip (${rtt} ms). Everything after it waits, even data that already arrived: that is head-of-line blocking.`,
        nodes: mode === 'call' ? ['Internet'] : [L4, 'Internet'],
        data: mode === 'call' ? 'sequence 4020 ✓, 4021 ✗ (lost), 4022 ✓ → 20 ms of sound guessed' : `packet 7 lost → resent → +${rtt} ms`,
      })
    }

    if (call) {
      steps.push({
        text: `The packet reaches the other person in about half a round trip (${rtt / 2} ms). Their stack unwraps it from layer 1 back up to 7 and plays the sound.`,
        nodes: ['Internet', 'Web Server'],
        data: `one-way delay ≈ ${rtt} ms ÷ 2 = ${rtt / 2} ms (+ jitter buffer)`,
      })
    } else {
      steps.push({
        text: `The Load Balancer receives it. ${mode === 'http' ? 'As a layer 7 balancer it reads the HTTP request' : 'As a layer 7 balancer it ends TLS (decrypts) and reads the HTTP request'}, picks a healthy server by the path, and passes it on. A layer 4 balancer would only see IP addresses and ports.`,
        nodes: ['Load Balancer', 'Web Server'],
        data: `layer 4 sees: ${mode === 'https' || mode === 'http' ? 'TCP' : 'UDP'} 49.36.12.7:61022 → 93.184.215.14:${port}\nlayer 7 sees: GET /products?id=42, Host: www.example.com → pool "products"`,
      })
      steps.push({
        text: `The Web Server answers 200 OK, and the bytes go back down its stack and up yours. Time to the first byte of the page: about ${t.total} ms.`,
        nodes: ['Web Server', 'Browser'],
        data: [
          `DNS lookup        ${t.dns} ms`,
          `${mode === 'http3' ? 'QUIC handshake ' : 'TCP handshake  '}   ${t.connect} ms`,
          mode === 'https' ? `TLS handshake     ${t.tls} ms` : '',
          `request + reply   ${t.request} ms`,
          lost ? `resend lost packet ${t.loss} ms` : '',
          `total             ${t.total} ms (+ server time)`,
        ].filter(Boolean).join('\n'),
      })
    }

    return {
      input: `${values.mode} · ${values.distance} · ${call ? 'call in progress' : values.visit} · ${values.loss} → ${b.frame}-byte frame, ${t.total} ms`,
      steps,
    }
  },
}

export const osiModel: StaticTopic = {
  kind: 'static',
  difficulty: 'Beginner',
  id: 'osi-model',
  title: 'OSI Model and TCP/IP: One Request Through the Layers',
  blurb: 'The seven layers, what each one adds to a packet, TCP vs UDP, and what really happens when you type a URL',
  guides: ['what-is-osi-model', 'how-does-the-domain-name-system-dns-lookup-work', 'how-does-https-work', 'http1-http2-http3', 'top-4-most-popular-use-cases-for-udp'],
  takeaways: [
    'The OSI model splits networking into seven layers; each one adds its own header and only talks to the layer above and below.',
    'The internet really runs on the four-layer TCP/IP model; OSI layers 5 to 7 are one application layer there, so layer numbers are mostly a shared language.',
    'TCP gives you a reliable, ordered byte stream at the cost of a handshake and waiting on lost packets; UDP sends each packet once, with no promises.',
    'A first HTTPS visit costs about four round trips before the first byte: DNS, the TCP handshake, the TLS handshake, then the request itself.',
    'HTTP/3 runs on QUIC over UDP, which joins the transport and TLS handshakes into one round trip and keeps one lost packet from stalling every stream.',
    'A layer 4 device sees addresses and ports; a layer 7 device reads the request, which is why WAFs, API gateways and path-based routing live at layer 7.',
  ],
  architecture: {
    replace: false,
    direction: 'down',
    groups: [
      { id: 'stack', label: 'Your laptop: the 7 layers' },
      { id: 'server', label: 'Server side' },
    ],
    nodes: [
      { id: 'browser', label: 'Browser', shape: 'ellipse', color: 'blue', group: null },
      { id: 'dns', label: 'DNS Resolver', shape: 'rectangle', color: 'green', group: null },
      { id: 'l7', label: L7, shape: 'rectangle', color: 'violet', group: 'stack' },
      { id: 'l6', label: L6, shape: 'rectangle', color: 'violet', group: 'stack' },
      { id: 'l5', label: L5, shape: 'rectangle', color: 'violet', group: 'stack' },
      { id: 'l4', label: L4, shape: 'rectangle', color: 'yellow', group: 'stack' },
      { id: 'l3', label: L3, shape: 'rectangle', color: 'orange', group: 'stack' },
      { id: 'l2', label: L2, shape: 'rectangle', color: 'red', group: 'stack' },
      { id: 'l1', label: L1, shape: 'rectangle', color: 'red', group: 'stack' },
      { id: 'router', label: 'Home Router', shape: 'diamond', color: 'orange', group: null },
      { id: 'internet', label: 'Internet', shape: 'cloud', color: 'blue', group: null },
      { id: 'lb', label: 'Load Balancer', shape: 'rectangle', color: 'violet', group: 'server' },
      { id: 'web', label: 'Web Server', shape: 'rectangle', color: 'violet', group: 'server' },
    ],
    edges: [
      { from: 'browser', to: 'dns', label: 'name → IP', dashed: true },
      { from: 'browser', to: 'l7', label: 'request', dashed: false },
      { from: 'l7', to: 'l6', label: 'encrypt', dashed: false },
      { from: 'l6', to: 'l5', label: 'session', dashed: false },
      { from: 'l5', to: 'l4', label: 'segments', dashed: false },
      { from: 'l4', to: 'l3', label: 'packets', dashed: false },
      { from: 'l3', to: 'l2', label: 'frames', dashed: false },
      { from: 'l2', to: 'l1', label: 'bits', dashed: false },
      { from: 'l1', to: 'router', label: 'Wi-Fi', dashed: false },
      { from: 'router', to: 'internet', label: 'IP routing', dashed: false },
      { from: 'internet', to: 'lb', label: 'port 443', dashed: false },
      { from: 'lb', to: 'web', label: 'HTTP', dashed: false },
    ],
  },
  database: null,
  explanation: {
    title: 'OSI Model and TCP/IP: One Request Through the Layers',
    summary:
      'The OSI (Open Systems Interconnection) model is a way to split networking into seven layers, from the cable (layer 1) up to the app (layer 7). Each layer does one job and adds its own header to the data: TCP adds ports and sequence numbers, IP adds addresses, Ethernet adds hardware addresses. The internet really uses the simpler four-layer TCP/IP model, but engineers still say "layer 4" and "layer 7", so you need both.',
    sections: [
      {
        heading: 'Overview',
        body: 'Sending a web page is many jobs at once: find the server, make sure no byte is lost, keep it secret, and turn it into radio waves. The OSI model gives each job a layer. A layer only talks to the one above and the one below. On the way out, each layer wraps the data in its own header (encapsulation); on the way in, each layer removes its header and passes the rest up. Routers in the middle only open the packet up to layer 3, because they only need the address.',
      },
      {
        heading: 'Requirements',
        body: 'What the layers have to do together:\n- Find the server from a name (DNS) and route packets to its address (IP).\n- Deliver bytes reliably and in order when the app needs it (TCP), or quickly with no waiting when it doesn\'t (UDP).\n- Keep data secret and unchanged on the way (TLS).\n- Move bits over many kinds of links: Wi-Fi, fibre, mobile.\n- Let one machine run many apps at once (ports).',
      },
      {
        heading: 'Capacity estimates',
        body: '- A small HTTPS request of 99 bytes becomes a 179-byte Wi-Fi/Ethernet frame: TLS adds 22, TCP 20, IP 20 and Ethernet 18, so 45% of the frame is headers.\n- A video call sends a packet every 20 ms: 50 packets a second. Each carries 80 bytes of audio (32 kb/s × 0.02 s ÷ 8) inside a 148-byte frame.\n- A first HTTPS visit to a server 150 ms away: 20 ms DNS + 150 ms TCP + 150 ms TLS + 150 ms request ≈ 470 ms before the first byte. HTTP/3 saves one round trip: 320 ms.\n- The same page from a server 10 ms away: 20 + 10 + 10 + 10 = 50 ms. Distance, not bandwidth, decides this time.',
      },
      {
        heading: 'Step by step',
        body: `1. The Browser reads the URL and asks the DNS Resolver for the server's IP address.\n2. ${L7} writes the HTTP request.\n3. ${L6} encrypts it with TLS.\n4. ${L5} keeps the connection open for more requests.\n5. ${L4} adds ports; TCP first does its handshake, UDP doesn't.\n6. ${L3} adds the source and destination IP addresses.\n7. ${L2} puts the packet in a frame for the next device, and ${L1} sends the bits as radio waves.\n8. The Home Router reads the IP header, swaps in its public address (NAT) and sends it into the Internet.\n9. The Load Balancer reads it (only ports at layer 4, the whole request at layer 7) and passes it to a Web Server, which answers back down the same layers.`,
      },
      {
        heading: 'Components',
        body: `- Browser: turns the URL into requests and the replies into a page.\n- DNS Resolver: turns a site's name into its IP address, usually over UDP port 53.\n- ${L7}: the protocol the app speaks: HTTP, DNS, SMTP for email.\n- ${L6}: how data is encoded and encrypted: TLS, character sets, compression.\n- ${L5}: opening, keeping and resuming a conversation; done by apps and TLS in practice.\n- ${L4}: ports, and either TCP's reliable ordered stream or UDP's single packets.\n- ${L3}: IP addresses and routing between networks.\n- ${L2}: delivery to the next device on the same network, by MAC (media access control) address.\n- ${L1}: the signal itself: voltage on copper, light in fibre, radio for Wi-Fi.\n- Home Router: joins your home network to the internet and translates addresses (NAT).\n- Internet: many routers passing packets on by IP address, hop by hop.\n- Load Balancer: spreads connections (layer 4) or requests (layer 7) across servers.\n- Web Server: runs the app and sends the reply.`,
      },
      {
        heading: 'Key decisions',
        body: '- TCP or UDP: TCP for anything where every byte matters (web pages, payments, files); UDP for live audio, video and games, where late is as bad as lost.\n- HTTP/2 over TCP or HTTP/3 over QUIC: HTTP/3 helps most on mobile and lossy networks; keep HTTP/2 as the fallback because some networks block UDP.\n- Layer 4 or layer 7 load balancing: layer 4 is faster and works for any protocol; layer 7 can route by path, end TLS and add headers.\n- Where to end TLS: at the load balancer (simpler, the balancer can read requests) or at each server (encrypted all the way).',
      },
      {
        heading: 'Scaling and failure',
        body: '- Round trips dominate: a CDN edge 10 ms away turns a 470 ms first visit into about 50 ms, because every handshake is shorter.\n- Reuse connections (keep-alive, HTTP/2) so the handshakes are paid once, not per request.\n- Packet loss hurts TCP twice: the resend costs a round trip, and everything behind it waits (head-of-line blocking).\n- A packet bigger than a link\'s MTU (maximum transmission unit, usually 1,500 bytes on Ethernet) is split or dropped; VPN tunnels add headers and can cause mysterious stalls.\n- Attacks aim at a layer: a SYN flood fills TCP\'s half-open connections (layer 4); an HTTP flood sends real-looking requests (layer 7) and needs a layer 7 defence such as a WAF (web application firewall).',
      },
      {
        heading: 'Interview follow-ups',
        body: '- What happens when you type a URL and press Enter?\n- TCP vs UDP: when would you choose each, and how does TCP detect a lost packet?\n- Why does HTTP/3 run over UDP?\n- Layer 4 vs layer 7 load balancer: what can each see?\n- Where does TLS sit in the OSI model, and why is that question a bit unfair?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'Speak HTTP by hand over a TCP socket (layer 4 below, layer 7 on top)',
        language: 'javascript',
        source: `import net from 'node:net'

// Layer 4: open a TCP connection. The handshake (SYN, SYN-ACK, ACK) happens inside connect().
const socket = net.connect({ host: 'example.com', port: 80 }, () => {
  // Layer 7: HTTP is just text written into the TCP stream.
  socket.write('GET / HTTP/1.1\\r\\nHost: example.com\\r\\nConnection: close\\r\\n\\r\\n')
})

let reply = ''
socket.on('data', (chunk) => (reply += chunk)) // TCP hands us bytes in order, never packets
socket.on('end', () => console.log(reply.split('\\r\\n')[0])) // "HTTP/1.1 200 OK"`,
        versions: [
          {
            language: 'java',
            source: `import java.io.*;
import java.net.Socket;
import java.nio.charset.StandardCharsets;

// Layer 4: new Socket(...) runs the TCP handshake.
try (Socket socket = new Socket("example.com", 80)) {
    OutputStream out = socket.getOutputStream();
    // Layer 7: HTTP is text inside the TCP byte stream.
    out.write("GET / HTTP/1.1\\r\\nHost: example.com\\r\\nConnection: close\\r\\n\\r\\n"
        .getBytes(StandardCharsets.US_ASCII));
    out.flush();
    BufferedReader in = new BufferedReader(
        new InputStreamReader(socket.getInputStream(), StandardCharsets.US_ASCII));
    System.out.println(in.readLine()); // "HTTP/1.1 200 OK"
}`,
          },
        ],
      },
      {
        title: 'UDP: one datagram, no handshake, no resending',
        language: 'javascript',
        source: `import dgram from 'node:dgram'

// The receiver: each message arrives whole, or not at all.
const server = dgram.createSocket('udp4')
server.on('message', (msg, from) => {
  console.log(\`got \${msg.length} bytes from \${from.address}:\${from.port}\`)
  server.close()
})
server.bind(41234)

// The sender: no connection, no ACK. If this packet is lost, nobody resends it.
const client = dgram.createSocket('udp4')
client.send(Buffer.from('frame 4021'), 41234, '127.0.0.1', () => client.close())`,
        versions: [
          {
            language: 'java',
            source: `import java.net.*;
import java.nio.charset.StandardCharsets;

try (DatagramSocket server = new DatagramSocket(41234);
     DatagramSocket client = new DatagramSocket()) {
    byte[] data = "frame 4021".getBytes(StandardCharsets.UTF_8);
    // No handshake: the packet just leaves. No ACK comes back.
    client.send(new DatagramPacket(data, data.length, InetAddress.getLoopbackAddress(), 41234));

    byte[] buf = new byte[1500]; // one Ethernet MTU is plenty for one datagram
    DatagramPacket p = new DatagramPacket(buf, buf.length);
    server.receive(p); // the whole datagram, or nothing
    System.out.println("got " + p.getLength() + " bytes");
}`,
          },
        ],
      },
      {
        title: 'See each layer from the terminal (bash)',
        language: 'bash',
        source: `# Layer 7, DNS: which IP address does the name point to?
dig +short www.example.com

# Where the time goes for one HTTPS request: DNS, TCP, TLS, first byte.
curl -so /dev/null https://www.example.com/ -w \\
  'dns %{time_namelookup}s  tcp %{time_connect}s  tls %{time_appconnect}s  first byte %{time_starttransfer}s\\n'

# Layer 3: the routers on the way (each line is one hop).
traceroute -n www.example.com

# Layer 6: the TLS version and certificate the server offers.
openssl s_client -connect www.example.com:443 -servername www.example.com </dev/null | head -20`,
      },
    ],
    related: ['Load Balancer', 'CDN', 'Edge Security: Bot Challenges and CSRF Tokens', 'Web Attacks and How to Stop Them'],
  },
  simulator,
}
