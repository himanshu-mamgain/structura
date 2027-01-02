# TCP, Ports 80 and 443, and SSL Termination

> 💡 **TL;DR**: **TCP** (Transmission Control Protocol) turns an unreliable network into a reliable, ordered pipe of bytes between two programs. It opens the pipe with a **three-way handshake** (`SYN`, `SYN-ACK`, `ACK`) that costs one round trip. A **port** is a number that picks which program on a machine gets the connection: **80** is plain HTTP, **443** is HTTPS. **TLS** (Transport Layer Security, the successor of SSL, Secure Sockets Layer) runs on top of TCP. It encrypts the bytes and proves who the server is with a **certificate**. HTTPS is simply HTTP inside TLS. **SSL termination** is the place where TLS is decrypted. In AWS that is usually the Application Load Balancer, which then sends plain HTTP to your servers inside your private network.

Each of these answers a different question about one visit to `https://shop.example.com`:

- **DNS** (the Domain Name System): which machine? It turns the name into an IP address.
- **Port**: which program on that machine? 443, where the web server or load balancer listens.
- **TCP**: how do the bytes arrive safely? Numbered, acknowledged, and resent if lost.
- **TLS**: how do we know nobody read or changed them, and that this is really shop.example.com?
- **SSL termination**: where does the encryption come off?

Without TCP, every app would have to handle lost and reordered packets itself. Without ports, a machine could run only one network program. Without TLS, anyone on the café Wi-Fi could read your password.

---

## At a glance

The table uses the layers of the **OSI model** (Open Systems Interconnection), the standard way of splitting networking into layers. Layer 3 moves packets between machines, Layer 4 connects programs, and Layer 7 is the application's own language. **UDP** (User Datagram Protocol) is TCP's simpler sibling: no handshake, no resending. **SSH** (Secure Shell) is the encrypted remote login you use for your servers, on port 22.

| Thing | Layer (OSI model) | What it answers | Example |
| --- | --- | --- | --- |
| IP address | 3: network | Which machine | `13.200.10.11` |
| TCP | 4: transport | Reliable, ordered bytes between two programs | Handshake `SYN` → `SYN-ACK` → `ACK` |
| UDP | 4: transport | Fast, no guarantees | DNS queries, voice calls, games |
| Port | 4: transport | Which program on the machine | 22 SSH, 80 HTTP, 443 HTTPS |
| TLS | Between 4 and 7 | Encryption and server identity | Certificate for `shop.example.com` |
| HTTP | 7: application | What is asked and answered | `GET /` → `200 OK` |
| SSL termination | Where TLS ends | Who decrypts | The load balancer, before the server |

---

## TCP: how a reliable pipe is built from lost packets

The internet carries data in **packets**, small pieces of at most about 1,500 bytes on most networks. Routers may drop them when busy, deliver them twice, or deliver them in the wrong order. TCP hides all of that.

- **Sequence numbers**: every byte has a number. The receiver uses them to put the bytes back in order and to spot gaps.
- **Acknowledgements**: the receiver says "I have everything up to byte N" (an `ACK`). Anything not acknowledged in time is sent again.
- **Flow control**: the receiver says how much more it can take, so a fast sender doesn't drown a slow phone.
- **Congestion control**: the sender starts slowly and speeds up until the network shows signs of strain, then backs off.

### The three-way handshake

A connection is identified by four numbers: source IP, source port, destination IP and destination port. Before data flows, both sides must agree on their starting sequence numbers. One real connection, all the way through:

| Step | Who sends | Message | What it means |
| --- | --- | --- | --- |
| 1 | Browser `203.0.113.7:51514` | `SYN`, seq=1000 | "Let's talk. My bytes start at 1000." |
| 2 | Server `13.200.10.11:443` | `SYN-ACK`, seq=5000, ack=1001 | "Got your 1000. Mine start at 5000." |
| 3 | Browser | `ACK`, ack=5001 | "Got your 5000." The connection is open. |

`SYN` (synchronise) and `ACK` (acknowledge) are flags, single bits in the TCP header. The `ack` number is "the next byte I expect", which is why 1000 becomes 1001. Real starting numbers are random, not 1000, so an attacker can't guess them.

**Why three and not two?** Each side has to announce its own starting number *and* hear that the other side received it. The server's `SYN` and its `ACK` of the browser's number share one message, so three messages are enough, and two are not: with two, the server would never know its own number arrived.

