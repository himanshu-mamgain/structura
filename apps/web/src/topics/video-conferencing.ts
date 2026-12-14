import type { Trace } from '@structura/shared'
import { shortNumber } from '../learn/numbers'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// Video conferencing: many people send live video to each other with under half a second of delay.
// The simulator works out, for the design you pick, how much each person must upload and download,
// whether a normal home connection copes, and how many media servers a meeting size needs.

// Bit rates in kilobits a second (kbps). Typical WebRTC values.
const HIGH = 1500 // 720p video
const MID = 500 // 360p video
const LOW = 150 // 180p video: a thumbnail
const AUDIO = 40 // Opus speech
const UPLINK = 10_000 // a typical home upload link: 10 Mbps (assumed)
const DOWNLINK = 50_000 // a typical home download link: 50 Mbps (assumed)
const NIC_GBPS = 5 // one media server: a 10 Gbps network card, half of it usable (assumed)
const MAX_TILES = 16 // the gallery shows at most 16 other people
const LAST_N = 3 // the server forwards the audio of the 3 loudest speakers only

const mbps = (kbps: number) => `${Number((kbps / 1000).toFixed(2))} Mbps`

const MODELS = ['Mesh (peer to peer)', 'SFU (server forwards)', 'MCU (server mixes)']

const simulator: Simulator = {
  fields: [
    { id: 'model', label: 'How media flows', options: MODELS },
    { id: 'people', label: 'People in one meeting', options: ['4', '25', '100'] },
    { id: 'simulcast', label: 'Simulcast (3 quality layers)', options: ['On', 'Off'] },
    { id: 'network', label: 'Network', options: ['Open internet', 'Strict firewall (TURN relay)'] },
    { id: 'meetings', label: 'Meetings at the same time', options: ['1', '1k'] },
  ],
  defaults: { model: MODELS[1], people: '25', simulcast: 'On', network: 'Open internet', meetings: '1k' },
  run({ model, people, simulcast, network, meetings }) {
    const n = Number(people) === 4 ? 4 : Number(people) === 100 ? 100 : 25
    const m = meetings === '1k' ? 1000 : 1
    const kind = MODELS.indexOf(model) === 0 ? 'mesh' : MODELS.indexOf(model) === 2 ? 'mcu' : 'sfu'
    const sim = simulcast === 'On' && kind === 'sfu'
    const tcp = network.startsWith('Strict')
    const tiles = Math.min(n - 1, MAX_TILES)
    const audio = Math.min(n - 1, LAST_N)

    // What one person sends and receives, in kbps.
    let up = 0
    let down = 0
    let upText = ''
    let downText = ''
    if (kind === 'mesh') {
      up = (n - 1) * (HIGH + AUDIO)
      down = up
      upText = `${n - 1} copies × ${HIGH + AUDIO} kbps`
      downText = upText
    } else if (kind === 'sfu') {
      up = sim ? HIGH + MID + LOW + AUDIO : HIGH + AUDIO
      upText = sim ? `${HIGH} + ${MID} + ${LOW} (3 layers) + ${AUDIO} audio` : `1 stream: ${HIGH} + ${AUDIO} audio`
      down = sim ? HIGH + (tiles - 1) * LOW + audio * AUDIO : tiles * HIGH + audio * AUDIO
      downText = sim
        ? `1 big tile ${HIGH} + ${tiles - 1} thumbnails × ${LOW} + ${audio} voices × ${AUDIO}`
        : `${tiles} tiles × ${HIGH} + ${audio} voices × ${AUDIO}`
    } else {
      up = HIGH + AUDIO
      down = HIGH + AUDIO
      upText = `1 stream: ${HIGH} + ${AUDIO} audio`
      downText = `1 mixed picture ${HIGH} + 1 mixed sound ${AUDIO}`
    }

    const fitsUp = up <= UPLINK
    const fitsDown = down <= DOWNLINK
    const serverGbps = kind === 'mesh' ? 0 : (m * n * down) / 1e6 // kbps → Gbps
    const mediaServers = kind === 'mesh' ? 0 : Math.ceil(serverGbps / NIC_GBPS)
    const turnGbps = tcp ? (m * n * (up + down)) / 1e6 : 0
    const turnServers = Math.ceil(turnGbps / NIC_GBPS)

    const steps: Trace['steps'] = [
      {
        text: `Maya opens the meeting link. Her browser asks a Region Router (GeoDNS, which answers with the closest data centre) where to connect, then opens a WebSocket to a Signaling Server there. Signaling only carries small control messages: who joined, and how to connect. It never carries video.`,
        nodes: ['Participant', 'Region Router', 'Signaling Server'],
        data: `GET meet.example.com → eu-west (Dublin)\nWSS wss://eu-west.meet.example.com/signal\n→ { "type": "join", "meeting": "482-193-7765", "name": "Maya" }`,
      },
      {
        text:
          kind === 'mesh'
            ? `The Signaling Server checks the meeting in the Meeting DB (does it exist, is it started, does the password match). In a mesh there is no media server to choose, so it only sends Maya the list of the ${n - 1} people already there, so her browser can call each of them.`
            : `The Signaling Server checks the meeting in the Meeting DB (does it exist, is it started, does the password match) and asks the Room Registry which media server holds this room. If none does, it picks the least busy SFU Media Server and records it. Everyone in the meeting must end up on the same server (or on servers that talk to each other).`,
        nodes: kind === 'mesh' ? ['Signaling Server', 'Meeting DB'] : ['Signaling Server', 'Meeting DB', 'Room Registry', 'SFU Media Server'],
        data:
          kind === 'mesh'
            ? `SELECT status, password_hash FROM meetings WHERE join_code = '482-193-7765'\n→ status = live\npeers: ${n - 1} people to connect to`
            : `SELECT status, password_hash FROM meetings WHERE join_code = '482-193-7765'\n→ status = live\nGET room:482-193-7765 → sfu-eu-3.meet.example.com (${n} people so far)`,
      },
      {
        text: tcp
          ? `Maya sits behind a strict office firewall that blocks UDP, the fast protocol video uses. Her browser gathers ICE candidates (possible network routes). The direct one fails and the STUN guess (her public address) fails too, so only the relay route works: the TURN Relay, reached over TCP on port 443, which looks like normal web traffic.`
          : `Her browser and the server swap an SDP offer and answer (a text description of codecs, keys and addresses) through signaling, and gather ICE candidates (possible network routes). A STUN server tells her browser its public address, so a direct UDP path to the server works and no relay is needed.`,
        nodes: tcp ? ['Participant', 'Signaling Server', 'TURN Relay'] : ['Participant', 'Signaling Server', kind === 'mesh' ? 'Other Participants' : 'SFU Media Server'],
        data: tcp
          ? `candidate:1 udp typ host 192.168.1.23:53412 → blocked\ncandidate:2 udp typ srflx 203.0.113.45:53412 → blocked\ncandidate:3 tcp typ relay 198.51.100.7:443 → connected (TURN)`
          : `candidate:842163049 1 udp 1677729535 203.0.113.45 53412 typ srflx raddr 192.168.1.23 rport 53412\nICE state: checking → connected (direct UDP)`,
      },
    ]

    if (kind === 'mesh') {
      steps.push({
        text: `In a mesh there is no media server. Maya sends her own video to every other person directly: ${n - 1} separate copies, each encoded and sent on its own. Each of the ${n - 1} others does the same, so she also receives ${n - 1} streams.`,
        nodes: ['Participant', 'Other Participants'],
        data: `upload   = ${upText} = ${shortNumber(up)} kbps = ${mbps(up)}\ndownload = ${downText} = ${shortNumber(down)} kbps = ${mbps(down)}\nconnections per person: ${n - 1}; in the whole meeting: ${(n * (n - 1)) / 2}`,
      })
      steps.push({
        text: fitsUp && fitsDown
          ? `A typical home link uploads ${mbps(UPLINK)} and downloads ${mbps(DOWNLINK)}. ${mbps(up)} each way fits, but only because the meeting is small. Every person added costs every other person another ${HIGH + AUDIO} kbps of upload.`
          : `A typical home link uploads ${mbps(UPLINK)}. Maya needs ${mbps(up)}, which is ${Number((up / UPLINK).toFixed(1))} times what her link can send, and her laptop also has to encode ${n - 1} copies of her video. The call stutters and then drops. Mesh works for 2 to 4 people, not for ${n}.`,
        nodes: ['Participant', 'Other Participants'],
        data: `${mbps(up)} needed vs ${mbps(UPLINK)} available upload → ${fitsUp ? 'fits' : 'DOES NOT FIT'}\n${mbps(down)} needed vs ${mbps(DOWNLINK)} available download → ${fitsDown ? 'fits' : 'DOES NOT FIT'}`,
      })
    } else if (kind === 'sfu') {
      steps.push({
        text: sim
          ? `Maya's browser sends her camera three times at once, at 720p, 360p and 180p. This is simulcast. It costs her ${mbps(up)} of upload, which is more than one stream but fixed no matter how big the meeting is. The SFU (selective forwarding unit) receives all three layers and does not decode them.`
          : `Maya's browser sends her camera once, at 720p, plus her audio: ${mbps(up)} of upload. The SFU (selective forwarding unit) receives it and does not decode it. It only reads the packet headers and copies the packets to whoever needs them.`,
        nodes: ['Participant', 'SFU Media Server'],
        data: `upload = ${upText}\n      = ${shortNumber(up)} kbps = ${mbps(up)}\nSFU CPU: copies packets, no decoding or encoding`,
      })
      steps.push({
        text: sim
          ? `For each viewer, the SFU picks one layer of each sender. The speaker gets the 720p layer; everyone else shows as a 180p thumbnail. Each person receives ${tiles} tiles, but only ${mbps(down)}: 1 × ${HIGH} + ${tiles - 1} × ${LOW} + ${audio} voices × ${AUDIO} kbps. It also forwards only the ${audio} loudest voices (last-N), not all ${n - 1}.`
          : `With no simulcast, the SFU has one quality per sender, so each viewer receives all ${tiles} visible tiles at 720p, ${tiles} × ${HIGH} + ${audio} voices × ${AUDIO} kbps = ${mbps(down)}. ${fitsDown ? 'It still fits a home link.' : 'That is more than a home link can download.'} One person on a weak phone would have to receive the same heavy streams as everyone else, or drop out.`,
        nodes: ['SFU Media Server', 'Other Participants'],
        data: `download = ${downText}\n         = ${shortNumber(down)} kbps = ${mbps(down)}\n${mbps(down)} vs ${mbps(DOWNLINK)} available → ${fitsDown ? 'fits' : 'DOES NOT FIT'}`,
      })
      steps.push({
        text: `The SFU also runs a bandwidth estimate for every viewer (from receiver reports). When one viewer's network gets worse, the SFU switches only that viewer to a lower layer; nobody else is affected. ${sim ? 'This is the main reason simulcast exists.' : 'Without simulcast this is impossible: there is no lower layer to switch to, so the viewer freezes.'}`,
        nodes: ['SFU Media Server', 'Other Participants'],
        data: sim
          ? `viewer "Ravi" estimate: 2.4 Mbps → 1 big tile (${HIGH}) fits\nviewer "Ravi" estimate drops to 600 kbps → big tile moves to the ${MID} layer\nother viewers: unchanged`
          : `viewer "Ravi" estimate drops to 600 kbps\nonly layer available: ${HIGH} kbps → video freezes (no lower layer)`,
      })
      steps.push({
        text: `People from Mumbai and Frankfurt join the same meeting. Each connects to the nearest SFU. The two SFU Media Servers become a cascade: the Peer SFU sends one copy of each stream across the ocean, instead of every far-away viewer pulling its own copy. Round trips stay short, and long-distance bandwidth grows with the number of senders, not viewers.`,
        nodes: ['SFU Media Server', 'Peer SFU', 'Other Participants'],
        data: `sfu-eu-3 ⇄ sfu-ap-2: 1 copy per sender (${sim ? up : HIGH + AUDIO} kbps each)\nlocal viewers in each region pull from their own SFU`,
      })
    } else {
      steps.push({
        text: `In an MCU (multipoint control unit), the server does the mixing. Maya uploads one stream (${mbps(up)}). The server decodes every sender's video, draws all the pictures into one gallery picture and encodes it again, separately for each viewer, because each viewer's layout differs.`,
        nodes: ['Participant', 'SFU Media Server'],
        data: `server work per meeting: ${n} decodes + ${n} encodes\nupload = ${upText} = ${mbps(up)}`,
      })
      steps.push({
        text: `Each viewer receives exactly one video and one audio stream: ${mbps(down)}. That is the best case for weak devices and old room systems. The price is on the server: CPU for ${n} decodes and ${n} encodes for every meeting, extra delay from decoding and encoding, and layouts that cannot be changed by the viewer.`,
        nodes: ['SFU Media Server', 'Other Participants'],
        data: `download = ${downText} = ${mbps(down)}\nCPU is the limit, not the network card`,
      })
    }

    if (tcp) {
      steps.push({
        text: `Behind the firewall, everything of Maya's goes through the TURN Relay, which copies bytes between her and the server. Her ${mbps(up)} up and ${mbps(down)} down both cross it. If every one of the ${shortNumber(m * n)} people were behind a firewall, the relays would carry ${Number(turnGbps.toFixed(2))} Gbps, which needs ${turnServers} relay server${turnServers === 1 ? '' : 's'} at ${NIC_GBPS} Gbps each. Relay is the last resort, since it costs bandwidth and adds delay. About 10 to 20% of real calls need it.`,
        nodes: ['Participant', 'TURN Relay', kind === 'mesh' ? 'Other Participants' : 'SFU Media Server'],
        data: `TURN load = ${shortNumber(m * n)} people × (${shortNumber(up)} up + ${shortNumber(down)} down) kbps\n          = ${Number(turnGbps.toFixed(2))} Gbps → ${turnServers} relay server(s)`,
      })
    }

    if (kind !== 'mesh') {
      steps.push({
        text: `Capacity. ${shortNumber(m)} meeting${m === 1 ? '' : 's'} of ${n} people means ${shortNumber(m * n)} viewers, each receiving ${mbps(down)}. The server side sends ${shortNumber(m * n)} × ${shortNumber(down)} kbps = ${Number(serverGbps.toFixed(2))} Gbps. At ${NIC_GBPS} Gbps per media server that is ${mediaServers} server${mediaServers === 1 ? '' : 's'}. Meetings are never split across servers more than needed, since a meeting on one server is the simplest to run.`,
        nodes: ['SFU Media Server', 'Room Registry'],
        data: `${shortNumber(m * n)} × ${shortNumber(down)} kbps = ${Number(serverGbps.toFixed(2))} Gbps\n${Number(serverGbps.toFixed(2))} ÷ ${NIC_GBPS} Gbps per server → ${mediaServers} media server(s)`,
      })
    }

    steps.push({
      text: `Recording. The host presses Record. A Recording Worker joins the meeting as a hidden participant, receives the streams from the SFU Media Server like any viewer, and writes them in short chunks to Recording Storage. After the meeting a job joins the chunks into one MP4. The call itself is never slowed, because recording is just one more viewer.`,
      nodes: ['SFU Media Server', 'Recording Worker', 'Recording Storage'],
      data: `rec_71c2/chunk-000001.webm … chunk-000${Math.ceil(2700 / 4)}.webm (4 s each, 45 min meeting)\nstitch → rec_71c2.mp4`,
    })

    const verdict =
      kind === 'mesh'
        ? `${n} people: ${mbps(up)} up per person → ${fitsUp ? 'fits' : 'too much'}`
        : `${n} people, ${kind.toUpperCase()}${sim ? ' + simulcast' : ''}: ${mbps(up)} up, ${mbps(down)} down per person → ${fitsUp && fitsDown ? 'fits' : 'too much'}, ${mediaServers} media server${mediaServers === 1 ? '' : 's'} for ${shortNumber(m)} meeting${m === 1 ? '' : 's'}`
    return { input: `${model}, ${n} people, simulcast ${sim ? 'on' : 'off'}${kind === 'sfu' ? '' : ' (not used)'}, ${network.toLowerCase()}, ${shortNumber(m)} meeting${m === 1 ? '' : 's'} → ${verdict}`, steps }
  },
}

