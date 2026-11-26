import { Model, QueryFilter, Types } from 'mongoose';
import { numberedPage } from '../../common/dto/numbered-page.dto';

type ListQuery = { after?: string; limit?: number; page?: number; pageSize?: number };

function startOfPage(index: number, size: number) {
  return Math.floor(index / size) * size;
}

export async function listByPage<T>(
  model: Model<T>, scope: QueryFilter<T>, options: ListQuery, defaultLimit = 25,
  readConcern?: 'majority', projection?: Record<string, 1>,
) {
  const page = numberedPage(options);
  const size = page?.size ?? options.limit ?? defaultLimit;
  const anchor = options.after ? new Types.ObjectId(options.after) : undefined;
  const find = (filter: QueryFilter<T>, offset: number) => {
    const query = model.find(filter, projection).sort({ _id: -1 }).skip(offset).limit(size + 1).lean();
    return readConcern ? query.readConcern(readConcern) : query;
  };
  const count = (filter: QueryFilter<T>) => {
    const query = model.countDocuments(filter);
    return readConcern ? query.readConcern(readConcern) : query;
  };
  const totalRead = page ? count(scope).exec() : undefined;
  const legacyPage = page && anchor
    ? await Promise.all([totalRead!, count({ ...scope, _id: { $gte: anchor } })])
      .then(([total, before]) => startOfPage(Math.min(before, Math.max(0, total - 1)), size))
    : undefined;
  const requestedOffset = legacyPage ?? page?.offset ?? 0;
  const [requested, total] = await Promise.all([
    find(anchor && !page ? { ...scope, _id: { $lt: anchor } } : scope, requestedOffset),
    totalRead,
  ]);
  const lastOffset = startOfPage(Math.max(0, (total ?? 0) - 1), size);
  const stale = page && !requested.length && requestedOffset > lastOffset;
  const matches = stale && total ? await find(scope, lastOffset) : requested;
  const rows = matches.slice(0, size);
  return {
    rows,
    nextCursor: matches.length > size ? String(rows.at(-1)!._id) : null,
    ...(page ? { total, page: Math.floor((stale ? lastOffset : requestedOffset) / size) + 1 } : {}),
  };
}

export function collectFilteredPage<T>(options: ListQuery, defaultLimit: number, idOf: (item: T) => string, cursor?: {
  next: (last: T, next: T) => string;
  isAfter: (item: T, anchor: string) => boolean;
}) {
  const page = numberedPage(options);
  const size = page?.size ?? options.limit ?? defaultLimit;
  const anchor = page ? options.after?.toLowerCase() : undefined;
  let offset = anchor ? undefined : page?.offset ?? 0;
  let items: T[] = [];
  let currentOffset = 0;
  let total = 0;
  let nextCursor: string | null = null;
  return {
    add(item: T) {
      const index = total++;
      if (offset !== undefined && index >= offset + size) {
        const last = items.at(-1)!;
        nextCursor ??= cursor ? cursor.next(last, item) : idOf(last);
        return !page;
      }
      if (index % size === 0) {
        items = [];
        currentOffset = index;
      }
      items.push(item);
      if (anchor && offset === undefined && (cursor ? cursor.isAfter(item, anchor) : idOf(item) < anchor)) offset = currentOffset;
      return false;
    },
    result() {
      return { items, nextCursor, ...(page ? { total, page: currentOffset / size + 1 } : {}) };
    },
  };
}