**What it costs:** the browser can send data right after its `ACK`, so the handshake costs **one round trip**. A **round trip** is the time for a message to go there and the answer to come back: about 20 ms inside India, about 200 ms from India to the US East Coast.

**Closing:** each side sends `FIN` (finish) and the other acknowledges it, so closing takes four messages. `RST` (reset) aborts a connection at once: it is what you get when you connect to a port where nothing listens ("connection refused").

### TCP or UDP?

| | TCP | UDP |
| --- | --- | --- |
| Connection | Handshake first | None: just send |
| Lost data | Sent again | Gone |
| Order | Kept | Not kept |
| Use it for | Web pages, APIs, SSH, databases, email | DNS lookups, voice and video calls, games, streaming |

Pick UDP when a late packet is useless anyway: in a voice call, audio from 300 ms ago is better skipped than replayed.

---

## Ports: which program gets the connection

A **port** is a 16-bit number in the TCP (or UDP) header, so it runs from 0 to 65,535 (that is 2¹⁶ = 65,536 values). The operating system keeps a table: "connections to port 80 go to httpd, process 2211". One machine can run many servers because each listens on its own port.

| Port | Service | Encrypted? |
| --- | --- | --- |
| 22 | SSH | Yes |
| 53 | DNS (UDP, and TCP for big answers) | No (unless DNS over TLS or HTTPS) |
| **80** | **HTTP** | **No**: anyone on the path can read and change it |
| **443** | **HTTPS** | **Yes** |
| 3306 | MySQL | Only if you turn on TLS |
| 5432 | PostgreSQL | Only if you turn on TLS |

Ports under 1,024 are **well-known ports**; on Linux a program needs root (or a special permission) to listen on them. The browser's own side uses a random **ephemeral port**, such as 51514, chosen fresh for each connection.

On an EC2 (Elastic Compute Cloud) virtual server running httpd, the Apache web server, it looks like this:

```bash
sudo ss -tlnp
# State   Recv-Q Send-Q Local Address:Port  Peer Address:Port Process
# LISTEN  0      511          *:80              *:*     users:(("httpd",pid=2211,fd=4))
# LISTEN  0      128    0.0.0.0:22        0.0.0.0:*     users:(("sshd",pid=812,fd=3))
```

`-t` shows TCP, `-l` only listening sockets, `-n` numbers instead of names, and `-p` the process. This output is an illustration of what the command prints. `*:80` means httpd accepts port 80 on every address of the machine. Nothing is on 443, which is why `https://<IP>` fails on this server while `http://` works.

**Port 80 vs 443 is not just a number.** The browser chooses the port from the scheme: `http://` means port 80 with no encryption, and `https://` means port 443 with TLS. A server listening on 443 without TLS, or with TLS on 80, confuses every browser.

---

## TLS: the lock on the connection

**TLS** sits between TCP and HTTP. After the TCP handshake, the two sides run a **TLS handshake**, and only then does HTTP start, inside the encrypted channel. "SSL" is the name of TLS's older versions, which are all broken and switched off today. People still say "SSL certificate" and "SSL termination", but they mean TLS.

TLS gives three things:

1. **Privacy**: the bytes are encrypted, so a café's Wi-Fi owner sees only addresses and sizes, not your password.
2. **Identity**: the server proves it is shop.example.com with a certificate.
3. **Integrity**: any change to the bytes on the way is detected, and the connection fails.

### Certificates and who to trust

A **certificate** is a small file that says "this public key belongs to shop.example.com, valid until this date". It is signed by a **certificate authority** (CA), a company browsers trust, such as Amazon or Let's Encrypt. The browser ships with a list of trusted root authorities. It checks three things: that the signature chain leads to one of them, that the name matches the address bar, and that the date is valid.

The server keeps the matching **private key** secret. Only the holder of the private key can complete the handshake, so a stolen certificate file alone is useless. The private key is the thing to protect.

### The TLS 1.3 handshake, in one round trip

1. **ClientHello** (browser → server): the TLS versions it supports, the ciphers, its half of a key exchange, and **SNI** (Server Name Indication), the site name. SNI lets one IP address serve certificates for many sites. It also carries **ALPN** (Application-Layer Protocol Negotiation), which is how the two sides agree on HTTP/2.
2. **ServerHello** (server → browser): its half of the key exchange, its certificate, and a signature that proves it holds the private key.
3. Both sides now compute the same secret key from the two halves, without ever sending it. The browser checks the certificate, and the encrypted HTTP request goes out.

TLS 1.3 takes **one round trip**. TLS 1.2 took **two**, because the key exchange came after the certificate. At 200 ms, that difference is 200 ms on every new connection.

