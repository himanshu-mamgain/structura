import type { Trace } from '@structura/shared'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// Fine-tuning Llama 3.1 with full fine-tuning, LoRA or QLoRA, worked out from the model's real
// shapes (config.json: hidden 4096 or 8192, 32 or 80 layers, MLP 14336 or 28672, 8 KV heads of
// 128 → k/v projections are hidden × 1024, vocabulary 128256, separate embedding and output).
// Memory rules (GB = 1e9 bytes):
//   full fine-tune: 16 bytes per weight (bf16 weight 2 + bf16 grad 2 + fp32 master copy 4 + Adam's two moments 8)
//   LoRA base: 2 bytes per frozen weight (bf16); QLoRA base: 4.127 bits per linear weight (NF4 4 bits +
//   double-quantized constants 0.127 bits), embeddings and output kept in bf16
//   adapters: 16 bytes per trainable weight (fp32 weight, grad and Adam's two moments)
//   activations: a rough estimate for 1 sequence of 2,048 tokens with gradient checkpointing.

interface Model {
  name: string
  hidden: number
  layers: number
  mlp: number
  kv: number
  vocab: number
  activationsGb: number
}
const MODELS: Model[] = [
  { name: 'Llama 3.1 8B', hidden: 4096, layers: 32, mlp: 14336, kv: 1024, vocab: 128256, activationsGb: 2.5 },
  { name: 'Llama 3.1 70B', hidden: 8192, layers: 80, mlp: 28672, kv: 1024, vocab: 128256, activationsGb: 5 },
]
const METHODS = ['Full fine-tuning', 'LoRA (bf16 base)', 'QLoRA (4-bit base)']
const RANKS = ['8', '16', '64']
const TARGETS = ['Attention q and v only', 'All linear layers']
const GPUS = [
  { name: 'T4 (16 GB)', gb: 16 },
  { name: 'L4 (24 GB)', gb: 24 },
  { name: 'A100 (80 GB)', gb: 80 },
]

function shapes(m: Model) {
  const h = m.hidden
  return {
    q_proj: [h, h],
    k_proj: [h, m.kv],
    v_proj: [h, m.kv],
    o_proj: [h, h],
    gate_proj: [h, m.mlp],
    up_proj: [h, m.mlp],
    down_proj: [m.mlp, h],
  } as Record<string, [number, number]>
}

export function count(m: Model, rank: number, all: boolean) {
  const s = shapes(m)
  const linear = Object.values(s).reduce((n, [a, b]) => n + a * b, 0) * m.layers
  const embed = m.vocab * m.hidden * 2 // input embedding + output head
  const norms = m.layers * 2 * m.hidden + m.hidden
  const total = linear + embed + norms
  const targets = all ? Object.keys(s) : ['q_proj', 'v_proj']
  const adapters = targets.reduce((n, k) => n + rank * (s[k][0] + s[k][1]), 0) * m.layers
  return { linear, embed, norms, total, adapters, targets }
}

