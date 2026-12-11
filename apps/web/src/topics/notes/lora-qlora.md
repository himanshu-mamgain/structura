# LoRA and QLoRA Fine-Tuning

> 💡 **TL;DR**: **Fine-tuning** changes a pretrained model's weights so it behaves the way you want. Changing all of them needs about 16 bytes of GPU (graphics processing unit) memory per weight: 128 GB for an 8-billion-weight model. **LoRA** (low-rank adaptation) freezes the original weights and learns each layer's change as two thin matrices, so well under 1% of the weights are trained and memory falls to about 19 GB. **QLoRA** (quantized LoRA) also stores the frozen weights in 4 bits, so the same model trains in about 9 GB, on one 16 GB GPU. What you get is a small adapter file (tens of megabytes) that you merge into the model or load next to it.

## What these are

A large language model (LLM) is mostly matrices of numbers, called **weights**. Llama 3.1 8B has 8,030,261,248 of them. **Fine-tuning** means training it a little more on your own examples (for instance, a few thousand support conversations) so it answers in your format and tone.

**Full fine-tuning** updates every weight. It works, but each weight then needs its gradient (how to change it) and the optimizer's memory of past updates, so memory and storage grow with the whole model, and every task becomes a full new copy.

**LoRA** keeps the original weights frozen. Next to some of the model's matrices it adds two small matrices, A and B, and trains only those. Their product, B×A, is the change to the original matrix. LoRA was published by Edward Hu and others at Microsoft in 2021; on GPT-3 175B, the paper reports 10,000 times fewer trainable weights and 3 times less GPU memory than full fine-tuning, with no extra delay when serving.

**QLoRA** is LoRA plus a trick for the frozen part: the original weights are stored in 4 bits instead of 16, using a format called NF4 (4-bit NormalFloat). Published by Tim Dettmers and others in 2023, it fine-tuned a 65-billion-weight model on a single 48 GB GPU while matching 16-bit fine-tuning on their tests.

Without either, fine-tuning a 70-billion-weight model needs over 1,000 GB of GPU memory: a cluster, not a card.

## How LoRA works underneath

Take one matrix in the model: the attention "query" projection in Llama 3.1 8B, a 4096 × 4096 matrix W. For an input x, the layer computes W·x.

Full fine-tuning learns a new W, which is the same as learning a change ΔW (delta W) of the same size: 4096 × 4096 = 16,777,216 numbers.

LoRA's bet is that the useful change has a simple structure: it can be written as the product of a tall, thin matrix and a short, wide one. That is called a **low-rank** matrix. Its **rank** r is the width of the middle: with r = 16, B is 4096 × 16 and A is 16 × 4096.

```text
output = W·x + (α / r) · B · (A · x)

W: 4096 × 4096   frozen      16,777,216 weights
A:   16 × 4096   trained         65,536 weights   (starts as small random numbers)
B: 4096 ×   16   trained         65,536 weights   (starts as zeros)
```

- **Fewer numbers.** A and B together hold 16 × (4096 + 4096) = 131,072 weights: 128 times fewer than W.
- **Starts from the base model.** B starts at zero, so B·A = 0 and the model's first output is exactly the original model's. Training moves away from it gently.
- **α (alpha)** is a scaling setting: the change is multiplied by α / r. With α = 32 and r = 16 it is doubled. Many people keep α = 2r, so changing r doesn't change how strong the update is.
- **Cheap to compute.** A·x first gives just 16 numbers, then B turns them back into 4096. That is far less work than another 4096 × 4096 multiplication.

### Where the adapters go

Each Llama block has 7 linear layers: attention's q, k, v and o projections, and the gate, up and down projections of the MLP (multi-layer perceptron: the block's feed-forward part). (In Llama 3.1, k and v are 4096 × 1024, because 8 key-value heads of 128 share the work.) You choose which get adapters with `target_modules`. Counted for all 32 blocks of the 8B model:

| Rank r | Adapters on q and v only | Adapters on all 7 linear layers |
|---|---|---|
| 8 | 3.4 million (0.04%) | 21.0 million (0.26%) |
| 16 | 6.8 million (0.08%) | 41.9 million (0.52%) |
| 64 | 27.3 million (0.34%) | 167.8 million (2.09%) |

