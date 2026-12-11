import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'Fine-tuning is expensive',
      text: 'Fine-tuning trains a model more on your own examples. Changing every weight needs about 16 bytes of GPU memory per weight. For Llama 3.1 8B that is about 128 GB.',
      focus: ['Base Model (frozen W)', 'GPU Memory'],
      example: '8.03 billion weights × 16 bytes ≈ 128 GB',
    },
    {
      title: 'LoRA freezes the model',
      text: 'LoRA keeps every original weight frozen. Beside some layers it adds two small matrices, A and B. Only those are trained.',
      focus: ['Base Model (frozen W)', 'LoRA Adapters (A, B)'],
      remember: 'LoRA learns the change, not new weights.',
    },
    {
      title: 'Two thin matrices',
      text: 'The change to a 4096 × 4096 matrix is written as B (4096 × 16) times A (16 × 4096). That is 131,072 numbers instead of about 16.8 million: 128 times fewer.',
      focus: ['LoRA Adapters (A, B)'],
      example: 'output = W·x + (α / r)·B·(A·x)',
    },
    {
      title: 'B starts at zero',
      text: 'B starts as all zeros, so B·A is zero and the model starts exactly as the base model. A starts random, so training can move.',
      focus: ['LoRA Adapters (A, B)', 'Trainer (PEFT, Adam)'],
      remember: 'Zero B: start from the base. Random A: able to learn.',
    },
    {
      title: 'Where the memory goes',
      text: 'The frozen weights still take 16.1 GB in bf16. But only 41.9 million adapter weights need gradients and Adam\'s state. The total falls to about 19 GB.',
      focus: ['GPU Memory', 'Fits in memory?'],
      example: '16.1 GB base + 0.67 GB adapters + 2.5 GB activations ≈ 19.2 GB',
    },
    {
      title: 'QLoRA: a 4-bit base',
      text: 'QLoRA stores the frozen weights in 4 bits (NF4), about 4.1 bits each with their scales. Each block is unpacked to bf16 just to multiply. The 8B model now trains in about 9 GB.',
      focus: ['4-bit Quantizer (NF4)', 'Base Model (frozen W)'],
      example: '6.98 billion × 4.127 bits ≈ 3.6 GB (bf16: 14.0 GB)',
    },
    {
      title: 'A small file',
      text: 'Training saves only A and B: about 84 MB for the 8B model, not 16 GB. Ten tasks are ten small files on one base.',
      focus: ['Adapter File (~84 MB)'],
    },
    {
      title: 'Merge or swap',
      text: 'Merge W + (α / r)·B·A once and serving costs nothing extra. Or keep adapters separate, and a server like vLLM picks one per request.',
      focus: ['Merge W + BA', 'Inference Server (vLLM)'],
    },
    {
      title: 'What it can\'t do',
      text: 'LoRA is good for style, format and narrow skills. It is a poor way to add many new facts. For those, use retrieval (RAG).',
      remember: 'Fine-tune for behaviour, retrieve for knowledge.',
    },
  ],
  quiz: [
    {
      question: 'Where does most of LoRA\'s memory saving come from?',
      options: [
        'The frozen weights are deleted',
        'Only the adapters need gradients and optimizer state',
        'The model runs fewer layers',
        'Activations are no longer needed',
      ],
      answer: 1,
      why: 'The full base is still in memory. But gradients and Adam\'s state (14 of the 16 bytes per trained weight) are needed only for 0.52% of the weights.',
    },
    {
      question: 'Why does LoRA start B at zero?',
      options: [
        'To save memory',
        'Because A must be zero too',
        'So B·A = 0 and training starts exactly at the base model',
        'So the adapter file is smaller',
      ],
      answer: 2,
      why: 'With B = 0, the first output equals the base model\'s. A is random, so the gradients aren\'t all zero and training can move.',
    },
    {
      question: 'What does QLoRA store in 4 bits?',
      options: [
        'The frozen base weights',
        'The LoRA adapters',
        'The training data',
        'The gradients',
      ],
      answer: 0,
      why: 'The frozen weights are stored in NF4 and unpacked to bf16 to multiply. The adapters stay in full precision, so they can be trained.',
    },
  ],
}

export default lesson
