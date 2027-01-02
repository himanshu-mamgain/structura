# AWS Load Balancer Types: ALB, NLB, GWLB and CLB

> 💡 **TL;DR**: **Elastic Load Balancing** (ELB) is AWS's service that gives many servers one address and spreads traffic over the healthy ones. It has four types. An **Application Load Balancer** (ALB) reads HTTP at Layer 7: it routes by path and host, ends HTTPS and can keep a user on one server with a cookie. A **Network Load Balancer** (NLB) forwards TCP, UDP and TLS connections at Layer 4, very fast, with one fixed IP address per zone. A **Gateway Load Balancer** (GWLB) sends every packet through firewall appliances at Layer 3. A **Classic Load Balancer** (CLB) is the previous generation, which AWS asks you to move off. Watch three settings around them: **cross-zone load balancing** (always on for an ALB, off by default for an NLB and a GWLB), **sticky sessions**, and the **deregistration delay** that lets leaving servers finish. An **Auto Scaling Group** adds and removes the servers behind them.

A load balancer sits in front of a group of servers. Clients connect to one name; the load balancer picks a healthy server for each request or connection. Without one, clients would need every server's address, and a dead server would keep getting traffic. The general idea, with algorithms and health checks, is in [Load Balancer](/topic/load-balancer/?read). This note is about AWS's four types, how to choose, and the settings that change how traffic really spreads.

---

## At a glance

