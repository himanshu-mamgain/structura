import type { Trace } from '@structura/shared'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// Written for Structura. Prices are AWS's us-east-1 list prices (checked December 2026):
// Fargate Linux/x86, m5.large on-demand, NAT gateway and Application Load Balancer.
// The ENI limits come from the Amazon ECS Developer Guide's ENI trunking table.

const HOURS = 730 // hours in an average month (8,760 ÷ 12)
const VCPU_HOUR = 0.04048
const GB_HOUR = 0.004445
const TASK_CPU = 0.5 // vCPU
const TASK_GB = 1
const M5_HOUR = 0.096 // m5.large: 2 vCPU, 8 GiB
const NAT_HOUR = 0.045
const NAT_GB = 0.045
const NAT_TRAFFIC_GB = 100 // a month of calls to outside APIs, in GB
const ALB_HOUR = 0.0225
const LCU_HOUR = 0.008 // one LCU on average

const usd = (n: number) => `$${n.toFixed(2)}`
const month = (perHour: number) => perHour * HOURS
const taskHour = TASK_CPU * VCPU_HOUR + TASK_GB * GB_HOUR

type Capacity = 'fargate' | 'ec2' | 'trunking'
type Migration = 'oneoff' | 'onstart' | 'none'
type Nat = 'two' | 'one' | 'none'

/** How many 0.5 vCPU, 1 GB tasks fit on one m5.large, and what limits it. */
export function tasksPerInstance(trunking: boolean) {
  const byCpu = Math.floor(2 / TASK_CPU) // 2 vCPU ÷ 0.5 = 4
  const byMemory = Math.floor(7 / TASK_GB) // about 7 GB left after the OS and the ECS agent
  const byEni = trunking ? 10 : 2 // 3 network cards, one taken by the instance itself; 10 with trunking
  const fit = Math.min(byCpu, byMemory, byEni)
  const limit = fit === byEni ? 'network cards (ENIs)' : fit === byCpu ? 'CPU' : 'memory'
  return { byCpu, byMemory, byEni, fit, limit }
}

/** Instances the Auto Scaling group needs: enough for the tasks, and at least one per zone. */
export function instancesNeeded(tasks: number, perInstance: number, zones = 2) {
  return Math.max(zones, Math.ceil(tasks / perInstance))
}

export function monthlyBill(capacity: Capacity, tasks: number, nat: Nat) {
  const per = tasksPerInstance(capacity === 'trunking')
  const instances = capacity === 'fargate' ? 0 : instancesNeeded(tasks, per.fit)
  const compute = capacity === 'fargate' ? month(tasks * taskHour) : month(instances * M5_HOUR)
  const gateways = nat === 'two' ? 2 : nat === 'one' ? 1 : 0
  const natCost = gateways ? month(gateways * NAT_HOUR) + NAT_TRAFFIC_GB * NAT_GB : 0
  const alb = month(ALB_HOUR + LCU_HOUR)
  return { per, instances, compute, gateways, natCost, alb, total: compute + natCost + alb }
}

const CAPACITY: Record<string, Capacity> = {
  Fargate: 'fargate',
  'EC2 Auto Scaling group (m5.large)': 'ec2',
  'EC2 + ENI trunking (m5.large)': 'trunking',
}
const MIGRATION: Record<string, Migration> = {
  'One-off task before the deploy': 'oneoff',
  'Every task migrates on start': 'onstart',
  'No schema change': 'none',
}
const NATS: Record<string, Nat> = {
  'One NAT gateway per zone (2)': 'two',
  'One shared NAT gateway': 'one',
  'No NAT gateway': 'none',
}

