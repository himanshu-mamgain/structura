import { type Markdown, parseMarkdown } from '../learn/markdown'
import type { AreaId } from '../topics/areas'

// Study guides: long, hands-on study notes built from practical work, organised in chapters
// (##) and subchapters (###), with every command and its real output, Mermaid diagrams, a
// "what real AWS does vs the emulator" split, interview Q&As after each chapter and a
// revision cheat sheet at the end. Each guide is src/guides/<id>.md, listed in GUIDES below.
// A guide is its own chunk, loaded when it opens.

export interface GuideMeta {
  id: string
  title: string
  blurb: string
  area: AreaId
  /** Topics the guide goes deeper on; their Read mode links to it. */
  topics: string[]
  /** YYYY-MM-DD the guide was last changed. */
  updated: string
}

/** Newest first. */
export const GUIDES: GuideMeta[] = [
  {
    id: 'aws-ec2-lab',
    title: 'AWS EC2 Hands-On: Key Pairs, SSH, Security Groups, Purchase Options, Instance Types, EBS and Network Protocols',
    blurb: 'From a first real EC2 session: key pairs, SSH in depth (how it works, ssh -i, -v, -L, -J, scp, ssh-keygen, hardening, and why it fails), user data to install Apache at first boot, security groups in depth with a web-app example, every way to pay for EC2 including Spot and its 2-minute warning, instance types and T-instance CPU credits, EBS network storage vs the physical instance store (volume types, snapshots, mounting and growing a disk), and TCP, UDP, ports, TLS and reading ss -tlnp, with interview questions after every chapter.',
    area: 'infra',
    topics: ['aws-vpc', 'osi-model', 'aws-basics', 'aws-iam', 'aws-alb', 'scaling-aws'],
    updated: '2027-01-01',
  },
  {
    id: 'linux-os-fundamentals',
    title: 'Linux and Operating System Fundamentals for DevOps',
    blurb: 'From study notes: the kernel, Unix, GNU and distributions, terminal vs shell vs Bash, the file tree and permissions, processes, threads and scheduling, virtual memory and the OOM killer, systemd, Nginx and cron, and shell scripting (arguments, tests, strings, exit codes, functions, debugging), with interview questions after every chapter.',
    area: 'infra',
    topics: ['processes-threads', 'docker-vs-vm', 'load-balancer'],
    updated: '2026-12-25',
  },
  {
    id: 'devops-foundations',
    title: 'DevOps Foundations in Two Weeks: Linux, Bash, Networking, Git, Docker and a First Pipeline',
    blurb: 'A day-by-day plan for a backend developer moving into DevOps: the Linux terminal, permissions, systemd and logs, networking commands, Bash with cron, Git, Docker layers and compose, and a GitHub Actions pipeline, with interview questions after every chapter.',
    area: 'infra',
    topics: ['docker-vs-vm', 'osi-model', 'aws-vpc', 'ecs-deploy', 'terraform-basics', 'metrics-monitoring'],
    updated: '2026-12-25',
  },
  {
    id: 'java-interview',
    title: 'Java for Backend Interviews: From Node.js to Product-Company Ready',
    blurb: 'An 8-week path for a Node.js developer: core Java, collections and HashMap internals, concurrency, the JVM, Spring Boot, JPA and microservices, with ⭐ interview questions after every chapter.',
    area: 'development',
    topics: ['processes-threads', 'isolation-levels', 'clean-architecture', 'monolith-microservices', 'circuit-breaker', 'distributed-cache'],
    updated: '2026-12-22',
  },
  {
    id: 'ecs-floci-lab',
    title: 'AWS ECS Hands-On Lab: From a Docker Image to a Self-Healing Fargate Service',
    blurb: 'A real lab on a local AWS emulator: ECR, clusters, task definitions, run-task, services, self-healing, scaling and the awsvpc port lesson, with every command and output.',
    area: 'infra',
    topics: ['aws-ecs-fargate', 'ecs-deploy', 'aws-vpc', 'aws-alb', 'docker-vs-vm'],
    updated: '2026-12-20',
  },
]

const files = import.meta.glob<string>('./*.md', { query: '?raw', import: 'default' })

export const guideMeta = (id: string | null | undefined) => GUIDES.find((g) => g.id === id)

export const studyGuidesFor = (topicId: string) => GUIDES.filter((g) => g.topics.includes(topicId))

export async function loadGuide(id: string): Promise<Markdown | null> {
  const load = files[`./${id}.md`]
  return load ? parseMarkdown(await load()) : null
}
