# Video Conferencing (Zoom-style): Live Video for Many People, With Almost No Delay

> 💡 **TL;DR**: A **video call** lets several people see and hear each other with a delay under about 0.4 seconds. To do that, the browser uses **WebRTC** (web real-time communication: a set of browser features for sending live audio and video) and sends the media over **UDP** (a network protocol that never resends lost packets, so nothing waits). Two separate paths are needed. A small **signaling** path, usually a WebSocket (a long-lived two-way connection to a server), only carries control messages such as "Maya joined" and "here is my network address". The **media path** carries the video. The main design choice is who sends video to whom. In a **mesh**, everyone sends to everyone, which breaks at about 4 people. An **SFU** (selective forwarding unit) is a server that copies each person's video packets to the people who need them, without decoding them. An **MCU** (multipoint control unit) is a server that decodes everything and mixes one picture. Most services use an SFU, with **simulcast** (sending the same camera at three qualities) so each viewer gets the quality their network can take.

## What a video call is, and the problem it solves

Watching a film online is easy for a server: the video is prepared in advance, and a few seconds of buffering is fine. A **call** is the opposite. Nothing can be prepared, because the picture is made right now by a camera. And if the delay passes about 400 ms (a millisecond, ms, is a thousandth of a second), people start talking over each other.

Three problems follow:

1. **Delay.** The video must go from one phone to another in a fraction of a second. A lost packet (a small piece of data on the network) is better skipped than waited for, so a call uses UDP, not TCP (the protocol that resends lost data and so can stall).
2. **Bandwidth.** One person's 720p video (1280 × 720 pixels) takes about 1.5 Mbps (megabits a second). With 25 people, who sends what to whom decides if the call works at all.
3. **Networks you do not control.** People sit behind home routers and company firewalls that hide their address or block UDP. A call must still connect.

## At a glance

| Question | Short answer |
|---|---|
| How do people find each other? | A **signaling server** passes small messages over a WebSocket: who is in the meeting, and how to reach each one |
| What carries the video? | WebRTC media, encrypted with SRTP (secure real-time transport protocol), over UDP |
| Mesh, SFU or MCU? | SFU for almost everything. Mesh only for 2 to 4 people. MCU for very weak devices |
| How does a weak viewer get a lower quality? | **Simulcast**: the sender sends 3 layers, and the SFU picks one per viewer |
| What if a firewall blocks UDP? | A **TURN relay** (traversal using relays around NAT (network address translation: a home router that shares one public address)) copies the media, over TCP port 443 if needed |
| How big can one meeting be? | About 100 people sending; thousands only watching, using a tree of servers or HLS (HTTP live streaming) |
| What dies if a media server crashes? | The meetings on it. Clients reconnect through signaling to a new server in a few seconds |

## The pieces

| Piece | What it is | What it does |
|---|---|---|
| Participant | A browser or phone app | Captures the camera, encodes it, sends it, and decodes what arrives |
| Region Router | GeoDNS (DNS that answers differently by where you are) | Sends each person to the closest data centre |
| Signaling Server | A WebSocket server | Passes join, leave, offers and network addresses. Carries no video |
| Meeting DB | A database | Stores meetings, passwords, who joined, and recordings |
| Room Registry | Redis (a very fast key-value store), see [Redis basics](/?topic=redis-basics&read) | Says which media server holds each room |
| SFU Media Server | A server that forwards packets | Copies each sender's streams to the viewers who need them |
| TURN Relay | A server that copies bytes | Carries the media when no direct path works |
| Peer SFU | An SFU in another region | Gets one copy of each stream across the ocean |
| Recording Worker | A hidden viewer | Receives the streams and saves them in chunks |
| Recording Storage | Object storage, see [Object Storage](/?topic=object-storage&read) | Holds the chunks and the final video file |

## How it works underneath

### 1. Signaling: how two browsers agree to talk

Before any video moves, Maya's browser and the server must agree on three things: which **codecs** (ways to compress video, such as VP8 (a video compression format)) both support, which keys encrypt the media, and which network addresses to use. They write this down as an **SDP** (session description protocol) text block. Maya sends an **offer**; the server sends back an **answer**. Both travel over the signaling WebSocket.

