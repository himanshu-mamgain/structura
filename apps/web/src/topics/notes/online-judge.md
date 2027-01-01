# Online Judge (LeetCode): Running Strangers' Code Safely

> 💡 **TL;DR**: An **online judge** is a website where you write code for a problem, press Submit, and get a **verdict** (Accepted, Wrong Answer, Time Limit Exceeded…) a few seconds later. LeetCode and Codeforces are online judges. To give the verdict, the site **runs code written by strangers on its own machines**, against **hidden test cases** (inputs and expected outputs the user must never see). That is dangerous, so the design has one rule above all others: every submission is an attack until proven otherwise. The site saves the code and answers at once, puts a small **job** on a **queue** (a line of work waiting for a free worker), and **judge workers** (machines that take jobs) run each job inside a **sandbox** (a locked box with hard limits on time, memory, processes, system calls and network). A contest adds a spike of traffic and a **leaderboard** (a live ranking of people by score).

## What an online judge is, and the problem it solves

You open "Two Sum", write a solution in Python and press Submit. Two seconds later the page says "Accepted, 120 ms, 18 MB". What really happened is that a program nobody had reviewed ran on a server of the site, and its answers were compared with the answers in a secret file.

Without a judge you would have two bad choices. You could run the code in your own browser, but then a cheater edits the check and the site cannot rank anyone. Or you could run the code on the web server itself, which works until somebody submits a program that deletes files, reads the database password or uses all the memory. A judge solves this with a separate fleet of workers and a sandbox around every run.

Three things make it different from a normal web app:

1. **The code is hostile.** It may loop forever, allocate 2 GB (gigabytes), start thousands of processes (a **fork bomb**), or try to read your secrets and call your internal servers.
2. **Running is slow.** Compiling and running 40 tests takes seconds, not milliseconds, so it cannot happen inside the web request.
3. **Traffic is spiky.** A normal day is about 12 submissions a second. The first minute of a contest can send 200 a second.

## At a glance

| Question | Short answer |
|---|---|
| What does the user get? | A verdict, the slowest test time (in milliseconds, ms) and the peak memory (in megabytes, MB) |
| Where does the code run? | Not in the web request: on judge workers, from a queue |
| How is it made safe? | A sandbox: container, cgroup limits, seccomp filter, no network, a fresh one per run |
| How are tests kept secret? | Stored apart from the code, loaded only when the run starts, hidden tests show no input |
| How does the page get the result? | It polls once a second (or listens to a server-sent event) until the status is Done |
| What if a worker dies? | The queue shows the job again after a timeout, and another worker takes it |
| How is the contest ranking kept? | A Redis sorted set with one score per user |
| What breaks first? | The workers at a contest start; the fix is a queue plus autoscaling |

## The pieces

| Piece | What it is | What it does |
|---|---|---|
| Candidate | The learner's browser | Sends code, polls for the verdict |
| API Server | A stateless web service | Checks size and rate limits, saves the submission, enqueues a job |
| Problem DB | A relational database | Problem text, time limit, memory limit, current tests version |
| Submission DB | A relational database | Every submission: code, status, verdict, time, memory |
| Submission Queue | A message queue (see [Distributed Message Queue](/?topic=message-queue&read)) | Holds jobs; hides a taken job for a while and redelivers it if the worker dies |
| Judge Workers | Stateless machines | Pull a job, run it in a sandbox, write the verdict |
| Sandbox | A container with limits | Runs one submission, then is thrown away |
| Test Case Store | Object storage (files by name) | Keeps each problem's input and expected output files, by version |
| Leaderboard | A Redis sorted set | Keeps each contest user's score so ranks are fast |

## How it works underneath

### From Submit to verdict

Follow one submission, number 8841207: C++ code for "Two Sum", 412 bytes long.

| Step | Where | What happens |
|---|---|---|
| 1 | API Server | Checks the size is under 64 KB (kilobytes) and the user is under the rate limit, then inserts a row with status `Queued` |
| 2 | API Server | Answers `202 Accepted` with `{ "submission_id": 8841207 }` in a few milliseconds |
| 3 | Submission Queue | Gets a tiny job: the ids and the language. The code stays in the database, so the queue stays small |
| 4 | Candidate | Calls `GET /v1/submissions/8841207` every second and sees `Queued` |
| 5 | Judge Worker | Takes the job. It does not delete it: the queue hides it for 60 s (the **visibility timeout**) |
| 6 | Judge Worker | Reads the code, loads the 40 tests (cached on its disk by version), starts a sandbox |
| 7 | Sandbox | Compiles, then runs test 1, test 2… each in a fresh process, with limits |
| 8 | Judge Worker | Writes `Accepted, 120 ms, 18 MB`, then deletes the job |
| 9 | Candidate | The next poll sees `Done` and shows the verdict |

