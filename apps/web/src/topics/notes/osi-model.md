# OSI Model and TCP/IP: One Request Through the Layers

> 💡 **TL;DR**: The **OSI model** (Open Systems Interconnection model) splits networking into seven layers, from the signal on a cable (layer 1) up to the app (layer 7). Each layer does one job and adds its own header: TCP adds ports, IP adds addresses, Ethernet adds hardware addresses. The internet really runs on the simpler four-layer **TCP/IP model**, but engineers still say "a layer 4 load balancer" or "a layer 7 attack", so you need both. The one question that uses all of it: *what happens when you type a URL and press Enter?*

## What the OSI model is, and what TCP/IP is

Sending one web page means doing many jobs at once. Something has to find the server, cut the data into packets, make sure none are lost, keep them secret, and turn them into radio waves. If one program did all of that, you could never change Wi-Fi for fibre without rewriting the browser.

The **OSI model** is a way to split those jobs into seven layers. It was published in 1984 by the International Organization for Standardization (ISO). Each layer does one job and only talks to the layer just above and just below it. So the browser doesn't care whether the bits travel over Wi-Fi or a mobile network: that is layer 1's problem.

The OSI model is a *model*: a shared way to talk about networks. The protocols the internet actually uses were designed separately, as the **TCP/IP model** (also called the internet protocol suite). It has four layers instead of seven: link, internet, transport and application. Layers 5, 6 and 7 of OSI are all "application" in TCP/IP.

Without a layered model, you would have no shared words. "The bug is at layer 4" tells a whole team to look at TCP and ports, not at HTTP or at the cable.

## The seven layers at a glance