Signaling is deliberately separate from media. It is small, can restart without ending calls, and can be any ordinary web server. The media servers are heavy and must stay up during a call.

### 2. Finding a path: ICE, STUN and TURN

Most devices sit behind a **NAT** (network address translation: a home router that gives many devices one public address). So Maya's laptop only knows its private address, such as 192.168.1.23, which no one outside can reach. **ICE** (interactive connectivity establishment) is the method that tries routes in order:

| Candidate | Where it comes from | When it works |
|---|---|---|
| host | The device's own address, `192.168.1.23` | Both are on the same network |
| srflx (server reflexive) | A **STUN** server (session traversal utilities for NAT) tells the browser its public address, `203.0.113.45:53412` | Most home and mobile networks: a direct UDP path |
| relay | A **TURN** server copies the media for both sides | Strict firewalls that block UDP. Costs bandwidth and adds delay |

STUN is cheap: one tiny question. TURN is costly: it carries the whole video. In real calls roughly 10 to 20% of people need a relay, so TURN servers are sized for that share. A relay offered over TCP port 443 looks like normal web traffic, and passes almost every firewall.

### 3. Who sends video to whom: mesh, SFU, MCU

Take a meeting with n people. Each one sends a 720p video at 1,500 kbps (kilobits a second) plus 40 kbps of audio, so 1,540 kbps ≈ 1.54 Mbps.

| Design | What one person uploads | What one person downloads | Server work | Good for |
|---|---|---|---|---|
| Mesh (peer to peer) | (n − 1) × 1,540 kbps | (n − 1) × 1,540 kbps | None | 2 to 4 people, no servers |
| SFU, no simulcast | 1,540 kbps | tiles × 1,500 + 3 voices × 40 kbps | Copies packets, no decoding | Medium meetings on good networks |
| SFU + simulcast | 2,190 kbps (3 layers + audio) | 1 big tile + thumbnails + 3 voices | Copies packets, no decoding | Almost all meetings |
| MCU | 1,540 kbps | 1,540 kbps (one mixed picture) | n decodes + n encodes per meeting | Old room systems, very weak devices |

For 25 people, mesh needs 24 × 1,540 = 36,960 kbps ≈ 37 Mbps of upload per person, and the laptop must encode 24 copies of its own video. A typical home link uploads about 10 Mbps (an assumed example). So such a link can send 10,000 ÷ 1,540 ≈ 6.5, so 6 copies: a mesh tops out at 7 people on paper, and the laptop's video encoder gives up sooner.

An SFU does not decode anything. It reads only the small packet headers and sends copies. So one server can forward the streams for hundreds of people.

### 4. Simulcast: one sender, three qualities

**Simulcast** means the browser encodes the camera three times at once:

| Layer | Resolution | Bit rate | Used for |
|---|---|---|---|
| `h` | 720p (1280 × 720) | 1,500 kbps | The active speaker, shown big |
| `m` | 360p (640 × 360) | 500 kbps | A medium tile |
| `l` | 180p (320 × 180) | 150 kbps | Thumbnails |

The sender uploads 1,500 + 500 + 150 + 40 (audio) = 2,190 kbps ≈ 2.19 Mbps, whatever the meeting size. The SFU gives each viewer one layer of each sender. In a gallery of 16 tiles, the viewer receives 1 big tile at 1,500, 15 thumbnails at 150 and 3 voices at 40: 1,500 + 2,250 + 120 = 3,870 kbps ≈ 3.87 Mbps. Without simulcast the same viewer would receive 16 × 1,500 + 120 = 24,120 kbps ≈ 24 Mbps.

The big benefit: when Ravi's Wi-Fi gets bad, the SFU moves only Ravi to a lower layer. Everyone else keeps their quality. Without simulcast, the sender would have to lower its quality for everyone, or Ravi would freeze.

### 5. Last-N audio

In a meeting of 100, only about 1 to 3 people speak at once. The SFU keeps a running loudness value for each sender and forwards only the **3 loudest voices** (called last-N). A viewer downloads 3 × 40 = 120 kbps of audio, not 99 × 40 = 3,960 kbps.

