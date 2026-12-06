import type { Trace } from '@structura/shared'
import { shortNumber } from '../learn/numbers'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// A toy city of 41 × 41 intersections (1,681 nodes), 250 m between neighbours, so 10 km square.
// Every 10th street is an arterial (60 km/h: 250 m in 15 s); the rest are local (30 km/h: 30 s).
// The simulator runs real route searches on it (Dijkstra, A*, bidirectional Dijkstra) with a
// binary heap and reports how many intersections each one had to settle. Traffic changes the edge
// times; an accident removes a stretch of road. Tile counts use the real Web Mercator tile maths
// on a 10 km square placed at 12.90 N, 77.50 E (Bengaluru), so they are computed, not guessed.
// The places on the grid are fictional positions with real neighbourhood names.

const N = 41
const BLOCK_M = 250
const NODES = N * N
const SEGMENTS = 2 * N * (N - 1) // horizontal + vertical road segments
const ARTERIAL_SPEED_MS = 60 / 3.6
const TILE_KB = 20 // assumed size of one vector tile

type P = [number, number]
const TRIPS: Record<string, [P, P]> = {
  'Jayanagar → Indiranagar': [[12, 20], [28, 20]],
  'Hebbal → Electronic City': [[14, 38], [28, 2]],
  'Koramangala → MG Road': [[22, 14], [26, 22]],
}
const ALGOS = ['Dijkstra', 'A* (straight-line guess)', 'Bidirectional Dijkstra']
const TRAFFIC = ['Free flow', 'Rush hour (centre arterials 3× slower)', 'Accident (a stretch of Row 20 closed)']
const ZOOMS = ['12', '14', '16']

const arterial = (k: number) => k % 10 === 0
const idOf = (p: P) => p[1] * N + p[0]
const posOf = (u: number): P => [u % N, Math.floor(u / N)]

/** Seconds to cross one segment, or Infinity if it is closed. Rush hour slows arterials in the centre; the accident closes Row 20, columns 14 to 26. */
function segmentSeconds(a: P, b: P, traffic: number): number {
  const horizontal = a[1] === b[1]
  const line = horizontal ? a[1] : a[0]
  const midX = (a[0] + b[0]) / 2
  const midY = (a[1] + b[1]) / 2
  if (traffic === 2 && horizontal && a[1] === 20 && midX >= 14 && midX <= 26) return Infinity
  let t = arterial(line) ? 15 : 30
  if (traffic === 1 && arterial(line) && midX >= 10 && midX <= 30 && midY >= 10 && midY <= 30) t = 45
  return t
}

function neighbours(u: number): P[] {
  const [i, j] = posOf(u)
  const out: P[] = []
  if (i > 0) out.push([i - 1, j])
  if (i < N - 1) out.push([i + 1, j])
  if (j > 0) out.push([i, j - 1])
  if (j < N - 1) out.push([i, j + 1])
  return out
}

/** A minimal binary min-heap of [priority, node]. */
class Heap {
  private a: [number, number][] = []
  get size() {
    return this.a.length
  }
  peek() {
    return this.a[0][0]
  }
  push(k: number, v: number) {
    const a = this.a
    a.push([k, v])
    let i = a.length - 1
    while (i > 0) {
      const p = (i - 1) >> 1
      if (a[p][0] <= a[i][0]) break
      ;[a[p], a[i]] = [a[i], a[p]]
      i = p
    }
  }
  pop(): [number, number] {
    const a = this.a
    const top = a[0]
    const last = a.pop()!
    if (a.length) {
      a[0] = last
      let i = 0
      for (;;) {
        const l = 2 * i + 1
        const r = l + 1
        let m = i
        if (l < a.length && a[l][0] < a[m][0]) m = l
        if (r < a.length && a[r][0] < a[m][0]) m = r
        if (m === i) break
        ;[a[m], a[i]] = [a[i], a[m]]
        i = m
      }
    }
    return top
  }
}

interface Found {
  seconds: number
  settled: number
  path: number[]
}

