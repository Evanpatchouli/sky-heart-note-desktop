import type { DashboardOrderRow, OrderSupervisionQuery } from '@sky-club/common';
import { Types, type PipelineStage, type QueryFilter } from 'mongoose';
import type { ClubOrder } from './club-order.schema';

export function substringPattern(value: string, flags = 'i') {
  return new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replaceAll('\0', '\\x00'), flags);
}

export function orderSupervisionFilters(query: OrderSupervisionQuery) {
  const { orderId, source, recipientGameAccount, customerUserId, dispatcherUserId, customerName, dispatcherNickname, status } = query;
  const scope: QueryFilter<ClubOrder> = {};
  const filters: PipelineStage[] = [];
  const accountPattern = recipientGameAccount ? substringPattern(recipientGameAccount, 'iu') : undefined;
  const customerPattern = customerName ? substringPattern(customerName, 'iu') : undefined;
  const dispatcherPattern = dispatcherNickname ? substringPattern(dispatcherNickname, 'iu') : undefined;
  if (orderId) scope._id = orderId.length === 24 ? new Types.ObjectId(orderId) : {
    $gte: new Types.ObjectId(orderId.padEnd(24, '0')),
    $lte: new Types.ObjectId(orderId.padEnd(24, 'f')),
  };
  if (source) scope.source = source;
  if (accountPattern) scope.recipientGameAccount = accountPattern;
  if (customerUserId) scope.$or = [
    { customerUserId },
    { customerUserId: null, selectedCustomerUserId: { $eq: customerUserId, $type: 'string' } },
  ];
  if (dispatcherUserId) scope.dispatcherUserId = dispatcherUserId;

  if (customerPattern) {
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
  if (dispatcherPattern) filters.push(
    { $lookup: { from: 'users', localField: 'dispatcherUserId', foreignField: '_id', as: 'supervisionDispatcher',
      pipeline: [{ $match: { nickname: dispatcherPattern } }, { $project: { _id: 1 } }] } },
    { $match: { 'supervisionDispatcher.0': { $exists: true } } },
    { $unset: 'supervisionDispatcher' },
  );

  const matches = (row: DashboardOrderRow) =>
    (!orderId || row.orderId.startsWith(orderId)) && (!source || row.source === source) && (!status || row.status === status) &&
    (!customerUserId || row.customerUserId === customerUserId) && (!dispatcherUserId || row.dispatcherUserId === dispatcherUserId) &&
    matchesSubstring(accountPattern, row.recipientGameAccount) && matchesSubstring(customerPattern, row.customerName) &&
    matchesSubstring(dispatcherPattern, row.dispatcherNickname);
  const hasIdentityFilters = !!(orderId || accountPattern || customerUserId || customerPattern || dispatcherUserId || dispatcherPattern);
  return { scope, filters, matches, hasIdentityFilters };
}

function matchesSubstring(pattern: RegExp | undefined, value: string | null) {
  return !pattern || (typeof value === 'string' && pattern.test(value));
}