### 6. Rooms and servers

A room lives on one SFU, which makes it simple: no network hops between the people in it. The Room Registry stores `room:<code> → sfu id`. The `SET … NX` command (set only if the key does not exist yet) means two people joining at the same moment cannot create two rooms. New rooms go to the SFU with the lowest load.

When a meeting spans regions, each person connects to the nearest SFU, and the SFUs form a **cascade**: one copy of each stream crosses the ocean, instead of a copy for every far-away viewer. This also cuts the round trip for everybody.

### 7. Packet loss, delay and sync

- **NACK** (negative acknowledgement): the receiver asks the sender to resend one missed packet. Fine for small losses on a short path.
- **FEC** (forward error correction): the sender adds extra repair data, so a lost packet can be rebuilt without asking.
- **Bandwidth estimation**: the receiver reports how fast packets arrive; the sender or SFU lowers the rate before a queue builds up.
- **Jitter buffer**: the receiver holds packets for a few tens of milliseconds, puts them in order, and plays them evenly.
- **Audio and video sync**: RTP (real-time transport protocol, the packet format of media) timestamps let the receiver play lip movement and voice together. Audio has priority: when the network is bad, drop video quality first.

### 8. Recording

A **Recording Worker** joins the room as a hidden viewer, receives the streams from the SFU, and writes them in 4-second chunks to Recording Storage. After the meeting, a job stitches the chunks into one MP4 file (a common video file format). A 45-minute meeting is 45 × 60 ÷ 4 = 675 chunks per stream. Because the worker is just another viewer, recording never slows the call.

## Worked example: Maya joins a meeting of 25

| Step | What happens | Number |
|---|---|---|
| 1 | Maya opens `meet.example.com/482-193-7765`. GeoDNS sends her to Dublin | `eu-west` |
| 2 | Her browser opens a WebSocket to a Signaling Server and sends `join` | 1 small message |
| 3 | The Signaling Server checks the Meeting DB, then asks the Room Registry for the room | `sfu-eu-3` |
| 4 | Offer and answer swap through signaling. ICE finds a direct UDP path through STUN | `typ srflx 203.0.113.45:53412` |
| 5 | Maya uploads 3 layers + audio to `sfu-eu-3` | 2,190 kbps |
| 6 | `sfu-eu-3` sends her 1 big tile, 15 thumbnails and 3 voices | 3,870 kbps |
| 7 | Ravi's network drops to 600 kbps. The SFU moves his big tile from 720p to 360p | only Ravi changes |
| 8 | Priya in Mumbai joins. She connects to `sfu-ap-2`, which gets one copy of each stream from `sfu-eu-3` | 1 copy per sender across the ocean |

Check the server side: 1,000 such meetings are 25,000 viewers × 3,870 kbps = 96,750,000 kbps ≈ 96.75 Gbps. If one media server can send 5 Gbps (a 10 Gbps network card, half of it usable; an assumption), that needs 96.75 ÷ 5 = 19.35, so 20 servers.

## Capacity estimates

An example with 1 million people in calls at the same moment, in meetings of 5 people on average (so 200k meetings):

| Quantity | Working | Result |
|---|---|---|
| One person sends | 1,500 + 500 + 150 + 40 | 2,190 kbps ≈ 2.19 Mbps |
| One person receives | 1,500 + 3 × 150 + 3 × 40 | 2,070 kbps ≈ 2.07 Mbps |
| Into the media servers | 1 million × 2.19 Mbps | 2.19 Tbps (terabits a second) |
| Out of the media servers | 1 million × 2.07 Mbps | 2.07 Tbps |
| Media servers | 2,190 Gbps ÷ 5 Gbps per server | 438; with 30% spare, about 570 |
| TURN load (15% need it) | 150k people × (2.19 + 2.07) Mbps | about 639 Gbps, so about 128 relays |

These are rough: real servers are limited by CPU and packet rate as well as by the network card. The point is the shape: media servers scale with people, not with meetings, and the network, not the CPU, is the first limit for an SFU.

