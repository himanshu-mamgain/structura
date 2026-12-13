# Layered, Clean and Hexagonal Architecture

> 💡 **TL;DR**: These are ways to arrange the code **inside one application or service**. **Layered architecture** stacks the code into presentation (web), business and data layers, each calling only the one below: simple, but the business code ends up importing the database code. **Hexagonal architecture** (also called **ports and adapters**) and **clean architecture** turn that around: the business rules sit in the middle and know nothing about the web framework, the database or the payment provider. The core declares what it needs as interfaces called **ports**; the outside world plugs in through **adapters** that implement them. The **dependency rule** sums it up: source code dependencies point inward. You can then swap the database, add a new way in, or test the rules in memory without touching the core. **Domain-driven design** (DDD) is about what goes in that core: the business's own words, **aggregates** that guard their rules, and **bounded contexts** that split a big system. All of this is extra structure, worth it for complex, long-lived rules and overkill for a small CRUD app (one that only creates, reads, updates and deletes rows).

## At a glance

| Question | Layered | Hexagonal (ports and adapters) | Clean architecture |
|---|---|---|---|
| Picture | A stack: web → business → data | A core with ports on every side | Circles: entities, use cases, adapters, frameworks |
| Dependencies point | Down, toward the database | Inward, toward the core | Inward, toward the entities |
| Business code imports the database? | Usually yes | No: it imports a port | No: it imports a port |
| Ways in | Usually one (web) | Any number of driving adapters | Any number of controllers |
| Swap the database | Changes the data layer and often the business layer | A new adapter + 1 line of wiring | A new adapter + 1 line of wiring |
| Test the rules | Needs a database or mocks | In memory, with fakes | In memory, with fakes |
| Coined by | Long-standing practice | Alistair Cockburn, 2005 | Robert C. Martin, 2012 |

## The example: cancel an order

A food-delivery service lets a customer cancel order 91, which cost ₹480. The rule:

| Order status | What happens | Refund |
|---|---|---|
| placed | Nothing has been cooked | ₹480 (all of it) |
| preparing | The kitchen has started | ₹480 ÷ 2 = ₹240 |
| out for delivery | Too late | Rejected |

Cancelling has to load the order, apply that rule, refund through the payment provider, save, and tell the kitchen. It can be requested from the app (HTTP) and, later, from a support tool that sends messages on Kafka.

## Layered architecture

**Layered architecture** (also called **n-tier**) splits code by technical job:

1. **Presentation layer**: controllers that read HTTP requests and write responses.
2. **Business layer** (or service layer): services with the business logic.
3. **Data layer** (or persistence layer): repositories that run SQL.

Each layer calls only the layer below. A request goes `OrderController → OrderService → OrderRepository → database`.

```javascript
// services/order-service.js
import { pool } from '../db/pool.js'                 // the business layer imports the database
import Stripe from 'stripe'

export async function cancel(orderId) {
  const { rows: [order] } = await pool.query('SELECT * FROM orders WHERE id = $1', [orderId])
  if (order.status === 'out for delivery') throw new Error('Too late')
  const refund = order.status === 'placed' ? order.amount : order.amount / 2
  await new Stripe(process.env.STRIPE_KEY).refunds.create({ payment_intent: order.payment_id, amount: refund * 100 })
  await pool.query("UPDATE orders SET status = 'cancelled' WHERE id = $1", [orderId])
}
```

It is easy to understand and fine for many apps. The problems show up as the rules grow:

- **Business code depends on infrastructure.** The rule above is tangled with SQL and the Stripe client. Moving to DynamoDB or another payment provider means editing business code.
- **Testing the rule needs a database** and a Stripe mock, so tests are slow and few.
- **Rules leak into the wrong layer.** Checks end up in controllers, or in SQL, or copied between services.

## Hexagonal architecture: ports and adapters

**Hexagonal architecture**, named by Alistair Cockburn in 2005 and also called **ports and adapters**, draws the application as a core with the outside world around it. The hexagon shape just leaves room for many sides; there is nothing special about six.

