import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'Seven layers, seven jobs',
      text: 'Sending a page is many jobs: find the server, lose no bytes, keep it secret, turn it into radio waves. The OSI model gives each job a layer. A layer only talks to the one above and the one below.',
      focus: ['7 Application: HTTP, DNS', '1 Physical: cable, radio, light'],
      remember: 'All People Seem To Need Data Processing: layers 7 to 1.',
    },
    {
      title: 'The internet uses TCP/IP',
      text: 'Real protocols follow the four-layer TCP/IP model: link, internet, transport, application. OSI layers 5, 6 and 7 are all "application" there. People still say "layer 4" for TCP and "layer 7" for HTTP.',
      focus: ['7 Application: HTTP, DNS', '6 Presentation: TLS, encoding', '5 Session: who is talking'],
    },
    {
      title: 'First, find the address',
      text: 'The browser turns the name into an IP address with DNS. It checks its cache first, then asks a resolver over UDP port 53. The answer has a TTL: how long it may be cached.',
      focus: ['Browser', 'DNS Resolver'],
      example: 'www.example.com  A  93.184.215.14  TTL 300',
    },
    {
      title: 'Each layer adds a header',
      text: 'Going down, each layer wraps the data in its own header. This is encapsulation. A 99-byte HTTP request leaves your laptop as a 179-byte frame.',
      focus: ['4 Transport: TCP or UDP', '3 Network: IP addresses', '2 Data Link: Ethernet, Wi-Fi'],
      example: 'HTTP 99 + TLS 22 + TCP 20 + IP 20 + Ethernet 18 = 179 bytes',
    },
    {
      title: 'TCP: reliable, but it waits',
      text: 'TCP starts with a handshake: SYN, SYN-ACK, ACK. That costs one round trip. Then every byte arrives, in order. If a packet is lost, it is resent, and everything behind it waits.',
      focus: ['4 Transport: TCP or UDP'],
      remember: 'One lost packet stalls the rest: head-of-line blocking.',
    },
    {
      title: 'UDP: send once, no promises',
      text: 'UDP has no handshake and never resends. Its header is only 8 bytes. That is right for live voice: a sound packet that comes late is useless anyway.',
      focus: ['4 Transport: TCP or UDP', 'Internet'],
      example: 'Video call: one 80-byte audio packet every 20 ms = 50 packets a second',
    },
    {
      title: 'Routers only read layer 3',
      text: 'Routers on the way open the packet only up to the IP header. They read the destination address and pass it to the next hop. Your home router also swaps your private address for its public one.',
      focus: ['Home Router', 'Internet', '3 Network: IP addresses'],
    },
    {
      title: 'Round trips decide the speed',
      text: 'A first HTTPS visit needs DNS, a TCP handshake, a TLS handshake and the request. With a server 150 ms away, that is about 470 ms. A CDN 10 ms away makes it about 50 ms.',
      example: '20 ms DNS + 150 TCP + 150 TLS + 150 request = 470 ms',
      remember: 'Distance, not bandwidth, decides the first byte.',
    },
    {
      title: 'HTTP/3 rebuilds TCP on UDP',
      text: 'QUIC runs on UDP and does the transport and TLS handshakes together, in one round trip. A lost packet only stalls its own stream. HTTP/3 is HTTP over QUIC.',
      focus: ['4 Transport: TCP or UDP', '6 Presentation: TLS, encoding'],
      example: 'First visit, 150 ms away: HTTP/2 470 ms, HTTP/3 320 ms',
    },
    {
      title: 'Layer 4 or layer 7?',
      text: 'A layer 4 device sees only addresses and ports, so it is fast and works for any protocol. A layer 7 device reads the request, so it can route by path and block bad requests. Most web apps use layer 7.',
      focus: ['Load Balancer', 'Web Server'],
      remember: 'Layer 4 balances connections; layer 7 balances requests.',
    },
  ],
  quiz: [
    {
      question: 'Why does a live video call send audio over UDP instead of TCP?',
      options: ['UDP encrypts the audio and TCP does not', 'A resent audio packet would arrive too late to be useful', 'TCP cannot carry binary data', 'UDP packets are never lost'],
      answer: 1,
      why: 'TCP would resend a lost packet and hold everything behind it. For live sound, late is as bad as lost, so the app hides the gap instead.',
    },
    {
      question: 'A first visit to an HTTPS site 150 ms away. About how long before the first byte, with a 20 ms DNS lookup?',
      options: ['170 ms', '320 ms', '470 ms', '1.5 seconds'],
      answer: 2,
      why: 'DNS 20 ms, then three round trips of 150 ms: the TCP handshake, the TLS 1.3 handshake and the request itself. 20 + 450 = 470 ms.',
    },
    {
      question: 'You want to send /api/* to one group of servers and /images/* to another. What do you need?',
      options: ['A layer 7 load balancer', 'A layer 4 load balancer', 'A switch', 'A bigger MTU'],
      answer: 0,
      why: 'Only a layer 7 device reads the HTTP request and sees the path. A layer 4 device only sees addresses and ports.',
    },
  ],
}

export default lesson