## What it costs and where it stops

- **An SFU server's limit** is mostly its network card and its packet rate. Roughly 5 Gbps usable at the assumption above, which is about 1,300 viewers of 3.87 Mbps each.
- **Mesh** stops at 4 people. **MCU** stops at its CPU: every meeting needs n decodes and n encodes, and the extra decode and encode adds delay.
- **One meeting, many viewers.** A meeting where 1,000 people only watch is cheaper as a live stream (HLS: the video is cut into short files that a CDN (content delivery network: servers close to viewers) serves): a few seconds of delay, but no per-viewer server work. See the [CDN](/?topic=cdn&read) topic.
- **TURN** costs real money: every relayed byte crosses your network twice.
- **Browsers limit the work**: a laptop can decode about 16 to 25 small tiles at once. Gallery views show a page of tiles, not everyone.

## How to choose

| If the meeting… | Use |
|---|---|
| Has 2 people | Direct peer to peer. Cheapest; use a relay only if it fails |
| Has 3 or 4 people, and you want no servers | Mesh, with a low bit rate |
| Has 5 to 100 people who all may speak | An SFU with simulcast and last-N audio |
| Has people on old room systems or phones that decode badly | An MCU for those people, an SFU for the rest |
| Has thousands who only watch | SFU for presenters, HLS or a tree of SFUs for viewers |
| Spans continents | A cascade of SFUs, one per region |
| Is in a company with strict firewalls | TURN over TCP port 443 as the fallback |

## ⚠️ Critical Mistakes

- **Using a mesh past 4 people.** Upload grows with n − 1. At 25 people it is 37 Mbps each. Use an SFU.
- **Sending video through the signaling server.** It is a normal web server and will fall over. Signaling carries control messages only.
- **Using TCP for media.** One lost packet then blocks everything behind it, so delay grows. Use UDP, and TCP only as a relay fallback.
- **No TURN server.** Calls fail for people behind strict firewalls, usually your biggest customers. Always offer one, over TCP 443.
- **No simulcast.** One weak viewer then forces a poor choice: lower everyone's quality, or let that viewer freeze.
- **Forwarding every voice.** In a meeting of 100, mixing 99 voices is noise and 3,960 kbps. Forward the 3 loudest.
- **Splitting one meeting across random servers.** Every hop adds delay. Keep a room on one SFU, and cascade only for distance or size.
- **Treating a media server crash as rare.** It will happen. Clients must reconnect on their own through signaling, and rejoin within a few seconds.
- **Recording by mixing on the SFU.** It adds load to the live call. Use a separate hidden viewer.

## Interview Q&As

Reports of this question being asked at specific companies: my search found guides and Glassdoor-style reports that name Zoom's own interviews, but I could not open a candidate report that quotes the question, so no company is named here. Candidates describe the question as "Design a video conferencing system (Zoom, Google Meet)".

**Q: Design a video conferencing system like Zoom**

A: Start with requirements: join by link, audio and video under 400 ms delay, 2 to 100 people, screen share, recording, works behind firewalls. Then draw the two paths: a signaling WebSocket for control, and a UDP media path through an SFU. Say the key sentence: "mesh costs each person n − 1 uploads, an MCU costs the server n decodes and n encodes, so I use an SFU with simulcast". Then give numbers: 2.19 Mbps up and 3.87 Mbps down for a 25-person gallery, so 1,000 meetings need about 20 servers at 5 Gbps each. Finish with TURN, cascade and failure.

**Q: Why UDP and not TCP?**

A: TCP guarantees delivery by resending lost data and holding back everything behind it. For a call that is the wrong choice: a resent frame arrives late and is useless. UDP just delivers what arrives, and the application decides what to do about losses (skip, NACK, FEC). Say: "late is the same as lost for live video". Use TCP only for the signaling channel and as a TURN fallback.

**Q: Mesh, SFU or MCU, and why?**

A: Mesh: no servers but upload grows with n − 1, so 25 people need 37 Mbps each. MCU: one stream each way for the viewer, but the server decodes and re-encodes n videos per meeting, which is expensive and adds delay. SFU: each person uploads once (or three layers with simulcast), and the server only copies packets. Pick the SFU, and name the one case for an MCU: weak or old devices.

