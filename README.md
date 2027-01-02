# Structura

**Learn system design by seeing it work, reading it deeply, and listening on the go.**

**Live app: [himanshu-mamgain.github.io/structura](https://himanshu-mamgain.github.io/structura/)**. Installable on Android, iOS and desktop, and works offline. Part of **Studia**, with [Schemata](https://himanshu-mamgain.github.io/schemata/) (SQL and databases) and [DSA Atlas](https://himanshu-mamgain.github.io/dsa-atlas/) (data structures and algorithms).

![A Structura topic: interactive diagram, narrated video with chapters, and explanation](apps/web/public/screenshots/wide-topic.png)

Every topic is a live architecture, not a static picture:

- **Interactive diagram.** A hand-drawn architecture (rough.js). Click any box to see what it does and what calls it. Switch parts off (a cache, a broker) and see which requests break.
- **Walkthrough and simulator.** Follow one real request step by step, with the actual request, cache entry or SQL at each step. Change the inputs (a dropped connection, a celebrity with millions of followers, a wrong file type) and watch the outcome change. The numbers are computed, not made up.
- **Deep notes (Read mode).** A long article per topic, written so a newcomer can read it alone on a phone: every term and abbreviation explained where it first appears, one real example followed all the way through, code, how to choose, critical mistakes and interview Q&As.
- **Asked at.** Which companies asked the topic in real interviews, each linked to the candidate's report (PracHub, LeetCode Discuss, IGotAnOffer). The deep note answers those questions first.
- **Lesson mode.** 7 to 10 swipeable cards that light up the diagram as you go, then a three-question check.
- **Data model.** The topic's tables as an ER (entity-relationship) diagram, and as DBML you can copy.
- **Roadmap.** Four areas (Development, Infra, Databases, AI), each a track from Foundations to Expert, with practice steps between topics.
- **Load test.** Put real load on the design with a discrete-event simulator (Rust, compiled to WebAssembly). Each box shows how busy it is, so you see queues build and the bottleneck light up.
- **Narrated videos and Reels.** Vertical explainers made with [Remotion](https://www.remotion.dev/), with chapters, resume and save-for-offline. The Reels tab plays them full screen, one after another.
- **Voice assistant.** Ask by voice or text ("what is a load balancer?", "walk me through it", "what should I learn today?"). It answers aloud, drives the app, and highlights each word as it speaks.
- **Commute mode.** Topics as offline audio lessons, like a podcast: lock-screen and earphone controls, interview practice with thinking pauses, and it remembers where you stopped.
- **Your Notion notes.** Optionally, each deploy builds the owner's Notion notes into the app, encrypted with a passphrase: a reader, search, and the matching notes on each topic.
- **Progress and reminders.** Today's pick, bookmarks, completed topics and an interview-readiness score. The bell reminds you to review a topic 1, 3 and 7 days after finishing it, and your phone is told when a new topic arrives.
- **Practice and interview prep.** A quiz, a glossary, and the best free repositories for DSA, system design, JavaScript and Node.js, each with a note on what it is good for.
- **Library.** About 1,400 guides, chapters and articles from open system design and database collections, searchable in Explore.
- **Shareable pages.** Every topic is also a ready-made HTML page (title, description, link preview and the explanation as text), plus a sitemap and an [`llms.txt`](https://himanshu-mamgain.github.io/structura/llms.txt) with a Markdown copy of every topic for AI assistants. Share to WhatsApp or copy the link.

Everything runs in your browser: no backend of its own and no AI at runtime. A **Studia account** (sign in once with GitHub on the [Studia site](https://himanshu-mamgain.github.io/studia/), through Supabase) opens Structura, Schemata and DSA Atlas, and keeps your progress in step across devices. The voice is [Kokoro](https://github.com/hexgrad/kokoro), an open-weight speech model that runs on the device.

## Topics

88 topics in four areas. A deep note is the long Read-mode article; "Asked at" lists the companies with a linked interview report.

### Development (41)

| Topic | Level | Deep note | Asked at | Video | Audio | Load test |
| --- | --- | :---: | --- | :---: | :---: | :---: |
| [Pastebin](https://himanshu-mamgain.github.io/structura/topic/pastebin/) | Beginner | ✓ | Goldman Sachs |  |  |  |
| [Role-Based Access Control (RBAC)](https://himanshu-mamgain.github.io/structura/topic/rbac/) | Beginner | ✓ | Meta, Apple, Uber +2 | ✓ | ✓ | ✓ |
| [URL Shortener](https://himanshu-mamgain.github.io/structura/topic/url-shortener/) | Beginner | ✓ | Amazon, Microsoft, Uber +2 | ✓ | ✓ | ✓ |
| [Amazon's Sales Rank by Category](https://himanshu-mamgain.github.io/structura/topic/sales-rank/) | Intermediate |  | Amazon, Meta, Microsoft +3 |  |  |  |
| [API Gateway](https://himanshu-mamgain.github.io/structura/topic/api-gateway/) | Intermediate | ✓ | LinkedIn, Walmart, Illumio |  |  |  |
| [Authentication: Sessions, JWT and OAuth](https://himanshu-mamgain.github.io/structura/topic/authentication/) | Intermediate | ✓ |  |  |  |  |
| [Web Attacks and How to Stop Them](https://himanshu-mamgain.github.io/structura/topic/web-attacks/) | Intermediate | ✓ | Meta, Halvik, Lightspeed Systems |  |  |  |
| [Chat System (WhatsApp-style)](https://himanshu-mamgain.github.io/structura/topic/chat-system/) | Intermediate | ✓ | Amazon, Meta, Uber +4 |  |  |  |
| [Circuit Breaker and Resilience Patterns](https://himanshu-mamgain.github.io/structura/topic/circuit-breaker/) | Intermediate | ✓ | Databricks, General Motors |  |  |  |
| [Time Series Database (Metrics Storage)](https://himanshu-mamgain.github.io/structura/topic/time-series-database/) | Advanced |  | Illumio, Okta, Amazon +3 |  |  |  |
| [Storage Engines: B-Tree vs LSM-Tree](https://himanshu-mamgain.github.io/structura/topic/storage-engines/) | Advanced |  |  |  |  |  |
| [Transaction Isolation Levels](https://himanshu-mamgain.github.io/structura/topic/isolation-levels/) | Intermediate | ✓ | Meta, LinkedIn |  |  |  |
| [Distributed Counter: Likes and Views at Scale](https://himanshu-mamgain.github.io/structura/topic/distributed-counter/) | Intermediate | ✓ | Roblox, Oracle, Nvidia +3 |  |  |  |
| [Distributed Job Scheduler (Cron at Scale)](https://himanshu-mamgain.github.io/structura/topic/job-scheduler/) | Intermediate | ✓ |  |  |  |  |
| [Webhook Delivery System](https://himanshu-mamgain.github.io/structura/topic/webhook-delivery/) | Intermediate | ✓ | OpenAI, Google |  |  |  |
| [Online Judge (LeetCode)](https://himanshu-mamgain.github.io/structura/topic/online-judge/) | Advanced | ✓ | Meta, Whatnot |  |  |  |
| [Video Conferencing (Zoom-style)](https://himanshu-mamgain.github.io/structura/topic/video-conferencing/) | Advanced | ✓ |  |  |  |  |
| [Distributed Message Queue](https://himanshu-mamgain.github.io/structura/topic/message-queue/) | Intermediate | ✓ | Google, Databricks |  |  |  |
| [Distributed Tracing](https://himanshu-mamgain.github.io/structura/topic/distributed-tracing/) | Intermediate | ✓ | LinkedIn |  |  |  |
| [Email Service (Gmail)](https://himanshu-mamgain.github.io/structura/topic/email-service/) | Intermediate | ✓ | Confluent |  |  |  |
| [File Sync (Dropbox-style)](https://himanshu-mamgain.github.io/structura/topic/file-sync/) | Intermediate |  | Amazon, Google, Meta +3 |  |  |  |
| [Idempotent Payments](https://himanshu-mamgain.github.io/structura/topic/payment-idempotency/) | Intermediate | ✓ | Netflix, Salesforce, Airbnb +4 | ✓ |  |  |
| [Metrics & Monitoring System](https://himanshu-mamgain.github.io/structura/topic/metrics-monitoring/) | Intermediate |  | Amazon, Microsoft, LinkedIn +5 |  |  |  |
| [Mint: Personal Finance Aggregator](https://himanshu-mamgain.github.io/structura/topic/mint/) | Intermediate |  | Amazon |  |  |  |
| [Notification System](https://himanshu-mamgain.github.io/structura/topic/notification-system/) | Intermediate | ✓ | Google, Meta, Microsoft +6 |  |  |  |
| [Proximity Service (Nearby Places)](https://himanshu-mamgain.github.io/structura/topic/proximity-service/) | Intermediate | ✓ | Google, Meta, Microsoft +1 |  |  |  |
| [Rate Limiter](https://himanshu-mamgain.github.io/structura/topic/rate-limiter/) | Intermediate | ✓ | Google, Meta, Microsoft +5 |  |  |  |
| [Real-time Leaderboard](https://himanshu-mamgain.github.io/structura/topic/leaderboard/) | Intermediate | ✓ | Meta |  |  |  |
| [Retries: Backoff and Jitter](https://himanshu-mamgain.github.io/structura/topic/retry-backoff/) | Intermediate | ✓ | Airbnb, Sierra |  |  |  |
| [Scaling WebSockets vs HTTP](https://himanshu-mamgain.github.io/structura/topic/websocket-scaling/) | Intermediate | ✓ | Coinbase, Rippling |  |  |  |
| [Search Autocomplete (Typeahead)](https://himanshu-mamgain.github.io/structura/topic/search-autocomplete/) | Intermediate | ✓ | Amazon, Google, Meta +4 |  |  |  |
| [Instagram Photo Sharing](https://himanshu-mamgain.github.io/structura/topic/photo-sharing/) | Intermediate | ✓ | DoorDash, Meta, OpenAI +1 |  |  |  |
| [Ticket Booking System (BookMyShow-style)](https://himanshu-mamgain.github.io/structura/topic/ticket-booking/) | Intermediate | ✓ | Amazon, Google, Meta +4 |  |  |  |
| [Distributed File System (HDFS and GFS)](https://himanshu-mamgain.github.io/structura/topic/distributed-file-system/) | Intermediate |  | Databricks |  |  |  |
| [Hotel Reservation System (Booking.com-style)](https://himanshu-mamgain.github.io/structura/topic/hotel-reservation/) | Intermediate | ✓ | Meta, Rippling, TikTok |  |  |  |
| [Top-K Trending: Heavy Hitters in a Stream](https://himanshu-mamgain.github.io/structura/topic/top-k-trending/) | Intermediate | ✓ | Meta, eBay, LinkedIn |  |  |  |
| [Search Engine: Inverted Index and Sharded Search](https://himanshu-mamgain.github.io/structura/topic/search-engine/) | Intermediate | ✓ | ClickUp, Reuters |  |  |  |
| [Log Aggregation: Centralised Logging](https://himanshu-mamgain.github.io/structura/topic/log-aggregation/) | Intermediate | ✓ | Amazon, Google, Rippling, Baseten |  |  |  |
| [Twitter Timeline & Search](https://himanshu-mamgain.github.io/structura/topic/twitter-timeline/) | Intermediate | ✓ | Amazon, Google, Meta +1 | ✓ | ✓ |  |
| [Types of Queues](https://himanshu-mamgain.github.io/structura/topic/queue-types/) | Intermediate | ✓ | Amazon, Google, Pinterest +1 |  |  |  |
| [Unique ID Generator (Snowflake)](https://himanshu-mamgain.github.io/structura/topic/unique-id-generator/) | Intermediate | ✓ | Google |  |  |  |
| [Feature Flags](https://himanshu-mamgain.github.io/structura/topic/feature-flags/) | Intermediate | ✓ | Stripe, CVS Health, Disney +1 |  |  |  |
| [Gossip Protocol & Failure Detection (SWIM)](https://himanshu-mamgain.github.io/structura/topic/gossip-protocol/) | Intermediate | ✓ |  |  |  |  |
| [Live Comments (Live Video Chat)](https://himanshu-mamgain.github.io/structura/topic/live-comments/) | Intermediate | ✓ | Meta, ByteDance, Cohere |  |  |  |
| [Video Streaming (YouTube-style)](https://himanshu-mamgain.github.io/structura/topic/video-streaming/) | Intermediate |  | Google, Meta |  |  |  |
| [Web Crawler & Search](https://himanshu-mamgain.github.io/structura/topic/web-crawler/) | Intermediate | ✓ | Google, Meta, Microsoft +1 |  | ✓ |  |
| [Web Push Notifications](https://himanshu-mamgain.github.io/structura/topic/web-push/) | Intermediate | ✓ | Adobe, PhonePe, Replit +1 |  |  |  |
| [Database Replication: Primary, Followers and Lag](https://himanshu-mamgain.github.io/structura/topic/database-replication/) | Intermediate | ✓ |  |  |  |  |
| [Flash Sale: Selling 100 Units to 500k Shoppers](https://himanshu-mamgain.github.io/structura/topic/flash-sale/) | Intermediate | ✓ |  |  |  |  |
| [Ad Click Aggregator](https://himanshu-mamgain.github.io/structura/topic/ad-click-aggregator/) | Advanced | ✓ |  |  |  |  |
| [Collaborative Editing (Google Docs-style)](https://himanshu-mamgain.github.io/structura/topic/collaborative-editing/) | Advanced |  |  |  |  |  |
| [Distributed Transactions: 2PC vs Saga](https://himanshu-mamgain.github.io/structura/topic/distributed-transactions/) | Advanced | ✓ |  |  |  |  |
| [Event Sourcing and CQRS](https://himanshu-mamgain.github.io/structura/topic/event-sourcing-cqrs/) | Advanced | ✓ |  |  |  |  |
| [Food Delivery (Order, Dispatch and Live Tracking)](https://himanshu-mamgain.github.io/structura/topic/food-delivery/) | Advanced | ✓ | Uber |  |  |  |
| [Google Maps: Routing, Tiles and ETA](https://himanshu-mamgain.github.io/structura/topic/google-maps/) | Advanced | ✓ | Google |  |  |  |
| [Payment System (Checkout, PSP and Ledger)](https://himanshu-mamgain.github.io/structura/topic/payment-system/) | Advanced | ✓ |  |  |  |  |
| [Saga Pattern and Transactional Outbox](https://himanshu-mamgain.github.io/structura/topic/saga-outbox/) | Advanced | ✓ | NetApp, Salesforce |  |  |  |
| [Change Data Capture (CDC)](https://himanshu-mamgain.github.io/structura/topic/change-data-capture/) | Advanced | ✓ |  |  |  |  |
| [Social Network Graph](https://himanshu-mamgain.github.io/structura/topic/social-graph/) | Advanced |  | Amazon, Meta |  |  |  |
| [Stock Exchange (Order Matching)](https://himanshu-mamgain.github.io/structura/topic/stock-exchange/) | Advanced | ✓ |  |  |  |  |
| [Uber Surge Pricing & Artificial Scarcity](https://himanshu-mamgain.github.io/structura/topic/uber-surge/) | Advanced |  | Amazon, Uber, Salesforce | ✓ | ✓ |  |

### Infra (20)

| Topic | Level | Deep note | Asked at | Video | Audio | Load test |
| --- | --- | :---: | --- | :---: | :---: | :---: |
| [AWS Basics: What the Cloud Is and Why](https://himanshu-mamgain.github.io/structura/topic/aws-basics/) | Beginner | ✓ |  |  |  |  |
| [AWS IAM: Who Can Do What](https://himanshu-mamgain.github.io/structura/topic/aws-iam/) | Beginner | ✓ |  |  |  |  |
| [Docker vs Virtual Machines](https://himanshu-mamgain.github.io/structura/topic/docker-vs-vm/) | Beginner | ✓ | D. E. Shaw | ✓ | ✓ |  |
| [Kafka Basics: Topics, Partitions, Groups](https://himanshu-mamgain.github.io/structura/topic/kafka-basics/) | Beginner | ✓ | TikTok |  |  |  |
| [Terraform Basics: Plan, Apply, State](https://himanshu-mamgain.github.io/structura/topic/terraform-basics/) | Beginner |  | Apple |  |  |  |
| [Application Load Balancer](https://himanshu-mamgain.github.io/structura/topic/aws-alb/) | Intermediate | ✓ |  |  |  |  |
| [AWS Load Balancer Types: ALB, NLB, GWLB and CLB](https://himanshu-mamgain.github.io/structura/topic/aws-elb-types/) | Intermediate | ✓ |  |  |  |  |
| [TCP, Ports 80 and 443, and SSL Termination](https://himanshu-mamgain.github.io/structura/topic/tcp-tls-termination/) | Beginner | ✓ |  |  |  |  |
| [AWS VPC Networking](https://himanshu-mamgain.github.io/structura/topic/aws-vpc/) | Intermediate | ✓ | Amazon, Mercor |  |  |  |
| [CDN: Content Delivery Network](https://himanshu-mamgain.github.io/structura/topic/cdn/) | Intermediate | ✓ | Google, Tesla |  |  |  |
| [DNS: How a Name Becomes an IP Address](https://himanshu-mamgain.github.io/structura/topic/dns/) | Beginner | ✓ |  |  |  |  |
| [Edge Security: Bot Challenges and CSRF Tokens](https://himanshu-mamgain.github.io/structura/topic/edge-bot-protection/) | Intermediate | ✓ | Amazon, Meta, Razorpay |  |  |  |
| [OSI Model and TCP/IP: One Request Through the Layers](https://himanshu-mamgain.github.io/structura/topic/osi-model/) | Beginner | ✓ | Workday, Mercor, PayPal, ByteDance, Tesla |  |  |  |
| [ECS on Fargate](https://himanshu-mamgain.github.io/structura/topic/aws-ecs-fargate/) | Intermediate | ✓ |  |  |  |  |
| [File Uploads to S3 (Presigned URLs)](https://himanshu-mamgain.github.io/structura/topic/s3-file-upload/) | Intermediate | ✓ | Microsoft, Legora, Harvey |  |  |  |
| [Global vs Local Load Balancing](https://himanshu-mamgain.github.io/structura/topic/global-load-balancing/) | Intermediate | ✓ |  |  |  |  |
| [Kafka: Event Streaming](https://himanshu-mamgain.github.io/structura/topic/kafka/) | Intermediate | ✓ | Amazon, Google |  |  |  |
| [Load Balancer](https://himanshu-mamgain.github.io/structura/topic/load-balancer/) | Intermediate | ✓ | Amazon, DoorDash, Oracle |  |  |  |
| [Scaling to Millions of Users on AWS](https://himanshu-mamgain.github.io/structura/topic/scaling-aws/) | Intermediate | ✓ | Amazon, Apple |  |  |  |
| [Service Discovery](https://himanshu-mamgain.github.io/structura/topic/service-discovery/) | Intermediate | ✓ |  |  |  |  |
| [Terraform Remote State and Locking](https://himanshu-mamgain.github.io/structura/topic/terraform-state/) | Intermediate |  |  |  |  |  |
| [Disaster Recovery Across AWS Regions](https://himanshu-mamgain.github.io/structura/topic/aws-disaster-recovery/) | Advanced | ✓ |  |  |  |  |
| [Full-stack App on ECS](https://himanshu-mamgain.github.io/structura/topic/aws-ecs-fullstack/) | Advanced | ✓ |  |  |  |  |
| [Deploy an App on ECS, Step by Step](https://himanshu-mamgain.github.io/structura/topic/ecs-deploy/) | Intermediate | ✓ | Amazon, Microsoft, NVIDIA +2 |  |  |  |
| [Kafka Reliability: Durability, Exactly-Once](https://himanshu-mamgain.github.io/structura/topic/kafka-reliability/) | Advanced |  | TikTok |  |  |  |
| [Terraform Modules and Environments](https://himanshu-mamgain.github.io/structura/topic/terraform-modules/) | Advanced |  |  |  |  |  |

### Databases (14)

| Topic | Level | Deep note | Asked at | Video | Audio | Load test |
| --- | --- | :---: | --- | :---: | :---: | :---: |
| [DBML: Database Markup Language](https://himanshu-mamgain.github.io/structura/topic/dbml/) | Beginner | ✓ |  |  |  |  |
| [Redis Basics: Data Types](https://himanshu-mamgain.github.io/structura/topic/redis-basics/) | Beginner | ✓ | Meta |  |  |  |
| [Bloom Filter: Skip Lookups for Things That Don't Exist](https://himanshu-mamgain.github.io/structura/topic/bloom-filter/) | Intermediate | ✓ |  |  |  |  |
| [Consistent Hashing](https://himanshu-mamgain.github.io/structura/topic/consistent-hashing/) | Intermediate | ✓ | DoorDash |  |  |  |
| [Database Sharding](https://himanshu-mamgain.github.io/structura/topic/database-sharding/) | Intermediate |  | LinkedIn |  |  |  |
| [Distributed Cache](https://himanshu-mamgain.github.io/structura/topic/distributed-cache/) | Intermediate |  | Amazon, Google, Meta +2 |  |  |  |
| [Locking: Redis & Database](https://himanshu-mamgain.github.io/structura/topic/locking/) | Intermediate | ✓ | Walmart, Discord |  |  |  |
| [Pagination at Scale: Offset vs Cursor](https://himanshu-mamgain.github.io/structura/topic/pagination/) | Intermediate | ✓ | Wells Fargo, Zomato, Hex +1 |  |  |  |
| [Query Cache for a Search Engine](https://himanshu-mamgain.github.io/structura/topic/query-cache/) | Intermediate |  | Google |  |  |  |
| [Key-Value Store (Dynamo-style)](https://himanshu-mamgain.github.io/structura/topic/key-value-store/) | Advanced |  | Google, Meta, Microsoft +3 |  |  |  |
| [Leader Election (Raft)](https://himanshu-mamgain.github.io/structura/topic/leader-election/) | Advanced |  | Uber, Discord |  |  |  |
| [Object Storage (S3-style)](https://himanshu-mamgain.github.io/structura/topic/object-storage/) | Advanced |  |  |  |  |  |
| [Redis Persistence and Replication](https://himanshu-mamgain.github.io/structura/topic/redis-persistence/) | Advanced |  | TikTok |  |  |  |
| [Redis Replication, Sentinel and Cluster](https://himanshu-mamgain.github.io/structura/topic/redis-replication/) | Advanced | ✓ | TikTok |  |  |  |

### AI (12)

| Topic | Level | Deep note | Asked at | Video | Audio | Load test |
| --- | --- | :---: | --- | :---: | :---: | :---: |
| [LangChain: Building LLM Apps](https://himanshu-mamgain.github.io/structura/topic/langchain/) | Intermediate | ✓ |  |  |  |  |
| [LLM Gateway](https://himanshu-mamgain.github.io/structura/topic/llm-gateway/) | Intermediate |  | Google, OpenAI |  |  |  |
| [LLM vs Jev vs Constrained Decoding](https://himanshu-mamgain.github.io/structura/topic/llm-vs-jev-vs-cdm/) | Intermediate | ✓ | Intuit, Scale AI |  |  |  |
| [RAG Pipeline](https://himanshu-mamgain.github.io/structura/topic/rag-pipeline/) | Intermediate |  | Google, Apple, Walmart |  |  |  |
| [Tool Calling Under the Hood](https://himanshu-mamgain.github.io/structura/topic/tool-calling/) | Intermediate | ✓ |  |  |  |  |
| [AI Agent with Tools](https://himanshu-mamgain.github.io/structura/topic/ai-agent/) | Advanced |  | Google, Walmart, UiPath |  |  |  |
| [Context Engineering for Long-Running Agents](https://himanshu-mamgain.github.io/structura/topic/agent-context/) | Advanced | ✓ | Rogo, Snowflake, Microsoft |  |  |  |
| [LangGraph: Stateful Agent Workflows](https://himanshu-mamgain.github.io/structura/topic/langgraph/) | Advanced | ✓ |  |  |  |  |
| [LLM Guardrails: Hallucinations & Evals](https://himanshu-mamgain.github.io/structura/topic/llm-guardrails/) | Advanced | ✓ | Cresta, Databricks, Harvey |  |  |  |
| [LoRA and QLoRA Fine-Tuning](https://himanshu-mamgain.github.io/structura/topic/lora-qlora/) | Advanced | ✓ | ByteDance, Siemens |  |  |  |
| [Model Weights & LLM Inference](https://himanshu-mamgain.github.io/structura/topic/llm-inference/) | Advanced | ✓ | Anthropic, OpenAI, Baseten |  |  |  |
| [Vector Database](https://himanshu-mamgain.github.io/structura/topic/vector-database/) | Advanced |  | Microsoft, ClickUp |  |  |  |

## Getting started

Requires Node 20+ (CI uses Node 22). Rust is **not** needed: the compiled simulator is committed.

```sh
npm install
npm run dev
```

Open http://localhost:5173. To try it on a phone on the same Wi-Fi, open `http://<your-PC's-IP>:5173`.

## Repository

npm workspaces, TypeScript, React 19, Vite, [Motion](https://motion.dev/) for animation.

| Path | What it is |
| --- | --- |
| `apps/web` | The app (PWA): topics, deep notes, hand-drawn diagrams, lessons, walkthroughs, voice assistant, Commute mode, progress, library |
| `supabase/functions` | The Edge Functions for push reminders and Notion write-back |
| `apps/video` | Remotion videos: hand-made ones and the automatic topic video template (`npm run studio -w @structura/video`) |
| `packages/shared` | Schemas for diagrams, data models, traces and explanations |
| `packages/sim` | Load simulator in Rust, compiled to WebAssembly (`pkg/` is committed) |

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Runs the app with hot reload |
| `npm run build` | Builds every workspace |
| `npm run typecheck` | Type-checks every workspace |
| `npm run test:notes` | Checks every deep note's structure, and that every abbreviation is explained |
| `npm run test:links` | Checks every link between topics points at a real topic and section |
| `npm run test:dbml` | Checks every topic's data model, and the DBML topic's real exporter output |
| `npm run test:asked` | Checks every "Asked at" company, source, link and date |
| `npm run test:sync` / `test:push` / `test:notion` | Progress sync, push reminders, and Notion write-back |
| `npm run og -w @structura/web` | Draws link-preview cards for topics that have none (Playwright) |
| `npm run lan` | Builds and serves the production app on your network |
| `npm run library -w @structura/web` | Refreshes the library from its sources |
| `npm run export:videos -w @structura/web` | Exports topics for the automatic videos |
| `npm run topics -w @structura/video` | Voices and renders the topic videos, and registers them in the app |
| `npm run lessons -w @structura/web` | Voices the Commute-mode audio lessons |
| `npm run render -w @structura/video` | Renders the hand-made videos |
| `npm run build:wasm -w @structura/sim` | Rebuilds the simulator after changing its Rust code (needs Rust and wasm-pack) |

Videos and audio lessons need the Kokoro voice set up once in `apps/video/.venv` (Python 3.10 to 3.12); see [CLAUDE.md](CLAUDE.md#videos-and-audio-lessons).

## Adding topics

Topics are TypeScript files in `apps/web/src/topics/`. [CLAUDE.md](CLAUDE.md) is the authoring guide: the structure, the conventions that make the inspector and walkthrough work, the licensing rules, and how to make the topic's video and audio lesson. Every new topic ships with a deep note, a lesson, a roadmap step, links to related topics, and the interview reports found for it. Claude Code (including [claude.ai/code](https://claude.ai/code)) reads it automatically, so a new topic can be requested in one sentence: it arrives as a pull request, the **Check** workflow runs the tests and the build, and it is merged once green.

## Deployment

**GitHub Pages**, in a sub-folder: https://himanshu-mamgain.github.io/structura/. Schemata, DSA Atlas and Studia live next to it on the same address.

- `.github/workflows/pages.yml` builds and publishes `main` on every push, with `BASE_PATH=/structura/` (every root path goes through `withBase()` in `apps/web/src/base.ts`).
- `.github/workflows/ci.yml` (**Check**) runs the type check, the content tests and the same build on every pull request.
- The site is static. The only server code is three small Supabase Edge Functions in `supabase/functions/`: storing push subscriptions, sending due reminders, and appending a note to Notion. `.github/workflows/supabase-functions.yml` deploys them.
- Build settings are GitHub Actions variables (`VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_STUDIA_URL`, `VITE_REQUIRE_SIGN_IN`, `VITE_PUSH_URL`, `VITE_NOTE_URL`) and secrets (`NOTION_TOKEN`, `NOTION_PASSPHRASE`). [CLAUDE.md](CLAUDE.md) explains each.

Netlify, the old host, went down for good in December 2026.

## Credits and licences

Structura's code is MIT licensed ([LICENSE](LICENSE)). Content and tools from other projects are used under their licences:

- **[System Design Primer](https://github.com/donnemartin/system-design-primer)** by Donne Martin, CC BY 4.0. The Twitter Timeline, Web Crawler, Pastebin, Mint, Social Network Graph, Sales Rank, Query Cache and Scaling on AWS topics are adapted from it; each topic page credits it.
- **[System Design 101 course](https://github.com/mominurr/system-design-101)** by Mominur Rahman, MIT. The quiz and glossary; notice in [`apps/web/public/licenses`](apps/web/public/licenses).
- **[Awesome Scalability](https://github.com/binhnguyennus/awesome-scalability)** by Binh Nguyen, MIT. Its reading list, in the library.
- **[ByteByteGo System Design 101](https://github.com/ByteByteGoHq/system-design-101)**, CC BY-NC-ND 4.0. Titles and links only, in the library.
- **[System design diagrams](https://github.com/Chaki34/system-design-diagrams)** by Chaki34. Linked only.
- **[dbml-erd-viewer](https://github.com/usingsky/dbml-erd-viewer)** by usingsky, MIT. Draws the Data model view.
- **[Kokoro](https://github.com/hexgrad/kokoro)** speech model (Apache 2.0), via [kokoro-js](https://www.npmjs.com/package/kokoro-js) in the browser and the Python package for videos and lessons.
- Linked references: [Apache Kafka](https://kafka.apache.org/documentation/) (Apache 2.0), [docker-curriculum](https://docker-curriculum.com/) (MIT), [kafka-nodejs-tutorial](https://github.com/billonline33/kafka-nodejs-tutorial), [awesome-system-design-resources](https://github.com/ashishps1/awesome-system-design-resources) (GPL-3.0, link only).