const simulator: Simulator = {
  fields: [
    { id: 'capacity', label: 'Where tasks run', options: Object.keys(CAPACITY) },
    { id: 'tasks', label: 'Desired tasks (0.5 vCPU, 1 GB each)', options: ['2', '4', '10', '20'] },
    { id: 'migration', label: 'Database migration', options: Object.keys(MIGRATION) },
    { id: 'nat', label: 'Way out to the internet', options: Object.keys(NATS) },
  ],
  defaults: {
    capacity: 'Fargate',
    tasks: '4',
    migration: 'One-off task before the deploy',
    nat: 'One NAT gateway per zone (2)',
  },
  run(values): Trace {
    const capacity = CAPACITY[values.capacity] ?? 'fargate'
    const tasks = Number.parseInt(values.tasks, 10) || 4
    const migration = MIGRATION[values.migration] ?? 'oneoff'
    const nat = NATS[values.nat] ?? 'two'
    const bill = monthlyBill(capacity, tasks, nat)
    const steps: Trace['steps'] = []

    steps.push({
      text: 'Step 1, the network. The VPC 10.0.0.0/16 has two public subnets, one per zone, for the Application Load Balancer and the NAT Gateway, and two private subnets for the tasks and the database. A subnet is public only because its route table sends 0.0.0.0/0 to the Internet Gateway.',
      nodes: ['Internet Gateway', 'Application Load Balancer', 'NAT Gateway'],
      data: [
        'VPC            10.0.0.0/16    65,536 addresses',
        'public-a       10.0.0.0/24    251 usable   route 0.0.0.0/0 → igw-0a1b',
        'public-b       10.0.1.0/24    251 usable   route 0.0.0.0/0 → igw-0a1b',
        `private-a      10.0.10.0/24   251 usable   route 0.0.0.0/0 → ${nat === 'none' ? '(none)' : 'nat-a'}`,
        `private-b      10.0.11.0/24   251 usable   route 0.0.0.0/0 → ${nat === 'none' ? '(none)' : nat === 'one' ? 'nat-a (in zone a)' : 'nat-b'}`,
      ].join('\n'),
    })

    steps.push({
      text: 'Step 2, security groups, chained by reference. The load balancer accepts 443 from anyone. The app accepts 3000 only from the load balancer\'s group. The database accepts 5432 only from the app\'s group. Nothing in the private subnets has a public address.',
      nodes: ['Application Load Balancer', 'Port Allowed?', 'App Task', 'RDS Database'],
      data: [
        'alb-sg   inbound  443  from 0.0.0.0/0',
        'app-sg   inbound  3000 from alb-sg',
        'db-sg    inbound  5432 from app-sg',
        'all      outbound all  to   0.0.0.0/0 (security groups are stateful: replies are always allowed)',
      ].join('\n'),
    })

    steps.push({
      text: 'Step 3, the image and the recipe. GitHub Actions builds the image, tags it with the commit, pushes it to the ECR Repository and registers a new Task Definition revision that points at that exact tag.',
      nodes: ['GitHub Actions', 'ECR Repository', 'Task Definition'],
      data: JSON.stringify(
        {
          family: 'orders-api',
          revision: 42,
          requiresCompatibilities: [capacity === 'fargate' ? 'FARGATE' : 'EC2'],
          networkMode: 'awsvpc',
          cpu: '512',
          memory: '1024',
          containerDefinitions: [{ name: 'api', image: '123456789012.dkr.ecr.ap-south-1.amazonaws.com/orders-api:9f3c2ab', portMappings: [{ containerPort: 3000 }] }],
        },
        null,
        2,
      ),
    })

    if (capacity === 'fargate') {
      steps.push({
        text: `Step 4, capacity. On Fargate there are no instances and no Auto Scaling group: AWS finds room for each task. ${tasks} tasks × 0.5 vCPU and 1 GB cost ${usd(taskHour)} an hour each, ${usd(month(tasks * taskHour))} a month in all.`,
        nodes: ['ECS Service', 'Fargate or EC2?', 'App Task'],
        data: `per task: 0.5 × $0.04048 + 1 × $0.004445 = $${taskHour.toFixed(6)} an hour\n${tasks} tasks × ${HOURS} hours = ${usd(bill.compute)} a month`,
      })
    } else {
      const p = bill.per
      steps.push({
        text: `Step 4, capacity. On EC2 you run the servers. An Auto Scaling group keeps m5.large instances (2 vCPU, 8 GiB) running, and a capacity provider lets ECS grow it. Each instance fits ${p.fit} tasks, limited by ${p.limit}. ${tasks} tasks need ${bill.instances} instances (at least one per zone): ${usd(bill.compute)} a month.`,
        nodes: ['ECS Service', 'Fargate or EC2?', 'Auto Scaling Group', 'App Task'],
        data: [
          `fits by CPU:            2 vCPU ÷ 0.5      = ${p.byCpu}`,
          `fits by memory:         about 7 GB ÷ 1 GB = ${p.byMemory}`,
          `fits by network cards:  ${capacity === 'trunking' ? 'trunking on      ' : '3 ENIs − 1 primary'} = ${p.byEni}`,
          `tasks per instance: ${p.fit} → instances: max(2, ⌈${tasks} ÷ ${p.fit}⌉) = ${bill.instances}`,
          `${bill.instances} × $0.096 × ${HOURS} hours = ${usd(bill.compute)} a month (Fargate would be ${usd(month(tasks * taskHour))})`,
        ].join('\n'),
      })
    }

    if (migration === 'oneoff') {
      steps.push({
        text: 'Step 5, the one-off task. Before the service changes, the pipeline starts ONE copy of the new revision with run-task and a command override, waits for it to stop, and reads its exit code. Exit 0: go on. Anything else: stop the deploy, and the old version keeps serving.',
        nodes: ['GitHub Actions', 'One-off Task (migrate)', 'RDS Database', 'CloudWatch Logs'],
        data: [
          'aws ecs run-task --task-definition orders-api:42 --overrides \'{"containerOverrides":[{"name":"api","command":["npm","run","migrate"]}]}\'',
          'lastStatus: PROVISIONING → PENDING → RUNNING → STOPPED',
          'containers[0].exitCode: 0     stoppedReason: Essential container in task exited',
          'billed: 1 minute minimum, about $0.0004 for a 1-minute run',
        ].join('\n'),
      })
    } else if (migration === 'onstart') {
      steps.push({
        text: `Step 5, migrating on start. The rolling deploy starts new tasks side by side, so ${Math.min(tasks, 4)} copies run the same migration at nearly the same moment. One wins. The others fail with "relation already exists" or wait on a lock, fail their health checks and are replaced, and a slow migration can trip the circuit breaker and roll back a deploy whose schema change already happened.`,
        nodes: ['App Task', 'RDS Database', 'ECS Service'],
        data: Array.from({ length: Math.min(tasks, 4) }, (_, i) => `task ${i + 1}: ALTER TABLE orders ADD COLUMN coupon_code text  → ${i === 0 ? 'OK' : 'ERROR: column "coupon_code" already exists'}`).join('\n'),
      })
    } else {
      steps.push({
        text: 'Step 5 is skipped: this release changes no tables, so there is nothing to run before the deploy.',
        nodes: ['GitHub Actions', 'ECS Service'],
        data: 'migrations pending: 0',
      })
    }

    steps.push({
      text: `Step 6, the deploy. update-service points the ECS Service at revision 42. With minimum healthy 100% and maximum 200%, ECS starts ${tasks} new tasks next to the old ones, registers each task's private IP address in the target group, and stops old tasks only once new ones pass the Application Load Balancer's health check.`,
      nodes: ['ECS Service', 'App Task', 'Application Load Balancer'],
      data: [
        `desired ${tasks}   running ${tasks} (rev 41)   starting ${tasks} (rev 42)`,
        'target 10.0.10.37:3000  initial → healthy (2 checks × 15 s)',
        'target 10.0.11.52:3000  initial → healthy',
        `old tasks: draining (30 s deregistration delay) → stopped`,
      ].join('\n'),
    })

    steps.push({
      text:
        nat === 'none'
          ? 'Step 7, going out. The app calls the payment provider at api.razorpay.com. With no NAT gateway, the private subnets have no route to the internet, so the call times out. VPC endpoints reach AWS services like ECR and S3, but not anyone else\'s API.'
          : nat === 'one'
            ? 'Step 7, going out. Calls from private subnets to the payment provider leave through the NAT Gateway in zone a. It is cheaper, but tasks in zone b now depend on zone a, and pay for crossing zones. If zone a fails, zone b loses the internet too.'
            : 'Step 7, going out. Calls from the private subnets to the payment provider leave through the NAT Gateway in their own zone, which swaps the task\'s private address for its public one. Nobody outside can start a connection back in.',
      nodes: ['App Task', 'NAT Gateway', 'Internet Gateway'],
      data:
        nat === 'none'
          ? 'POST https://api.razorpay.com/v1/orders → connect ETIMEDOUT after 30 s'
          : `10.0.10.37:51544 → NAT → 13.235.x.x:51544 → api.razorpay.com:443  ✓\nNAT: ${bill.gateways} × $0.045 × ${HOURS} hours + ${NAT_TRAFFIC_GB} GB × $0.045 = ${usd(bill.natCost)} a month`,
    })

    steps.push({
      text: 'Step 8, scheduled one-off tasks. A nightly cleanup is not a service: EventBridge Scheduler calls RunTask at 02:00 India time, the task deletes expired carts and exits. Nothing runs, and nothing is billed, the rest of the day.',
      nodes: ['EventBridge Scheduler', 'One-off Task (migrate)', 'CloudWatch Logs'],
      data: 'schedule: cron(0 2 * * ? *)  timezone: Asia/Kolkata\ntarget: ecs:RunTask  orders-api:42  command ["node","jobs/cleanup.js"]\n10 minutes × 30 nights ≈ $0.12 a month on Fargate',
    })

    steps.push({
      text: `The monthly bill for this setup: ${usd(bill.total)}. Compute is ${usd(bill.compute)}, NAT ${usd(bill.natCost)}, the load balancer ${usd(bill.alb)}. The database is billed separately.`,
      nodes: ['ECS Service', 'NAT Gateway', 'Application Load Balancer'],
      data: [
        `compute (${capacity === 'fargate' ? `${tasks} Fargate tasks` : `${bill.instances} × m5.large`}): ${usd(bill.compute)}`,
        `NAT gateways (${bill.gateways}): ${usd(bill.natCost)}`,
        `load balancer (1 LCU): ${usd(bill.alb)}`,
        `total: ${usd(bill.total)} a month (us-east-1 prices)`,
      ].join('\n'),
    })

    return {
      input: `${values.capacity} · ${tasks} tasks · ${values.migration} · ${values.nat} → ${usd(bill.total)} a month`,
      steps,
    }
  },
}

