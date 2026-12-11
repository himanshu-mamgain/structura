# LLM vs Jev vs Constrained Decoding

> 💡 **TL;DR**: When code needs one answer from a fixed list ("which team gets this ticket?"), you can ask a model three ways. A plain **LLM** (large language model) writes free text that you must parse, and even "JSON mode" can return the wrong keys. A **constrained decoding model (CDM)** is the same LLM with a rule engine that blocks every token your schema forbids, so the answer always fits, but it tells you nothing about doubt. A **decision model** such as TypeSafe's **Jev** answers a choice question with a probability for every option, so you can auto-route the clear cases and send the close ones to a person. Valid is not the same as right: whichever you pick, measure accuracy on real examples.

## What the three are

**An LLM** is a model that writes text one **token** at a time. A token is a word or a piece of a word. At each step the model gives a score (a **logit**) to every token it knows, usually tens of thousands of them, turns the scores into probabilities, picks one, adds it to the text and repeats. Nothing in that loop knows your code expects `billing`, `technical` or `account`.

**A constrained decoding model (CDM)** is not a different kind of model. It is a normal LLM with a rule engine inside the loop. Before each pick, the engine works out which tokens are legal at this point of your schema and blocks the rest. "CDM" is just a handy name for this setup, used in articles like the one in Sources; the products are called "structured outputs" (OpenAI, Anthropic, Google) or libraries such as Outlines and XGrammar.

**Jev** is a **decision model** sold by TypeSafe. It is not a chat model: it answers typed questions. Its Choice question takes the text, a list of options with a description for each, and returns the winning option, a probability for every option (they add up to 1), and a confidence from 0 to 1. TypeSafe does not publish how Jev works inside, or its accuracy, speed or price; treat those as things to test yourself.

Without any of them, you would write a prompt ("answer with one word"), hope, and parse with a regular expression (regex: a text pattern). That works most of the time, which is the problem: the failures are silent and random.

## One ticket, three ways

The example: a support desk with three teams. The hard ticket is **"Charged twice after the app crashed at checkout"**: money (billing) or a bug (technical)?

The model's scores for the first token of each team are made-up examples, but every number below is computed from them: billing 2.0, technical 1.9, account −1.5, and the chatty word "Sure" 2.6.

| Way of asking | What comes back | What your code does | Result |
|---|---|---|---|
| Plain LLM | "Sure! This looks like a billing problem… the technical team may want to look too." | A regex finds two team names | Can't tell: send to a person |
| LLM in JSON mode | `{"team": "payments"}` | Schema check: no `route` key, "payments" isn't a team | Retry (a second paid call) or a person |
| Constrained decoding | `{"route": "billing"}` | Read `route` | Always valid; billing won 51.7% to 46.8%, but nobody is told it was close |
| Jev Choice | billing 0.517, technical 0.468, account 0.016 | Top is below 0.9 | A person decides |

Now add a rule to the prompt: "if an app bug caused it, technical owns it". In the example, the model's technical score rises by 1.0 to 2.9. The probabilities become technical 70.5%, billing 28.7%, account 0.9%. The CDM now answers `technical`, with the same certainty-free look as before. Jev's answer shows technical ahead but still under 90%, so a person checks it. For a clear ticket like "Please change the email I log in with", account gets 96.4%, and both the CDM and Jev route it automatically.

## How it works underneath

### Plain decoding: scores, softmax, pick

At each step the model's scores are turned into probabilities with **softmax**: raise e (about 2.718) to the power of each score, then divide each by the total, so they add up to 1. With the four example scores (2.6, 2.0, 1.9, −1.5):

| Token | Score | e^score | Probability |
|---|---|---|---|
| "Sure" | 2.6 | 13.46 | 48.5% |
| "billing" | 2.0 | 7.39 | 26.6% |
| "technical" | 1.9 | 6.69 | 24.1% |
| "account" | −1.5 | 0.22 | 0.8% |

(Only these four tokens are counted here, to keep the table small.) The most likely next word is "Sure", which is why chat models start with "Sure!". Your parser then has to dig the team out of a sentence.

### Constrained decoding: mask, then pick