The key exchange uses **asymmetric** cryptography (a public and a private key: slow, but it lets strangers agree on a secret). The data then uses **symmetric** cryptography (one shared key: fast). That split is why the handshake is the expensive part and the rest is cheap.

### Time to the first byte, worked out

One visit to `https://shop.example.com` from India to a server in the US (200 ms round trip), DNS already cached:

| Step | Round trips | Time |
| --- | --- | --- |
| TCP handshake to port 443 | 1 | 200 ms |
| TLS 1.3 handshake | 1 | 200 ms |
| HTTP `GET /` → first byte | 1 | 200 ms |
| **Total** | **3** | **600 ms** |
| With TLS 1.2 instead | 4 | 800 ms |
| If the user typed `http://` first (connect to 80, get a 301) | +2 | 1,000 ms |

Later requests on the same connection pay only the HTTP round trip, which is why **keep-alive** (reusing a connection) and HTTP/2 matter. A server or CDN (content delivery network) close to the user shrinks the round trip itself: 20 ms instead of 200 cuts 600 ms to 60 ms.

**HSTS** (HTTP Strict Transport Security) is a response header such as `Strict-Transport-Security: max-age=31536000`. It tells the browser "for the next year (31,536,000 seconds), always use https:// here", so repeat visitors skip the port 80 redirect entirely.

---

## SSL termination: where the lock comes off

**Terminating** TLS means being the endpoint of the encrypted connection, where it is decrypted. With a load balancer in front of your servers, there are three places it can happen.

```mermaid
flowchart TB
  subgraph T[Terminate]
    B1[Browser] -- "HTTPS 443" --> A1[ALB decrypts] -- "HTTP 80" --> S1[Server]
  end
  subgraph R[Re-encrypt]
    B2[Browser] -- "HTTPS 443" --> A2[ALB decrypts] -- "HTTPS 443" --> S2[Server decrypts]
  end
  subgraph P[Passthrough]
    B3[Browser] -- "HTTPS 443" --> N3[NLB forwards] -- "same bytes" --> S3[Server decrypts]
  end
  T ~~~ R ~~~ P
```

The AWS names in the table: an **ALB** (Application Load Balancer) reads HTTP, and an **NLB** (Network Load Balancer) forwards TCP connections; both are in [AWS Load Balancer Types](/topic/aws-elb-types/?read). A **VPC** (Virtual Private Cloud) is your private network in AWS. **ACM** (AWS Certificate Manager) issues and renews certificates. EC2 instances are AWS's virtual servers.

| | Terminate at the ALB | Re-encrypt | Passthrough (NLB TCP listener) |
| --- | --- | --- | --- |
| Who decrypts | ALB | ALB, then the server | The server only |
| Hop to the server | Plain HTTP on port 80, inside the VPC | HTTPS on port 443 | Still the browser's encrypted stream |
| Certificate lives on | The ALB (from ACM) | The ALB, plus any certificate on the server | Every server |
| Routing by path and host | Yes | Yes | No: the NLB can't read the request |
| Server sees the client's IP | In `X-Forwarded-For` | In `X-Forwarded-For` | Directly (an NLB keeps it for instance targets) |
| Server CPU spent on TLS | None | Some (connections are reused) | All of it |
| Pick it when | Almost always | Rules demand encryption on every hop, and you still want routing | The key must never leave your servers, or it isn't HTTP |

### Why terminate at the load balancer

- **One place for certificates.** ACM gives public certificates for free, and renews them itself. Its public certificates are valid for 198 days. Without it, you would copy files onto every server and remember to renew them.
- **The key is safer.** A normal ACM certificate's private key never leaves AWS. Nobody can copy it off a server, because it isn't on one.
- **Less work for the servers.** The handshake's asymmetric crypto happens on the load balancer.
- **The load balancer can read the request.** Routing `/api/*` to one target group, redirecting, setting sticky cookies and adding headers all need the plain request. An encrypted stream looks like noise.

### What the server receives after termination

The server sees the connection come from the ALB's private IP, not the visitor's. So the ALB adds headers:

```http
GET /orders/42 HTTP/1.1
Host: shop.example.com
X-Forwarded-For: 203.0.113.7
X-Forwarded-Proto: https
X-Forwarded-Port: 443
```

`X-Forwarded-For` is the visitor's IP (with a chain of IPs if there are several proxies). `X-Forwarded-Proto: https` tells the app the visitor used HTTPS, so it builds `https://` links and marks cookies `Secure` even though it received plain HTTP. Trust these headers only from your load balancer: a visitor can send fake ones straight to an exposed server.