- The **core** holds the business logic: what the application does.
- A **port** is an interface the core defines, in its own words, for a conversation with the outside. There are two kinds:
  - **Driving ports** (inbound): how the outside asks the core to do something. Here: `CancelOrder`.
  - **Driven ports** (outbound): what the core needs from the outside. Here: `OrderRepository` ("load order 91", "save it") and `Payments` ("refund ₹240").
- An **adapter** connects one technology to one port:
  - **Driving adapters** call the core: the HTTP controller, the Kafka consumer, a command-line tool, a test.
  - **Driven adapters** implement driven ports: `PostgresOrders`, `StripePayments`, and in tests `InMemoryOrders`.

At start-up, one place (often `main` or the dependency-injection setup) creates the adapters and hands them to the core. This is **dependency injection**: the core receives the objects it needs instead of creating them.

The key move is **dependency inversion**: the business code no longer depends on the Postgres code. Both depend on the `OrderRepository` interface, which belongs to the core. The arrow that used to point from business to database now points from the Postgres adapter into the core.

## Clean architecture and the dependency rule

**Clean architecture**, described by Robert C. Martin in 2012, draws the same idea as circles, from the inside out:

1. **Entities**: business objects and the rules that are true whatever the application does (an order can't be cancelled once it is out for delivery).
2. **Use cases**: application-specific steps that coordinate entities (cancel an order: load, cancel, refund, save, publish).
3. **Interface adapters**: controllers, presenters and gateways that convert between the use cases' format and the outside's (HTTP JSON, SQL rows).
4. **Frameworks and drivers**: the web framework, the database, Kafka, Stripe's library.

Its one rule is the **dependency rule**: source code dependencies can only point inward. Nothing in an inner circle may name anything in an outer one: no `import express`, no `import pg`, no SQL row types in an entity or use case. Data that crosses a boundary is passed in simple shapes the inner circle defines.

Hexagonal, clean and Jeffrey Palermo's **onion architecture** (2008) are the same idea drawn differently. If you understand "the core defines interfaces, the outside implements them, dependencies point inward", you understand all three.

### Where the rule lives

The simulator moves the cancel rule between three places:

| Where | What it means | What goes wrong |
|---|---|---|
| In the controller | The HTTP route checks the status | A Kafka consumer must copy the check; copies drift apart |
| In the service (an **anemic model**: the entity only has fields) | Every caller must go through this service | Any code can set `order.status = 'cancelled'` and skip it |
| In the entity (a **rich model**: the entity has behaviour) | `order.cancel()` is the only way to cancel | Nothing: every path enforces it |

Putting **invariants** (rules that must always be true) inside the entity is the core of the clean and DDD style.

## Domain-driven design

**Domain-driven design** (DDD), from Eric Evans' 2003 book, is a way to model complex business logic. The **domain** is the business area the software serves: food delivery, payments, insurance. DDD has two halves.

### Strategic design: splitting a big system

- **Ubiquitous language**: developers and business people use the same words, and the code uses them too. If the operations team says "the order is *preparing*", the code says `preparing`, not `status = 2`.
- **Bounded context**: a part of the system inside which each word has one meaning. "Order" means a cart and its items in the Ordering context, a list of dishes to cook in the Kitchen context, and a parcel with an address in the Delivery context. Each context has its own model of an order instead of one giant shared `Order` class.
- **Context map**: how contexts relate: who depends on whom, and how they translate. An **anti-corruption layer** is an adapter that translates another context's (or an old system's) model into yours, so its quirks don't leak in.

Bounded contexts are the best guide to microservice boundaries: one service usually owns one bounded context (see [Monolith vs microservices](/topic/monolith-microservices/?read)).

### Tactical design: the building blocks

