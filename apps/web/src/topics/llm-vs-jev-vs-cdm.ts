import type { Trace } from '@structura/shared'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// One support ticket routed to a team three ways: a plain LLM writing free text (or "JSON mode"),
// a constrained decoding model (an LLM whose next tokens are masked to fit a schema), and a decision
// model (TypeSafe's Jev, whose Choice question returns a probability for every option).
// The model scores below are made-up examples, not measurements; the maths on them is real:
// softmax turns scores into probabilities, the mask removes tokens the schema forbids, and
// confidence here is 1 − entropy ÷ the largest possible entropy (Jev doesn't publish its own formula).

const TEAMS = ['billing', 'technical', 'account'] as const
type Team = (typeof TEAMS)[number]

interface Ticket {
  text: string
  /** The model's raw scores (logits) for each team's first token, and for a chatty "Sure". */
  scores: Record<Team, number>
  sure: number
  freeText: string
  jsonMode: string
}

const TICKETS: Ticket[] = [
  {
    text: 'Charged twice after the app crashed at checkout',
    scores: { billing: 2.0, technical: 1.9, account: -1.5 },
    sure: 2.6,
    freeText: 'Sure! This looks like a billing problem, since the customer was charged twice. But the app crashed, so the technical team may want to look too.',
    jsonMode: '{"team": "payments"}',
  },
  {
    text: 'Please change the email I log in with',
    scores: { billing: -1.0, technical: 0.5, account: 4.0 },
    sure: 2.2,
    freeText: 'Sure! This is an account request, so route it to the account team.',
    jsonMode: '{"route": "account"}',
  },
  {
    text: 'My invoice shows the wrong GST number',
    scores: { billing: 3.6, technical: 0, account: 0.4 },
    sure: 2.4,
    freeText: 'Sure, that is billing.',
    jsonMode: '{"route": "Billing"}',
  },
]
const LABELS = TICKETS.map((t) => t.text)
const METHODS = ['Plain LLM (free text)', 'LLM in JSON mode', 'Constrained decoding (CDM)', 'Decision model (Jev)']
const POLICY = ['No rule', 'Rule: if an app bug caused it, technical owns it']
const THRESHOLD = 0.9

const softmax = (xs: number[]) => {
  const m = Math.max(...xs)
  const e = xs.map((x) => Math.exp(x - m))
  const s = e.reduce((a, b) => a + b, 0)
  return e.map((x) => x / s)
}
const pct = (p: number) => `${(p * 100).toFixed(1)}%`
const confidenceOf = (ps: number[]) => 1 - -ps.reduce((h, p) => h + (p > 0 ? p * Math.log(p) : 0), 0) / Math.log(ps.length)
/** A crude stand-in for the regex a free-text parser uses. */
const teamsIn = (text: string) => TEAMS.filter((t) => new RegExp(`\\b${t}\\b`, 'i').test(text))

function scoresFor(t: Ticket, rule: boolean): Record<Team, number> {
  // The rule only changes the crash ticket: the model reads "app crashed" and moves towards technical.
  return rule && t === TICKETS[0] ? { ...t.scores, technical: t.scores.technical + 1.0 } : t.scores
}