function search(s: number, t: number, algo: number, traffic: number): Found {
  const T = posOf(t)
  const w = (u: number, v: P) => segmentSeconds(posOf(u), v, traffic)
  // Straight-line distance at the fastest speed any road allows: never more than the real time.
  const guess = (u: number) => {
    const [i, j] = posOf(u)
    return (Math.hypot(i - T[0], j - T[1]) * BLOCK_M) / ARTERIAL_SPEED_MS
  }
  if (algo !== 2) {
    const dist = new Float64Array(NODES).fill(Infinity)
    const prev = new Int32Array(NODES).fill(-1)
    const done = new Uint8Array(NODES)
    const heap = new Heap()
    dist[s] = 0
    heap.push(algo === 1 ? guess(s) : 0, s)
    let settled = 0
    while (heap.size) {
      const [, u] = heap.pop()
      if (done[u]) continue
      done[u] = 1
      settled++
      if (u === t) break
      for (const v of neighbours(u)) {
        const vv = idOf(v)
        const c = w(u, v)
        if (c === Infinity) continue
        const nd = dist[u] + c
        if (nd < dist[vv]) {
          dist[vv] = nd
          prev[vv] = u
          heap.push(nd + (algo === 1 ? guess(vv) : 0), vv)
        }
      }
    }
    const path: number[] = []
    for (let u = t; u !== -1; u = prev[u]) path.push(u)
    return { seconds: dist[t], settled, path: path.reverse() }
  }
  // Bidirectional: grow one search from the start and one back from the goal; stop when they cannot improve.
  const dF = new Float64Array(NODES).fill(Infinity)
  const dB = new Float64Array(NODES).fill(Infinity)
  const pF = new Int32Array(NODES).fill(-1)
  const pB = new Int32Array(NODES).fill(-1)
  const doneF = new Uint8Array(NODES)
  const doneB = new Uint8Array(NODES)
  const hF = new Heap()
  const hB = new Heap()
  dF[s] = 0
  dB[t] = 0
  hF.push(0, s)
  hB.push(0, t)
  let best = Infinity
  let meet = -1
  let settled = 0
  while (hF.size && hB.size) {
    if (hF.peek() + hB.peek() >= best) break
    const fwd = hF.size <= hB.size
    const heap = fwd ? hF : hB
    const d = fwd ? dF : dB
    const p = fwd ? pF : pB
    const done = fwd ? doneF : doneB
    const other = fwd ? dB : dF
    const [, u] = heap.pop()
    if (done[u]) continue
    done[u] = 1
    settled++
    for (const v of neighbours(u)) {
      const vv = idOf(v)
      const c = segmentSeconds(posOf(u), v, traffic) // roads are two-way, so both directions cost the same
      if (c === Infinity) continue
      const nd = d[u] + c
      if (nd < d[vv]) {
        d[vv] = nd
        p[vv] = u
        heap.push(nd, vv)
      }
      if (d[vv] + other[vv] < best) {
        best = d[vv] + other[vv]
        meet = vv
      }
    }
  }
  const path: number[] = []
  for (let u = meet; u !== -1; u = pF[u]) path.push(u)
  path.reverse()
  for (let u = pB[meet]; u !== -1; u = pB[u]) path.push(u)
  return { seconds: best, settled, path }
}

/** Web Mercator tile (x, y) of a point at a zoom level: the standard slippy-map formula. */
function tileOf(lat: number, lng: number, z: number): [number, number] {
  const n = 2 ** z
  const r = (lat * Math.PI) / 180
  return [Math.floor(((lng + 180) / 360) * n), Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)]
}

// The toy grid sits with its south-west corner at 12.90 N, 77.50 E.
const LAT0 = 12.9
const LNG0 = 77.5
const DLAT = 10_000 / 111_320 / 40 // degrees per block north
const DLNG = 10_000 / (111_320 * Math.cos((12.95 * Math.PI) / 180)) / 40 // degrees per block east
const latLng = (p: P) => ({ lat: LAT0 + p[1] * DLAT, lng: LNG0 + p[0] * DLNG })

const mmss = (s: number) => `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, '0')} s`
const km = (m: number) => (m / 1000).toFixed(2)