export const videoConferencing: StaticTopic = {
  kind: 'static',
  difficulty: 'Advanced',
  id: 'video-conferencing',
  title: 'Video Conferencing (Zoom-style)',
  blurb: 'How live video calls work: WebRTC, signaling, SFU vs MCU vs mesh, simulcast and TURN relays',
  guides: ['shortlong-polling-sse-websocket', 'top-4-most-popular-use-cases-for-udp', 'primer-latency-vs-throughput', 'live-streaming-explained'],
  takeaways: [
    'A call needs two paths: a small signaling path (WebSocket) to set it up, and a fast media path (UDP, using WebRTC) that carries the video.',
    'Mesh (everyone sends to everyone) breaks past about 4 people: each person uploads n − 1 copies of their video.',
    'An SFU forwards packets without decoding them, so each person uploads once and the server does little CPU work. It is the standard design.',
    'Simulcast sends three quality layers, so the SFU can give each viewer the layer their network can take, without touching anyone else.',
    'Most calls connect directly after a STUN lookup; a TURN relay is the last resort for strict firewalls, and costs bandwidth.',
    'An MCU mixes everything on the server: easiest for weak devices, but it costs CPU, delay and flexibility, so it is rare today.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [],
    nodes: [
      { id: 'participant', label: 'Participant', shape: 'ellipse', color: 'blue', group: null },
      { id: 'router', label: 'Region Router', shape: 'rectangle', color: 'violet', group: null },
      { id: 'signaling', label: 'Signaling Server', shape: 'rectangle', color: 'violet', group: null },
      { id: 'meetingdb', label: 'Meeting DB', shape: 'rectangle', color: 'green', group: null },
      { id: 'registry', label: 'Room Registry', shape: 'rectangle', color: 'red', group: null },
      { id: 'sfu', label: 'SFU Media Server', shape: 'rectangle', color: 'violet', group: null },
      { id: 'turn', label: 'TURN Relay', shape: 'rectangle', color: 'violet', group: null },
      { id: 'others', label: 'Other Participants', shape: 'ellipse', color: 'blue', group: null },
      { id: 'peer', label: 'Peer SFU', shape: 'rectangle', color: 'violet', group: null },
      { id: 'recorder', label: 'Recording Worker', shape: 'rectangle', color: 'orange', group: null },
      { id: 'storage', label: 'Recording Storage', shape: 'rectangle', color: 'green', group: null },
    ],
    edges: [
      { from: 'participant', to: 'router', label: 'find the nearest region', dashed: false },
      { from: 'router', to: 'signaling', label: 'WebSocket', dashed: false },
      { from: 'signaling', to: 'meetingdb', label: 'check meeting and password', dashed: false },
      { from: 'signaling', to: 'registry', label: 'which SFU hosts the room?', dashed: false },
      { from: 'signaling', to: 'sfu', label: 'create room, pass offer', dashed: true },
      { from: 'participant', to: 'sfu', label: 'media over UDP (SRTP)', dashed: false },
      { from: 'participant', to: 'turn', label: 'if UDP is blocked', dashed: true },
      { from: 'turn', to: 'sfu', label: 'relayed media', dashed: true },
      { from: 'sfu', to: 'others', label: 'forward selected streams', dashed: false },
      { from: 'sfu', to: 'peer', label: 'cascade to another region', dashed: true },
      { from: 'sfu', to: 'recorder', label: 'copy of the streams', dashed: true },
      { from: 'recorder', to: 'storage', label: 'write chunks', dashed: false },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'meetings',
        name: 'meetings',
        columns: [
          { name: 'meeting_id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'join_code', type: 'text', pk: false, fk: null, nullable: false, unique: true },
          { name: 'host_id', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'password_hash', type: 'text', pk: false, fk: null, nullable: true, unique: false },
          { name: 'scheduled_at', type: 'timestamptz', pk: false, fk: null, nullable: true, unique: false },
          { name: 'status', type: 'text', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(join_code) unique: the link people click'],
      },
      {
        id: 'participants',
        name: 'participants',
        columns: [
          { name: 'session_id', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'meeting_id', type: 'bigint', pk: false, fk: 'meetings.meeting_id', nullable: false, unique: false },
          { name: 'user_id', type: 'bigint', pk: false, fk: null, nullable: true, unique: false },
          { name: 'sfu_id', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'joined_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
          { name: 'left_at', type: 'timestamptz', pk: false, fk: null, nullable: true, unique: false },
        ],
        indexes: ['(meeting_id, left_at) who is in the meeting now'],
      },
      {
        id: 'recordings',
        name: 'recordings',
        columns: [
          { name: 'recording_id', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'meeting_id', type: 'bigint', pk: false, fk: 'meetings.meeting_id', nullable: false, unique: false },
          { name: 'object_prefix', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'started_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
          { name: 'duration_s', type: 'int', pk: false, fk: null, nullable: true, unique: false },
          { name: 'status', type: 'text', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(meeting_id)'],
      },
    ],
    relations: [
      { from: 'meetings', to: 'participants', kind: 'one-to-many', label: 'has' },
      { from: 'meetings', to: 'recordings', kind: 'one-to-many', label: 'is recorded as' },
    ],
  },
  explanation: {
    title: 'Video Conferencing (Zoom-style)',
    summary:
      'A video call lets many people see and hear each other with a delay under half a second. It uses two paths: a small control path (signaling) to set the call up, and a fast media path over UDP that carries the video. The main design choice is who sends video to whom: everyone to everyone (mesh), through a server that forwards packets (SFU), or through a server that mixes one picture (MCU). Most services use an SFU, with simulcast to give each viewer a quality that fits their network.',
    sections: [
      {
        heading: 'Overview',
        body: 'A video call is different from watching a video. In streaming, a few seconds of delay is fine, and the video is prepared in advance. In a call, people talk over each other if the delay is above about 400 ms, so media must travel fast and cannot wait for lost packets.\n\nThat is why calls use WebRTC (web real-time communication), a set of browser features for sending audio and video, and send it over UDP (a protocol that does not resend lost packets), not TCP. A lost video frame is better skipped than shown late.\n\nA WebSocket carries control messages only ("Maya joined", "here is my network address"). This is called signaling. It never carries video.',
      },
      {
        heading: 'Requirements',
        body: '- Create, schedule and join a meeting from a link, with an optional password.\n- Audio and video with a delay under about 400 ms, for 2 to 100 people in one meeting.\n- Screen sharing, mute and a speaker view.\n- Works behind home routers and office firewalls.\n- Quality adapts to each person\'s network, and one weak connection does not hurt others.\n- Optional recording.\n- Not required here: chat, whiteboards and AI captions.',
      },
      {
        heading: 'Capacity estimates',
        body: 'An example with 1 million people in calls at the same moment, in meetings of 5 people on average (200k meetings).\n- One person sends 1,500 + 500 + 150 kbps (three video layers) + 40 kbps of audio = 2,190 kbps ≈ 2.19 Mbps.\n- One person receives 1 big tile at 1,500 kbps, 3 thumbnails at 150 kbps and 3 voices at 40 kbps: 1,500 + 450 + 120 = 2,070 kbps ≈ 2.07 Mbps.\n- Into the media servers: 1 million × 2.19 Mbps = 2.19 Tbps. Out: 1 million × 2.07 Mbps = 2.07 Tbps.\n- At 5 Gbps of usable network per server, the incoming 2.19 Tbps needs 2,190 ÷ 5 = 438 servers. Add about 30% for spare room: about 570 servers.\n- Relay: if 15% of people need TURN, the relays carry 150k × (2.19 + 2.07) Mbps ≈ 639 Gbps, about 128 relay servers.',
      },
      {
        heading: 'Step by step',
        body: '1. The Participant opens the meeting link; the Region Router sends them to the nearest region.\n2. The Participant opens a WebSocket to a Signaling Server.\n3. The Signaling Server checks the Meeting DB for the meeting and password.\n4. The Signaling Server asks the Room Registry which SFU Media Server holds the room, and creates the room if there is none.\n5. The Participant and the SFU Media Server swap an offer and answer, and test network routes (ICE).\n6. If UDP is blocked, the media goes through the TURN Relay.\n7. The Participant sends video once (or in three layers) to the SFU Media Server.\n8. The SFU Media Server forwards the right layers to the Other Participants.\n9. If people join from another region, a Peer SFU gets one copy of each stream.\n10. The Recording Worker receives a copy and writes chunks to Recording Storage.',
      },
      {
        heading: 'Components',
        body: '- Participant: the browser or app: it captures the camera, encodes it and sends it, and decodes what it receives.\n- Region Router: sends each person to the nearest data centre, using GeoDNS.\n- Signaling Server: keeps the WebSocket, passes offers, answers and network addresses, and tells people who joined or left.\n- Meeting DB: stores meetings, passwords, who joined and recordings.\n- Room Registry: a fast store (Redis) saying which media server holds each room.\n- SFU Media Server: receives each person\'s streams and forwards copies to the viewers who need them, without decoding.\n- TURN Relay: copies media between a person and the server when no direct route works.\n- Other Participants: the other people in the meeting, each receiving selected streams.\n- Peer SFU: a media server in another region, linked to this one so each stream crosses the ocean once.\n- Recording Worker: joins as a hidden viewer and saves the streams.\n- Recording Storage: object storage for the recorded chunks and the final video.',
      },
      {
        heading: 'Key decisions',
        body: '- SFU, not mesh or MCU: mesh costs every person n − 1 uploads; an MCU costs the server n decodes and n encodes per meeting. An SFU only copies packets.\n- Simulcast: each sender sends 3 layers once; the SFU picks per viewer, so a weak viewer never lowers the quality for the others.\n- Last-N audio: forward only the 3 loudest voices. Mixing 100 voices is useless to hear and wastes bandwidth.\n- UDP first, TCP last: UDP for speed; TURN over TCP 443 only when a firewall forces it.\n- One room, one SFU: simple and fast. Cascade SFUs only when people are far apart or the room outgrows one server.\n- Keep signaling separate from media: signaling is small and can be restarted; media servers are heavy and must stay put during a call.',
      },
      {
        heading: 'Scaling and failure',
        body: '- Scale by adding SFU servers; the Room Registry sends each new meeting to the least busy one. A meeting does not move between servers while running.\n- If an SFU dies, its meetings drop. Clients reconnect through signaling, get a new SFU from the registry and rejoin within a few seconds.\n- Large webinars (thousands of viewers) use a tree of SFUs or HLS (HTTP live streaming) for the audience, since only a few people send.\n- Packet loss: use NACK (ask the sender to resend a packet), FEC (extra repair data) and a changing bit rate. Audio is more important than video; drop video quality first.\n- Congestion: the SFU estimates each viewer\'s bandwidth and chooses the layer; senders also lower their own rate when their upload is poor.\n- Security: media is encrypted with SRTP (secure real-time transport protocol); only allow people with a valid token to join a room.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- Why UDP and not TCP for video?\n- Mesh, SFU or MCU: which one and why?\n- What are STUN and TURN, and when is each used?\n- What is simulcast and how does it help a weak network?\n- How do you handle 1,000 people in one meeting?\n- What happens when a media server crashes mid-call?\n- How would you record a meeting?\n- How do you keep audio and video in sync?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'Browser: send the camera in three layers (simulcast)',
        language: 'javascript',
        source: `// Ask for the camera and microphone, then add them to a peer connection.
const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 }, audio: true })
const pc = new RTCPeerConnection({
  iceServers: [
    { urls: 'stun:stun.meet.example.com:3478' }, // learn my public address
    { urls: 'turns:turn.meet.example.com:443?transport=tcp', username, credential }, // last resort
  ],
})

pc.addTransceiver(stream.getAudioTracks()[0], { direction: 'sendonly' })
pc.addTransceiver(stream.getVideoTracks()[0], {
  direction: 'sendonly',
  sendEncodings: [
    { rid: 'h', maxBitrate: 1_500_000 }, // 720p
    { rid: 'm', maxBitrate: 500_000, scaleResolutionDownBy: 2 }, // 360p
    { rid: 'l', maxBitrate: 150_000, scaleResolutionDownBy: 4 }, // 180p
  ],
})

// Offer and answer travel over the signaling WebSocket, never the media path.
await pc.setLocalDescription(await pc.createOffer())
signaling.send(JSON.stringify({ type: 'offer', sdp: pc.localDescription.sdp }))`,
        versions: [
          {
            language: 'typescript',
            source: `declare const signaling: WebSocket
declare const username: string
declare const credential: string

const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 }, audio: true })
const pc = new RTCPeerConnection({
  iceServers: [
    { urls: 'stun:stun.meet.example.com:3478' }, // learn my public address
    { urls: 'turns:turn.meet.example.com:443?transport=tcp', username, credential }, // last resort
  ],
})

pc.addTransceiver(stream.getAudioTracks()[0], { direction: 'sendonly' })
pc.addTransceiver(stream.getVideoTracks()[0], {
  direction: 'sendonly',
  sendEncodings: [
    { rid: 'h', maxBitrate: 1_500_000 }, // 720p
    { rid: 'm', maxBitrate: 500_000, scaleResolutionDownBy: 2 }, // 360p
    { rid: 'l', maxBitrate: 150_000, scaleResolutionDownBy: 4 }, // 180p
  ],
})

await pc.setLocalDescription(await pc.createOffer())
signaling.send(JSON.stringify({ type: 'offer', sdp: pc.localDescription!.sdp }))`,
          },
        ],
      },
      {
        title: 'SFU: pick the layer a viewer can take',
        language: 'javascript',
        source: `// Layers a sender offers, best first: bits per second.
const LAYERS = [
  { rid: 'h', bps: 1_500_000 },
  { rid: 'm', bps: 500_000 },
  { rid: 'l', bps: 150_000 },
]

// The speaker's layer: what is left after the thumbnails. Keep 15% spare so a small dip
// in the network does not freeze the picture.
export function pickLayer(estimateBps, thumbnails) {
  const left = estimateBps * 0.85 - thumbnails * 150_000
  return LAYERS.find((l) => l.bps <= left) ?? LAYERS[2] // never below the smallest layer
}

// Only the 3 loudest voices are forwarded (last-N).
export function loudest(levels, n = 3) {
  return [...levels].sort((a, b) => b.level - a.level).slice(0, n).map((x) => x.userId)
}`,
        versions: [
          {
            language: 'java',
            source: `import java.util.Comparator;
import java.util.List;

record Layer(String rid, int bps) {}
record Voice(String userId, double level) {}

class LayerPicker {
  static final List<Layer> LAYERS = List.of(new Layer("h", 1_500_000), new Layer("m", 500_000), new Layer("l", 150_000));

  // The speaker's layer: what is left after the thumbnails, with 15% spare.
  static Layer pick(double estimateBps, int thumbnails) {
    double left = estimateBps * 0.85 - thumbnails * 150_000;
    return LAYERS.stream().filter(l -> l.bps() <= left).findFirst().orElse(LAYERS.get(2));
  }

  // Only the 3 loudest voices are forwarded (last-N).
  static List<String> loudest(List<Voice> voices, int n) {
    return voices.stream().sorted(Comparator.comparingDouble(Voice::level).reversed()).limit(n).map(Voice::userId).toList();
  }
}`,
          },
        ],
      },
      {
        title: 'Room Registry: one SFU per room (Redis)',
        language: 'bash',
        source: `# Claim the room for the least busy SFU. NX means "only if it does not exist yet", so two
# people joining at the same moment cannot create two rooms. EX 14400 frees it after 4 hours.
SET room:482-193-7765 sfu-eu-3 NX EX 14400

# 1 = we created it. nil = somebody did already: read who.
GET room:482-193-7765

# Each SFU reports its load every few seconds; new rooms go to the lowest score.
ZADD sfu:load:eu-west 41.5 sfu-eu-3 78.2 sfu-eu-1 12.0 sfu-eu-2
ZRANGE sfu:load:eu-west 0 0`,
      },
    ],
    related: ['WebRTC', 'Signaling', 'STUN and TURN', 'SFU vs MCU', 'Simulcast', 'UDP', 'Adaptive bitrate'],
  },
  simulator,
}
