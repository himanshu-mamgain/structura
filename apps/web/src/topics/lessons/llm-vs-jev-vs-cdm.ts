import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'One answer from a list',
      text: 'A support ticket must go to billing, technical or account. Your code needs exactly one of those words. There are three ways to ask a model for it.',
      focus: ['Support Ticket', 'Router App', 'Which method?'],
      example: '"Charged twice after the app crashed at checkout"',
    },
    {
      title: 'A plain LLM writes text',
      text: 'An LLM writes one token at a time, picking from tens of thousands. Nothing stops it from saying "Sure!" or naming two teams. Your code then has to dig the answer out with a pattern.',
      focus: ['LLM (next-token loop)', 'Free-text Parser (regex)'],
      example: '"Sure! This looks like billing… but technical may want to look too."',
    },
    {
      title: 'JSON mode is not enough',
      text: 'JSON mode only promises text that parses as JSON. The key and the value can still be wrong. You still need a schema check and a retry.',
      focus: ['JSON Schema Validator'],
      example: '{"team": "payments"}   ← valid JSON, wrong answer',
      remember: 'Valid JSON is not the JSON you asked for.',
    },
    {
      title: 'Constrained decoding: a mask',
      text: 'A CDM is the same LLM with a rule engine in the loop. Before each pick, every token the schema forbids gets a score of minus infinity. So the model can only write what fits.',
      focus: ['Constrained Decoder (CDM)', 'Grammar Mask (allowed tokens)'],
      example: '"Sure" 2.6 → masked · billing 2.0 · technical 1.9 · account −1.5',
    },
    {
      title: 'Always valid, never doubtful',
      text: 'The CDM answers {"route": "billing"} every time, with no retries. But billing won by only 51.7% to 46.8%, and the answer doesn\'t say so.',
      focus: ['Constrained Decoder (CDM)', 'Auto-route to Team'],
      remember: 'Constrained decoding fixes the shape, not the meaning.',
    },
    {
      title: 'Jev: a probability per option',
      text: 'Jev is TypeSafe\'s decision model. You send the text and the options with descriptions. It returns the winner, a probability for every option and a confidence.',
      focus: ['Decision Model (Jev Choice)', 'Option List (billing, technical, account)'],
      example: 'billing 0.517 · technical 0.468 · account 0.016',
    },
    {
      title: 'A threshold decides',
      text: 'Auto-route when the top option has at least 90%. Below that, a person decides. Clear tickets never wait, and close ones get a human.',
      focus: ['Confidence ≥ 0.9?', 'Auto-route to Team', 'Human Review Queue'],
      example: 'change my email → account 96.4% → auto',
    },
    {
      title: 'Log it and tune it',
      text: 'Save every decision with its probabilities and the person\'s final label. Use those to pick the threshold and to catch a model change that makes answers worse.',
      focus: ['Decisions Log'],
    },
  ],
  quiz: [
    {
      question: 'A model in JSON mode returns {"team": "payments"}. What went wrong?',
      options: [
        'Nothing: it is valid JSON',
        'JSON mode only guarantees valid JSON, not your keys or allowed values',
        'The model ran out of tokens',
        'Constrained decoding was too strict',
      ],
      answer: 1,
      why: 'JSON mode checks only that the text parses. A schema with an enum (structured outputs) would have forced "route" and one of the teams.',
    },
    {
      question: 'How does constrained decoding stop the model from writing "Sure!"?',
      options: [
        'It retrains the model on JSON examples',
        'It deletes "Sure!" after the model writes it',
        'It sets forbidden tokens\' scores to minus infinity before each pick',
        'It asks the model again until it obeys',
      ],
      answer: 2,
      why: 'The mask happens inside the loop: a token with a score of minus infinity has probability 0, so it can never be picked. The weights don\'t change.',
    },
    {
      question: 'Why would you use a decision model like Jev instead of a CDM?',
      options: [
        'To get a probability for every option and send close cases to a person',
        'Because a CDM\'s output is sometimes invalid',
        'To let the model write a reply to the customer',
        'Because it never makes mistakes',
      ],
      answer: 0,
      why: 'Both give a valid choice. Jev also gives how sure it is, which lets a threshold send doubtful tickets to review. It can still be wrong.',
    },
  ],
}

export default lesson