### The two ways to keep it encrypted all the way

**Re-encrypt.** Set the target group's protocol to HTTPS. The ALB decrypts, routes, and opens a new TLS connection to the target. AWS's documentation says the load balancer doesn't validate target certificates, so a self-signed certificate on the server works. Traffic inside the VPC is protected at the packet level against spoofing.

**Passthrough.** Give an NLB a **TCP** listener on 443 (not a TLS listener). AWS's documentation says it then passes the encrypted traffic to the targets without decrypting it. Each server needs a real certificate: Let's Encrypt, a certificate you buy, or an ACM **exportable** public certificate. The exportable kind costs $7 for each full domain name, when issued and again at each renewal, per the ACM pricing page. A normal ACM certificate can't be put on a server at all.

---

## Setting it up on AWS

The usual setup is a port 80 listener that only redirects, and a port 443 listener that terminates TLS with an ACM certificate. `ARN` (Amazon Resource Name) is the unique ID of each resource, and these are AWS CLI (command line interface) commands:

```bash
aws elbv2 create-listener --load-balancer-arn "$ALB_ARN" --protocol HTTP --port 80 \
  --default-actions 'Type=redirect,RedirectConfig={Protocol=HTTPS,Port=443,StatusCode=HTTP_301}'

aws elbv2 create-listener --load-balancer-arn "$ALB_ARN" --protocol HTTPS --port 443 \
  --certificates CertificateArn="$CERT_ARN" \
  --ssl-policy ELBSecurityPolicy-TLS13-1-2-2021-06 \
  --default-actions Type=forward,TargetGroupArn="$TG_ARN"
```

- The first listener never reaches a server: it answers every request with `301` and the `https://` address.
- `--ssl-policy` picks the TLS versions and ciphers the ALB accepts. `ELBSecurityPolicy-TLS13-1-2-2021-06` allows TLS 1.3 and 1.2 and nothing older; it is the policy AWS's own CLI examples use.
- The target group can stay HTTP on port 80: that is termination.

Then check the security groups, the usual place it breaks:

| Security group | Inbound rule | Why |
| --- | --- | --- |
| The ALB's | TCP 80 from `0.0.0.0/0` | So the redirect works |
| The ALB's | TCP 443 from `0.0.0.0/0` | The real traffic |
| The servers' | TCP 80 from the ALB's security group only | Nobody can skip the ALB |

`0.0.0.0/0` means "any IPv4 address". Allowing the servers' port only from the ALB's security group is what makes `X-Forwarded-For` trustworthy.

A small TLS-terminating proxy in Node.js shows the idea under the ALB. It accepts TLS on 443, decrypts, and pipes plain bytes to the app on port 80:

```javascript
const tls = require('node:tls')
const net = require('node:net')
const fs = require('node:fs')

tls.createServer({ key: fs.readFileSync('key.pem'), cert: fs.readFileSync('cert.pem') }, (secure) => {
  const plain = net.connect(80, '127.0.0.1')
  secure.pipe(plain).pipe(secure)
  plain.on('error', () => secure.destroy())
}).listen(443)
```

`key.pem` is the private key and `cert.pem` the certificate. `secure` hands out bytes that are already decrypted, so the app on port 80 never sees TLS. That is termination in five lines.

To see each layer yourself, from your laptop:

```bash
curl -v https://example.com/ 2>&1 | grep -E 'Connected|SSL connection|subject|issuer'
openssl s_client -connect example.com:443 -servername example.com </dev/null 2>/dev/null \
  | openssl x509 -noout -subject -issuer -enddate
```

In curl's output, the `Connected to … port 443` line is the TCP handshake finishing. The `SSL connection using TLSv1.3` line is the TLS handshake, and `subject` and `issuer` come from the certificate. `openssl s_client` runs only the TLS part and prints the certificate. `-servername` sends the SNI, and without it many servers return a default certificate.

---

## How to choose

1. **Is it a website or an API on AWS?** Terminate TLS at an ALB with an ACM certificate, redirect port 80 to 443, and send HTTP to the servers. This is the default.
2. **Do rules require encryption on every hop**, as in banking or health data? Re-encrypt from the ALB to HTTPS targets. You keep path routing.
3. **Must the private key stay on your own servers**, or is the protocol not HTTP (a database, MQTT (Message Queuing Telemetry Transport) over TLS)? Use passthrough: an NLB with a TCP listener on 443.
4. **Just one EC2 instance and no load balancer?** Terminate on the instance itself: httpd with `mod_ssl` and a Let's Encrypt certificate from certbot, renewed by a timer.
5. **Global users?** Terminate at a CDN such as CloudFront, near the user, so the TLS handshake crosses 20 ms instead of 200 ms.

