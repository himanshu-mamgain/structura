import type { Trace } from '@structura/shared'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// 1,000 requests reach one server at once. The simulator works out how long they take and how much
// memory the server uses, for three ways of running the code, from these assumptions:
//   CPU-bound request: 20 ms of CPU (resizing an image) → one core finishes 1,000 ÷ 20 = 50 a second
//   I/O-bound request: 1 ms of CPU + 50 ms waiting for the database → one core can start 1,000 a second
//   a process costs about 50 MB of memory (a small server's resident memory)
//   thread pool: 200 threads (Tomcat's default maxThreads), each with a 1 MB stack (Java's default -Xss on 64-bit Linux)
//   event loop: one thread runs all JavaScript; Node's libuv thread pool has 4 threads for files, DNS and crypto

const REQUESTS = 1000
const PROCESS_MB = 50
const POOL = 200
const STACK_MB = 1
const CPU_MS = 20
const IO_CPU_MS = 1
const IO_WAIT_MS = 50

const WORKLOADS = ['I/O-bound (wait 50 ms for the database)', 'CPU-bound (20 ms resizing an image)']
const MODELS = ['Event loop (1 process, 1 thread)', 'Thread pool (1 process, 200 threads)', 'Processes (1 per core)']
const CORES = ['1', '4', '8']
const SHARED = ['Nothing shared', 'A hit counter, no lock', 'A hit counter with a mutex', 'Two locks, taken in opposite order']

const secs = (s: number) => (s >= 10 ? `${s.toFixed(0)} s` : s >= 1 ? `${Number(s.toFixed(2))} s` : `${Math.round(s * 1000)} ms`)
const rate = (r: number) => `${Math.round(r).toLocaleString('en-US')} requests a second`

/** How long 1,000 requests take: [seconds until the last one finishes, requests a second, cores busy]. */
export function run(model: number, cpuBound: boolean, cores: number) {
  if (cpuBound) {
    const perCore = 1000 / CPU_MS // 50 a second
    const busy = model === 0 ? 1 : Math.min(cores, model === 1 ? POOL : cores)
    const throughput = busy * perCore
    return { total: REQUESTS / throughput, throughput, busy }
  }
  const perCore = 1000 / IO_CPU_MS // CPU allows 1,000 starts a second per core
  if (model === 1) {
    // each of the 200 threads is held for the whole 51 ms of a request
    const byThreads = POOL / ((IO_CPU_MS + IO_WAIT_MS) / 1000)
    const throughput = Math.min(byThreads, cores * perCore)
    return { total: REQUESTS / throughput + (throughput === byThreads ? 0 : IO_WAIT_MS / 1000), throughput, busy: Math.min(cores, POOL) }
  }
  const busy = model === 0 ? 1 : cores
  const throughput = busy * perCore
  // the event loop starts every request as fast as the CPU allows; the last one ends 50 ms after it starts
  const total = REQUESTS / throughput + IO_WAIT_MS / 1000
  return { total, throughput: REQUESTS / total, busy }
}

export function memoryMb(model: number, cores: number) {
  if (model === 0) return { mb: PROCESS_MB, how: `1 process × ${PROCESS_MB} MB` }
  if (model === 1) return { mb: PROCESS_MB + POOL * STACK_MB, how: `1 process × ${PROCESS_MB} MB + ${POOL} stacks × ${STACK_MB} MB` }
  return { mb: cores * PROCESS_MB, how: `${cores} processes × ${PROCESS_MB} MB` }
}

