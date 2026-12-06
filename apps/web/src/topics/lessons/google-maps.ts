import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'Three jobs in one app',
      text: 'A maps app draws the map, finds a route and predicts when you will arrive. These are three different systems, because the map almost never changes, a route depends on your trip, and traffic changes every few seconds.',
      focus: ['Phone (Maps app)', 'Tile CDN', 'Route Planner', 'Traffic Service'],
    },
    {
      title: 'The map is made of tiles',
      text: 'The world is cut into square tiles. Each zoom level splits every tile into 4, so zoom z has 4^z tiles. The phone asks only for the tiles on screen.',
      focus: ['Phone (Maps app)', 'Tile Store (vector tiles)'],
      example: 'zoom 14: 4^14 = 268,435,456 tiles\nGET /tiles/14/11723/7596.pbf',
      remember: 'One more zoom level means 4 times the tiles.',
    },
    {
      title: 'A CDN serves the tiles',
      text: 'A tile changes only when the map is rebuilt. So a CDN (servers near you that keep copies of files) answers almost every request. Only a miss goes back to the Tile Store.',
      focus: ['Tile CDN', 'Tile Store (vector tiles)', 'Map Builder (offline)'],
    },
    {
      title: 'Roads are a graph',
      text: 'Each intersection is a node. Each road segment is an edge. The edge cost is the time to drive it, not the length. 250 m at 60 km/h takes 15 s; 250 m at 30 km/h takes 30 s.',
      focus: ['Road Graph (in memory)', 'Road Network DB'],
      example: '250 m ÷ 16.7 m/s = 15 s (arterial)\n250 m ÷ 8.3 m/s = 30 s (local street)',
    },
    {
      title: 'Dijkstra grows a circle',
      text: 'Dijkstra always settles the closest unsettled intersection next, so it spreads like a ripple until it reaches the goal. It finds the fastest route, but on a long trip it searches almost the whole map.',
      focus: ['Route Planner', 'Road Graph (in memory)'],
      example: 'Hebbal → Electronic City:\n1,618 of 1,681 intersections searched',
    },
    {
      title: 'A* adds a guess',
      text: 'A* adds a guess of the time left: straight-line distance at the top speed. It searches towards the goal. The guess must never be too high, or A* could return a slower route.',
      focus: ['Route Planner'],
      example: 'Jayanagar → Indiranagar, free flow:\nDijkstra 333, A* 17 intersections, both 4 min',
      remember: 'Same answer, much less work.',
    },
    {
      title: 'Live speeds change the route',
      text: 'Phones send a GPS ping every 5 seconds. The Traffic Service averages the speeds on each road and sets its cost to length ÷ speed. A closed road gets infinite cost, so no route can use it.',
      focus: ['GPS Probe Stream', 'Traffic Service'],
      example: '10 million drivers ÷ 5 s = 2 million pings a second',
    },
    {
      title: 'Same trip, new route',
      text: 'In our toy city, closing part of the straight road turns a 4 min, 4.00 km trip into 8 min, 4.50 km. Rush hour makes it 9 min. The ETA Service just adds up the edge times on the path.',
      focus: ['ETA Service', 'Route Planner'],
      example: 'free flow 4 min · accident 8 min · rush hour 9 min',
    },
    {
      title: 'Country scale',
      text: 'Even A* is too slow for a whole country with thousands of requests a second. Real systems precompute shortcuts over minor roads (contraction hierarchies), so a search touches only a tiny part of the graph.',
      focus: ['Route Planner', 'Map Builder (offline)'],
      remember: 'Precompute what rarely changes; read live what does.',
    },
  ],
  quiz: [
    {
      question: 'Zoom 15 has 4^15 tiles. How many tiles does zoom 16 have?',
      options: ['2 times as many', 'About 4 times as many', '16 times as many', 'The same'],
      answer: 1,
      why: 'Each zoom level splits every tile into 4, so the count multiplies by 4.',
    },
    {
      question: 'Why must the guess in A* never be higher than the true time left?',
      options: ['It makes the code shorter', 'A too-high guess can make A* skip the best route and return a slower one', 'The guess is stored in the tile', 'Roads are one-way'],
      answer: 1,
      why: 'A* trusts the guess to skip nodes. A guess that is too high may skip a node on the best route.',
    },
    {
      question: 'A road is closed after an accident. What does the Route Planner do?',
      options: ['Deletes the road from the map tiles', 'Rebuilds the whole graph', 'Gives the segment infinite cost, so no route uses it', 'Asks the user to pick a road'],
      answer: 2,
      why: 'Only the edge cost changes. The search treats an infinite-cost edge as unusable.',
    },
  ],
}

export default lesson
