import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'One request, many services',
      text: 'A checkout touches Checkout, Inventory and Payment. If it takes 2 seconds, which service was slow? Logs show each service alone. Metrics show averages. You need the story of one request.',
      focus: ['Client', 'Checkout Service', 'Inventory Service', 'Payment Service'],
    },
    {
      title: 'Traces and spans',
      text: 'A trace is the whole story of one request. A span is one timed step in it, like "Payment: POST /charge, 63 ms". Each span knows its parent, so the spans form a tree.',
      focus: ['Checkout Service', 'Tracing SDK'],
      example: 'This checkout makes 7 spans:\ncheckout 3, inventory 2, payment 2',
    },
    {
      title: 'The header carries the id',
      text: 'The first service makes a random trace id. It adds that id, and its own span id, to a header on every call. The next service reads the header and continues the same trace.',
      focus: ['Checkout Service', 'Payment Service'],
      example: 'traceparent: 00-4bf92f35…4736-00f067aa0ba902b7-01\nversion - trace id - parent span - flags',
      remember: 'If one hop forgets to pass the header, the trace splits in two.',
    },
    {
      title: 'Never slow the request',
      text: 'Finished spans wait in memory. The SDK sends them in batches to a Collector Agent on the same machine. If the buffer is full, spans are dropped. The user never waits for tracing.',
      focus: ['Tracing SDK', 'Collector Agent'],
    },
    {
      title: 'Group by trace id',
      text: 'The agent puts spans on a queue, using the trace id as the key. All spans of one trace go to the same partition, so one Sampler sees the whole trace.',
      focus: ['Collector Agent', 'Span Queue', 'Sampler'],
    },
    {
      title: 'Too much data',
      text: 'At 1k requests a second with 7 spans each, that is 7k spans a second. At 500 bytes a span, it is 3.5 MB a second, or 302.4 GB a day. So we keep only some traces. This is sampling.',
      focus: ['Sampler', 'Trace Store'],
      example: '1k × 7 × 500 B × 86,400 s = 302.4 GB a day',
    },
    {
      title: 'Head or tail sampling',
      text: 'Head sampling decides at the start, from the trace id: keep 1%. It is cheap, but it throws away 99% of the failing requests too. Tail sampling waits until the trace is finished, then keeps every error and slow trace.',
      focus: ['Tracing SDK', 'Sampler'],
      remember: 'Tail sampling costs memory: it holds every span for about 30 seconds.',
    },
    {
      title: 'Store and search',
      text: 'Kept spans go to the Trace Store, keyed by trace id, so one read loads a whole trace. A small Trace Index holds the service, duration and error flag of each trace, so you can search for "slow checkouts".',
      focus: ['Trace Store', 'Trace Index'],
    },
    {
      title: 'The waterfall',
      text: 'The Trace UI draws one bar per span, placed by start time. The longest bar is the answer: here the card gateway took 1.8 s of a 1.865 s request.',
      focus: ['Trace UI', 'Query Service', 'Trace Store'],
      example: 'checkout   |████████████████████| 1865 ms\n payment   |  ███████████████████| 1809 ms\n gateway   |  ███████████████████| 1800 ms',
    },
  ],
  quiz: [
    {
      question: 'What makes spans from different services part of one trace?',
      options: ['They run on the same server', 'They share a trace id passed in a header', 'They have the same name', 'They finish at the same time'],
      answer: 1,
      why: 'Each service copies the trace id from the incoming header onto its spans and its outgoing calls.',
    },
    {
      question: 'Head sampling keeps 1% of traces. What is its main weakness?',
      options: ['It is slow', 'It needs a lot of memory', 'It decides before it knows, so 99% of failing requests are dropped too', 'It cannot use trace ids'],
      answer: 2,
      why: 'The decision is made at the start, before anyone knows the request will be slow or fail.',
    },
    {
      question: 'Why key the Span Queue by trace id?',
      options: ['So all spans of a trace reach one Sampler', 'To make spans smaller', 'To sort traces by time', 'To hide the service names'],
      answer: 0,
      why: 'Tail sampling needs the whole trace in one place to judge it.',
    },
  ],
}

export default lesson