Where 41.9 million comes from: per block, r × (sum of in + out sizes) = 16 × (8192 + 5120 + 5120 + 8192 + 18432 + 18432 + 18432) = 16 × 81,920 = 1,310,720, times 32 blocks = 41,943,040. That is exactly what Hugging Face's PEFT (parameter-efficient fine-tuning) library prints.

Adapting all linear layers usually learns better than q and v only, for the same number of trainable weights, so it is the common choice today.

## Where the memory goes

Training memory has four parts: the weights, their gradients, the optimizer's state, and **activations** (the in-between results kept from the forward pass to compute gradients). The optimizer most people use, Adam, keeps two extra numbers per trained weight, in 32-bit floats.

For Llama 3.1 8B (GB here means 1,000,000,000 bytes), one sequence of 2,048 tokens:

| Part | Full fine-tuning | LoRA (r = 16, all linear) | QLoRA (same adapters) |
|---|---|---|---|
| Frozen or trained weights | 16.1 GB (bf16) | 16.1 GB (bf16, frozen) | 5.7 GB (4-bit linear + bf16 embeddings) |
| Gradients | 16.1 GB | adapters only | adapters only |
| 32-bit master copy | 32.1 GB | adapters only | adapters only |
| Adam's two moments | 64.2 GB | adapters only | adapters only |
| Adapters with gradients and Adam (16 bytes each) | none | 0.67 GB | 0.67 GB |
| Activations (rough, with gradient checkpointing) | about 2.5 GB | about 2.5 GB | about 2.5 GB |
| **Total** | **about 131 GB** | **about 19 GB** | **about 9 GB** |
| Fits on | 2 × 80 GB GPUs, sharded | one 24 GB GPU | one 16 GB GPU |

bf16 (bfloat16) is a 16-bit, 2-byte number format. Full fine-tuning's 16 bytes per weight are 2 (weight) + 2 (gradient) + 4 (a 32-bit master copy for precise updates) + 8 (Adam's two moments). **Gradient checkpointing** saves memory by keeping fewer activations and recomputing the rest during the backward pass, at about a third more compute.

So LoRA's big saving is not the weights, which are still all there: it is that only 0.52% of them need gradients and optimizer state. QLoRA's extra saving is the frozen weights themselves.

## How QLoRA works underneath

QLoRA changes how the frozen weights are stored, and adds two memory tricks.

**NF4 (4-bit NormalFloat).** Four bits give 16 possible values. Weights in a trained model are roughly bell-shaped (normally distributed) around zero, so NF4 places its 16 values where weights are most common: close together near zero, further apart at the edges. Each block of 64 weights is first divided by its largest absolute value (its **absmax**), so all of them fall between −1 and 1, then each is rounded to the nearest of the 16 values.

**Double quantization.** Each block's absmax is a 32-bit number shared by 64 weights: 32 ÷ 64 = 0.5 extra bits per weight. QLoRA stores those absmax values in 8 bits too, with one 32-bit scale per 256 blocks: 8 ÷ 64 + 32 ÷ (64 × 256) = 0.127 bits. That saves about 0.37 bits per weight. A frozen weight now costs 4 + 0.127 = 4.127 bits instead of 16.

For the 8B model: 6.98 billion linear weights × 4.127 bits ÷ 8 = 3.6 GB, instead of 14.0 GB in bf16. The embedding and output layers (2.1 GB) usually stay in bf16.

**Computing with it.** GPUs don't multiply in 4 bits here. For each layer, the 4-bit block is turned back into bf16 for a moment, multiplied, and thrown away. Gradients flow back through those frozen weights into the LoRA adapters, which are kept in full precision. This unpacking makes QLoRA slower per step than LoRA.

**Paged optimizers.** Memory use jumps on long sequences. Paged optimizers let the optimizer state spill to the computer's main memory (RAM) during a spike instead of crashing with "out of memory".

## Code

PEFT adds LoRA to any model in a few lines:

```python
from peft import LoraConfig, get_peft_model

config = LoraConfig(
    r=16,
    lora_alpha=32,
    lora_dropout=0.05,
    target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
    task_type="CAUSAL_LM",
)
model = get_peft_model(model, config)
model.print_trainable_parameters()
# trainable params: 41,943,040 || all params: 8,072,204,288 || trainable%: 0.5196
```

