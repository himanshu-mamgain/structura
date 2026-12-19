import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'Build it in order',
      text: 'Deploying on ECS is a chain: network, firewalls, front door, image, recipe, capacity, service, scaling. Each piece needs the one before it. Learn the order and every interview question has a place to hang.',
      focus: ['Internet Gateway', 'Application Load Balancer', 'Task Definition', 'ECS Service'],
      remember: 'Network, firewalls, front door, image, recipe, capacity, service, scaling.',
    },
    {
      title: 'Public and private subnets',
      text: 'A subnet is public only because its route table sends 0.0.0.0/0 to the Internet Gateway. The load balancer and NAT gateway live there. The app tasks and the database live in private subnets that nobody outside can reach.',
      focus: ['Internet Gateway', 'Application Load Balancer', 'App Task', 'RDS Database'],
      example: 'public-a   10.0.0.0/24   0.0.0.0/0 → igw\nprivate-a  10.0.10.0/24  0.0.0.0/0 → nat-a\n256 − 5 reserved = 251 usable addresses each',
    },
    {
      title: 'The NAT gateway: out, never in',
      text: 'Tasks in private subnets still need to call out, for example to a payment API. The NAT gateway swaps their private address for its public one on the way out. A connection that starts outside has nowhere to go.',
      focus: ['App Task', 'NAT Gateway', 'Internet Gateway'],
      example: '2 gateways × $0.045 × 730 hours = $65.70 a month, before traffic',
    },
    {
      title: 'Security groups, chained',
      text: 'A security group is a firewall on each network card. Name other groups, not addresses: the load balancer takes 443 from anyone, the app takes 3000 only from the load balancer, the database takes 5432 only from the app.',
      focus: ['Application Load Balancer', 'Port Allowed?', 'App Task', 'RDS Database'],
      example: 'alb-sg  443  from 0.0.0.0/0\napp-sg  3000 from alb-sg\ndb-sg   5432 from app-sg',
      remember: 'Security groups are stateful: allow the request, and the reply is allowed too.',
    },
    {
      title: 'Image and recipe',
      text: 'The pipeline tags the image with the Git commit and pushes it to ECR. The task definition is the recipe: image, CPU, memory, port, secrets, logs and two roles. Each change is a new numbered revision.',
      focus: ['GitHub Actions', 'ECR Repository', 'Task Definition'],
      example: '"cpu": "512"  → 0.5 vCPU (1,024 units = 1 vCPU)\n"memory": "1024" → 1 GB\n"networkMode": "awsvpc" → one network card per task',
    },
    {
      title: 'Fargate has no Auto Scaling group',
      text: 'On Fargate, AWS supplies the machines, so there are no instances and no Auto Scaling group. You only scale tasks. On EC2, an Auto Scaling group keeps instances running, and a capacity provider lets ECS grow it.',
      focus: ['ECS Service', 'Fargate or EC2?', 'Auto Scaling Group'],
      example: 'One 0.5 vCPU, 1 GB task on Fargate:\n0.5 × $0.04048 + 1 × $0.004445 = $0.024685 an hour ≈ $18.02 a month',
    },
    {
      title: 'Network cards limit EC2',
      text: 'With awsvpc, each task needs its own network card. An m5.large has 3 and keeps one, so it fits only 2 tasks, even with CPU to spare. Tasks wait in PROVISIONING. ENI trunking raises the limit to 10.',
      focus: ['Auto Scaling Group', 'App Task'],
      example: 'by CPU: 2 ÷ 0.5 = 4\nby network cards: 3 − 1 = 2\nfits: the smaller, 2',
    },
    {
      title: 'Deploy with no downtime',
      text: 'With minimum healthy 100% and maximum 200%, ECS starts the new tasks beside the old ones. Only when they pass the load balancer\'s health check are the old ones drained and stopped. The circuit breaker rolls back a version that keeps failing.',
      focus: ['ECS Service', 'App Task', 'Application Load Balancer'],
    },
    {
      title: 'One-off tasks',
      text: 'A migration is not a service. Run one copy of the new revision with run-task and a different command. Wait for it to stop, then read its exit code. Only 0 lets the deploy go on.',
      focus: ['GitHub Actions', 'One-off Task (migrate)', 'RDS Database', 'CloudWatch Logs'],
      example: 'run-task --count 1 --overrides command=["npm","run","migrate"]\nwait tasks-stopped\ncontainers[0].exitCode → 0 → update-service',
      remember: 'run-task returning means "accepted", not "finished".',
    },
    {
      title: 'Scheduled jobs',
      text: 'For a nightly job, EventBridge Scheduler calls RunTask on a cron schedule, in your own time zone. The task runs, exits and stops costing money. Make it safe to run twice, because a retry can repeat it.',
      focus: ['EventBridge Scheduler', 'One-off Task (migrate)'],
      example: 'cron(0 2 * * ? *) in Asia/Kolkata → 02:00 India time\n10 minutes × 30 nights ≈ $0.12 a month',
    },
  ],
  quiz: [
    {
      question: 'Your service runs on Fargate and traffic doubles. What scales?',
      options: ['The Auto Scaling group adds instances', 'Service auto scaling raises the number of tasks', 'The NAT gateway adds tasks', 'Nothing: Fargate cannot scale'],
      answer: 1,
      why: 'On Fargate there are no instances and no Auto Scaling group. You scale tasks, and AWS finds room for them.',
    },
    {
      question: 'How should the pipeline run a database migration?',
      options: ['In every task\'s start command', 'Through ECS Exec on a running task', 'As one one-off task before update-service, checking its exit code', 'After the deploy, by hand'],
      answer: 2,
      why: 'One copy runs once, and a non-zero exit code stops the release while the old version keeps serving.',
    },
    {
      question: 'On EC2, tasks wait in PROVISIONING although every instance has free CPU. The likely cause?',
      options: ['The task role is missing a permission', 'The ALB has no listener', 'The image tag is latest', 'No instance has a free network card for another awsvpc task'],
      answer: 3,
      why: 'Each awsvpc task needs its own network card, and an m5.large fits only 2 without ENI trunking.',
    },
  ],
}

export default lesson
