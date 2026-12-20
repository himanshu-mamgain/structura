# AWS ECS Hands-On Lab: From a Docker Image to a Self-Healing Fargate Service

This guide is a record of a real lab. ECS (Amazon Elastic Container Service, AWS's service for running containers) and Fargate were learned by doing every step against **Floci**, a local emulator of AWS, on a Windows laptop. Every command below was really run, and every output is copied exactly as it appeared. Where the notes recorded only what the output confirmed, or what was *expected*, the guide says so, and doesn't invent the rest.

> 💡 **How to read this guide**: Each chapter has the commands in order, explained line by line, then the AWS idea behind them, then interview questions with answers. Two markers keep the emulator honest:
> - **☁️ Real AWS**: how Amazon's own service behaves.
> - **🧪 Floci only**: something that happens because this is a local emulator, which you would not see on AWS.

## Lab status at a glance

| # | Exercise | Status |
| --- | --- | --- |
| 1 | Configure the AWS CLI for Floci and start Floci | ✅ Done |
| 2 | Write a Node.js app, build and test its image | ✅ Done |
| 3 | Create an ECR repository and push the image | ✅ Done |
| 4 | Create an ECS cluster | ✅ Done |
| 5 | Look at the VPC, subnets and security group | ✅ Done |
| 6 | Register a task definition (2 revisions) | ✅ Done |
| 7 | Run a standalone Fargate task | ✅ Done |
| 8 | Create a service and reach steady state | ✅ Done |
| 9 | Stop a task and watch the service replace it | ✅ Done |
| 10 | Scale to 2 tasks, investigate the failed one | ✅ Done |
| 11 | Scale the service back to 0 | ✅ Done |
| 12 | Recreate Floci without host-port publishing | ⏳ **Pending** |
| 13 | Run 2 tasks again without host ports, inspect them | ⏳ **Pending** |
| 14 | Hands-on ALB, target group and health checks | ⏳ **Pending** (concepts covered in Chapter 11) |

The whole lab, as one picture:

```mermaid
flowchart LR
  subgraph laptop["Windows laptop, Git Bash"]
    CLI["AWS CLI<br/>AWS_ENDPOINT_URL = Floci"]
    D["Docker Desktop"]
  end
  subgraph floci["Floci container, port 4566"]
    ECRAPI["ECR API"]
    ECSAPI["ECS API"]
    EC2API["EC2 API: VPC, subnets, security groups"]
  end
  REG["Floci registry<br/>localhost.floci.io:5100"]
  CLI -->|"aws ecr / ecs / ec2"| floci
  D -->|"docker push"| REG
  ECSAPI -->|"starts task containers through the Docker socket"| D
  D -->|"pulls ecs-learning:v1"| REG
```

## Chapter 1: The lab environment

### 1.1 What this lab sets out to learn

The goal was to understand, by doing:

- Docker images and containers
- Amazon ECR (Elastic Container Registry)
- ECS clusters
- ECS task definitions
- ECS tasks
- AWS Fargate
- ECS services
- Desired task count
- Automatic task replacement
- Horizontal scaling
- Networking with `awsvpc`
- Application Load Balancer (ALB)
- Deployment concepts

### 1.2 The machine

| Component | Configuration |
| --- | --- |
| Operating system | Windows |
| Terminal | Git Bash (MINGW64) |
| Docker | Docker Desktop |
| Docker version | 29.10.2 |
| Floci CLI | 1.1.3 |
| Floci server | 2.7.0 |
| Floci endpoint | http://localhost.floci.io:4566 |
| AWS region | us-east-1 |
| Mock AWS account | 000000000000 |

All commands in this guide use Git Bash.

**What Floci is.** An AWS emulator is a program that answers the same API (application programming interface) calls AWS does, on your own machine. The AWS CLI (command-line interface) sends its requests to Floci instead of to Amazon, so you can practise for free, offline, with nothing to tidy up afterwards. Floci runs ECS tasks as ordinary Docker containers on your laptop. That is the source of every **🧪 Floci only** difference in this guide.

### 1.3 Point the AWS CLI at Floci

File: `~/.bashrc`

```bash
export AWS_ENDPOINT_URL="http://localhost.floci.io:4566"
export AWS_ACCESS_KEY_ID="test"
export AWS_SECRET_ACCESS_KEY="test"
export AWS_DEFAULT_REGION="us-east-1"
```

Line by line:

- `AWS_ENDPOINT_URL`: every AWS CLI command now sends its requests to Floci on port 4566, not to amazonaws.com. Without it, the CLI would talk to real AWS.
- `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`: the CLI refuses to run without credentials. `test`/`test` are dummy values the emulator accepts.
- `AWS_DEFAULT_REGION`: the region requests are made in. ARNs (Amazon Resource Names, the full IDs of AWS things) below all contain `us-east-1` because of this.

Reload:

```bash
source ~/.bashrc
```

`source` runs the file in the current shell, so the four variables apply now without opening a new terminal.

These credentials are local emulator credentials, not real AWS credentials.

> ⚠️ **☁️ Real AWS**: never put real access keys in `~/.bashrc`. Use `aws configure sso` or a named profile, and remove `AWS_ENDPOINT_URL` before running commands meant for real AWS, or they will silently go to Floci.

### 1.4 Start Floci

Initial Docker command:

```bash
MSYS_NO_PATHCONV=1 docker run -d \
  --name floci \
  -p 4566:4566 \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v "$HOME/floci-data:/app/data" \
  -e FLOCI_STORAGE_MODE=persistent \
  -e FLOCI_STORAGE_PERSISTENT_PATH=/app/data \
  -e FLOCI_SERVICES_ECS_PUBLISH_AWSVPC_PORTS_TO_HOST=true \
  floci/floci:latest
```

Line by line:

- `MSYS_NO_PATHCONV=1`: Git Bash normally rewrites anything that looks like a Unix path (`/var/run/...`) into a Windows path (`C:/Program Files/Git/var/run/...`). This switches that off for this one command, so Docker receives the paths exactly as written.
- `docker run -d`: start a container in the background (detached).
- `--name floci`: give it a fixed name, so later commands can say `floci` instead of an ID.
- `-p 4566:4566`: publish the container's port 4566 on the laptop's port 4566. This is the endpoint the AWS CLI calls.
- `-v /var/run/docker.sock:/var/run/docker.sock`: share Docker's control socket with Floci. This is how Floci starts the containers for your ECS tasks: it asks your Docker to run them.
- `-v "$HOME/floci-data:/app/data"`: keep Floci's state in a folder on the laptop.
- `-e FLOCI_STORAGE_MODE=persistent` and `-e FLOCI_STORAGE_PERSISTENT_PATH=/app/data`: save the emulated AWS resources (repositories, clusters, task definitions) to that folder, so they survive a restart of the Floci container.
- `-e FLOCI_SERVICES_ECS_PUBLISH_AWSVPC_PORTS_TO_HOST=true`: **🧪 Floci only.** Publish each ECS task's container port on the laptop, so you can `curl localhost:3000`. This setting causes the port conflict in Chapter 10.
- `floci/floci:latest`: the image to run.

Important:

`MSYS_NO_PATHCONV=1` prevents Git Bash from converting Linux-style Docker mount paths into Windows paths.

### 1.5 Check that Floci is healthy

```bash
floci doctor
```

Output:

```text
✓ docker.installed Docker 29.10.2 detected
✓ docker.daemon Daemon reachable
✓ docker.socket Windows named pipe
✓ docker.version
✓ port.available Port 4566 in use by container 'floci' (expected)
✓ image.present
✓ image.version compatible
✓ container.running
✓ endpoint.reachable http://localhost:4566 reachable (server v2.7.0)
✓ aws.cli.endpoint AWS_ENDPOINT_URL=http://localhost.floci.io:4566
✓ aws.cli.s3.pathstyle
All checks passed.
```

What each check tells you:

| Check | Meaning |
| --- | --- |
| `docker.installed`, `docker.daemon`, `docker.version` | Docker is installed, running and new enough |
| `docker.socket Windows named pipe` | On Windows, Docker's socket is a named pipe; Floci can reach it |
| `port.available` | Port 4566 is taken, by Floci itself, which is what you want |
| `image.present`, `image.version` | The Floci image is downloaded and compatible with this CLI |
| `container.running` | The `floci` container is up |
| `endpoint.reachable` | The API answers, and reports server version 2.7.0 |
| `aws.cli.endpoint` | Your shell's `AWS_ENDPOINT_URL` points at Floci |
| `aws.cli.s3.pathstyle` | S3 requests will use path-style addresses, which local endpoints need |

### 1.6 Where Floci keeps its data

```text
Host directory:
~/floci-data

Container directory:
/app/data
```

Floci uses this directory to persist emulator state across container restarts. That is why, in Chapter 12, Floci can be deleted and recreated with different settings without losing the cluster, the service or the task definitions.

### Interview questions: environment

**Q: Why practise ECS on an emulator first, and what can't an emulator teach you?**

A: It is free, fast and safe: you can break things and start again in seconds, with no bill and nothing left running. It teaches the API, the resources and the order of steps. It cannot teach real networking (ENIs, routing, NAT), real IAM (Identity and Access Management) permission errors, real capacity and timing, or pricing. So always note which behaviour is the emulator's, as this guide does, and confirm the important lessons on a real account.

**Q: How does the AWS CLI decide where to send a request?**

A: It builds the endpoint from the service and region (`ecs.us-east-1.amazonaws.com`), unless an endpoint URL is set, through `--endpoint-url`, the `AWS_ENDPOINT_URL` variable, or the profile's config. Credentials come from a chain: environment variables first, then the shared credentials and config files, SSO (single sign-on), and finally an instance or task role.

## Chapter 2: The application and its image

### 2.1 The app: server.js

Project directory:

```text
E:\AWS Learning\ECS
```

```javascript
const http = require("http");

const server = http.createServer((req, res) => {
  res.writeHead(200, {
    "Content-Type": "application/json"
  });

  res.end(JSON.stringify({
    message: "Hello from ECS!",
    status: "running"
  }));
});

server.listen(3000, "0.0.0.0", () => {
  console.log("Server running on port 3000");
});
```

Line by line:

- `require("http")`: Node.js's built-in HTTP module; no `npm install` needed, so the image needs only `server.js`.
- `http.createServer((req, res) => …)`: creates an HTTP server. The function runs for every request, whatever its path or method.
- `res.writeHead(200, { "Content-Type": "application/json" })`: sets the HTTP response status and content type.
- `res.end(JSON.stringify({...}))`: sends the JSON response and closes it.
- `server.listen(3000, "0.0.0.0", …)`: listens on port 3000 on all container network interfaces.
- `console.log(...)`: printed to standard output. On real ECS, that output goes to CloudWatch Logs if the task definition has a log configuration.

Using `0.0.0.0` is important because listening only on `localhost` inside a container can prevent access from outside that container. Inside a container, `localhost` is the container's own loopback, which nothing outside the container can reach.

> ⚠️ **Production gap**: this server has no `/health` route and doesn't handle `SIGTERM` (the signal ECS sends to stop a task). Both matter in Chapter 8 (exit code 137) and Chapter 11 (health checks).

### 2.2 The Dockerfile

```dockerfile
FROM node:22-alpine

WORKDIR /app

COPY server.js .

EXPOSE 3000

CMD ["node", "server.js"]
```

| Instruction | Purpose |
| --- | --- |
| FROM | Uses Node.js 22 Alpine base image |
| WORKDIR | Sets application working directory |
| COPY | Copies server.js into the image |
| EXPOSE | Documents application port |
| CMD | Starts Node.js application |

More detail:

- `node:22-alpine` is Node.js 22 on Alpine Linux, a very small Linux, so the image stays small and starts fast.
- `WORKDIR /app` creates `/app` and makes it the current directory, so `COPY ... .` lands in `/app`.
- `CMD ["node", "server.js"]` is the exec form: `node` runs as PID 1 (process ID 1, the first process in the container) and receives signals directly. As PID 1 with no signal handler, it ignores `SIGTERM`, which explains the exit code in Chapter 8.

`EXPOSE 3000` does not itself publish the port to the host. Publishing is done by `docker run -p`, and on ECS by the task definition's `portMappings`.

### 2.3 Build the image

```bash
docker build -t ecs-learning:v1 .
```

- `docker build`: build an image from the Dockerfile.
- `-t ecs-learning:v1`: name it `ecs-learning` with the tag `v1`.
- `.`: the build context, the folder whose files the Dockerfile can `COPY`.

This creates a Docker image named:

```text
ecs-learning:v1
```

(The build's own output wasn't recorded in the notes.)

### 2.4 Run it locally first

```bash
docker run -d \
  --name ecs-test \
  -p 3000:3000 \
  ecs-learning:v1
```

- `-d`: run in the background.
- `--name ecs-test`: a name to stop and remove it by later.
- `-p 3000:3000`: publish the container's port 3000 on the laptop's port 3000 (host port first, container port second).

Test:

```bash
curl http://localhost:3000
```

Expected response:

```json
{"message":"Hello from ECS!","status":"running"}
```

Stop and remove the test container before ECS starts publishing port 3000:

```bash
docker stop ecs-test
docker rm ecs-test
```

- `docker stop`: sends `SIGTERM`, waits 10 seconds by default, then `SIGKILL`.
- `docker rm`: deletes the stopped container, which frees its name and its claim on port 3000.

**Why this step matters.** If the image doesn't work under plain `docker run`, it won't work on ECS either. Testing locally first separates "my image is broken" from "my ECS setup is broken".

### Interview questions: images

**Q: What is the difference between an image and a container?**

A: An image is a read-only package: a filesystem in layers, plus metadata such as the command to run and the exposed port. A container is a running process started from an image, with its own writable layer on top. One image, many containers: an ECS service running 4 tasks starts 4 containers from the same image.

**Q: Why must a containerized server listen on 0.0.0.0 rather than localhost?**

A: Inside a container, `localhost` is the container's own loopback interface. Traffic from outside, whether Docker's port publishing, another task or a load balancer, arrives on the container's network interface. A server bound only to `127.0.0.1` never sees it, so you get "connection refused" although the app is running.

**Q: Does EXPOSE publish a port?**

A: No. It is documentation, and a default for some tools. `docker run -p` publishes ports on a host; on ECS, the task definition's `portMappings` declares them, and with `awsvpc` the port is open on the task's own network interface, subject to its security group.

**Q: Your container takes 30 seconds to stop and exits with code 137. Why?**

A: The app ignored `SIGTERM`. A Node.js process running as PID 1 has no default handler for it. The platform waited out its timeout (10 seconds for `docker stop`, 30 seconds by default on ECS) and sent `SIGKILL`; 137 is 128 + 9, where 9 is `SIGKILL`. The fix: handle `SIGTERM` in the app (stop accepting work, finish requests, exit), or run with an init process such as `docker run --init` or ECS's `initProcessEnabled`.

## Chapter 3: ECR, storing the image

### 3.1 How an image gets from your laptop to ECS

ECR = Elastic Container Registry.

It is a managed container image registry.

Typical production workflow:

```text
Developer
   |
   v
Build Docker image
   |
   v
Tag Docker image
   |
   v
Push image to ECR
   |
   v
ECS pulls image from ECR
```

ECR stores images. ECS runs containers from those images.

```mermaid
sequenceDiagram
  participant Dev as Developer (Git Bash)
  participant Docker as Docker Desktop
  participant ECRAPI as ECR API (Floci :4566)
  participant Reg as Registry (Floci :5100)
  participant ECS as ECS (Floci)
  Dev->>ECRAPI: aws ecr create-repository
  Dev->>ECRAPI: aws ecr get-login-password
  ECRAPI-->>Dev: temporary password
  Dev->>Docker: docker login --password-stdin localhost.floci.io:5100
  Dev->>Docker: docker tag + docker push
  Docker->>Reg: upload layers and manifest
  Reg-->>Docker: digest sha256:7aafbea6…
  ECS->>Reg: pull localhost.floci.io:5100/ecs-learning:v1
```

### 3.2 Create the repository

```bash
aws ecr create-repository \
  --repository-name ecs-learning \
  --endpoint-url "$AWS_ENDPOINT_URL"
```

- `aws ecr create-repository`: create a private repository, one per application image.
- `--repository-name ecs-learning`: its name.
- `--endpoint-url "$AWS_ENDPOINT_URL"`: send this request to Floci. (The variable already does that; passing it again is harmless and makes the command explicit.)

Repository name:

```text
ecs-learning
```

ECR repository URI returned by the emulator:

```text
000000000000.dkr.ecr.us-east-1.localhost:4566/ecs-learning
```

The URI follows real AWS's pattern, `<account>.dkr.ecr.<region>.amazonaws.com/<repository>`, with Floci's address in place of `amazonaws.com`.

### 3.3 🧪 Floci only: the registry's real address

The hostname-style URI did not resolve from the local environment when ECS attempted to pull the image.

We discovered that Floci exposes its backing registry through:

```text
localhost.floci.io:5100
```

Verify:

```bash
curl http://localhost.floci.io:5100/v2/
```

Expected:

```text
HTTP 200
```

`/v2/` is the base of the Docker Registry HTTP API (version 2). Answering 200 means "a registry lives here".

Check repository tags:

```bash
curl http://localhost.floci.io:5100/v2/ecs-learning/tags/list
```

Output:

```json
{
  "name": "ecs-learning",
  "tags": ["v1"]
}
```

> **☁️ Real AWS**: the URI `create-repository` returns is the one you push to and put in task definitions. It resolves everywhere through public DNS (the Domain Name System). The separate `:5100` address is purely how Floci works.

### 3.4 Log Docker in to the registry

```bash
aws ecr get-login-password \
  --endpoint-url "$AWS_ENDPOINT_URL" \
  | docker login \
      --username AWS \
      --password-stdin localhost.floci.io:5100
```

- `aws ecr get-login-password`: ask ECR for a temporary registry password. On real AWS it is valid for 12 hours.
- `|`: pipe that password straight into the next command, so it never appears in your shell history or on screen.
- `docker login --username AWS`: ECR's username is always the literal `AWS`.
- `--password-stdin`: read the password from the pipe.
- `localhost.floci.io:5100`: the registry to log in to; on real AWS, `<account>.dkr.ecr.<region>.amazonaws.com`.

Authentication succeeded.

### 3.5 Tag and push

Tag:

```bash
docker tag \
  ecs-learning:v1 \
  localhost.floci.io:5100/ecs-learning:v1
```

A tag is a second name for the same image. The part before the first `/` tells Docker which registry to push to, so the image must be named after the registry before `docker push` knows where it goes.

Push:

```bash
docker push localhost.floci.io:5100/ecs-learning:v1
```

Image digest:

```text
sha256:7aafbea6c387316737e1e787dbb2fe834ec830a10c3d915fc7da021a2f3f753e
```

The **digest** is a SHA-256 hash of the image's manifest. A tag like `v1` can be moved to point at another image later; a digest can't change. That's why ECS records the digest each task actually ran.

Verify:

```bash
aws ecr list-images \
  --repository-name ecs-learning \
  --endpoint-url "$AWS_ENDPOINT_URL"
```

The output confirmed:

- Image tag: `v1`
- Digest: `sha256:7aafbea6c387316737e1e787dbb2fe834ec830a10c3d915fc7da021a2f3f753e`

### Interview questions: ECR

**Q: Walk me through getting a locally built image into ECR.**

A: Create the repository once. Get a temporary password with `aws ecr get-login-password` and pipe it into `docker login --username AWS --password-stdin <registry>`. Tag the image with the full repository URI, then `docker push`. In CI/CD (continuous integration and delivery), tag with the Git commit, not `latest`, and turn on immutable tags so a tag always means the same image.

**Q: What is the difference between a tag and a digest?**

A: A tag is a movable name (`v1`, `latest`). A digest (`sha256:…`) is the hash of the image's content, so it identifies exactly one image forever. Deploy by a unique tag or digest, so a restarted task can't pick up a different image.

**Q: An ECS task fails with CannotPullContainerError. What do you check?**

A: In order: the image URI and tag exist in the repository; the task execution role allows `ecr:GetAuthorizationToken` and pulling layers; the task has a network path to ECR (a public IP in a public subnet, a NAT gateway, or VPC endpoints for ECR and S3). In this lab the cause was the emulator's hostname not resolving, the local version of "no route to the registry".

## Chapter 4: The ECS cluster

### 4.1 Create it

```bash
aws ecs create-cluster \
  --cluster-name ecs-learning-cluster
```

Cluster name:

```text
ecs-learning-cluster
```

Cluster ARN:

```text
arn:aws:ecs:us-east-1:000000000000:cluster/ecs-learning-cluster
```

Status:

```text
ACTIVE
```

Reading the ARN: `arn:aws` (partition) · `ecs` (service) · `us-east-1` (region) · `000000000000` (account) · `cluster/ecs-learning-cluster` (resource type and name).

Verify:

```bash
aws ecs describe-clusters \
  --clusters ecs-learning-cluster
```

`describe-clusters` takes a list (note the plural `--clusters`), and returns each cluster's status and counts of running and pending tasks and active services.

### 4.2 What a cluster is, and isn't

An ECS cluster is a logical grouping of ECS tasks and services.

It is not the same as an EC2 server.

With Fargate, AWS manages the underlying compute infrastructure.

On Fargate, a cluster is little more than a name and a boundary for permissions and settings: there is nothing in it to patch or scale. With the EC2 launch type, the cluster also contains the EC2 (Elastic Compute Cloud) instances that tasks run on, usually kept by an Auto Scaling group.

```mermaid
flowchart TB
  subgraph cluster["Cluster: ecs-learning-cluster"]
    subgraph svc["Service: ecs-learning-service (desired count 1)"]
      T1["Task a8d24972…<br/>container: ecs-learning-container :3000"]
    end
    T0["Standalone task 0ebd21c3…<br/>(started with run-task)"]
  end
  TD["Task definition ecs-learning-task:2<br/>(a recipe, outside the cluster)"]
  TD -. "the service starts tasks from" .-> svc
  TD -. "run-task starts one task from" .-> T0
  CAP["Capacity: Fargate<br/>(no servers for you to see)"]
  cluster --- CAP
```

### Interview questions: clusters

**Q: Is an ECS cluster a server?**

A: No. It is a logical grouping of tasks and services. On Fargate there are no servers you manage; on EC2 the cluster holds container instances, and a capacity provider tied to an Auto Scaling group adds and removes them.

**Q: When would you use more than one cluster?**

A: To separate environments (dev, staging, production) or teams, for clearer permissions and billing, and so one environment's capacity or mistakes can't affect another. Many teams use one cluster per environment, with many services in each.

## Chapter 5: Networking: VPC, subnets, security groups and awsvpc

### 5.1 What Floci provided

VPC ID:

```text
vpc-fb39587624bc3ffaa
```

CIDR:

```text
172.31.0.0/16
```

Subnet details:

| Subnet ID | CIDR | Availability Zone |
| --- | --- | --- |
| subnet-07638770525336acb | 172.31.0.0/20 | us-east-1a |
| subnet-b12278dba5933d08b | 172.31.16.0/20 | us-east-1b |
| subnet-247a7269ece63bb99 | 172.31.32.0/20 | us-east-1c |

Security group:

```text
sg-61ea97da557c3e318
```

This copies the layout of the **default VPC** that every real AWS account has in each region: `172.31.0.0/16`, cut into one `/20` subnet per Availability Zone (AZ: one or more data centres in a region, with their own power and network).

The sums:

- `172.31.0.0/16` holds 2^(32−16) = 65,536 addresses.
- Each `/20` holds 2^(32−20) = 4,096 addresses. AWS reserves 5 in every subnet, so 4,091 are usable.
- The three subnets follow each other: 172.31.0.0, 172.31.16.0 and 172.31.32.0, because 4,096 addresses is exactly 16 blocks of 256.

### 5.2 The words

**What is a VPC?** A Virtual Private Cloud is an isolated virtual network in AWS.

**What is a subnet?** A subnet is a smaller network range inside a VPC. Each subnet lives in exactly one Availability Zone. Whether it is public or private depends only on its route table: public if `0.0.0.0/0` goes to an Internet Gateway.

**What is a security group?** A security group is a virtual firewall that controls inbound and outbound traffic for supported AWS resources. It is attached to a network interface, is stateful (replies are always allowed), and can name another security group as a source.

**What is awsvpc networking?** In ECS `awsvpc` mode, each task receives its own network interface and private IP address. This is the standard networking mode for Fargate. The network interface is an ENI (elastic network interface): a virtual network card with its own private address and its own security groups.

```mermaid
flowchart TB
  subgraph vpc["VPC vpc-fb39587624bc3ffaa · 172.31.0.0/16"]
    subgraph a["subnet-0763… · 172.31.0.0/20 · us-east-1a"]
      ENI1["ENI 172.31.0.14<br/>Task a8d24972… :3000"]
    end
    subgraph b["subnet-b122… · 172.31.16.0/20 · us-east-1b"]
      none1["(unused in this lab)"]
    end
    subgraph c["subnet-247a… · 172.31.32.0/20 · us-east-1c"]
      none2["(unused in this lab)"]
    end
  end
  SG["sg-61ea97da557c3e318<br/>attached to each task's ENI"] -.-> ENI1
```

### 5.3 ☁️ Real AWS vs 🧪 Floci

| | ☁️ Real AWS | 🧪 Floci |
| --- | --- | --- |
| A task's IP address | A real ENI in your subnet, reachable inside the VPC | An address Floci assigns and reports; the container really runs on your laptop's Docker network |
| Security group rules | Enforced on every packet | Recorded, but your laptop's networking decides what connects |
| `assignPublicIp=ENABLED` | Gives the task a public IP, if the subnet routes to an Internet Gateway | Has no real effect on your laptop |

### Interview questions: networking

**Q: What does awsvpc mode give each task, and why does it matter?**

A: Its own ENI, with its own private IP address and security groups, exactly like an EC2 instance. That means two tasks can both listen on port 3000 (different addresses), security rules can be written per service, and a load balancer target group can register task IPs directly (`target type: ip`). The cost, on the EC2 launch type, is that each instance has a limited number of network interfaces, which caps tasks per instance unless ENI trunking is on.

**Q: A Fargate task in a subnet with no NAT gateway and assignPublicIp=DISABLED can't start. Why?**

A: It can't reach ECR to pull the image (or Secrets Manager, or CloudWatch Logs). Give it a route out: put it in a private subnet whose route goes to a NAT gateway, add VPC endpoints for ECR (API and Docker), S3 and Logs, or, for experiments only, a public subnet with `assignPublicIp=ENABLED`.

**Q: Security group or network ACL?**

A: Security groups are stateful, attach to network interfaces, only allow (no deny rules), and can reference other security groups. Network ACLs (access control lists) are stateless, attach to subnets, and have ordered allow and deny rules. Most filtering is done with security groups; network ACLs are a coarse extra layer.

## Chapter 6: Task definitions and revisions

### 6.1 The task definition

File `task-definition.json`:

```json
{
  "family": "ecs-learning-task",
  "networkMode": "awsvpc",
  "requiresCompatibilities": [
    "FARGATE"
  ],
  "cpu": "256",
  "memory": "512",
  "containerDefinitions": [
    {
      "name": "ecs-learning-container",
      "image": "localhost.floci.io:5100/ecs-learning:v1",
      "essential": true,
      "portMappings": [
        {
          "containerPort": 3000,
          "protocol": "tcp"
        }
      ]
    }
  ]
}
```

| Property | Meaning |
| --- | --- |
| family | Logical task-definition family |
| networkMode | Network mode used by task |
| requiresCompatibilities | Fargate compatibility |
| cpu | CPU allocation |
| memory | Memory allocation |
| containerDefinitions | Container configuration |
| name | Container name |
| image | Image to run |
| essential | Whether container is essential |
| portMappings | Container port configuration |

CPU:

```text
256 CPU units = 0.25 vCPU
```

Memory:

```text
512 MB
```

More detail on the values:

- `"cpu": "256"`: 1,024 CPU units are 1 vCPU (virtual CPU), so 256 ÷ 1,024 = 0.25 vCPU.
- `"memory": "512"`: in MiB (mebibytes). Fargate only sells certain pairs: with 0.25 vCPU, memory can be 512 MiB, 1 GB or 2 GB.
- `"essential": true`: if this container stops, the whole task stops. With one container, it must be essential.
- `"portMappings"`: with `awsvpc`, only `containerPort` matters; the host port is the same number, on the task's own ENI.
- `"image"`: the Floci registry address from Chapter 3. On real AWS this would be the ECR URI.

> **☁️ Real AWS: what's missing before production.** An `executionRoleArn` (to pull from a private ECR and send logs), a `logConfiguration` with the `awslogs` driver (otherwise `console.log` output goes nowhere you can read), a `healthCheck`, and usually a `taskRoleArn` for the app's own AWS calls. Floci runs the task without them.

### 6.2 Register it, and the two revisions

```bash
aws ecs register-task-definition \
  --cli-input-json file://task-definition.json
```

- `--cli-input-json file://…`: read every parameter from the JSON file instead of typing dozens of flags.

Each registration of the same `family` creates the next **revision**. Revisions can't be edited, only replaced by a newer one, so you can always go back to exactly what ran before.

Two revisions were created during the exercise.

**Revision 1** used the hostname-style ECR image URI:

```text
000000000000.dkr.ecr.us-east-1.localhost:4566/ecs-learning:v1
```

It registered successfully, but later task startup failed because the image hostname could not resolve.

**Revision 2** used:

```text
localhost.floci.io:5100/ecs-learning:v1
```

Revision 2 registered successfully.

Task definition:

```text
ecs-learning-task:2
```

This is the revision used for subsequent exercises.

The lesson: **registering checks the shape of the recipe, not whether the image exists.** A bad image address only fails later, when a task tries to start.

A task definition is a blueprint. It describes how ECS should run your application. It is not itself a running container.

### Interview questions: task definitions

**Q: What is a task definition, and what is a revision?**

A: The task definition is the blueprint: image, CPU, memory, ports, environment variables, secrets, volumes, logging, roles, health check and network mode. Every registration creates a new immutable revision (`family:number`). Services and `run-task` point at a specific revision; deploying means pointing the service at a newer one, and rolling back means pointing it at an older one.

**Q: What is the difference between the task execution role and the task role?**

A: The execution role is used by ECS itself before your code runs: pull the image, fetch secrets, send logs. The task role is used by your application code while it runs, to call S3, SQS (Simple Queue Service), DynamoDB and so on. Pull and secret errors are the execution role's; `AccessDenied` from your app is the task role's.

**Q: Your task definition registered fine but tasks fail to start. Why might that be?**

A: Registration only validates the document. Image existence, pull permissions, network routes, secret access and CPU/memory capacity are only checked when a task starts, as revision 1 showed here. Look at the stopped task's `stoppedReason` and the container's `reason`.

## Chapter 7: Running a standalone task

### 7.1 run-task

```bash
aws ecs run-task \
  --cluster ecs-learning-cluster \
  --task-definition ecs-learning-task:2 \
  --launch-type FARGATE \
  --network-configuration "awsvpcConfiguration={subnets=[subnet-07638770525336acb],securityGroups=[sg-61ea97da557c3e318],assignPublicIp=ENABLED}"
```

- `--cluster ecs-learning-cluster`: which cluster to run in.
- `--task-definition ecs-learning-task:2`: the exact revision. Leaving off `:2` uses the latest active revision.
- `--launch-type FARGATE`: where the task gets its CPU and memory: AWS-managed Fargate capacity, rather than your own EC2 instances.
- `--network-configuration "awsvpcConfiguration={…}"`: required with `awsvpc`, because a standalone task inherits no network settings from anywhere:
  - `subnets=[subnet-07638770525336acb]`: put the task's ENI in us-east-1a.
  - `securityGroups=[sg-61ea97da557c3e318]`: the firewall for the task's ENI.
  - `assignPublicIp=ENABLED`: give the ENI a public IP (on real AWS; see Chapter 5).

The first successful task ID:

```text
fa630e5a14824c4bb33d9b51274e9196
```

It started successfully with private IP:

```text
172.31.0.11
```

After configuring Floci host-port publishing, another task was created:

```text
0ebd21c335f342c7890be1904d9d0f34
```

Its initial state was:

```text
PROVISIONING
```

Eventually, its Docker container appeared.

### 7.2 The task lifecycle

`PROVISIONING` is the first stop of every task. The full path on real AWS:

```mermaid
stateDiagram-v2
  [*] --> PROVISIONING: run-task or a service
  PROVISIONING --> PENDING: capacity found, ENI attached
  PENDING --> ACTIVATING: image pulled, containers starting
  ACTIVATING --> RUNNING: registered with load balancer (if any)
  RUNNING --> DEACTIVATING: stop-task, scale-in or deploy
  DEACTIVATING --> STOPPING: deregistered from load balancer
  STOPPING --> DEPROVISIONING: SIGTERM, then SIGKILL after stopTimeout
  DEPROVISIONING --> STOPPED: ENI detached
  PENDING --> STOPPED: failed to start (e.g. image pull error)
  STOPPED --> [*]
```

### 7.3 🧪 Floci only: the task is a Docker container on your laptop

```bash
docker ps
```

Successful output included:

```text
CONTAINER ID   IMAGE          STATUS        PORTS
b7f742c19bbc   7aafbea6c387   Up 40 sec     127.0.0.1:3000->3000/tcp
```

Container name:

```text
floci-aws-ecs-0ebd21c335f342c7890be1904d9d0f34-ecs-learning-container
```

Reading it:

- `IMAGE 7aafbea6c387`: the first 12 characters of the image ID. It matches the start of the pushed digest (`sha256:7aafbea6c387…`), so the task is running the image you pushed.
- `PORTS 127.0.0.1:3000->3000/tcp`: Floci's host-port publishing at work, on the laptop's loopback only.
- The name is `floci-aws-ecs-<task id>-<container name>`: one Docker container per ECS container per task.

Test:

```bash
curl http://localhost:3000
```

Expected:

```json
{"message":"Hello from ECS!","status":"running"}
```

> **☁️ Real AWS**: you never see a Fargate task's container; there is no `docker ps`. You reach it through its ENI's IP address from inside the VPC, its public IP if it has one and the security group allows it, or, normally, through a load balancer.

### 7.4 Task networking concept

A task is an instance of a task definition.

A task can contain one or more containers. Containers in the same `awsvpc` task share one ENI, so they reach each other on `localhost`: the classic pattern for sidecars such as a log router or a proxy.

### Interview questions: tasks

**Q: When do you use run-task instead of a service?**

A: For work that should run once and stop: database migrations, scripts, batch jobs, and scheduled jobs started by EventBridge Scheduler. Nothing restarts a standalone task when it stops. A long-running app, like this HTTP server, belongs in a service.

**Q: A task is stuck in PROVISIONING. What could be wrong?**

A: ECS can't find capacity or attach its network interface yet. On Fargate: subnet IP addresses are exhausted, or there is a Fargate capacity or quota limit. On EC2: no instance has enough CPU, memory or a free ENI. Check the service events and `describe-tasks`, and the subnet's free addresses.

**Q: Can two containers in one task talk to each other?**

A: Yes. With `awsvpc` they share the task's network interface, so they connect over `localhost:<port>`, and they start, stop and scale together. That's why a task, not a container, is ECS's unit of scheduling.

## Chapter 8: Services and desired state

### 8.1 Task vs service

**An ECS task** represents a running instance of your application.

**An ECS service** maintains a desired number of running tasks.

Example:

```text
Desired count = 2

Task 1 = Running
Task 2 = Running
```

If a task stops, the service scheduler attempts to launch a replacement.

This is called maintaining the desired state.

### 8.2 Stop the standalone task first

Before creating the service, we stopped the standalone task:

```bash
aws ecs stop-task \
  --cluster ecs-learning-cluster \
  --task 0ebd21c335f342c7890be1904d9d0f34 \
  --reason "Replacing standalone task with ECS service"
```

- `--task`: the task ID (the full ARN also works).
- `--reason`: free text, saved on the task as its `stoppedReason`. Future you will thank you.

Output confirmed:

```text
lastStatus: STOPPED
desiredStatus: STOPPED
stopCode: UserInitiated
```

The container exited with code 137.

The task was manually stopped.

Why it was stopped: with Floci publishing ports, the standalone task held `127.0.0.1:3000`. A service task would have needed the same port (the same conflict Chapter 10 shows).

**Why exit code 137?** 137 = 128 + 9, and signal 9 is `SIGKILL`. ECS first sends `SIGTERM`, waits `stopTimeout` (30 seconds by default on real ECS), then sends `SIGKILL`. `server.js` has no `SIGTERM` handler, and `node` runs as PID 1, which ignores `SIGTERM` without one, so the process was killed rather than exiting by itself. On real AWS this means every deploy and scale-in waits 30 seconds per task and cuts off requests in flight. Add a handler:

```javascript
process.on("SIGTERM", () => {
  server.close(() => process.exit(0)); // finish open requests, then exit 0
});
```

(This handler is a recommendation, not part of the lab's `server.js`.)

### 8.3 Create the service

```bash
aws ecs create-service \
  --cluster ecs-learning-cluster \
  --service-name ecs-learning-service \
  --task-definition ecs-learning-task:2 \
  --desired-count 1 \
  --launch-type FARGATE \
  --network-configuration "awsvpcConfiguration={subnets=[subnet-07638770525336acb],securityGroups=[sg-61ea97da557c3e318],assignPublicIp=ENABLED}"
```

- `--service-name`: unique in the cluster.
- `--task-definition ecs-learning-task:2`: the revision the service runs. Changing it later with `update-service` is a deployment.
- `--desired-count 1`: how many tasks to keep running.
- `--launch-type` and `--network-configuration`: the same as `run-task`, but stored on the service, so every task it starts, including replacements, gets them.

Output initially showed:

```text
serviceName: ecs-learning-service
status: ACTIVE
desiredCount: 1
runningCount: 0
pendingCount: 0
rolloutState: IN_PROGRESS
```

This was normal during initial provisioning.

`ACTIVE` means the service resource exists and is active. It does not automatically mean that the application is already running. That is what `runningCount` and `rolloutState` tell you.

| Field | Meaning |
| --- | --- |
| `status` | The service resource: `ACTIVE`, `DRAINING` (being deleted) or `INACTIVE` |
| `desiredCount` | How many tasks you asked for |
| `runningCount` | Tasks in `RUNNING` now |
| `pendingCount` | Tasks on their way (`PROVISIONING`, `PENDING`, `ACTIVATING`) |
| `rolloutState` | The current deployment: `IN_PROGRESS`, `COMPLETED` or `FAILED` |

### 8.4 Wait for steady state

```bash
aws ecs describe-services \
  --cluster ecs-learning-cluster \
  --services ecs-learning-service
```

Eventually, the output showed:

```text
desiredCount: 1
runningCount: 1
pendingCount: 0
failedTasks: 0
rolloutState: COMPLETED
```

Service event:

```text
(service ecs-learning-service) has reached a steady state.
```

**Steady state** means the service has reached its desired task count and has completed the current deployment. In scripts, wait for it rather than polling by hand: `aws ecs wait services-stable --cluster … --services …`.

### 8.5 How the service keeps its promise

```mermaid
sequenceDiagram
  participant You as You (AWS CLI)
  participant Svc as ECS service scheduler
  participant Cap as Fargate capacity
  participant Task as Task
  You->>Svc: create-service desired count 1
  Svc->>Svc: compare: desired 1, running 0
  Svc->>Cap: start 1 task from ecs-learning-task:2
  Cap->>Task: PROVISIONING → PENDING → RUNNING
  Task-->>Svc: RUNNING
  Svc->>Svc: desired 1 = running 1
  Svc-->>You: event: has reached a steady state
```

### Interview questions: services

**Q: What is the difference between an ECS task and an ECS service?**

A: A task is one running copy of a task definition; once it stops, it's gone. A service is a long-lived controller that keeps a desired count of tasks running. It replaces tasks that stop, rolls out new task definition revisions, registers tasks with a load balancer, and works with auto scaling.

**Q: The service says ACTIVE but your app isn't reachable. What do you check?**

A: `ACTIVE` is the service resource, not the app. Check `runningCount` against `desiredCount`, `rolloutState`, the service events, and the stopped tasks' `stoppedReason`. Then check the network path: security group, subnet routes, load balancer health checks.

**Q: What does "steady state" mean, and how would a pipeline wait for it?**

A: Running equals desired, and the current deployment has completed. A pipeline runs `aws ecs wait services-stable` after `update-service`; that command fails after about 10 minutes, which turns a stuck deploy into a failed pipeline.

**Q: Why might a stopped task exit with 137 even though you stopped it cleanly?**

A: Because "cleanly" from ECS's side means `SIGTERM`, then `SIGKILL` after the timeout. If the app ignores `SIGTERM`, it is killed: 128 + 9 = 137. Handle `SIGTERM`, or enable an init process.

## Chapter 9: Automatic task recovery

### 9.1 Find the service's task

```bash
aws ecs list-tasks \
  --cluster ecs-learning-cluster \
  --service-name ecs-learning-service
```

`--service-name` filters the list to tasks this service started. By default, `list-tasks` shows only tasks that should be running.

Output:

```json
{
  "taskArns": [
    "arn:aws:ecs:us-east-1:000000000000:task/ecs-learning-cluster/d86f67d36210484ba45965fac387cc61"
  ]
}
```

Task ID:

```text
d86f67d36210484ba45965fac387cc61
```

### 9.2 Kill it on purpose

```bash
aws ecs stop-task \
  --cluster ecs-learning-cluster \
  --task d86f67d36210484ba45965fac387cc61 \
  --reason "Testing ECS service automatic recovery"
```

Output confirmed:

```text
lastStatus: STOPPED
desiredStatus: STOPPED
stopCode: UserInitiated
```

### 9.3 Look again

```bash
aws ecs list-tasks \
  --cluster ecs-learning-cluster \
  --service-name ecs-learning-service
```

Output:

```json
{
  "taskArns": [
    "arn:aws:ecs:us-east-1:000000000000:task/ecs-learning-cluster/a8d2497298a34cd3918c9247e43d56b7"
  ]
}
```

New task:

```text
a8d2497298a34cd3918c9247e43d56b7
```

This demonstrated automatic task replacement.

### 9.4 What happened

1. The service expected one running task.
2. We stopped the current task.
3. ECS detected that the service had fewer running tasks than desired.
4. ECS attempted to launch another task.
5. The new task appeared with a different task ID.

```mermaid
sequenceDiagram
  participant You
  participant Svc as Service scheduler
  participant Old as Task d86f67d3…
  participant New as Task a8d24972…
  You->>Old: stop-task (reason: Testing ECS service automatic recovery)
  Old-->>Svc: STOPPED, stopCode UserInitiated
  Svc->>Svc: desired 1, running 0
  Svc->>New: start a replacement from ecs-learning-task:2
  New-->>Svc: RUNNING (new ID, new IP address)
  Svc->>Svc: desired 1 = running 1, steady state
```

The replacement is a **new task**, with a new ID and, on real AWS, a new IP address. Nothing should depend on a task's address; that's what load balancers and service discovery are for.

ECS Service maintains the desired number of tasks. It is not the same as Docker restart policy: Docker's restart policy restarts the same container on the same machine; an ECS service replaces the task, possibly in another Availability Zone.

Also, application-level failures require appropriate health checks to be detected. A task that remains running while its application is unhealthy may need container health checks or load-balancer health checks.

### Interview questions: self-healing

**Q: How does ECS make a service self-healing?**

A: The service scheduler compares the desired count with the running count again and again. When a task stops, for any reason (crash, failed health check, host failure, `stop-task`), it starts a new task from the service's current revision, spread across the service's subnets and zones. This is a control loop: desired state versus actual state.

**Q: Is ECS task replacement the same as a Docker restart policy?**

A: No. Docker restarts the same container on the same host. ECS starts a brand-new task, with a new ID and address, wherever there's capacity, possibly another zone. That survives the loss of a whole host or zone, which a restart policy can't.

**Q: Your app hangs but the process doesn't exit. Will ECS replace it?**

A: Not by itself: the task is still `RUNNING`. You need a health check: a container `healthCheck` in the task definition, or a load balancer health check. A failed check marks the task unhealthy, and the service replaces it.

**Q: A service keeps replacing tasks in a loop. How do you debug it?**

A: Read the service events, then `describe-tasks` on stopped tasks for `stoppedReason` and each container's `exitCode` and `reason`; then the container logs. Common causes: a failing health check (wrong path, or too short a grace period), a crash at startup (missing environment variable or secret), not enough memory (exit 137 with an out-of-memory reason). Turn on the deployment circuit breaker so a bad deploy rolls back instead of looping forever.

## Chapter 10: Horizontal scaling and the port conflict

### 10.1 Horizontal vs vertical

Initially:

```text
Desired count = 1
Running count = 1
```

We wanted two running tasks.

Horizontal scaling means increasing the number of application instances.

Vertical scaling means increasing CPU or memory resources allocated to an instance. On ECS, that means registering a new task definition revision with more `cpu` and `memory`, and deploying it.

### 10.2 Scale to 2

```bash
aws ecs update-service \
  --cluster ecs-learning-cluster \
  --service ecs-learning-service \
  --desired-count 2
```

`update-service` changes a running service. Here only the desired count changes, so this is scaling, not a new deployment.

Output:

```text
desiredCount: 2
runningCount: 1
pendingCount: 0
rolloutState: IN_PROGRESS
```

The service accepted the request and attempted to create another task.

### 10.3 Look at the tasks

```bash
aws ecs list-tasks \
  --cluster ecs-learning-cluster \
  --service-name ecs-learning-service
```

Output:

```json
{
  "taskArns": [
    "arn:aws:ecs:us-east-1:000000000000:task/ecs-learning-cluster/a8d2497298a34cd3918c9247e43d56b7",
    "arn:aws:ecs:us-east-1:000000000000:task/ecs-learning-cluster/8fbf89cddd124f7caa1043dfaef1452a"
  ]
}
```

Two task records appeared.

```bash
aws ecs describe-tasks \
  --cluster ecs-learning-cluster \
  --tasks a8d2497298a34cd3918c9247e43d56b7 8fbf89cddd124f7caa1043dfaef1452a
```

Output showed:

**Task 1**

```text
Task ID: a8d2497298a34cd3918c9247e43d56b7
lastStatus: RUNNING
desiredStatus: RUNNING
private IP: 172.31.0.14
containerPort: 3000
hostPort: 3000
```

**Task 2**

```text
Task ID: 8fbf89cddd124f7caa1043dfaef1452a
lastStatus: STOPPED
stopCode: TaskFailedToStart
```

Failure:

```text
Bind for 127.0.0.1:3000 failed:
port is already allocated
```

### 10.4 🧪 Floci only: why task 2 failed

We had enabled:

```bash
-e FLOCI_SERVICES_ECS_PUBLISH_AWSVPC_PORTS_TO_HOST=true
```

This makes Floci publish ECS task ports to the local Docker host.

Both tasks attempted to bind:

```text
127.0.0.1:3000
```

Docker cannot publish two separate containers to the same host IP and port combination.

Local Floci networking:

```text
Windows host: 127.0.0.1:3000
             |
        +----+----+
        |         |
      Task 1    Task 2
      Port 3000 Port 3000
      SUCCESS   PORT CONFLICT
```

### 10.5 ☁️ Real AWS: no conflict

In actual AWS Fargate using `awsvpc`, each task gets its own network interface and private IP address.

Example:

```text
Task 1:
172.31.0.14:3000

Task 2:
172.31.0.21:3000
```

Both tasks can listen on container port 3000 because their task network interfaces are independent.

The Floci host-port publishing behaviour is a local emulator feature and should not be confused with normal AWS Fargate networking.

```mermaid
flowchart LR
  subgraph floci["🧪 Floci with host-port publishing"]
    H["Laptop 127.0.0.1:3000"]
    FA["Task 1 :3000 ✅"]
    FB["Task 2 :3000 ❌ port is already allocated"]
    H --- FA
    H -. "same host port" .- FB
  end
  subgraph aws["☁️ Real AWS Fargate, awsvpc"]
    E1["ENI 172.31.0.14 → Task 1 :3000 ✅"]
    E2["ENI 172.31.0.21 → Task 2 :3000 ✅"]
  end
```

**Where the same conflict does happen on real AWS:** the EC2 launch type with `bridge` or `host` network mode and a fixed `hostPort`. Two tasks on one instance can't both take host port 3000, so ECS places them on different instances, or leaves one waiting. The fix there is dynamic host ports (`hostPort: 0`) behind a load balancer, or `awsvpc`.

`stopCode: TaskFailedToStart` is ECS's own category for "the task never reached `RUNNING`", as opposed to `EssentialContainerExited` (it ran, then the app exited) or `UserInitiated` (you stopped it).

### Interview questions: scaling

**Q: Horizontal vs vertical scaling on ECS?**

A: Horizontal: more tasks (`desired-count`, or service auto scaling with target tracking on CPU or requests per target). Vertical: a new task definition revision with more CPU and memory, deployed with `update-service`. Prefer horizontal for stateless web services: it adds capacity without a restart, and gives redundancy across zones.

**Q: Two tasks of the same service both listen on port 3000. Is that a problem?**

A: On Fargate with `awsvpc`, no: each task has its own ENI and IP address. On the EC2 launch type with `bridge` mode and a fixed host port, yes: only one such task fits per instance. Use dynamic host ports with an ALB, or `awsvpc`.

**Q: describe-tasks shows stopCode TaskFailedToStart. What next?**

A: Read the task's `stoppedReason` and each container's `reason`: they hold the real error, here "port is already allocated". Typical causes on real AWS: image pull failures, secrets that can't be read, no ENI or subnet address available, or a bad configuration that stops the container from being created.

**Q: How would you scale this service automatically?**

A: Register it as a scalable target with Application Auto Scaling (minimum and maximum task counts), then add a target-tracking policy, for example average CPU at 50% or a target number of ALB requests per task. On Fargate that's all; on EC2, a capacity provider then grows the instances to fit.

## Chapter 11: Load balancing with an ALB

> ⏳ **Pending (hands-on).** This chapter is concepts only: no load balancer was created in the lab yet. The planned exercises are listed in Chapter 12.

### 11.1 Why a load balancer?

Scaling an ECS Service to two tasks does not automatically mean HTTP traffic is distributed between them. Tasks come and go with new addresses (Chapter 9), so clients need one stable address in front of them.

A common production architecture is:

```text
              Users
                |
                v
       Application Load Balancer
                |
          Target Group
           /       \
          v         v
       Task 1     Task 2
       Port 3000  Port 3000
```

### 11.2 The pieces

**Application Load Balancer.** ALB receives HTTP/HTTPS traffic and distributes requests across healthy registered targets.

**Target group.** A target group defines the destinations to which the load balancer forwards traffic. For ECS Fargate with `awsvpc`, the targets are generally task IP addresses and their application ports (target type `ip`).

**Health checks.** ALB periodically checks whether registered targets are healthy. Unhealthy targets are not normally selected for new traffic.

Important distinction:

- ECS Service maintains the desired number of tasks.
- ALB distributes traffic.
- Target groups maintain registered destinations.
- Health checks determine target health.

### 11.3 One request, end to end (☁️ Real AWS)

```mermaid
sequenceDiagram
  participant User
  participant ALB as Application Load Balancer
  participant TG as Target group (type ip, port 3000)
  participant T1 as Task 1 172.31.0.14:3000
  participant T2 as Task 2 172.31.0.21:3000
  Note over TG,T2: the service registers each task's IP address when it starts
  loop every health check interval
    ALB->>T1: GET /health
    T1-->>ALB: 200
    ALB->>T2: GET /health
    T2-->>ALB: 200
  end
  User->>ALB: GET / (HTTPS 443)
  ALB->>TG: listener rule: forward
  TG->>T1: GET / (HTTP 3000)
  T1-->>User: {"message":"Hello from ECS!","status":"running"}
  User->>ALB: next request
  TG->>T2: GET / (HTTP 3000)
```

### 11.4 A rolling deployment behind the ALB (☁️ Real AWS)

```mermaid
sequenceDiagram
  participant CI as Pipeline
  participant Svc as ECS service
  participant New as New tasks (rev 3)
  participant ALB as ALB target group
  participant Old as Old tasks (rev 2)
  CI->>Svc: update-service --task-definition ecs-learning-task:3
  Svc->>New: start new tasks (up to maximumPercent)
  New-->>ALB: register, health checks pass
  Svc->>ALB: deregister old tasks
  ALB-->>Old: stop new requests, drain (deregistration delay)
  Svc->>Old: SIGTERM, then SIGKILL after stopTimeout
  Svc-->>CI: rolloutState COMPLETED, steady state
```

To make this lab's app ready for it: add a `/health` route, handle `SIGTERM`, put the tasks' security group behind the ALB's (allow port 3000 only from the ALB's security group), and set a health check grace period on the service.

### Interview questions: load balancing

**Q: Why does scaling a service to 2 tasks not, by itself, spread traffic?**

A: The service only keeps tasks running. Each task has its own address, and clients don't know about them. A load balancer gives one stable address and spreads requests over healthy targets; the service registers and deregisters tasks with its target group as they start and stop.

**Q: What is a target group, and why is its type ip for Fargate?**

A: It is the set of destinations an ALB listener forwards to, with a health check. Fargate tasks use `awsvpc`, so each has its own IP; the target group registers `IP:port` pairs. Type `instance` would point at EC2 instances, which Fargate doesn't give you.

**Q: Targets are flapping between healthy and unhealthy. What do you check?**

A: The health check path and expected status code; whether the app answers fast enough within the timeout; the health check grace period (the app may still be starting); and whether the task's security group allows the ALB's security group on the app port.

**Q: How does a deploy avoid dropping requests?**

A: With `minimumHealthyPercent` 100 and `maximumPercent` 200, new tasks start alongside old ones and receive traffic only after passing health checks. Old tasks are deregistered and given the deregistration delay to finish requests in flight, then `SIGTERM` and the stop timeout. The circuit breaker rolls back if the new tasks keep failing.

## Chapter 12: Current state and next steps

### 12.1 Scale back to 1

Because of the local port conflict, we reduced the desired count.

```bash
aws ecs update-service \
  --cluster ecs-learning-cluster \
  --service ecs-learning-service \
  --desired-count 1
```

Output:

```text
desiredCount: 1
runningCount: 1
pendingCount: 0
failedTasks: 0
rolloutState: COMPLETED
```

### 12.2 Scale to 0

Before recreating Floci, we scaled the service down to zero.

```bash
aws ecs update-service \
  --cluster ecs-learning-cluster \
  --service ecs-learning-service \
  --desired-count 0
```

Initially:

```text
desiredCount: 0
runningCount: 1
```

We waited for the task to stop.

Verification:

```bash
aws ecs describe-services \
  --cluster ecs-learning-cluster \
  --services ecs-learning-service \
  --query "services[0].[desiredCount,runningCount,pendingCount]"
```

- `--query`: a JMESPath expression (the JSON query language the AWS CLI uses) that picks fields out of the response. `services[0]` is the first service; `[desiredCount,runningCount,pendingCount]` builds a list of just those three numbers.

Final output:

```json
[
  0,
  0,
  0
]
```

This confirms the service has no running or pending tasks. The service resource still exists. A service at desired count 0 costs nothing on Fargate (you pay for running tasks), and it keeps its settings, so `--desired-count 1` brings the app back. To delete it, it must be at 0 first, or use `delete-service --force`.

### 12.3 Check Floci's current setting

```bash
docker inspect floci \
  --format '{{range .Config.Env}}{{println .}}{{end}}' \
  | grep FLOCI_SERVICES_ECS
```

- `docker inspect floci`: the container's full configuration, as JSON.
- `--format '{{range .Config.Env}}{{println .}}{{end}}'`: a Go template that prints each environment variable on its own line.
- `| grep FLOCI_SERVICES_ECS`: keep only Floci's ECS settings.

Output:

```text
FLOCI_SERVICES_ECS_PUBLISH_AWSVPC_PORTS_TO_HOST=true
```

### 12.4 ⏳ Pending: recreate Floci without host-port publishing

The next step is to remove the local host-port publishing setting. An existing container's environment variables can't be changed, so the container is deleted and created again.

Stop and remove Floci:

```bash
docker stop floci
docker rm floci
```

Recreate it:

```bash
MSYS_NO_PATHCONV=1 docker run -d \
  --name floci \
  -p 4566:4566 \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v "$HOME/floci-data:/app/data" \
  -e FLOCI_STORAGE_MODE=persistent \
  -e FLOCI_STORAGE_PERSISTENT_PATH=/app/data \
  floci/floci:latest
```

Notice that this command deliberately excludes:

```bash
-e FLOCI_SERVICES_ECS_PUBLISH_AWSVPC_PORTS_TO_HOST=true
```

Persistent storage is retained through:

```bash
-v "$HOME/floci-data:/app/data"
```

After recreation, verify:

```bash
floci doctor
```

Then check:

```bash
docker inspect floci \
  --format '{{range .Config.Env}}{{println .}}{{end}}' \
  | grep FLOCI_SERVICES_ECS
```

No output is expected because the setting should no longer exist.

> ⏳ **Pending.** None of the commands in 12.4 has been run yet, so there are no outputs to record. Fill them in when you run them.

### 12.5 ⏳ Pending: the next exercises

1. Restart the ECS service with desired count 2.
2. Inspect the task statuses.
3. Verify how Floci behaves without host-port publishing.
4. Learn ALB, target groups and health checks.

**Important:** Disabling host-port publishing is a local emulator experiment. It may also mean you cannot access the ECS task directly at `localhost:3000`. Do not assume the service will expose two locally accessible application ports.

### Interview questions: operations

**Q: How do you stop all of a service's tasks without deleting the service?**

A: `update-service --desired-count 0`. The service keeps its settings and costs nothing on Fargate while at 0; setting the count back brings the app back. Wait for `runningCount` 0 before changing anything the tasks depend on.

**Q: How do you change a running container's environment variables?**

A: You can't change a running container. With Docker, you recreate it, as with Floci here. On ECS, you register a new task definition revision with the new values and deploy it with `update-service`; the service replaces the tasks.

## Chapter 13: Production scenarios and troubleshooting

### 13.1 What this lab would need before production

| Lab setting | Production setting | Why |
| --- | --- | --- |
| One subnet, us-east-1a | Two or more private subnets, in different zones | Survive the loss of one zone |
| `assignPublicIp=ENABLED` | `DISABLED`, with a NAT gateway or VPC endpoints | Tasks unreachable from the internet |
| Reach a task at its own address | An ALB in public subnets, target group type `ip` | One stable address and health checks |
| No `/health`, no `SIGTERM` handler | Both | Clean deploys, no exit code 137 |
| No log configuration | `awslogs` to CloudWatch Logs | See what the app printed |
| No roles | Execution role and task role | Pull from private ECR, read secrets, call AWS |
| Image tag `v1` | The Git commit, with immutable tags | Know exactly what runs |
| `desired-count` by hand | Service auto scaling (target tracking) | Follow the traffic |
| No circuit breaker | Deployment circuit breaker with rollback | A bad deploy rolls itself back |

### 13.2 Troubleshooting: what you see, and what it means

| Symptom | Likely cause | Where to look |
| --- | --- | --- |
| Task stops: `CannotPullContainerError` | Wrong image URI or tag, or no route to ECR, or execution role can't pull | Task definition `image`; subnet routes; execution role |
| Task stops: image hostname doesn't resolve | Registry address not reachable from where tasks run (this lab, revision 1) | Use an address the runtime can resolve |
| `stopCode: TaskFailedToStart`, "port is already allocated" | Two tasks want the same host port (🧪 Floci publishing; ☁️ EC2 `bridge`/`host` mode with fixed ports) | Container `reason` in `describe-tasks` |
| Task exits 137 on every stop | App ignores `SIGTERM`, killed after `stopTimeout` | Add a handler, or `initProcessEnabled` |
| Task exits 137 while running | Out of memory | Task `memory`; container reason "OutOfMemoryError" |
| Service `ACTIVE` but `runningCount` 0 | Tasks failing to start or crashing | Service events; stopped tasks' reasons |
| Tasks replaced over and over | Failing health check or crash loop | Health check path and grace period; logs |
| Stuck in `PROVISIONING` | No capacity or no free IP address in the subnet | Subnet free addresses; Fargate quotas; EC2 capacity |
| `curl` to the task times out | Security group doesn't allow the port, or no route | Security group inbound rules; route tables |
| Commands hit Floci when you meant AWS | `AWS_ENDPOINT_URL` still set | `env | grep AWS_ENDPOINT_URL` |

### 13.3 Production scenarios to think through

- **A bad version is deployed.** New tasks fail health checks. With the circuit breaker on, ECS rolls back to the last revision that worked; without it, the deploy stays `IN_PROGRESS` while old tasks keep serving. Roll back yourself with `update-service --task-definition <family>:<previous revision>`.
- **A zone goes down.** Tasks in that zone stop, and the service starts replacements in its other subnets. With only one subnet, as in this lab, there is nowhere else to go.
- **Traffic triples at 9 p.m.** Target tracking raises the desired count; new tasks register with the ALB once healthy. On Fargate there is no instance layer to wait for.
- **A task is unhealthy but running.** Only a health check catches it; then the ALB stops sending traffic and the service replaces the task.
- **You need to run a migration.** Use a one-off `run-task` with the same task definition and a command override, wait for it to stop, and check its exit code before `update-service`.

## Chapter 14: Resource inventory

| Resource | Name / ID |
| --- | --- |
| ECS Cluster | ecs-learning-cluster |
| ECS Service | ecs-learning-service |
| Task Definition | ecs-learning-task |
| Task Definition Revision | 2 |
| ECR Repository | ecs-learning |
| VPC | vpc-fb39587624bc3ffaa |
| Subnet | subnet-07638770525336acb |
| Security Group | sg-61ea97da557c3e318 |
| Container | ecs-learning-container |
| Container Port | 3000 |
| CPU | 256 |
| Memory | 512 MB |
| Launch Type | FARGATE |
| Network Mode | awsvpc |
| Docker Image | ecs-learning:v1 |
| Registry | localhost.floci.io:5100 |

Task IDs seen during the lab, in order:

| Task ID | How it started | What happened |
| --- | --- | --- |
| fa630e5a14824c4bb33d9b51274e9196 | `run-task` | First successful task, private IP 172.31.0.11 |
| 0ebd21c335f342c7890be1904d9d0f34 | `run-task`, after enabling host-port publishing | Served `localhost:3000`; stopped by hand, exit code 137 |
| d86f67d36210484ba45965fac387cc61 | The service | Stopped on purpose to test recovery |
| a8d2497298a34cd3918c9247e43d56b7 | The service, as the replacement | `RUNNING`, private IP 172.31.0.14 |
| 8fbf89cddd124f7caa1043dfaef1452a | The service, scaling to 2 | `TaskFailedToStart`: port is already allocated |

## Chapter 15: Revision cheat sheet

### 15.1 The ideas in one line each

1. **ECS**: Amazon Elastic Container Service is a managed container orchestration service for running and managing containers.
2. **ECR**: Elastic Container Registry is a managed container image registry. It stores Docker images that ECS can pull and run.
3. **Cluster**: a logical grouping of ECS tasks and services.
4. **Task definition**: a blueprint that describes the container image, CPU, memory, ports, environment variables, volumes, logging and networking-related configuration.
5. **Task**: a running instance of a task definition. A task can contain one or multiple containers.
6. **Service**: an ECS resource that maintains a desired number of running tasks. It can replace stopped tasks and manage deployments.
7. **Fargate**: a serverless compute engine for ECS. You do not manage EC2 instances or the underlying server operating system.
8. **Desired count**: the number of tasks an ECS service should maintain.
9. **Horizontal scaling**: increasing the number of application instances, for example `1 task -> 2 tasks -> 4 tasks`.
10. **Vertical scaling**: increasing CPU or memory allocated to a task.
11. **Task replacement**: when a service detects a task has stopped and attempts to launch a replacement to maintain its desired count.
12. **awsvpc**: a networking mode in which each ECS task receives its own network interface and IP address.
13. **ALB**: Application Load Balancer distributes HTTP/HTTPS traffic across registered targets.
14. **Target group**: a collection of destinations to which a load balancer forwards requests.
15. **Health check**: a mechanism that tests whether an application or target is healthy and able to receive traffic.
16. **Steady state**: the state where an ECS service has reached its desired number of running tasks and its deployment is complete.
17. **Task vs service**: a task is an application instance; a service manages and maintains the desired number of task instances.

### 15.2 EC2 launch type vs Fargate

| ECS on EC2 | ECS on Fargate |
| --- | --- |
| You manage EC2 capacity | AWS manages compute infrastructure |
| You manage instance scaling | Task-level capacity is provisioned by Fargate |
| More infrastructure control | Less infrastructure management |
| Instance costs | Task resource-based billing |

### 15.3 Numbers to remember

| Number | Meaning |
| --- | --- |
| 1,024 CPU units | 1 vCPU, so 256 = 0.25 vCPU |
| 256 CPU → 512 MiB, 1 GB or 2 GB | The Fargate memory sizes allowed with 0.25 vCPU |
| 137 | 128 + 9: killed by `SIGKILL` (ignored `SIGTERM`, or out of memory) |
| 30 seconds | ECS's default `stopTimeout`; 10 seconds for `docker stop` |
| 12 hours | How long an ECR login password lasts on real AWS |
| /16 = 65,536, /20 = 4,096 | Addresses in the default VPC and in each default subnet; 5 reserved per subnet |

### 15.4 Commands

The lab's own command list, kept as written:

```bash
# Create cluster
aws ecs create-cluster --cluster-name ecs-learning-cluster

# Describe cluster
aws ecs describe-clusters --clusters ecs-learning-cluster

# Register task definition
aws ecs register-task-definition --cli-input-json file://task-definition.json

# Run task
aws ecs run-task --cluster ecs-learning-cluster --task-definition ecs-learning-task:2 --launch-type FARGATE

# List tasks
aws ecs list-tasks --cluster ecs-learning-cluster

# Describe tasks
aws ecs describe-tasks --cluster ecs-learning-cluster --tasks TASK_ID

# Stop task
aws ecs stop-task --cluster ecs-learning-cluster --task TASK_ID

# Create service
aws ecs create-service --cluster ecs-learning-cluster --service-name ecs-learning-service --task-definition ecs-learning-task:2 --desired-count 1 --launch-type FARGATE

# Describe service
aws ecs describe-services --cluster ecs-learning-cluster --services ecs-learning-service

# Scale service
aws ecs update-service --cluster ecs-learning-cluster --service ecs-learning-service --desired-count 2

# Scale down
aws ecs update-service --cluster ecs-learning-cluster --service ecs-learning-service --desired-count 0
```

> ⚠️ **Shortened commands.** The `run-task` and `create-service` lines above leave out `--network-configuration`. A task definition with `networkMode: awsvpc` needs it, so on real AWS these two exact lines fail. Use the full forms from Chapters 7 and 8, which include `--network-configuration "awsvpcConfiguration={subnets=[…],securityGroups=[…],assignPublicIp=ENABLED}"`.

Docker:

```bash
# Build
docker build -t ecs-learning:v1 .

# Run
docker run -d --name ecs-test -p 3000:3000 ecs-learning:v1

# List running containers
docker ps

# List all containers
docker ps -a

# Stop container
docker stop ecs-test

# Remove container
docker rm ecs-test

# View logs
docker logs CONTAINER_ID

# Inspect container
docker inspect CONTAINER_ID

# List images
docker images
```

ECR:

```bash
# Create repository
aws ecr create-repository --repository-name ecs-learning

# List images
aws ecr list-images --repository-name ecs-learning

# Get login password
aws ecr get-login-password
```

### 15.5 Floci vs real AWS, in one table

| Topic | 🧪 Floci (this lab) | ☁️ Real AWS |
| --- | --- | --- |
| Where tasks run | Docker containers on your laptop | Fargate micro-VMs you never see |
| Image address | `localhost.floci.io:5100/ecs-learning:v1` | `<account>.dkr.ecr.<region>.amazonaws.com/ecs-learning:v1` |
| Reaching a task | `localhost:3000`, with host-port publishing | Its ENI's IP inside the VPC, or through an ALB |
| Two tasks on port 3000 | Conflict when publishing to the host | Fine: separate ENIs |
| Security groups | Recorded, not enforced by your laptop | Enforced on every packet |
| Credentials | `test` / `test` | IAM users, roles, SSO |
| Cost | Free | Per vCPU and GB per second while tasks run |

### 15.6 What I have practically completed

- Configured Floci locally.
- Configured AWS CLI for the emulator.
- Created a Node.js application.
- Created a Dockerfile.
- Built and tested a Docker image.
- Created an ECR repository.
- Pushed a Docker image to ECR.
- Created an ECS cluster.
- Understood VPC, subnets and security groups.
- Created an ECS task definition.
- Registered multiple task-definition revisions.
- Launched a Fargate task manually.
- Created an ECS Service.
- Verified service steady state.
- Tested automatic task replacement.
- Increased desired count to two.
- Investigated task startup failure.
- Understood the difference between Floci local host-port publishing and real AWS awsvpc networking.
- Scaled the service down to zero before changing the emulator configuration.

**Current stopping point:** ECS Service desired count is 0, running count is 0, and pending count is 0. The existing Floci container still has host-port publishing enabled. The next operation is to recreate Floci without that environment variable while preserving persistent data.