const gb = (bytes: number) => bytes / 1e9
const fmtGb = (x: number) => (x >= 100 ? `${Math.round(x).toLocaleString('en-US')} GB` : `${x.toFixed(1)} GB`)
const millions = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} billion` : `${(n / 1e6).toFixed(1)} million`)

const simulator: Simulator = {
  fields: [
    { id: 'model', label: 'Model', options: MODELS.map((m) => m.name) },
    { id: 'method', label: 'Method', options: METHODS },
    { id: 'rank', label: 'LoRA rank r', options: RANKS },
    { id: 'targets', label: 'Where the adapters go', options: TARGETS },
    { id: 'gpu', label: 'GPU', options: GPUS.map((g) => g.name) },
  ],
  defaults: { model: MODELS[0].name, method: METHODS[2], rank: '16', targets: TARGETS[1], gpu: GPUS[0].name },
  run(values) {
    const m = MODELS.find((x) => x.name === values.model) ?? MODELS[0]
    const method = METHODS.includes(values.method) ? values.method : METHODS[1]
    const r = Number(RANKS.includes(values.rank) ? values.rank : '16')
    const all = values.targets !== TARGETS[0]
    const gpu = GPUS.find((g) => g.name === values.gpu) ?? GPUS[0]
    const c = count(m, r, all)
    const full = method === METHODS[0]
    const q = method === METHODS[2]
    const h = m.hidden
    const steps: Trace['steps'] = []

    steps.push({
      text: `The ML Engineer wants ${m.name} to answer support tickets in the company's style, from a few thousand example conversations. The Base Model (frozen W) has ${millions(c.total)} weights: ${millions(c.linear)} in the linear layers of ${m.layers} blocks, ${millions(c.embed)} in the input embedding and output head.`,
      nodes: ['ML Engineer', 'Training Data (instructions)', 'Base Model (frozen W)'],
      data: `${m.name}: hidden ${h}, ${m.layers} layers, MLP ${m.mlp}, vocabulary ${m.vocab.toLocaleString('en-US')}\nper layer: q ${h}×${h}, k ${h}×${m.kv}, v ${h}×${m.kv}, o ${h}×${h}, gate/up ${h}×${m.mlp}, down ${m.mlp}×${h}\ntotal: ${c.total.toLocaleString('en-US')} weights`,
    })

    if (full) {
      const need = gb(c.total * 16) + m.activationsGb
      steps.push({
        text: `Full fine-tuning updates every weight, so each needs its gradient and Adam's state: about 16 bytes per weight. ${millions(c.total)} × 16 bytes is ${fmtGb(gb(c.total * 16))}, before activations. That is ${Math.ceil(need / 80)} A100s of 80 GB just to hold it, with the work split across them (sharding).`,
        nodes: ['Trainer (PEFT, Adam)', 'GPU Memory', 'Fits in memory?'],
        data: `weights (bf16)        ${fmtGb(gb(c.total * 2))}\ngradients (bf16)      ${fmtGb(gb(c.total * 2))}\nmaster copy (fp32)    ${fmtGb(gb(c.total * 4))}\nAdam moments (fp32)   ${fmtGb(gb(c.total * 8))}\nactivations (about)   ${fmtGb(m.activationsGb)}\ntotal                 ${fmtGb(need)}   vs ${gpu.name} → ✕ does not fit`,
      })
      steps.push({
        text: `And the result is a whole new copy of the model: ${fmtGb(gb(c.total * 2))} to store and serve for every customer or task you tune it for. This is the cost LoRA was invented to avoid.`,
        nodes: ['Adapter File (~84 MB)', 'Inference Server (vLLM)'],
        data: `1 task  → ${fmtGb(gb(c.total * 2))}\n10 tasks → ${fmtGb(gb(c.total * 2 * 10))}`,
      })
      return { input: `${m.name} · full fine-tuning · ${fmtGb(need)} → several GPUs`, steps }
    }

    const per = r * (h + h)
    steps.push({
      text: `LoRA freezes W and learns the change as two thin matrices: B (${h}×${r}) times A (${r}×${h}). For one ${h}×${h} attention matrix that is ${per.toLocaleString('en-US')} trainable weights instead of ${(h * h).toLocaleString('en-US')}: ${Math.round((h * h) / per)} times fewer. B starts at zero, so at step 0 the model is exactly the base model.`,
      nodes: ['Base Model (frozen W)', 'LoRA Adapters (A, B)'],
      data: `output = W·x + (α / r)·B·(A·x)\nW: ${h}×${h} frozen · A: ${r}×${h} (random) · B: ${h}×${r} (zeros) · α = ${2 * r}, so α / r = 2\none layer: ${r}×(${h}+${h}) = ${per.toLocaleString('en-US')} vs ${(h * h).toLocaleString('en-US')}`,
    })
    steps.push({
      text: `Adapters on ${all ? 'all 7 linear layers' : 'q_proj and v_proj only'} in each of the ${m.layers} blocks, at rank ${r}: ${c.adapters.toLocaleString('en-US')} trainable weights, ${((c.adapters / c.total) * 100).toFixed(2)}% of the model. Only these get gradients and optimizer state.`,
      nodes: ['LoRA Adapters (A, B)', 'Trainer (PEFT, Adam)'],
      data: `target_modules = [${c.targets.map((t) => `"${t}"`).join(', ')}]\ntrainable params: ${c.adapters.toLocaleString('en-US')} || all params: ${(c.total + c.adapters).toLocaleString('en-US')} || trainable%: ${((c.adapters / (c.total + c.adapters)) * 100).toFixed(4)}`,
    })

    let base: number
    if (q) {
      const linearGb = gb((c.linear * 4.127) / 8)
      const restGb = gb((c.embed + c.norms) * 2)
      base = linearGb + restGb
      steps.push({
        text: `QLoRA stores the frozen linear weights in 4 bits with the 4-bit Quantizer (NF4). Each block of 64 weights shares one scale; double quantization stores those scales in 8 bits too, so a weight costs 4.127 bits instead of 16. For every multiplication the block is turned back into bf16 for a moment; gradients flow through it into the adapters, which stay in full precision.`,
        nodes: ['4-bit Quantizer (NF4)', 'Base Model (frozen W)', 'LoRA Adapters (A, B)'],
        data: `linear weights: ${millions(c.linear)} × 4.127 bits = ${fmtGb(linearGb)}  (bf16 would be ${fmtGb(gb(c.linear * 2))})\nembedding + output head (kept in bf16): ${fmtGb(restGb)}\nscale per 64 weights: 32 bits ÷ 64 = 0.5 bits → double-quantized: 8 ÷ 64 + 32 ÷ (64 × 256) = 0.127 bits`,
      })
    } else {
      base = gb(c.total * 2)
    }

    const adapterGb = gb(c.adapters * 16)
    const need = base + adapterGb + m.activationsGb
    const fits = need <= gpu.gb
    steps.push({
      text: `Add it up for one ${gpu.name}: the frozen base, the adapters with their gradients and Adam state, and the activations. ${fits ? `About ${fmtGb(need)}: it fits, with ${fmtGb(gpu.gb - need)} to spare for longer sequences or a bigger batch.` : `About ${fmtGb(need)}: it does not fit in ${gpu.gb} GB. ${q ? 'Use a bigger GPU.' : 'Try QLoRA, or a bigger GPU.'}`}`,
      nodes: ['GPU Memory', 'Fits in memory?'],
      data: `frozen base (${q ? 'NF4' : 'bf16'})     ${fmtGb(base)}\nadapters × 16 bytes   ${fmtGb(adapterGb)}\nactivations (about)   ${fmtGb(m.activationsGb)}\ntotal                 ${fmtGb(need)}   vs ${gpu.gb} GB → ${fits ? '✓ fits' : '✕ does not fit'}`,
    })
    if (!fits) return { input: `${m.name} · ${method} · r=${r} · ${fmtGb(need)} → doesn't fit on one ${gpu.name}`, steps }

    const fileMb = (c.adapters * 2) / 1e6
    steps.push({
      text: `Training saves only the adapters: ${c.adapters.toLocaleString('en-US')} weights in bf16 is an Adapter File (~84 MB) of about ${fileMb.toFixed(0)} MB, not a ${fmtGb(gb(c.total * 2))} model. Ten tasks are ten small files on one shared base.`,
      nodes: ['Trainer (PEFT, Adam)', 'Adapter File (~84 MB)'],
      data: `adapter_model.safetensors   ${fileMb.toFixed(1)} MB\nadapter_config.json         { "r": ${r}, "lora_alpha": ${2 * r}, "target_modules": [${c.targets.length} names] }`,
    })
    steps.push({
      text: `To serve it, either Merge W + BA once (W' = W + (α/r)·B·A, the same shape as W, so no extra delay per token)${q ? ', merging into the bf16 base, not the 4-bit copy' : ''}, or keep the adapters separate and let the Inference Server (vLLM) load many of them on one copy of the base, choosing per request.`,
      nodes: ['Merge W + BA', 'Inference Server (vLLM)'],
      data: `merged: model.merge_and_unload()  → one ${fmtGb(gb(c.total * 2))} model\nseparate: vllm serve … --enable-lora --lora-modules support=./support legal=./legal`,
    })
    return { input: `${m.name} · ${method} · r=${r} · ${all ? 'all linear' : 'q,v'} · ${fmtGb(need)} → fits on one ${gpu.name}`, steps }
  },
}

