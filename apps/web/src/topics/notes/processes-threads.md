# Processes, Threads and the OS

> 💡 **TL;DR**: The **operating system** (OS) is the program that shares one computer between many programs. When you start your server, the OS makes a **process**: a running program with its own private memory, its own open files and at least one thread. A **thread** is one line of execution inside a process: it has its own stack and registers, but it shares the process's memory with the other threads. The **scheduler** gives the CPU cores to threads in short turns, and moving a core from one thread to another is a **context switch**. Threads are cheap and share data directly, so they need **locks**, and two locks taken in opposite orders can **deadlock**. Processes share nothing by default, so they are safer but talk more slowly. For waiting work (**I/O-bound**) one event loop thread can serve thousands of requests; for computing work (**CPU-bound**) you want one thread or process per core.

## At a glance

| Question | Process | Thread |
|---|---|---|
| What it is | A running program with its own memory | One line of execution inside a process |
| Memory | Its own address space; can't see another process's | Shares the heap, code and open files with its process's other threads |
| Own per unit | Page table, file descriptors, at least one thread | A stack, CPU registers, a program counter |
| Cost to start | Higher: a new address space (`fork()` copies pages only when written) | Lower: a stack and a kernel record |
| Context switch | Dearer: also swaps the page table, so cached address translations go cold | Cheaper: same address space |
| Talking to others | Pipes, sockets, shared memory, a database | Read and write the same variables (with a lock) |
| If it crashes | Only that process dies | The whole process dies, every thread with it |
| Good for | Isolation, crash safety, using every core in single-threaded languages | Sharing data fast, many waiting tasks in Java or Go |

## What an operating system, a process and a thread are

A **program** is a file on disk: instructions that do nothing until they run. The **operating system** (OS) is the software that runs programs and shares the computer between them: the CPU cores, the memory, the disk and the network. Its core is the **kernel**: the part that runs with full control of the hardware. Your code can't touch the hardware itself; it asks the kernel through a **system call** (a request such as `read`, `write`, `accept` or `fork`).

A **process** is a program that is running. When you type `node server.js`, the kernel:

1. Gives it a **process ID** (PID): a number such as 4127.
2. Gives it its own **address space**: a private range of memory addresses for its code, its data, its heap and its stacks.
3. Gives it a table of **file descriptors**: small numbers (0, 1, 2, 12 …) that stand for its open files and network connections.
4. Starts one **thread** in it, at the program's first instruction.

The kernel keeps all of this in a record per process, often called the **process control block** (PCB). On Linux the record is a `task_struct`.

A **thread** is one line of execution: a place in the code (the **program counter**), the values in the CPU's **registers** (tiny, very fast storage slots inside the CPU), and a **stack** (memory for the function calls in progress and their local variables). A process can start more threads. They all run in the same address space, so they see the same heap, the same global variables and the same open connections. Each still has its own stack and registers.

Without threads, a program can do only one thing at a time. Without separate processes, one buggy program could overwrite the memory of every other program on the machine.

## How memory is kept apart: virtual memory

Every process thinks it has the whole memory to itself, starting at the same addresses. That is **virtual memory**: the addresses a program uses are not the real chip addresses.

- Memory is split into **pages** of 4 KB (on x86-64 and most ARM servers).
- Each process has a **page table**: a map from its virtual pages to real pages of RAM, called **frames**.
- On every memory access, the **memory management unit** (MMU), a part of the CPU, looks up the page table to find the real address.
- Looking up the page table on every access would be slow, so the CPU keeps recent translations in the **translation lookaside buffer** (TLB): a small cache of "virtual page → frame" pairs.

Two processes can both use address `0x7ffd1000`, and their page tables send it to different frames. Process A has no entry pointing at process B's frames, so it can't read them. That is the isolation between processes.

A **page fault** happens when a process touches a page that isn't mapped to a frame right now. It is often normal:

- **Minor fault**: the page is in RAM but not yet in this page table (a page just allocated, or shared). The kernel adds the entry; it takes microseconds.
- **Major fault**: the page was swapped out to disk. The kernel reads it back; on an SSD that takes far longer than a RAM access, so many major faults make everything slow. This is **thrashing**.
- **Invalid fault**: the address isn't part of the process at all. The kernel sends the process the `SIGSEGV` signal (a segmentation fault), which usually kills it.