**Q: What are STUN and TURN, and when is each used?**

A: Devices behind a NAT do not know their public address. A STUN server tells them, with one tiny reply, and then a direct UDP path often works. A TURN server is a relay used when a firewall blocks the direct path: it carries all the media. About 10 to 20% of calls need it. At 639 Gbps for 150k people, that is about 128 servers, so it is a real cost. Mention TURN over TCP port 443.

**Q: What is simulcast and why does it matter?**

A: The sender encodes its camera at three qualities at once (720p, 360p, 180p: 1,500, 500 and 150 kbps). The SFU picks one layer per viewer. When one viewer's network gets worse, the SFU lowers just that viewer. Costs the sender 2.19 Mbps instead of 1.54, and gives each viewer a thumbnail for 150 kbps instead of 1,500.

**Q: How do you handle 1,000 people in one meeting?**

A: Only a few send; most watch. Give the senders to a few SFUs and fan out through a tree: the first SFU sends one copy of each stream to a second layer of SFUs, and each of those serves a few hundred viewers. For viewers who only watch, HLS through a CDN scales further, at the cost of 3 to 10 seconds of delay. Show 16 tiles at most, and last-N audio.

**Q: What happens when a media server crashes mid-call?**

A: The meetings on it drop. Clients notice that no packets arrive (within about 2 seconds), reconnect to signaling, ask the Room Registry for the room (which now has no live SFU), get a new one, and rejoin. Keep meeting state (who is in it, who is muted) in the Meeting DB or Redis, not in the media server. Say that the media itself is not saved.

**Q: How would you test it?**

A: Use a network emulator to add loss (2%, 10%), delay (100 ms, 300 ms) and a bandwidth cap (500 kbps) to one client, and check that the SFU lowers that client's layer and nobody else's. Run bots that join with fake cameras to load a server until packet rate or CPU peaks, then divide to find the people per server. Test a firewall that blocks UDP, to prove TURN over TCP 443 works. Kill an SFU and measure the time to rejoin.

## Related topics

- [Chat System](/?topic=chat-system&read): the same WebSocket and presence ideas, for messages.
- [Scaling WebSockets](/?topic=websocket-scaling&read): how the signaling servers hold many connections.
- [CDN](/?topic=cdn&read): how to serve a large audience that only watches.
- [Video Streaming (YouTube-style)](/?topic=video-streaming&read): one-way video, and how it differs from calls.
- [Distributed Cache](/?topic=distributed-cache&read): the Redis idea behind the Room Registry.
- [Object Storage](/?topic=object-storage&read): where recordings live.

## Sources

- WebRTC: [W3C WebRTC specification](https://www.w3.org/TR/webrtc/) and [RFC 8445: Interactive Connectivity Establishment](https://www.rfc-editor.org/rfc/rfc8445) (the ICE candidate types)
- [RFC 8489: STUN](https://www.rfc-editor.org/rfc/rfc8489) and [RFC 8656: TURN](https://www.rfc-editor.org/rfc/rfc8656)
- MDN: [Using WebRTC simulcast, `sendEncodings`](https://developer.mozilla.org/en-US/docs/Web/API/RTCPeerConnection/addTransceiver)
- WebRTC.org: [Getting started with WebRTC](https://webrtc.org/getting-started/overview)
- Bit rates (1,500, 500 and 150 kbps) and the 5 Gbps server are round example values chosen for this note, not vendor figures; check your own codec settings and hardware.

## Why This Matters

"Design Zoom" packs many ideas into one question: real-time delivery, UDP against TCP, NAT traversal, server-side forwarding against mixing, adaptive quality, regions and failure. A weak answer is "the clients connect to a server with WebSockets and send video". A strong answer separates signaling from media, explains why mesh fails with a number, chooses an SFU, adds simulcast so a weak viewer does not hurt others, and plans for TURN and server crashes. The same ideas show up in live classrooms, telemedicine, game voice chat and remote support tools.