`lora_dropout=0.05` randomly drops 5% of the adapter's inputs during training, which helps against **overfitting** (memorising the examples instead of learning the pattern). "All params" is the base's 8,030,261,248 plus the 41,943,040 adapter weights.

For QLoRA, load the base in 4 bits first, with bitsandbytes (the library that implements NF4):

```python
from transformers import BitsAndBytesConfig

bnb = BitsAndBytesConfig(
    load_in_4bit=True,
    bnb_4bit_quant_type="nf4",
    bnb_4bit_use_double_quant=True,
    bnb_4bit_compute_dtype=torch.bfloat16,
)
```

`bnb_4bit_compute_dtype=torch.bfloat16` is the format each block is unpacked to before multiplying.

## Serving the result

Training saves only A and B: 41.9 million weights × 2 bytes ≈ 84 MB, instead of a 16.1 GB model. Then there are two ways to serve:

| | Merge into the base | Keep adapters separate |
|---|---|---|
| How | W' = W + (α / r)·B·A, once | the server adds B·A's output at run time |
| Extra delay per token | none: W' has W's shape | a little |
| Many tasks | a full model copy per task | one base, many 84 MB adapters |
| Swap a task | reload a model | pick an adapter per request |

Servers such as vLLM keep one copy of the base in GPU memory and load many adapters, choosing one per request by name. A QLoRA adapter should be merged into a bf16 copy of the base, not into the 4-bit one, or the rounding errors are baked in.

## What it costs and where it stops