If the worker dies in step 7, nobody deletes the job. After 60 s it reappears and another worker judges it again. Judging the same code twice gives the same verdict, so a repeat is harmless. This is **at-least-once** delivery.

### The verdicts

| Verdict | Meaning | Typical cause |
|---|---|---|
| Accepted | Every test matched within the limits | A correct, fast solution |
| Wrong Answer | The output differs on some test | A missed edge case, such as n = 1 |
| Time Limit Exceeded | The program ran longer than the limit | A slow algorithm, or an infinite loop |
| Memory Limit Exceeded | The program used more than the limit | A huge array |
| Runtime Error | The program crashed or was killed | Division by zero, a blocked system call, a failed fork |
| Compile Error | The code did not compile | A missing bracket |
| System Error | The judge itself failed | A bug or an attack on the judge, never the candidate's fault |

The worker stops at the first failing test (**fail fast**). That saves time and also leaks less about the hidden tests.

### The sandbox: why one layer is not enough

A **container** is a way to give a program its own view of the machine: its own files, its own list of processes, its own network name. It is not a separate computer: all containers share one **kernel** (the core of the operating system, which handles memory, processes and system calls). So a container alone stops very little.

| Layer | What it stops | What it lets through |
|---|---|---|
| Plain process | Nothing | Everything: the code runs as the worker's own user |
| Container only | Reading the worker's files | Memory hogs, fork bombs, any system call, the whole network |
| **cgroup** limits (control groups: a Linux feature that caps a group of processes) | Using more than 256 MB, more than 1 CPU core, more than 64 processes | System calls and the network |
| **seccomp** (secure computing: a kernel filter that lists the system calls a program may make) | Opening files outside the allowed folder, `connect`, `ptrace`, `mount` | Nothing a normal program needs |
| No network | Calling the internet or internal services, such as the cloud metadata address `169.254.169.254`, where a cloud machine's temporary keys live | Nothing: a solution only reads input and prints output |
| Unprivileged user, read-only files | Writing to the system, escalating to root | A small scratch folder, 16 MB |

For the most hostile settings (a public contest with prizes), add one more wall: **gVisor** (a program that stands between the code and the real kernel and answers system calls itself) or a **microVM** (a tiny virtual machine, started in about 125 ms, for example with Firecracker). The cost is a little speed; the gain is that a kernel bug in the real machine is not enough to escape.

The simulator above shows this with three attacks on three sandbox levels. A 2 GB allocation, a fork bomb and a read of `/etc/passwd` plus a call to the metadata address are all **Runtime Error** or **Memory Limit Exceeded** with the full sandbox, and a **System Error** (with real damage) without it.

### Time limits: CPU time and wall-clock time

Two clocks matter. **CPU time** counts only the seconds the program is really computing. **Wall-clock time** is the real time on a wall clock, including time spent waiting. A program that calls `sleep(100)` uses almost no CPU time, so a CPU limit alone would never stop it. A wall-clock limit of 2 times the CPU limit does.

Languages differ in speed, so the limit differs too. In this note's example: C++ gets 1,000 ms, Java 2,000 ms and Python 3,000 ms for the same problem. The reference solution takes 120 ms in C++, 210 ms in Java (which includes the Java virtual machine (JVM) starting up) and 1,450 ms in Python. A Python solution that takes 1,450 ms passes. An O(n²) solution (two nested loops, 100,000 × 100,000 = 10 billion steps) fails in every language.

### Hidden tests

Each problem has about 40 test cases: a few **samples** (shown to the user) and the rest **hidden**. Rules that keep them safe:

- Store them in object storage by `problem_id` and `version`, never inside the submission or the sandbox image.
- Each worker caches them on its local disk by version. When the author edits the tests, `version` goes from 7 to 8 and the caches refresh themselves.
- Only a sample test shows its input and expected output on a failure. For a hidden test the page shows just "failed on test 17".
- Compare output token by token, so a trailing space or a missing last newline is not Wrong Answer. Some problems have many right answers (any valid path), and those need a **checker** (a small program that decides if an answer is valid) instead of a plain comparison.