MQTT is a light messaging protocol that devices use.

---

## ⚠️ Critical Mistakes

> ⚠️ **Opening 80 but not 443.** The redirect works, then `https://` hangs. A security group drops the packet silently, so you get a timeout, not an error. Allow inbound TCP 443 on the load balancer.

> ⚠️ **Serving real pages on port 80.** Passwords and cookies travel in plain text. Port 80 should only redirect, and HSTS stops even that first plain request on later visits.

> ⚠️ **Leaving the servers open to the internet.** If port 80 on the servers accepts traffic from anywhere, people can skip the ALB, its HTTPS and its WAF (web application firewall, which filters attacks in requests), and fake `X-Forwarded-For`. Allow the servers' port only from the ALB's security group.

> ⚠️ **Building `http://` links behind the ALB.** The app receives plain HTTP, so it thinks the visitor did too, and creates redirect loops or insecure cookies. Read `X-Forwarded-Proto`.

> ⚠️ **Forgetting certificate renewal on servers.** ACM renews its own certificates. A certificate you installed on a server expires on its date, and every visitor sees a full-page warning. Automate renewal (certbot's timer) and alert 30 days before expiry.

> ⚠️ **Calling it SSL and enabling SSL.** SSL 3.0 and TLS 1.0 and 1.1 are broken. Use a policy that allows only TLS 1.2 and 1.3.

---

## Interview Q&As

**Q: What is SSL termination** ([Baker Hughes, Glassdoor](https://static.glassdoor.com.br/Interview/1-What-is-SSL-termination-2-Making-S3-immutable-so-objects-cannot-be-modified-3-How-to-protect-public-facing-application-QTN_8069567.htm))

A: It is the point where TLS (still called SSL) is decrypted. Usually that is a load balancer or reverse proxy in front of the servers, which holds the certificate, decrypts HTTPS, reads the request and forwards it. In AWS, an ALB with an ACM certificate terminates TLS on port 443 and sends plain HTTP on port 80 to the targets inside the VPC. This buys central certificate management, free renewals, less CPU on servers, and routing by path and host. The last hop is unencrypted, so where rules require it, you re-encrypt to HTTPS targets or pass TLS through an NLB. Say this in the interview: "Termination is where the lock comes off; I put it at the ALB unless compliance needs encryption end to end."

**Q: What is the TCP handshake?** ([ReliaQuest, Glassdoor](https://clear.glassdoor.nl/Interview/What-is-the-TCP-handshake-QTN_5252586.htm))

A: It is the three messages that open a TCP connection. The client sends `SYN` with its starting sequence number, the server answers `SYN-ACK` with its own number and an acknowledgement, and the client sends `ACK`. Both sides now know each other's numbers, which they use to order bytes and detect loss. It costs one round trip before data flows: 200 ms from India to the US. Closing uses `FIN` and `ACK` from each side, and `RST` aborts.

**Q: Describe how SSL/TLS works** ([Smartsheet, Glassdoor](https://www.glassdoor.ie/Interview/Describe-how-SSL-TLS-works-QTN_1766812.htm))

A: After the TCP handshake, the client sends a ClientHello with its TLS versions, ciphers, key-exchange share and the site name (SNI). The server answers with its share, its certificate and a signature made with its private key. The client checks that the certificate chains to a trusted authority, matches the name and is in date. Both sides derive the same symmetric key from the shares without sending it, and all data after that is encrypted and checked for tampering. Asymmetric crypto sets up the key, and fast symmetric crypto carries the data. TLS 1.3 does this in one round trip, TLS 1.2 in two.

**Q: How does SSL work? How do web certificates for HTTPS work?** ([Joyent, Glassdoor](https://www.glassdoor.ie/Interview/How-does-SSL-work-How-do-web-certificates-for-HTTPS-work-QTN_1933859.htm))

A: A certificate binds a public key to a name, signed by a certificate authority. The browser trusts a built-in list of root authorities. A site's certificate is usually signed by an intermediate, which is signed by a root, so the browser checks that chain, the name and the dates. The server proves it owns the certificate by signing the handshake with the private key, which never leaves it (or, with ACM, never leaves AWS). Renewal replaces the certificate before it expires, and ACM does it automatically.

**Q: Describe SSL /TLS and how it is used.** ([Zscaler, Glassdoor](https://clear.glassdoor.nl/Interview/Describe-SSL-TLS-and-how-it-is-used-QTN_7505606.htm))

A: TLS gives privacy, identity and integrity to any TCP connection. It is used for HTTPS on port 443, and also for email, database connections (PostgreSQL and MySQL can require it), and API calls between services (mutual TLS, where the client shows a certificate too). In a system, you decide where it ends: at the edge (CDN or load balancer), at each service, or both.

**Q: Entire process of DNS? HTTP headers and HTTP request and response SSL process Digital Certificates entire process** ([Akamai, Glassdoor](https://clear.glassdoor.nl/Interview/Entire-process-of-DNS-HTTP-headers-and-HTTP-request-and-response-SSL-process-Digital-Certificates-entire-process-QTN_1980806.htm))

A: Start with DNS: the browser checks its cache, then asks a resolver, which asks the root, the `.com` servers and the site's own name servers, and caches the answer for its TTL (time to live). Next comes the TCP handshake to port 443, then the TLS handshake with the certificate check. Then the HTTP request goes out (`GET /orders/42`, with `Host`, `Cookie` and `Accept` headers) and the response comes back (`200 OK`, `Content-Type`, `Cache-Control`). Give the numbers: with DNS cached, 3 round trips to the first byte with TLS 1.3. Then say where TLS ends in your design.

**Q: Why three messages in the handshake, not two?**

A: Each side must send its own starting sequence number and know it arrived. The server combines its `SYN` with its `ACK` of the client's number, so three messages cover both directions. With two, the server wouldn't know the client received its number, and an old delayed `SYN` could open a phantom connection.

**Q: The site works on http:// but hangs on https://. What do you check?**

A: A hang, not an error, points to the network: the security group (or the subnet's network ACL (access control list)) isn't allowing TCP 443, so packets are dropped. Then check that a listener exists on 443 and that `openssl s_client -connect host:443 -servername host` returns the right certificate. If it shows a certificate warning instead, it's the certificate: wrong name, expired, or a missing intermediate.

**Q: After termination, how does the app know the visitor's IP and that they used HTTPS?**

A: From the headers the ALB adds: `X-Forwarded-For` (the client IP) and `X-Forwarded-Proto: https`. The app must trust them only from the load balancer, which is why the servers' security group allows traffic only from the ALB's security group. With NLB passthrough, the server sees the client IP directly.

---

## Related topics

- [OSI Model](/topic/osi-model/?read): the layers TCP, TLS and HTTP live in.
- [AWS Load Balancer Types](/topic/aws-elb-types/?read): ALB vs NLB, and why only an ALB reads requests.
- [Application Load Balancer](/topic/aws-alb/?read): listeners, rules and target groups in depth.
- [AWS VPC](/topic/aws-vpc/?read): subnets and security groups around the load balancer.
- [CDN](/topic/cdn/?read): terminating TLS close to users.

---

## Sources

Checked on 2 January 2027:

- [Listeners for your Network Load Balancers](https://docs.aws.amazon.com/elasticloadbalancing/latest/network/load-balancer-listeners.html): TCP listener on 443 passes encrypted traffic through; TLS listener terminates
- [Create an HTTPS listener for your Application Load Balancer](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/create-https-listener.html): certificates from ACM or IAM, terminating the front-end connection
- [Target groups for your Application Load Balancers](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-target-groups.html): HTTPS to targets, certificates not validated
- [AWS Certificate Manager exportable public certificates](https://docs.aws.amazon.com/acm/latest/userguide/acm-exportable-certificates.html) and [ACM pricing](https://aws.amazon.com/certificate-manager/pricing/)
- [ACM FAQs](https://aws.amazon.com/certificate-manager/faqs/): public certificate validity
- [RFC 9293: Transmission Control Protocol](https://www.rfc-editor.org/rfc/rfc9293) and [RFC 8446: TLS 1.3](https://www.rfc-editor.org/rfc/rfc8446)

---

## Why This Matters

✅ "What happens when you type a URL" and "what is SSL termination" open most DevOps and SRE (site reliability engineering) networking rounds. Naming the handshakes, the ports and the round-trip cost (3 × 200 ms = 600 ms) shows you understand the layers, not just the words.

✅ It's also the first thing that breaks in real deploys: a closed port 443, an expired certificate, or an app that builds `http://` links behind the load balancer. Knowing where TLS ends tells you where to look.