const simulator: Simulator = {
  fields: [
    { id: 'ticket', label: 'Ticket', options: LABELS },
    { id: 'method', label: 'How you ask', options: METHODS },
    { id: 'policy', label: 'Routing rule in the prompt', options: POLICY },
  ],
  defaults: { ticket: LABELS[0], method: METHODS[3], policy: POLICY[0] },
  run(values) {
    const ticket = TICKETS[Math.max(0, LABELS.indexOf(values.ticket))]
    const method = METHODS.includes(values.method) ? values.method : METHODS[2]
    const rule = values.policy === POLICY[1]
    const scores = scoresFor(ticket, rule)
    const probs = softmax(TEAMS.map((t) => scores[t]))
    const order = TEAMS.map((t, i) => ({ t, p: probs[i] })).sort((a, b) => b.p - a.p)
    const steps: Trace['steps'] = []

    steps.push({
      text: `A Support Ticket arrives: "${ticket.text}". The Router App must send it to one of three teams: billing, technical or account.${rule ? ' Its prompt also says: if an app bug caused the problem, technical owns it.' : ''}`,
      nodes: ['Support Ticket', 'Router App', 'Which method?'],
      data: `{ "ticket_id": 88211, "text": "${ticket.text}" }\nteams: billing | technical | account${rule ? '\nrule: app bug → technical' : ''}`,
    })

    if (method === METHODS[0] || method === METHODS[1]) {
      const json = method === METHODS[1]
      steps.push({
        text: json
          ? 'The app asks the LLM for JSON ("JSON mode"). The model still writes one token at a time, but the provider makes sure the result is valid JSON. Valid JSON is not the same as the JSON your code expects: the key and the value can be anything.'
          : 'The app asks the LLM which team should handle it. The model writes its answer one token at a time: each step scores every token it knows and picks one. Nothing stops it from being chatty.',
        nodes: ['Router App', 'LLM (next-token loop)'],
        data: json ? `model output: ${ticket.jsonMode}` : `model output (about ${Math.round(ticket.freeText.split(/\s+/).length * 1.3)} tokens, one decode step each):\n"${ticket.freeText}"`,
      })
      if (json) {
        const parsed = JSON.parse(ticket.jsonMode) as Record<string, string>
        const ok = parsed.route !== undefined && (TEAMS as readonly string[]).includes(parsed.route)
        steps.push({
          text: ok
            ? `The JSON Schema Validator checks it: "route" is there and "${parsed.route}" is one of the allowed teams. This time it worked, but nothing in JSON mode made it work.`
            : `The JSON Schema Validator rejects it: ${parsed.route === undefined ? `there is no "route" key, and "${Object.values(parsed)[0]}" isn't a team` : `"${parsed.route}" isn't in the list ("billing" is, and the check is case-sensitive)`}. The app must ask again (a retry costs a second call) or fall back to a person.`,
          nodes: ['JSON Schema Validator', ok ? 'Auto-route to Team' : 'Human Review Queue'],
          data: `schema: { "route": enum ["billing", "technical", "account"] }\nresult: ${ok ? '✓ valid' : '✕ invalid → retry or review'}`,
        })
        return { input: `${method} · ${ok ? 'valid this time' : 'valid JSON, wrong shape → retry'}`, steps }
      }
      const found = teamsIn(ticket.freeText)
      steps.push({
        text: found.length === 1
          ? `The Free-text Parser (regex) looks for a team name and finds one: "${found[0]}". It works for this answer, but the next one might say "payments" or mention two teams.`
          : `The Free-text Parser (regex) finds ${found.length} team names (${found.join(' and ')}). Which one did the model mean? Code can't tell, so the ticket goes to a person.`,
        nodes: ['Free-text Parser (regex)', found.length === 1 ? 'Auto-route to Team' : 'Human Review Queue'],
        data: `/\\b(billing|technical|account)\\b/gi → [${found.map((f) => `"${f}"`).join(', ')}]`,
      })
      return { input: `${method} · ${found.length === 1 ? `parsed "${found[0]}" (fragile)` : 'two teams named → review'}`, steps }
    }

    if (method === METHODS[2]) {
      const all = softmax([ticket.sure, ...TEAMS.map((t) => scores[t])])
      steps.push({
        text: `A constrained decoding model is a normal LLM with a rule engine in the loop. The schema allows only {"route": "billing" | "technical" | "account"}. The tokens {"route": " are the only legal ones, so they are forced. At the team step, the model's favourite token would be "Sure" (${pct(all[0])}), but the Grammar Mask (allowed tokens) sets every illegal token's score to −∞ (minus infinity) before picking.`,
        nodes: ['Router App', 'Constrained Decoder (CDM)', 'Grammar Mask (allowed tokens)'],
        data: `scores at the team step (logits):\n  "Sure" ${ticket.sure.toFixed(1)}   ✕ masked → −∞\n${TEAMS.map((t) => `  "${t}" ${scores[t].toFixed(1)}   ✓ allowed`).join('\n')}\nafter the mask, softmax over the 3 allowed: ${order.map((o) => `${o.t} ${pct(o.p)}`).join(', ')}`,
      })
      const close = order[0].p < THRESHOLD
      steps.push({
        text: `The decoder picks "${order[0].t}", then the forced "} closes the JSON. The answer always matches the schema, first time. But it is one word with no doubt attached: ${close ? `${order[0].t} had only ${pct(order[0].p)} against ${pct(order[1].p)} for ${order[1].t}, and the app never hears that it was close.` : `here the model gave ${order[0].t} ${pct(order[0].p)}, so it hardly matters.`}`,
        nodes: ['Constrained Decoder (CDM)', 'Auto-route to Team'],
        data: `output: {"route": "${order[0].t}"}\nvalid: always · decode steps: about 6 (most tokens forced) · doubt reported: none`,
      })
      return { input: `CDM → "${order[0].t}"${close ? ` (only ${pct(order[0].p)}, silently)` : ''}`, steps }
    }

    const conf = confidenceOf(probs)
    const top = order[0]
    steps.push({
      text: 'The app sends one Choice question to the Decision Model (Jev Choice) with the Option List (billing, technical, account): each option\'s name and a description. It doesn\'t write an answer token by token: it returns the winning option and a probability for every option.',
      nodes: ['Router App', 'Decision Model (Jev Choice)', 'Option List (billing, technical, account)'],
      data: `{ "state": "${ticket.text}", "model": "jev-latest",\n  "questions": { "team": { "type": "choice", "instructions": "Which team should handle this?",\n    "criteria": { "billing": "Charges, refunds, invoices", "technical": "App bugs, crashes, errors", "account": "Login, email, profile" } } } }`,
    })
    steps.push({
      text: `The answer: ${order.map((o) => `${o.t} ${pct(o.p)}`).join(', ')}. Confidence is ${conf.toFixed(2)} (1 is a single clear winner, 0 is an even spread). The app's rule: auto-route only when the top probability is at least ${THRESHOLD}.`,
      nodes: ['Decision Model (Jev Choice)', 'Confidence ≥ 0.9?'],
      data: `{ "choice": "${top.t}", "confidence": ${conf.toFixed(2)},\n  "probabilities": { ${TEAMS.map((t, i) => `"${t}": ${probs[i].toFixed(3)}`).join(', ')} } }`,
    })
    const auto = top.p >= THRESHOLD
    steps.push({
      text: auto
        ? `${pct(top.p)} is above ${THRESHOLD * 100}%, so the ticket goes straight to ${top.t}. The decision and its probabilities are saved in the Decisions Log, to check the threshold later.`
        : `${pct(top.p)} is below ${THRESHOLD * 100}%, so a person looks at it. This is what probabilities buy you: the hard ${pct(1 - top.p)} of doubt goes to a human, and the clear tickets never do.`,
      nodes: [auto ? 'Auto-route to Team' : 'Human Review Queue', 'Decisions Log'],
      data: `INSERT INTO routing_decisions (ticket_id, method, choice, top_probability, confidence, outcome)\nVALUES (88211, 'jev', '${top.t}', ${top.p.toFixed(3)}, ${conf.toFixed(2)}, '${auto ? 'auto' : 'review'}');`,
    })
    return { input: `Jev → ${top.t} ${pct(top.p)} → ${auto ? 'auto-routed' : 'human review'}`, steps }
  },
}

