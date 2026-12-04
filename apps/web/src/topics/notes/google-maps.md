# Google Maps: Routing, Tiles and ETA

> 💡 **TL;DR**: A maps app does three separate jobs. It **draws the map** from square pictures called **tiles**: the world is cut into a grid at each zoom level, and each level has 4 times as many tiles as the one before. It **finds the fastest route** by treating roads as a **graph** (intersections are points, road segments are lines with a travel time) and searching it with an algorithm such as **Dijkstra** or **A\***. And it **predicts the arrival time**, called the ETA (estimated time of arrival), by adding up segment times that use live speeds reported by drivers' phones. On our toy city of 1,681 intersections, plain Dijkstra searched 1,018 intersections for a 4.5 km detour, while A* searched 241 and found the same 8-minute route.

## At a glance

| Job | What it answers | Main idea | Where it runs |
|---|---|---|---|
| Draw the map | "What does this part of the world look like?" | Tiles per zoom level, served by a CDN (content delivery network) | Tile files on a CDN, drawn on the phone |
| Route | "What is the fastest way from A to B?" | Shortest path on a road graph, cost = travel time | Route Planner, graph in memory |
| ETA | "When will I arrive?" | Sum of segment times with live speeds | ETA Service and Traffic Service |
| Live traffic | "How fast is each road right now?" | Average of GPS (Global Positioning System) pings from drivers | GPS Probe Stream and Traffic Service |
| Offline | "What if there is no signal?" | Download tiles and a small graph for a region | The phone |

## What a maps app is, and why it is three systems

You type "Indiranagar" and tap Go. In about a second, the phone shows a map, a blue line along a road, and "18 min". A different system made each part, because each has a different shape:

- **The map** is huge, almost never changes, and is the same for everyone. That fits **static files** that a CDN can copy close to every user.
- **The route** depends on where you start and end, and on traffic right now. It must be computed per request, from a graph held in memory.
- **The traffic** changes every few seconds and comes from millions of phones. It needs a stream of events and a service that turns them into one number per road.

Without this split, one server would have to draw maps, search roads and process traffic. It would be slow for all three, and a traffic spike would break the map.

## Part 1: Drawing the map with tiles

A **tile** is one small square of the map. The world is cut into tiles, and each **zoom level** is a finer cut:

- Zoom 0: 1 tile shows the whole world.
- Zoom 1: 4 tiles (2 × 2). Zoom 2: 16 tiles (4 × 4).
- Zoom z: 2^z tiles along each side, so 4^z in total (4 × 4 × … z times).

| Zoom | Tiles in total | One tile covers (near Bengaluru) | Typical use |
|---|---|---|---|
| 0 | 1 | the world | world view |
| 12 | 4^12 = 16,777,216 | about 9.5 km wide | a whole city |
| 14 | 4^14 = 268,435,456 | about 2.4 km wide | a district |
| 16 | 4^16 = 4,294,967,296 | about 0.6 km wide | streets |

Where does 9.5 km come from? The Web Mercator map projection (the standard flat map used by web maps) makes one 256-pixel tile at zoom 0 about 40,075 km wide, and each zoom level halves that. Near latitude 13 degrees north it shrinks by cos(13°) ≈ 0.97, so at zoom 12: 40,075 × 0.97 ÷ 2^12 ≈ 9.5 km. The simulator computes tile counts with the real formula.

**Worked example.** A phone looks at Bengaluru's centre, 12.9716 N, 77.5946 E, at zoom 14. The tile formula gives x = 11,723 and y = 7,596. The phone asks for `GET /tiles/14/11723/7596.pbf`, and the same URL works for everyone, so it caches well. The `.pbf` ending means the tile is a **vector tile** stored in Protocol Buffers (a compact binary format).

### Vector tiles, not pictures

Old web maps sent each tile as a small image. Modern ones send a **vector tile**: the shapes inside it (roads as lines, buildings as outlines, names as text), not the pixels. Vector tiles are smaller, stay sharp when you zoom between levels, and let the phone choose the style (dark mode, bigger labels) without asking the server again.