Constrained decoding adds one step before the pick. The rule engine knows the schema `{"route": "billing" | "technical" | "account"}` as a **state machine**: a small map of "after this text, only these tokens may come next". At each step:

1. The model scores every token.
2. The engine looks up which tokens are legal in the current state.
3. Every illegal token's score is set to minus infinity (−∞). Since e^−∞ is 0, its probability becomes 0.
4. Softmax over what is left, and pick.
5. Move the state machine forward, and repeat.

For our ticket, the first tokens `{"route": "` are the only legal ones, so they are forced. At the team step, "Sure" is masked. Softmax over the three allowed scores gives billing 51.7%, technical 46.8%, account 1.6% (7.39 ÷ 14.30, 6.69 ÷ 14.30, 0.22 ÷ 14.30). The model picks billing, and the closing `"}` is forced. The output is valid on the first try, every time.

This changes only how tokens are picked, not the model's weights, so it works with any model you run, with no retraining. Libraries such as **Outlines** and **XGrammar** compile a JSON Schema, a regex or a grammar into that state machine; **vLLM** (a serving engine) and **llama.cpp** (for local models) use them, and hosted APIs offer it as "structured outputs" with `strict` mode.

**JSON mode is not this.** JSON mode only guarantees the text parses as JSON. `{"team": "payments"}` is valid JSON. Structured outputs with a schema guarantee the keys and allowed values too.

### A decision model: probabilities for each option

Jev's Choice question sends the text and the options, and gets back a distribution. The request and response, from TypeSafe's docs (with our ticket):

```json
{
  "state": "Charged twice after the app crashed at checkout",
  "model": "jev-latest",
  "questions": {
    "team": {
      "type": "choice",
      "instructions": "Which team should handle this?",
      "criteria": {
        "billing": "Charges, refunds, invoices",
        "technical": "App bugs, crashes, errors",
        "account": "Login, email, profile"
      }
    }
  }
}
```

`state` is the text to judge. `team` is your own name for the question; the model never sees it. `criteria` maps each option to a description, and the descriptions matter: they are how the model tells the options apart. A Choice question accepts up to 255 options.

