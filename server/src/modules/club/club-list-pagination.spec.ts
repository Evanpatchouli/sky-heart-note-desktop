import 'reflect-metadata';
import { collectFilteredPage } from './club-list-pagination';

type Options = Parameters<typeof collectFilteredPage>[0];
const ids = Array.from({ length: 40 }, (_, index) => (1000 - index * 2).toString(16).padStart(24, '0'));

function filteredPage(options: Options, rows = ids) {
  const page = collectFilteredPage<string>(options, 25, id => id);
  for (const id of rows) {
    if (!options.page && !options.pageSize && options.after && id >= options.after) continue;
    if (page.add(id)) break;
  }
  return page.result();
}

describe('computed club list pagination', () => {
  it('aligns unnumbered anchors with canonical pages without skipping or repeating matches', () => {
    const after = filteredPage({ limit: 25 }).nextCursor!;
    const exactRemaining = filteredPage({ after, limit: 25 }).items;
    const fromAnchor = filteredPage({ after, page: 1, pageSize: 10 });
    const nextPage = filteredPage({ page: 4, pageSize: 10 });

    expect(fromAnchor).toEqual({ items: ids.slice(20, 30), total: 40, page: 3, nextCursor: ids[29] });
    expect([...fromAnchor.items.slice(5), ...nextPage.items]).toEqual(exactRemaining);
    expect(filteredPage({ after: ids[19], pageSize: 10 })).toEqual(fromAnchor);
  });

  it('uses surviving matches for missing anchors and handles end and empty queues', () => {
    const remaining = ids.filter((_, index) => index !== 9);
    expect(filteredPage({ after: ids[9], pageSize: 10 }, remaining)).toEqual(
      filteredPage({ page: 1, pageSize: 10 }, remaining),
    );
    expect(filteredPage({ after: ids.at(-1), pageSize: 10 })).toEqual(filteredPage({ page: 4, pageSize: 10 }));
    expect(filteredPage({ after: ids.at(-1), limit: 25 })).toEqual({ items: [], nextCursor: null });
    expect(filteredPage({ after: ids[9], pageSize: 10 }, [])).toEqual({ items: [], nextCursor: null, total: 0, page: 1 });
  });
});