### The contest leaderboard

A **contest** is a timed event where everyone solves the same problems. The common rule (used by the International Collegiate Programming Contest (ICPC)) is: more problems solved ranks higher; ties are broken by less **penalty**. Penalty is the minute of each accepted solution plus 20 minutes for each earlier wrong try on that problem.

Worked example. Dana has solved 2 problems with 94 penalty minutes. At minute 47 she gets the third one Accepted, after 2 wrong tries:

- This problem's penalty: 47 + 2 × 20 = 87 minutes.
- New totals: 3 solved, 94 + 87 = 181 penalty minutes.
- One score that sorts everything: solved × 1,000,000 − penalty. Before: 2 × 1,000,000 − 94 = 1,999,906. After: 3 × 1,000,000 − 181 = 2,999,819.

Redis keeps scores in a **sorted set** (a collection that stays ordered by score). `ZADD contest:42 2999819 user:7731` stores it, and `ZREVRANK` gives Dana's rank, both in O(log n) time. For 20k people that is microseconds, so the cost is not the sorted set but the millions of page refreshes. Cache the top 100 for 1 to 2 seconds. The `contest_scores` table can rebuild the set if Redis is lost. See [Real-time Leaderboard](/?topic=leaderboard&read).

## Real code

The worker pulls a job, compiles, runs each test with limits, and stops at the first failure. `visibilityS: 60` is the visibility timeout. `wallMs` is twice `cpuMs`, and `memMb: 256` is the memory cap. The job is deleted last, so a crash leaves it in the queue.

```javascript
async function judgeOne(queue, db, tests, sandbox) {
  const job = await queue.receive({ visibilityS: 60 })
  const sub = await db.getSubmission(job.submissionId)
  const cases = await tests.load(sub.problemId)

  const build = await sandbox.compile(sub.language, sub.source, { cpuMs: 10000 })
  if (!build.ok) return finish(db, queue, job, { verdict: 'Compile Error', log: build.stderr })

  let slowest = 0
  for (const t of cases) {
    const r = await sandbox.run(build.binary, t.input, { cpuMs: sub.limitMs, wallMs: sub.limitMs * 2, memMb: 256 })
    if (r.killedBy === 'cpu' || r.killedBy === 'wall') return finish(db, queue, job, { verdict: 'Time Limit Exceeded', test: t.n })
    if (r.killedBy === 'memory') return finish(db, queue, job, { verdict: 'Memory Limit Exceeded', test: t.n })
    if (r.exitCode !== 0) return finish(db, queue, job, { verdict: 'Runtime Error', test: t.n })
    if (!sameOutput(r.stdout, t.expected)) return finish(db, queue, job, { verdict: 'Wrong Answer', test: t.n })
    slowest = Math.max(slowest, r.cpuMs)
  }
  return finish(db, queue, job, { verdict: 'Accepted', timeMs: slowest })
}
```

The next command starts one locked container. Each flag closes one door: `--network none` removes the network, `--memory 256m` and `--memory-swap 256m` cap memory with no swap (so no slow spill to disk), `--cpus 1` gives one core, `--pids-limit 64` stops fork bombs, `--read-only` with a 16 MB `--tmpfs` leaves only a small scratch folder, `--cap-drop ALL` removes special powers, and `--user 65534` runs as "nobody" instead of root.

```bash
docker run --rm --network none --memory 256m --memory-swap 256m --cpus 1 --pids-limit 64 \
  --read-only --tmpfs /tmp:size=16m --cap-drop ALL --security-opt no-new-privileges \
  --security-opt seccomp=judge-seccomp.json --user 65534:65534 \
  -v /var/judge/run/8841207:/work:ro judge-cpp:13 timeout 1 /work/solution < input.txt > output.txt
```

## Capacity: size for the contest start

Numbers for a C++ submission that passes, on one **slot** (one sandbox running at a time):

| Quantity | Calculation | Result |
|---|---|---|
| Average test time | 120 ms × 0.25 (most tests are small) | 30 ms |
| One test, with process start | 30 ms + 50 ms | 80 ms |
| One submission | compile 2.0 s + 40 × 0.08 s (the sim also counts the slowest test, 5.3 s) | about 5.3 s |
| One slot does | 60 s ÷ 5.3 s | about 11.3 a minute |
| A normal day | 1 million a day ÷ 86,400 s ≈ 11.6 a second × 5.3 s | about 61 slots busy |
| A contest start | 200 a second × 5.3 s | about 1,060 slots busy |
| Machines | 1,060 slots ÷ 8 slots per machine | about 130 machines |

