import type { Trace } from '@structura/shared'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// The same order screen fetched four ways. Sizes are measured, not guessed: JSON and XML are the
// exact UTF-8 byte length of the strings below; Protobuf is encoded field by field with the real
// wire format (tag byte, then a varint or a length and the bytes).
// A phone on a mobile network is assumed to wait about 100 ms for each round trip.

const RTT_MS = 100

const ORDER = {
  id: 91, status: 'preparing', total: 480, currency: 'INR', restaurantId: 7, userId: 31,
  address: 'Flat 4B, 12 MG Road, Bengaluru', createdAt: '2026-12-13T19:42:10Z', couponCode: null,
  deliveryInstructions: 'Ring the bell', paymentId: 'pay_Nx81', tip: 20,
}
const RESTAURANT = { id: 7, name: 'Dosa Corner', phone: '+91 80 4000 1234', rating: 4.4, cuisine: 'South Indian', open: true, address: '3 Church St, Bengaluru', imageUrl: 'https://img.example.com/r/7.jpg' }
const ITEMS = [
  { id: 1, orderId: 91, name: 'Masala Dosa', qty: 2, price: 120, veg: true, notes: '' },
  { id: 2, orderId: 91, name: 'Filter Coffee', qty: 2, price: 60, veg: true, notes: '' },
  { id: 3, orderId: 91, name: 'Vada', qty: 1, price: 60, veg: true, notes: 'extra chutney' },
]
// what the screen actually shows
const SCREEN = {
  status: ORDER.status, total: ORDER.total,
  restaurant: { name: RESTAURANT.name, phone: RESTAURANT.phone },
  items: ITEMS.map((i) => ({ name: i.name, qty: i.qty })),
}

const bytes = (s: string) => new TextEncoder().encode(s).length
const json = (v: unknown) => JSON.stringify(v)

// --- a tiny Protobuf encoder, enough to measure real sizes ---
function varint(n: number): number[] {
  const out: number[] = []
  do { let b = n & 0x7f; n = Math.floor(n / 128); if (n > 0) b |= 0x80; out.push(b) } while (n > 0)
  return out
}
const str = (field: number, s: string) => { const b = [...new TextEncoder().encode(s)]; return [...varint((field << 3) | 2), ...varint(b.length), ...b] }
const int = (field: number, n: number) => [...varint((field << 3) | 0), ...varint(n)]
const msg = (field: number, inner: number[]) => [...varint((field << 3) | 2), ...varint(inner.length), ...inner]
/** message OrderScreen { string status = 1; int32 total = 2; Restaurant restaurant = 3; repeated Item items = 4; } */
export function protobufScreen(withEta = false): number[] {
  return [
    ...str(1, SCREEN.status),
    ...int(2, SCREEN.total),
    ...msg(3, [...str(1, SCREEN.restaurant.name), ...str(2, SCREEN.restaurant.phone)]),
    ...SCREEN.items.flatMap((i) => msg(4, [...str(1, i.name), ...int(2, i.qty)])),
    ...(withEta ? int(5, 18) : []),
  ]
}

function soapScreen() {
  const items = SCREEN.items.map((i) => `<o:item><o:name>${i.name}</o:name><o:qty>${i.qty}</o:qty></o:item>`).join('')
  return `<?xml version="1.0"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:o="urn:food:orders"><soap:Body><o:GetOrderScreenResponse><o:status>${SCREEN.status}</o:status><o:total>${SCREEN.total}</o:total><o:restaurant><o:name>${SCREEN.restaurant.name}</o:name><o:phone>${SCREEN.restaurant.phone}</o:phone></o:restaurant>${items}</o:GetOrderScreenResponse></soap:Body></soap:Envelope>`
}

export const SIZES = {
  restOrder: bytes(json(ORDER)),
  restRestaurant: bytes(json(RESTAURANT)),
  restItems: bytes(json(ITEMS)),
  graphql: bytes(json({ data: { order: SCREEN } })),
  protobuf: protobufScreen().length,
  soap: bytes(soapScreen()),
  screenJson: bytes(json(SCREEN)),
}

const STYLES = ['REST', 'GraphQL', 'gRPC', 'SOAP']
const CLIENTS = ['Mobile app on 4G', 'Another service in the data centre']
const CHANGES = ['Load the order screen', 'Add a field (eta)', 'Remove a field (couponCode)', 'Send a bad request (qty: -2)']

