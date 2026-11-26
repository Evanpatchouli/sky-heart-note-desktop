import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { USER_ID_PATTERN } from '@sky-club/common';
import { Model, type PipelineStage, type Types } from 'mongoose';
import type { SessionUser } from '../../auth/app-access';
import { numberedPage } from '../../common/dto/numbered-page.dto';
import { ClubDirectoryService } from './club-directory.service';
import { listByPage } from './club-list-pagination';
import type { ClubMemberListQuery, MemberOrderBusiness, MemberOrderQuery } from './club-order.dto';
import { ClubOrder, incompleteCustomerLink } from './club-order.schema';
import { ClubServiceOrder } from './club-service-order.schema';
import { ClubMember } from './club.schema';

type Counts = { dispatcher: number; executor: number };
type CountRow = { _id: { userId: string; business: MemberOrderBusiness }; count: number };
type ResponsibilityCounts = Record<keyof Counts, CountRow[]>;

const heartScope = { $nor: [incompleteCustomerLink] };

function countByMember(userId: string, business: string): PipelineStage.FacetPipelineStage {
  return { $group: { _id: { userId, business }, count: { $sum: 1 } } };
}

@Injectable()
export class ClubAdminMembersService {
  constructor(
    private readonly directory: ClubDirectoryService,
    @InjectModel(ClubMember.name) private readonly members: Model<ClubMember>,
    @InjectModel(ClubOrder.name) private readonly hearts: Model<ClubOrder>,
    @InjectModel(ClubServiceOrder.name) private readonly services: Model<ClubServiceOrder>,
  ) {}

  async list(clubId: string, actor: SessionUser, query: ClubMemberListQuery) {
    const { q, dispatcher, sort = 'id' } = query;
    const search = q?.toLowerCase();
    const pagination = numberedPage(query);
    const members = (await this.directory.listMembers(clubId, actor)).filter(member =>
      (!search || member.userId.toLowerCase().includes(search) || member.nickname?.toLowerCase().includes(search)) &&
      (!dispatcher || (member.dispatcher === true) === (dispatcher === 'marked')),
    );
    const total = members.length;
    const countSort = sort !== 'id';
    const candidates = pagination && !countSort ? members.slice(pagination.offset, pagination.offset + pagination.size) : members;
    const items = await this.withOrderCounts(clubId, candidates);
    if (countSort) {
      const responsibility = sort.startsWith('dispatcher') ? 'dispatcher' : 'executor';
      const direction = sort.endsWith('-asc') ? 1 : -1;
      const count = ({ orderCounts }: typeof items[number]) => Object.values(orderCounts)
        .reduce((sum, counts) => sum + counts[responsibility], 0);
      items.sort((a, b) => direction * (count(a) - count(b)) || a.userId.localeCompare(b.userId));
    }
    return pagination ? { items: countSort ? items.slice(pagination.offset, pagination.offset + pagination.size) : items, total } : items;
  }

