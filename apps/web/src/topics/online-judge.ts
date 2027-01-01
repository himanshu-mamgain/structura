import type { Trace } from '@structura/shared'
import { shortNumber } from '../learn/numbers'
import { defaultTrace, json, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// Online judge (LeetCode, Codeforces): strangers send us code, and we run it on our own machines.
// The simulator computes which verdict a submission gets, how far the tests get, what the sandbox
// does or does not stop, and whether the workers keep up with a contest start.

const TESTS = 40 // hidden test cases for the problem
const OVERHEAD_S = 0.05 // starting a fresh process for each test
const MEM_LIMIT_MB = 256
const PIDS_MAX = 64
const WALL_FACTOR = 2 // wall-clock limit = 2 × CPU limit, so sleeping code is caught too

// Example figures for one problem (n = 100,000, an O(n log n) solution). "ref" is the slowest test.
const LANGS: Record<string, { ref: number; limit: number; compile: number; peakMb: number }> = {
  'C++': { ref: 120, limit: 1000, compile: 2.0, peakMb: 18 },
  Java: { ref: 210, limit: 2000, compile: 1.5, peakMb: 62 },
  Python: { ref: 1450, limit: 3000, compile: 0.1, peakMb: 41 },
}

const SANDBOX = ['None (a plain process on the worker)', 'Container only (no limits)', 'Container + limits + seccomp + no network']

interface Code {
  what: string
  /** Test number where it goes wrong; 0 means it never does, -1 means it does not compile. */
  failAt: number
  hostile?: 'memory' | 'fork' | 'escape'
}
const CODES: Record<string, Code> = {
  'Correct solution': { what: 'sorts once and sweeps: O(n log n)', failAt: 0 },
  'Wrong answer (fails test 17)': { what: 'forgets the case where n = 1', failAt: 17 },
  'Too slow (nested loops)': { what: 'two nested loops: O(n²) = 10 billion steps for n = 100k', failAt: 9 },
  'Allocates 2 GB': { what: 'builds a 2 GB array "to be safe"', failAt: 4, hostile: 'memory' },
  'Fork bomb': { what: 'starts new processes in a loop, forever', failAt: 1, hostile: 'fork' },
  'Reads files and the network': { what: 'opens /etc/passwd and connects to 169.254.169.254', failAt: 1, hostile: 'escape' },
  'Syntax error': { what: 'a missing bracket on line 12', failAt: -1 },
}

const LOADS: Record<string, number> = {
  'Quiet (200 a minute)': 200,
  'Busy evening (1k a minute)': 1000,
  'Contest start (12k a minute)': 12000,
}

const ms = (n: number) => (n >= 1000 ? `${Number((n / 1000).toFixed(2))} s` : `${n} ms`)
const pct = (n: number) => `${Math.round(n * 100)}%`

// Seconds one worker slot is busy with one submission: compile, then each test it reaches.
function slotSeconds(lang: { ref: number; compile: number }, testsRun: number, lastTestMs: number) {
  const avg = (lang.ref * 0.25) / 1000 // most tests are small: a quarter of the heaviest one
  return lang.compile + (testsRun > 0 ? (testsRun - 1) * (avg + OVERHEAD_S) + lastTestMs / 1000 + OVERHEAD_S : 0)
}

// Contest scoring (ICPC style): more problems first, then less penalty. One number sorts it all.
const BEFORE = { solved: 2, penalty: 94 }
const AC_MINUTE = 47
const WRONG_BEFORE = 2
const WRONG_COST = 20
const scoreOf = (solved: number, penalty: number) => solved * 1_000_000 - penalty

const simulator: Simulator = {
  fields: [
    { id: 'code', label: 'What the code does', options: Object.keys(CODES) },
    { id: 'lang', label: 'Language', options: Object.keys(LANGS) },
    { id: 'sandbox', label: 'Sandbox', options: SANDBOX },
    { id: 'load', label: 'Submissions arriving', options: Object.keys(LOADS) },
    { id: 'slots', label: 'Sandbox slots on all workers', options: ['100', '1k'] },
  ],
  defaults: {
    code: 'Correct solution',
    lang: 'C++',
    sandbox: SANDBOX[2],
    load: 'Busy evening (1k a minute)',
    slots: '100',
  },
  run({ code, lang, sandbox, load, slots }) {
    const c = CODES[code] ?? CODES['Correct solution']
    const L = LANGS[lang] ?? LANGS['C++']
    const level = Math.max(0, SANDBOX.indexOf(sandbox)) // 0 none, 1 container, 2 full
    const lambda = LOADS[load] ?? 200
    const nSlots = slots === '1k' ? 1000 : 100
    const compileFails = c.failAt < 0
    const testsRun = compileFails ? 0 : c.failAt === 0 ? TESTS : c.failAt

    // What the hostile code does to the machine, by sandbox level.
    let damage = ''
    let systemError = false
    let verdict: string
    let failMs = 0 // time of the last test the sandbox saw
    if (compileFails) {
      verdict = 'Compile Error'
    } else if (c.hostile && level < 2) {
      systemError = true
      verdict = 'System Error (judge failure)'
      damage =
        c.hostile === 'memory'
          ? level === 0
            ? 'No memory limit: the 2 GB array fills the worker. The Linux out-of-memory killer picks a victim, often the worker process itself, and every other job on that machine dies with it.'
            : 'A container shares the machine\'s memory unless a limit is set, and none is. The 2 GB array fills the worker, and other jobs on it die.'
          : c.hostile === 'fork'
            ? 'No limit on processes: thousands of copies start in a second, the kernel runs out of process slots and the whole worker freezes.'
            : level === 0
              ? 'The code runs as the worker\'s own user. It reads the worker\'s real files, including its keys, and can call any internal address.'
              : 'The container hides the worker\'s files, but the network is open. The code calls the cloud metadata address and reads the worker\'s temporary cloud credentials.'
    } else if (c.hostile === 'memory') {
      verdict = `Memory Limit Exceeded on test ${c.failAt}`
      failMs = Math.round(L.ref * 0.25)
    } else if (c.hostile === 'fork') {
      verdict = 'Runtime Error on test 1 (fork failed)'
    } else if (c.hostile === 'escape') {
      verdict = 'Runtime Error on test 1 (blocked system call)'
    } else if (c.failAt === 0) {
      verdict = 'Accepted'
      failMs = L.ref
    } else if (code.startsWith('Wrong')) {
      verdict = `Wrong Answer on test ${c.failAt}`
      failMs = Math.round(L.ref * 0.25)
    } else {
      verdict = `Time Limit Exceeded on test ${c.failAt}`
      failMs = L.limit
    }
    const accepted = verdict === 'Accepted'
    const typical = slotSeconds(L, TESTS, L.ref) // a normal accepted submission, for the load step

    const steps: Trace['steps'] = [
      {
        text: `The candidate presses Submit. The API Server checks the size (at most 64 KB) and the rate limit, saves the code in the Submission DB with status Queued, and answers at once with a submission id. It does not run anything yet: running code takes seconds, and the request would hang.`,
        nodes: ['Candidate', 'API Server', 'Submission DB'],
        data: json({ request: 'POST /v1/problems/two-sum/submissions', language: lang, source_bytes: 412, response: { submission_id: 8841207, status: 'Queued' } }),
      },
      {
        text: `The API Server puts a small job on the Submission Queue: only the ids and the language, not the code. If every worker is busy, the job waits in line. The page now polls the verdict every second.`,
        nodes: ['API Server', 'Submission Queue', 'Candidate'],
        data: `queue message: { submission_id: 8841207, problem_id: 1, language: "${lang}", attempt: 1 }\npage: GET /v1/submissions/8841207 → { status: "Queued" } (every 1 s)`,
      },
      {
        text: `A Judge Worker takes the job. It does not delete it yet: the queue hides it for 60 s. If the worker crashes, the job reappears and another worker takes it. The worker loads the code from the Submission DB and the ${TESTS} test cases from the Test Case Store, kept on its local disk after the first use.`,
        nodes: ['Submission Queue', 'Judge Workers', 'Submission DB', 'Test Case Store'],
        data: `visibility timeout: 60 s\ntests: problem 1, version 7, ${TESTS} cases (3 samples + ${TESTS - 3} hidden)\nlocal cache: /var/judge/tests/1/v7 (hit)`,
      },
    ]

    const limits = `cpu ${ms(L.limit)}, wall ${ms(L.limit * WALL_FACTOR)}, memory ${MEM_LIMIT_MB} MB, processes ${PIDS_MAX}, network off`
    steps.push({
      text:
        level === 2
          ? `The worker starts a fresh Sandbox for this one submission. It is a container with its own files and process list, with cgroup limits on CPU, memory and process count, a seccomp filter that allows only the system calls a program needs, no network, and a read-only file system with one small writable folder. The code runs as an unprivileged user.`
          : level === 1
            ? `The worker starts a Sandbox that is a plain container: its own files and process list, but no CPU, memory or process limits, no system call filter and the network left on. It hides the worker's files, and nothing else.`
            : `The worker runs the code as an ordinary process on its own machine, with the worker's own user, files and network. Nothing separates the code from the worker.`,
      nodes: ['Judge Workers', 'Sandbox'],
      data: level === 2 ? `limits: ${limits}\nuser: nobody (uid 65534), root file system read-only, /tmp 16 MB` : level === 1 ? 'limits: none\nnetwork: on\nsyscalls: all allowed' : 'isolation: none',
    })

    if (compileFails) {
      steps.push({
        text: `The worker compiles the code inside the Sandbox, with its own time limit. The compiler stops: ${c.what}. No test is run. The verdict is Compile Error, and the first lines of the compiler's message go back to the candidate.`,
        nodes: ['Judge Workers', 'Sandbox'],
        data: `compile ${lang}: exit code 1\nsolution.cpp:12:5: error: expected ';' before '}' token\nverdict: Compile Error (0 of ${TESTS} tests run)`,
      })
    } else if (systemError) {
      steps.push({
        text: `The code ${c.what}. ${damage} The judge, not the candidate, has now failed. The job comes back from the queue after 60 s and crashes the next worker too, so one bad submission can bring down the whole fleet.`,
        nodes: ['Judge Workers', 'Sandbox', 'Submission Queue'],
        data: `verdict: System Error\nworker health check: failed\njob redelivered: attempt 2, attempt 3 ...`,
      })
    } else {
      const runNote =
        c.hostile === 'memory'
          ? `The code ${c.what}. At ${MEM_LIMIT_MB} MB the cgroup (a Linux limit on a group of processes) kills it. The worker is untouched.`
          : c.hostile === 'fork'
            ? `The code ${c.what}. After ${PIDS_MAX} processes the limit makes the next fork fail, and the program stops with an error. The worker is untouched.`
            : c.hostile === 'escape'
              ? `The code ${c.what}. The seccomp filter refuses both system calls (open on a path outside the allowed folder, and connect) and the kernel kills the program. Nothing left the Sandbox.`
              : accepted
                ? `The worker runs the ${TESTS} tests one by one, each in a fresh process, comparing the output with the expected output. All ${TESTS} match. The slowest test took ${ms(L.ref)} against the ${ms(L.limit)} limit, and the highest memory was ${L.peakMb} MB.`
                : code.startsWith('Wrong')
                  ? `The code ${c.what}. Tests 1 to ${c.failAt - 1} match. On test ${c.failAt} the output differs from the expected output, so the worker stops there (fail fast) and does not run the remaining ${TESTS - c.failAt} tests.`
                  : `The code ${c.what}. Tests 1 to ${c.failAt - 1} are small and pass. Test ${c.failAt} is the first big one: the program is still running at ${ms(L.limit)} of CPU time, so the Sandbox kills it. The wall-clock limit of ${ms(L.limit * WALL_FACTOR)} also stops code that sleeps instead of computing.`
      steps.push({
        text: runNote,
        nodes: ['Judge Workers', 'Sandbox', 'Test Case Store'],
        data: `limits: ${limits}\ntests run: ${testsRun} of ${TESTS}\nverdict: ${verdict}`,
      })
    }

    const secs = compileFails ? L.compile : systemError ? 0 : slotSeconds(L, testsRun, failMs)
    steps.push({
      text: compileFails || !systemError
        ? `The worker writes the verdict, the slowest test time and the peak memory to the Submission DB, then deletes the job from the queue. The polling page shows the result on its next call. Only sample tests show their input; hidden tests show just the number, so nobody can read the answers off the screen. This submission kept one slot busy for about ${Number(secs.toFixed(1))} s.`
        : `The worker never writes a verdict. The Submission DB still says Queued, the candidate keeps waiting, and operators see the health check fail. The fix is to stop the damage at the source: limits and a filter in the Sandbox, and a cap of 3 attempts per job before it goes to a dead-letter queue.`,
      nodes: ['Judge Workers', 'Submission DB', 'Candidate'],
      data: compileFails || !systemError
        ? json({ submission_id: 8841207, status: 'Done', verdict, failed_test: c.failAt > 0 ? c.failAt : null, time_ms: accepted ? L.ref : null, memory_mb: accepted ? L.peakMb : null })
        : 'status: Queued (never updated)',
    })

    if (accepted) {
      const after = { solved: BEFORE.solved + 1, penalty: BEFORE.penalty + AC_MINUTE + WRONG_BEFORE * WRONG_COST }
      steps.push({
        text: `This is a contest, so the worker also updates the Leaderboard, a Redis sorted set (a list kept in score order). Score = problems solved × 1 million − penalty minutes, so one number sorts everything. The candidate had ${BEFORE.solved} problems and ${BEFORE.penalty} minutes. This one was accepted at minute ${AC_MINUTE} after ${WRONG_BEFORE} wrong tries: ${AC_MINUTE} + ${WRONG_BEFORE} × ${WRONG_COST} = ${AC_MINUTE + WRONG_BEFORE * WRONG_COST} minutes more.`,
        nodes: ['Judge Workers', 'Leaderboard'],
        data: `ZADD contest:42 ${scoreOf(after.solved, after.penalty)} user:7731\n  (was ${scoreOf(BEFORE.solved, BEFORE.penalty).toLocaleString('en-US')}: solved ${BEFORE.solved}, penalty ${BEFORE.penalty})\n  now: solved ${after.solved}, penalty ${after.penalty} = ${scoreOf(after.solved, after.penalty).toLocaleString('en-US')}\nZREVRANK contest:42 user:7731 → rank`,
      })
    }

    // Load: do the workers keep up?
    const perSlotMin = 60 / typical
    const capacity = nSlots * perSlotMin
    const util = lambda / capacity
    const backlog = Math.max(0, (lambda - capacity) * 10)
    const waitMin = backlog > 0 ? backlog / capacity : 0
    steps.push({
      text:
        util <= 0.8
          ? `Capacity check. A normal accepted ${lang} submission keeps a slot busy for ${Number(typical.toFixed(1))} s (compile, then ${TESTS} tests). One slot does ${Number(perSlotMin.toFixed(1))} a minute, so ${nSlots} slots do ${shortNumber(Math.round(capacity))} a minute. ${shortNumber(lambda)} a minute is ${pct(util)} of that, so the queue stays short.`
          : util <= 1
            ? `Capacity check. A normal accepted ${lang} submission keeps a slot busy for ${Number(typical.toFixed(1))} s, so ${nSlots} slots do ${shortNumber(Math.round(capacity))} a minute. ${shortNumber(lambda)} a minute is ${pct(util)} of that: it works, but any bump makes a line.`
            : `Capacity check. A normal accepted ${lang} submission keeps a slot busy for ${Number(typical.toFixed(1))} s, so ${nSlots} slots do only ${shortNumber(Math.round(capacity))} a minute. ${shortNumber(lambda)} a minute is ${pct(util)} of that. The queue grows by ${shortNumber(Math.round(lambda - capacity))} jobs every minute. After 10 minutes ${shortNumber(Math.round(backlog))} jobs wait, and the newest one waits about ${Number(waitMin.toFixed(1))} minutes. Add slots, or let the autoscaler start workers when the queue is long.`,
      nodes: ['Submission Queue', 'Judge Workers'],
      data: `slot time = compile + tests = ${L.compile} + ${TESTS} × (${Number(((L.ref * 0.25) / 1000).toFixed(3))} + ${OVERHEAD_S}) ≈ ${Number(typical.toFixed(1))} s\ncapacity = ${nSlots} × 60 ÷ ${Number(typical.toFixed(1))} ≈ ${shortNumber(Math.round(capacity))} a minute\narrivals = ${shortNumber(lambda)} a minute → load ${pct(util)}${backlog > 0 ? `\nbacklog after 10 min ≈ ${shortNumber(Math.round(backlog))} jobs` : ''}`,
    })

    return {
      input: `${code}, ${lang}, ${level === 2 ? 'full sandbox' : level === 1 ? 'container only' : 'no sandbox'}, ${shortNumber(lambda)}/min on ${nSlots} slots → ${verdict}${util > 1 ? `, queue grows ${shortNumber(Math.round(lambda - capacity))}/min` : ''}`,
      steps,
    }
  },
}

export const onlineJudge: StaticTopic = {
  kind: 'static',
  difficulty: 'Advanced',
  id: 'online-judge',
  title: 'Online Judge (LeetCode)',
  blurb: 'How to run strangers\' code safely: a queue, locked-down sandboxes, hidden tests and a contest leaderboard',
  guides: ['primer-asynchronism', 'scale-qmessage-distributed-asynchronous-task-queue-at-quora', 'how-does-docker-work', 'top-8-must-know-docker-concepts'],
  takeaways: [
    'An online judge runs code written by strangers, so safe execution comes first: treat every submission as an attack.',
    'Never run code inside the web request: save it, answer with a submission id, put a small job on a queue and let the page poll.',
    'The sandbox needs several layers: a container for files, cgroups for CPU, memory and processes, seccomp for system calls, and no network.',
    'Limit both CPU time and wall-clock time, and give slower languages a longer limit, or sleeping and slow code will slip through.',
    'Store hidden tests apart from the code, cache them on the workers, stop at the first failure and show only the sample inputs.',
    'Size the workers for the contest start, not the average day: slots needed = arrivals a minute × seconds per submission ÷ 60.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [],
    nodes: [
      { id: 'candidate', label: 'Candidate', shape: 'ellipse', color: 'blue', group: null },
      { id: 'api', label: 'API Server', shape: 'rectangle', color: 'violet', group: null },
      { id: 'problems', label: 'Problem DB', shape: 'rectangle', color: 'green', group: null },
      { id: 'submissions', label: 'Submission DB', shape: 'rectangle', color: 'green', group: null },
      { id: 'queue', label: 'Submission Queue', shape: 'rectangle', color: 'yellow', group: null },
      { id: 'workers', label: 'Judge Workers', shape: 'rectangle', color: 'orange', group: null },
      { id: 'sandbox', label: 'Sandbox', shape: 'rectangle', color: 'orange', group: null },
      { id: 'tests', label: 'Test Case Store', shape: 'rectangle', color: 'green', group: null },
      { id: 'board', label: 'Leaderboard', shape: 'rectangle', color: 'red', group: null },
    ],
    edges: [
      { from: 'candidate', to: 'api', label: 'submit code, then poll', dashed: false },
      { from: 'api', to: 'problems', label: 'read the problem', dashed: false },
      { from: 'api', to: 'submissions', label: 'save as Queued', dashed: false },
      { from: 'api', to: 'queue', label: 'enqueue a job', dashed: false },
      { from: 'queue', to: 'workers', label: 'pull a job', dashed: false },
      { from: 'workers', to: 'submissions', label: 'read code, write verdict', dashed: false },
      { from: 'workers', to: 'tests', label: 'fetch hidden tests', dashed: true },
      { from: 'workers', to: 'sandbox', label: 'compile and run', dashed: false },
      { from: 'workers', to: 'board', label: 'on Accepted: update score', dashed: true },
      { from: 'api', to: 'board', label: 'read ranks', dashed: true },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'problems',
        name: 'problems',
        columns: [
          { name: 'problem_id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'slug', type: 'text', pk: false, fk: null, nullable: false, unique: true },
          { name: 'title', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'statement_md', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'time_limit_ms', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'memory_limit_mb', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'tests_version', type: 'int', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(slug) unique — the page URL looks the problem up by slug'],
      },
      {
        id: 'test_cases',
        name: 'test_cases',
        columns: [
          { name: 'problem_id', type: 'bigint', pk: true, fk: 'problems.problem_id', nullable: false, unique: false },
          { name: 'version', type: 'int', pk: true, fk: null, nullable: false, unique: false },
          { name: 'ordinal', type: 'int', pk: true, fk: null, nullable: false, unique: false },
          { name: 'input_key', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'output_key', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'is_sample', type: 'boolean', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [],
      },
      {
        id: 'submissions',
        name: 'submissions',
        columns: [
          { name: 'submission_id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'user_id', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'problem_id', type: 'bigint', pk: false, fk: 'problems.problem_id', nullable: false, unique: false },
          { name: 'contest_id', type: 'bigint', pk: false, fk: null, nullable: true, unique: false },
          { name: 'language', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'source', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'status', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'verdict', type: 'text', pk: false, fk: null, nullable: true, unique: false },
          { name: 'failed_test', type: 'int', pk: false, fk: null, nullable: true, unique: false },
          { name: 'time_ms', type: 'int', pk: false, fk: null, nullable: true, unique: false },
          { name: 'memory_kb', type: 'int', pk: false, fk: null, nullable: true, unique: false },
          { name: 'created_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(user_id, created_at) — "my submissions"', '(problem_id, user_id) — has this user solved it?', '(status, created_at) — find jobs stuck in Queued'],
      },
      {
        id: 'contest_scores',
        name: 'contest_scores',
        columns: [
          { name: 'contest_id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'user_id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'solved', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'penalty_min', type: 'int', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(contest_id, solved desc, penalty_min) — rebuilds the leaderboard if Redis is lost'],
      },
    ],
    relations: [
      { from: 'problems', to: 'test_cases', kind: 'one-to-many', label: 'is checked by' },
      { from: 'problems', to: 'submissions', kind: 'one-to-many', label: 'receives' },
    ],
  },
  explanation: {
    title: 'Online Judge (LeetCode)',
    summary:
      'An online judge lets people write code for a problem, runs it against hidden tests and answers Accepted, Wrong Answer, Time Limit Exceeded or another verdict. The hard part is that you run code written by strangers on your own machines. A good design saves the code and answers at once, runs it later from a queue, locks each run in a sandbox with strict limits, and keeps the hidden tests and the contest scores safe and fast.',
    sections: [
      {
        heading: 'Overview',
        body: 'A learner opens "Two Sum", writes a solution and presses Submit. Seconds later the page says "Accepted, 120 ms, 18 MB". Behind that, a program nobody has reviewed ran on your server, against tests the learner must never see.\n\nThree things make this different from a normal web app. First, the code is hostile until proven otherwise: it may loop forever, eat all memory, start thousands of processes or try to read your secrets. Second, running code is slow (seconds, not milliseconds), so it cannot happen inside the web request. Third, traffic is spiky: a contest start sends thousands of submissions in one minute.',
      },
      {
        heading: 'Requirements',
        body: '- Show problems and let users submit code in several languages.\n- Run each submission against hidden tests and return a verdict, the slowest time and the peak memory.\n- Run untrusted code safely: it must never harm the machine, read secrets or reach other systems.\n- Give the verdict within a few seconds for a normal day, and keep working at a contest start.\n- Show a live leaderboard during contests.\n- Not required: running code in the browser, or exact timing identical to the microsecond.',
      },
      {
        heading: 'Capacity estimates',
        body: 'An example with 1 million submissions a day, and a contest of 20k people.\n- Average: 1 million ÷ 86,400 s ≈ 12 submissions a second. A contest start can send 12k in a minute = 200 a second, about 17 times the average.\n- Slot time: compile 2 s + 40 tests × (0.03 s run + 0.05 s process start) ≈ 5.3 s for a C++ solution that passes.\n- Slots for the contest start: 200 a second × 5.3 s ≈ 1,060 slots busy at once. At 8 slots a machine that is about 130 machines for a few minutes, so autoscale on queue length.\n- Slots for the average day: 11.6 × 5.3 ≈ 61 slots, about 8 machines.\n- Storage: 40 test cases × 1 MB × 3,000 problems ≈ 120 GB, small. Code: 1 million × 2 KB ≈ 2 GB a day.',
      },
      {
        heading: 'Step by step',
        body: '1. Candidate sends the code to the API Server.\n2. The API Server checks size and rate limits, reads the problem from the Problem DB if needed, and saves the code in the Submission DB as Queued.\n3. The API Server puts a small job on the Submission Queue and returns the submission id.\n4. Candidate polls the API Server for the result every second.\n5. A Judge Worker pulls a job from the Submission Queue and reads the code from the Submission DB.\n6. The worker loads the hidden tests from the Test Case Store (or its local cache).\n7. The worker starts a Sandbox, compiles the code and runs the tests one at a time with strict limits.\n8. The worker writes the verdict to the Submission DB and removes the job from the queue.\n9. On Accepted in a contest, the worker updates the Leaderboard, and the API Server reads ranks from it.',
      },
      {
        heading: 'Components',
        body: '- Candidate: the browser or app where the learner writes code and watches the verdict.\n- API Server: checks, saves and queues submissions, and answers polls and rank requests.\n- Problem DB: problem statements, limits and the current tests version.\n- Submission DB: every submission with its code, status, verdict, time and memory.\n- Submission Queue: holds jobs until a worker is free; it absorbs the contest spike and redelivers a job if a worker dies.\n- Judge Workers: machines that pull jobs, run them in sandboxes and write verdicts. They hold no state.\n- Sandbox: a locked-down box (container, cgroup limits, seccomp filter, no network) that runs one submission.\n- Test Case Store: object storage with each problem\'s input and expected output files, versioned.\n- Leaderboard: a Redis sorted set with each contestant\'s score, for fast rank reads.',
      },
      {
        heading: 'Key decisions',
        body: '- Asynchronous, not in the request: a queue gives a fast answer, absorbs spikes and lets workers scale on their own.\n- Layers of sandbox: a container alone hides files but not memory, processes, system calls or the network. Add cgroups, seccomp and no network. For the most hostile settings, a microVM or gVisor (a user-space kernel that checks every system call) adds one more wall.\n- One fresh sandbox per submission: nothing a previous run left behind (files, processes) can help the next one.\n- Two time limits: CPU time catches loops; wall-clock time (about 2 times more) catches code that sleeps or waits. Slower languages get a longer limit.\n- Fail fast: stop at the first failing test. It saves time, and it leaks less about the hidden tests.\n- Hidden tests stay hidden: show the input only for sample tests, and keep tests out of the sandbox until the run begins.\n- Jobs are at-least-once: a worker that dies leaves the job to be redelivered, so writing the verdict must be safe to repeat (it is: the same submission gets the same verdict).',
      },
      {
        heading: 'Scaling and failure',
        body: '- Workers are stateless: autoscale on queue length or on the oldest job\'s age. Keep a small pool warm, since starting machines takes minutes.\n- Separate queues: a fast queue for "Run" on sample tests, a normal queue for submissions, and a contest queue, so a contest cannot starve ordinary users.\n- Poison jobs: a submission that crashes the worker is retried three times, then moved to a dead-letter queue, and the verdict is System Error.\n- Fairness of timing: the same code can take 120 ms or 180 ms on a busy machine. Run on dedicated cores, repeat a borderline Time Limit Exceeded once, and give some slack.\n- Leaderboard: Redis serves ranks quickly; the contest_scores table can rebuild it. For 20k people, sorted-set operations are O(log n) and trivial; the cost is polling, so cache the top 100 for 1 to 2 s.\n- Cheating: compare code similarity after contests, and never send the expected output to the browser.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- How do you run untrusted code safely?\n- What happens if the code has an infinite loop, a fork bomb or a huge allocation?\n- How do you handle 12k submissions in the first minute of a contest?\n- How do you store and version the test cases?\n- How would you build the live leaderboard?\n- How do you make timing fair across machines and languages?\n- How do you support a new language?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'Judge worker: pull, run each test, write the verdict',
        language: 'javascript',
        source: `// Pull one job, run the tests in a sandbox, and stop at the first failure.
async function judgeOne(queue, db, tests, sandbox) {
  const job = await queue.receive({ visibilityS: 60 }) // hidden from others for 60 s
  const sub = await db.getSubmission(job.submissionId)
  const cases = await tests.load(sub.problemId) // cached on local disk by version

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

// Compare token by token, so a trailing space or newline is not a Wrong Answer.
const sameOutput = (a, b) => a.trim().split(/\\s+/).join(' ') === b.trim().split(/\\s+/).join(' ')

async function finish(db, queue, job, result) {
  await db.saveVerdict(job.submissionId, result) // safe to repeat: same input, same verdict
  await queue.delete(job) // only now does the job disappear
}`,
        versions: [
          {
            language: 'java',
            source: `class JudgeWorker {
  void judgeOne(Queue queue, Db db, Tests tests, Sandbox sandbox) throws Exception {
    Job job = queue.receive(60); // hidden from other workers for 60 s
    Submission sub = db.getSubmission(job.submissionId);
    var cases = tests.load(sub.problemId); // cached on local disk by version

    Build build = sandbox.compile(sub.language, sub.source, 10_000);
    if (!build.ok) { finish(db, queue, job, "Compile Error", 0); return; }

    int slowest = 0;
    for (TestCase t : cases) {
      Run r = sandbox.run(build.binary, t.input, sub.limitMs, sub.limitMs * 2, 256);
      if (r.killedBy.equals("cpu") || r.killedBy.equals("wall")) { finish(db, queue, job, "Time Limit Exceeded", t.n); return; }
      if (r.killedBy.equals("memory")) { finish(db, queue, job, "Memory Limit Exceeded", t.n); return; }
      if (r.exitCode != 0) { finish(db, queue, job, "Runtime Error", t.n); return; }
      if (!r.stdout.trim().equals(t.expected.trim())) { finish(db, queue, job, "Wrong Answer", t.n); return; }
      slowest = Math.max(slowest, r.cpuMs);
    }
    finish(db, queue, job, "Accepted", slowest);
  }
}`,
          },
        ],
      },
      {
        title: 'Start a locked-down sandbox (bash)',
        language: 'bash',
        source: `# One fresh container per submission. Each flag closes one door.
docker run --rm \\
  --network none \\          # no network: cannot call out or reach internal services
  --memory 256m --memory-swap 256m \\  # hard memory cap, no swap
  --cpus 1 \\                # one CPU core
  --pids-limit 64 \\         # stops fork bombs
  --read-only --tmpfs /tmp:size=16m \\ # only a small scratch folder is writable
  --cap-drop ALL --security-opt no-new-privileges \\
  --security-opt seccomp=judge-seccomp.json \\ # allow only the system calls a program needs
  --user 65534:65534 \\      # "nobody", not root
  -v /var/judge/run/8841207:/work:ro \\
  judge-cpp:13 timeout 1 /work/solution < /work/input.txt > /work/output.txt`,
      },
      {
        title: 'Contest leaderboard in Redis',
        language: 'javascript',
        source: `// Score = problems solved × 1 million − penalty minutes. One number sorts everyone.
const score = (solved, penalty) => solved * 1_000_000 - penalty

// On Accepted: the penalty is the minute of the accept + 20 per earlier wrong try.
async function onAccepted(redis, contestId, userId, minute, wrongTries, solved, penalty) {
  const newSolved = solved + 1
  const newPenalty = penalty + minute + wrongTries * 20
  await redis.zadd(\`contest:\${contestId}\`, score(newSolved, newPenalty), \`user:\${userId}\`)
}

// Top 100 and my rank: both O(log n), fine for 20k people.
const top = (redis, id) => redis.zrevrange(\`contest:\${id}\`, 0, 99, 'WITHSCORES')
const rankOf = (redis, id, userId) => redis.zrevrank(\`contest:\${id}\`, \`user:\${userId}\`)`,
        versions: [
          {
            language: 'python',
            source: `def score(solved, penalty):
    return solved * 1_000_000 - penalty  # one number sorts everyone

def on_accepted(redis, contest_id, user_id, minute, wrong_tries, solved, penalty):
    new_solved = solved + 1
    new_penalty = penalty + minute + wrong_tries * 20
    redis.zadd(f"contest:{contest_id}", {f"user:{user_id}": score(new_solved, new_penalty)})

def top(redis, contest_id):
    return redis.zrevrange(f"contest:{contest_id}", 0, 99, withscores=True)

def rank_of(redis, contest_id, user_id):
    return redis.zrevrank(f"contest:{contest_id}", f"user:{user_id}")`,
          },
        ],
      },
    ],
    related: ['Message queue', 'Sandboxing and containers', 'Linux cgroups and seccomp', 'Redis sorted sets', 'Autoscaling workers', 'Dead-letter queue'],
  },
  simulator,
}
