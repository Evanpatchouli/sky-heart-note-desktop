import type { DashboardOrderRow, OrderSupervisionQuery, ServiceOrderSupervisionRow } from '@sky-club/common';
import { Types, type PipelineStage, type QueryFilter } from 'mongoose';
import type { ClubOrder } from './club-order.schema';

type IdentityFilterStage = PipelineStage.Match | PipelineStage.Set | PipelineStage.Lookup | PipelineStage.Unset;
type SupervisionScope = Pick<QueryFilter<ClubOrder>, '_id' | 'source' | 'recipientGameAccount' | 'dispatcherUserId'> & {
  customerUserId?: string;
  $or?: ({ customerUserId: string } | { customerUserId: null; selectedCustomerUserId: { $eq: string; $type: 'string' } })[];
};
type SupervisionFilters = {
  scope: SupervisionScope;
  filters: IdentityFilterStage[];
  matches: (row: DashboardOrderRow | ServiceOrderSupervisionRow) => boolean;
  hasIdentityFilters: boolean;
};

export function substringPattern(value: string, flags = 'i') {
  return new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replaceAll('\0', '\\x00'), flags);
}

export function orderSupervisionFilters(query: OrderSupervisionQuery, service = false): SupervisionFilters {
  const { orderId, source, recipientGameAccount, customerUserId, dispatcherUserId, customerName, dispatcherNickname, status } = query;
  const scope: SupervisionScope = {};
  const filters: IdentityFilterStage[] = [];
  const accountPattern = recipientGameAccount ? substringPattern(recipientGameAccount, 'iu') : undefined;
  const customerPattern = customerName ? substringPattern(customerName, 'iu') : undefined;
  const dispatcherPattern = dispatcherNickname ? substringPattern(dispatcherNickname, 'iu') : undefined;
  if (orderId) scope._id = orderId.length === 24 ? new Types.ObjectId(orderId) : {
    $gte: new Types.ObjectId(orderId.padEnd(24, '0')),
    $lte: new Types.ObjectId(orderId.padEnd(24, 'f')),
  };
  if (source) scope.source = source;
  if (accountPattern) scope.recipientGameAccount = accountPattern;
  if (customerUserId) {
    if (service) scope.customerUserId = customerUserId;
    else scope.$or = [
      { customerUserId },
      { customerUserId: null, selectedCustomerUserId: { $eq: customerUserId, $type: 'string' } },
    ];
  }
  if (dispatcherUserId) scope.dispatcherUserId = dispatcherUserId;

  if (customerPattern && service) filters.push(...nicknameFilter('customerUserId', 'supervisionCustomer', customerPattern));
  else if (customerPattern) {
    // Match the stored display label before looking up a customer's current nickname.
    filters.push(
      { $set: { supervisionCustomerId: { $cond: [
        { $eq: [{ $ifNull: ['$customerLabel', '$newCustomerNickname', null] }, null] },
        { $ifNull: ['$customerUserId', '$selectedCustomerUserId', null] },
        null,
      ] } } },
      { $lookup: { from: 'users', localField: 'supervisionCustomerId', foreignField: '_id', as: 'supervisionCustomer',
        pipeline: [{ $match: { nickname: customerPattern } }, { $project: { _id: 1 } }] } },
      { $match: { $or: [
        { customerLabel: customerPattern },
        { customerLabel: null, newCustomerNickname: customerPattern },
        { 'supervisionCustomer.0': { $exists: true } },
      ] } },
      { $unset: ['supervisionCustomerId', 'supervisionCustomer'] },
    );
  }
  if (dispatcherPattern) filters.push(...nicknameFilter('dispatcherUserId', 'supervisionDispatcher', dispatcherPattern));

  const matches = (row: DashboardOrderRow | ServiceOrderSupervisionRow) =>
    (!orderId || row.orderId.startsWith(orderId)) && (!source || row.source === source) && (!status || row.status === status) &&
    (!customerUserId || row.customerUserId === customerUserId) && (!dispatcherUserId || row.dispatcherUserId === dispatcherUserId) &&
    matchesSubstring(accountPattern, row.recipientGameAccount) && matchesSubstring(customerPattern, row.customerName) &&
    matchesSubstring(dispatcherPattern, row.dispatcherNickname);
  const hasIdentityFilters = !!(orderId || accountPattern || customerUserId || customerPattern || dispatcherUserId || dispatcherPattern);
  return { scope, filters, matches, hasIdentityFilters };
}

function nicknameFilter(localField: 'customerUserId' | 'dispatcherUserId', as: string, pattern: RegExp): IdentityFilterStage[] {
  return [
    { $lookup: { from: 'users', localField, foreignField: '_id', as,
      pipeline: [{ $match: { nickname: pattern } }, { $project: { _id: 1 } }] } },
    { $match: { [`${as}.0`]: { $exists: true } } },
    { $unset: as },
  ];
}

function matchesSubstring(pattern: RegExp | undefined, value: string | null) {
  return !pattern || (typeof value === 'string' && pattern.test(value));
}
