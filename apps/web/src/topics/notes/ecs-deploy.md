# Deploy an App on ECS, Step by Step

> 💡 **TL;DR**: To put a containerized app on **ECS** (Elastic Container Service, AWS's service for running containers), you build the pieces in this order. First a **VPC** (virtual private cloud: your own private network inside AWS) with **public subnets** for the load balancer and the NAT gateway (network address translation: it lets private machines call out), and **private subnets** for the app and database. Then **security groups** (firewalls on each network card), chained load balancer → app → database. Then an **ALB** (Application Load Balancer) with a target group, an image in **ECR** (Elastic Container Registry), two **IAM** (Identity and Access Management) roles, a **task definition** (the recipe), and somewhere for tasks to run. That is either **Fargate** (AWS supplies the machines) or **EC2** (Elastic Compute Cloud: AWS's virtual servers) instances in an **Auto Scaling group**, joined to ECS by a **capacity provider**. Then a **service** keeps N copies running and deploys new versions. Work that runs once, like a database migration or a nightly cleanup, is a **one-off task**: started with `run-task` or by **EventBridge Scheduler**, it exits when done, and the pipeline checks its exit code.

This note is a full course. Read it top to bottom once and you can build the whole thing, and answer the questions interviewers ask about each piece. It follows one app all the way through: **orders-api**, a Node.js API on port 3000 with a PostgreSQL database on RDS (Relational Database Service, AWS's managed databases), in the Mumbai region (`ap-south-1`). Prices are AWS's `us-east-1` list prices, because that is the region AWS's pricing pages use in their examples. Mumbai is a few percent dearer.

## What you will build, at a glance

| Piece | What it is | In our app |
| --- | --- | --- |
| VPC | Your own private network in one AWS region | `10.0.0.0/16`, 65,536 addresses |
| Subnet | A slice of the VPC that lives in one zone | 2 public, 2 private, one of each per zone |
| Internet Gateway | The VPC's door to the internet | `igw-0a1b` |
| NAT gateway | Lets private things call out; nothing can call in | One per zone |
| Security group | A firewall attached to a network card | `alb-sg`, `app-sg`, `db-sg` |
| ALB | Spreads HTTPS requests over healthy tasks | Listener on 443, target group on 3000 |
| ECR | AWS's private Docker image registry | `orders-api:9f3c2ab` |
| Task definition | The recipe: image, CPU, memory, port, roles, logs | `orders-api:42` |
| Task | One running copy of the recipe | 2 to 10 of them |
| Service | Keeps N tasks running and deploys new revisions | `orders-api`, desired count 2 |
| Cluster | A named group that services and tasks run in | `shop` |
| Capacity provider | Where tasks get their CPU and memory | `FARGATE`, or `shop-ec2` |
| Auto Scaling group | Keeps a set number of EC2 instances running | Only when you choose EC2 |
| One-off task | A task started once, which exits when done | The migration, the nightly cleanup |
| EventBridge Scheduler | AWS's cron service | Starts the cleanup at 02:00 India time |

A **zone** here means an **AZ** (Availability Zone): one or more data centres in a region, with their own power and network. Mumbai has three. You use two or more so that one failing doesn't take your app down.

## The words you need first

**What ECS is.** You have a container image: your app plus everything it needs, packed into one file. Something has to start copies of it on real machines, restart a copy that crashes, start more when traffic grows, and swap in the new version when you release. That job is called **container orchestration**, and ECS is AWS's orchestrator. Without it, you would SSH (log in remotely) into servers, run `docker run` by hand, and write your own scripts for restarts and releases.

**What Fargate is.** ECS decides *what* runs. It still needs machines to run it *on*. With **Fargate**, AWS supplies them: every task gets its own small, walled-off virtual machine that you never see, patch or resize. You say "0.5 vCPU and 1 GB" and pay for exactly that, by the second. A **vCPU** (virtual CPU) is one hardware thread of a real processor; 0.5 vCPU means half of one thread's time. The other choice is to run your own EC2 instances and let ECS place tasks on them. That is cheaper when you pack them full, and needed for GPUs (graphics processors, used for machine learning), but you look after the servers.

**The four ECS words.**

- A **task definition** is the recipe: which image, how much CPU and memory, which port, which secrets, where logs go, which roles. Each change makes a new numbered **revision** (`orders-api:41`, `orders-api:42`), and old ones stay, so you can always go back.
- A **task** is one running copy of a task definition. It can hold one or more containers that start and stop together.
- A **service** keeps a **desired count** of tasks running. It replaces tasks that die, registers them with the load balancer, and rolls out new revisions.
- A **cluster** is a named group that services and tasks run in. On Fargate it is little more than a name; on EC2 it also holds the instances.

Here is what lives inside what. Many diagrams draw the task definition as a box *inside* the service, with the container inside that. That is not how it works. The task definition is a recipe that sits outside everything that runs. The service starts tasks from it and keeps 3 of them running; `run-task` starts one more copy, once, with no service at all. Each **task** holds the containers, and gets its CPU and memory from Fargate or from EC2 instances.

![What lives inside what in ECS: the cluster holds a service with three tasks, and a one-off task; each task holds a container. The task definition is a recipe outside, which the service and run-task both start tasks from.](/figures/ecs-nesting.svg)

So the nesting is **cluster → service → tasks → containers**, with the task definition beside it. A good test: delete the service, and the task definition is still there; register a new revision, and nothing changes until a service or `run-task` uses it.

**Two scaling words.** An **Auto Scaling group** keeps a number of EC2 instances running between a minimum and a maximum, replaces unhealthy ones, and adds or removes instances when a rule says so. A **capacity provider** is the link that lets ECS ask for more capacity. `FARGATE` and `FARGATE_SPOT` are built-in capacity providers. For EC2, you create one that points at your Auto Scaling group, and ECS then grows and shrinks that group to fit your tasks.

## Step 1: The network

### The VPC and its subnets

A VPC is a private network that belongs to your account, in one region. You give it a range of private addresses written in **CIDR** (Classless Inter-Domain Routing) notation: `10.0.0.0/16` means "every address that starts with the first 16 bits of 10.0.0.0", which is 10.0.0.0 to 10.0.255.255. That is 2^(32−16) = 65,536 addresses.

You cut the VPC into **subnets**. Each subnet lives in exactly one zone. Our layout:

| Subnet | CIDR | Zone | Usable addresses | What lives there |
| --- | --- | --- | --- | --- |
| public-a | `10.0.0.0/24` | ap-south-1a | 251 | ALB node, NAT gateway |
| public-b | `10.0.1.0/24` | ap-south-1b | 251 | ALB node, NAT gateway |
| private-a | `10.0.10.0/24` | ap-south-1a | 251 | Tasks, database |
| private-b | `10.0.11.0/24` | ap-south-1b | 251 | Tasks, database standby |

A `/24` has 2^8 = 256 addresses. AWS keeps 5 in every subnet: the network address, the router, the DNS server, one for future use, and the broadcast address. So 256 − 5 = 251 are usable. On ECS this matters: every task gets its own address, and so does every task started during a deploy. With 10 tasks and a deploy that starts 10 new ones beside them, you need 20 addresses at the peak, plus the load balancer's and the database's.

### What makes a subnet public: its route table

A subnet is public or private only because of its **route table**: the list that says where traffic for each destination goes.

| Route table | Destination | Target | Meaning |
| --- | --- | --- | --- |
| public | `10.0.0.0/16` | local | Anything inside the VPC: deliver directly |
| public | `0.0.0.0/0` | `igw-0a1b` | Everything else: out through the Internet Gateway |
| private-a | `10.0.0.0/16` | local | Inside the VPC: deliver directly |
| private-a | `0.0.0.0/0` | `nat-a` | Everything else: through the NAT gateway in zone a |
| private-b | `0.0.0.0/0` | `nat-b` | Everything else: through the NAT gateway in zone b |

`0.0.0.0/0` means "every address", so it is the default route. A subnet whose default route points at the Internet Gateway is public; a resource there with a public IP address can be reached from the internet. A private subnet has no route to the Internet Gateway at all.

### The NAT gateway: out, never in

Your tasks live in private subnets, so nobody on the internet can reach them. But they still need to call out: to a payment provider like Razorpay, to send email, to download the image from ECR. A **NAT gateway** (network address translation gateway) sits in a public subnet. When a task at `10.0.10.37` opens a connection to `api.razorpay.com`, the NAT gateway swaps the private source address for its own public one, remembers the swap, and swaps it back on the reply. A connection that *starts* outside has no remembered swap, so it is dropped. That is the whole point: out yes, in never.

It costs $0.045 an hour ($32.85 a month for 730 hours) per gateway, plus $0.045 for every GB it carries. Two gateways, one per zone, are $65.70 a month before traffic. With one shared gateway, you save $32.85, but tasks in zone b now send traffic through zone a: if zone a fails, zone b loses the internet too, and you pay for traffic crossing between zones.

**VPC endpoints** are the way to cut NAT traffic. An endpoint is a private door from your VPC straight to one AWS service. A **gateway endpoint** for S3 (Simple Storage Service, AWS's file storage) is free. Interface endpoints for ECR, CloudWatch Logs and Secrets Manager cost an hourly fee each. They let tasks pull images and write logs without going through the NAT gateway. They do not reach anyone else's API, so if your app calls Razorpay, you still need a NAT gateway. The [VPC networking](/?topic=aws-vpc&read) topic covers endpoints in depth.

## Step 2: Security groups

A **security group** is a firewall attached to a network card. It lists what may come in and what may go out. Two things make it easy to use:

- It is **stateful**: if a request is allowed in, its reply is always allowed out, and the other way round. You only write rules for who may *start* a connection.
- A rule can name **another security group** as the source, instead of an address. "Allow 3000 from `alb-sg`" means "from any network card that has `alb-sg` attached", whatever its address is today.

Our three groups, chained:

| Group | Attached to | Inbound rule | Why |
| --- | --- | --- | --- |
| `alb-sg` | The ALB | 443 from `0.0.0.0/0` | Anyone may call the API over HTTPS |
| `app-sg` | Every task | 3000 from `alb-sg` | Only the load balancer may reach the app |
| `db-sg` | The database | 5432 from `app-sg` | Only tasks may reach PostgreSQL |

Outbound is left open (all traffic to `0.0.0.0/0`), which is the default. The one-off migration task uses `app-sg` too, so it can reach the database with no extra rule.

Why chain by group and not by address? Task addresses change on every deploy. A rule like "5432 from 10.0.10.0/24" lets in anything that lands in that subnet, including things that aren't your app. "5432 from `app-sg`" lets in exactly the things you tagged as the app.

A **network ACL** (access control list) is a second, coarser firewall on the whole subnet. It is stateless, so you must allow replies on purpose. Most teams leave the default ACL, which allows everything, and do all their filtering with security groups.

## Step 3: The load balancer

The ALB has three parts:

- A **listener**: a port and protocol it accepts. Ours listens on 443 with a TLS certificate from **ACM** (AWS Certificate Manager, which issues and renews certificates for free). A second listener on 80 just redirects to 443.
- A **rule** on the listener: "send everything to the `orders-api` target group". Rules can also route by path or host name.
- A **target group**: the list of places to send requests, with a health check. For ECS with the `awsvpc` network mode (Step 6), the target type must be **ip**: each task registers its own private address and port, like `10.0.10.37:3000`.

The **health check** decides which targets get traffic. Ours calls `GET /health` every 15 seconds. Two passes in a row make a target healthy; three failures make it unhealthy. So a new task needs at least 2 × 15 = 30 seconds after it starts listening before it gets traffic.

When a task is removed, the ALB stops sending it *new* requests but lets requests already in flight finish. That pause is the **deregistration delay**. The default is 300 seconds; for an API whose requests take under a second, 30 seconds is plenty, and it makes every deploy 4.5 minutes faster.

The ALB costs about $0.0225 an hour ($16.43 a month), plus about $0.008 an hour for each **LCU** (load balancer capacity unit, a measure of how busy it is: new connections, active connections, bytes and rule checks). A small API uses about one LCU, so $5.84 a month. The [Application Load Balancer](/?topic=aws-alb&read) topic explains LCUs and the 502, 503 and 504 errors.

## Step 4: The image

Build the image in your pipeline and push it to an ECR repository:

```bash
aws ecr create-repository --repository-name orders-api --image-tag-mutability IMMUTABLE
aws ecr get-login-password --region ap-south-1 |
  docker login --username AWS --password-stdin 123456789012.dkr.ecr.ap-south-1.amazonaws.com
docker build -t 123456789012.dkr.ecr.ap-south-1.amazonaws.com/orders-api:9f3c2ab .
docker push 123456789012.dkr.ecr.ap-south-1.amazonaws.com/orders-api:9f3c2ab
```

- `123456789012` is the account number and `ap-south-1` the region, so the registry address is unique to you.
- The tag `9f3c2ab` is the Git commit. Tag every image with the commit, never only with `latest`: `latest` changes under you, so you can't tell what is running or go back to exactly what ran yesterday.
- `IMMUTABLE` makes ECR refuse to overwrite an existing tag, so `9f3c2ab` always means the same image.
- Under the tag is a **digest**: a `sha256:` hash of the image's contents. A tag is a name you can move; a digest can't change. ECS records the digest each task started from.

Keep the image small: a multi-stage Dockerfile with only production dependencies. A 150 MB image starts noticeably faster than a 1.2 GB one, and start-up time is how fast you can scale and deploy. The [Docker](/?topic=docker-vs-vm&read) topic covers Dockerfiles and layers.

## Step 5: Two roles, two jobs

ECS uses two IAM roles. Mixing them up is the most common permission error.

| Role | Who uses it | When | What it needs | Example |
| --- | --- | --- | --- | --- |
| **Task execution role** | The ECS agent, on your behalf | Before your code starts | Pull from ECR, write to CloudWatch Logs, read the secrets named in the task definition | `ecsTaskExecutionRole` |
| **Task role** | Your code | While it runs | Whatever your app calls: S3, SQS (Simple Queue Service), DynamoDB | `orders-api-task` |

If the task never starts and the stopped reason says it couldn't pull the image or read a secret, the **execution** role is missing a permission. If the app starts and then gets `AccessDenied` calling S3, the **task** role is. A one-off task can use a different task role with `--overrides '{"taskRoleArn": …}'`, which is handy when a migration needs rights the app shouldn't have.

An **ARN** (Amazon Resource Name) is the full name of anything in AWS, like `arn:aws:iam::123456789012:role/orders-api-task`. The [AWS IAM](/?topic=aws-iam&read) topic covers policies and roles.

## Step 6: The task definition, line by line

This is `taskdef.json`, the recipe for `orders-api`:

```json
{
  "family": "orders-api",
  "requiresCompatibilities": ["FARGATE"],
  "networkMode": "awsvpc",
  "cpu": "512",
  "memory": "1024",
  "runtimePlatform": { "cpuArchitecture": "X86_64", "operatingSystemFamily": "LINUX" },
  "executionRoleArn": "arn:aws:iam::123456789012:role/ecsTaskExecutionRole",
  "taskRoleArn": "arn:aws:iam::123456789012:role/orders-api-task",
  "containerDefinitions": [
    {
      "name": "api",
      "image": "123456789012.dkr.ecr.ap-south-1.amazonaws.com/orders-api:9f3c2ab",
      "essential": true,
      "portMappings": [{ "containerPort": 3000, "protocol": "tcp" }],
      "environment": [{ "name": "NODE_ENV", "value": "production" }],
      "secrets": [{ "name": "DATABASE_URL", "valueFrom": "arn:aws:secretsmanager:ap-south-1:123456789012:secret:orders/db-Ab12Cd" }],
      "healthCheck": { "command": ["CMD-SHELL", "wget -qO- http://localhost:3000/health || exit 1"], "interval": 15, "retries": 3, "startPeriod": 20 },
      "stopTimeout": 30,
      "logConfiguration": {
        "logDriver": "awslogs",
        "options": { "awslogs-group": "/ecs/orders-api", "awslogs-region": "ap-south-1", "awslogs-stream-prefix": "api" }
      }
    }
  ]
}
```

What the values that aren't obvious mean:

- `"family": "orders-api"`: the name. Registering this file again makes the next revision, `orders-api:43`.
- `"networkMode": "awsvpc"`: each task gets its own **ENI** (elastic network interface: a virtual network card) with its own private address and its own security groups. Fargate requires it. It is also why the target group's type is `ip`.
- `"cpu": "512"`: CPU units, where 1,024 units are 1 vCPU, so 512 is 0.5 vCPU. `"memory": "1024"` is in MiB (mebibytes: 1,024 × 1,024 bytes), so 1 GB. Fargate only sells certain pairs: with 0.5 vCPU, memory can be 1 to 4 GB in 1 GB steps.
- `"essential": true`: if this container stops, the whole task stops. For a one-off task, that is how "the job finished" becomes "the task stopped".
- `"secrets"`: the execution role reads the secret from Secrets Manager when the task starts and hands it to the app as the `DATABASE_URL` environment variable. The password is never in the image or the task definition.
- `"healthCheck"`: a container-level check. `startPeriod: 20` gives the app 20 seconds to boot before failures count. This is separate from the ALB's health check; a task can fail either one.
- `"stopTimeout": 30`: when ECS stops a task, it sends `SIGTERM` (the polite "please stop" signal), waits 30 seconds, then sends `SIGKILL`. On Fargate the most you can set is 120 seconds. Your app should stop taking new work on `SIGTERM` and finish what it has.
- `"logConfiguration"`: everything the app prints goes to CloudWatch Logs, in the group `/ecs/orders-api`, one stream per task.

## Step 7: Capacity: Fargate, or EC2 with an Auto Scaling group

### On Fargate there is no Auto Scaling group

This trips people up in interviews. On Fargate, there are **no instances**, so there is **no Auto Scaling group**. AWS finds room for every task. You scale the number of *tasks* (Step 9), and that's all. Our 4 tasks of 0.5 vCPU and 1 GB:

| Item | Sum | Per month |
| --- | --- | --- |
| One task, per hour | 0.5 × $0.04048 + 1 × $0.004445 = $0.024685 | — |
| One task, per month | $0.024685 × 730 hours | $18.02 |
| Four tasks | 4 × $18.02 | $72.08 |

Fargate's limits: no GPUs, at most 16 vCPU and 120 GB per task, and no access to the host. **Fargate Spot** runs the same tasks on spare capacity for up to 70% less, but AWS can stop them with a two-minute warning, so use it only for work that can be interrupted.

### On EC2: what an Auto Scaling group is

When you choose EC2, you run the instances, and an Auto Scaling group keeps them running. You give it:

- A **launch template**: what each instance looks like. For ECS that means the **ECS-optimized AMI** (Amazon Machine Image: the disk image an instance boots from, with Docker and the ECS agent already installed), the instance type (m5.large), an instance role, and user data that writes `ECS_CLUSTER=shop` so the agent joins your cluster.
- **Minimum, desired and maximum**: it never goes below the minimum or above the maximum, and it works to keep exactly the desired number running.
- The **subnets**: one per zone, and it spreads instances across them.
- **Health checks**: an instance that fails is terminated and replaced.

On its own, an Auto Scaling group knows nothing about tasks. A rule like "add an instance when CPU is over 70%" is the wrong signal for ECS: CPU can be low while a task waits with nowhere to fit.

### Capacity providers: letting ECS drive the Auto Scaling group

An **Auto Scaling group capacity provider** connects the two. With **managed scaling** on, ECS publishes a metric called `CapacityProviderReservation`:

> CapacityProviderReservation = (instances needed ÷ instances running) × 100

and creates a target-tracking rule on the Auto Scaling group that keeps that metric at your **target capacity**. With a target of 100, ECS keeps the instances full. With 80, it keeps about 20% spare, so new tasks start at once instead of waiting for an instance to boot.

A worked example, with 0.5 vCPU, 1 GB tasks on m5.large (2 vCPU, 8 GiB) instances:

| How tasks fit on one m5.large | Sum | Fits |
| --- | --- | --- |
| By CPU | 2 vCPU ÷ 0.5 vCPU | 4 |
| By memory | about 7 GB left after the operating system and agent ÷ 1 GB | 7 |
| By network cards, `awsvpc`, no trunking | 3 ENIs − 1 for the instance itself | **2** |
| By network cards, with ENI trunking | AWS's table for m5.large | 10 |

So without trunking, each m5.large fits only **2** tasks, even though CPU would allow 4. Here is what happens when the service scales from 4 to 10 tasks:

| Moment | Tasks wanted | Instances running | Instances needed | Reservation | What ECS does |
| --- | --- | --- | --- | --- | --- |
| Before | 4 | 2 | 2 | 2 ÷ 2 × 100 = 100 | Nothing: at target |
| Service asks for 10 | 10 | 2 | ⌈10 ÷ 2⌉ = 5 | 5 ÷ 2 × 100 = 250 | 6 tasks wait in `PROVISIONING`; Auto Scaling group desired → 5 |
| About 3 minutes later | 10 | 5 | 5 | 100 | Instances join the cluster; the waiting tasks are placed |
| Traffic drops, service back to 4 | 4 | 5 | 2 | 2 ÷ 5 × 100 = 40 | Empty instances are removed, down to 2 |

The cost of those 5 instances: 5 × $0.096 × 730 = $350.40 a month, against 10 × $18.02 = $180.20 on Fargate. EC2 lost here because each instance was held to 2 tasks by its network cards. Turn on **ENI trunking** (the `awsvpcTrunking` account setting: ECS gives the instance one extra "trunk" network card that many tasks share), and an m5.large is held by CPU instead, at 4 tasks. 20 tasks then need 5 instances ($350.40) against $360.40 on Fargate: about even. EC2 wins clearly only with reserved or Spot pricing and well-packed instances.

Two more settings you will see:

- **Managed termination protection** (`managed_termination_protection = "ENABLED"`, which needs the group's own scale-in protection on): the Auto Scaling group may only remove instances that ECS has emptied. Without it, scaling in can kill an instance with running tasks on it.
- **Capacity provider strategy**: which providers a service uses, with a **base** (the first N tasks always go here) and a **weight** (how the rest are split). `base 2 on FARGATE, then weight 1 FARGATE and weight 3 FARGATE_SPOT` keeps 2 tasks on normal Fargate and puts 3 of every 4 extra tasks on Spot.

## Step 8: The service and the first deploy

The service ties it together: which task definition, how many copies, which subnets and security groups, and which target group.

```bash
aws ecs create-service --cluster shop --service-name orders-api \
  --task-definition orders-api:42 --desired-count 2 --launch-type FARGATE \
  --network-configuration "awsvpcConfiguration={subnets=[subnet-0priva,subnet-0privb],securityGroups=[sg-0app],assignPublicIp=DISABLED}" \
  --load-balancers "targetGroupArn=arn:aws:elasticloadbalancing:ap-south-1:123456789012:targetgroup/orders-api/6d0ecf831eec9f09,containerName=api,containerPort=3000" \
  --health-check-grace-period-seconds 30 \
  --deployment-configuration "minimumHealthyPercent=100,maximumPercent=200,deploymentCircuitBreaker={enable=true,rollback=true}"
```

- `assignPublicIp=DISABLED`: tasks get no public address; they go out through the NAT gateway.
- `--health-check-grace-period-seconds 30`: ignore the ALB's health check for the first 30 seconds of a task's life, so a slow start isn't counted as a failure.
- `minimumHealthyPercent=100, maximumPercent=200`: during a deploy, never fewer than 100% of the desired count healthy, and up to 200% running. With 2 tasks: start 2 new ones beside the 2 old ones, wait until they pass health checks, then stop the old ones. No moment with less capacity.
- `deploymentCircuitBreaker`: if new tasks keep failing (half the desired count, at least 3 and at most 200), mark the deploy failed and roll back to the last revision that worked.

Every later release is just:

```bash
aws ecs update-service --cluster shop --service orders-api --task-definition orders-api:43
aws ecs wait services-stable --cluster shop --services orders-api
```

What a task goes through when the service starts it: `PROVISIONING` (finding capacity and attaching the ENI) → `PENDING` (pulling the image, reading secrets) → `ACTIVATING` (registering with the target group) → `RUNNING`. When it stops: `DEACTIVATING` (deregistering, waiting the deregistration delay) → `STOPPING` (`SIGTERM`, then `SIGKILL` after `stopTimeout`) → `DEPROVISIONING` → `STOPPED`.

## Step 9: Scaling has two layers

| Layer | What it scales | Who does it | Signal | Fargate | EC2 |
| --- | --- | --- | --- | --- | --- |
| Service auto scaling | The number of **tasks** | Application Auto Scaling | CPU, memory, or `ALBRequestCountPerTarget` | Yes | Yes |
| Cluster auto scaling | The number of **instances** | The capacity provider, through the Auto Scaling group | `CapacityProviderReservation` | Not needed | Yes |

They chain on EC2: traffic rises → service auto scaling raises the desired count → tasks can't fit and wait in `PROVISIONING` → the reservation goes over 100 → the capacity provider grows the Auto Scaling group → instances join → tasks start. That chain takes a few minutes longer than Fargate, where the first layer is all there is.

A **target tracking** rule on the service: keep average CPU at 50%. With 2 tasks at 100% CPU, it asks for ⌈2 × 100 ÷ 50⌉ = 4. It scales out after about 3 minutes over the target and in after about 15 minutes under it, so it doesn't flap. The [ECS on Fargate](/?topic=aws-ecs-fargate&read) topic works through a sale day minute by minute.

## Step 10: One-off tasks

### What a one-off task is

Not all work is a service. A **one-off task** (AWS calls it a **standalone task**) is a task you start once with `RunTask`. It runs, its essential container exits, and it stops. No service restarts it, and it is billed only while it runs, with a one-minute minimum on Fargate. Use it for:

- **Database migrations** before a deploy.
- **Scripts**: backfill a column, re-send failed emails, rebuild a search index.
- **Scheduled jobs**: a nightly cleanup, a weekly report.
- **Batch work**: process one file that just arrived.

You almost never need a separate image. Run the *same* task definition as the service, with the same network, security group and secrets, and override only the command.

### Running one and checking that it worked

```bash
TASK=$(aws ecs run-task --cluster shop --task-definition orders-api:42 \
  --launch-type FARGATE --count 1 --started-by "deploy-9f3c2ab" \
  --network-configuration "awsvpcConfiguration={subnets=[subnet-0priva,subnet-0privb],securityGroups=[sg-0app],assignPublicIp=DISABLED}" \
  --overrides '{"containerOverrides":[{"name":"api","command":["npm","run","migrate"]}]}' \
  --query 'tasks[0].taskArn' --output text)

aws ecs wait tasks-stopped --cluster shop --tasks "$TASK"

aws ecs describe-tasks --cluster shop --tasks "$TASK" \
  --query 'tasks[0].{code: containers[0].exitCode, why: stoppedReason}'
```

What each part does:

- `--count 1`: one copy. `RunTask` can start up to 10 per call; a migration must be exactly 1.
- `--started-by "deploy-9f3c2ab"`: a label you can search by later, to find the task this deploy started.
- `--network-configuration`: a standalone task gets no settings from any service, so you pass the subnets and security group yourself. Forget them and it fails or lands in the wrong place.
- `--overrides`: change the command for this run only. You can also override environment variables, CPU, memory and the task role.
- `run-task` returns as soon as the task is *accepted*, not when it *finishes*. `wait tasks-stopped` polls every 6 seconds, for up to 100 tries (10 minutes). A longer migration needs your own loop.
- Read `containers[0].exitCode`, not just the stopped reason. A finished job always says "Essential container in task exited"; only the exit code tells you whether it succeeded. `0` means success. No exit code at all means the container never started: look at `stoppedReason`, for example an image it couldn't pull.

### Migrations: why a one-off task, and not on start

The tempting shortcut is `CMD npm run migrate && npm start`. With a rolling deploy, that runs the migration in every new task, at nearly the same moment:

| Time | Task 1 | Task 2 | Task 3 | Task 4 |
| --- | --- | --- | --- | --- |
| 0 s | `ALTER TABLE orders ADD COLUMN coupon_code text` | Same | Same | Same |
| 1 s | Done | `column "coupon_code" already exists` | Same error | Waiting on the table lock |
| 2 s | Starts serving | Exits, replaced | Exits, replaced | Still waiting |

Failing tasks count towards the circuit breaker, which may roll the *code* back while the *schema* change stays. A long migration also blows past the health check grace period, so ECS kills the task halfway through.

The one-off way: run the migration once, check its exit code, and only then call `update-service`. If it fails, the pipeline stops and the old version keeps serving. Write every migration **expand, then contract**: first add things in a way the old code still works with (a new nullable column), deploy the new code, and only in a later release remove what the old code needed. During a rolling deploy, old and new tasks run side by side against the same database.

### Scheduled one-off tasks

**EventBridge Scheduler** is AWS's cron service. It can call `RunTask` on a cron or rate schedule, or once at a set time, in any time zone:

```bash
aws scheduler create-schedule --name orders-nightly-cleanup \
  --schedule-expression "cron(0 2 * * ? *)" \
  --schedule-expression-timezone "Asia/Kolkata" \
  --flexible-time-window '{"Mode":"OFF"}' \
  --target '{
    "Arn": "arn:aws:ecs:ap-south-1:123456789012:cluster/shop",
    "RoleArn": "arn:aws:iam::123456789012:role/scheduler-run-task",
    "EcsParameters": {
      "TaskDefinitionArn": "arn:aws:ecs:ap-south-1:123456789012:task-definition/orders-api",
      "LaunchType": "FARGATE",
      "NetworkConfiguration": {"awsvpcConfiguration": {"Subnets": ["subnet-0priva"], "SecurityGroups": ["sg-0app"]}}
    },
    "Input": "{\"containerOverrides\":[{\"name\":\"api\",\"command\":[\"node\",\"jobs/cleanup.js\"]}]}",
    "RetryPolicy": {"MaximumRetryAttempts": 2}
  }'
```

- `cron(0 2 * * ? *)`: minute 0, hour 2, every day of the month, every month, any day of the week (`?`), every year. With the time zone set, that is 02:00 in India, not 02:00 UTC (which would be 07:30 in India).
- `RoleArn`: the scheduler's own role, allowed to call `ecs:RunTask` and to pass the task's two roles (`iam:PassRole`).
- `Input`: the same overrides as `run-task`, as JSON.
- A 10-minute job every night on Fargate costs 30 × $0.024685 × 10 ÷ 60 ≈ $0.12 a month. A service that sat idle waiting for 02:00 would cost $18.02.

A scheduler gives **at least once** delivery: on a retry, a job can run twice. Make jobs safe to repeat: "delete carts older than 7 days" is safe to run twice; "send everyone a reminder" needs a record of who was already sent one.

### One-off task, or ECS Exec?

**ECS Exec** opens a shell inside a task that is already running (`aws ecs execute-command --interactive --command "/bin/sh"`). It is for looking around: checking a file, a setting, a network path. It is not for changes. Anything that changes data belongs in a one-off task, so it runs from the same reviewed code, leaves logs and an exit code, and can run again.

## Step 11: The pipeline

A GitHub Actions job that does everything in the right order on every merge to `main`:

```yaml
name: deploy
on:
  push:
    branches: [main]
permissions:
  id-token: write # sign in to AWS with OIDC, no stored keys
  contents: read
jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: arn:aws:iam::123456789012:role/github-deploy
          aws-region: ap-south-1
      - id: ecr
        uses: aws-actions/amazon-ecr-login@v2
      - name: Build and push
        run: |
          docker build -t ${{ steps.ecr.outputs.registry }}/orders-api:${{ github.sha }} .
          docker push ${{ steps.ecr.outputs.registry }}/orders-api:${{ github.sha }}
      - id: taskdef
        uses: aws-actions/amazon-ecs-render-task-definition@v1
        with:
          task-definition: taskdef.json
          container-name: api
          image: ${{ steps.ecr.outputs.registry }}/orders-api:${{ github.sha }}
      - name: Register the new revision
        id: register
        run: |
          ARN=$(aws ecs register-task-definition --cli-input-json file://${{ steps.taskdef.outputs.task-definition }} \
            --query 'taskDefinition.taskDefinitionArn' --output text)
          echo "arn=$ARN" >> "$GITHUB_OUTPUT"
      - name: Migrate (one-off task)
        run: ./scripts/migrate.sh "${{ steps.register.outputs.arn }}" # run-task, wait, check the exit code
      - name: Deploy
        run: |
          aws ecs update-service --cluster shop --service orders-api --task-definition "${{ steps.register.outputs.arn }}"
          aws ecs wait services-stable --cluster shop --services orders-api
```

- **OIDC** (OpenID Connect) lets GitHub prove to AWS which repository and branch is asking, so AWS hands out short-lived credentials. No access key is stored in GitHub.
- The migration uses the *new* revision, so the migration code and the app code come from the same image.
- `wait services-stable` fails the job if the deploy doesn't settle within 10 minutes, so a broken release turns the pipeline red.

For blue/green deploys with CodeDeploy, a test listener and an alarm that rolls back, see [Full-stack app on ECS](/?topic=aws-ecs-fullstack&read).

## Following one release all the way through

Release `9f3c2ab` adds a `coupon_code` column and the code that uses it. The service runs 2 tasks on Fargate.

| Time | What happens | Where | What you would see |
| --- | --- | --- | --- |
| 0:00 | Merge to `main` starts the workflow | GitHub Actions | Job `deploy` running |
| 0:40 | Image pushed | ECR | `orders-api:9f3c2ab`, digest `sha256:4be1…` |
| 0:45 | Revision 42 registered | ECS | `orders-api:42` points at the new tag |
| 0:50 | Migration task started, 1 copy | Private subnet a, `app-sg` | `PROVISIONING` → `RUNNING` |
| 1:20 | Migration done | RDS | Exit code `0`; log line `added column coupon_code` |
| 1:25 | `update-service` to revision 42 | ECS service | Deployment `IN_PROGRESS`, 2 old + 2 new tasks |
| 2:05 | New tasks pass 2 health checks | ALB target group | `10.0.10.41:3000` and `10.0.11.18:3000` healthy |
| 2:05 | Old tasks start draining | ALB | No new requests to them; 30 s deregistration delay |
| 2:35 | Old tasks get `SIGTERM`, then stop | ECS | 2 tasks `STOPPED` |
| 2:40 | Deploy finished | ECS | Deployment `COMPLETED`; `services-stable` returns |

At no point were fewer than 2 healthy tasks serving. If the migration had exited with `1` at 1:20, the job would have stopped there, and revision 41 would still be serving everyone.

## What it costs, per month

| Item | Sum | Per month |
| --- | --- | --- |
| 4 Fargate tasks, 0.5 vCPU and 1 GB | 4 × $0.024685 × 730 | $72.08 |
| 2 NAT gateways | 2 × $0.045 × 730 | $65.70 |
| NAT traffic, 100 GB | 100 × $0.045 | $4.50 |
| ALB, about 1 LCU | $0.0225 × 730 + $0.008 × 730 | $22.27 |
| Migrations, nightly job | about 1 to 10 minutes a day | under $1 |
| **Total, before the database and logs** | | **about $164.55** |

The surprise for most people: the two NAT gateways cost almost as much as the app. For a small app, one NAT gateway, or VPC endpoints for AWS traffic, is a real saving, as long as you accept the trade-off from Step 1.

## Debugging: what you see, and what it means

| What you see | Usual cause | Where to look |
| --- | --- | --- |
| Task stops with `CannotPullContainerError` | No route to ECR (no NAT, no endpoints) or the execution role can't pull | Private route table; execution role |
| Task stops with `ResourceInitializationError` reading secrets | The execution role can't read the secret, or no route to Secrets Manager | Execution role policy; NAT or endpoint |
| Task stays in `PROVISIONING` on EC2 | No instance has room: CPU, memory or a free network card | `describe-services` events; turn on ENI trunking; capacity provider |
| Targets flip between healthy and unhealthy | Health check path wrong, app slow to start, or `app-sg` doesn't allow the ALB | Target group health reason; grace period |
| ALB returns 502 | The task closed the connection or crashed | App logs; keep-alive timeout longer than the ALB's 60 s |
| ALB returns 503 | No healthy targets at all | Target group; service events |
| App gets `AccessDenied` from S3 | The task role is missing a permission | Task role, not execution role |
| Calls to an outside API time out | No NAT gateway, or the private route table doesn't point at it | Route table `0.0.0.0/0` target |
| Deploy stuck `IN_PROGRESS` for an hour | New tasks keep failing and there is no circuit breaker | Stopped tasks' `stoppedReason`; enable the breaker |
| Migration task exits `137` | Killed for using more memory than the task has (128 + 9, `SIGKILL`) | Raise memory in the override |

```bash
# The last 5 things the service did, newest first.
aws ecs describe-services --cluster shop --services orders-api --query 'services[0].events[:5].message'
```

## How to choose

| Question | Choose | Because |
| --- | --- | --- |
| Small team, normal web API? | Fargate | No servers, no Auto Scaling group, pay per task |
| Need GPUs or more than 16 vCPU per task? | EC2 with a capacity provider | Fargate can't |
| Many small tasks, steady load, reserved pricing? | EC2 with ENI trunking | Packing tasks tightly beats Fargate's per-task price |
| Work that can be interrupted? | `FARGATE_SPOT` with a `base` on `FARGATE` | Up to 70% cheaper; the base keeps a floor |
| Database migration? | One-off task before `update-service` | Runs once; the exit code gates the deploy |
| Nightly or weekly job? | EventBridge Scheduler → `RunTask` | Billed only while it runs |
| Peek inside a running task? | ECS Exec | Read only; changes belong in a one-off task |
| One NAT or two? | Two in production, one for dev and test | Zone failure versus $32.85 a month |
| Rolling or blue/green deploy? | Rolling with the circuit breaker; blue/green when you need a test listener and instant switch back | Rolling is simpler and has no extra target group |
| ECS or EKS (Elastic Kubernetes Service)? | ECS unless the team already runs Kubernetes | Fewer moving parts; EKS buys portability and Kubernetes tools |

## ⚠️ Critical Mistakes

1. **Tasks in public subnets with public IP addresses**, "so they can pull the image". Anyone can then reach port 3000 directly, around the load balancer. Put tasks in private subnets and give them a NAT gateway or VPC endpoints.
2. **Security group rules by address.** "5432 from 10.0.0.0/16" lets anything in the VPC reach the database. Chain by group: `db-sg` allows `app-sg`.
3. **Running migrations on every task's start.** Several copies race, failures trip the circuit breaker, and the code rolls back while the schema doesn't. Run one one-off task and check its exit code.
4. **Not checking the one-off task's exit code.** `run-task` succeeding means only "accepted". Wait for `STOPPED` and read `containers[0].exitCode`.
5. **Mixing up the two roles.** Image pull and secret errors are the execution role; `AccessDenied` from your code is the task role.
6. **Expecting an Auto Scaling group on Fargate**, or scaling an EC2 Auto Scaling group on CPU. On Fargate there is none. On EC2, let the capacity provider drive it from `CapacityProviderReservation`.
7. **Forgetting the ENI limit on EC2.** With `awsvpc`, an m5.large fits 2 tasks however much CPU is free. Tasks sit in `PROVISIONING` and look like a capacity bug. Turn on ENI trunking or use bigger instances.
8. **Scale-in without managed termination protection.** The Auto Scaling group removes an instance with tasks on it, and requests fail. Turn on managed termination protection.
9. **Subnets too small.** A deploy at 200% needs twice the addresses for a few minutes. Size subnets for twice the maximum task count, plus the load balancer and database.
10. **Deploying `latest`.** You can't tell what is running, and a task restarted tomorrow may pull a different image. Tag with the commit and make tags immutable.
11. **No `SIGTERM` handling.** ECS gives 30 seconds by default, then kills. An app that ignores `SIGTERM` drops the requests it was serving on every deploy and scale-in.
12. **One NAT gateway in production by accident.** It works until that zone has a bad day, then both zones lose the internet.

## Interview Q&As

These are the questions candidates reported, first, then the follow-ups interviewers push with.

**Q: Explain container image flow in CI/CD** ([NVIDIA (the graphics chip maker), PracHub](https://prachub.com/interview-questions/explain-container-image-flow-in-ci-cd))

A: In CI (continuous integration: building and testing every change automatically), the pipeline builds the image from the Dockerfile. Each instruction makes a cached layer, so put rarely changing steps (installing dependencies) before often changing ones (copying source code), and keep the build context small with `.dockerignore`. It tags the image with the commit, `orders-api:9f3c2ab`, and pushes it to a registry, ECR on AWS, with immutable tags. Security checks run before the push: a vulnerability scan, an SBOM (software bill of materials: the list of every package inside), and a signature. To deploy, the pipeline registers a task definition revision that names that tag. When ECS starts a task, the execution role authenticates to ECR, the task pulls the image, and ECS records its digest, so you always know the exact bytes that ran. Failure modes: no route to ECR (a `CannotPullContainerError`), a moved tag, an image too big to start quickly. Say this in the interview: "the tag is the name, the digest is the truth, and the commit ties both back to the code".

**Q: Explain Kubernetes autoscaling and traffic routing** ([Mercor, PracHub](https://prachub.com/interview-questions/explain-kubernetes-autoscaling-and-traffic-routing), asked about Kubernetes; the same ideas on ECS)

A: There are two layers. Workload scaling changes the number of copies: in Kubernetes the HPA (Horizontal Pod Autoscaler); in ECS, service auto scaling with target tracking on CPU or requests per target. Node scaling changes the number of machines: in Kubernetes the Cluster Autoscaler or Karpenter; in ECS, a capacity provider growing the Auto Scaling group from `CapacityProviderReservation`. On Fargate the second layer disappears. Traffic comes in through the ALB, whose listener rule picks a target group; with `awsvpc`, each task registers its own private address, and the health check decides who gets requests. Say this in the interview: "copies scale first, machines follow, and on Fargate there are no machines to scale".

**Q: Design secure multi-tier cloud infrastructure** ([Amazon, PracHub](https://prachub.com/interview-questions/design-secure-multi-tier-cloud-infrastructure))

A: Three tiers in two or three zones. Public subnets hold only the ALB and the NAT gateways. Private subnets hold the app tasks. Isolated subnets, with no default route at all, hold the database. Security groups chain by reference: 443 from anywhere to `alb-sg`, 3000 from `alb-sg` to `app-sg`, 5432 from `app-sg` to `db-sg`. TLS ends at the ALB with an ACM certificate, and a WAF (web application firewall) on the ALB blocks common attacks. Secrets come from Secrets Manager through the execution role, never from the image. Each service has its own task role with only the permissions it needs. VPC endpoints keep AWS traffic off the internet. Logs go to CloudWatch, and VPC flow logs record who talked to whom. Say this in the interview: "nothing that holds data has a route from the internet, and every firewall rule names a group, not an address".

**Q: Explain VPCs and private/public network connectivity** ([Mercor, PracHub](https://prachub.com/interview-questions/explain-vpcs-and-private-public-network-connectivity))

A: A VPC is a private network in one region, with a CIDR range like `10.0.0.0/16`, cut into subnets that each live in one zone. A subnet is public only if its route table sends `0.0.0.0/0` to the Internet Gateway; a resource there also needs a public IP address to be reachable. A private subnet sends `0.0.0.0/0` to a NAT gateway, which lets it start connections out but never accept connections in. VPC endpoints reach AWS services without the internet at all. Say this in the interview: "public or private is a property of the route table, not of the subnet's name".

**Q: Design a distributed job scheduler for one-off and recurring jobs** ([Fluidstack, PracHub](https://prachub.com/interview-questions/design-a-distributed-job-scheduler-for-one-off-and-recurring-jobs), a full design question; how ECS gives you the parts)

A: On AWS you rarely build the scheduler loop yourself. EventBridge Scheduler stores the schedules (cron, rate or one-time, in any time zone), fires them, and retries with a dead-letter queue for ones it couldn't deliver. Its target is `ecs:RunTask`, so each run is a one-off task: its own container, its own CPU and memory, its own logs and an exit code. The parts you still design: delivery is at least once, so every job must be safe to run twice (an idempotency key, or a "last processed" mark in the database); jobs that must never overlap need a lock; and a midnight burst of thousands of jobs needs spreading (the scheduler's flexible time window) and a concurrency limit, because `RunTask` starts at most 10 tasks per call and is rate limited. Say this in the interview: "the scheduler decides when, ECS decides where, and idempotency makes 'at least once' safe".

**Q: Zero-downtime playbook for changing a live production database** ([Microsoft, PracHub](https://prachub.com/interview-questions/zero-downtime-playbook-for-changing-or-moving-a-live-production-database), asked of a product manager; the engineering side on ECS)

A: During a rolling deploy, old and new tasks share one database, so every schema change must work with both. Use expand and contract: release 1 adds the new column as nullable and the code writes both; a backfill one-off task fills old rows in batches; release 2 reads the new column; release 3 drops the old one. Each schema step runs as one one-off task before `update-service`, and the pipeline stops if its exit code isn't 0. Keep a way back for every step, and watch error rates and database locks while it runs. Say this in the interview: "the schema leads, the code follows, and nothing is removed until no running code needs it".

**Q: Walk me through deploying a containerized app on ECS from scratch.**

A: In order: a VPC with public and private subnets in two zones, an Internet Gateway, and a NAT gateway per zone. Security groups chained ALB → app → database. An ALB with an HTTPS listener and an `ip` target group with a health check. An ECR repository and an image tagged with the commit. An execution role and a task role. A task definition with `awsvpc`, CPU, memory, port, secrets and logs. Capacity: Fargate, or an Auto Scaling group behind a capacity provider. A service in the private subnets with the target group, 100/200 deploy settings and the circuit breaker. Then service auto scaling, a pipeline, and one-off tasks for migrations. Say this in the interview: "network, firewalls, front door, image, permissions, recipe, capacity, service, scaling".

**Q: On Fargate, where is the Auto Scaling group?**

A: There isn't one. Fargate has no instances for you, so there is nothing for an Auto Scaling group to manage. You scale tasks with service auto scaling, and AWS finds room. An Auto Scaling group only appears with the EC2 launch type, and then ECS should drive it through a capacity provider with managed scaling, not through its own CPU rule.

**Q: A task is stuck in PROVISIONING on EC2, but the instances have plenty of free CPU. What's wrong?**

A: Usually network cards. With `awsvpc`, each task needs its own ENI, and an m5.large has 3, one used by the instance, so it fits only 2 tasks whatever CPU is free. The service events say no instance met the requirements. Fixes: turn on ENI trunking (an m5.large then takes 10), use bigger instances, or move to Fargate. Also check that the capacity provider's managed scaling is on, so the Auto Scaling group grows.

**Q: How do you run a database migration on ECS, and how does the pipeline know it worked?**

A: As a one-off task: `run-task` with the new revision, `--count 1`, the service's subnets and security group, and a command override like `npm run migrate`. `run-task` returns when the task is accepted, so the pipeline then runs `aws ecs wait tasks-stopped` and reads `containers[0].exitCode`. 0 means go on to `update-service`; anything else stops the pipeline while the old version keeps serving. Never run migrations on each task's start: the copies race.

**Q: How would you run a job every night at 2 a.m. India time?**

A: An EventBridge Scheduler schedule with `cron(0 2 * * ? *)` and the time zone `Asia/Kolkata`, targeting `ecs:RunTask` with the app's task definition and a command override. The scheduler's role needs `ecs:RunTask` and `iam:PassRole` for the task's roles. A 10-minute run costs about $0.12 a month on Fargate, against $18.02 for a service sitting idle. Make the job safe to run twice, because a retry can repeat it.

**Q: What's the difference between the task execution role and the task role?**

A: The execution role is used by ECS *before* your code runs: to pull the image, read the secrets in the task definition and send logs. The task role is used *by your code* while it runs, for S3, SQS or DynamoDB. A pull or secret error points at the first; `AccessDenied` from the app points at the second.

**Q: How does a deploy happen with no downtime, and what if the new version is broken?**

A: With minimum healthy 100% and maximum 200%, ECS starts the new tasks beside the old ones, waits until the ALB's health check marks them healthy, then drains and stops the old ones. The deregistration delay lets requests in flight finish, and `SIGTERM` with a 30-second `stopTimeout` lets the app finish its work. If the new tasks keep failing, the circuit breaker marks the deploy failed after half the desired count (at least 3) and rolls back to the last revision that worked.

**Q: What breaks at 10 times the load?**

A: In order: subnet addresses (each task and each deploy-time task takes one), NAT gateway bandwidth and cost, the database's connection count (10 times the tasks is 10 times the connection pools, so add RDS Proxy), `RunTask` and other API rate limits if you start many one-off tasks at once, and on EC2 the network-card limit per instance. Plan subnets for twice the maximum task count, and set the service's maximum to what the database can take.

## Related topics

- [ECS on Fargate](/?topic=aws-ecs-fargate&read): task sizes, a sale day minute by minute, the circuit breaker
- [VPC networking](/?topic=aws-vpc&read): CIDR, route tables, NAT gateways and endpoints in depth
- [Application Load Balancer](/?topic=aws-alb&read): listeners, rules, LCUs and the 5xx errors
- [AWS IAM](/?topic=aws-iam&read): writing the execution role and task role policies
- [Full-stack app on ECS](/?topic=aws-ecs-fullstack&read): CodePipeline and blue/green deploys
- [Docker](/?topic=docker-vs-vm&read): images, layers and Dockerfiles
- [Scaling on AWS](/?topic=scaling-aws&read): where ECS fits as an app grows

## Sources

- [Amazon ECS: Architect your solution (launch types and capacity)](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/launch_types.html)
- [Amazon ECS: Task definition parameters for Fargate](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task_definition_parameters.html)
- [Amazon ECS: Task definition differences for Fargate](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/fargate-tasks-services.html)
- [Amazon ECS: Automatically manage capacity with cluster auto scaling](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/cluster-auto-scaling.html)
- [Amazon ECS: Managed scaling behavior](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/managed-scaling-behavior.html)
- [Amazon ECS: Increasing container instance network interfaces (ENI trunking)](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/container-instance-eni.html)
- [Amazon ECS: Supported instances for ENI trunking](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/eni-trunking-supported-instance-types.html)
- [Amazon ECS: Running an application as a standalone task](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/standalone-task-create.html)
- [AWS CLI: ecs run-task](https://docs.aws.amazon.com/cli/latest/reference/ecs/run-task.html)
- [Amazon ECS: Using EventBridge Scheduler to schedule tasks](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/tasks-scheduled-eventbridge-scheduler.html)
- [AWS Fargate pricing](https://aws.amazon.com/fargate/pricing/)
- [Amazon VPC pricing (NAT gateway)](https://aws.amazon.com/vpc/pricing/)
- [Amazon EC2 m5.large on-demand price, us-east-1](https://instances.vantage.sh/aws/ec2/m5.large)

## Why This Matters

Almost every backend interview that touches AWS ends at "how would you deploy it?", and ECS is the answer most teams in India actually run. Knowing each piece separately isn't enough: interviewers ask you to build it in order, to say why the tasks are private, who scales what on Fargate and on EC2, and how a migration runs once and gates the release. With this one path, from an empty account to a live app with one-off tasks, you can answer all of that from your own build, with real numbers.