export const loraQlora: StaticTopic = {
  kind: 'static',
  difficulty: 'Advanced',
  id: 'lora-qlora',
  title: 'LoRA and QLoRA Fine-Tuning',
  blurb: 'Fine-tune a large model by training two thin matrices per layer, and shrink the frozen base to 4 bits so it fits one GPU',
  guides: [],
  takeaways: [
    'LoRA freezes the model\'s weights and learns each change as a product of two thin matrices, B×A, so it trains well under 1% of the weights.',
    'B starts at zero, so training begins from exactly the base model, and the change is scaled by α / r.',
    'Memory drops because only the adapters need gradients and optimizer state: Llama 3.1 8B needs about 128 GB to fully fine-tune, but about 19 GB with LoRA.',
    'QLoRA also stores the frozen base in 4-bit NF4 (about 4.1 bits a weight), which brings the 8B model to about 9 GB and fits a 16 GB GPU.',
    'The result is a file of tens of megabytes: merge it into the base for no extra latency, or keep many adapters on one base and pick per request.',
    'LoRA changes style and format well; it is a poor way to add lots of new facts, where retrieval (RAG) usually wins.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'train', label: 'Training' },
      { id: 'serve', label: 'Serving' },
    ],
    nodes: [
      { id: 'eng', label: 'ML Engineer', shape: 'ellipse', color: 'blue', group: null },
      { id: 'data', label: 'Training Data (instructions)', shape: 'rectangle', color: 'green', group: 'train' },
      { id: 'base', label: 'Base Model (frozen W)', shape: 'rectangle', color: 'green', group: 'train' },
      { id: 'quant', label: '4-bit Quantizer (NF4)', shape: 'rectangle', color: 'orange', group: 'train' },
      { id: 'lora', label: 'LoRA Adapters (A, B)', shape: 'rectangle', color: 'violet', group: 'train' },
      { id: 'trainer', label: 'Trainer (PEFT, Adam)', shape: 'rectangle', color: 'orange', group: 'train' },
      { id: 'mem', label: 'GPU Memory', shape: 'rectangle', color: 'red', group: 'train' },
      { id: 'fits', label: 'Fits in memory?', shape: 'diamond', color: 'violet', group: 'train' },
      { id: 'file', label: 'Adapter File (~84 MB)', shape: 'rectangle', color: 'green', group: 'serve' },
      { id: 'merge', label: 'Merge W + BA', shape: 'rectangle', color: 'violet', group: 'serve' },
      { id: 'server', label: 'Inference Server (vLLM)', shape: 'rectangle', color: 'violet', group: 'serve' },
    ],
    edges: [
      { from: 'eng', to: 'data', label: 'prepares examples', dashed: false },
      { from: 'eng', to: 'base', label: 'picks a model', dashed: false },
      { from: 'base', to: 'quant', label: 'QLoRA: 4-bit', dashed: true },
      { from: 'base', to: 'lora', label: 'W stays frozen', dashed: false },
      { from: 'data', to: 'trainer', label: 'batches', dashed: false },
      { from: 'trainer', to: 'lora', label: 'updates A, B only', dashed: false },
      { from: 'trainer', to: 'mem', label: 'weights + state', dashed: false },
      { from: 'mem', to: 'fits', label: 'total GB', dashed: false },
      { from: 'trainer', to: 'file', label: 'save adapters', dashed: false },
      { from: 'file', to: 'merge', label: 'W\' = W + (α/r)BA', dashed: true },
      { from: 'file', to: 'server', label: 'load per request', dashed: false },
      { from: 'merge', to: 'server', label: 'one merged model', dashed: true },
    ],
  },
  database: null,
  explanation: {
    title: 'LoRA and QLoRA Fine-Tuning',
    summary:
      'Fine-tuning changes a model\'s weights so it behaves the way you want. Changing all of them needs about 16 bytes of memory per weight, which is 128 GB for an 8-billion-weight model. LoRA (low-rank adaptation) freezes the original weights and learns each layer\'s change as two thin matrices, so well under 1% of the weights train and the memory falls to about 19 GB. QLoRA also stores the frozen weights in 4 bits, so the same model trains in about 9 GB, on one 16 GB GPU. The result is a small adapter file you merge in or load next to the base.',
    sections: [
      {
        heading: 'Overview',
        body: 'The example: fine-tune Llama 3.1 8B to answer support tickets in your company\'s tone, from a few thousand example conversations.\n\n- **Full fine-tuning** updates all 8.03 billion weights.\n- **LoRA** freezes them and trains small adapter matrices beside some layers.\n- **QLoRA** is LoRA with the frozen weights stored in 4 bits.\n\nEvery number in the simulator is computed from the model\'s real layer sizes. Try QLoRA on a T4, then switch to LoRA, then full fine-tuning, and watch the memory.',
      },
      {
        heading: 'Requirements',
        body: '- Teach the model a style, format or narrow skill from a few thousand examples.\n- Fit training on the GPUs you have (one 16 to 80 GB card).\n- Keep one base model and many cheap task versions.\n- Serve with no extra delay per token, or many adapters at once.',
      },
      {
        heading: 'Capacity estimates',
        body: '- Llama 3.1 8B: 8,030,261,248 weights. In bf16 (2 bytes each) that is 16.1 GB.\n- Full fine-tuning: 16 bytes a weight (weight, gradient, a 32-bit master copy, Adam\'s two moments) ≈ 128 GB, plus activations.\n- LoRA, rank 16 on all 7 linear layers: 41,943,040 trainable weights (0.52%). At 16 bytes each that is 0.67 GB, so the total is about 16.1 + 0.67 + 2.5 ≈ 19.2 GB.\n- QLoRA: the linear weights at 4.127 bits ≈ 3.6 GB, plus 2.1 GB of embeddings kept in bf16, so the total is about 5.7 + 0.67 + 2.5 ≈ 8.9 GB.\n- The adapter file: 41.9 million weights × 2 bytes ≈ 84 MB.',
      },
      {
        heading: 'Step by step',
        body: '1. The ML Engineer prepares Training Data (instructions) and picks the Base Model (frozen W).\n2. For QLoRA, the 4-bit Quantizer (NF4) stores the frozen weights in 4 bits.\n3. LoRA Adapters (A, B) are added beside the chosen layers; B starts at zero.\n4. The Trainer (PEFT, Adam) runs batches and updates only A and B.\n5. GPU Memory holds the base, the adapters with their optimizer state, and activations; Fits in memory? decides the GPU.\n6. Training saves an Adapter File (~84 MB).\n7. Merge W + BA for one fast model, or load many adapters on the Inference Server (vLLM).',
      },
      {
        heading: 'Components',
        body: '- ML Engineer: chooses the data, model, rank and target layers.\n- Training Data (instructions): example prompts and the answers you want.\n- Base Model (frozen W): the pretrained weights; never changed by LoRA.\n- 4-bit Quantizer (NF4): QLoRA\'s storage format for the frozen weights; turned back into bf16 block by block for each multiplication.\n- LoRA Adapters (A, B): two thin matrices per adapted layer; their product is the learned change.\n- Trainer (PEFT, Adam): Hugging Face\'s PEFT library with an optimizer; computes gradients only for A and B.\n- GPU Memory: weights, gradients, optimizer state and activations.\n- Fits in memory?: whether the total fits one card.\n- Adapter File (~84 MB): the saved A and B matrices and their settings.\n- Merge W + BA: folds the adapter into the weights so serving costs nothing extra.\n- Inference Server (vLLM): serves the base, with merged weights or with adapters chosen per request.',
      },
      {
        heading: 'Key decisions',
        body: '- Rank r: 8 to 16 is a common start; raise it only if the evaluation says the adapter can\'t learn enough.\n- α (alpha): the change is scaled by α / r; many people set α = 2r and leave it.\n- Target modules: all linear layers usually beat attention-only at the same budget.\n- LoRA or QLoRA: QLoRA when the bf16 base doesn\'t fit; it is slower per step because of the 4-bit unpacking.\n- Merge for one task and lowest latency; keep adapters separate for many tasks on one base.',
      },
      {
        heading: 'Scaling and failure',
        body: '- The model forgets general skills (catastrophic forgetting): use fewer epochs, a lower rank, or mix some general data in.\n- It learns the format but not the facts: use retrieval for knowledge, LoRA for behaviour.\n- Out of memory: lower the batch, enable gradient checkpointing, shorten sequences, then switch to QLoRA.\n- Many customers: one base and an adapter per customer; servers like vLLM batch requests for different adapters together.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- Why does a low-rank update work at all?\n- Why initialise B to zero?\n- Where does LoRA\'s memory saving come from, exactly?\n- What does QLoRA quantize, and what stays in full precision?\n- Does LoRA add inference latency?\n- When would you not fine-tune at all?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'LoRA in a few lines (the maths)',
        language: 'javascript',
        source: `// One adapted layer: y = W·x + (alpha / r)·B·(A·x). W never changes.
const d = 4096, r = 16, alpha = 32
const randomMatrix = (rows, cols, scale = 1) => Array.from({ length: rows }, () => Array.from({ length: cols }, () => (Math.random() * 2 - 1) * scale))
const zeros = (rows, cols) => Array.from({ length: rows }, () => new Array(cols).fill(0))
const matVec = (M, x) => M.map((row) => row.reduce((sum, w, j) => sum + w * x[j], 0))

const W = randomMatrix(d, d)            // frozen: 16,777,216 weights
const A = randomMatrix(r, d, 0.01)      // trainable: small random values
const B = zeros(d, r)                   // trainable: zeros, so B·A = 0 at the start

function forward(x) {
  const base = matVec(W, x)
  const delta = matVec(B, matVec(A, x)) // r×d then d×r: cheap
  return base.map((v, i) => v + (alpha / r) * delta[i])
}

console.log('trainable in this layer:', r * (d + d)) // 131,072, 128× fewer than W
// After training, fold it in once: W' = W + (alpha / r)·B·A, and forward is just W'·x again.`,
        versions: [
          {
            language: 'python',
            source: `import torch
import torch.nn as nn

class LoRALinear(nn.Module):
    def __init__(self, base: nn.Linear, r: int = 16, alpha: int = 32):
        super().__init__()
        self.base = base
        self.base.weight.requires_grad_(False)          # W is frozen
        self.A = nn.Parameter(torch.randn(r, base.in_features) * 0.01)
        self.B = nn.Parameter(torch.zeros(base.out_features, r))  # zero: starts as the base model
        self.scale = alpha / r

    def forward(self, x):
        return self.base(x) + self.scale * (x @ self.A.T @ self.B.T)

    def merge(self):
        self.base.weight.data += self.scale * (self.B @ self.A)  # same shape as W`,
          },
        ],
      },
      {
        title: 'LoRA with Hugging Face PEFT',
        language: 'python',
        source: `# pip install transformers peft accelerate
import torch
from transformers import AutoModelForCausalLM
from peft import LoraConfig, get_peft_model

model = AutoModelForCausalLM.from_pretrained("meta-llama/Llama-3.1-8B", torch_dtype=torch.bfloat16)
config = LoraConfig(
    r=16,
    lora_alpha=32,            # the change is scaled by 32 / 16 = 2
    lora_dropout=0.05,
    target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
    task_type="CAUSAL_LM",
)
model = get_peft_model(model, config)
model.print_trainable_parameters()
# trainable params: 41,943,040 || all params: 8,072,204,288 || trainable%: 0.5196
# ... train as usual, then:
model.save_pretrained("adapters/support")   # about 84 MB`,
      },
      {
        title: 'QLoRA: the same, with a 4-bit base',
        language: 'python',
        source: `# pip install bitsandbytes   (needs an NVIDIA GPU)
import torch
from transformers import AutoModelForCausalLM, BitsAndBytesConfig, TrainingArguments
from peft import get_peft_model, prepare_model_for_kbit_training

bnb = BitsAndBytesConfig(
    load_in_4bit=True,
    bnb_4bit_quant_type="nf4",            # 4-bit NormalFloat
    bnb_4bit_use_double_quant=True,       # quantize the scales too: about 0.37 bits saved per weight
    bnb_4bit_compute_dtype=torch.bfloat16,  # each block is unpacked to bf16 to multiply
)
model = AutoModelForCausalLM.from_pretrained("meta-llama/Llama-3.1-8B", quantization_config=bnb)
model = prepare_model_for_kbit_training(model)   # turns on gradient checkpointing, keeps norms in fp32
model = get_peft_model(model, config)            # the same LoraConfig as before

args = TrainingArguments(output_dir="out", optim="paged_adamw_8bit", bf16=True,
                         per_device_train_batch_size=1, gradient_accumulation_steps=16)`,
      },
      {
        title: 'Serving many adapters on one base',
        language: 'bash',
        source: `# One copy of the base in GPU memory; each request picks an adapter by name.
vllm serve meta-llama/Llama-3.1-8B-Instruct \\
  --enable-lora --max-lora-rank 16 \\
  --lora-modules support=./adapters/support legal=./adapters/legal

curl http://localhost:8000/v1/chat/completions -H 'Content-Type: application/json' \\
  -d '{"model": "support", "messages": [{"role": "user", "content": "My refund is late"}]}'`,
      },
    ],
    related: ['LLM inference', 'RAG pipeline', 'LLM gateway'],
  },
  simulator,
}