- **Entity**: an object with an identity that lasts while its data changes. Order 91 is still order 91 after it is cancelled.
- **Value object**: an object defined only by its values, with no identity, and never changed in place: `Money(480, 'INR')`, an address. Two equal `Money` objects are interchangeable.
- **Aggregate**: a group of entities and value objects changed together as one unit, to keep their rules true. An Order with its OrderLines is one aggregate.
- **Aggregate root**: the one entity outsiders may hold and call. You change an order line through `order.changeQuantity()`, never by editing the line directly, so the order can check its total.
- **Repository**: loads and saves whole aggregates (`orders.byId(91)`, `orders.save(order)`). One repository per aggregate root.
- **Domain event**: a record that something meaningful happened, named in the past tense: `OrderCancelled`.
- **Domain service**: a rule that belongs to no single entity (matching an order to a courier).
- **Application service**: the use case: coordinates aggregates, repositories and ports; holds no business rules itself.

Two rules of thumb for aggregates: **change one aggregate per transaction**, and **refer to other aggregates by id**, not by holding the object. That keeps transactions small and maps cleanly to one service per context later.

## One change, worked through

| Change | Layered (service imports the repository) | Hexagonal / clean |
|---|---|---|
| Cancel order 91, preparing | Refund ₹240 | Refund ₹240 |
| Add a Kafka consumer that cancels | Calls the service; fine if the rule is in the service, copied if in the controller | One new driving adapter calls `CancelOrder`; the rule comes along |
| Move orders from Postgres to DynamoDB | Rewrite the repository, and the services that use SQL rows and transactions | 1 new `DynamoOrders` adapter + 1 line in `main`; 0 files in the core |
| Test all three statuses | Needs a test database or module mocks | `order.cancel()` on three in-memory orders; milliseconds |

## How to choose

- **Small CRUD app or prototype?** Layered (or even one file per route). Ports for a three-field form are ceremony.
- **Rules that are complex, change often and must hold on every path** (pricing, payments, insurance, booking)? Put them in entities and use cases with ports: clean or hexagonal.
- **Several ways in** (HTTP, queues, command-line tools, scheduled jobs)? Hexagonal: each is just another driving adapter.
- **Likely to change infrastructure**, or need fast tests of the rules? Ports and adapters.
- **Large system, many teams, words that mean different things in different places?** DDD's bounded contexts, whatever the code style inside each.
- **Mix them**: a service can keep simple CRUD paths layered and give its complex areas a proper core.

## ⚠️ Critical Mistakes

