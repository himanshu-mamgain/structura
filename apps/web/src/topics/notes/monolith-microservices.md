# Monolith vs Microservices

> 💡 **TL;DR**: A **monolith** is one program: one codebase, one build, one deploy, usually one database. Parts call each other as plain functions and share one database transaction, so it is the simplest and fastest way to start. **Microservices** split the system into small programs, each owning one business area (catalog, orders, payments) and its own database, deployed and scaled on its own. That buys **team independence**, **separate scaling** and **crash isolation**, and costs network calls, partial failures, no transactions across databases, and a lot more operations work. A **modular monolith** sits in between: one deployable, with strict modules inside. **Service-oriented architecture** (SOA) is the older, enterprise way of building services, often joined through a central bus. A **backend for frontend** (BFF) is a small backend made for one client app. Rule of thumb: start with a modular monolith, and split out a service only when one part needs to scale, deploy, fail or be owned on its own.

## At a glance

| Question | Monolith | Modular monolith | Microservices |
|---|---|---|---|
| Deployables | 1 | 1 | One per service |
| Databases | 1 shared | 1, each module owns its tables | One per service |
| A call between parts | A function call (nanoseconds) | A function call through a public interface | A network call (about 1 ms, and it can fail) |
| Consistency | One transaction | One transaction | Sagas and events (eventually consistent) |
| Scaling | Copy the whole app | Copy the whole app | Scale only the busy service |
| One part crashes | Everything is down | Everything is down | Only that service is down |
| Team size it suits | 1 to a few teams | A few to many teams | Many teams |
| Operations work | One pipeline, one dashboard | One pipeline | A pipeline, dashboards, alerts and on-call per service |

## What a monolith is

A **monolith** is an application built and deployed as one unit. The whole shop (product pages, cart, checkout, payments, admin) is one codebase that builds into one artefact: a `shop.jar`, one Node.js app, one Rails app. You deploy it by replacing the running copies with the new build.

What it gives you:

- **Simple calls.** `orders.placeOrder()` calls `catalog.reserveStock()` directly. No network, no serialisation, no timeouts.
- **One transaction.** Stock, order and payment rows are written in one database transaction: all saved or none.
- **One thing to run.** One build, one deploy, one set of logs, one place to debug.
- **Easy refactoring.** Rename a function and the compiler or tests find every caller.

Where it hurts as it grows:

- **Coupling.** With no walls inside, any code can call any other code and read any table. After a few years a change to orders breaks payments in ways nobody predicted.
- **Everyone ships together.** 25 teams share one build and one deploy queue.
- **Scaling is all or nothing.** If browsing is 90% of the traffic, you still copy the payment code to scale it.
- **One crash takes everything down.** A memory leak in payments kills the process that also serves the product pages.

A monolith is not "legacy" or "bad". Shopify, Stack Overflow and Basecamp have run very large businesses on monoliths.

## What a modular monolith is

A **modular monolith** is one deployable, split inside into **modules** with hard boundaries. Each module (catalog, orders, payments) owns its code and its tables, and other modules may use only its **public interface**: a few exported functions. Its internals are private.

The boundary is enforced by tools, not by good intentions: a lint rule that blocks imports from `catalog/internal/`, Java packages checked by Spring Modulith or ArchUnit, separate build modules in Gradle or Maven, or separate packages in a monorepo.

You keep the monolith's simple calls and single transaction, and you get the clean boundaries you would need if you ever split a module into a service. That is why it is the usual recommendation for a new product.

## What microservices are

A **microservice** is a small, independently deployable program that owns one **business capability** (a job the business does: the catalog, ordering, payments) and its own data. A **microservice architecture** is a system made of many of them.

The rules that make it work:

1. **Each service owns its database.** No other service reads its tables. Others ask through its API or listen to its events.
2. **Each service deploys on its own.** A change to payments doesn't need a release of orders.
3. **Services talk over the network**: synchronous HTTP or gRPC (a fast binary protocol) for questions that need an answer now, and asynchronous events through a broker such as Kafka for "this happened".
4. **One team owns each service**, from code to on-call.