const simulator: Simulator = {
  fields: [
    { id: 'trip', label: 'Trip', options: Object.keys(TRIPS) },
    { id: 'algo', label: 'Route search', options: ALGOS },
    { id: 'traffic', label: 'Traffic', options: TRAFFIC },
    { id: 'zoom', label: 'Map zoom (tiles)', options: ZOOMS },
  ],
  defaults: { trip: 'Jayanagar → Indiranagar', algo: ALGOS[0], traffic: TRAFFIC[2], zoom: '14' },
  run(values) {
    const trip = TRIPS[values.trip] ? values.trip : 'Jayanagar → Indiranagar'
    const [from, to] = TRIPS[trip]
    const algo = Math.max(0, ALGOS.indexOf(values.algo))
    const traffic = Math.max(0, TRAFFIC.indexOf(values.traffic))
    const zoom = ZOOMS.includes(values.zoom) ? Number(values.zoom) : 14
    const [fromName, toName] = trip.split(' → ')
    const s = idOf(from)
    const t = idOf(to)
    const steps: Trace['steps'] = []

    // Geocoding: names to coordinates, then to the nearest road intersection.
    const a = latLng(from)
    const b = latLng(to)
    steps.push({
      text: `The Phone (Maps app) sends "${fromName}" and "${toName}" to the Navigation API. The Geocoding Service turns each name into coordinates, then snaps each point to the nearest intersection of the Road Graph (in memory): node ${s} and node ${t}.`,
      nodes: ['Phone (Maps app)', 'Navigation API', 'Geocoding Service'],
      data: `GET /route?from=${encodeURIComponent(fromName)}&to=${encodeURIComponent(toName)}\n\n${fromName} → (${a.lat.toFixed(5)}, ${a.lng.toFixed(5)}) → intersection #${s} (${from[0]}, ${from[1]})\n${toName} → (${b.lat.toFixed(5)}, ${b.lng.toFixed(5)}) → intersection #${t} (${to[0]}, ${to[1]})`,
    })

    // Traffic: how many segments are slowed or closed right now.
    let slowed = 0
    let closed = 0
    for (let u = 0; u < NODES; u++) {
      for (const v of neighbours(u)) {
        if (idOf(v) < u) continue // count each two-way segment once
        const c = segmentSeconds(posOf(u), v, traffic)
        const base = segmentSeconds(posOf(u), v, 0)
        if (c === Infinity) closed++
        else if (c > base) slowed++
      }
    }
    const trafficText =
      traffic === 0
        ? 'The Traffic Service has no slow-downs: every segment keeps its free-flow time (15 s on arterials, 30 s on local streets).'
        : traffic === 1
          ? `The Traffic Service has live speeds from the GPS Probe Stream. ${slowed} arterial segments in the centre now take 45 s instead of 15 s (20 km/h instead of 60). The Route Planner reads these as the new edge costs.`
          : `The Traffic Service reports an accident: ${closed} segments of Row 20 are closed. Their cost becomes infinite, so no route may use them.`
    steps.push({
      text: trafficText,
      nodes: ['Traffic Service', 'GPS Probe Stream', 'Road Graph (in memory)'],
      data: `road graph: ${NODES.toLocaleString('en-US')} intersections, ${SEGMENTS.toLocaleString('en-US')} segments\nslowed: ${slowed} · closed: ${closed}\nedge cost = length ÷ live speed  (250 m ÷ 16.7 m/s = 15 s on a free arterial)`,
    })

    // The search itself, with the plain-Dijkstra count for comparison.
    const base = search(s, t, 0, traffic)
    const found = algo === 0 ? base : search(s, t, algo, traffic)
    const share = Math.round((found.settled / NODES) * 100)
    const algoText = [
      `The Route Planner runs Dijkstra on the Road Graph (in memory): it always settles the closest unsettled intersection next, so it grows a circle around the start until the goal is inside it. That took ${found.settled.toLocaleString('en-US')} of ${NODES.toLocaleString('en-US')} intersections (${share}%).`,
      `The Route Planner runs A*: Dijkstra plus a guess of the time left (straight-line distance at 60 km/h, never too high). The guess pulls the search toward the goal: ${found.settled.toLocaleString('en-US')} intersections settled instead of ${base.settled.toLocaleString('en-US')} for plain Dijkstra.`,
      `The Route Planner runs Dijkstra from both ends at once and stops when the two searches meet. Two small circles are cheaper than one big one: ${found.settled.toLocaleString('en-US')} intersections settled instead of ${base.settled.toLocaleString('en-US')} for plain Dijkstra.`,
    ][algo]
    steps.push({
      text: algoText + ' All three find the same fastest time; they differ only in the work done.',
      nodes: ['Route Planner', 'Road Graph (in memory)'],
      data: `${ALGOS[algo]}\nsettled: ${found.settled.toLocaleString('en-US')} of ${NODES.toLocaleString('en-US')} intersections\nplain Dijkstra: ${base.settled.toLocaleString('en-US')}\nfastest time: ${found.seconds} s`,
    })

    // ETA.
    let turns = 0
    for (let k = 1; k < found.path.length - 1; k++) {
      const [x0, y0] = posOf(found.path[k - 1])
      const [x1, y1] = posOf(found.path[k])
      const [x2, y2] = posOf(found.path[k + 1])
      if (x1 - x0 !== x2 - x1 || y1 - y0 !== y2 - y1) turns++
    }
    const meters = (found.path.length - 1) * BLOCK_M
    const free = search(s, t, 0, 0).seconds
    const delay = found.seconds - free
    steps.push({
      text: `The ETA Service adds up the edge times along the route: ${found.path.length - 1} segments, ${km(meters)} km, ${turns} turns, ${mmss(found.seconds)}. With free-flow roads the same trip takes ${mmss(free)}${delay > 0 ? `, so traffic adds ${mmss(delay)}` : ''}.`,
      nodes: ['ETA Service', 'Route Planner'],
      data: `{ "distance_m": ${meters}, "duration_s": ${found.seconds}, "turns": ${turns},\n  "free_flow_s": ${free}, "delay_s": ${delay} }`,
    })

    // Tiles for the route's bounding box.
    const xs = found.path.map((u) => posOf(u)[0])
    const ys = found.path.map((u) => posOf(u)[1])
    const sw = latLng([Math.min(...xs), Math.min(...ys)])
    const ne = latLng([Math.max(...xs), Math.max(...ys)])
    const t1 = tileOf(sw.lat, sw.lng, zoom)
    const t2 = tileOf(ne.lat, ne.lng, zoom)
    const cols = Math.abs(t2[0] - t1[0]) + 1
    const rows = Math.abs(t2[1] - t1[1]) + 1
    const count = cols * rows
    const x0 = Math.min(t1[0], t2[0])
    const y0 = Math.min(t1[1], t2[1])
    steps.push({
      text: `The route's bounding box covers ${cols} × ${rows} = ${count} map tiles at zoom ${zoom}. The Phone (Maps app) asks the Tile CDN for each one. A tile never changes until the map is rebuilt, so the CDN has most of them; on a miss it reads the Tile Store (vector tiles). One more zoom level multiplies the tiles by about 4.`,
      nodes: ['Phone (Maps app)', 'Tile CDN', 'Tile Store (vector tiles)'],
      data: `GET /tiles/${zoom}/${x0}/${y0}.pbf\nGET /tiles/${zoom}/${x0 + cols - 1}/${y0 + rows - 1}.pbf\n… ${count} tiles in all\n≈ ${count} × ${TILE_KB} KB = ${shortNumber(count * TILE_KB)} KB (assuming ${TILE_KB} KB a tile)`,
    })

    // Probes feeding back.
    const avgKmh = (meters / found.seconds) * 3.6
    steps.push({
      text: `While the user drives, the Phone (Maps app) sends a GPS ping every 5 seconds to the GPS Probe Stream. The Traffic Service averages the speeds of all drivers on each segment. On this route the average is ${avgKmh.toFixed(1)} km/h, and the next person who asks for a route sees it.`,
      nodes: ['Phone (Maps app)', 'GPS Probe Stream', 'Traffic Service'],
      data: `ping: { "lat": ${a.lat.toFixed(5)}, "lng": ${a.lng.toFixed(5)}, "speed_kmh": ${avgKmh.toFixed(1)} }\nroute average: ${km(meters)} km ÷ ${mmss(found.seconds)} = ${avgKmh.toFixed(1)} km/h`,
    })

    return {
      input: `${trip} · ${ALGOS[algo].split(' (')[0]} · ${['free flow', 'rush hour', 'accident'][traffic]} → ${mmss(found.seconds)}, ${km(meters)} km, ${found.settled.toLocaleString('en-US')} intersections searched, ${count} tiles at z${zoom}`,
      steps,
    }
  },
}