const simulator: Simulator = {
  fields: [
    { id: 'style', label: 'API style', options: STYLES },
    { id: 'client', label: 'Who calls', options: CLIENTS },
    { id: 'change', label: 'What happens', options: CHANGES },
  ],
  defaults: { style: STYLES[0], client: CLIENTS[0], change: CHANGES[0] },
  run(values) {
    const style = Math.max(0, STYLES.indexOf(values.style))
    const mobile = values.client !== CLIENTS[1]
    const change = Math.max(0, CHANGES.indexOf(values.change))
    const rtt = mobile ? RTT_MS : 1
    const caller = mobile ? 'Mobile App' : 'Internal Service'
    const steps: Trace['steps'] = []
    const S = SIZES

    steps.push({
      text: `The ${mobile ? 'Mobile App' : 'Internal Service'} wants the order screen for order 91: its status, total, the restaurant's name and phone, and each item's name and quantity. That is ${S.screenJson} bytes of data as JSON. ${mobile ? `On 4G each round trip takes about ${RTT_MS} ms.` : 'Inside the data centre a round trip takes about 1 ms.'}`,
      nodes: [caller, 'API Gateway'],
      data: json(SCREEN).replace(/,"/g, ', "'),
    })

    if (change === 0) {
      if (style === 0) {
        const total = S.restOrder + S.restRestaurant + S.restItems
        steps.push({
          text: `REST models data as resources, each at its own URL, read with GET. The screen needs three: the order, its restaurant and its items. The app can only ask for the restaurant once the order says which one, so that is at least 2 round trips (${2 * rtt} ms), often 3. Each response has every field: ${total.toLocaleString('en-US')} bytes for ${S.screenJson} bytes of need. That is over-fetching (more fields than needed) and under-fetching (not enough in one call).`,
          nodes: ['REST API (/orders/91)', 'Orders DB', 'Restaurants DB'],
          data: `GET /orders/91              → 200  ${S.restOrder} B\nGET /restaurants/7          → 200  ${S.restRestaurant} B\nGET /orders/91/items        → 200  ${S.restItems} B\ntotal ${total} B · needed ${S.screenJson} B · ${Math.round((total / S.screenJson) * 10) / 10}× more\nCache-Control: max-age=60  → GETs can be cached by the browser and a CDN`,
        })
      } else if (style === 1) {
        steps.push({
          text: `GraphQL has one endpoint and a typed schema. The app sends a query naming exactly the fields it wants, nested as deep as it needs. The GraphQL Server runs a resolver (a function) per field to fetch them. One round trip (${rtt} ms) and ${S.graphql} bytes back. The cost moves to the server: resolvers can hit the database once per item (the N+1 problem) unless batched with a DataLoader.`,
          nodes: ['GraphQL Server (/graphql)', 'Resolvers', 'Orders DB', 'Restaurants DB'],
          data: `POST /graphql\n{ order(id: 91) { status total restaurant { name phone } items { name qty } } }\n→ 200  ${S.graphql} B  {"data":{"order":{…}}}\nresolvers: order → restaurant (by restaurantId) → items (one query, batched)`,
        })
      } else if (style === 2) {
        steps.push(mobile
          ? {
              text: `gRPC calls a function on the server as if it were local: GetOrderScreen(id). Messages are Protobuf (binary) over HTTP/2: ${S.protobuf} bytes, against ${S.graphql} for the same data as JSON. But browsers can't speak raw gRPC, so a web or phone client needs gRPC-Web or Connect through a proxy, and the binary is hard to read when debugging. It shines between services more than for public clients.`,
              nodes: ['gRPC Server (OrderService)', 'API Gateway'],
              data: `rpc GetOrderScreen(OrderId) returns (OrderScreen);\n→ ${S.protobuf} B Protobuf (JSON: ${S.graphql} B)\nbrowser/mobile: gRPC-Web or Connect via a proxy`,
            }
          : {
              text: `Between services gRPC is the usual pick: a .proto file defines the service, both sides get generated code with types, and Protobuf over one long-lived HTTP/2 connection sends ${S.protobuf} bytes instead of ${S.graphql} as JSON, with many calls in flight on the same connection. Deadlines travel with the call, so the server knows when to give up.`,
              nodes: ['gRPC Server (OrderService)', 'Orders DB'],
              data: `rpc GetOrderScreen(OrderId) returns (OrderScreen);\nclient.getOrderScreen({id: 91}, {deadline: now + 200ms})\n→ ${S.protobuf} B, 1 round trip (${rtt} ms)`,
            })
      } else {
        steps.push({
          text: `SOAP sends an XML envelope to one endpoint, described by a WSDL file (an XML contract listing every operation and type). It is strict and verbose: ${S.soap} bytes for the same screen, ${Math.round((S.soap / S.protobuf) * 10) / 10}× the Protobuf size. You meet it in banks, insurance and government systems, often with WS-Security for signing messages.`,
          nodes: ['SOAP Endpoint (WSDL)'],
          data: `POST /OrderService  Content-Type: text/xml; SOAPAction: "GetOrderScreen"\n<soap:Envelope>…<o:GetOrderScreenResponse>…</soap:Envelope>\n→ ${S.soap} B XML`,
        })
      }
    } else if (change === 1) {
      const how = [
        `REST: add "eta": 18 to GET /orders/91. Old clients ignore fields they don't know, so this is safe without a new version.`,
        `GraphQL: add eta: Int to the Order type. Old queries don't ask for it and get exactly what they got before.`,
        `gRPC: add int32 eta = 5; with a new field number. Old clients skip unknown fields; the message grows to ${protobufScreen(true).length} bytes.`,
        `SOAP: add <eta> to the WSDL's schema. Clients that validate strictly against the old schema may reject the new element, so it often means a new WSDL version.`,
      ]
      steps.push({
        text: `Adding a field. ${how[style]} Adding is the easy direction in every style.`,
        nodes: [['REST API (/orders/91)', 'GraphQL Server (/graphql)', 'gRPC Server (OrderService)', 'SOAP Endpoint (WSDL)'][style], 'OpenAPI Spec'],
        data: ['{ …, "eta": 18 }', 'type Order { … eta: Int }', 'message OrderScreen { … int32 eta = 5; }', '<xs:element name="eta" type="xs:int" minOccurs="0"/>'][style],
      })
    } else if (change === 2) {
      const how = [
        `REST: removing couponCode breaks any client that reads it. Mark it deprecated (a Deprecation header and a Sunset date), watch who still reads it, and remove it in /v2, or keep both versions running for a while.`,
        `GraphQL: mark it couponCode: String @deprecated(reason: "use discounts"). Tools warn developers, and the server logs which clients still query it. Remove it when they stop. GraphQL APIs usually evolve without versions.`,
        `gRPC: delete the field but mark its number reserved, so nobody reuses 4 for something else and old clients don't misread new data.`,
        `SOAP: publish a new WSDL version and run both until every partner has moved.`,
      ]
      steps.push({
        text: `Removing a field is a breaking change in every style. ${how[style]}`,
        nodes: [['REST API (/orders/91)', 'GraphQL Server (/graphql)', 'gRPC Server (OrderService)', 'SOAP Endpoint (WSDL)'][style], 'OpenAPI Spec'],
        data: [
          'Deprecation: @1767225600\nSunset: Fri, 01 May 2027 00:00:00 GMT\nLink: </v2/orders/91>; rel="successor-version"',
          'type Order { couponCode: String @deprecated(reason: "Use discounts") }',
          'message Order { reserved 4; reserved "coupon_code"; }',
          'OrderService_v2.wsdl alongside OrderService_v1.wsdl',
        ][style],
      })
    } else {
      const how = [
        { text: `REST: the Valid request? check (a schema built from the OpenAPI Spec) rejects it before any business code runs, with 422 Unprocessable Content and a problem+json body saying which field and why. 400 Bad Request is for a body that can't be parsed at all.`, data: `PATCH /orders/91/items/1  {"qty": -2}\n← 422  Content-Type: application/problem+json\n{"type":"https://api.example.com/errors/validation","title":"Invalid request","status":422,\n "errors":[{"field":"qty","message":"must be at least 1"}]}` },
        { text: `GraphQL: the schema rejects wrong types before resolvers run (qty is Int!, so "two" fails). A rule like "at least 1" is checked in the resolver. Errors come back in an "errors" array, usually with HTTP 200, so monitoring must read the body, not only the status.`, data: `mutation { updateItem(id: 1, qty: -2) { qty } }\n← 200 {"data":{"updateItem":null},\n       "errors":[{"message":"qty must be at least 1","path":["updateItem"],\n                  "extensions":{"code":"BAD_USER_INPUT"}}]}` },
        { text: `gRPC: generated types stop wrong types at compile time; the server checks the value and returns status INVALID_ARGUMENT (code 3) with details. gRPC has its own 17 status codes, carried in trailers, not HTTP status codes.`, data: `UpdateItem({item_id: 1, qty: -2})\n← status: INVALID_ARGUMENT (3)\n  message: "qty must be at least 1"\n  details: BadRequest{field_violations:[{field:"qty"}]}` },
        { text: `SOAP: the request is checked against the WSDL's XML Schema; the server answers with a soap:Fault, sent with HTTP 500 in SOAP 1.1.`, data: `← 500 <soap:Fault><faultcode>soap:Client</faultcode>\n        <faultstring>qty must be at least 1</faultstring></soap:Fault>` },
      ][style]
      steps.push({ text: `A bad request: quantity -2. ${how.text}`, nodes: ['Valid request?', 'OpenAPI Spec'], data: how.data })
    }

    const advice = [
      mobile ? 'REST fits public APIs: plain HTTP, cacheable GETs, every tool understands it.' : 'Between services REST works, but JSON and many small calls cost more than gRPC.',
      mobile ? 'GraphQL fits apps with many screens wanting different shapes of the same data.' : 'Between services GraphQL is rarely worth its server-side cost.',
      mobile ? 'For a phone, gRPC needs a proxy; teams often use it inside and put REST or GraphQL at the edge.' : 'gRPC fits here: typed contracts, small messages, streaming and deadlines.',
      'SOAP is for integrating with systems that already speak it; new APIs rarely choose it.',
    ]
    steps.push({ text: advice[style], nodes: [caller], data: `REST ${S.restOrder + S.restRestaurant + S.restItems} B (3 calls) · GraphQL ${S.graphql} B · gRPC ${S.protobuf} B · SOAP ${S.soap} B` })

    return { input: `${STYLES[style]} · ${mobile ? 'mobile' : 'internal'} · ${CHANGES[change]}`, steps }
  },
}

export const apiStyles: StaticTopic = {
  kind: 'static',
  difficulty: 'Intermediate',
  id: 'api-styles',
  title: 'REST vs GraphQL vs gRPC',
  blurb: 'Four ways to design an API (REST, GraphQL, gRPC and SOAP), with status codes, validation, versioning and OpenAPI docs',
  guides: [],
  takeaways: [
    'REST exposes resources at URLs with HTTP methods and status codes; it is simple, cacheable and understood by every tool, but a screen may need several calls and get more fields than it uses.',
    'GraphQL has one endpoint where the client asks for exactly the fields it needs in one request; the cost moves to the server (N+1 queries, caching, query limits).',
    'gRPC calls typed functions defined in a .proto file, sending small binary Protobuf messages over HTTP/2; ideal between services, awkward for browsers.',
    'SOAP is the older XML style with a WSDL contract, still common in banks, insurance and government.',
    'Validate requests at the edge against a schema, and answer with the right status code (400, 401, 403, 404, 409, 422, 429, 500) and a consistent error body.',
    'Adding a field is safe; removing or renaming one breaks clients, so deprecate, version (/v2, headers, dates) and document the contract with OpenAPI.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [{ id: 'apis', label: 'One backend, four API styles' }],
    nodes: [
      { id: 'app', label: 'Mobile App', shape: 'ellipse', color: 'blue', group: null },
      { id: 'svc', label: 'Internal Service', shape: 'rectangle', color: 'blue', group: null },
      { id: 'gw', label: 'API Gateway', shape: 'rectangle', color: 'violet', group: null },
      { id: 'valid', label: 'Valid request?', shape: 'diamond', color: 'violet', group: null },
      { id: 'spec', label: 'OpenAPI Spec', shape: 'rectangle', color: 'green', group: null },
      { id: 'rest', label: 'REST API (/orders/91)', shape: 'rectangle', color: 'violet', group: 'apis' },
      { id: 'gql', label: 'GraphQL Server (/graphql)', shape: 'rectangle', color: 'violet', group: 'apis' },
      { id: 'res', label: 'Resolvers', shape: 'rectangle', color: 'orange', group: 'apis' },
      { id: 'grpc', label: 'gRPC Server (OrderService)', shape: 'rectangle', color: 'violet', group: 'apis' },
      { id: 'soap', label: 'SOAP Endpoint (WSDL)', shape: 'rectangle', color: 'violet', group: 'apis' },
      { id: 'odb', label: 'Orders DB', shape: 'rectangle', color: 'green', group: null },
      { id: 'rdb', label: 'Restaurants DB', shape: 'rectangle', color: 'green', group: null },
    ],
    edges: [
      { from: 'app', to: 'gw', label: 'HTTPS', dashed: false },
      { from: 'svc', to: 'grpc', label: 'HTTP/2 + Protobuf', dashed: false },
      { from: 'gw', to: 'valid', label: 'check body', dashed: false },
      { from: 'spec', to: 'valid', label: 'schema', dashed: true },
      { from: 'valid', to: 'rest', label: 'GET /orders/91', dashed: false },
      { from: 'valid', to: 'gql', label: 'POST /graphql', dashed: false },
      { from: 'valid', to: 'soap', label: 'XML envelope', dashed: false },
      { from: 'gql', to: 'res', label: 'one per field', dashed: false },
      { from: 'rest', to: 'odb', label: 'SQL', dashed: false },
      { from: 'rest', to: 'rdb', label: 'SQL', dashed: false },
      { from: 'res', to: 'odb', label: 'batched', dashed: false },
      { from: 'res', to: 'rdb', label: 'batched', dashed: false },
      { from: 'grpc', to: 'odb', label: 'SQL', dashed: false },
      { from: 'soap', to: 'odb', label: 'SQL', dashed: false },
    ],
  },
  database: null,
  explanation: {
    title: 'REST vs GraphQL vs gRPC',
    summary:
      'An API is the contract other programs use to talk to yours. REST, the most common style, exposes resources at URLs and uses HTTP methods and status codes. GraphQL gives clients one endpoint and a typed schema, so they ask for exactly the fields they want in one request. gRPC calls typed functions defined in a .proto file and sends small binary messages over HTTP/2, which makes it the usual choice between services. SOAP is the older XML style with a WSDL contract. Whatever the style, a good API validates requests, returns clear errors, changes without breaking clients, and is documented, usually with OpenAPI.',
    sections: [
      {
        heading: 'Overview',
        body: 'The example: a food app\'s order screen needs the order\'s status and total, the restaurant\'s name and phone, and each item\'s name and quantity.\n\n- **REST**: three GETs, each returning every field.\n- **GraphQL**: one query naming exactly those fields.\n- **gRPC**: one typed call, a binary reply.\n- **SOAP**: one XML envelope.\n\nThe simulator measures the real bytes of each, then adds a field, removes one and sends a bad request.',
      },
      {
        heading: 'Requirements',
        body: '- Give each client the data it needs in as few round trips as possible.\n- A clear contract both sides can rely on and generate code from.\n- Reject bad input early with useful errors.\n- Change the API without breaking existing clients.\n- Documentation developers can read and try.',
      },
      {
        heading: 'Capacity estimates',
        body: '- REST, 3 calls: GET /orders/91 is 266 bytes, /restaurants/7 is 189, /orders/91/items is 263: 718 bytes for 179 bytes of need.\n- GraphQL: 197 bytes in 1 round trip.\n- gRPC (Protobuf): 72 bytes.\n- SOAP (XML): 517 bytes.\n- On 4G at about 100 ms a round trip, 2 dependent REST calls cost at least 200 ms before any work; one GraphQL call costs 100 ms.',
      },
      {
        heading: 'Step by step',
        body: '1. The Mobile App calls the API Gateway; an Internal Service calls the gRPC Server (OrderService) directly.\n2. Valid request? checks the body against the OpenAPI Spec (or the GraphQL schema, or the .proto types).\n3. REST: the REST API (/orders/91) reads the Orders DB and Restaurants DB.\n4. GraphQL: the GraphQL Server (/graphql) runs Resolvers, batched, against both databases.\n5. gRPC: the gRPC Server (OrderService) answers with Protobuf.\n6. SOAP: the SOAP Endpoint (WSDL) answers with an XML envelope.',
      },
      {
        heading: 'Components',
        body: '- Mobile App: a public client on a slow network.\n- Internal Service: another backend in the same data centre.\n- API Gateway: the entry point; authentication, rate limits, routing.\n- Valid request?: schema validation before business code.\n- OpenAPI Spec: the machine-readable description of the REST API.\n- REST API (/orders/91): resources at URLs, HTTP methods and status codes.\n- GraphQL Server (/graphql): one endpoint, a typed schema, client-chosen fields.\n- Resolvers: GraphQL\'s functions that fetch each field.\n- gRPC Server (OrderService): typed remote functions over HTTP/2 with Protobuf.\n- SOAP Endpoint (WSDL): XML messages described by a WSDL contract.\n- Orders DB: orders and items.\n- Restaurants DB: restaurants.',
      },
      {
        heading: 'Key decisions',
        body: '- Public API: REST (or GraphQL if clients need very different shapes).\n- Between services: gRPC, or REST if simplicity matters more than bytes.\n- Many screens and clients over one data graph: GraphQL, with a BFF owner.\n- Versioning: additive changes without a version; breaking ones with /v2, a header or a date version, plus deprecation and sunset dates.\n- Errors: one format everywhere (RFC 9457 problem details for REST).',
      },
      {
        heading: 'Scaling and failure',
        body: '- REST chattiness on mobile: add a BFF or composite endpoints.\n- GraphQL N+1: batch resolvers with DataLoader; limit query depth and cost so one query can\'t load the whole database.\n- GraphQL caching: no plain HTTP caching of POST /graphql; use persisted queries and client caches.\n- gRPC load balancing: one long HTTP/2 connection pins a client to one server; balance per request (a proxy like Envoy, or client-side balancing).\n- Breaking changes: contract tests in CI compare the new spec with the old.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- REST vs GraphQL vs gRPC: when would you pick each?\n- What is over-fetching and under-fetching?\n- What is the N+1 problem in GraphQL, and how do you fix it?\n- 400 vs 422, 401 vs 403, 409 vs 412?\n- How do you version an API, and how do you remove a field safely?\n- Why is gRPC faster, and why can\'t browsers use it directly?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'REST: resources, status codes, validation and problem details',
        language: 'javascript',
        source: `import express from 'express'
import { z } from 'zod'

const app = express()
app.use(express.json())

const UpdateItem = z.object({ qty: z.number().int().min(1).max(20) })

app.get('/v1/orders/:id', async (req, res) => {
  const order = await orders.byId(Number(req.params.id))
  if (!order) return problem(res, 404, 'Order not found')
  if (order.userId !== req.user.id) return problem(res, 403, 'Not your order')   // signed in, but not allowed
  res.set('Cache-Control', 'private, max-age=30').json(order)
})

app.patch('/v1/orders/:id/items/:itemId', async (req, res) => {
  const parsed = UpdateItem.safeParse(req.body)
  if (!parsed.success)                                                            // well-formed JSON, invalid values
    return problem(res, 422, 'Invalid request', parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })))
  const item = await items.update(req.params.itemId, parsed.data)
  res.json(item)
})

// RFC 9457 problem details: one error shape for every endpoint
function problem(res, status, title, errors) {
  res.status(status).type('application/problem+json')
    .json({ type: \`https://api.example.com/errors/\${status}\`, title, status, ...(errors && { errors }) })
}`,
        versions: [
          {
            language: 'java',
            source: `@RestController
@RequestMapping("/v1/orders")
class OrderController {
  record UpdateItem(@Min(1) @Max(20) int qty) {}

  @GetMapping("/{id}")
  ResponseEntity<Order> get(@PathVariable long id, @AuthenticationPrincipal User user) {
    Order order = orders.byId(id).orElseThrow(() -> new ErrorResponseException(HttpStatus.NOT_FOUND));
    if (order.userId() != user.id()) throw new ErrorResponseException(HttpStatus.FORBIDDEN);
    return ResponseEntity.ok().cacheControl(CacheControl.maxAge(Duration.ofSeconds(30)).cachePrivate()).body(order);
  }

  @PatchMapping("/{id}/items/{itemId}")
  Item update(@PathVariable long itemId, @Valid @RequestBody UpdateItem body) {   // @Valid → 400 with details
    return items.update(itemId, body.qty());
  }
}
// spring.mvc.problemdetails.enabled=true  → errors are sent as application/problem+json`,
          },
        ],
      },
      {
        title: 'GraphQL: schema, resolvers and the N+1 fix',
        language: 'javascript',
        source: `import { createSchema, createYoga } from 'graphql-yoga'
import DataLoader from 'dataloader'

const schema = createSchema({
  typeDefs: /* GraphQL */ \`
    type Restaurant { id: ID!, name: String!, phone: String }
    type Item { name: String!, qty: Int! }
    type Order {
      id: ID!, status: String!, total: Int!
      restaurant: Restaurant!
      items: [Item!]!
      couponCode: String @deprecated(reason: "Use discounts")
    }
    type Query { order(id: ID!): Order, orders(last: Int = 20): [Order!]! }
  \`,
  resolvers: {
    Query: { order: (_, { id }) => db.orders.byId(id), orders: (_, { last }) => db.orders.recent(last) },
    Order: {
      // Without batching, 20 orders → 20 restaurant queries (the N+1 problem).
      // DataLoader collects the ids asked for in one tick and loads them in ONE query.
      restaurant: (order, _, ctx) => ctx.restaurants.load(order.restaurantId),
      items: (order) => db.items.forOrder(order.id),
    },
  },
})

const yoga = createYoga({
  schema,
  context: () => ({ restaurants: new DataLoader((ids) => db.restaurants.byIds(ids)) }),  // new per request
})`,
      },
      {
        title: 'gRPC: the .proto contract and a call with a deadline',
        language: 'javascript',
        source: `// order.proto
// syntax = "proto3";
// service OrderService { rpc GetOrderScreen (OrderId) returns (OrderScreen); }
// message OrderId { int64 id = 1; }
// message Restaurant { string name = 1; string phone = 2; }
// message Item { string name = 1; int32 qty = 2; }
// message OrderScreen {
//   string status = 1; int32 total = 2; Restaurant restaurant = 3; repeated Item items = 4;
//   int32 eta = 5;          // added later: old clients skip it
//   reserved 6;             // a removed field's number, never reused
// }
import grpc from '@grpc/grpc-js'
import protoLoader from '@grpc/proto-loader'

const proto = grpc.loadPackageDefinition(protoLoader.loadSync('order.proto'))
const client = new proto.OrderService('orders:50051', grpc.credentials.createInsecure())

client.getOrderScreen({ id: 91 }, { deadline: Date.now() + 200 }, (err, screen) => {
  if (err?.code === grpc.status.DEADLINE_EXCEEDED) return console.log('orders too slow, show cached screen')
  if (err) throw err
  console.log(screen.status, screen.items.length)   // typed fields, 72 bytes on the wire
})`,
        versions: [
          {
            language: 'java',
            source: `// Generated from order.proto by protoc with the grpc-java plugin
ManagedChannel channel = ManagedChannelBuilder.forTarget("orders:50051").usePlaintext().build();
OrderServiceGrpc.OrderServiceBlockingStub orders = OrderServiceGrpc.newBlockingStub(channel);

try {
  OrderScreen screen = orders.withDeadlineAfter(200, TimeUnit.MILLISECONDS)
      .getOrderScreen(OrderId.newBuilder().setId(91).build());
  System.out.println(screen.getStatus() + " " + screen.getItemsCount());
} catch (StatusRuntimeException e) {
  if (e.getStatus().getCode() == Status.Code.DEADLINE_EXCEEDED) { /* fall back */ }
  else throw e;
}`,
          },
        ],
      },
      {
        title: 'Calling each style from the command line',
        language: 'bash',
        source: `# REST
curl -s https://api.example.com/v1/orders/91 -H 'Authorization: Bearer $TOKEN'

# GraphQL: one POST, the query names the fields
curl -s https://api.example.com/graphql -H 'Content-Type: application/json' \\
  -d '{"query":"{ order(id: 91) { status total restaurant { name phone } items { name qty } } }"}'

# gRPC: grpcurl reads the service from the server's reflection API
grpcurl -plaintext -d '{"id": 91}' orders:50051 OrderService/GetOrderScreen

# Lint an OpenAPI file and fail CI on a breaking change against main
npx @redocly/cli lint openapi.yaml
npx oasdiff breaking main/openapi.yaml openapi.yaml --fail-on ERR`,
      },
    ],
    related: ['API gateway', 'Pagination', 'Payment idempotency'],
  },
  simulator,
}
