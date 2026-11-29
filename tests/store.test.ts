// @vitest-environment jsdom
/**
 * Store 集成测试：jsdom + fake-indexeddb。
 * 覆盖：初始化载入示例书、视口排版、锚点保持、快速改字号（旧结果不盖新设置）、
 * 书签、替换图书（旧书签保留、缺段无法定位）、关闭后恢复位置。
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { ReaderStore } from '../src/state/readerStore';
import { FakeMeasurer } from '../src/engine/measure';
import v1Json from '../public/books/sample-book.json';
import v2Json from '../public/books/sample-book-v2.json';

const v1 = JSON.parse(JSON.stringify(v1Json));
const v2 = JSON.parse(JSON.stringify(v2Json));

beforeAll(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => ({
      json: async () => (String(url).includes('v2') ? v2 : v1),
    })),
  );
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const until = async (cond: () => boolean, what: string, ms = 5000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`超时等待：${what}`);
    await sleep(20);
  }
};

const newStore = () => {
  const s = new ReaderStore();
  s.measurerFactory = () => new FakeMeasurer(9);
  return s;
};

describe('ReaderStore 集成', () => {
  const store = newStore();

  it('初始化：自动载入随项目提供的示例书', async () => {
    await store.init();
    expect(store.state.status).toBe('ready');
    expect(store.state.book?.id).toBe('demo-shan-hai');
    expect(store.state.book?.edition).toBe('v1');
    expect(store.state.booksMeta).toHaveLength(1);
    expect(store.state.position).toEqual({ para: 1, cp: 0 });
  });

  it('视口就绪后排版，锚点定位到页', async () => {
    store.setViewport(600, 700);
    await until(() => store.state.currentPage >= 0, '首页定位');
    expect(store.state.currentPage).toBe(0);
    expect(store.state.chapter?.paginatable).toBe(true);
  });

  it('跳转到长段中间（段18 码点500），位置与页对应', async () => {
    store.goToAnchor({ para: 18, cp: 500 });
    await until(() => store.state.currentPage >= 0, '长段锚点定位');
    expect(store.state.position).toEqual({ para: 18, cp: 500 });
    expect(store.state.chapterIndex).toBe(3);
    expect(store.state.progress).toBeGreaterThan(0.5);
  });

  it('调大字号：仍读原来那句话（锚点不变，页码重算）', async () => {
    store.setFontSize(28);
    await until(
      () => store.state.currentPage >= 0 && store.state.chapter?.generation === store.state.layoutGeneration,
      '改字号后重排定位',
    );
    expect(store.state.position).toEqual({ para: 18, cp: 500 }); // 同一句话
    expect(store.state.settings.fontSize).toBe(28);
    // 页码是派生值，随布局重算；锚点不变即可
    expect(store.state.currentPage).toBeGreaterThanOrEqual(0);
  });

  it('快速连续改字号：旧设置的异步结果不盖新设置', async () => {
    const g0 = store.state.layoutGeneration;
    store.setFontSize(20);
    store.setFontSize(22);
    store.setFontSize(24);
    expect(store.state.layoutGeneration).toBe(g0 + 3);
    await until(
      () => store.state.chapter?.generation === store.state.layoutGeneration && store.state.currentPage >= 0,
      '快速连改后稳定',
    );
    expect(store.state.settings.fontSize).toBe(24);
    expect(store.state.position).toEqual({ para: 18, cp: 500 });
  });

  it('长段中间加书签；翻页位置联动', async () => {
    await store.addBookmark(); // 当前 (18, 500)
    store.goToAnchor({ para: 15, cp: 0 });
    await store.addBookmark(); // 将在 v2 中被删除的段
    expect(store.state.bookmarks).toHaveLength(2);

    store.goToAnchor({ para: 18, cp: 500 });
    await until(() => store.state.currentPage >= 0, '回长段');
    const page = store.state.currentPage;
    store.nextPage();
    expect(store.state.currentPage).toBe(page + 1);
    // 位置变为下一页首行锚点
    const ch = store.state.chapter!;
    const p = ch.pages[store.state.currentPage];
    const firstLine = ch.lines[p.lineStart];
    expect(store.state.position).toEqual({ para: firstLine.para, cp: firstLine.cpStart });
    store.prevPage();
    expect(store.state.currentPage).toBe(page);
  });

  it('替换图书（v1→v2）：旧书签保留，缺段书签无法定位', async () => {
    await store.importBookJson(v2);
    expect(store.state.book?.edition).toBe('v2');
    // 旧书签按版保留
    expect(store.state.bookmarks).toHaveLength(2);
    const bmGone = store.state.bookmarks.find((b) => b.para === 15)!;
    const bmKeep = store.state.bookmarks.find((b) => b.para === 18)!;
    expect(bmGone.edition).toBe('v1');

    const posBefore = { ...store.state.position };
    store.jumpBookmark(bmGone);
    const warn = store.state.notices.find((n) => n.text.includes('无法定位'));
    expect(warn).toBeTruthy();
    expect(warn!.text).toContain('v1');
    expect(store.state.position).toEqual(posBefore); // 不挂去同名标题，位置不动

    // 段落仍在的书签可以跳
    store.jumpBookmark(bmKeep);
    await until(() => store.state.currentPage >= 0, '跳有效书签');
    expect(store.state.position).toEqual({ para: 18, cp: 500 });
  });

  it('关闭后重开：位置、书签、设置恢复', async () => {
    await sleep(400); // 等位置持久化（300ms 防抖）
    const bookmarkCount = store.state.bookmarks.length;

    const store2 = newStore();
    await store2.init();
    expect(store2.state.status).toBe('ready');
    expect(store2.state.book?.edition).toBe('v2');
    expect(store2.state.position).toEqual({ para: 18, cp: 500 }); // 恢复上次位置
    expect(store2.state.settings.fontSize).toBe(24); // 恢复设置
    expect(store2.state.bookmarks).toHaveLength(bookmarkCount);

    store2.setViewport(600, 700);
    await until(() => store2.state.currentPage >= 0, '恢复后定位');
    expect(store2.state.position).toEqual({ para: 18, cp: 500 });
  });

  it('位置持久化的是段落号+码点，不是页码', async () => {
    const { getPosition } = await import('../src/db/database');
    const pos = await getPosition('demo-shan-hai');
    expect(pos).toBeTruthy();
    expect(pos).toMatchObject({ para: 18, cp: 500 });
    expect(Object.keys(pos!)).not.toContain('page');
  });

  it('极窄视口：容不下完整字素 ⇒ 转连续并说明原因', async () => {
    const store3 = newStore();
    await store3.init();
    store3.setViewport(600, 700);
    await until(() => store3.state.currentPage >= 0, '正常排版');
    store3.setViewport(4, 700); // 比任何字素都窄
    await until(() => store3.state.fallbackReason !== null, '回退连续');
    expect(store3.state.fallbackReason).toContain('容不下完整字素');
    expect(store3.isContinuous()).toBe(true);
    // 恢复宽度后可重新分页
    store3.setViewport(600, 700);
    await until(
      () => store3.state.fallbackReason === null && store3.state.currentPage >= 0,
      '恢复分页',
    );
    expect(store3.isContinuous()).toBe(false);
  });

  it('跳未排区须等：章末边界确定后才定位', async () => {
    const store4 = newStore();
    await store4.init();
    store4.setViewport(600, 700);
    await until(() => store4.state.currentPage >= 0, '首页');
    // 直接跳最后一章章末：该章尚未排版，须从章首补齐
    store4.goToChapterEnd(4);
    await until(
      () => store4.state.chapterIndex === 4 && store4.state.currentPage >= 0,
      '章末定位',
    );
    const ch = store4.state.chapter!;
    expect(ch.complete).toBe(true);
    expect(store4.state.currentPage).toBe(ch.pages.length - 1);
  });
});