export const llmVsJevVsCdm: StaticTopic = {
  kind: 'static',
  difficulty: 'Intermediate',
  id: 'llm-vs-jev-vs-cdm',
  title: 'LLM vs Jev vs Constrained Decoding',
  blurb: 'Three ways to get one decision from a model: free text, a schema-constrained LLM, or a decision model with probabilities',
  guides: [],
  takeaways: [
    'A plain LLM writes text one token at a time, so a routing answer can be chatty, mention two teams or invent a name your code doesn\'t know.',
    'JSON mode only promises valid JSON; the keys and values can still be wrong, so you still need a schema check and retries.',
    'Constrained decoding masks every token the schema forbids before the model picks, so the output always fits: valid is guaranteed, right is not.',
    'A decision model like Jev answers a fixed-choice question with a probability for every option, so borderline cases can go to a person.',
    'Route on a threshold (auto when the top option is at least 0.9, review otherwise), and tune it on your own labelled tickets.',
    'Let the model reason before you constrain it, give closed lists an "other" option, and measure accuracy, not just validity.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'llm', label: 'Plain LLM' },
      { id: 'cdm', label: 'Constrained decoding' },
      { id: 'jev', label: 'Decision model' },
      { id: 'app', label: 'Your app' },
    ],
    nodes: [
      { id: 'ticket', label: 'Support Ticket', shape: 'ellipse', color: 'blue', group: null },
      { id: 'router', label: 'Router App', shape: 'rectangle', color: 'violet', group: 'app' },
      { id: 'which', label: 'Which method?', shape: 'diamond', color: 'violet', group: 'app' },
      { id: 'llm', label: 'LLM (next-token loop)', shape: 'rectangle', color: 'violet', group: 'llm' },
      { id: 'parser', label: 'Free-text Parser (regex)', shape: 'rectangle', color: 'orange', group: 'llm' },
      { id: 'validator', label: 'JSON Schema Validator', shape: 'rectangle', color: 'orange', group: 'llm' },
      { id: 'cdm', label: 'Constrained Decoder (CDM)', shape: 'rectangle', color: 'violet', group: 'cdm' },
      { id: 'mask', label: 'Grammar Mask (allowed tokens)', shape: 'rectangle', color: 'red', group: 'cdm' },
      { id: 'jev', label: 'Decision Model (Jev Choice)', shape: 'rectangle', color: 'violet', group: 'jev' },
      { id: 'options', label: 'Option List (billing, technical, account)', shape: 'rectangle', color: 'green', group: 'jev' },
      { id: 'gate', label: 'Confidence ≥ 0.9?', shape: 'diamond', color: 'violet', group: 'app' },
      { id: 'auto', label: 'Auto-route to Team', shape: 'rectangle', color: 'blue', group: 'app' },
      { id: 'review', label: 'Human Review Queue', shape: 'rectangle', color: 'yellow', group: 'app' },
      { id: 'log', label: 'Decisions Log', shape: 'rectangle', color: 'green', group: 'app' },
    ],
    edges: [
      { from: 'ticket', to: 'router', label: 'new ticket', dashed: false },
      { from: 'router', to: 'which', label: 'pick a method', dashed: false },
      { from: 'which', to: 'llm', label: 'free text / JSON mode', dashed: false },
      { from: 'llm', to: 'parser', label: 'free text', dashed: false },
      { from: 'llm', to: 'validator', label: 'JSON', dashed: false },
      { from: 'which', to: 'cdm', label: 'schema', dashed: false },
      { from: 'mask', to: 'cdm', label: 'only legal tokens', dashed: true },
      { from: 'which', to: 'jev', label: 'choice question', dashed: false },
      { from: 'options', to: 'jev', label: 'names + descriptions', dashed: true },
      { from: 'jev', to: 'gate', label: 'probabilities', dashed: false },
      { from: 'parser', to: 'auto', label: 'one team found', dashed: true },
      { from: 'parser', to: 'review', label: 'none or two', dashed: true },
      { from: 'validator', to: 'auto', label: 'valid', dashed: true },
      { from: 'validator', to: 'review', label: 'invalid after retry', dashed: true },
      { from: 'cdm', to: 'auto', label: 'always valid', dashed: false },
      { from: 'gate', to: 'auto', label: 'yes', dashed: false },
      { from: 'gate', to: 'review', label: 'no', dashed: false },
      { from: 'auto', to: 'log', label: 'record', dashed: true },
      { from: 'review', to: 'log', label: 'record + human label', dashed: true },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'routing_decisions',
        name: 'routing_decisions',
        columns: [
          { name: 'id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'ticket_id', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'method', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'model', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'choice', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'top_probability', type: 'numeric', pk: false, fk: null, nullable: true, unique: false },
          { name: 'confidence', type: 'numeric', pk: false, fk: null, nullable: true, unique: false },
          { name: 'outcome', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'human_label', type: 'text', pk: false, fk: null, nullable: true, unique: false },
          { name: 'created_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(ticket_id)', '(created_at) WHERE human_label IS NOT NULL: the labelled set for tuning the threshold'],
      },
    ],
    relations: [],
  },
  explanation: {
    title: 'LLM vs Jev vs Constrained Decoding',
    summary:
      'When your code needs one answer from a fixed list (which team gets this ticket?), there are three ways to ask. A plain LLM writes free text that you must parse, and even "JSON mode" can return the wrong keys. A constrained decoding model (CDM) masks every token the schema forbids, so the answer always fits, but it gives no sense of doubt. A decision model such as TypeSafe\'s Jev answers a choice question with a probability for every option, so you can auto-route the clear cases and send the close ones to a person.',
    sections: [
      {
        heading: 'Overview',
        body: 'The example is a support desk with three teams: billing, technical and account. "Charged twice after the app crashed" is the hard ticket: is it billing or technical?\n\n- **LLM**: a model that writes text one token at a time.\n- **CDM** (constrained decoding model): the same kind of LLM, with a rule engine that blocks tokens that would break your schema.\n- **Jev**: a decision model from TypeSafe. Its Choice question takes a list of options with descriptions and returns the winner, a probability for each option, and a confidence.\n\nTry the simulator: send the crash ticket each way, then add the routing rule and watch which methods notice.',
      },
      {
        heading: 'Requirements',
        body: '- Every ticket gets exactly one of the three teams (or goes to a person).\n- The answer is something code can use without guessing.\n- Clear tickets are routed with no human; doubtful ones go to a person.\n- Every decision is logged, so you can measure how often the router is right.',
      },
      {
        heading: 'Capacity estimates',
        body: '- 50k tickets a day is about 0.58 a second (50k ÷ 86,400).\n- A free-text answer is about 30 to 40 output tokens; a constrained answer like {"route":"billing"} is about 6, and only one of those steps is a real choice.\n- If JSON mode fails 1 time in 20, that is 2.5k retries a day, each a full second call.\n- With a 0.9 threshold, the share sent to people is whatever share of tickets has no option above 90%: measure it on a day of real tickets before going live.',
      },
      {
        heading: 'Step by step',
        body: '1. A Support Ticket reaches the Router App, which decides at Which method? how to ask.\n2. Plain: the LLM (next-token loop) writes text; the Free-text Parser (regex) or the JSON Schema Validator tries to read a team from it.\n3. Constrained: the Constrained Decoder (CDM) writes JSON, and at every step the Grammar Mask (allowed tokens) removes tokens the schema forbids.\n4. Decision model: the Decision Model (Jev Choice) gets the ticket and the Option List (billing, technical, account), and returns a probability for each team.\n5. Confidence ≥ 0.9? sends clear cases to Auto-route to Team and doubtful ones to the Human Review Queue.\n6. Every outcome goes into the Decisions Log, with the human\'s label when a person decided.',
      },
      {
        heading: 'Components',
        body: '- Support Ticket: the customer\'s message.\n- Router App: your code; asks the model and acts on the answer.\n- Which method?: free text, JSON mode, constrained decoding or a decision model.\n- LLM (next-token loop): scores every token, picks one, repeats until done.\n- Free-text Parser (regex): searches the text for a team name; breaks on synonyms and on answers naming two teams.\n- JSON Schema Validator: checks keys and allowed values; a failure means a retry or a person.\n- Constrained Decoder (CDM): an LLM whose every step is limited to tokens that keep the output valid.\n- Grammar Mask (allowed tokens): the rule engine (a state machine built from the schema) that sets illegal tokens\' scores to minus infinity.\n- Decision Model (Jev Choice): answers a fixed-choice question with a winner, a probability per option and a confidence.\n- Option List (billing, technical, account): each option\'s name and a description that tells it apart.\n- Confidence ≥ 0.9?: the app\'s rule for when to trust the answer.\n- Auto-route to Team: sends the ticket on with no human.\n- Human Review Queue: tickets a person decides.\n- Decisions Log: every decision, its probabilities and the human\'s label, for tuning.',
      },
      {
        heading: 'Key decisions',
        body: '- Use constrained decoding whenever code reads the answer and a typed answer is enough.\n- Use a decision model when you need to know how sure the answer is, to send borderline cases to people.\n- Give every closed list an "other" option: a constrained model must pick something even when nothing fits.\n- Let the model reason in free text first if the decision is hard, then constrain only the final answer.\n- Choose the threshold from data: label a few hundred real tickets and see what accuracy each threshold gives.',
      },
      {
        heading: 'Scaling and failure',
        body: '- A provider changes models: valid output stays valid, but answers can shift. Re-run your labelled set on every change.\n- The schema grows (more teams, nested fields): check that your engine supports every JSON Schema feature you use; engines differ.\n- Too many tickets go to review: lower the threshold only if the labelled set shows accuracy stays high, or improve the option descriptions.\n- A decision model is a narrow, separate service: it is one more vendor and one more call, so measure its cost and speed against the LLM you already use.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- What is the difference between JSON mode and structured outputs?\n- How does constrained decoding work without retraining the model?\n- Your output is valid JSON but the answer is wrong. What now?\n- How would you send only uncertain cases to a person?\n- Why might forcing JSON make the model less accurate?\n- When would you add a separate decision model instead of using the LLM you have?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'Constrained output: a schema the model must follow',
        language: 'javascript',
        source: `// OpenAI Structured Outputs: strict mode turns the schema into a constraint on decoding.
import OpenAI from 'openai'
const openai = new OpenAI()

const res = await openai.chat.completions.create({
  model: 'gpt-4.1-mini',
  messages: [
    { role: 'system', content: 'Route the support ticket. If an app bug caused it, technical owns it.' },
    { role: 'user', content: 'Charged twice after the app crashed at checkout' },
  ],
  response_format: {
    type: 'json_schema',
    json_schema: {
      name: 'route',
      strict: true, // every key required, no extra keys: the output always fits
      schema: {
        type: 'object',
        properties: { route: { type: 'string', enum: ['billing', 'technical', 'account', 'other'] } },
        required: ['route'],
        additionalProperties: false,
      },
    },
  },
})
const { route } = JSON.parse(res.choices[0].message.content) // always one of the four`,
        versions: [
          {
            language: 'python',
            source: `# Outlines on your own model: the type becomes a token mask.
from typing import Literal
import outlines
from transformers import AutoModelForCausalLM, AutoTokenizer

name = "Qwen/Qwen2.5-0.5B-Instruct"
model = outlines.from_transformers(
    AutoModelForCausalLM.from_pretrained(name), AutoTokenizer.from_pretrained(name)
)
Team = Literal["billing", "technical", "account", "other"]
route = model("Route this ticket: Charged twice after the app crashed at checkout\\nTeam:", Team)
print(route)  # always one of the four labels`,
          },
        ],
      },
      {
        title: 'A decision model: Jev\'s Choice question',
        language: 'javascript',
        source: `// The request shape follows TypeSafe's Choice docs; check docs.typesafe.ai/api for the
// endpoint and the auth header before using it.
const res = await fetch('https://api.typesafe.ai/v1/systemone', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: \`Bearer \${process.env.TYPESAFE_API_KEY}\` },
  body: JSON.stringify({
    state: 'Charged twice after the app crashed at checkout',
    model: 'jev-latest',
    questions: {
      team: {
        type: 'choice',
        instructions: 'Which team should handle this?',
        criteria: { // option name → a description that tells it apart
          billing: 'Charges, refunds, invoices',
          technical: 'App bugs, crashes, errors',
          account: 'Login, email, profile',
        },
      },
    },
  }),
})
const { answers } = await res.json()
// An example answer (Jev's own numbers will differ):
// answers.team = { type: 'choice', choice: 'billing', confidence: 0.31,
//                  probabilities: { billing: 0.517, technical: 0.468, account: 0.016 } }`,
      },
      {
        title: 'Route on a threshold, log everything',
        language: 'javascript',
        source: `const THRESHOLD = 0.9 // a starting point: tune it on labelled tickets

export async function route(ticket, answer) {
  const [top, p] = Object.entries(answer.probabilities).sort((a, b) => b[1] - a[1])[0]
  const outcome = p >= THRESHOLD ? 'auto' : 'review'
  await db.insert('routing_decisions', {
    ticket_id: ticket.id, method: 'jev', model: 'jev-latest',
    choice: top, top_probability: p, confidence: answer.confidence, outcome,
  })
  return outcome === 'auto' ? sendToTeam(top, ticket) : sendToReview(ticket, answer.probabilities)
}`,
        versions: [
          {
            language: 'java',
            source: `static final double THRESHOLD = 0.9;

Outcome route(Ticket ticket, Map<String, Double> probabilities, double confidence) {
  Map.Entry<String, Double> top = probabilities.entrySet().stream()
      .max(Map.Entry.comparingByValue()).orElseThrow();
  boolean auto = top.getValue() >= THRESHOLD;
  decisions.save(new RoutingDecision(ticket.id(), "jev", top.getKey(), top.getValue(), confidence, auto ? "auto" : "review"));
  return auto ? teams.send(top.getKey(), ticket) : review.send(ticket, probabilities);
}`,
          },
          {
            language: 'python',
            source: `THRESHOLD = 0.9

def route(ticket, answer):
    top, p = max(answer["probabilities"].items(), key=lambda kv: kv[1])
    outcome = "auto" if p >= THRESHOLD else "review"
    db.insert("routing_decisions", ticket_id=ticket.id, method="jev", choice=top,
              top_probability=p, confidence=answer["confidence"], outcome=outcome)
    return send_to_team(top, ticket) if outcome == "auto" else send_to_review(ticket, answer["probabilities"])`,
          },
        ],
      },
      {
        title: 'Constrained decoding in 20 lines (how the mask works)',
        language: 'javascript',
        source: `// One decoding step, by hand. The model gives a score (logit) to every token it knows.
const scores = { Sure: 2.6, The: 1.1, billing: 2.0, technical: 1.9, account: -1.5 }
const allowed = new Set(['billing', 'technical', 'account']) // what the schema allows here

// 1. Mask: a forbidden token's score becomes -Infinity, so its probability becomes 0.
const masked = Object.fromEntries(Object.entries(scores).map(([t, s]) => [t, allowed.has(t) ? s : -Infinity]))

// 2. Softmax turns scores into probabilities that add up to 1.
const max = Math.max(...Object.values(masked))
const exp = Object.fromEntries(Object.entries(masked).map(([t, s]) => [t, Math.exp(s - max)]))
const sum = Object.values(exp).reduce((a, b) => a + b, 0)
const probs = Object.fromEntries(Object.entries(exp).map(([t, e]) => [t, e / sum]))

// 3. Pick the most likely legal token.
const pick = Object.entries(probs).sort((a, b) => b[1] - a[1])[0][0]
console.log(probs) // { Sure: 0, The: 0, billing: 0.517, technical: 0.468, account: 0.016 }
console.log(pick) // "billing": valid, but a near tie that nobody reports`,
      },
    ],
    related: ['Tool calling', 'LLM guardrails', 'LLM inference', 'AI agent'],
  },
  simulator,
}