| Layer | Name | Its one job | Real examples | Unit of data | Device that works here |
|---|---|---|---|---|---|
| 7 | Application | The protocol the app speaks | HTTP, DNS, SMTP (email sending), SSH (secure shell) | message | WAF (web application firewall), API gateway, layer 7 load balancer |
| 6 | Presentation | How data is encoded and encrypted | TLS, UTF-8 text, gzip compression | message | (software only) |
| 5 | Session | Opening, keeping and resuming a conversation | TLS session resumption, a call's session | message | (software only) |
| 4 | Transport | Ports, and reliable or quick delivery | TCP, UDP, QUIC (TCP's jobs rebuilt on UDP) | segment (TCP) or datagram (UDP) | layer 4 load balancer, firewall |
| 3 | Network | Addresses and routing between networks | IP (IPv4 and IPv6), ICMP (the ping and error messages) | packet | router |
| 2 | Data link | Delivery to the next device on the same network | Ethernet, Wi-Fi, ARP (finds a device's hardware address) | frame | switch, Wi-Fi access point |
| 1 | Physical | The signal itself | copper voltage, light in fibre, radio | bits | cable, hub, radio |

A memory trick, from layer 7 down: **A**ll **P**eople **S**eem **T**o **N**eed **D**ata **P**rocessing.

Two words in the table need explaining now:

- A **MAC address** (media access control address) is the hardware address burned into a network card, such as `a4:83:e7:2b:91:0c`. It only matters on your own network: the next hop.
- An **IP address** is the address of a machine on the whole internet, such as `93.184.215.14`. It stays the same from start to end of the trip, while the MAC address changes at every hop.

## OSI vs TCP/IP

| OSI layer | TCP/IP layer | What really happens there |
|---|---|---|
| 7 Application | Application | HTTP, DNS. The app's own protocol |
| 6 Presentation | Application | TLS encryption, compression: done by libraries inside the app |
| 5 Session | Application | Keeping connections open, resuming TLS: done by the app and TLS |
| 4 Transport | Transport | TCP or UDP, in the operating system |
| 3 Network | Internet | IP, in the operating system |
| 2 Data link | Link | Ethernet or Wi-Fi, in the network card and its driver |
| 1 Physical | Link | The radio or the cable |

So when people say "layer 4", they mean TCP and UDP in both models. When they say "layer 7", they mean "the app's protocol, HTTP". Nobody builds anything to the exact OSI layers 5 and 6.

**Where does TLS sit?** This is a trick question. TLS encrypts (a layer 6 job), keeps sessions (layer 5), and runs on top of TCP like an app (TCP/IP's application layer). Say exactly that in an interview: "It does presentation and session jobs; in TCP/IP it's part of the application layer, between HTTP and TCP." That answer shows you understand the models are only models.

## How it works underneath: encapsulation

On the way out, each layer takes what the layer above gave it and wraps it in its own header. This is called **encapsulation**. On the way in, each layer removes its header and passes the rest up.

Here is a real request, followed byte by byte. The browser asks for `https://www.example.com/products?id=42`. As HTTP/1.1 text, the request is 99 bytes:

```http
GET /products?id=42 HTTP/1.1
Host: www.example.com
User-Agent: Mozilla/5.0
Accept: text/html
```

Each line ends with two invisible characters (carriage return and line feed), and an empty line ends the request: that is how 4 short lines add up to 99 bytes. HTTP/2 and HTTP/3 send the same fields in a compressed binary form, so they are a bit smaller, but the layers are the same.

| Step | Layer | What it adds | Size added | Total so far |
|---|---|---|---|---|
| 1 | 7, HTTP | The request itself | 99 bytes | 99 |
| 2 | 6, TLS 1.3 | 5-byte record header, 1 byte for the content type, a 16-byte tag that proves nobody changed it | +22 | 121 |
| 3 | 4, TCP | Source port, destination port 443, sequence number, acknowledgement number, flags, window | +20 | 141 |
| 4 | 3, IPv4 (IP version 4) | Source and destination IP address, a hop counter, the protocol number (6 means TCP) | +20 | 161 |
| 5 | 2, Ethernet | Destination and source MAC address and a type (14 bytes), plus a 4-byte check at the end | +18 | 179 |
| 6 | 1, physical | Turns the 179 bytes (1,432 bits) into radio waves or light | — | 179 |

So 80 of the 179 bytes are headers: 80 ÷ 179 ≈ 45% overhead for this tiny request. For a large file the overhead is small: a full Ethernet frame carries up to 1,460 bytes of TCP data inside 1,518 bytes. The TCP and IP sizes here are the smallest headers, with no options; real TCP headers are often 32 bytes because of a timestamp option.

**Why 1,460?** Ethernet allows at most 1,500 bytes inside one frame. This limit is the **MTU** (maximum transmission unit). Take away 20 bytes of IP header and 20 of TCP header, and 1,460 bytes are left for data. That number is TCP's **MSS** (maximum segment size).

Routers on the way only unwrap up to layer 3. They read the destination IP address, choose the next hop, put the packet in a new layer 2 frame for that hop and send it on. They never look at your HTTP request, and with TLS they couldn't read it anyway.

## TCP vs UDP

Layer 4 has two classic protocols. Both add **ports**: 16-bit numbers that say which program on a machine gets the data. 16 bits give 2¹⁶ = 65,536 ports, numbered 0 to 65,535. Web servers listen on port 443 for HTTPS and port 80 for plain HTTP.

| | TCP (Transmission Control Protocol) | UDP (User Datagram Protocol) |
|---|---|---|
| Connection | Yes: a handshake before any data | No: just send |
| Delivery | Every byte arrives, or the connection reports an error | Each datagram arrives once, or not at all |
| Order | Bytes arrive in the order they were sent | Datagrams can arrive in any order |
| Message edges | A byte stream: no edges between your writes | Each datagram is one whole message |
| Slows down when the network is busy | Yes (congestion control) | No: the app must do it |
| Header | 20 bytes or more | 8 bytes |
| Good for | Web pages, APIs, payments, files, email | DNS lookups, live voice and video, games, QUIC |

### The handshake

Before TCP sends any data, the two sides agree on starting sequence numbers. It takes three messages:

1. Your laptop sends `SYN` (synchronise): "I want to talk; my numbers start at 1,000."
2. The server answers `SYN-ACK`: "OK; mine start at 5,000, and I got your 1,000."
3. Your laptop sends `ACK` (acknowledge), and can put the first data in the same packet.

So TCP costs **one round trip** before the request can leave. A round trip is the time for a packet to reach the server and an answer to come back: about 10 ms inside one city, about 150 ms between India and the US east coast.

### How TCP notices a lost packet

Every byte has a sequence number, and the receiver keeps telling the sender "I have everything up to byte N" (an `ACK`). TCP finds losses in two ways:

- **Duplicate acknowledgements.** Packets 5, 6 and 7 arrive but 4 doesn't. The receiver keeps answering "I have everything up to the end of packet 3". After 3 duplicate ACKs (acknowledgements), the sender resends packet 4 at once. This is **fast retransmit**, and it costs about one extra round trip.
- **The retransmission timer.** If no ACK comes at all (say, the last packet was lost, so no later packets can cause duplicates), TCP waits for a timer and then resends. The timer is worked out from the measured round trip and starts at 1 second before any round trip is measured.

**SACK** (selective acknowledgement) is an option that lets the receiver say "I have 5 to 7, only 4 is missing", so the sender resends just the gap.

The cost: while packet 4 is missing, packets 5, 6 and 7 wait inside the receiver, even though they arrived. The app sees nothing until the gap is filled. This is **head-of-line blocking**: one lost packet stalls everything behind it.

### Flow control and congestion control

- **Flow control** stops a fast sender from flooding a slow receiver. The receiver advertises a **window**: how many bytes it can still take.
- **Congestion control** stops senders from flooding the network. A new connection starts slowly (**slow start**): it may send 10 segments before the first ACK, which is 10 × 1,460 = 14,600 bytes, about 14 KB. Then it doubles each round trip until packets start being lost. This is why a page's first 14 KB matter so much for speed.

### UDP

UDP adds ports, a length and a checksum, and nothing else: 8 bytes. There is no handshake, no resending and no ordering. That sounds worse, but for live audio it is exactly right: a voice packet that arrives 300 ms late is useless, so resending it would only add delay. A video call app sends one audio packet every 20 ms and, if one is lost, hides the 20 ms gap by guessing the sound (packet loss concealment).

DNS uses UDP on port 53 because a lookup is one small question and one small answer: a handshake would double the time. Large DNS answers fall back to TCP.

## QUIC and HTTP/3: TCP's jobs, rebuilt on UDP

**QUIC** is a transport protocol built on top of UDP, standardised in 2021 in RFC 9000 (an RFC, request for comments, is one of the internet's standards documents). **HTTP/3** is HTTP running over QUIC. QUIC does what TCP does (reliable, ordered streams, congestion control) plus TLS, but inside the app instead of the operating system.

Why bother?

1. **One round trip instead of two.** TCP needs a round trip for its handshake, then TLS 1.3 needs another. QUIC does its handshake and TLS together in one. On a repeat visit it can even send the request in the first packet (0-RTT resumption, "zero round trip time").
2. **No head-of-line blocking between streams.** HTTP/2 sends many files over one TCP connection, so one lost packet stalls all of them. QUIC keeps each stream separate: a lost packet only stalls its own stream.
3. **Connections survive a network change.** A TCP connection is tied to the IP address and port. QUIC uses a connection ID, so walking from Wi-Fi to mobile data doesn't drop it.

Why build it on UDP, not as a new protocol next to TCP? Because routers, firewalls and home routers on the internet only pass TCP and UDP. A new layer 4 protocol would be blocked by millions of old devices. UDP gets through, and QUIC adds everything else on top.

The limit: some company networks block UDP port 443. Browsers then quietly fall back to HTTP/2 over TCP, so servers must keep offering both.

## What happens when you type a URL: one request, all the way

Follow `https://www.example.com/products?id=42`, first visit, server 150 ms away.

| Step | What happens | Layer | Time |
|---|---|---|---|
| 1 | The browser splits the URL: scheme `https` (so port 443), host `www.example.com`, path `/products?id=42`. If the site is on the browser's HSTS list (HTTP Strict Transport Security: "only ever use HTTPS here"), `http://` becomes `https://` before anything is sent | 7 | 0 ms |
| 2 | DNS: the browser checks its cache, then the operating system's, then asks a resolver, usually your internet provider's or a public one such as `1.1.1.1`. If the resolver has no cached answer, it asks a root server, then the `.com` servers, then example.com's own name servers | 7 (over UDP port 53) | 20 ms with a cached answer |
| 3 | The answer: `www.example.com A 93.184.215.14 TTL 300`. An **A record** maps a name to an IPv4 address; the **TTL** (time to live) says it may be cached for 300 seconds | 7 | — |
| 4 | TCP handshake with 93.184.215.14 port 443: `SYN`, `SYN-ACK`, `ACK` | 4 | 150 ms |
| 5 | TLS 1.3 handshake: the browser sends the name it wants (SNI (server name indication), so one IP address can host many sites), the server sends its certificate, they agree on keys. The browser checks the certificate is valid for www.example.com and signed by an authority it trusts | 6 / 5 | 150 ms |
| 6 | The browser sends the encrypted HTTP request | 7 → 1 | — |
| 7 | Routers pass the packet hop by hop by IP address; your home router swaps your private address for its public one (NAT (network address translation)) | 3 | — |
| 8 | A load balancer at the server ends TLS, reads the path and picks a healthy web server | 7 | — |
| 9 | The server answers `200 OK` with the page's first bytes | 7 | 150 ms for the round trip |
| 10 | The browser parses the HTML, finds CSS, scripts and images, and fetches them over the same connection; it builds the page, runs scripts and paints pixels | 7 | more round trips |

Time to the first byte: 20 + 150 + 150 + 150 = 470 ms, plus whatever the server spends thinking. With HTTP/3, steps 4 and 5 become one round trip: 20 + 150 + 150 = 320 ms. On a repeat visit, with DNS cached and the connection still open, it is one round trip: 150 ms.

From a server 10 ms away (a CDN (content delivery network) edge close to you), the first visit costs 20 + 10 + 10 + 10 = 50 ms. That is why CDNs make sites fast: they don't make the internet faster, they cut the length of every round trip.

## Where your infrastructure sits

Knowing the layer of each box tells you what it can see, and so what it can do.

| Thing | Layer | What it can see | So it can… |
|---|---|---|---|
| Switch | 2 | MAC addresses | Pass frames to the right port on one network |
| Router | 3 | IP addresses | Choose the next hop between networks |
| AWS security group, a basic firewall | 3 and 4 | IP addresses and ports | Allow port 443 from anywhere, port 5432 only from the app servers |
| Layer 4 load balancer: AWS's NLB (Network Load Balancer) | 4 | IP addresses, ports, TCP or UDP | Spread connections very fast, for any protocol, without reading them |
| Layer 7 load balancer: AWS's ALB (Application Load Balancer) | 7 | The whole HTTP request | Route `/api/*` and `/images/*` to different servers, end TLS, add headers |
| WAF (web application firewall) | 7 | Paths, headers, bodies | Block requests that look like SQL injection or a known bot |
| API gateway | 7 | Requests and tokens | Check API keys, rate-limit per user, route to services |
| CDN edge | 7 (and 3 and 4) | Requests, and the connections themselves | Cache pages close to users; absorb floods |

A layer 4 device is faster because it reads less, but it can't route by URL or block a bad request body. A layer 7 device must decrypt TLS to read the request, which costs CPU time and means it holds the certificate's private key.

## Attacks by layer

Attacks are often described by the layer they hit, and the defence must work at that layer:

| Layer | Attack | What it does | Defence |
|---|---|---|---|
| 2 | ARP spoofing | On a shared network, a machine claims to own the router's IP address, so traffic flows through it | Switches that check ARP, and TLS everywhere so stolen traffic is unreadable |
| 3 | Volumetric flood | Floods the link with junk packets (UDP or ICMP) until real traffic can't get in | A provider or CDN with more bandwidth than the attacker |
| 4 | `SYN` flood | Sends millions of `SYN`s and never finishes the handshake, so the server's table of half-open connections fills up | `SYN` cookies: the server keeps no state until the handshake completes |
| 7 | HTTP flood | Sends real-looking requests (a search page, a login) that are costly to answer | Rate limits, bot checks and a WAF, see [Edge security](/topic/edge-bot-protection/?read) |
| 7 | SQL injection, XSS (cross-site scripting) | Abuses the app's own code with crafted input | Code fixes first, see [Web attacks and how to stop them](/topic/web-attacks/?read) |

A **DDoS** (distributed denial of service) attack is any flood sent from many machines at once, so blocking one address doesn't help. It can hit any of layers 3, 4 or 7.

## Real code: see the layers yourself

This `curl` command prints where the time goes for one HTTPS request. Each number is the time since the start, so subtract to get each step:

```bash
curl -so /dev/null https://www.example.com/ -w \
  'dns %{time_namelookup}s  tcp %{time_connect}s  tls %{time_appconnect}s  first byte %{time_starttransfer}s\n'
# dns 0.021s  tcp 0.172s  tls 0.325s  first byte 0.478s
```

The output line is an example from a server about 150 ms away: TCP took 0.172 − 0.021 = 0.151 s (one round trip), TLS took 0.325 − 0.172 = 0.153 s (another), and the first byte came 0.478 − 0.325 = 0.153 s after that. That matches the 470 ms worked out above.

This Node.js program speaks HTTP by hand. `net.connect` does the TCP handshake (layer 4); the string written into it is the HTTP request (layer 7). Port 80 is used so there is no TLS, and you can see the text:

```javascript
import net from 'node:net'

const socket = net.connect({ host: 'example.com', port: 80 }, () => {
  socket.write('GET / HTTP/1.1\r\nHost: example.com\r\nConnection: close\r\n\r\n')
})
let reply = ''
socket.on('data', (chunk) => (reply += chunk))
socket.on('end', () => console.log(reply.split('\r\n')[0])) // HTTP/1.1 200 OK
```

`Connection: close` asks the server to close the connection after answering, so `end` fires. `\r\n` is the carriage return and line feed that end each HTTP line.

## How to choose

**TCP or UDP?**

1. Does every byte have to arrive, in order (a page, a payment, a file)? Use TCP, or HTTP over it.
2. Is old data useless (live voice, video, game positions)? Use UDP, and handle loss in the app.
3. Is it a single small question and answer (DNS)? UDP saves a round trip.
4. Do you want TCP's guarantees but faster connections and no head-of-line blocking? Use HTTP/3, which is QUIC over UDP, and keep HTTP/2 as a fallback.

**Layer 4 or layer 7 load balancer?**

- Choose layer 7 for web apps and APIs: routing by path, ending TLS, sticky sessions, adding headers. This is most apps.
- Choose layer 4 for non-HTTP traffic (a database, a game server, raw TCP), for the lowest delay, or when TLS must stay end to end.

## ⚠️ Critical Mistakes

- **Treating OSI as how the internet is built.** Real protocols follow TCP/IP. Saying "HTTP is at layer 7" is fine; arguing whether something is "really" layer 5 or 6 misses the point.
- **Saying UDP is "unreliable, so bad".** UDP leaves reliability to the app. For live media, resending late data is worse than losing it; QUIC builds full reliability on top of UDP.
- **Forgetting DNS in the URL walkthrough.** DNS is usually the first network call, and a slow or failing resolver makes every site look down.
- **Thinking a TCP connection is free.** On a far server, a new HTTPS connection costs about 300 ms of handshakes before the first byte. Reuse connections and put a CDN in front.
- **Opening a new connection per request in a service.** Without connection pooling (keep-alive), every call between two services pays the TCP and TLS handshakes again.
- **Expecting a layer 4 device to do layer 7 work.** A network load balancer or a security group can't block `/admin` or a SQL injection: it never sees the path.
- **Ignoring the MTU.** Tunnels and VPNs (virtual private networks) add headers, so a 1,500-byte packet no longer fits. If the "too big" error messages are blocked, big transfers hang while small ones work.

## Interview Q&As

**Q: Explain, in as much detail as you can, what happens from the moment a user types a URL such as `https://www.example.com/products?id=42` until the page is displayed** ([Workday, PracHub](https://prachub.com/interview-questions/what-happens-after-you-type-a-url-into-the-browser-in-full-detail))

A: Go layer by layer, with times. The browser parses the URL: `https`, so port 443; the host; the path and query. It checks HSTS and its caches, then resolves the name over DNS: browser cache, operating system cache, then a resolver that walks root → `.com` → example.com's name servers if it has nothing cached. It opens a TCP connection (one round trip: `SYN`, `SYN-ACK`, `ACK`), then a TLS 1.3 handshake (one more round trip), checking that the certificate is valid for the host. It sends the HTTP request; routers pass it hop by hop by IP address; a CDN or load balancer ends TLS, routes by path and forwards to an app server, which may read a cache or database and returns `200 OK`. The browser parses the HTML, fetches CSS, scripts and images (often over the same connection), builds the page, runs scripts and paints. Say this in the interview: "A first visit to a server 150 ms away costs about 470 ms before the first byte: 20 ms DNS plus three round trips for TCP, TLS and the request. That's why CDNs, connection reuse and HTTP/3 matter."

**Q: What is the difference between TCP and UDP, and when would you choose each?** ([Mercor, PracHub](https://prachub.com/interview-questions/networking-rapid-fire-tcp-vs-udp-dns-ingress-egress-secure-links-and-api-gateways); also [ByteDance, PracHub](https://prachub.com/interview-questions/tcp-vs-udp-key-differences-and-the-applications-that-suit-each) and [Tesla, PracHub](https://prachub.com/interview-questions/tcp-versus-udp-delivery-guarantees-overhead-and-which-applications-suit-each))

A: TCP is connection-oriented: a handshake first, then a reliable, ordered byte stream with flow control and congestion control, at the cost of a round trip to start and waiting when a packet is lost. UDP sends independent datagrams with an 8-byte header: no handshake, no resending, no order, and each message keeps its edges. Choose TCP when every byte matters: web pages, APIs, payments, file transfer. Choose UDP when late data is useless or the exchange is tiny: live voice and video, games, DNS. Say this: "UDP isn't worse, it's a choice to handle loss in the app. QUIC, under HTTP/3, is reliable and runs on UDP."

**Q: Contrast TCP and UDP in reliability, ordering, congestion control, connection setup and overhead. How does TCP detect packet loss and trigger retransmission?** ([PayPal, PracHub](https://prachub.com/interview-questions/contrast-tcp-vs-udp-detect-loss))

A: The first half is the table above. For loss: every byte has a sequence number and the receiver acknowledges the highest in-order byte it has. If packet 4 is lost but 5, 6 and 7 arrive, the receiver repeats the same `ACK`; after 3 duplicate ACKs the sender resends packet 4 straight away (fast retransmit, about one extra round trip). If nothing comes back at all, a retransmission timer fires, worked out from the measured round trip (starting at 1 second before any is measured), and the sender resends and slows down. With SACK, the receiver lists exactly which ranges it has, so only the gap is resent. Say this: "Loss costs TCP a round trip and stalls everything behind the gap, which is head-of-line blocking, and QUIC fixes that per stream."

**Q: Explain how a DNS lookup works, and how the system makes sure the URL returns the intended content** ([Mercor, PracHub](https://prachub.com/interview-questions/networking-rapid-fire-tcp-vs-udp-dns-ingress-egress-secure-links-and-api-gateways))

A: The browser and operating system check their caches first. Then a recursive resolver answers from its cache or walks the tree: a root server says where `.com` is, the `.com` servers say where example.com's name servers are, and those return the A record (IPv4) or AAAA record (IPv6), each with a TTL saying how long it may be cached. The intended content is guaranteed by the next steps, not by DNS: TLS checks the server's certificate matches the host name and is signed by a trusted authority, so a wrong or spoofed DNS answer fails the handshake. Then the `Host` header and SNI tell a server that hosts many sites which one you want, and the path picks the page. Say this: "DNS can lie; TLS is what proves you reached the real site."

**Q: Why does HTTP/3 run over UDP?** (the follow-up in the [Mercor report](https://prachub.com/interview-questions/networking-rapid-fire-tcp-vs-udp-dns-ingress-egress-secure-links-and-api-gateways))

A: Because a new layer 4 protocol would be blocked by the routers, firewalls and home routers already on the internet, which only pass TCP and UDP. QUIC rebuilds TCP's reliability and congestion control on top of UDP, inside the app, and adds TLS to the same handshake. That gives one round trip instead of two to connect, no head-of-line blocking between streams, and connections that survive switching from Wi-Fi to mobile data. Say this: "UDP is just the envelope that gets through; QUIC is the real transport."

**Q: What can a layer 4 load balancer see that a layer 7 one can't, and the other way round?**

A: A layer 4 balancer sees IP addresses, ports and the protocol, and forwards whole connections without reading them: very fast, works for any protocol, and TLS can stay end to end. A layer 7 balancer ends TLS and reads each HTTP request, so it can route by path or header, retry, add the client's address in `X-Forwarded-For`, and work with a WAF. It sees more but costs more CPU and must hold the certificate. Say this: "Layer 4 balances connections; layer 7 balances requests."

**Q: Where does TLS sit in the OSI model?**

A: It doesn't fit one layer. It encrypts and encodes, which is layer 6's job, and it sets up and resumes sessions, which is layer 5's. In TCP/IP terms it's part of the application layer, running on top of TCP and below HTTP. Say this: "The question shows OSI is a model; real protocols span layers."

**Q: Your API is fast in the same region but slow for users in another country. What do you check?**

A: Count round trips. At 150 ms each, a new HTTPS connection costs about 300 ms in handshakes before the request, plus DNS. Check with `curl -w` timings. Fixes: reuse connections (keep-alive, HTTP/2), put a CDN or edge close to users so handshakes are short, enable HTTP/3 and TLS session resumption, and keep the first response small so TCP's slow start (about 14 KB in the first round trip) doesn't add more round trips.

## Related topics

- [Load Balancer](/topic/load-balancer/?read): layer 4 vs layer 7 balancing in depth.
- [CDN](/topic/cdn/?read): why moving the edge closer cuts every round trip.
- [Edge security: bot challenges and CSRF tokens](/topic/edge-bot-protection/?read): TLS fingerprints and challenges at the edge.
- [Web attacks and how to stop them](/topic/web-attacks/?read): the layer 7 attacks, one by one.
- [VPC networking](/topic/aws-vpc/?read): subnets, routes and security groups: layers 3 and 4 in AWS.
- [Video conferencing](/topic/video-conferencing/?read): live media over UDP in practice.

## Sources

- [RFC 9293: Transmission Control Protocol](https://www.rfc-editor.org/rfc/rfc9293), the current TCP standard (2022).
- [RFC 768: User Datagram Protocol](https://www.rfc-editor.org/rfc/rfc768).
- [RFC 9000: QUIC](https://www.rfc-editor.org/rfc/rfc9000) and [RFC 9114: HTTP/3](https://www.rfc-editor.org/rfc/rfc9114).
- [RFC 8446: TLS 1.3](https://www.rfc-editor.org/rfc/rfc8446) (record overhead, one-round-trip handshake).
- [RFC 5681: TCP Congestion Control](https://www.rfc-editor.org/rfc/rfc5681) (fast retransmit after 3 duplicate ACKs), [RFC 6298](https://www.rfc-editor.org/rfc/rfc6298) (the retransmission timer) and [RFC 6928](https://www.rfc-editor.org/rfc/rfc6928) (an initial window of 10 segments).
- [RFC 1122: Requirements for Internet Hosts](https://www.rfc-editor.org/rfc/rfc1122) (the four TCP/IP layers).
- [OSI Model Explained](https://bytebytego.com/guides/what-is-osi-model/) (ByteByteGo, link only).
- [alex/what-happens-when](https://github.com/alex/what-happens-when), a long community answer to the URL question.

## Why This Matters

Every system design answer quietly depends on this. When you say "put a CDN in front", "use a layer 7 load balancer", "WebSockets keep a TCP connection open" or "use UDP for the video", you are using the layers. Interviewers ask the URL question and TCP vs UDP because they show, in five minutes, whether you can follow one request from the keyboard to the server and say where the time goes. Learn the walkthrough with its numbers, and you can answer both, and every "why is it slow?" question after them.