const simulator: Simulator = {
  fields: [
    { id: 'workload', label: 'Each request', options: WORKLOADS },
    { id: 'model', label: 'How the server runs code', options: MODELS },
    { id: 'cores', label: 'CPU cores', options: CORES },
    { id: 'shared', label: 'Shared data', options: SHARED },
  ],
  defaults: { workload: WORKLOADS[1], model: MODELS[1], cores: '4', shared: SHARED[1] },
  run(values) {
    const cpuBound = values.workload === WORKLOADS[1]
    const model = Math.max(0, MODELS.indexOf(values.model))
    const cores = Number(CORES.includes(values.cores) ? values.cores : '4')
    const shared = Math.max(0, SHARED.indexOf(values.shared))
    const steps: Trace['steps'] = []
    const r = run(model, cpuBound, cores)
    const mem = memoryMb(model, cores)

    steps.push({
      text: `${REQUESTS.toLocaleString('en-US')} Incoming Requests reach the server at once. The Kernel (system calls) accepts each connection and hands it to the program as a file descriptor: a small number the process uses to read and write that connection.`,
      nodes: ['Incoming Requests', 'Kernel (system calls)'],
      data: `accept(listen_fd) → fd 12, 13, 14 … (one per connection)\neach request: ${cpuBound ? `${CPU_MS} ms of CPU work` : `${IO_CPU_MS} ms of CPU, then ${IO_WAIT_MS} ms waiting for the database`}`,
    })

    steps.push({
      text: `A process is a running program with its own memory. The kernel gives it a Virtual Memory (page table): addresses that look private and start at the same place in every process, mapped page by page (4 KB each) onto Physical RAM. One process can't read another's memory, so a crash in one can't corrupt the other.`,
      nodes: ['Process (own memory)', 'Virtual Memory (page table)', 'Physical RAM'],
      data: `process 4127 (server)\n  code, heap, stacks, open files (fds), page table\n  virtual 0x7ffd… → page table → physical frame 0x1a3f…\n  memory: ${mem.how} = ${mem.mb.toLocaleString('en-US')} MB`,
    })

    if (model === 0) {
      steps.push({
        text: `In the event loop model one thread runs all of your code: the Event Loop (main thread). When code waits for the database or the network, it doesn't block: the kernel tells the loop when the answer is ready, and meanwhile the loop runs other requests. Slow file, DNS and crypto calls go to Node's Worker Threads (libuv's pool of 4).`,
        nodes: ['Event Loop (main thread)', 'Worker Threads', 'Kernel (system calls)'],
        data: `loop: take the next ready callback → run it to the end → repeat\nwaiting sockets: epoll (Linux) tells the loop which are ready\nlibuv pool: 4 threads (UV_THREADPOOL_SIZE)`,
      })
    } else if (model === 1) {
      steps.push({
        text: `In the thread pool model one process holds ${POOL} Worker Threads. Each takes one request and keeps it until the answer is sent. Threads share the process's Shared Heap (objects, caches, connection pools), but each has its own entry in Thread Stacks (local variables, the chain of function calls) and its own CPU registers.`,
        nodes: ['Worker Threads', 'Shared Heap', 'Thread Stacks'],
        data: `${POOL} threads × ${STACK_MB} MB stack = ${POOL * STACK_MB} MB reserved\nshared by all threads: heap, code, open files\nown per thread: stack, registers, program counter`,
      })
    } else {
      steps.push({
        text: `In the many-processes model the server starts one copy of itself per core (Node's cluster, Gunicorn workers, PHP-FPM). A Second Process has its own memory: nothing is shared, so the copies talk through IPC (pipe, socket) or through a shared store such as Redis or the database.`,
        nodes: ['Process (own memory)', 'Second Process', 'IPC (pipe, socket)'],
        data: `${cores} processes, one event loop each\nfork(): the child gets a copy of the parent's memory, copied only when a page is written (copy-on-write)\nmemory: ${mem.how} = ${mem.mb} MB`,
      })
    }

    const switches = model === 1 && cpuBound && POOL > cores
    steps.push({
      text: `The CPU Scheduler decides which ready thread runs on which of the ${cores} CPU Cores, and for how long (a time slice of a few milliseconds). Moving a core from one thread to another is a context switch: save its registers, load the next one's. Between two processes the kernel also swaps the page table, so the core's cached address translations go cold. ${switches ? `Here ${POOL} threads want ${cores} core${cores > 1 ? 's' : ''}, so they take turns, switching many times a second, and none finishes early.` : `Here at most ${r.busy} core${r.busy > 1 ? 's' : ''} ${r.busy > 1 ? 'are' : 'is'} busy.`}`,
      nodes: ['CPU Scheduler', 'CPU Cores'],
      data: `ready threads: ${model === 1 ? POOL : model === 0 ? '1 (+4 in libuv)' : cores} · cores: ${cores}\ncontext switch: save registers → pick next → load registers${model === 2 ? ' → switch page table' : ''}\ncores in use: ${r.busy} of ${cores}`,
    })

    let result: string
    if (cpuBound) {
      if (model === 0) {
        result = `Every request needs ${CPU_MS} ms of CPU, and one thread can only do one at a time: ${1000 / CPU_MS} a second. ${REQUESTS.toLocaleString('en-US')} requests take ${secs(r.total)}, and while a resize runs, the loop can't answer anything else, not even a health check. ${cores > 1 ? `${cores - 1} of the ${cores} cores sit idle. ` : ''}Move CPU work to worker threads or more processes.`
      } else if (model === 1) {
        result = `${Math.min(POOL, cores)} threads run at once, one per core: ${rate(r.throughput)}, so all ${REQUESTS.toLocaleString('en-US')} finish in ${secs(r.total)}. The other ${POOL - Math.min(POOL, cores)} threads wait their turn; more threads than cores adds context switches, not speed.`
      } else {
        result = `${cores} processes, each on its own core: ${rate(r.throughput)}, so ${REQUESTS.toLocaleString('en-US')} requests take ${secs(r.total)}. The same speed as threads, with each copy's memory kept apart.`
      }
    } else if (model === 0) {
      result = `Each request needs only ${IO_CPU_MS} ms of CPU, then waits. One thread starts all ${REQUESTS.toLocaleString('en-US')} in ${secs(REQUESTS / (1000 / IO_CPU_MS))}, and the last answer comes ${IO_WAIT_MS} ms after it starts: ${secs(r.total)} in all, with one thread and ${mem.mb} MB.`
    } else if (model === 1) {
      const waves = Math.ceil(REQUESTS / POOL)
      result = cores * (1000 / IO_CPU_MS) >= POOL / ((IO_CPU_MS + IO_WAIT_MS) / 1000)
        ? `Each thread is stuck for ${IO_CPU_MS + IO_WAIT_MS} ms per request, mostly waiting. ${POOL} threads ÷ ${(IO_CPU_MS + IO_WAIT_MS) / 1000} s = ${rate(r.throughput)}: ${waves} waves of ${POOL}, ${secs(r.total)} in all. The pool size, not the CPU, is the limit, and it costs ${POOL * STACK_MB} MB of stacks.`
        : `With one core the CPU is the limit: ${1000 / IO_CPU_MS} requests a second, ${secs(r.total)} in all, the same as the event loop but with ${POOL} threads to switch between.`
    } else {
      result = `Each of the ${cores} event loops starts ${1000 / IO_CPU_MS} requests a second, so all ${REQUESTS.toLocaleString('en-US')} are started in ${secs(REQUESTS / (cores * 1000 / IO_CPU_MS))} and done by ${secs(r.total)}.`
    }
    steps.push({
      text: result,
      nodes: model === 0 ? ['Event Loop (main thread)', 'CPU Cores'] : model === 1 ? ['Worker Threads', 'CPU Cores'] : ['Process (own memory)', 'Second Process', 'CPU Cores'],
      data: `throughput: ${rate(r.throughput)}\nlast request done after: ${secs(r.total)}\nmemory: ${mem.mb.toLocaleString('en-US')} MB`,
    })

    if (shared === 1) {
      steps.push(model === 1
        ? {
            text: `Every request does hits = hits + 1 on a number in the Shared Heap. That is three steps: read, add, write. Two threads on two cores read 41 together, both write 42, and one hit is lost. This is a race condition: the result depends on timing. After ${REQUESTS.toLocaleString('en-US')} requests the counter shows fewer than ${REQUESTS.toLocaleString('en-US')}, and a different number each run.`,
            nodes: ['Worker Threads', 'Shared Heap'],
            data: `thread 1: read 41        thread 2: read 41\nthread 1: write 42       thread 2: write 42   ← one hit lost\nexpected ${REQUESTS.toLocaleString('en-US')}, got fewer`,
          }
        : model === 0
          ? {
              text: `hits = hits + 1 runs on the one thread, start to finish, before the loop takes the next callback. No other code can run in the middle, so all ${REQUESTS.toLocaleString('en-US')} are counted. The danger in Node is an await between reading and writing: then another request can run in between.`,
              nodes: ['Event Loop (main thread)', 'Shared Heap'],
              data: `hits++              // safe: nothing runs in between\nconst n = await getHits(); await setHits(n + 1)   // not safe`,
            }
          : {
              text: `Each process has its own hits variable in its own memory. With ${cores} processes, each one counts only its own requests (about ${Math.round(REQUESTS / cores)} each), and none of them shows ${REQUESTS.toLocaleString('en-US')}. A shared count must live outside: Redis INCR or a database row.`,
              nodes: ['Process (own memory)', 'Second Process', 'IPC (pipe, socket)'],
              data: `process 1: hits = ${Math.round(REQUESTS / cores)}   process 2: hits = ${Math.round(REQUESTS / cores)} …\nfix: redis.incr('hits')  → ${REQUESTS.toLocaleString('en-US')}`,
            })
    } else if (shared === 2) {
      steps.push(model === 1
        ? {
            text: `Now each thread takes the Mutex before hits = hits + 1 and gives it back after. Only one thread can hold it; the others wait. All ${REQUESTS.toLocaleString('en-US')} hits are counted. An unclaimed mutex costs tens of nanoseconds; the cost is the waiting when many threads want it at once, so keep the locked part tiny.`,
            nodes: ['Worker Threads', 'Mutex', 'Shared Heap'],
            data: `lock(m); hits = hits + 1; unlock(m)\nresult: ${REQUESTS.toLocaleString('en-US')} of ${REQUESTS.toLocaleString('en-US')}\nor without a lock: an atomic add (AtomicInteger, Atomics.add)`,
          }
        : {
            text: model === 0
              ? `No mutex is needed: one thread already runs one callback at a time. Adding one changes nothing, as long as there is no await inside the read-then-write.`
              : `A mutex lives in one process's memory, so the ${cores} processes can't share it. It protects nothing here. Use the shared store's own atomic step instead (Redis INCR, UPDATE … SET hits = hits + 1).`,
            nodes: model === 0 ? ['Event Loop (main thread)', 'Mutex'] : ['Mutex', 'Second Process'],
            data: model === 0 ? `hits++  // already atomic on one thread` : `UPDATE counters SET hits = hits + 1 WHERE id = 'site';  → ${REQUESTS.toLocaleString('en-US')}`,
          })
    } else if (shared === 3) {
      steps.push(model === 0
        ? {
            text: `With one thread, ordinary code can't deadlock: nothing else runs while a function runs. But an async lock held across an await can: if handler A holds lock X and awaits lock Y while handler B holds Y and awaits X, both wait forever and their requests never answer.`,
            nodes: ['Event Loop (main thread)', 'Mutex', 'Deadlock?'],
            data: `A: await x.lock(); await y.lock()\nB: await y.lock(); await x.lock()   → both wait forever\nfix: always take x before y`,
          }
        : model === 1
          ? {
              text: `Thread 1 takes lock A (accounts) then wants lock B (audit log). Thread 2 takes B then wants A. Each holds what the other needs, so both wait forever: a deadlock. Every thread that later wants A or B joins them, until all ${POOL} are stuck and the server stops answering, with the CPU at 0%.`,
              nodes: ['Worker Threads', 'Mutex', 'Deadlock?'],
              data: `thread 1: holds A, waits for B\nthread 2: holds B, waits for A\nall four conditions: mutual exclusion, hold and wait, no preemption, circular wait\nfix: one global order (always A before B), or tryLock with a timeout`,
            }
          : {
              text: `Processes share no memory locks, but two of them can still deadlock on two database rows taken in opposite order. The database notices the cycle (PostgreSQL checks after deadlock_timeout, 1 s by default) and aborts one transaction, which must retry.`,
              nodes: ['Process (own memory)', 'Second Process', 'Deadlock?'],
              data: `process 1: UPDATE accounts WHERE id=1; UPDATE accounts WHERE id=2\nprocess 2: UPDATE accounts WHERE id=2; UPDATE accounts WHERE id=1\nERROR: deadlock detected → retry\nfix: lock rows in id order`,
            })
    }

    const label = `${cpuBound ? 'CPU-bound' : 'I/O-bound'} · ${MODELS[model]} · ${cores} core${cores > 1 ? 's' : ''}`
    return { input: `${label} → ${secs(r.total)}, ${mem.mb} MB`, steps }
  },
}