### Why `fork()` is cheap

`fork()` makes a new process that is a copy of the current one. Copying 500 MB of memory would be slow, so Linux doesn't. The child gets a copy of the page table pointing at the **same** frames, all marked read-only. Only when either process writes to a page does the kernel copy that one 4 KB page. This is **copy-on-write**. Redis uses it to save a snapshot while still serving writes (see [Redis persistence](/topic/redis-persistence/?read)).

## How the CPU is shared: the scheduler and context switches

A core runs one thread at a time. A machine with 4 cores can run 4 threads at the same instant; anything more must take turns.

The **scheduler** is the part of the kernel that decides which **runnable** thread (ready to run, not waiting) gets a core next and for how long. Linux gives each thread a **time slice** of a few milliseconds, then may switch to another. Since kernel 6.6 its scheduler is called **EEVDF** (earliest eligible virtual deadline first); before that it was **CFS** (the completely fair scheduler). Both try to give every runnable thread a fair share of CPU time.

A thread leaves its core for one of three reasons:

- Its time slice ran out (the kernel **preempts** it: takes the core back).
- It **blocks**: it asked for something that isn't ready (a socket read, a disk read, a lock). It sleeps until it is ready, using no CPU.
- It finished.

A **context switch** is the move from one thread to another on a core:

1. Save the outgoing thread's registers and program counter in its kernel record.
2. Pick the next thread.
3. Load that thread's registers and program counter.
4. If the next thread is in a **different process**, also switch to that process's page table. The TLB's entries for the old process are now useless, and the CPU caches are full of the old process's data, so the new thread runs slower for a while.

The switch itself costs microseconds. The hidden cost is the cold caches. So switching between threads of one process is cheaper than switching between processes, and having far more busy threads than cores wastes time on switching.

## Three ways to run a server

The running example: **1,000 requests reach one server at once.** Each request is either

- **I/O-bound**: 1 ms of CPU, then 50 ms waiting for the database (I/O means input/output: disk, network, database). Most web requests look like this.
- **CPU-bound**: 20 ms of pure computing, such as resizing an image.

One core can finish 1,000 ms ÷ 20 ms = **50 CPU-bound requests a second**, or start 1,000 ms ÷ 1 ms = **1,000 I/O-bound requests a second**.

### 1. An event loop: one process, one thread (Node.js)

All your JavaScript runs on one thread, the **event loop**: a loop that takes the next ready **callback** (a function waiting to run), runs it to the end, and repeats. When code waits for the network, the thread doesn't sit idle. It asks the kernel to say when the socket is ready (`epoll` on Linux, `kqueue` on macOS) and runs other callbacks meanwhile. This is **non-blocking I/O**.

Some calls can't be made non-blocking that way: most file system calls, `dns.lookup()`, `crypto.pbkdf2()`, `zlib`. Node sends those to **libuv's thread pool**: 4 threads by default, changed with the `UV_THREADPOOL_SIZE` environment variable.

### 2. A thread pool: one process, many threads (Java, Tomcat)

The server keeps a pool of threads and gives each request one thread until the answer is sent. Tomcat's default is 200 threads (`maxThreads`). Code is simple: it can wait (block) on the database, because only that thread sleeps.

Each thread needs a stack. Java reserves 1 MB per thread on 64-bit Linux (the `-Xss` default), so 200 threads reserve 200 MB of address space. Only the pages a thread actually touches use real RAM, but 10k threads would be a lot.

### 3. Many processes: one per core (Node cluster, Gunicorn, PHP-FPM)

The server starts one copy of itself per core. Each is an independent process with its own event loop or threads. The kernel spreads incoming connections between them. Nothing is shared, so one crash doesn't take the others down, and a single-threaded language such as JavaScript can use every core.

### The numbers, worked out