export const googleMaps: StaticTopic = {
  kind: 'static',
  difficulty: 'Advanced',
  id: 'google-maps',
  title: 'Google Maps: Routing, Tiles and ETA',
  blurb: 'How a maps app draws the map from tiles, finds the fastest route on a road graph, and predicts arrival from live traffic',
  guides: ['design-google-maps', 'quadtree', 'consistent-hashing'],
  takeaways: [
    'A map is drawn from tiles: the world is cut into a grid for each zoom level, and each zoom level has 4 times as many tiles as the one before.',
    'Tiles never change until the map is rebuilt, so a CDN serves almost all of them and the phone caches them.',
    'Roads are a graph: intersections are nodes, road segments are edges, and the edge cost is the travel time, not the length.',
    'Dijkstra finds the fastest route but searches a circle around the start; A* and searching from both ends settle far fewer intersections and give the same answer.',
    'Live speeds from drivers\' GPS pings change the edge costs, so the same trip gets a different route and ETA at rush hour or after an accident.',
    'At country scale, routes come from a precomputed hierarchy of roads (such as contraction hierarchies), because even A* is too slow on hundreds of millions of segments.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'display', label: 'Draw the map' },
      { id: 'routing', label: 'Find the route' },
      { id: 'live', label: 'Live traffic' },
    ],
    nodes: [
      { id: 'phone', label: 'Phone (Maps app)', shape: 'ellipse', color: 'blue', group: null },
      { id: 'cdn', label: 'Tile CDN', shape: 'cloud', color: 'red', group: 'display' },
      { id: 'tiles', label: 'Tile Store (vector tiles)', shape: 'rectangle', color: 'green', group: 'display' },
      { id: 'builder', label: 'Map Builder (offline)', shape: 'rectangle', color: 'orange', group: 'display' },
      { id: 'api', label: 'Navigation API', shape: 'rectangle', color: 'violet', group: 'routing' },
      { id: 'geo', label: 'Geocoding Service', shape: 'rectangle', color: 'violet', group: 'routing' },
      { id: 'planner', label: 'Route Planner', shape: 'rectangle', color: 'violet', group: 'routing' },
      { id: 'graph', label: 'Road Graph (in memory)', shape: 'rectangle', color: 'green', group: 'routing' },
      { id: 'eta', label: 'ETA Service', shape: 'rectangle', color: 'violet', group: 'routing' },
      { id: 'probes', label: 'GPS Probe Stream', shape: 'rectangle', color: 'yellow', group: 'live' },
      { id: 'traffic', label: 'Traffic Service', shape: 'rectangle', color: 'orange', group: 'live' },
      { id: 'roads', label: 'Road Network DB', shape: 'rectangle', color: 'green', group: 'display' },
    ],
    edges: [
      { from: 'phone', to: 'cdn', label: 'GET /tiles/z/x/y', dashed: false },
      { from: 'cdn', to: 'tiles', label: 'on a miss', dashed: true },
      { from: 'roads', to: 'builder', label: 'roads, places, buildings', dashed: false },
      { from: 'builder', to: 'tiles', label: 'cut into tiles', dashed: false },
      { from: 'builder', to: 'graph', label: 'build the road graph', dashed: false },
      { from: 'phone', to: 'api', label: 'from, to', dashed: false },
      { from: 'api', to: 'geo', label: 'names → coordinates', dashed: false },
      { from: 'api', to: 'planner', label: 'two intersections', dashed: false },
      { from: 'planner', to: 'graph', label: 'search', dashed: false },
      { from: 'traffic', to: 'planner', label: 'live edge costs', dashed: false },
      { from: 'planner', to: 'eta', label: 'path', dashed: false },
      { from: 'eta', to: 'phone', label: 'route + arrival time', dashed: false },
      { from: 'phone', to: 'probes', label: 'GPS ping every 5 s', dashed: true },
      { from: 'probes', to: 'traffic', label: 'speed per segment', dashed: false },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'intersections',
        name: 'intersections',
        columns: [
          { name: 'id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'lat', type: 'double precision', pk: false, fk: null, nullable: false, unique: false },
          { name: 'lng', type: 'double precision', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(lat, lng) as a spatial index: snap a point to the nearest intersection'],
      },
      {
        id: 'road_segments',
        name: 'road_segments',
        columns: [
          { name: 'id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'from_id', type: 'bigint', pk: false, fk: 'intersections.id', nullable: false, unique: false },
          { name: 'to_id', type: 'bigint', pk: false, fk: 'intersections.id', nullable: false, unique: false },
          { name: 'length_m', type: 'integer', pk: false, fk: null, nullable: false, unique: false },
          { name: 'road_class', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'speed_limit_kmh', type: 'smallint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'one_way', type: 'boolean', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(from_id): the edges that leave an intersection, read on every search step'],
      },
      {
        id: 'live_speeds',
        name: 'live_speeds',
        columns: [
          { name: 'segment_id', type: 'bigint', pk: true, fk: 'road_segments.id', nullable: false, unique: false },
          { name: 'avg_speed_kmh', type: 'real', pk: false, fk: null, nullable: false, unique: false },
          { name: 'probe_count', type: 'integer', pk: false, fk: null, nullable: false, unique: false },
          { name: 'updated_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [],
      },
      {
        id: 'map_tiles',
        name: 'map_tiles',
        columns: [
          { name: 'z', type: 'smallint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'x', type: 'integer', pk: true, fk: null, nullable: false, unique: false },
          { name: 'y', type: 'integer', pk: true, fk: null, nullable: false, unique: false },
          { name: 'version', type: 'integer', pk: false, fk: null, nullable: false, unique: false },
          { name: 'data', type: 'bytea', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(z, x, y) is the key. In practice tiles sit in object storage under /z/x/y.pbf, not in a database.'],
      },
    ],
    relations: [
      { from: 'intersections', to: 'road_segments', kind: 'one-to-many', label: 'start of' },
      { from: 'road_segments', to: 'live_speeds', kind: 'one-to-one', label: 'current speed' },
    ],
  },
  explanation: {
    title: 'Google Maps: Routing, Tiles and ETA',
    summary:
      'A maps app does three jobs. It draws the map from small square pictures called tiles, which a CDN serves because they rarely change. It finds the fastest route by searching a graph where intersections are nodes and road segments are edges with a travel-time cost, using Dijkstra, A* or a precomputed road hierarchy. And it predicts arrival time from live speeds that drivers\' phones report every few seconds. The simulator runs real searches on a 41 × 41 street grid: change the traffic, the algorithm and the zoom, and watch the route, the work done and the tile count change.',
    sections: [
      {
        heading: 'Overview',
        body: 'You type "Indiranagar" and tap Go. Three separate systems answer.\n\nFirst, the map you see. The world is cut into square tiles. At zoom 0 one tile shows the whole world. Each zoom level splits every tile into 4, so zoom z has 4^z tiles. The phone asks for only the tiles on screen, and a CDN (content delivery network: servers near you that keep copies of files) answers most of them.\n\nSecond, the route. Roads become a graph: each intersection is a node, each road segment is an edge, and the edge\'s cost is the time to drive it. The fastest route is the path with the lowest total cost.\n\nThird, the arrival time. Phones of people already driving report their speed. Slow roads get a higher cost, so both the route and the arrival time change with traffic.\n\nThe simulator uses a toy city of 41 × 41 intersections, 10 km across. Try "Jayanagar → Indiranagar" with "Accident": the straight road is closed, and you can see the detour.',
      },
      {
        heading: 'Requirements',
        body: 'What it must do:\n- Show the map, smoothly, at any zoom, anywhere.\n- Give the fastest route between two places, with turn-by-turn steps.\n- Give an arrival time that reflects traffic now.\n- Re-route when the user leaves the route or a road closes.\n\nHow well it must do it:\n- A route in about a second, even for a trip across a country.\n- Tiles from a nearby server in tens of milliseconds.\n- Traffic data less than a minute old.\n- Always available: a phone with no signal still draws cached tiles.',
      },
      {
        heading: 'Capacity estimates',
        body: '- Tiles: zoom z has 4^z tiles. Zoom 15 has 4^15 = 1,073,741,824 (about 1.07 billion). Zoom 0 to 15 together have (4^16 − 1) ÷ 3 = 1,431,655,765 (about 1.43 billion).\n- If every zoom-15 tile were 20 KB (an assumed size for a vector tile), the world would be 1,073,741,824 × 20 KB ≈ 21.5 TB. Oceans and deserts are empty and cost almost nothing, so the real number is far smaller.\n- Tile size on the ground: at zoom 14 near Bengaluru one 256-pixel tile covers about 2.4 km; at zoom 16 about 0.6 km.\n- Route requests: 100 million navigations a day ÷ 86,400 seconds ≈ 1,157 a second on average, about 3.5k a second at 3 times the average.\n- Probes: 10 million drivers on the road at once, one ping every 5 seconds = 2 million pings a second. At 100 bytes a ping that is 200 MB a second.\n- Toy grid: 41 × 41 = 1,681 intersections and 2 × 41 × 40 = 3,280 segments. Dijkstra on a long trip settles about 1,650 of them; the simulator shows the exact count.',
      },
      {
        heading: 'Step by step',
        body: '1. The Phone (Maps app) sends the start and end to the Navigation API.\n2. The Geocoding Service turns each name into coordinates and snaps it to the nearest intersection.\n3. The Traffic Service gives the Route Planner current edge costs, built from the GPS Probe Stream.\n4. The Route Planner searches the Road Graph (in memory) for the lowest-cost path.\n5. The ETA Service adds up the edge times along that path and returns the route and arrival time.\n6. The Phone (Maps app) fetches the tiles it needs from the Tile CDN, which reads the Tile Store (vector tiles) on a miss.\n7. While driving, the phone pings the GPS Probe Stream every 5 seconds and the Traffic Service updates the speeds.',
      },
      {
        heading: 'Components',
        body: '- Phone (Maps app): draws tiles, asks for routes, and reports its own GPS position.\n- Tile CDN: servers near the user that keep copies of tiles, so most tile requests never reach the origin.\n- Tile Store (vector tiles): every tile for every zoom level, as files named by z/x/y.\n- Map Builder (offline): a batch job that turns raw road and place data into tiles and into the road graph.\n- Navigation API: the front door for route requests.\n- Geocoding Service: turns names and addresses into coordinates, and coordinates into the nearest road.\n- Route Planner: runs the shortest-path search on the road graph.\n- Road Graph (in memory): intersections and segments, loaded in RAM so a search does no disk reads.\n- ETA Service: sums edge times along the path and adds turn and signal delays.\n- GPS Probe Stream: a queue of location pings from phones.\n- Traffic Service: averages probe speeds per segment and publishes current edge costs.\n- Road Network DB: the source of truth for roads, places and buildings that the Map Builder reads.',
      },
      {
        heading: 'Key decisions',
        body: '- Vector tiles over image tiles. A vector tile holds shapes (roads, labels), not pixels. It is smaller, scales smoothly between zoom levels and lets the phone restyle the map, for example for dark mode.\n- Cost is time, not distance. A longer road at 60 km/h can beat a shorter one at 30 km/h. Costs come from live speeds, not the speed limit alone.\n- Keep the graph in memory, and split it by region (a tile-like grid of areas), so one server holds one region.\n- Use a hierarchy for long trips. Local streets matter near the start and end; in between only highways matter. Methods such as contraction hierarchies precompute shortcuts over minor roads, so a country-wide search touches only a tiny fraction of the nodes.\n- Update traffic often, but reroute only when it matters: a 10-second-old speed is fine, and fresh costs apply to new route requests and to re-routes of drivers whose route got slower.',
      },
      {
        heading: 'Scaling and failure',
        body: '- Tiles are static files, so scaling is a CDN problem. Version tiles in the URL so a rebuild never serves a mix.\n- Route servers are stateless apart from the graph. Add more copies per region and spread them behind a load balancer.\n- If the Traffic Service is down, the Route Planner falls back to the last known speeds or the speed limits. Routes get worse, but the app works.\n- Bad probes happen: a phone in a parked car, or GPS jumping between buildings. Drop pings with impossible speeds and require several probes on a segment before trusting the average.\n- A closure must reach routing quickly. The Traffic Service marks the segment infinite cost, and in-progress trips are re-checked.\n- Offline: phones download the tiles and a small graph for a region, so routing works with no network.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- Why does Dijkstra settle so many intersections, and how does A* reduce that?\n- A* needs a guess that never overestimates. What guess would you use, and what breaks if it overestimates?\n- Why can\'t you run Dijkstra across a whole country on every request?\n- How would you build the live traffic layer from phone pings, and how do you handle bad data?\n- How do you cache routes? Why is it hard when traffic changes?\n- How would you design offline maps?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'Dijkstra on a road graph',
        language: 'javascript',
        source: `// graph.get(node) returns [{ to, seconds }]. Cost is travel time, not length.
function fastestRoute(graph, start, goal) {
  const best = new Map([[start, 0]])
  const from = new Map()
  const queue = [[0, start]] // [time so far, node]; a real heap is faster than sorting
  const done = new Set()
  while (queue.length) {
    queue.sort((a, b) => a[0] - b[0])
    const [time, node] = queue.shift()
    if (done.has(node)) continue
    done.add(node)
    if (node === goal) break
    for (const { to, seconds } of graph.get(node)) {
      const next = time + seconds
      if (next < (best.get(to) ?? Infinity)) {
        best.set(to, next)
        from.set(to, node)
        queue.push([next, to])
      }
    }
  }
  const path = [goal]
  while (from.has(path[0])) path.unshift(from.get(path[0]))
  return { seconds: best.get(goal), path }
}`,
        versions: [
          {
            language: 'java',
            source: `// Dijkstra with a priority queue. Edge = (to, seconds).
record Edge(int to, int seconds) {}

static int[] fastestRoute(List<List<Edge>> graph, int start, int goal) {
  int n = graph.size();
  int[] best = new int[n];
  int[] from = new int[n];
  Arrays.fill(best, Integer.MAX_VALUE);
  Arrays.fill(from, -1);
  PriorityQueue<int[]> queue = new PriorityQueue<>((a, b) -> a[0] - b[0]); // {time, node}
  best[start] = 0;
  queue.add(new int[] {0, start});
  while (!queue.isEmpty()) {
    int[] top = queue.poll();
    int node = top[1];
    if (top[0] > best[node]) continue; // an older, slower entry
    if (node == goal) break;
    for (Edge e : graph.get(node)) {
      int next = top[0] + e.seconds();
      if (next < best[e.to()]) {
        best[e.to()] = next;
        from[e.to()] = node;
        queue.add(new int[] {next, e.to()});
      }
    }
  }
  return from; // walk back from goal to rebuild the path
}`,
          },
          {
            language: 'python',
            source: `import heapq

def fastest_route(graph, start, goal):
    # graph[node] is a list of (neighbour, seconds). Cost is travel time.
    best = {start: 0}
    came_from = {}
    queue = [(0, start)]
    while queue:
        time, node = heapq.heappop(queue)
        if time > best.get(node, float("inf")):
            continue  # an older, slower entry
        if node == goal:
            break
        for nxt, seconds in graph[node]:
            t = time + seconds
            if t < best.get(nxt, float("inf")):
                best[nxt] = t
                came_from[nxt] = node
                heapq.heappush(queue, (t, nxt))
    path = [goal]
    while path[-1] in came_from:
        path.append(came_from[path[-1]])
    return best.get(goal), path[::-1]`,
          },
        ],
      },
      {
        title: 'A* adds a guess of the time left',
        language: 'javascript',
        source: `// Same loop, but order the queue by (time so far + guess of time left).
// The guess must never be too high, or A* can return a slower route.
const MAX_SPEED = 60 / 3.6 // metres a second on the fastest road

function guess(a, b) {
  const metres = Math.hypot(a.x - b.x, a.y - b.y) * 250 // 250 m between intersections
  return metres / MAX_SPEED // straight line at top speed: a lower bound on the real time
}

// In the loop: queue.push([next + guess(coords.get(to), coords.get(goal)), to, next])
// Then order by the first number, and use the third as the time so far.`,
      },
      {
        title: 'Which tile is this point on?',
        language: 'javascript',
        source: `// Web Mercator ("slippy map") tile for a latitude, longitude and zoom level.
function tileOf(lat, lng, z) {
  const n = 2 ** z // tiles along one side: 4**z in all
  const x = Math.floor(((lng + 180) / 360) * n)
  const r = (lat * Math.PI) / 180
  const y = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)
  return { x, y }
}

tileOf(12.9716, 77.5946, 14) // { x: 11723, y: 7596 }: GET /tiles/14/11723/7596.pbf`,
        versions: [
          {
            language: 'python',
            source: `import math

def tile_of(lat, lng, z):
    n = 2 ** z  # tiles along one side: 4**z in all
    x = int((lng + 180) / 360 * n)
    r = math.radians(lat)
    y = int((1 - math.log(math.tan(r) + 1 / math.cos(r)) / math.pi) / 2 * n)
    return x, y

print(tile_of(12.9716, 77.5946, 14))  # (11723, 7596)`,
          },
        ],
      },
    ],
    related: ['Proximity service', 'Consistent hashing', 'CDN', 'Message queue', 'Metrics monitoring'],
  },
  simulator,
}