- **Compute is not much cheaper.** LoRA saves memory, not most of the work: every token still runs through the whole model, forwards and backwards. Expect speed per step similar to full fine-tuning on the same GPUs, and QLoRA a bit slower.
- **It can't learn everything.** A low-rank change is good for style, format, tone and a narrow skill. Teaching lots of new facts, a new language or a big new ability works better with full fine-tuning or more data. For facts that change, use retrieval (see [RAG pipeline](/?topic=rag-pipeline&read)).
- **It still forgets.** LoRA forgets less of the model's general skills than full fine-tuning, but not nothing, especially with a high rank, many epochs or a narrow dataset.
- **Data is the real cost.** A few thousand clean examples matter more than the rank. Bad examples are learned as faithfully as good ones.
- **Licences.** Fine-tuning an open model is allowed by most licences, but read yours (Llama's community licence has its own terms).

## How to choose

| Your situation | Use | Why |
|---|---|---|
| The model needs facts from your documents | No fine-tuning: retrieval (RAG) | Facts change; retrieval cites sources and updates instantly |
| A prompt with examples already works | No fine-tuning | Cheaper, nothing to train or host |
| Consistent format, tone or a narrow task, GPU with room for the bf16 base | LoRA | Small, fast to train, easy to serve |
| The same, but the base doesn't fit in bf16 | QLoRA | 4-bit base: an 8B model on a 16 GB card, a 70B on an 80 GB card |
| Many customers or tasks on one model | LoRA adapters served separately | One base, one small file each |
| A big new ability, lots of data, and many GPUs | Full fine-tuning | Changes every weight; the most capacity |

## ⚠️ Critical Mistakes

1. **Fine-tuning to add knowledge.** The model will sound sure and still be wrong. Use retrieval for facts and LoRA for behaviour.
2. **Initialising B randomly.** Then B·A isn't zero, and training starts from a damaged model. Start B at zero.
3. **Raising the rank first.** If results are poor, check the data, the learning rate and the target layers before r.
4. **Merging a QLoRA adapter into the 4-bit base.** Merge into a bf16 copy instead.
5. **No held-out evaluation.** Keep test examples the model never trained on, and check general skills too, to catch forgetting.
6. **Forgetting the chat template.** Train with the same prompt format the model uses at serving time, or it learns the wrong layout.
7. **Expecting it to be fast because it is small.** LoRA cuts memory, not the forward and backward passes.

## Interview Q&As

These were reported by candidates in real interviews.

**Q: LoRA vs Full Supervised Fine-Tuning: Trade-offs, Training Data Format and Loss** ([ByteDance, PracHub](https://prachub.com/interview-questions/lora-vs-full-supervised-fine-tuning-trade-offs-training-data-format-and-loss))

A: The report asks to compare trainable parameters, memory, quality, forgetting and deployment, then the data format and loss. Parameters: full fine-tuning trains all 8.03 billion weights of an 8B model; LoRA at r = 16 on all linear layers trains 41.9 million (0.52%). Memory: about 131 GB against about 19 GB, because only the adapters need gradients and Adam's state. Quality: close to full fine-tuning for style and narrow tasks, behind it for big new abilities. Forgetting: less with LoRA, since the base is frozen. Deployment: an 84 MB adapter per task on one shared base, or merged for no extra latency. Data: prompt and answer pairs in the model's chat template. Loss: cross-entropy on the next token, counted only on the answer tokens (the prompt tokens are masked out), the same for both methods. Say this: "LoRA changes what we train, not what we optimise."

**Q: When would you use a low-rank adaptation method such as LoRA for fine-tuning a language model, and what limitations would you evaluate before choosing it over full fine-tuning?** ([Siemens, PracHub](https://prachub.com/interview-questions/choose-lora-for-fine-tuning-and-explain-its-limitations))

A: Use it when GPU memory is the limit, when you need many task versions of one model, or when you want to keep the base model's general skills. Before choosing it, evaluate: whether a low-rank change can capture the task (run a quick LoRA and a quick full fine-tune on a sample if you can); the rank and target layers; that compute per step is not much lower; that serving many unmerged adapters adds a little latency; and that it won't teach new facts well. Say this: "LoRA is the default for adapting behaviour on limited hardware; I'd measure the gap to full fine-tuning on a held-out set before betting on it."

Follow-ups interviewers push with:

**Q: Why initialise B to zero and A randomly, and not both to zero?**

A: B = 0 makes B·A = 0, so training starts exactly at the base model. If both were zero, the gradient for each would be zero too (each one's gradient is multiplied by the other), and nothing would ever learn. A random A breaks that.

**Q: Where exactly does LoRA's memory saving come from?**

A: From gradients and optimizer state, not weights. The frozen base is still fully in memory (16.1 GB in bf16), but only 41.9 million weights need 16 bytes each instead of 8 billion. QLoRA then shrinks the frozen weights to about 4.1 bits each.

**Q: Does LoRA add latency at inference?**

A: Not if merged: W' = W + (α / r)·B·A has W's shape, so the forward pass is unchanged. Kept separate (for many adapters on one base), it adds two small multiplications per adapted layer.

**Q: What breaks at 10 times the number of customers, each with their own adapter?**

A: Storage is fine (84 MB each). Serving is the issue: you can't merge them all. Use a server that batches requests for different adapters over one base (vLLM's multi-LoRA serving), keep hot adapters in GPU memory and the rest in CPU memory, and route each request by adapter name.

## Related topics

- [LLM inference](/?topic=llm-inference&read): serving the model you fine-tuned.
- [RAG pipeline](/?topic=rag-pipeline&read): giving a model facts without training it.
- [LLM gateway](/?topic=llm-gateway&read): routing requests to the right model or adapter.

## Sources

- [Hu et al., LoRA: Low-Rank Adaptation of Large Language Models (arXiv 2106.09685, 2021)](https://arxiv.org/abs/2106.09685)
- [Dettmers et al., QLoRA: Efficient Finetuning of Quantized LLMs (arXiv 2305.14314, 2023)](https://arxiv.org/abs/2305.14314)
- [Hugging Face PEFT: LoRA](https://huggingface.co/docs/peft/developer_guides/lora)
- [Hugging Face Transformers: bitsandbytes quantization](https://huggingface.co/docs/transformers/quantization/bitsandbytes)
- [Llama 3.1 8B model card and config](https://huggingface.co/meta-llama/Llama-3.1-8B)
- [vLLM: LoRA adapters](https://docs.vllm.ai/en/latest/features/lora.html)

## Why This Matters

Most teams that adapt a model don't have a cluster. LoRA and QLoRA are why fine-tuning an open model is now a one-GPU job and a small file, and why one server can host a model per customer. Interviewers ask about them to see whether you know where the memory goes, what a low-rank update can and can't learn, and when not to fine-tune at all.