- **Ports that leak the adapter.** `OrderRepository.query(sql)` or a `Payments` port that returns Stripe objects isn't a port; the core still depends on the technology.
- **An anemic domain model.** Entities with only getters and setters, rules spread across services. Use cases then grow into long scripts.
- **Ceremony everywhere.** An interface, a DTO (data transfer object), a mapper and a use case for every trivial read. Keep the structure where the rules are.
- **Framework types in the core.** Annotations from an object-relational mapper (ORM), the library that maps tables to classes, HTTP request objects or `Date.now()` calls in entities make them hard to test and tie them to the framework. Pass a clock in through a port if time matters.
- **Huge aggregates.** An aggregate holding a customer's every order locks too much per transaction. Keep them small; link by id.
- **One shared model for the whole company.** A single `Order` class used by ordering, kitchen and delivery satisfies none of them. Split by bounded context.
- **No enforcement.** Without an import check in CI (ESLint's `no-restricted-imports`, dependency-cruiser, ArchUnit for Java), someone will import the database into the domain under deadline.

## Interview Q&As

No company reports for these questions turned up on PracHub, LeetCode Discuss or IGotAnOffer when this note was written, so the questions below are the usual ones and their follow-ups.

**Q: What is the dependency rule?**

A: In clean architecture, source code dependencies point only inward, toward the business rules. Entities know nothing about use cases; use cases know nothing about controllers, databases or frameworks. When a use case needs the database, it defines an interface (a port) and an outer adapter implements it. Say this in the interview: "the database depends on my business code, not the other way round."

**Q: Hexagonal vs layered: what is the actual difference?**

A: The direction of one dependency. In layered code the business layer imports the data layer, so infrastructure changes ripple into business code. In hexagonal code the business core defines the repository interface and the database adapter implements it, so the core depends on nothing outside. Hexagonal also treats every way in (HTTP, queues, tests) as an equal adapter, instead of a stack with the web at the top.

**Q: What is a port and what is an adapter? Give an example of each kind.**

A: A port is an interface owned by the core. A driving port is how the outside calls in (`CancelOrder.run`); a driven port is what the core needs (`OrderRepository.byId`, `Payments.refund`). An adapter plugs a technology into a port: the HTTP controller and Kafka consumer are driving adapters; `PostgresOrders` and `StripePayments` are driven adapters; in tests, an in-memory array implements `OrderRepository`.

**Q: Entity vs value object? And what is an aggregate?**

A: An entity has an identity that lasts while its data changes (order 91). A value object is defined only by its values and never changes in place (`Money(480, 'INR')`); you replace it instead. An aggregate is a cluster of them changed as one unit, entered only through its root, so its rules always hold: you change an order line through the Order, which re-checks the total. Change one aggregate per transaction and refer to others by id.

**Q: What is a bounded context, and how does it relate to microservices?**

A: A boundary inside which a model and its words have one meaning: "order" in Ordering is a cart, in Kitchen a cooking ticket, in Delivery a parcel. Each context has its own model and talks to others through translation. Bounded contexts are the best candidates for service boundaries: a service usually owns one context and its data. Splitting by noun (a "customer service" used by everyone) instead tends to create a distributed monolith.

**Q: Where would you put the "can't cancel once out for delivery" rule, and why?**

A: In the Order entity, as `order.cancel()`, because it is an invariant: it must hold whether the cancel comes from the app, a support tool or a script. In a controller it would have to be copied for every entry point; in a service any code that sets the status directly could skip it.

**Q: When is clean or hexagonal architecture overkill?**

A: For small CRUD apps, prototypes and thin services whose "logic" is reading and writing rows. The extra interfaces, mappers and wiring cost more than they save. I'd use it where the rules are complex and long-lived, there are several ways in, or the infrastructure is likely to change, and keep simple paths simple even inside the same service.

## Related topics

- [Monolith vs microservices](/topic/monolith-microservices/?read): bounded contexts as service boundaries, and modular monoliths.
- [Saga and transactional outbox](/topic/saga-outbox/?read): domain events leaving the service safely.
- [Event sourcing and CQRS](/topic/event-sourcing-cqrs/?read): storing domain events as the source of truth.
- [Processes, threads and the OS](/topic/processes-threads/?read): what runs the code once it is arranged.

## Sources

- [Alistair Cockburn: Hexagonal architecture](https://alistair.cockburn.us/hexagonal-architecture/)
- [Robert C. Martin: The Clean Architecture (2012)](https://blog.cleancoder.com/uncle-bob/2012/08/13/the-clean-architecture.html)
- [Jeffrey Palermo: The Onion Architecture (2008)](https://jeffreypalermo.com/2008/07/the-onion-architecture-part-1/)
- [Martin Fowler: BoundedContext](https://martinfowler.com/bliki/BoundedContext.html)
- [Martin Fowler: AnemicDomainModel](https://martinfowler.com/bliki/AnemicDomainModel.html)
- [Martin Fowler: DDD Aggregate](https://martinfowler.com/bliki/DDD_Aggregate.html)
- [Eric Evans: Domain-Driven Design Reference](https://www.domainlanguage.com/ddd/reference/)

## Why This Matters

Interviews for senior backend roles ask "how would you structure this service?" as often as "how would you scale it?". Code that mixes HTTP, SQL and business rules in one function works on day one and becomes expensive by year two: every database change touches the rules, every new entry point copies them, and nobody can test them quickly. Knowing where a rule belongs, which way a dependency should point, and when the extra structure is worth it is what lets a codebase keep changing safely, and it is also how you find good boundaries if the system is ever split into services.