| Setup, 4 cores | I/O-bound: 1,000 requests | CPU-bound: 1,000 requests | Memory (about) |
|---|---|---|---|
| Event loop, 1 thread | All started in 1,000 × 1 ms = 1 s; last done at 1 s + 50 ms = **1.05 s** | 50 a second on 1 core: **20 s**, and 3 cores idle | 50 MB |
| Thread pool, 200 threads | Each thread busy 51 ms: 200 ÷ 0.051 s ≈ 3.9k a second; 5 waves of 200 × 51 ms = **255 ms** | 4 threads run at once: 4 × 50 = 200 a second, **5 s** | 50 MB + 200 × 1 MB stacks = 250 MB |
| 4 processes, 1 event loop each | 4 × 1,000 = 4k starts a second: 250 ms + 50 ms = **300 ms** | 4 × 50 = 200 a second, **5 s** | 4 × 50 MB = 200 MB |

What to read from it:

- **CPU-bound work is limited by cores.** No arrangement beats 4 cores × 50 = 200 requests a second. 200 threads on 4 cores don't help; they just take turns.
- **The single event loop is great for waiting and terrible for computing.** It matched the others on I/O with one thread, but a 20 ms resize on it freezes every other request, health checks included.
- **The thread pool's limit was the pool, not the CPU**: 200 threads each stuck waiting 50 ms.

The 50 MB per process is a rough figure for a small server's memory in RAM, called its **resident set size** (RSS); measure your own with `ps`.

## Sharing data: race conditions, mutexes, semaphores

Threads share memory, so two of them can change the same value at the same time. `hits = hits + 1` looks like one step but is three: read `hits`, add 1, write it back.

| Time | Thread 1 (core 1) | Thread 2 (core 2) | `hits` in memory |
|---|---|---|---|
| t1 | reads 41 | reads 41 | 41 |
| t2 | adds 1 → 42 | adds 1 → 42 | 41 |
| t3 | writes 42 | | 42 |
| t4 | | writes 42 | 42: one hit lost |

This is a **race condition**: the result depends on timing. Four worker threads each adding 1 a million times to one shared number printed 1453360 instead of 4000000 in one run on a 2-core machine, and a different number the next run. The fixes, from fastest to slowest:

- **An atomic operation**: one CPU instruction that reads, adds and writes with no gap (`Atomics.add` in JavaScript, `AtomicInteger` in Java). Use it for counters and flags.
- **A mutex** (mutual exclusion): a lock only one thread can hold. A thread calls `lock()`, changes the data, calls `unlock()`; others wait in between. The code between them is the **critical section**. Taking a free mutex costs tens of nanoseconds; the real cost is threads waiting when many want it at once.
- **A semaphore**: a counter of permits. `acquire()` takes one, waiting if none are left; `release()` gives one back. A semaphore of 10 lets 10 threads in at once, so it suits limiting access to a pool, such as 10 database connections.

**Mutex vs semaphore:** a mutex has an **owner**: only the thread that locked it may unlock it, and it protects one piece of data. A semaphore has no owner: any thread may release, and it counts how many may enter. A semaphore of 1 behaves like a lock but can't catch "unlocked by the wrong thread" bugs.

A mutex lives in one process's memory. Four processes each have their own copy, so a mutex can't protect data shared between processes or servers. For that, use the database or Redis (see [Locking](/topic/locking/?read)).

### Does single-threaded Node.js have races?

Not inside one synchronous piece of code: `hits++` runs to the end before anything else runs. But every `await` hands the thread back to the event loop, so this is a race:

```javascript
const n = await getHits()   // another request can run here
await setHits(n + 1)        // and its update is overwritten
```

## Deadlock

A **deadlock** is when threads wait for each other in a circle, so none can ever go on. Thread 1 holds lock A (accounts) and waits for B (audit log); thread 2 holds B and waits for A.

It needs all four of these at once, the **Coffman conditions**:

1. **Mutual exclusion**: a resource can be held by only one thread.
2. **Hold and wait**: a thread holds one resource while waiting for another.
3. **No preemption**: nobody can take a resource away from its holder.
4. **Circular wait**: a circle of threads, each waiting for the next one's resource.

Break any one and deadlock can't happen. In practice:

- **One global lock order** (breaks the circle): every piece of code takes `accounts` before `audit`. This is the usual fix.
- **Try with a timeout** (breaks hold and wait): `tryLock(100 ms)`; if it fails, release what you hold, wait a little, retry.
- **Take everything at once** or **hold one lock at a time**.
- **Let the system detect it**: databases do. PostgreSQL waits `deadlock_timeout` (1 s by default), finds the circle and aborts one transaction with `ERROR: deadlock detected`, which your code should retry.

A deadlocked server is alive, uses 0% CPU and answers nothing. In Java, `jstack <pid>` prints "Found one Java-level deadlock" and the threads involved.

Related problems: **livelock** (threads keep reacting to each other and never progress, like two people stepping aside the same way) and **starvation** (one thread never gets the lock because others always win).

## Code: seeing it for yourself

This Node.js script starts four worker threads that share one number through a `SharedArrayBuffer` (memory several threads can see), first adding without care, then with `Atomics.add`:

```javascript
import { Worker, isMainThread, workerData } from 'node:worker_threads'

if (isMainThread) {
  for (const safe of [false, true]) {
    const shared = new Int32Array(new SharedArrayBuffer(4))
    await Promise.all([1, 2, 3, 4].map(() => new Promise((done) =>
      new Worker(new URL(import.meta.url), { workerData: { shared, safe } }).once('exit', done))))
    console.log(safe ? 'Atomics.add:' : 'plain +=   :', shared[0], 'of', 4 * 1_000_000)
  }
} else {
  const { shared, safe } = workerData
  for (let i = 0; i < 1_000_000; i++) {
    if (safe) Atomics.add(shared, 0, 1)
    else shared[0] += 1
  }
}
```

On a 2-core machine it printed `plain += : 1453360 of 4000000` and `Atomics.add: 4000000 of 4000000`. The first number changes every run; on one core, losses are rarer, because only time-slice switches can interleave the threads.

These Linux commands show the processes, threads and switches on a real machine:

```bash
ps -eo pid,nlwp,rss,comm --sort=-rss | head
grep -E 'Threads|VmRSS|ctxt_switches' /proc/$(pgrep -n node)/status
```

`nlwp` is the number of threads in each process, and `rss` its memory in RAM in KB. `voluntary_ctxt_switches` counts the times the process gave up the core to wait (normal for I/O); a fast-growing `nonvoluntary_ctxt_switches` means it keeps being preempted, usually because there are more busy threads than cores.

## How to choose

- **Mostly waiting on the network or database (I/O-bound)?** An event loop or async code (Node.js, Python `asyncio`, Java virtual threads) serves thousands of requests with a few threads. A thread per request also works up to a few hundred threads.
- **Mostly computing (CPU-bound)?** One thread or process per core. More only adds switching. In Node.js, use `worker_threads` or several processes; never compute on the event loop.
- **Need isolation?** If one task may crash, leak memory, run untrusted code or be written in another language, use separate processes (or containers, see [Docker vs VM](/topic/docker-vs-vm/?read)).
- **Need fast sharing of a lot of data?** Threads in one process, with atomics or small locks.
- **Python?** The **global interpreter lock** (GIL) lets only one thread run Python code at a time in the standard build, so CPU work there needs processes (`multiprocessing`) or the free-threaded build (optional since Python 3.13, officially supported from 3.14).
- **Several servers?** Nothing in one process's memory is shared with them: counters and locks go to Redis or the database.

## ⚠️ Critical Mistakes

- **Computing on the Node.js event loop.** One 200 ms JSON parse or `bcrypt` call (the synchronous kind) freezes every request on that server for 200 ms.
- **More threads than cores for CPU work.** 200 threads on 4 cores aren't faster than 4; they add switching and memory.
- **A thread per request with slow calls and no timeouts.** All 200 threads wait on a stuck database and the server stops accepting work, though the CPU is idle. Add timeouts and a [circuit breaker](/topic/circuit-breaker/?read).
- **`count++` from several threads without an atomic or a lock.** Updates are lost silently, and tests on one core may never show it.
- **Taking two locks in different orders in different places.** It works for months, then deadlocks under load.
- **A mutex to protect data shared between processes or servers.** Each process has its own mutex; use the database or Redis.
- **Holding a lock while waiting for the network.** Every other thread waits for that slow call too.
- **Assuming a crashed thread only loses its own work.** An uncaught crash in one thread usually ends the whole process.