### Why a CDN fits perfectly

A tile changes only when the map is rebuilt. So the tile URL can carry a version, the CDN can keep it for days, and the phone can keep it too. The result:

- Most requests are answered by a CDN server near the user in tens of milliseconds.
- Only a **miss** (the CDN doesn't have that tile yet) goes back to the **Tile Store**, which holds every tile as a file named by its `z/x/y`.
- You scale tiles by adding CDN capacity, not by adding database servers. See [CDN](/?topic=cdn&read).

**Capacity.** Zoom 15 has 4^15 = 1,073,741,824 tiles (about 1.07 billion). Zoom 0 to 15 together: (4^16 − 1) ÷ 3 = 1,431,655,765 (about 1.43 billion). If every zoom-15 tile were 20 KB (a size we assume for a vector tile), that is about 21.5 TB. Oceans, deserts and ice are almost empty, so a real map is far smaller. One more zoom level means 4 times the tiles, which is why the finest levels are often built only where people actually look.

## Part 2: Finding the fastest route

### The road graph

A **graph** is a set of points (nodes) joined by lines (edges). For roads:

- **Node**: an intersection.
- **Edge**: one road segment between two intersections.
- **Edge cost**: the time to drive it, in seconds. Not the length: a 250 m arterial road at 60 km/h takes 15 s, but 250 m of local street at 30 km/h takes 30 s.

Our toy city has 41 × 41 = 1,681 intersections, 250 m apart, so it is 10 km square. It has 2 × 41 × 40 = 3,280 segments. Every 10th street is an arterial (60 km/h, 15 s a segment); all others are local (30 km/h, 30 s). Real graphs have the same shape, just far bigger, with one-way streets, turn rules and traffic signals.

### Dijkstra: grow a circle until you reach the goal

**Dijkstra's algorithm** finds the lowest-cost path like this:

1. Give the start cost 0 and every other node infinity.
2. Take the unsettled node with the lowest cost so far. It is now **settled**: its cost is final, because every other path to it is at least as expensive.
3. For each neighbour, check whether going through this node is cheaper than the best known cost. If so, update it.
4. Repeat until the goal is settled.

The code uses a **priority queue** (a heap: a structure that always returns the smallest item quickly), so each step costs about log n instead of n.

Dijkstra expands equally in every direction, like a ripple, until the goal is inside it. It doesn't know which way the goal is. On a long trip it settles most of the map: Hebbal → Electronic City settled 1,618 of 1,681 intersections.

### A*: add a guess of the time left

**A\*** (said "A-star") is Dijkstra with a **heuristic**: a guess of the cost still to go. It picks the node with the lowest "cost so far + guess". Our guess is the straight-line distance to the goal at 60 km/h, the fastest speed any road allows.

The guess must never be higher than the true time. This one can't be, because no road is faster than 60 km/h and no path is shorter than a straight line. If a guess were too high, A* could settle for a slower route and call it the best.

| Trip: Jayanagar → Indiranagar | Free flow | Rush hour | Accident |
|---|---|---|---|
| Fastest time | 4 min 00 s | 9 min 00 s | 8 min 00 s |
| Route length | 4.00 km | 4.50 km | 4.50 km |
| Dijkstra: intersections settled | 333 | 761 | 1,018 |
| A*: intersections settled | 17 | 230 | 241 |
| Bidirectional Dijkstra: settled | 130 | 351 | 498 |

Every column shows the same time for all three algorithms. Only the work differs. With free flow, the straight arterial road makes the guess almost exact, so A* settled 17 intersections, almost only the route itself. With bad traffic the guess is too optimistic (it still assumes 60 km/h), so A* wanders more.

### Bidirectional search: two small circles

**Bidirectional Dijkstra** runs one search from the start and one backwards from the goal, and stops when they meet. The area of a circle grows with the square of its radius, so two circles of half the radius cover half the area of one big circle. That is why it settled 498 intersections in the accident case instead of 1,018.

### What happens at country scale

Even A* is too slow when a graph has hundreds of millions of segments and thousands of routes are asked for every second. Real routing engines precompute. A well-known method is **contraction hierarchies**: before any request, rank intersections by importance and add **shortcut** edges that skip over unimportant ones, such as "this whole village street costs 40 s". A query then searches only upward through the ranks from both ends, and touches a tiny fraction of the graph. The price is more preprocessing time, and that a big traffic change means rebuilding or adjusting shortcuts.

## Part 3: Live traffic and ETA

Phones of drivers send a **GPS ping**: the position and speed from the Global Positioning System (satellite location), every 5 seconds. The **GPS Probe Stream** is a queue that collects them. The **Traffic Service** reads it and does three things:

1. **Matches each ping to a road segment** (the nearest road that points the same way).
2. **Averages the speeds** on each segment over the last few minutes.
3. **Publishes the edge cost**: length ÷ average speed. A segment at 20 km/h instead of 60 costs 45 s instead of 15 s.

**Capacity.** Suppose 10 million drivers are on the road at once, each pinging every 5 seconds: 10,000,000 ÷ 5 = 2 million pings a second. At 100 bytes each that is 200 MB a second, which a stream such as [Kafka](/?topic=kafka-basics&read) handles by spreading pings across many partitions.

The **ETA Service** adds the edge costs along the chosen path, plus time for turns and traffic lights. In our toy city, Jayanagar → Indiranagar in rush hour is 18 segments, 4.50 km, 4 turns and 9 min 00 s: 4.50 km ÷ 9 min = 30 km/h on average. The same trip in free flow is 4 min 00 s, so traffic adds 5 minutes.

### Same trip, three situations

In **rush hour** (arterials in the centre drop from 60 to 20 km/h), the straight road costs 3 times more, so the route leaves it for local streets and gets longer (4.00 km → 4.50 km). With an **accident** (12 segments of one arterial closed), the cost of those segments is infinite, so the search simply cannot use them and takes a detour of 4.50 km and 8 minutes. The route changes without any special case: the graph's costs changed.

## What it costs and where it stops

- **Tiles**: cheap to serve, but the map data must be rebuilt, and rebuilding is a big batch job. A change on the ground (a new road) shows up after the next build.
- **Routes**: fast if the graph is in memory. Memory limits how big one server's graph can be, so big countries are split into regions. Trips that cross a border need the regions to be stitched together.
- **Live traffic**: only as good as the pings. On a road with few drivers the average is noisy.
- **ETA** is a prediction. It uses current speeds, but traffic in 20 minutes may be different. Real systems blend live speeds with the typical speed for that hour and day.
- **Not covered here**: turn restrictions, one-way streets, tolls, public transport, walking and cycling profiles, and places search (that is [Proximity Service](/?topic=proximity-service&read)).

## How to choose

- **A static map that rarely changes?** Pre-render tiles and put them on a CDN.
- **Need a custom style, dark mode or rotating maps?** Vector tiles.
- **A small graph (a city or a campus)?** A* on an in-memory graph is enough.
- **A country or the world?** Precompute with contraction hierarchies or a similar hierarchy, and split the graph by region.
- **Live traffic matters?** Keep edge costs in a separate table that the planner reads, so changing a speed doesn't rebuild the graph.
- **No signal expected?** Download tiles and a small graph for the region ahead of time.

## ⚠️ Critical Mistakes

- **Using distance as the edge cost.** The shortest road is often not the fastest. Use time.
- **An A* guess that is too high.** The route may be slower than the best one. Divide straight-line distance by the fastest possible speed, not the average one.
- **Rebuilding the graph on every traffic change.** Keep live costs separate and read them at search time.
- **One giant graph on one server.** Split by region and keep each region's graph in memory.
- **Trusting every GPS ping.** Parked cars, GPS jumps near tall buildings and phones on trains produce impossible speeds. Drop them, and wait for several pings before trusting an average.
- **Unversioned tile URLs.** A rebuild then serves a mix of old and new tiles, and you can't tell the CDN to keep the files for a long time.
- **Treating the ETA as a promise.** Show it as a range or keep updating it.

## Interview Q&As

**Q: How do you draw a map for any place in the world, at any zoom, fast?**

A: Cut the world into tiles for each zoom level (4^z tiles at zoom z), build them ahead of time as vector tiles, and serve them from a CDN. The phone asks only for the tiles on screen. Tiles are static and the same for everyone, so almost all requests are answered by a nearby CDN server and the phone's cache.

**Q: How do you find the fastest route?**

A: Model roads as a graph where intersections are nodes and segments are edges with a travel-time cost. Run Dijkstra or A*. A* adds a guess of the time left, such as straight-line distance at the top speed, so it searches towards the goal. On our toy map it settled 241 intersections where Dijkstra settled 1,018, with the same 8-minute answer.

**Q: Why can't you run Dijkstra across a whole country on every request?**

A: Dijkstra grows a circle around the start, so a long trip touches most of the graph. With hundreds of millions of segments and thousands of requests a second, that is too slow. Real systems precompute a hierarchy, such as contraction hierarchies with shortcut edges, so a query searches only a tiny part of the graph.

**Q: How does live traffic change the route?**

A: Phones send GPS pings every few seconds. A Traffic Service averages speeds per road segment and sets each edge's cost to length ÷ speed. A slow road costs more, so the search avoids it. A closed road has infinite cost, so it can't be used at all.

**Q: Why must A*'s guess never be too high?**

A: A* trusts the guess to skip nodes. If the guess overestimates, it may skip the node that lies on the best route and return a slower one. Straight-line distance at the top speed never overestimates, because no path is shorter than a straight line and no road is faster than the top speed.

**Q: How would you build offline maps?**

A: Download the vector tiles and a small road graph for a region ahead of time and store them on the phone. Routing then runs on the phone against the local graph, using speed limits instead of live traffic, and the app refreshes the data when it is back online.

## Related topics

- [Proximity Service](/?topic=proximity-service&read): geohashes and quadtrees for finding what is nearby, the "search" half of a maps app.
- [CDN](/?topic=cdn&read): how tiles reach every user quickly.
- [Consistent Hashing](/?topic=consistent-hashing&read): one way to spread regions or tiles across servers.
- [Message Queue](/?topic=message-queue&read): the stream that carries GPS pings.
- [Metrics & Monitoring System](/?topic=metrics-monitoring&read): another high-volume time-series pipeline.

## Sources

- Dijkstra, E. W., "A note on two problems in connexion with graphs" (1959), and Hart, Nilsson and Raphael, "A Formal Basis for the Heuristic Determination of Minimum Cost Paths" (1968), the original A* paper
- Geisberger et al., "Exact Routing in Large Road Networks Using Contraction Hierarchies", Transportation Science (2012)
- OpenStreetMap wiki: [Slippy map tilenames](https://wiki.openstreetmap.org/wiki/Slippy_map_tilenames) (the tile x/y/z formula used here)
- Mapbox: [Vector Tile Specification](https://github.com/mapbox/vector-tile-spec)
- Measurements: the toy 41 × 41 grid search counts come from the simulator's own code in this topic.

## Why This Matters

"Design Google Maps" is a common interview question because it hides three different designs in one product: static content at huge scale (tiles), graph algorithms (routing) and a real-time data pipeline (traffic). Answering well means splitting the problem, naming the right tool for each part (CDN, A* or a precomputed hierarchy, a stream plus an averaging service), and doing the numbers: 4^z tiles, pings a second, and how much of the graph a search touches. It also shows a habit that matters everywhere: put the slow-changing data (the map) and the fast-changing data (speeds) in separate places.
