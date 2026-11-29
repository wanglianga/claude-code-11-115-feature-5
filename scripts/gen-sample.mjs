/**
 * 生成示例图书 JSON（v1 与 v2 删段版），输出到 public/books/。
 * 运行：node scripts/gen-sample.mjs
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'books');
mkdirSync(outDir, { recursive: true });

const H = (n, text, level = 1) => ({ n, type: 'heading', level, text });
const B = (n, text) => ({ n, type: 'body', text });

// 组合字符（e + U+0301）、ZWJ 表情、旗帜、keycap、天城文
const E_ACCENT = 'e\u0301';
const FAMILY = '👨‍👩‍👧‍👦';
const FLAG = '🇨🇳';
const KEYCAP = '1️⃣';

const longPara = Array.from(
  { length: 12 },
  (_, i) =>
    `这是本书最长的一段（第${i + 1}节），它存在的意义是跨页：无论窗口多矮、字号多大，` +
    `它都会自然地从一个页面延续到下一个页面，而你在段落正中夹进一枚书签，` +
    `改动字号或窗口宽度之后，仍然应当回到这同一个字。`,
).join('');

const paragraphs = [
  B(1, '序言：这是一本用来检验阅读器排版能力的示例书。它不长，但处处是陷阱。'),
  B(2, '本书以 JSON 形式提供：每段有跨版本稳定的段落号，目录指向段落号，正文为纯文本。'),

  H(3, '第一章 排版的基本功'),
  B(4, '读书的位置不该系在页码上。页码会随字号、行距、窗口宽窄而变化，' +
    '它只是当前布局下的派生值；真正稳定的是“第几段、段内第几个字”。'),
  B(5, '所以这本书的每一段落都有稳定的编号，位置用段落号加段内 Unicode 码点偏移来记录。' +
    '你把字号调大，行数变了、页数变了，但你读的还是原来那句话。'),
  B(6, '标题也有脾气：它至少要和正文的第一行待在同一页，不能孤零零挂在页尾。' +
    '实在排不下时，阅读器应当坦白地说“现在不能分页”，而不是硬凑。'),

  H(7, '第二章 字符的边界'),
  B(8, `这一章专门为难断行器。先看组合字符：caf${E_ACCENT} 里的 é 是 e 加组合尖音符，` +
    `两个码点、一个显示字素，断行时绝不能从中间劈开。`),
  B(9, `再看表情符号：${FAMILY} 是四个人形加三个连接符拼成的一个字素；` +
    `旗帜 ${FLAG} 是两个区域指示符；按键 ${KEYCAP} 是数字加闭合键帽。` +
    `它们都由多个码点组成，却必须作为一个整体换行。`),
  B(10, '天城文 हिन्दी 里的结合辅音同样不可拆分；阿拉伯文 عربي 从右向左书写，' +
    '混排在中文里时，双向算法负责显示顺序，而码点顺序始终是逻辑顺序。'),
  B(11, 'English words interleave with 中文标点。The quick brown fox jumps over the lazy dog. ' +
    '断行以显示字素为最小单位，同一段文字、同一套就绪字体，断行结果必须确定一致。'),

  H(12, '第三章 空段与长段'),
  B(13, '这一章先留几个空段。空段不是错误，它占一行的高度，位置锚点（段号, 0）应当落在那行空行上。'),
  B(14, ''),
  B(15, '此段将在 v2 版本中被删除：在它上面加书签，再导入 v2，书签应当提示“无法定位”。'),
  B(16, ''),
  B(17, '空段之后，是那块著名的“长段”。请在它中间任意位置夹书签，然后改字号、改窗口宽度，' +
    '看看高亮的是不是同一个字。'),
  B(18, longPara),
  B(19, '长段结束。如果你是从章首直接点“章末”跳过来的，可能注意到：正式页边界要等排版' +
    '从章首一路排到这里才确定，跳未排区必须等。'),

  H(20, '第四章 窗口与回退'),
  B(21, '把窗口拖到极窄：当行宽窄到容不下一个完整字素，或页高容不下“标题加正文首行”，' +
    '分页就失去意义，阅读器会转为连续阅读并说明原因。'),
  B(22, '连续阅读不是失败，而是一种诚实的降级：位置仍然按段落号与码点记录，' +
    '等窗口恢复、字体就绪，分页会按同一套断行规则重新计算。'),
  B(23, '全書完。谢谢阅读。'),
];

const toc = [
  { title: '序言', para: 1 },
  { title: '第一章 排版的基本功', para: 3 },
  { title: '第二章 字符的边界', para: 7 },
  { title: '第三章 空段与长段', para: 12 },
  { title: '第四章 窗口与回退', para: 20 },
];

const v1 = { id: 'demo-shan-hai', title: '山海散记（示例）', edition: 'v1', paragraphs, toc };

// v2：删除第 15 段（书签定位测试），微调一段文字，版本号升级
const paragraphsV2 = paragraphs
  .filter((p) => p.n !== 15)
  .map((p) =>
    p.n === 4
      ? B(4, '读书的位置不该系在页码上（v2 修订）。页码会随字号、行距、窗口宽窄而变化，' +
          '它只是当前布局下的派生值；真正稳定的是“第几段、段内第几个字”。')
      : p,
  );
const v2 = { ...v1, edition: 'v2', paragraphs: paragraphsV2 };

writeFileSync(join(outDir, 'sample-book.json'), JSON.stringify(v1, null, 2));
writeFileSync(join(outDir, 'sample-book-v2.json'), JSON.stringify(v2, null, 2));
console.log('written:', join(outDir, 'sample-book.json'), 'and sample-book-v2.json');
console.log('v1 paragraphs:', paragraphs.length, 'v2 paragraphs:', paragraphsV2.length);
