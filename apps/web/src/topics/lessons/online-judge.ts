import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'Strangers\' code on your machines',
      text: 'An online judge runs code that users wrote, then compares its answers with hidden tests. That code can loop forever, use all the memory or try to read your secrets. So the first rule is: every submission is an attack until it is proven safe.',
      focus: ['Candidate', 'Judge Workers'],
      remember: 'Safe running comes before everything else.',
    },
    {
      title: 'Save, answer, queue',
      text: 'Running code takes seconds, so it can\'t happen inside the web request. The API Server saves the code as Queued, returns a submission id, and puts a small job on a queue. The page then asks for the result once a second.',
      focus: ['Candidate', 'API Server', 'Submission DB', 'Submission Queue'],
      example: 'POST /submissions → { submission_id: 8841207, status: "Queued" }',
    },
    {
      title: 'Workers pull jobs',
      text: 'A Judge Worker takes a job, but the queue only hides it for 60 seconds. If the worker dies, the job shows up again and another worker takes it. The job is deleted last, after the verdict is saved.',
      focus: ['Submission Queue', 'Judge Workers', 'Submission DB'],
      remember: 'Delete the job last.',
    },
    {
      title: 'A container is not enough',
      text: 'A container gives code its own files, but it shares the kernel and the machine. So add cgroup limits for memory, CPU and processes, a seccomp filter for system calls, and no network. Start a fresh sandbox for every submission.',
      focus: ['Judge Workers', 'Sandbox'],
      example: 'memory 256 MB · 64 processes\nno network · read-only files',
      remember: 'Each attack needs its own limit.',
    },
    {
      title: 'Two clocks',
      text: 'CPU time counts only real computing. A program that sleeps uses almost none, so a CPU limit alone never stops it. Add a wall-clock limit of about twice as much. Slower languages get a longer limit.',
      focus: ['Sandbox'],
      example: 'C++ 1 s · Java 2 s · Python 3 s\nwall limit = 2 × CPU limit',
    },
    {
      title: 'Hidden tests',
      text: 'Tests live in the Test Case Store, with a version number. Workers keep a copy on disk. The worker stops at the first failing test, and only sample tests show their input. If users could see all tests, they would hard-code the answers.',
      focus: ['Judge Workers', 'Test Case Store'],
      example: '40 tests: 3 samples + 37 hidden\nWrong Answer on test 17',
    },
    {
      title: 'A contest leaderboard',
      text: 'The ranking is a Redis sorted set. The score is problems solved × 1 million minus penalty minutes, so one number sorts everyone. The worker updates it only after an Accepted verdict.',
      focus: ['Judge Workers', 'Leaderboard'],
      example: '3 solved, 181 min penalty\n3 × 1,000,000 − 181 = 2,999,819',
    },
    {
      title: 'Size for the contest start',
      text: 'A normal day is about 12 submissions a second. A contest start can send 200. One C++ submission keeps a slot busy for about 5.3 seconds, so 200 a second needs about 1,060 slots at once. Use the queue as a buffer, and add workers when the queue gets old.',
      focus: ['Submission Queue', 'Judge Workers'],
      example: '200/s × 5.3 s ≈ 1,060 slots\n÷ 8 slots a machine ≈ 130 machines',
      remember: 'Plan for the peak, not the average.',
    },
  ],
  quiz: [
    {
      question: 'Why does the API Server answer "Queued" instead of waiting for the verdict?',
      options: ['Running code takes seconds, and a queue absorbs contest spikes', 'The database is too slow to read', 'Browsers can\'t wait for a response', 'It saves memory in the sandbox'],
      answer: 0,
      why: 'Compiling and running 40 tests takes seconds. A queue also lets workers scale on their own.',
    },
    {
      question: 'A submission calls sleep(100) in a loop and uses almost no CPU. Which limit stops it?',
      options: ['The CPU time limit', 'The memory limit', 'The wall-clock time limit', 'The process limit'],
      answer: 2,
      why: 'Sleeping is waiting, not computing. Only a wall-clock limit counts waiting time.',
    },
    {
      question: 'Your sandbox is a plain container with no limits. Which attack still hurts the worker?',
      options: ['Reading the worker\'s own files', 'A fork bomb or a 2 GB array', 'Writing to the read-only file system', 'Becoming the root user of the machine'],
      answer: 1,
      why: 'A container hides files, but it shares the machine\'s memory and process slots. cgroup limits stop both attacks.',
    },
  ],
}

export default lesson