export const ecsDeploy: StaticTopic = {
  kind: 'static',
  difficulty: 'Intermediate',
  id: 'ecs-deploy',
  title: 'Deploy an App on ECS, Step by Step',
  blurb: 'The whole course: VPC, subnets, NAT, security groups, ALB, task definitions, services, Auto Scaling groups and one-off tasks',
  guides: ['tf-aws-vpc-simple', 'tf-aws-alb', 'tf-aws-ecs', 'tf-aws-ecs-ec2-autoscaling', 'tf-aws-ecs-fargate', 'aws-ecs-fullstack-sample'],
  takeaways: [
    'Build it in order: network, security groups, load balancer, image, task definition, capacity, service, then scaling.',
    'Private subnets with a NAT gateway keep tasks unreachable from the internet while still letting them call out.',
    'Chain security groups by reference: load balancer to app to database, so no rule ever names an IP address.',
    'Fargate needs no Auto Scaling group; on EC2, a capacity provider lets ECS grow the Auto Scaling group for you.',
    'Run migrations and scripts as one-off tasks with run-task, and check the exit code before you change the service.',
    'Scheduled jobs are one-off tasks started by EventBridge Scheduler, not services that sit idle all day.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'public', label: 'Public subnets' },
      { id: 'private', label: 'Private subnets' },
      { id: 'capacity', label: 'Capacity' },
      { id: 'ci', label: 'Delivery' },
    ],
    nodes: [
      { id: 'users', label: 'Users', shape: 'ellipse', color: 'blue', group: null },
      { id: 'igw', label: 'Internet Gateway', shape: 'cloud', color: 'blue', group: null },
      { id: 'alb', label: 'Application Load Balancer', shape: 'rectangle', color: 'violet', group: 'public' },
      { id: 'nat', label: 'NAT Gateway', shape: 'rectangle', color: 'violet', group: 'public' },
      { id: 'sg', label: 'Port Allowed?', shape: 'diamond', color: 'violet', group: 'private' },
      { id: 'task', label: 'App Task', shape: 'rectangle', color: 'orange', group: 'private' },
      { id: 'oneoff', label: 'One-off Task (migrate)', shape: 'rectangle', color: 'orange', group: 'private' },
      { id: 'rds', label: 'RDS Database', shape: 'rectangle', color: 'green', group: 'private' },
      { id: 'svc', label: 'ECS Service', shape: 'rectangle', color: 'violet', group: 'capacity' },
      { id: 'cp', label: 'Fargate or EC2?', shape: 'diamond', color: 'violet', group: 'capacity' },
      { id: 'asg', label: 'Auto Scaling Group', shape: 'rectangle', color: 'orange', group: 'capacity' },
      { id: 'pipeline', label: 'GitHub Actions', shape: 'rectangle', color: 'violet', group: 'ci' },
      { id: 'ecr', label: 'ECR Repository', shape: 'rectangle', color: 'green', group: 'ci' },
      { id: 'taskdef', label: 'Task Definition', shape: 'rectangle', color: 'green', group: 'ci' },
      { id: 'scheduler', label: 'EventBridge Scheduler', shape: 'rectangle', color: 'yellow', group: null },
      { id: 'logs', label: 'CloudWatch Logs', shape: 'rectangle', color: 'green', group: null },
    ],
    edges: [
      { from: 'users', to: 'igw', label: 'https', dashed: false },
      { from: 'igw', to: 'alb', label: 'port 443', dashed: false },
      { from: 'alb', to: 'sg', label: 'port 3000', dashed: false },
      { from: 'sg', to: 'task', label: 'from alb-sg', dashed: false },
      { from: 'task', to: 'rds', label: 'port 5432', dashed: false },
      { from: 'task', to: 'nat', label: 'outbound calls', dashed: false },
      { from: 'nat', to: 'igw', label: 'to the internet', dashed: false },
      { from: 'pipeline', to: 'ecr', label: 'push image', dashed: false },
      { from: 'pipeline', to: 'taskdef', label: 'new revision', dashed: false },
      { from: 'pipeline', to: 'oneoff', label: 'run-task', dashed: false },
      { from: 'taskdef', to: 'svc', label: 'update-service', dashed: false },
      { from: 'svc', to: 'cp', label: 'place task', dashed: false },
      { from: 'cp', to: 'task', label: 'Fargate', dashed: false },
      { from: 'cp', to: 'asg', label: 'EC2', dashed: false },
      { from: 'asg', to: 'task', label: 'hosts', dashed: true },
      { from: 'svc', to: 'alb', label: 'register IP', dashed: true },
      { from: 'oneoff', to: 'rds', label: 'migrate', dashed: false },
      { from: 'scheduler', to: 'oneoff', label: 'cron', dashed: false },
      { from: 'task', to: 'ecr', label: 'pull image', dashed: true },
      { from: 'task', to: 'logs', label: 'stdout', dashed: false },
      { from: 'oneoff', to: 'logs', label: 'exit code', dashed: false },
    ],
  },
  database: null,
  explanation: {
    title: 'Deploy an App on ECS, Step by Step',
    summary:
      'This is the whole path from an empty AWS account to a live app: a VPC (virtual private cloud) with public and private subnets, a NAT gateway for outbound calls, security groups chained from the load balancer to the app to the database, an image in ECR, a task definition, capacity on Fargate or on EC2 through an Auto Scaling group, a service behind an Application Load Balancer, scaling, and one-off tasks for migrations and scheduled jobs.',
    sections: [
      {
        heading: 'Overview',
        body: 'ECS (Elastic Container Service) runs copies of your container image, called tasks. A service keeps a set number of them running behind a load balancer. Around it you need a network (a VPC with subnets in two zones), firewalls (security groups), a way in (the load balancer) and a way out (a NAT gateway), a place for images (ECR, Elastic Container Registry) and somewhere for tasks to run: Fargate, where AWS supplies the machines, or EC2 (Elastic Compute Cloud) instances in an Auto Scaling group. Not everything is a service: migrations and nightly jobs are one-off tasks that run, exit and stop costing money.',
      },
      {
        heading: 'Requirements',
        body: 'What it must do:\n- Serve an HTTPS API from two zones, so one zone failing doesn\'t take it down.\n- Keep the app and database unreachable from the internet, while the app can still call outside APIs.\n- Deploy a new version with no downtime, and run the database migration exactly once, before the new code.\n- Run a nightly cleanup job without paying for an idle container all day.\n- Grow with traffic, on Fargate or on EC2 instances.',
      },
      {
        heading: 'Capacity estimates',
        body: '- One task: 0.5 vCPU and 1 GB. On Fargate in us-east-1: 0.5 × $0.04048 + 1 × $0.004445 = $0.024685 an hour, about $18.02 a month.\n- 4 tasks: about $72.08 a month on Fargate.\n- On EC2, an m5.large (2 vCPU, 8 GiB, $0.096 an hour, $70.08 a month) fits 4 tasks by CPU, but only 2 with the awsvpc network mode, because it has 3 network cards and the instance uses one. 4 tasks need 2 instances: $140.16 a month. With ENI trunking it fits 4, and 20 tasks need 5 instances ($350.40) against $360.40 on Fargate.\n- Two NAT gateways: 2 × $0.045 × 730 hours = $65.70 a month, plus $0.045 for each GB they carry.\n- The load balancer: $16.43 a month plus about $5.84 for one LCU (load balancer capacity unit).',
      },
      {
        heading: 'Step by step',
        body: '1. Users reach the Internet Gateway, which sends port 443 to the Application Load Balancer in the public subnets.\n2. The Application Load Balancer forwards to port 3000. Port Allowed? checks the app\'s security group: only the load balancer\'s group may connect.\n3. The App Task answers, reading and writing the RDS Database on port 5432.\n4. When the App Task calls an outside API, the call leaves through the NAT Gateway and the Internet Gateway.\n5. To release, GitHub Actions pushes an image to the ECR Repository and registers a new Task Definition revision.\n6. GitHub Actions starts the One-off Task (migrate) with run-task, which migrates the RDS Database, writes to CloudWatch Logs and exits with code 0.\n7. The Task Definition revision is deployed with update-service. The ECS Service asks Fargate or EC2? where to place each task: on Fargate directly, or on an instance from the Auto Scaling Group.\n8. The ECS Service registers each App Task\'s IP address with the Application Load Balancer, which sends traffic once health checks pass.\n9. Every night, EventBridge Scheduler starts the same task definition as a one-off task with a different command.',
      },
      {
        heading: 'Components',
        body: '- Users: anyone calling the API over HTTPS.\n- Internet Gateway: the VPC\'s door to the internet; a subnet whose route table points 0.0.0.0/0 at it is public.\n- Application Load Balancer: ends TLS on port 443, checks task health and spreads requests across tasks in both zones.\n- NAT Gateway: lets tasks in private subnets start connections out, and blocks connections in.\n- Port Allowed?: the security group check on each network card; app-sg allows 3000 only from alb-sg.\n- App Task: one running copy of the app, with its own network card and private IP address.\n- One-off Task (migrate): the same task definition started once with run-task and a different command; it exits when done.\n- RDS Database: PostgreSQL in the private subnets, reachable only from app-sg.\n- ECS Service: keeps the desired number of tasks running, deploys new revisions and registers tasks with the load balancer.\n- Fargate or EC2?: the capacity provider strategy that decides where a task runs.\n- Auto Scaling Group: on EC2, the group of instances ECS grows and shrinks through a capacity provider.\n- GitHub Actions: builds, pushes, migrates and deploys on every merge.\n- ECR Repository: the private registry for the app\'s images.\n- Task Definition: the numbered recipe: image, CPU, memory, port, roles, secrets and logs.\n- EventBridge Scheduler: starts one-off tasks on a cron or rate schedule, in any time zone.\n- CloudWatch Logs: where every task\'s output goes, including the one-off task\'s.',
      },
      {
        heading: 'Key decisions',
        body: '- Fargate or EC2: Fargate by default; EC2 when you need GPUs, more than 16 vCPU in a task, or you pack many tasks onto reserved instances.\n- One NAT gateway per zone (resilient) or one shared (cheaper, but zone b depends on zone a).\n- Migrations as a one-off task before the deploy, never on every task\'s start.\n- Rolling deploy with the circuit breaker, or blue/green with CodeDeploy when you need a test listener and instant switch back.\n- Scheduled jobs as EventBridge Scheduler plus run-task, not a service that sleeps.',
      },
      {
        heading: 'Scaling and failure',
        body: '- Tasks scale with Application Auto Scaling (target tracking on CPU or requests per target). On EC2, the capacity provider then grows the Auto Scaling group to fit them.\n- On EC2 with awsvpc, a task can stay PROVISIONING because an instance has no free network card, even with spare CPU: turn on ENI trunking or use bigger instances.\n- A zone fails: tasks in the other zone keep serving, if each zone has its own NAT gateway.\n- A migration fails: the one-off task exits non-zero, the pipeline stops, and the old version keeps serving.\n- A one-off task runs at least once, not exactly once: make migrations and jobs safe to run twice.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- Walk through deploying a containerized app on ECS from scratch, in order.\n- What makes a subnet public? Why do tasks sit in private subnets, and how do they reach the internet?\n- On Fargate, where is the Auto Scaling group? On EC2, who scales the instances?\n- How do you run a database migration on ECS, and how does the pipeline know it worked?\n- A task is stuck in PROVISIONING with plenty of CPU free. What do you check?\n- How would you run a job every night at 2 a.m. India time?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'Deploy from zero with the AWS CLI (bash)',
        language: 'bash',
        source: `# 1. Image: build, tag with the commit, push to ECR.
aws ecr create-repository --repository-name orders-api
aws ecr get-login-password | docker login --username AWS --password-stdin $ACCOUNT.dkr.ecr.$REGION.amazonaws.com
docker build -t $ACCOUNT.dkr.ecr.$REGION.amazonaws.com/orders-api:$GIT_SHA .
docker push $ACCOUNT.dkr.ecr.$REGION.amazonaws.com/orders-api:$GIT_SHA

# 2. Cluster and task definition (taskdef.json names the image, 512 CPU units, 1024 MiB, port 3000).
aws ecs create-cluster --cluster-name shop
aws ecs register-task-definition --cli-input-json file://taskdef.json

# 3. Service: 2 tasks in the private subnets, behind the ALB's target group.
aws ecs create-service --cluster shop --service-name orders-api \\
  --task-definition orders-api --desired-count 2 --launch-type FARGATE \\
  --network-configuration "awsvpcConfiguration={subnets=[$PRIV_A,$PRIV_B],securityGroups=[$APP_SG],assignPublicIp=DISABLED}" \\
  --load-balancers "targetGroupArn=$TG_ARN,containerName=api,containerPort=3000" \\
  --deployment-configuration "minimumHealthyPercent=100,maximumPercent=200,deploymentCircuitBreaker={enable=true,rollback=true}"

# 4. Later releases: new revision, then point the service at it.
aws ecs update-service --cluster shop --service orders-api --task-definition orders-api:42
aws ecs wait services-stable --cluster shop --services orders-api`,
      },
      {
        title: 'A one-off migration task the pipeline can trust (bash)',
        language: 'bash',
        source: `# Same image and settings as the service, a different command, one copy.
TASK=$(aws ecs run-task --cluster shop --task-definition orders-api:42 \\
  --launch-type FARGATE --count 1 --started-by "deploy-$GIT_SHA" \\
  --network-configuration "awsvpcConfiguration={subnets=[$PRIV_A,$PRIV_B],securityGroups=[$APP_SG],assignPublicIp=DISABLED}" \\
  --overrides '{"containerOverrides":[{"name":"api","command":["npm","run","migrate"]}]}' \\
  --query 'tasks[0].taskArn' --output text)

# run-task returns as soon as the task is accepted, not when it finishes.
aws ecs wait tasks-stopped --cluster shop --tasks "$TASK"

CODE=$(aws ecs describe-tasks --cluster shop --tasks "$TASK" \\
  --query 'tasks[0].containers[?name==\`api\`].exitCode | [0]' --output text)
if [ "$CODE" != "0" ]; then
  echo "Migration failed with exit code $CODE; not deploying." >&2
  exit 1
fi`,
      },
      {
        title: 'EC2 capacity: an Auto Scaling group behind a capacity provider (bash)',
        language: 'bash',
        source: `cat > capacity.tf <<'EOF'
resource "aws_autoscaling_group" "ecs" {
  name                  = "shop-ecs"
  vpc_zone_identifier   = [aws_subnet.private_a.id, aws_subnet.private_b.id]
  min_size              = 2
  max_size              = 10
  protect_from_scale_in = true # ECS decides which instances are empty enough to remove

  launch_template {
    id      = aws_launch_template.ecs.id # ECS-optimized AMI, m5.large, user data joins cluster "shop"
    version = "$Latest"
  }

  tag {
    key                 = "AmazonECSManaged"
    value               = "true"
    propagate_at_launch = true
  }
}

resource "aws_ecs_capacity_provider" "ec2" {
  name = "shop-ec2"
  auto_scaling_group_provider {
    auto_scaling_group_arn         = aws_autoscaling_group.ecs.arn
    managed_termination_protection = "ENABLED"
    managed_scaling {
      status          = "ENABLED"
      target_capacity = 100 # keep the instances full; lower it to keep spare room
    }
  }
}

resource "aws_ecs_cluster_capacity_providers" "shop" {
  cluster_name       = aws_ecs_cluster.shop.name
  capacity_providers = [aws_ecs_capacity_provider.ec2.name]
  default_capacity_provider_strategy {
    capacity_provider = aws_ecs_capacity_provider.ec2.name
    base              = 0
    weight            = 1
  }
}
EOF`,
      },
      {
        title: 'How many instances, and what it costs',
        language: 'javascript',
        source: `// How many 0.5 vCPU, 1 GB tasks fit on one m5.large (2 vCPU, 8 GiB)?
function tasksPerInstance(trunking) {
  const byCpu = Math.floor(2 / 0.5) // 4
  const byMemory = Math.floor(7 / 1) // about 7 GB left after the OS and the ECS agent
  const byEni = trunking ? 10 : 2 // awsvpc: one network card per task; the instance keeps one of its 3
  return Math.min(byCpu, byMemory, byEni)
}

// At least one instance per zone, then enough for the tasks.
const instances = (tasks, perInstance, zones = 2) => Math.max(zones, Math.ceil(tasks / perInstance))

const HOURS = 730
const fargateMonth = (tasks) => tasks * (0.5 * 0.04048 + 1 * 0.004445) * HOURS
const ec2Month = (tasks, trunking) => instances(tasks, tasksPerInstance(trunking)) * 0.096 * HOURS

console.log(fargateMonth(20).toFixed(2)) // 360.40
console.log(ec2Month(20, false).toFixed(2)) // 700.80: 10 instances, each held to 2 tasks by network cards
console.log(ec2Month(20, true).toFixed(2)) // 350.40: 5 instances, now held to 4 tasks by CPU`,
        versions: [
          {
            language: 'java',
            source: `public class EcsCapacity {
  // How many 0.5 vCPU, 1 GB tasks fit on one m5.large (2 vCPU, 8 GiB)?
  static int tasksPerInstance(boolean trunking) {
    int byCpu = (int) Math.floor(2 / 0.5); // 4
    int byMemory = 7; // about 7 GB left after the OS and the ECS agent
    int byEni = trunking ? 10 : 2; // awsvpc: one network card per task; the instance keeps one of its 3
    return Math.min(byCpu, Math.min(byMemory, byEni));
  }

  // At least one instance per zone, then enough for the tasks.
  static int instances(int tasks, int perInstance) {
    return Math.max(2, (int) Math.ceil((double) tasks / perInstance));
  }

  public static void main(String[] args) {
    double hours = 730;
    double fargate = 20 * (0.5 * 0.04048 + 1 * 0.004445) * hours;
    double ec2 = instances(20, tasksPerInstance(false)) * 0.096 * hours;
    double trunked = instances(20, tasksPerInstance(true)) * 0.096 * hours;
    System.out.printf("%.2f %.2f %.2f%n", fargate, ec2, trunked); // 360.40 700.80 350.40
  }
}`,
          },
        ],
      },
    ],
    related: ['ECS on Fargate', 'AWS VPC networking', 'Application Load Balancer', 'Full-stack app on ECS', 'Scaling on AWS', 'IAM'],
  },
  simulator,
}