So the contest start needs about 17 times the workers of a normal day, for a few minutes. Paying for 130 machines all day would waste money. Use a queue so the spike waits, and **autoscale** (add machines automatically) on queue length or on the age of the oldest job. Starting a machine takes minutes, so keep a **warm pool** (a few machines already running) and scale up before the contest begins.

## How to choose

| Question | Choose | Why |
|---|---|---|
| Run in the request or from a queue? | Queue | Running takes seconds; spikes need a buffer |
| Container, gVisor or microVM? | Container + cgroups + seccomp for most; gVisor or microVM for prize contests | More isolation costs a little speed |
| Poll or push the verdict? | Poll every 1 s first | Simple; switch to server-sent events if polling load hurts |
| One queue or several? | Several: run-samples, submissions, contest | A contest cannot starve ordinary users |
| Stop at first failure or run all tests? | Stop at first | Faster; leaks less |
| Fixed fleet or autoscaled? | Autoscaled plus a warm pool | Contest spikes are about 17 times the average |
| Real-time ranks from SQL or Redis? | Redis sorted set, SQL as backup | Rank reads are constant-time-ish and fast |

## ⚠️ Critical Mistakes

- **Running the code in the web server's process or a plain subprocess.** One `os.system("rm -rf /")` ends the day. Always use a sandbox.
- **A container with no limits.** It hides files but not memory, processes or network. Add cgroups, seccomp and `--network none`.
- **Only a CPU time limit.** `sleep(100)` passes it. Add a wall-clock limit.
- **Reusing a sandbox between submissions.** A leftover file or process helps the next run, or leaks the previous user's code. Use a fresh one each time.
- **Retrying a crashing job forever.** One poison submission takes down worker after worker. Cap attempts at 3, then move it to a dead-letter queue and mark System Error.
- **Showing hidden test input on failure.** Users will copy the tests and hard-code the answers. Show only samples.
- **Judging timing on a noisy machine.** The same code takes 120 ms or 180 ms depending on the neighbours. Use dedicated cores, and repeat a borderline Time Limit Exceeded once.
- **Sizing for the average day.** The contest start is about 17 times the average, and that is when everyone is watching.

## Interview Q&As