## Interview Q&As

**Q: Explain the difference between a process and a thread, and say when you would use several processes and when several threads.** ([Mercor, PracHub](https://prachub.com/interview-questions/processes-vs-threads-memory-switching-cost-communication-and-isolation))

A: A process is a running program with its own address space, file descriptors and at least one thread; a thread is a line of execution inside a process with its own stack and registers but shared memory. Threads start and switch faster and share data directly, but need locks, and one crash kills the whole process. Processes are isolated: one crash or leak stays inside it, but they talk through pipes, sockets or a database. I'd use threads for CPU work that shares a lot of data in Java or Go, and processes for isolation, untrusted or crash-prone work, and to use every core from a single-threaded runtime like Node.js. Say this in the interview: "threads share memory, processes share nothing by default: that one fact gives you the speed, the risk and the isolation."

**Q: What are the differences between processes and threads?** (memory isolation, scheduling, context-switch cost, communication, failure isolation, security) ([xAI, PracHub](https://prachub.com/interview-questions/contrast-processes-and-threads))

A: Memory: a process has its own page table, threads share one. Resources: open files and sockets belong to the process and every thread sees them. Scheduling: Linux schedules threads; a process with 8 threads can use 8 cores. Switch cost: a thread switch saves and loads registers; a process switch also changes the page table, so TLB entries and caches go cold. Communication: threads use shared variables with a mutex or atomics; processes use IPC (inter-process communication: pipes, sockets, shared memory). Failure and security: a bad write in one thread can corrupt the whole process; a process boundary stops that, which is why browsers put each site in its own process.

**Q: Heap vs stack memory, threads vs processes, and semaphores vs mutexes.** ([LinkedIn, PracHub](https://prachub.com/interview-questions/heap-vs-stack-memory-threads-vs-processes-and-semaphores-vs-mutexes))

A: The stack holds a thread's function calls and local variables; it grows and shrinks automatically as functions are called and return, it is small (Java reserves 1 MB per thread on 64-bit Linux) and each thread has its own. The heap holds objects that outlive one call; it is shared by all threads of a process and is freed by hand or by a garbage collector. A mutex has an owner and protects one resource: only the thread that locked it may unlock it. A semaphore counts permits with no owner: a semaphore of 10 lets 10 threads use a pool of 10 connections. A semaphore of 1 looks like a mutex but can't catch an unlock from the wrong thread.

**Q: Explain the four conditions required for deadlock and practical ways to prevent or avoid it.** ([NetApp, PracHub](https://prachub.com/interview-questions/reason-about-deadlocks-synchronization-false-sharing-and-privilege-transitions))

A: Mutual exclusion, hold and wait, no preemption and circular wait, all at once. Prevention breaks one: a single global lock order (no circle), `tryLock` with a timeout and back-off (no hold and wait), taking all locks at once, or holding only one at a time. Detection is the other route: build the wait-for graph and abort one member of a cycle, which is what PostgreSQL does after `deadlock_timeout` (1 s by default). To diagnose a live one in Java, take a thread dump with `jstack`; it names the threads and locks in the cycle.

**Q: Explain core operating system concepts: processes vs threads, context switching, and scheduling.** (and synchronization primitives, deadlock, virtual memory and system calls) ([Optiver, PracHub](https://prachub.com/interview-questions/explain-os-processes-threads-and-memory))

A: A context switch saves the running thread's registers into its kernel record, picks the next runnable thread and loads its registers, plus the page table if it is another process. Preemptive scheduling lets the kernel take the core back when a time slice ends; cooperative scheduling waits for the task to give it up, as an event loop does between callbacks, which is why one long callback freezes everything. A system call switches the CPU from user mode to kernel mode, where the kernel does the privileged work (reading a socket) and returns. Common scheduling policies: first-come first-served, round robin with time slices, priorities, and Linux's fair schedulers (CFS, now EEVDF) that track how much CPU each thread has had.

**Q: Explain virtual memory, MMUs and TLBs: what happens when a process loads from a virtual address?** ([Hudson River Trading, PracHub](https://prachub.com/interview-questions/explain-virtual-memory-mmus-and-tlbs))

A: The CPU checks the TLB for the page's translation. On a hit, it has the frame at once. On a miss, the MMU walks the page table in memory (on x86-64, four or five levels), checks the permission bits, and caches the result in the TLB. If the page table says the page isn't present, the CPU raises a page fault: the kernel maps a fresh page (minor fault), reads it from swap (major fault), or kills the process with `SIGSEGV` if the address is invalid. Then the instruction runs again. A TLB miss costs a table walk; a major page fault costs a disk read, which is far slower.

**Q: Node.js is single-threaded. How does it serve 10k connections?**

A: It never waits on a socket. The event loop asks the kernel (`epoll`) which of the 10k sockets have data, runs the callbacks for those, and goes back to asking. Each connection costs a little memory, not a thread with a 1 MB stack. Blocking file, DNS and crypto calls go to libuv's 4-thread pool. The catch: CPU work on the loop blocks all 10k, so it goes to worker threads or other processes.

**Q: How many threads should a thread pool have?**

A: For CPU work, about the number of cores: more only adds switching. For work that waits, more than the cores: a rule of thumb is cores × (1 + wait time ÷ compute time). With 4 cores and requests that compute 1 ms and wait 50 ms, that's 4 × 51 = 204, close to Tomcat's 200. Then check the limit downstream: 200 threads with a database pool of 20 connections still only run 20 queries at once.

**Q: What happens to the other threads if one thread throws an uncaught exception or segfaults?**

A: A segmentation fault or an uncaught native crash kills the whole process, every thread with it, because they share one address space. In Java an uncaught exception ends only that thread, but the shared data it was changing may be half-updated, and a lock taken with `lock()` and no `finally` stays locked forever. That's the argument for processes when isolation matters.

## Related topics

- [Locking: mutex, database and Redis](/topic/locking/?read): locks across servers, row locks and fencing tokens.
- [Redis basics](/topic/redis-basics/?read): why Redis runs every command on one thread.
- [Redis persistence](/topic/redis-persistence/?read): snapshots with `fork()` and copy-on-write.
- [Docker vs VM](/topic/docker-vs-vm/?read): containers are processes with walls around them.
- [Circuit breaker](/topic/circuit-breaker/?read): bulkheads that stop one slow dependency using every thread.

## Sources

- [Node.js: UV_THREADPOOL_SIZE (default 4, and the APIs that use the pool)](https://nodejs.org/api/cli.html#uv_threadpool_sizesize)
- [Node.js: worker_threads](https://nodejs.org/api/worker_threads.html)
- [Java SE 21 `java` command: `-Xss`, 1024 KB on Linux/x64](https://docs.oracle.com/en/java/javase/21/docs/specs/man/java.html)
- [Apache Tomcat 10.1 HTTP connector: maxThreads (200)](https://tomcat.apache.org/tomcat-10.1-doc/config/http.html)
- [Linux man pages: fork(2)](https://man7.org/linux/man-pages/man2/fork.2.html) and [pthread_create(3)](https://man7.org/linux/man-pages/man3/pthread_create.3.html)
- [Linux kernel docs: EEVDF scheduler](https://docs.kernel.org/scheduler/sched-eevdf.html)
- [PostgreSQL: deadlock_timeout](https://www.postgresql.org/docs/current/runtime-config-locks.html)
- [Python: free-threaded CPython](https://docs.python.org/3/howto/free-threading-python.html)
- [PracHub: Operating systems interview questions for software engineers](https://prachub.com/resources/operating-systems-interview-questions-for-software-engineers-processes-memory-scheduling-and-concurrency)

## Why This Matters

Every backend runs on an operating system, and most production mysteries are OS questions in disguise: a Node.js server that freezes under one heavy request, a Java service with an idle CPU that has stopped answering, a counter that is a little off, a container killed for using too much memory. Interviewers ask "process vs thread" because the answer shows whether you know what your server is doing between receiving a request and sending the reply. If you can say what is shared, what is copied, what a switch costs and what makes a deadlock, you can reason about all of those.