| | ALB (Application) | NLB (Network) | GWLB (Gateway) | CLB (Classic) |
| --- | --- | --- | --- | --- |
| Layer | 7: application (HTTP) | 4: transport (TCP, UDP) | 3: network (IP packets) | 4 and 7 |
| Carries | HTTP, HTTPS, WebSockets, HTTP/2, gRPC | TCP, UDP, TLS, QUIC (a newer transport over UDP) | Every IP packet, all ports | HTTP, HTTPS, TCP, SSL |
| Reads the request | Yes: path, host, headers, query, cookies | No | No | A little (HTTP only) |
| Fixed IP addresses | No: use the DNS name | Yes, one per zone, optionally an Elastic IP | Reached through endpoints | No |
| Keeps the client's IP | In the `X-Forwarded-For` header | Yes, for instance targets | Yes, packets pass through | In `X-Forwarded-For` |
| Cross-zone by default | Always on (can be off per target group) | Off | Off | On in the console, off from the API |
| Stickiness | Cookies (`AWSALB` or your app's) | By source IP | By flow | Cookies |
| Picks a target by | Round robin (or least outstanding requests, or weighted random) | A hash of each connection | A hash of each flow | Least outstanding requests (HTTP), round robin (TCP) |
| Use it for | Websites, APIs, microservices, containers | Games, IoT, non-HTTP protocols, fixed IPs, lowest delay | Firewalls, intrusion detection, packet inspection | Nothing new: migrate |

The **OSI model** (Open Systems Interconnection) is the standard way to describe network layers: Layer 3 is IP packets between machines, Layer 4 is TCP and UDP connections between programs, Layer 7 is the application protocol, such as HTTP. A load balancer "at Layer 7" understands HTTP requests; one "at Layer 4" sees only connections, addresses and ports. **TLS** (Transport Layer Security) is the encryption inside HTTPS. QUIC is also what HTTP/3 runs on. **IoT** means the Internet of Things: devices such as sensors and meters.

---

## How a request reaches a server

Every load balancer type shares the same skeleton.

1. **DNS.** The load balancer gets a DNS name, such as `my-lb-3c4d.ap-south-1.elb.amazonaws.com`. You point your own name at it with an alias record in Route 53 (AWS's DNS service) or a CNAME (canonical name: an alias) record elsewhere.
2. **Nodes.** An **Availability Zone** (AZ) is one or more separate data centres in a Region. For each zone you enable, AWS runs a load balancer node with its own IP. DNS returns the nodes' IPs, so about half the clients of a two-zone load balancer reach each node.
3. **Listener.** A node checks which **listener** (a port and protocol, such as HTTPS on 443) the connection is for.
4. **Target group.** The listener's rule forwards to a **target group**: the servers (EC2 (Elastic Compute Cloud) instances, IP addresses, containers or Lambda functions) that do the work, with a **health check**.
5. **A target.** The node picks one healthy target by the type's algorithm and sends the request or connection on.

EC2 instances are AWS's virtual servers; **Lambda** runs a function per request. An **ENI** (elastic network interface) is a virtual network card; each NLB node has one per zone, which is why its IP can be fixed.

## ALB: Layer 7

The ALB ends the client's connection, decrypts HTTPS, reads the HTTP request, runs the listener's rules in priority order (host, path, header, method, query, source IP) and opens its own connection to the target. So it can redirect HTTP to HTTPS, answer with a fixed response, route `/api/*` and `/admin/*` to different target groups, hold several certificates chosen by **SNI** (Server Name Indication: the site name the browser sends at the start of TLS), and add the client's IP in the `X-Forwarded-For` header. Its full feature set is in [Application Load Balancer](/topic/aws-alb/?read).

## NLB: Layer 4

The NLB doesn't read requests. It picks a target with a **flow hash**: from the protocol, source and destination IP and port and the TCP sequence number, AWS's documentation says, and it keeps each TCP connection on one target for its whole life. Because it doesn't parse HTTP, it adds very little delay and handles millions of requests a second. Each zone's node has a **static IP**; for an internet-facing NLB you can attach one **Elastic IP** (a fixed public IP you own) per subnet. For instance targets it keeps the client's real IP address, so the server sees who connected.

An NLB can also end TLS (a TLS listener) and can have security groups, but only if you attach one when you create it: AWS's documentation says that an NLB created without security groups can't get them later.

## GWLB: Layer 3

The GWLB is not for serving users. It lets you put a fleet of **virtual appliances** (firewalls, IDS (intrusion detection systems), IPS (intrusion prevention systems), deep packet inspection) in the path of traffic and scale them like servers. Route tables send traffic to a **Gateway Load Balancer endpoint** (a private entry point in your VPC (Virtual Private Cloud): your private network in AWS). The GWLB wraps each packet in **GENEVE** (Generic Network Virtualization Encapsulation, a tunnelling protocol) on UDP port 6081, sends it to one appliance, and keeps each **flow** (its 5-tuple: protocol, source IP and port, destination IP and port) on the same appliance. Packets the appliance allows come back and go on to the app.

## CLB: the previous generation

The CLB supports HTTP, HTTPS, TCP and SSL listeners but has one certificate per listener, no path or host routing, and no target groups. AWS's documentation calls it the previous generation and recommends migrating. You meet it in old stacks and exam questions; you don't create new ones.

---

## Cross-zone load balancing, worked out

This setting decides whether a node may send traffic to targets in other zones. It matters when zones have different numbers of targets.

One example, all the way through: a game lobby behind an NLB, 2 instances in zone a and 8 in zone b, 10k players.

| Step | Cross-zone off | Cross-zone on |
| --- | --- | --- |
| DNS sends players to nodes | 5k to zone a's node, 5k to zone b's | The same |
| Zone a's node spreads its 5k over | its own 2 targets | all 10 targets |
| Each zone a target gets | 5k ÷ 2 = 2.5k players (25% of all) | 10k ÷ 10 = 1k (10%) |
| Each zone b target gets | 5k ÷ 8 = 625 players (6.25%) | 1k (10%) |
| Result | Zone a's two work 4× harder than zone b's eight | Even |

Defaults, from AWS's documentation: for an ALB, cross-zone is **always on** at the load balancer level (you can turn it off per target group); for an NLB and a GWLB it is **off by default**, and you can turn it on at any time; for a CLB it is on when created in the console and off when created with the API or CLI (command line interface).

Why would anyone leave it off? Traffic that crosses zones can cost a data transfer fee (check the current ELB and EC2 pricing pages), and keeping traffic in one zone contains a zone's problems. If you keep it off, keep the same number of targets in every zone.

---

## Sticky sessions

**Sticky sessions** (session affinity) send a user's requests to the same target, for apps that keep session data in a server's memory.

- **ALB, duration-based**: the load balancer sets a cookie named `AWSALB`; you choose how long stickiness lasts, from 1 second to 7 days.
- **ALB, application-based**: your app sets its own cookie (its name is configured on the target group), and the load balancer adds an encrypted `AWSALBAPP-` cookie.
- **NLB**: no cookies, because it can't read HTTP; it can stick by the client's source IP, so everyone behind one office router lands on one target.

If the chosen target becomes unhealthy, the ALB picks a new one and updates the cookie. The cost of stickiness: uneven load (a heavy user stays on one server), and a server that is being removed keeps its users until they leave. The usual better answer is to keep sessions in a shared store such as Redis or DynamoDB, so any server can serve any user.

---

## Draining: the deregistration delay

When a target is deregistered (by a deploy, by scale-in, or because it failed), the load balancer stops sending it **new** requests but lets requests **in flight** finish for the **deregistration delay**. The default is **300 seconds** for both ALB and NLB target groups; for an NLB, AWS recommends at least 120 seconds. Set it to a bit more than your longest normal request: with 2-second API calls, 30 seconds is plenty, and scale-in and deploys finish 4.5 minutes sooner.

---

## Auto Scaling behind a load balancer

An **Auto Scaling Group** (ASG) keeps between a minimum and maximum number of instances from a launch template, spread across zones. Attached to a target group, it registers new instances and deregisters (drains) old ones by itself, and it can replace instances that fail the load balancer's health checks.

How it decides the size, from AWS's documentation:

| Policy | How it works | AWS's advice |
| --- | --- | --- |
| **Target tracking** | Keeps a metric near a target value, "like a thermostat": for example average CPU at 50%, or requests per target at 1k | Strongly recommended |
| **Step scaling** | Adds or removes different amounts depending on how far a CloudWatch alarm is breached | Preferred over simple |
| **Simple scaling** | One fixed change per alarm, then waits a cooldown (300 seconds by default) | Not recommended |
| **Scheduled** | Changes the size at set times, such as before office hours | For known patterns |

Worked example: 10 instances at 90% average CPU with a 50% target. Target tracking asks for about 10 × 90 ÷ 50 = **18** instances and launches 8 more. **CloudWatch** is AWS's monitoring service, which provides the metric.

```javascript
// About how target tracking sizes a group for a metric like average CPU.
function desiredCapacity(current, actual, target, min, max) {
  const wanted = Math.ceil((current * actual) / target)
  return Math.min(max, Math.max(min, wanted))
}
desiredCapacity(10, 90, 50, 2, 30) // 18
```

`Math.ceil` rounds up, so capacity never falls short; `min` and `max` are the group's limits. This is a simplification: AWS also waits for new instances to warm up before counting them, and scales in more cautiously than it scales out.

---

## Setting it up

This creates an NLB with one Elastic IP in each of two subnets, turns cross-zone on, and shortens the deregistration delay. **ARN** (Amazon Resource Name) is the unique ID AWS gives every resource.

```bash
aws elbv2 create-load-balancer --name game-nlb --type network \
  --subnet-mappings SubnetId=subnet-0aaa,AllocationId=eipalloc-0111 \
                    SubnetId=subnet-0bbb,AllocationId=eipalloc-0222 \
  --security-groups sg-0game

aws elbv2 modify-load-balancer-attributes --load-balancer-arn "$NLB_ARN" \
  --attributes Key=load_balancing.cross_zone.enabled,Value=true

aws elbv2 modify-target-group-attributes --target-group-arn "$TG_ARN" \
  --attributes Key=deregistration_delay.timeout_seconds,Value=60
```

`elbv2` is the CLI for ALB, NLB and GWLB; the CLB has its own older `aws elb` commands. The subnet IDs, Elastic IP allocation IDs and security group ID are examples.

---

## How to choose

1. **Is it HTTP or HTTPS, and do you need to look inside it** (paths, hosts, headers, cookies, redirects, a web application firewall)? → **ALB**.
2. **Is it another protocol** (raw TCP, UDP, MQTT (Message Queuing Telemetry Transport) for devices, a game protocol, a database), or do you need **fixed IPs**, the **client's real IP**, or the **lowest delay**? → **NLB**.
3. **Do you need both fixed IPs and HTTP routing?** → an **NLB with an ALB as its target**.
4. **Must every packet pass through firewall or inspection appliances?** → **GWLB**.
5. **Is it a CLB?** → Plan the move to an ALB (HTTP) or NLB (TCP). You cannot convert one type into another; you create the new one and switch DNS.

MQTT is a light messaging protocol over TCP, common for IoT devices.

---

## ⚠️ Critical Mistakes

> ⚠️ **Uneven zones behind an NLB.** Cross-zone is off by default, so the zone with fewer targets gets overloaded. Turn it on, or keep equal targets per zone.

> ⚠️ **Hard-coding an ALB's IPs.** ALB node addresses change. Use the DNS name or an alias record. If a partner needs fixed IPs, put an NLB in front.

> ⚠️ **Forgetting the NLB's security group.** Create the NLB with a security group; you cannot add the first one later.

> ⚠️ **Sticky sessions as the session strategy.** They make load uneven and lose sessions when a server goes. Keep sessions in a shared store.

> ⚠️ **The 300-second drain on fast APIs.** Every deploy and scale-in waits 5 minutes per batch for nothing. Match the delay to your real request time.

> ⚠️ **Simple scaling with a long cooldown.** It reacts slowly to spikes. Use target tracking.

---

## Interview Q&As

**Q: TCP stack and the difference between Layer 4 (AWS NLB) and Layer 7 (AWS ALB)?** ([Amazon, Glassdoor](https://www.glassdoor.co.uk/Interview/TCP-stack-and-the-difference-between-Layer-4-AWS-NLB-and-Layer-7-AWS-ALB-QTN_3330732.htm))

A: TCP sits at Layer 4: a connection between two programs, opened with a three-way handshake (`SYN`, `SYN-ACK`, `ACK`), identified by IP addresses and ports. HTTP rides on top at Layer 7. An NLB works at Layer 4: it sees connections, addresses and ports, hashes each connection to one target and passes it through, so it is very fast, keeps the client's IP, supports UDP and has static IPs, but it can't route by path or set cookies. An ALB works at Layer 7: it ends the TCP and TLS connection, reads the HTTP request, routes by path, host and headers, and opens its own connection to the target. Say this in the interview: "NLB balances connections, ALB balances requests."

**Q: What is the difference between classic load balancer and application load balancer?** ([Halodoc, Glassdoor](https://www.glassdoor.es/Entrevista/What-is-the-difference-between-classic-load-balancer-and-application-load-balancer-QTN_3659772.htm))

A: The CLB is the previous generation: Layer 4 and 7, one certificate per listener, no path or host routing and no target groups, so one CLB per app. The ALB is the current Layer 7 load balancer: rules by path, host, header and query, many target groups and certificates (SNI) on one load balancer, containers and Lambda as targets, WebSockets, HTTP/2 and gRPC. AWS recommends migrating CLBs to an ALB or NLB.

**Q: Two of ten servers behind an NLB are overloaded. Why?**

A: Most likely cross-zone load balancing is off (the NLB default) and the zones have different numbers of targets. DNS sends each zone's node about half the traffic, and each node uses only its own zone's targets: with 2 and 8 targets, the 2 get 25% each and the 8 get 6.25% each. Turn cross-zone on or balance the targets. Long-lived TCP connections can also stay on old targets after scaling, because an NLB keeps a connection on one target for its life.

**Q: When would you put an NLB in front of an ALB?**

A: When clients need fixed IP addresses (a partner's firewall allow-list) but you still want HTTP routing. The NLB gives static IPs per zone and forwards to the ALB as its target; the ALB does the path and host rules.

**Q: How do sticky sessions work on an ALB, and why might you avoid them?**

A: The ALB sets a cookie, `AWSALB` (or uses your app's cookie), remembering which target served the user; later requests with the cookie go to that target until it expires or the target becomes unhealthy. They make load uneven and lose in-memory sessions when a server goes, so a shared session store is usually better.

**Q: How do you scale in without dropping requests?**

A: Let the load balancer drain: on deregistration it stops new requests and lets in-flight ones finish for the deregistration delay (300 seconds by default). Set the delay to just over your longest normal request, and have the app finish its work and exit cleanly when it gets `SIGTERM`.

---

## Related topics

- [Load Balancer](/topic/load-balancer/?read): the general idea, algorithms and health checks.
- [Application Load Balancer](/topic/aws-alb/?read): ALB listeners, rules, target groups and 502/503/504 errors in depth.
- [Global Load Balancing](/topic/global-load-balancing/?read): spreading traffic across Regions with DNS.
- [Consistent Hashing](/topic/consistent-hashing/?read): keeping users on the same server without cookies.
- [Scaling on AWS](/topic/scaling-aws/?read): where the load balancer and Auto Scaling fit in a full stack.
- [AWS VPC](/topic/aws-vpc/?read): subnets, zones and security groups around the load balancer.

---

## Sources

Checked on 2 January 2027:

- [How Elastic Load Balancing works](https://docs.aws.amazon.com/elasticloadbalancing/latest/userguide/how-elastic-load-balancing-works.html): cross-zone defaults and routing per type
- [What is a Network Load Balancer?](https://docs.aws.amazon.com/elasticloadbalancing/latest/network/introduction.html) and [NLB target group attributes](https://docs.aws.amazon.com/elasticloadbalancing/latest/network/edit-target-group-attributes.html): protocols, static IPs, client IP preservation, deregistration delay
- [Security groups for your Network Load Balancer](https://docs.aws.amazon.com/elasticloadbalancing/latest/network/load-balancer-security-groups.html)
- [What is a Gateway Load Balancer?](https://docs.aws.amazon.com/elasticloadbalancing/latest/gateway/introduction.html)
- [What is a Classic Load Balancer?](https://docs.aws.amazon.com/elasticloadbalancing/latest/classic/introduction.html)
- [Sticky sessions for your Application Load Balancer](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/sticky-sessions.html) and [ALB target group attributes](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-target-group-attributes.html)
- [Dynamic scaling for Amazon EC2 Auto Scaling](https://docs.aws.amazon.com/autoscaling/ec2/userguide/as-scale-based-on-demand.html) and [Scaling cooldowns](https://docs.aws.amazon.com/autoscaling/ec2/userguide/ec2-auto-scaling-scaling-cooldowns.html)

---

## Why This Matters

✅ "ALB or NLB?" is one of the most common AWS interview and exam questions, and the Layer 4 vs Layer 7 answer with one real reason (fixed IPs, UDP, path routing) is what interviewers listen for.

✅ Cross-zone defaults, draining and target tracking are the settings that decide whether real traffic spreads evenly and deploys drop requests, so knowing them turns a diagram into a working system.
