import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'A process is a running program',
      text: 'When you start your server, the operating system makes a process. It gets its own memory, its own open files and a number called a PID. Other processes can\'t see its memory.',
      focus: ['Process (own memory)', 'Kernel (system calls)'],
      example: 'node server.js  →  process 4127',
    },
    {
      title: 'A thread runs the code',
      text: 'A thread is one line of execution inside a process. Every process starts with one. Threads of one process share its heap, but each has its own stack and registers.',
      focus: ['Worker Threads', 'Shared Heap', 'Thread Stacks'],
      remember: 'Threads share memory. Processes share nothing by default.',
    },
    {
      title: 'Private addresses',
      text: 'Each process has a page table that maps its addresses to real RAM, in 4 KB pages. Two processes can use the same address and reach different memory. That is how one can\'t break another.',
      focus: ['Virtual Memory (page table)', 'Physical RAM'],
    },
    {
      title: 'Taking turns on the cores',
      text: 'A core runs one thread at a time. The scheduler gives threads short turns of a few milliseconds. Changing the thread on a core is a context switch; between processes it also swaps the page table, so it costs more.',
      focus: ['CPU Scheduler', 'CPU Cores'],
    },
    {
      title: 'Waiting work: one thread is enough',
      text: 'A request that waits 50 ms for the database needs only 1 ms of CPU. Node\'s event loop starts the next request while it waits. One thread starts 1,000 in about 1 second.',
      focus: ['Event Loop (main thread)'],
      example: '1,000 × 1 ms = 1 s, + 50 ms for the last answer',
    },
    {
      title: 'Computing work: one per core',
      text: 'A 20 ms image resize keeps a core busy. One core does 50 a second, so 1,000 take 20 s. With 4 threads or processes on 4 cores it is 5 s. 200 threads on 4 cores are not faster.',
      focus: ['Worker Threads', 'CPU Cores'],
      remember: 'CPU work: as many threads as cores.',
    },
    {
      title: 'Shared data needs a lock',
      text: 'hits = hits + 1 is read, add, write. Two threads can both read 41 and both write 42, so one hit is lost. A mutex lets one thread in at a time; an atomic add does it in one step.',
      focus: ['Mutex', 'Shared Heap'],
      example: 'thread 1 reads 41, thread 2 reads 41, both write 42',
    },
    {
      title: 'Deadlock',
      text: 'Thread 1 holds lock A and wants B. Thread 2 holds B and wants A. Both wait forever. Always taking locks in the same order makes the circle impossible.',
      focus: ['Mutex', 'Deadlock?'],
      remember: 'One lock order everywhere.',
    },
    {
      title: 'Processes for isolation',
      text: 'Separate processes share no memory, so one crash stays inside one. They talk through pipes, sockets or a database. A mutex in one process can\'t protect data in another.',
      focus: ['Second Process', 'IPC (pipe, socket)'],
    },
  ],
  quiz: [
    {
      question: 'What do two threads of the same process share?',
      options: [
        'Their stacks',
        'Their CPU registers',
        'The heap and open files',
        'Nothing at all',
      ],
      answer: 2,
      why: 'Threads share the process\'s memory (the heap, globals and code) and its open files. Each has its own stack and registers.',
    },
    {
      question: '1,000 requests each need 20 ms of CPU. How long do they take with 200 threads on 4 cores?',
      options: [
        'About 5 s',
        'About 100 ms',
        'About 20 s',
        'About 1 s',
      ],
      answer: 0,
      why: 'Only 4 threads can run at once: 4 × 50 = 200 a second, so 1,000 take 5 s. The extra threads just take turns.',
    },
    {
      question: 'Which change makes a deadlock between two locks impossible?',
      options: [
        'Adding more threads',
        'Taking the locks in the same order everywhere',
        'Making the critical section longer',
        'Using two processes instead',
      ],
      answer: 1,
      why: 'A deadlock needs a circular wait. If every thread takes A before B, no thread can hold B while waiting for A.',
    },
  ],
}

export default lesson
