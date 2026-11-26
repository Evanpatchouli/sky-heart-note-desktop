import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { USER_ID_PATTERN } from '@sky-club/common';
import { Model, Types, type PipelineStage } from 'mongoose';
import type { SessionUser } from '../../auth/app-access';
import { ClubDirectoryService } from './club-directory.service';
import type { MemberOrderBusiness, MemberOrderQuery } from './club-order.dto';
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

  async list(clubId: string, actor: SessionUser) {
    const members = await this.directory.listMembers(clubId, actor);
    const ids = members.map(({ userId }) => userId);
    if (!ids.length) return [];

    const [heartCounts, serviceCounts] = await Promise.all([
      this.hearts.aggregate<ResponsibilityCounts>([
        { $match: { clubId, ...heartScope } },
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
        { $match: { clubId } },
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

    const { business, responsibility, limit = 10, after, source } = query;
    const pageScope = {
      clubId,
      ...(source ? { source } : {}),
      ...(after ? { _id: { $lt: new Types.ObjectId(after) } } : {}),
    };
    if (business === 'heart_delivery') {
      const roleScope = responsibility === 'dispatcher' ? { dispatcherUserId: userId } : {
        dispatchStatus: 'published',
        $or: [{ 'shares.userId': userId }, { 'giftDispatch.segments.shares.userId': userId }],
      };
      const rows = await this.hearts.find({ ...pageScope, ...heartScope, ...roleScope })
        .select({ source: 1, dispatchStatus: 1, createdAt: 1, publishedAt: 1 }).sort({ _id: -1 }).limit(limit + 1).lean();
      return this.recordPage(rows.map(({ dispatchStatus, ...row }) => ({ ...row, status: dispatchStatus })), limit);
    }

    const assignedField = responsibility === 'dispatcher' ? 'dispatcherUserId' : 'executorUserId';
    const rows = await this.services.find({ ...pageScope, businessType: business, [assignedField]: userId })
      .select({ source: 1, status: 1, createdAt: 1, publishedAt: 1 }).sort({ _id: -1 }).limit(limit + 1).lean();
    return this.recordPage(rows, limit);
  }

  private recordPage(rows: { _id: Types.ObjectId; source: ClubOrder['source']; status: string; createdAt: Date; publishedAt?: Date }[], limit: number) {
    const items = rows.slice(0, limit).map(({ _id, source, status, createdAt, publishedAt }) => ({
      id: _id.toHexString(), source, status, createdAt, publishedAt: publishedAt ?? null,
    }));
    return { items, nextCursor: rows.length > limit ? items[limit - 1].id : null };
  }
}