export const processesThreads: StaticTopic = {
  kind: 'static',
  difficulty: 'Intermediate',
  id: 'processes-threads',
  title: 'Processes, Threads and the OS',
  blurb: 'What the operating system does with your server: processes, threads, the scheduler, virtual memory, locks and deadlocks',
  guides: [],
  takeaways: [
    'A process is a running program with its own memory; a thread is a line of execution inside a process, sharing its memory with the other threads.',
    'Threads are cheaper to start and switch between and can share data directly, but one bad thread can corrupt or crash the whole process.',
    'Shared data needs a lock or an atomic step: hits = hits + 1 from two threads loses updates without one.',
    'A deadlock needs four things at once: mutual exclusion, hold and wait, no preemption and a circular wait; taking locks in one fixed order breaks the circle.',
    'For waiting work (I/O-bound), one event loop thread can serve thousands of requests; for CPU work, you need one thread or process per core.',
    'Virtual memory gives each process private addresses, mapped in 4 KB pages onto RAM, which is how processes are kept apart and why fork() is cheap.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'proc', label: 'One process' },
      { id: 'kernel', label: 'Operating system kernel' },
      { id: 'mem', label: 'Memory' },
    ],
    nodes: [
      { id: 'req', label: 'Incoming Requests', shape: 'ellipse', color: 'blue', group: null },
      { id: 'kernel', label: 'Kernel (system calls)', shape: 'rectangle', color: 'violet', group: 'kernel' },
      { id: 'sched', label: 'CPU Scheduler', shape: 'rectangle', color: 'violet', group: 'kernel' },
      { id: 'cores', label: 'CPU Cores', shape: 'rectangle', color: 'orange', group: 'kernel' },
      { id: 'proc', label: 'Process (own memory)', shape: 'rectangle', color: 'violet', group: 'proc' },
      { id: 'loop', label: 'Event Loop (main thread)', shape: 'rectangle', color: 'orange', group: 'proc' },
      { id: 'workers', label: 'Worker Threads', shape: 'rectangle', color: 'orange', group: 'proc' },
      { id: 'heap', label: 'Shared Heap', shape: 'rectangle', color: 'green', group: 'proc' },
      { id: 'stacks', label: 'Thread Stacks', shape: 'rectangle', color: 'green', group: 'proc' },
      { id: 'mutex', label: 'Mutex', shape: 'rectangle', color: 'red', group: 'proc' },
      { id: 'deadlock', label: 'Deadlock?', shape: 'diamond', color: 'violet', group: 'proc' },
      { id: 'proc2', label: 'Second Process', shape: 'rectangle', color: 'violet', group: null },
      { id: 'ipc', label: 'IPC (pipe, socket)', shape: 'rectangle', color: 'yellow', group: null },
      { id: 'vm', label: 'Virtual Memory (page table)', shape: 'rectangle', color: 'green', group: 'mem' },
      { id: 'ram', label: 'Physical RAM', shape: 'rectangle', color: 'green', group: 'mem' },
    ],
    edges: [
      { from: 'req', to: 'kernel', label: 'connections', dashed: false },
      { from: 'kernel', to: 'proc', label: 'file descriptors', dashed: false },
      { from: 'proc', to: 'loop', label: 'main thread', dashed: false },
      { from: 'proc', to: 'workers', label: 'more threads', dashed: false },
      { from: 'loop', to: 'workers', label: 'slow calls', dashed: true },
      { from: 'workers', to: 'heap', label: 'share', dashed: false },
      { from: 'workers', to: 'stacks', label: 'one each', dashed: false },
      { from: 'workers', to: 'mutex', label: 'lock / unlock', dashed: false },
      { from: 'mutex', to: 'heap', label: 'guards', dashed: false },
      { from: 'mutex', to: 'deadlock', label: 'two locks?', dashed: true },
      { from: 'sched', to: 'cores', label: 'time slices', dashed: false },
      { from: 'sched', to: 'workers', label: 'picks a thread', dashed: false },
      { from: 'sched', to: 'loop', label: 'picks a thread', dashed: false },
      { from: 'proc', to: 'vm', label: 'its addresses', dashed: false },
      { from: 'vm', to: 'ram', label: '4 KB pages', dashed: false },
      { from: 'proc', to: 'ipc', label: 'messages', dashed: false },
      { from: 'ipc', to: 'proc2', label: 'messages', dashed: false },
      { from: 'proc2', to: 'vm', label: 'its own page table', dashed: true },
    ],
  },
  database: null,
  explanation: {
    title: 'Processes, Threads and the OS',
    summary:
      'Your server is a process: a running program the operating system gives its own memory. Inside it, threads run your code; they share the process\'s memory but each has its own stack. The scheduler shares the CPU cores between threads, switching between them many times a second. Sharing memory is fast but risky: two threads changing one value need a lock, and two locks taken in opposite orders can deadlock. Whether you want one event loop, a thread pool or several processes depends on whether your requests wait (I/O-bound) or compute (CPU-bound).',
    sections: [
      {
        heading: 'Overview',
        body: 'The example: 1,000 requests reach one server at once. Each one either waits 50 ms for the database (I/O-bound) or spends 20 ms resizing an image (CPU-bound).\n\n- **Event loop**: one process, one thread runs all your code (Node.js).\n- **Thread pool**: one process with 200 threads, one per request (Java with Tomcat).\n- **Processes**: one copy of the server per core (Node cluster, Gunicorn, PHP-FPM).\n\nThe simulator computes the time and memory for each, and shows what happens to a shared counter and to two locks.',
      },
      {
        heading: 'Requirements',
        body: '- Use every CPU core for CPU work.\n- Serve thousands of waiting requests without thousands of threads.\n- Keep shared data correct when code runs at the same time.\n- Never freeze: no deadlocks, no blocked event loop.\n- Contain failures: one crash shouldn\'t take everything down.',
      },
      {
        heading: 'Capacity estimates',
        body: '- CPU-bound, 20 ms each: one core does 1,000 ÷ 20 = 50 a second. 1,000 requests take 20 s on 1 core, 5 s on 4, 2.5 s on 8.\n- I/O-bound, 1 ms of CPU + 50 ms waiting: one event loop starts 1,000 a second, so 1,000 requests finish in about 1 s + 50 ms = 1.05 s.\n- A thread pool of 200 holds each thread for 51 ms: 200 ÷ 0.051 s ≈ 3.9k a second, so 1,000 requests take 5 waves × 51 ms ≈ 255 ms on 4 cores.\n- Memory: about 50 MB a process; 200 threads × 1 MB stack = 200 MB reserved (only the pages touched use RAM).',
      },
      {
        heading: 'Step by step',
        body: '1. Incoming Requests reach the Kernel (system calls), which hands each connection to the process as a file descriptor.\n2. The Process (own memory) has its addresses mapped by Virtual Memory (page table) onto Physical RAM.\n3. The Event Loop (main thread) runs code; slow calls go to Worker Threads.\n4. Worker Threads share the Shared Heap and each has its own place in Thread Stacks.\n5. The CPU Scheduler gives time slices on the CPU Cores to ready threads.\n6. A Mutex guards shared data; two locks taken in opposite order lead to Deadlock?.\n7. A Second Process shares nothing and talks through IPC (pipe, socket).',
      },
      {
        heading: 'Components',
        body: '- Incoming Requests: network connections from clients.\n- Kernel (system calls): the core of the operating system; programs ask it for files, sockets, memory and new processes.\n- CPU Scheduler: decides which ready thread runs on which core, and for how long.\n- CPU Cores: each runs one thread at a time.\n- Process (own memory): a running program with its own address space, open files and at least one thread.\n- Event Loop (main thread): one thread that runs callbacks one at a time and never waits on I/O.\n- Worker Threads: extra threads in the same process, for CPU work or blocking calls.\n- Shared Heap: memory every thread of the process can read and write.\n- Thread Stacks: each thread\'s own local variables and function calls.\n- Mutex: a lock only one thread can hold at a time.\n- Deadlock?: whether threads are waiting on each other in a circle.\n- Second Process: another program, or another copy of this one, with separate memory.\n- IPC (pipe, socket): inter-process communication, how processes send each other data.\n- Virtual Memory (page table): the map from a process\'s addresses to real memory.\n- Physical RAM: the real memory chips, shared out in 4 KB pages.',
      },
      {
        heading: 'Key decisions',
        body: '- I/O-bound: one event loop or async code; a thread per request works too, but costs a stack each.\n- CPU-bound: one thread or process per core; more adds switching, not speed.\n- Need isolation (crashes, security, different languages)? Processes. Need fast sharing? Threads.\n- Shared data: prefer no sharing, then atomics, then a small mutex.\n- Two or more locks: one global order, and timeouts.',
      },
      {
        heading: 'Scaling and failure',
        body: '- A blocked event loop: one slow sync call freezes every request. Move CPU work to worker threads.\n- Thread pool exhausted: all 200 threads wait on a slow database, new requests queue. Add timeouts and a bulkhead.\n- Deadlock: the process is alive but answers nothing, CPU at 0%. Take a thread dump.\n- Memory: too many threads or processes and the machine starts paging to disk, and everything slows down.\n- A crash in a thread kills the process; a crash in one process leaves the others running.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- What is the difference between a process and a thread?\n- What happens during a context switch, and why is a process switch dearer?\n- Mutex vs semaphore?\n- What are the four conditions for deadlock, and how do you prevent one?\n- What is virtual memory, and what is a page fault?\n- Node.js is single-threaded: how does it serve 10k connections?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'CPU work off the main thread',
        language: 'javascript',
        source: `// Node.js: the event loop runs on one thread. A 20 ms resize there blocks every other request.
// Move it to a worker thread: same process, separate thread, its own event loop.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import os from 'node:os'

if (isMainThread) {
  const resize = (image) =>
    new Promise((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), { workerData: image })
      worker.once('message', resolve)
      worker.once('error', reject)
    })
  console.log('cores:', os.availableParallelism())
  const sizes = await Promise.all([1, 2, 3, 4].map((id) => resize({ id, width: 4000 })))
  console.log(sizes) // the main thread stayed free the whole time
} else {
  let x = 0
  for (let i = 0; i < 50_000_000; i++) x += i % 7 // stands in for resizing
  parentPort.postMessage({ id: workerData.id, done: true })
}
// (A real server keeps a pool of workers rather than starting one per job: starting a thread costs milliseconds.)`,
        versions: [
          {
            language: 'java',
            source: `import java.util.concurrent.*;

public class Resize {
  public static void main(String[] args) throws Exception {
    int cores = Runtime.getRuntime().availableProcessors();
    // CPU work: one thread per core. More threads would only take turns.
    ExecutorService pool = Executors.newFixedThreadPool(cores);
    var jobs = new java.util.ArrayList<Future<String>>();
    for (int id = 1; id <= 4; id++) {
      final int n = id;
      jobs.add(pool.submit(() -> {
        long x = 0;
        for (int i = 0; i < 50_000_000; i++) x += i % 7; // stands in for resizing
        return "image " + n + " done on " + Thread.currentThread().getName();
      }));
    }
    for (var job : jobs) System.out.println(job.get());
    pool.shutdown();
  }
}`,
          },
        ],
      },
      {
        title: 'A race condition, and two fixes',
        language: 'javascript',
        source: `// Four threads share one Int32Array (shared memory between worker threads).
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
    if (safe) Atomics.add(shared, 0, 1) // read, add and write as one step
    else shared[0] += 1                 // read, add, write: another thread can step in between
  }
}
// One run on a 2-core machine (plain += gives a different number every run):
// plain +=   : 1453360 of 4000000
// Atomics.add: 4000000 of 4000000`,
        versions: [
          {
            language: 'java',
            source: `import java.util.concurrent.atomic.AtomicInteger;

public class Race {
  static int plain = 0;
  static int locked = 0;
  static final Object lock = new Object();
  static final AtomicInteger atomic = new AtomicInteger();

  public static void main(String[] args) throws InterruptedException {
    Runnable work = () -> {
      for (int i = 0; i < 1_000_000; i++) {
        plain++;                                // read, add, write: not safe
        synchronized (lock) { locked++; }       // a mutex: one thread at a time
        atomic.incrementAndGet();               // one atomic CPU instruction
      }
    };
    Thread[] ts = new Thread[4];
    for (int i = 0; i < 4; i++) (ts[i] = new Thread(work)).start();
    for (Thread t : ts) t.join();
    System.out.println(plain + " " + locked + " " + atomic.get());
    // one run: 3976889 4000000 4000000 (the first number changes every run)
  }
}`,
          },
        ],
      },
      {
        title: 'A deadlock, and the fix: one lock order',
        language: 'javascript',
        source: `// A tiny async mutex. Locks held across an await can deadlock even on one thread.
class Mutex {
  #last = Promise.resolve()
  lock() {
    let release
    const next = new Promise((r) => (release = r))
    const ready = this.#last.then(() => release)
    this.#last = next
    return ready // resolves to the unlock function
  }
}
const accounts = new Mutex(), audit = new Mutex()
const pause = () => new Promise((r) => setTimeout(r, 10))

async function transfer() { const a = await accounts.lock(); await pause(); const b = await audit.lock(); b(); a() }
async function report()   { const b = await audit.lock(); await pause(); const a = await accounts.lock(); a(); b() }
// transfer holds accounts and wants audit; report holds audit and wants accounts: both wait forever.

async function reportFixed() { const a = await accounts.lock(); await pause(); const b = await audit.lock(); b(); a() }
// Same order everywhere (accounts, then audit): the circle can't form.
await Promise.all([transfer(), reportFixed()])
console.log('no deadlock')`,
        versions: [
          {
            language: 'java',
            source: `public class Deadlock {
  static final Object accounts = new Object(), audit = new Object();

  static void transfer() {
    synchronized (accounts) { sleep(); synchronized (audit) { /* write both */ } }
  }
  static void report() {
    // BUG: opposite order. Fix: synchronized (accounts) first, then audit, as in transfer().
    synchronized (audit) { sleep(); synchronized (accounts) { /* read both */ } }
  }
  static void sleep() { try { Thread.sleep(10); } catch (InterruptedException e) {} }

  public static void main(String[] args) {
    new Thread(Deadlock::transfer).start();
    new Thread(Deadlock::report).start();
    // Never ends. jstack <pid> prints: "Found one Java-level deadlock"
  }
}`,
          },
        ],
      },
      {
        title: 'See processes and threads on Linux',
        language: 'bash',
        source: `# Every process, with its thread count (NLWP) and memory in RAM (RSS, in KB)
ps -eo pid,nlwp,rss,comm --sort=-rss | head

# One process in detail: its threads, memory, and how often it was switched out
grep -E 'Threads|VmRSS|VmSize|ctxt_switches' /proc/$(pgrep -n node)/status

# Each thread of that process, with the CPU it is on (PSR)
ps -L -o tid,psr,pcpu,comm -p $(pgrep -n node)

# Page faults and context switches for a whole command
/usr/bin/time -v node server.js 2>&1 | grep -E 'page faults|context switches'`,
      },
    ],
    related: ['Locking', 'Redis basics', 'Docker vs VM'],
  },
  simulator,
}