**Q: Design an Online Coding Judge** ([Whatnot, PracHub](https://prachub.com/interview-questions/design-an-online-coding-judge))

A: The page frames it as distributed architecture, API and data model, sandboxed execution and artifact storage. Start with requirements: submit code in several languages, get a verdict, run untrusted code safely. Then draw this note's flow: API Server saves the code as Queued and returns an id; a queue holds a small job; judge workers pull it, run it in a sandbox against hidden tests from object storage, and write the verdict; the page polls. Give the API (`POST /problems/{slug}/submissions`, `GET /submissions/{id}`) and the tables `problems`, `test_cases`, `submissions`. Say this in the interview: "Never run code in the request; the queue gives a fast answer, absorbs spikes and lets workers scale alone."

**Q: Design an Online Judge and Live Comments** ([Meta, PracHub](https://prachub.com/interview-questions/design-an-online-judge-and-live-comments))

A: The prompt asks for execution sandboxing, multi-language evaluation, worker scheduling and test-case management. Cover those four in order. Sandbox: container, cgroups, seccomp, no network, a fresh one per run. Languages: one container image per language with its own compile and run command and its own time limit (C++ 1 s, Java 2 s, Python 3 s in this note's example). Scheduling: separate queues and autoscaling on queue age. Test cases: versioned objects, cached on workers. For the live comments part (I could not open the full page, so I am answering the general idea), treat comments as a small chat: a WebSocket or server-sent-event connection per viewer, a pub/sub channel per problem or contest, and a recent-comments list in Redis. See [Scaling WebSockets](/?topic=websocket-scaling&read).

**Q: Design coding platform leaderboard system** ([Meta, PracHub](https://prachub.com/interview-questions/design-coding-platform-leaderboard-system))

A: The page adds a live global leaderboard to the judge and asks about test-case storage, execution orchestration and message-queue fault tolerance. Use the score formula above (solved × 1 million − penalty) in a Redis sorted set; update it only on Accepted, from the worker, after the verdict is saved. Fault tolerance: the queue's visibility timeout redelivers lost jobs; verdict writes are repeatable; a dead-letter queue catches poison jobs. If the leaderboard update fails after the verdict is saved, a repair job rebuilds from `contest_scores`. Say this: "The database is the truth, Redis is a fast copy that can be rebuilt."

**Q: Design an online coding platform** ([Meta, PracHub](https://prachub.com/interview-questions/design-an-online-coding-platform), a close variant)

A: Same shape with a wider scope: problem pages, accounts, submissions, contests. Keep the first five minutes on requirements and numbers (1 million submissions a day is about 12 a second, a contest start is 200 a second), then the judge pipeline, then the extras. Put the problem statements behind a CDN (content delivery network) since they are read far more than written, and keep the judge path separate from the website so a flood of page views cannot slow judging.

**Q: How do you stop a fork bomb, a memory hog and a program that reads your secrets?**

A: Three different limits. A fork bomb hits `pids.max` (64 processes) in the cgroup, and the next `fork` fails. A memory hog hits the 256 MB cgroup limit and the kernel kills it, which we report as Memory Limit Exceeded; swap is off so it cannot slow the machine. Secrets: no network (so the metadata address is unreachable), a seccomp filter that refuses `open` outside the allowed folder, an unprivileged user, and no secrets mounted into the sandbox at all. Say this: "Each attack has its own limit, and the sandbox holds nothing worth stealing."

**Q: What breaks at 10 times the load, and what do you do?**

A: The workers, first. The queue grows, so verdicts get slower, which is safe. Watch the age of the oldest job, not just the length. Scale out workers, keep a warm pool, give contest and ordinary traffic separate queues, and if you still fall behind, run fewer tests for "Run" (samples only) and shed load with a clear message. The database is rarely first: a submission is one insert and one update.

**Q: How do you make timing fair?**

A: Run on dedicated cores with fixed CPU frequency, one sandbox per core, and measure CPU time rather than wall time. Give a margin (most judges accept up to 1.5 times the reference time) and repeat a borderline Time Limit Exceeded once. Different languages get different limits. Never promise timing to the millisecond.

**Q: How would you test it?**

A: Keep a set of hostile programs (infinite loop, sleep, fork bomb, 2 GB array, file read, network call, a huge output, a program that closes its output early) and check each gets the right verdict and that the worker stays healthy afterwards. Add golden submissions with known verdicts per problem, and run them again whenever the tests or the sandbox image change.

## Related topics

- [Distributed Message Queue](/?topic=message-queue&read): the Submission Queue, the visibility timeout and dead-letter queues.
- [Real-time Leaderboard](/?topic=leaderboard&read): the sorted set behind contest ranks.
- [Rate Limiter](/?topic=rate-limiter&read): limiting submissions per user.
- [Retries and Backoff](/?topic=retry-backoff&read): redelivering jobs and capping attempts.
- [Docker vs VM](/?topic=docker-vs-vm&read): what a container shares with the machine.
- [Distributed Job Scheduler](/?topic=job-scheduler&read): another system that runs queued work on a fleet.
- [Webhook Delivery](/?topic=webhook-delivery&read): another system that protects itself from a customer's code and servers.

## Sources

- PracHub candidate reports (linked in the questions above): Whatnot and Meta.
- Docker documentation: [Run containers with resource constraints](https://docs.docker.com/engine/containers/resource_constraints/) (`--memory`, `--cpus`, `--pids-limit`) and [Seccomp security profiles](https://docs.docker.com/engine/security/seccomp/).
- Linux kernel documentation: [Control Group v2](https://docs.kernel.org/admin-guide/cgroup-v2.html).
- gVisor: [What is gVisor?](https://gvisor.dev/docs/)
- Judge0, an open-source judge: [github.com/judge0/judge0](https://github.com/judge0/judge0)
- Redis documentation: [Sorted sets](https://redis.io/docs/latest/develop/data-types/sorted-sets/).
- Every figure in the worked examples (limits, run times, penalties) is an example computed in this note, not a measurement from a real site.

## Why This Matters

"Design LeetCode" is a favourite because it forces the one question most designs skip: what if the user is the attacker? Running untrusted code touches operating systems (limits, system calls), queues (retries, poison jobs), storage (hidden tests), capacity planning (the contest spike) and ranking (sorted sets) in one small system. If you can explain why a plain container is not enough, why the queue sits in front of the workers, and why the leaderboard is a rebuildable copy, you have shown the habits interviewers look for: put limits on everything, and size for the peak.
