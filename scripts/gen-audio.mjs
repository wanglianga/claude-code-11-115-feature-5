/**
 * 生成示例书的句级跟读音频：本地 WAV 句片 + 语音清单。
 * 运行：node scripts/gen-audio.mjs
 *
 * 输出：
 *  - public/audio/demo-shan-hai/manifest.json  语音清单（每句：稳定段落号 +
 *    码点区间 + 原文 + 本地 WAV 路径；不接外部语音、不含词级时间）
 *  - public/audio/demo-shan-hai/sNNNN.wav       每句一个本地 WAV 句片
 *    （8 kHz 单声道 16-bit PCM 正弦音，频率随句序变化，便于耳听分辨句界；
 *    时长按句长估算，仅用于演示跟读机制，不是真人朗读）
 *
 * 句子切分规则与 src/engine/sentence.ts 相同（此处为 JS 版）；
 * 两者一致性由 tests/sentence.test.ts 对示例书逐句比对保证。
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const book = JSON.parse(readFileSync(join(root, 'public', 'books', 'sample-book.json'), 'utf8'));
const outDir = join(root, 'public', 'audio', book.id);
mkdirSync(outDir, { recursive: true });

// ---------------------------------------------------------------- 句子切分
// 规则同 src/engine/sentence.ts：句末符 。！？；… 与 .!?;，连续句末符合并，
// 收尾闭合符归属本句，数字间小数点不算句末；句子连续无缝覆盖整段。
const SENTENCE_END = new Set(['。', '！', '？', '；', '…', '.', '!', '?', ';']);
const CLOSERS = new Set(['」', '』', '”', '’', '》', '〉', '〕', '】', '）', ')', ']', '"', "'"]);
const isAsciiDigit = (ch) => ch >= '0' && ch <= '9';

function splitSentences(text) {
  const chars = [...text];
  const out = [];
  let start = 0;
  let i = 0;
  while (i < chars.length) {
    const ch = chars[i];
    if (!SENTENCE_END.has(ch)) {
      i++;
      continue;
    }
    if (
      ch === '.' &&
      i > 0 &&
      i + 1 < chars.length &&
      isAsciiDigit(chars[i - 1]) &&
      isAsciiDigit(chars[i + 1])
    ) {
      i++;
      continue;
    }
    let end = i + 1;
    while (end < chars.length && SENTENCE_END.has(chars[end])) end++;
    while (end < chars.length && CLOSERS.has(chars[end])) end++;
    out.push({ cpStart: start, cpEnd: end, text: chars.slice(start, end).join('') });
    start = end;
    i = end;
  }
  if (start < chars.length) {
    out.push({ cpStart: start, cpEnd: chars.length, text: chars.slice(start).join('') });
  }
  return out;
}

// ---------------------------------------------------------------- WAV 生成
function wavBuffer(seconds, freq, sampleRate = 8000) {
  const n = Math.round(seconds * sampleRate);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // 单声道
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 2, 40);
  const fade = Math.round(sampleRate * 0.06);
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    let amp = 0.32;
    if (i < fade) amp *= i / fade;
    if (i > n - fade) amp *= Math.max(0, (n - i) / fade);
    const v = Math.sin(2 * Math.PI * freq * t) + 0.25 * Math.sin(4 * Math.PI * freq * t);
    buf.writeInt16LE(Math.round(v * amp * 32767), 44 + i * 2);
  }
  return buf;
}

// ---------------------------------------------------------------- 生成
const sentences = [];
let seq = 0;
for (const p of book.paragraphs) {
  for (const s of splitSentences(p.text)) {
    seq++;
    const id = `s${String(seq).padStart(4, '0')}`;
    sentences.push({
      id,
      para: p.n,
      cpStart: s.cpStart,
      cpEnd: s.cpEnd,
      text: s.text,
      src: `audio/${book.id}/${id}.wav`,
    });
  }
}

for (const [i, s] of sentences.entries()) {
  const cpLen = [...s.text].length;
  const seconds = Math.min(6, Math.max(0.9, 0.25 * cpLen));
  const freq = 360 + (i % 8) * 45;
  writeFileSync(join(outDir, `${s.id}.wav`), wavBuffer(seconds, freq));
}

const manifest = { bookId: book.id, format: 1, sentences };
writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
console.log(`written ${sentences.length} sentences → ${outDir}`);