  private async withOrderCounts(clubId: string, members: Awaited<ReturnType<ClubDirectoryService['listMembers']>>) {
    const ids = members.map(({ userId }) => userId);
    if (!ids.length) return [];

    const [heartCounts, serviceCounts] = await Promise.all([
      this.hearts.aggregate<ResponsibilityCounts>([
        { $match: { clubId, ...heartScope, $or: [
          { dispatcherUserId: { $in: ids } },
          { dispatchStatus: 'published', 'shares.userId': { $in: ids } },
          { dispatchStatus: 'published', 'giftDispatch.segments.shares.userId': { $in: ids } },
        ] } },
        { $project: { businessType: 1, dispatcherUserId: 1, dispatchStatus: 1, 'shares.userId': 1, 'giftDispatch.segments.shares.userId': 1 } },
        { $facet: {
          dispatcher: [
            { $match: { dispatcherUserId: { $in: ids } } },
            countByMember('$dispatcherUserId', '$businessType'),
          ],
          executor: [
            { $match: { dispatchStatus: 'published' } },
            { $project: {
              businessType: 1,
              executors: { $reduce: {
                input: { $ifNull: ['$giftDispatch.segments', []] },
                initialValue: { $ifNull: ['$shares.userId', []] },
                in: { $setUnion: ['$$value', { $ifNull: ['$$this.shares.userId', []] }] },
              } },
            } },
            // Deduplicate legacy shares as well, including orders without any gift segments.
            { $set: { executors: { $setIntersection: ['$executors', ids] } } },
            { $unwind: '$executors' },
            countByMember('$executors', '$businessType'),
          ],
        } },
      ]),
      this.services.aggregate<ResponsibilityCounts>([
        { $match: { clubId, $or: [{ dispatcherUserId: { $in: ids } }, { executorUserId: { $in: ids } }] } },
        { $project: { businessType: 1, dispatcherUserId: 1, executorUserId: 1 } },
        { $facet: {
          dispatcher: [
            { $match: { dispatcherUserId: { $in: ids } } },
            countByMember('$dispatcherUserId', '$businessType'),
          ],
          executor: [
            { $match: { executorUserId: { $in: ids } } },
            countByMember('$executorUserId', '$businessType'),
          ],
        } },
      ]),
    ]);

    const counts = new Map(ids.map(userId => [userId, {
      heart_delivery: { dispatcher: 0, executor: 0 },
      daily_run: { dispatcher: 0, executor: 0 },
      companionship: { dispatcher: 0, executor: 0 },
    } satisfies Record<MemberOrderBusiness, Counts>]));
    for (const result of [...heartCounts, ...serviceCounts]) {
      for (const responsibility of ['dispatcher', 'executor'] as const) {
        for (const { _id: { userId, business }, count } of result[responsibility]) {
          const memberCounts = counts.get(userId);
          if (memberCounts?.[business]) memberCounts[business][responsibility] = count;
        }
      }
    }
    return members.map(member => ({ ...member, orderCounts: counts.get(member.userId)! }));
  }

  async orderRecords(clubId: string, actor: SessionUser, userId: string, query: MemberOrderQuery) {
    await this.directory.requireAdminPermission(clubId, actor, 'CLUB_MEMBERS_MANAGE');
    if (!USER_ID_PATTERN.test(userId)) throw new BadRequestException('团员 ID 格式无效');
    if (!await this.members.exists({ clubId, userId })) throw new NotFoundException('本俱乐部团员不存在');

    const { business, responsibility, source } = query;
    const pageScope = {
      clubId,
      ...(source ? { source } : {}),
    };
    if (business === 'heart_delivery') {
      const roleScope = responsibility === 'dispatcher' ? { dispatcherUserId: userId } : {
        dispatchStatus: 'published',
        $or: [{ 'shares.userId': userId }, { 'giftDispatch.segments.shares.userId': userId }],
      };
      const { rows, ...page } = await listByPage(this.hearts, { ...pageScope, ...heartScope, ...roleScope }, query,
        10, undefined, { source: 1, dispatchStatus: 1, createdAt: 1, publishedAt: 1 });
      return { items: this.recordRows(rows.map(({ dispatchStatus, ...row }) => ({ ...row, status: dispatchStatus }))), ...page };
    }

    const assignedField = responsibility === 'dispatcher' ? 'dispatcherUserId' : 'executorUserId';
    const { rows, ...page } = await listByPage(this.services, { ...pageScope, businessType: business, [assignedField]: userId }, query,
      10, undefined, { source: 1, status: 1, createdAt: 1, publishedAt: 1 });
    return { items: this.recordRows(rows), ...page };
  }

  private recordRows(rows: { _id: Types.ObjectId; source: ClubOrder['source']; status: string; createdAt: Date; publishedAt?: Date }[]) {
    return rows.map(({ _id, source, status, createdAt, publishedAt }) => ({
      id: _id.toHexString(), source, status, createdAt, publishedAt: publishedAt ?? null,
    }));
  }
}