What it buys:

- **Independent deploys**: each team ships when it is ready.
- **Independent scaling**: run 9 copies of the catalog and 2 of payments.
- **Failure isolation**: a payments crash doesn't stop browsing, if callers handle it.
- **Freedom of technology**: one service in Go, another in Python, if there is a reason.

What it costs:

- **The network.** Every call can be slow or fail. You need timeouts, retries with backoff and circuit breakers.
- **Availability multiplies.** Three services in a row, each up 99.9%, are up together 0.999 × 0.999 × 0.999 = 99.7%: about 130 minutes down a month instead of 43.
- **No transaction across services.** An order, its stock and its payment live in three databases. You need a [saga](/topic/saga-outbox/?read) (steps with undo steps) and the outbox pattern, and you accept **eventual consistency**: for a short time, data in different services may disagree.
- **Operations.** Each service needs a pipeline, monitoring, alerts, logs, on-call and a database. Following one request across services needs **distributed tracing** (an ID passed along with every call).
- **Testing and versioning.** You can't change an API and its callers in one commit; changes must stay backwards compatible.

### The distributed monolith

The worst outcome is a **distributed monolith**: services that share a database, or must be deployed together, or call each other in long synchronous chains. It has every cost of microservices and none of the benefits. The usual cause is splitting by technical layer ("a database service", "a validation service") instead of by business capability, or splitting before the boundaries are understood.

## What SOA is, and how it differs

**Service-oriented architecture** (SOA) is the idea, popular in large companies in the 2000s, of building systems out of reusable **services** that talk over a network. It usually meant:

- Large, shared services (a "customer service" used by every department), often with shared databases.
- Communication through an **enterprise service bus** (ESB): central middleware that routes, transforms and orchestrates messages between services.
- Contracts written in SOAP (an XML-based message format) and WSDL (an XML file describing a service's operations).

Microservices kept the "services over a network" idea and changed the rest: smaller services, each owning its data, **smart endpoints and dumb pipes** (logic lives in the services, the network just carries messages), and lightweight protocols (HTTP with JSON, gRPC, Kafka). The ESB, which became a central bottleneck owned by one team, is what microservices most clearly reject.

## What a backend for frontend is

A **backend for frontend** (BFF) is a small backend built for one kind of client: one for the mobile app, one for the website. It sits between the client and the services.

The order screen on a phone needs data from the Order, Catalog and Payment services. Without a BFF the phone makes three calls over a slow mobile network and downloads fields it never shows. With a BFF it makes one call; the BFF makes three fast calls inside the data centre, in parallel, and returns only what that screen needs (a small thumbnail instead of the large image).

It differs from an [API gateway](/topic/api-gateway/?read): the gateway is one shared entry point that routes, authenticates and rate-limits for every client; a BFF holds client-specific logic and is usually owned by the team that builds that client. Many systems use both: client → BFF → gateway → services.

## One shop, worked through

Assumptions, so every number can be checked: normal traffic is 1k requests a second, 90% browsing and 10% checkout. A monolith copy handles 500 a second in 2 GB of memory. A service instance handles 1k a second in 0.5 GB, and every service runs at least 2 instances so one can fail. Each part is up 99.9% of the time.

| Situation | Monolith | Microservices |
|---|---|---|
| Normal day | 1,000 ÷ 500 = 2 copies × 2 GB = **4 GB** | 2 catalog + 2 orders + 2 payments = 6 × 0.5 GB = **3 GB** |
| Sale: browsing ×10 (9.1k a second) | 9,100 ÷ 500 = 18.2 → 19 copies × 2 GB = **38 GB** | 9,000 ÷ 1,000 = 9 catalog + 2 + 2 = 13 × 0.5 GB = **6.5 GB** |
| Checkout needs up | 1 program: 99.9%, about 43 min down a month | Gateway, orders, payments: 0.999³ = 99.7%, about 130 min |
| Memory leak in payments | The process dies: the whole shop is down | Payments restarts; browsing and orders work, payments wait in Kafka |
| Rename "paid" to "captured" | 1 commit, 1 deploy, 1 migration | Expand and contract: 3 deploys by 2 teams |
| 200 engineers (25 teams), 30-minute deploys | 8 hours ÷ 30 min = 16 deploy slots a day for 25 teams | Each team deploys its own service whenever ready |

The monolith wins on simplicity and consistency; microservices win on scaling one part, isolating failure and letting many teams ship. With 5 engineers, three services, three databases, a gateway and Kafka are more operations work than product work.

### Expand and contract

Changing a field that another service reads takes steps, because the two can't deploy at the same instant:

1. **Expand**: the Order Service sends both the old field and the new one: `{ "status": "paid", "state": "captured" }`.
2. **Migrate**: every reader switches to the new field.
3. **Contract**: the Order Service stops sending the old one.

## Splitting a monolith: the strangler fig

You almost never rewrite a monolith from scratch. You **strangle** it: build new pieces beside it and move traffic over one part at a time, until the old code can be deleted (the name comes from a vine that grows around a tree).

1. **Find the seams.** Draw the business capabilities and the data each one owns. Good first candidates change often, scale differently or are owned by one team (notifications, search, payments).
2. **Make it a module first.** Give the part a public interface inside the monolith and stop other code reading its tables.
3. **Put a router in front.** The [API gateway](/topic/api-gateway/?read) or a proxy sends `/payments/*` to the new service and everything else to the monolith.
4. **Move the data.** Copy the tables to the service's own database, keep them in sync (change data capture or events), then switch the writes.
5. **Delete the old code**, and pick the next seam.

## How to choose

- **New product, one or a few teams?** A modular monolith. You can split later along the module boundaries.
- **One part needs very different scaling** (browsing ×10, a heavy video encoder)? Split that part out.
- **One part must not take the rest down** (an unreliable third party, untrusted code)? Isolate it as a service.
- **Many teams blocked on one deploy queue?** Split along team boundaries. **Conway's law** says a system's structure ends up mirroring the communication structure of the organisation that builds it, so design services and teams together.
- **Strong consistency across the parts** (money moving between accounts)? Keep those parts together.
- **Can't yet run it**: no automated deploys, monitoring, tracing or on-call? Don't split yet.
- **Many client types with different needs?** Add a BFF per client.

## ⚠️ Critical Mistakes

- **Starting with microservices.** A new product's boundaries are guesses; wrong boundaries between services are expensive to move.
- **Sharing a database between services.** One team's migration breaks another's, and nobody owns the data. It is a distributed monolith.
- **Splitting by technical layer** ("API service", "data service") instead of business capability. Every feature then crosses every service.
- **Long chains of synchronous calls.** Each hop adds latency and multiplies the chance of failure. Use events where the caller doesn't need the answer now.
- **No timeouts.** One slow service holds every caller's threads until all are stuck.
- **Expecting a transaction across services.** There isn't one: design the saga, the undo steps and the outbox.
- **No tracing or correlation IDs.** A failed checkout becomes a search through five services' logs.
- **A modular monolith with no enforced boundaries.** Without a lint rule or a build check, "modules" erode back into a tangled monolith.

## Interview Q&As

**Q: Architecture and data-scaling trade-offs: microservices versus monolithic design, and sharding versus replication.** ([J.P. Morgan, PracHub](https://prachub.com/interview-questions/architecture-and-data-scaling-trade-offs))

A: They are separate decisions: you can run a monolith on a sharded database, or microservices on one replicated database. For the architecture, a monolith gives simple calls, one transaction and one deploy; microservices give independent deploys, scaling and failure isolation at the cost of network calls, eventual consistency and more operations. I'd start with a modular monolith and split a part when it needs separate scaling, deploys or ownership. For data, replication copies the whole database to more machines, which helps reads and availability; sharding splits rows across machines, which is the only way to grow writes and size past one machine, at the cost of cross-shard queries. Say this in the interview: "Microservices are an organisational scaling tool; sharding is a data scaling tool. I'd pick each for its own bottleneck."

**Q: How do you create microservices from a single monolith, what approach will you use?** ([Visa, LeetCode Discuss](https://leetcode.com/discuss/post/8286961/visa-staff-swe-bangalore-interview-exper-j1lc/))

A: The strangler fig, one seam at a time. First map the business capabilities and which tables each one writes. Make the first candidate a module inside the monolith with a public interface, so nothing else touches its tables. Put a router (the API gateway) in front, build the new service, copy its data to its own database and keep it in sync, then switch reads and writes over and delete the old code. I'd pick a first seam that changes often or scales differently and has few dependencies, such as notifications. The follow-up in that interview was transactions: once data is split, an order that touches orders and payments needs a saga with compensating steps, the outbox pattern so events aren't lost, and idempotent consumers.

**Q: When would you not use microservices?**

A: With a small team, a new product whose boundaries aren't known yet, no automated deploys or monitoring, or when parts need strong consistency with each other. Each service adds a pipeline, a database, dashboards and on-call, and turns function calls into network calls. Say this in the interview: "Microservices trade operational simplicity for organisational scalability; with 5 engineers I'd build a modular monolith."

**Q: What's a distributed monolith, and how do you avoid one?**

A: Services that must deploy together, share a database, or call each other in long synchronous chains. It has every cost of microservices with none of the independence. Avoid it by splitting along business capabilities, giving each service its own data, preferring events for "this happened", keeping APIs backwards compatible, and checking you can deploy each service alone.

**Q: SOA vs microservices?**

A: Both build systems from network services. SOA, the 2000s enterprise version, used large shared services, shared databases, SOAP contracts and a central enterprise service bus that held routing and transformation logic. Microservices use small services that each own their data, lightweight protocols (HTTP, gRPC, Kafka) and "smart endpoints, dumb pipes": no central bus with business logic in it.

**Q: Why use a BFF instead of one API for every client?**

A: Clients need different data: a phone on a slow network wants one small response per screen; the website wants more detail. A BFF per client combines several service calls in the data centre and shapes the response for that screen, and the client team can change it without asking a shared API team. The cost is another service to run and some repeated logic across BFFs; keep business rules in the services, not in the BFFs.

**Q: Three services in a call chain are each up 99.9%. How available is the chain, and what do you do about it?**

A: 0.999³ ≈ 99.7%, about 130 minutes down in a 30-day month versus 43 for one. To win it back: remove synchronous hops (use events where the caller doesn't need the answer now), add timeouts, retries with jitter and circuit breakers, and degrade gracefully (show the product page without recommendations).

## Related topics

- [Saga and transactional outbox](/topic/saga-outbox/?read): consistency across services without a shared transaction.
- [API gateway](/topic/api-gateway/?read): the single entry point in front of services.
- [Service discovery](/topic/service-discovery/?read): how services find each other's addresses.
- [Circuit breaker](/topic/circuit-breaker/?read): stopping one slow service from taking down its callers.
- [Kafka basics](/topic/kafka-basics/?read): the event bus between services.

## Sources

- [Martin Fowler and James Lewis: Microservices (2014)](https://martinfowler.com/articles/microservices.html)
- [Martin Fowler: MonolithFirst](https://martinfowler.com/bliki/MonolithFirst.html)
- [Martin Fowler: StranglerFigApplication](https://martinfowler.com/bliki/StranglerFigApplication.html)
- [Sam Newman: Backends For Frontends pattern](https://samnewman.io/patterns/architectural/bff/)
- [Spring Modulith reference: verifying application modules](https://docs.spring.io/spring-modulith/reference/verification.html)
- [Melvin Conway: How Do Committees Invent? (1968)](https://www.melconway.com/Home/Committees_Paper.html)

## Why This Matters

"Monolith or microservices?" comes up in nearly every system design interview, often as a trap: the candidate who draws twelve services for a five-person startup fails. Real teams make this choice too, and getting it wrong is expensive either way: a monolith that fifty engineers can't ship, or microservices that a small team spends all its time operating. If you can say what each option costs, put numbers on availability and scaling, and describe how to split safely with a strangler fig, you can defend whichever answer fits the situation.
