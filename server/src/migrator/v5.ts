import mongoose from 'mongoose';

export async function v5() {
  await mongoose.connection.collection('club_orders').updateMany({
    dispatchStatus: 'published',
    'dispatchPricing.priceUnit': 'gift_times',
    'giftDispatch.manualSelection': { $ne: true },
    giftCandidateSelection: { $ne: true },
  }, { $set: { giftCandidateSelection: true } });
}