The answer has `choice` (the option with the highest probability), `probabilities` (one per option, adding up to 1) and `confidence` (0 to 1, high when one option clearly wins, low when the probability is spread out). In our example the spread is billing 0.517 and technical 0.468, so confidence is low: about 0.31 by the measure we use in the simulator (1 minus the entropy divided by the largest possible entropy; TypeSafe doesn't publish its exact formula, so its numbers will differ).

Why this matters: an LLM can also be asked to write a `"confidence": 0.95` field, but that number is just more generated text. It says little about how often the model is right. A probability over the options comes from the model's actual scoring.

### Probabilities from an ordinary LLM

You can get some of this without a separate model. Many APIs can return **log probabilities** (logprobs: the logarithm of each token's probability) for the tokens they write. With a constrained one-word answer, the logprobs of the team tokens give you a distribution like Jev's. Two cautions: a team name split into several tokens needs its token probabilities multiplied, and the mask itself changes the numbers (it renormalises over legal tokens only). It's a good cheap baseline to test a decision model against.

## Code: the routing gate

Whatever produces the probabilities, the app's job is the same: act on clear answers, send the rest to people, and log everything so you can tune.

```javascript
const THRESHOLD = 0.9 // a starting point; tune it on labelled tickets

export async function route(ticket, answer) {
  const [top, p] = Object.entries(answer.probabilities).sort((a, b) => b[1] - a[1])[0]
  const outcome = p >= THRESHOLD ? 'auto' : 'review'
  await db.insert('routing_decisions', { ticket_id: ticket.id, choice: top, top_probability: p, outcome })
  return outcome === 'auto' ? sendToTeam(top, ticket) : sendToReview(ticket, answer.probabilities)
}
```

`THRESHOLD = 0.9` means "auto-route only when one team has at least 90%". It is a guess until you test it: take a few hundred tickets that people have already routed, and for each threshold (0.7, 0.8, 0.9, 0.95) count how many would be auto-routed and how many of those would be wrong. Pick the lowest threshold whose mistake rate you can live with.

## What it costs and where it stops

| | Plain LLM / JSON mode | Constrained decoding (CDM) | Decision model (Jev) |
|---|---|---|---|
| Output always fits your schema | No: needs checks and retries | Yes | Yes: it only returns your options |
| Tells you how sure it is | No (a written "confidence" is just text) | Not by itself; logprobs can help | Yes: a probability per option |
| Can explain or write text | Yes | Yes, within the schema | No: it answers typed questions only |
| Extra vendor or service | No | No (a setting or a library) | Yes |
| Output tokens for one label | About 30 to 40 free, about 6 as JSON | About 6, mostly forced | Not published |
| Published accuracy, speed, price | Your provider's | Your provider's | Not published: test it |

Where each one stops:

- **Valid is not right.** Constrained decoding fixes the shape, not the meaning. A CDM will confidently send a technical ticket to billing, in perfect JSON.
- **Strict formats can hurt reasoning.** Forcing a hard decision straight into a one-word slot can lower accuracy. Let the model reason in free text first, then constrain only the final answer.
- **Closed lists force an answer.** A CDM must pick one of your options even when none fits. Add `"other"`.
- **Engines differ.** Not every engine supports every JSON Schema feature; some hosted APIs skip rules like string length. Check yours, and pin library versions.
- **A decision model answers only what it is asked.** It can't write the reply to the customer. If you already call an LLM for the reply, a second service has to earn its place in cost, speed or fewer wrong routes.

## How to choose

| Your situation | Use | Why |
|---|---|---|
| A person reads the answer (a draft reply, a summary) | Plain LLM | Format doesn't need to be exact |
| Code reads the answer, and a typed answer is enough | Constrained decoding (structured outputs, Outlines) | Always valid, no retry code |
| Code acts on a choice, and borderline cases must go to people | A decision model, or a CDM plus logprobs | You need a probability, not just a label |
| Many small routing decisions a day, cost and speed matter | Test a decision model like Jev against your LLM | A narrow model may be cheaper; measure it |
| The decision needs reasoning or several steps | Let the LLM reason, then constrain the final field | Constraining too early lowers accuracy |
| You only need valid JSON for a log line | JSON mode | Simple, and wrong keys don't break anything |

## ⚠️ Critical Mistakes

1. **Treating JSON mode as a schema.** It promises parseable JSON only. Use structured outputs with a schema, or validate and retry.
2. **Trusting a confidence field the model wrote.** "confidence": 0.95 is generated text. Use probabilities from the model's scoring, or measure accuracy yourself.
3. **Calling the job done because the output is valid.** 100% valid answers can still be 20% wrong. Keep a labelled test set and measure accuracy.
4. **No "other" option.** The model is forced into a wrong team when nothing fits.
5. **Constraining before reasoning.** For hard decisions, ask for a short reasoning field first, or reason then constrain.
6. **A threshold picked by feel.** 0.9 is a starting point; choose it from labelled data, and check it again after every model change.
7. **Vague option descriptions.** "billing: billing stuff" gives a decision model nothing to separate on. Say what belongs there and what doesn't.
8. **Not logging decisions.** Without the probabilities and the human's final label, you can't tune anything later.

## Interview Q&As

These were reported by candidates in real interviews.

**Q: Design prompts for JSON-only LLM responses** ([Intuit, PracHub](https://prachub.com/interview-questions/design-prompts-for-json-only-llm-responses))

A: The report asks for strict JSON only. Prompting alone ("respond only in JSON") is the weakest layer: the model can still add "Sure!" or a wrong key. So: give the exact schema and one example in the prompt; turn on structured outputs with `strict: true` (keys required, no extra keys, an `enum` for fixed values), which constrains decoding so the output always fits; then still validate in code, because business rules (a date in the future, an amount above zero) aren't all in JSON Schema. If validation fails, retry once with the error message, then send it to a person. Say this in the interview: "Prompt for it, constrain the decoding for shape, and validate in code for meaning."

**Q: Design an LLM API pipeline** ([Scale AI, PracHub](https://prachub.com/interview-questions/design-an-llm-api-pipeline))

A: The report asks you to call a hosted model to solve a user task. Show the call with a timeout and retries with backoff for 429 and 5xx answers; ask for structured output so the next step can read it; validate it; log the request, the model version, the tokens used and the result. If the task is a choice (a category, a team), add a confidence gate: auto when the top probability is high, a person otherwise. Say this: "Treat the model like any unreliable dependency: timeouts, retries, a typed contract, and a fallback."

**Q: Classify and cluster business records into industries using LLMs** ([Intuit, PracHub](https://prachub.com/interview-questions/classify-and-cluster-business-records-into-industries-using-llms))

A: The report tests staged pipelines with constrained output, evaluation and cost. First settle whether the industry list is fixed (classification) or should be discovered (clustering). For classification: a fixed list with an "other" option, constrained output so every record gets a valid label, and probabilities (a decision model or logprobs) so low-confidence records go to review. Measure accuracy on a labelled sample, not validity. For cost, send clear cases to a small model and only hard ones to a large one. Records labelled "other" are the input for clustering new industries.

**Q: Build a CSV-to-JSON Classification Service** ([Scale AI, PracHub](https://prachub.com/interview-questions/build-a-csv-to-json-classification-service))

A: The report mentions structured model validation, row failures, bounded concurrency, retries and resumability. Classify each row with a constrained output (`{"label": enum}`), so parsing never fails; validate the label against business rules; on failure, mark that row failed and keep going rather than failing the file. Process with a fixed number of calls in flight (say 8), keep the original row order by index, and write progress so a crash resumes from the last finished row.

Follow-ups interviewers push with:

**Q: What is the difference between JSON mode and structured outputs?**

A: JSON mode guarantees the text is valid JSON, nothing more. Structured outputs take your JSON Schema and constrain decoding so every required key, type and allowed value is right. `{"team": "payments"}` passes JSON mode and fails structured outputs.

**Q: How does constrained decoding work without retraining the model?**

A: It only changes how tokens are picked. The schema is compiled into a state machine; at each step, tokens that would break it get a score of minus infinity before softmax, so their probability is 0. The model's weights never change.

**Q: The output is valid JSON but the answer is wrong. What do you do?**

A: Valid is the format, not the meaning. Keep a labelled set, measure accuracy per class, improve the option descriptions and the prompt, let the model reason before the final field, and add a confidence gate so doubtful cases go to people.

**Q: When would you add a decision model like Jev instead of using your LLM?**

A: When the app mainly makes many small choices, needs real probabilities to send borderline cases to review, and a test on your own tickets shows it is cheaper, faster or makes fewer wrong auto-routes. Without that test, a CDM plus logprobs is the simpler baseline.

## Related topics

- [Tool calling](/?topic=tool-calling&read): the model writing structured requests for your functions.
- [LLM guardrails](/?topic=llm-guardrails&read): checking what a model says before acting on it.
- [LLM inference](/?topic=llm-inference&read): how tokens are generated and served.
- [AI agent](/?topic=ai-agent&read): models deciding which step comes next.

## Sources

- [TypeSafe docs: the Choice question](https://docs.typesafe.ai/primitives/choice)
- [Flavio Copes: Jev vs structured outputs, when to use each](https://flaviocopes.com/jev-structured-outputs/)
- [DZone: Constrained decoding models explained](https://dzone.com/articles/constrained-decoding-models-explained)
- [JSONSchemaBench: a benchmark of structured outputs for language models (arXiv 2501.10868)](https://arxiv.org/abs/2501.10868)
- [OpenAI: Structured Outputs](https://platform.openai.com/docs/guides/structured-outputs)
- [Outlines (GitHub)](https://github.com/dottxt-ai/outlines)

## Why This Matters

More and more code acts on what a model says: routing tickets, filling forms, calling tools. The first failure everyone hits is format (the answer can't be parsed); constrained decoding fixes that for free. The next one is quieter: perfectly valid answers that are wrong, with no hint of doubt. Knowing the difference between a valid answer, a right answer and a probability is what lets you build a system that is automatic when it can be and asks a person when it should.
