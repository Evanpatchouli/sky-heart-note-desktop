'use strict';

const assert = require('node:assert/strict');
const { GIFT_SETTLEMENT_CALCULATION_VERSION } = require('../../dist/src/modules/club/club-gift-settlement');

// Compare every financial and fulfillment field using the wire shape that was frozen.
// Version 6 predates stable child identifiers and quote windows on the monthly sample.
function monthCalculationAtVersion(calculation, version) {
  const value = JSON.parse(JSON.stringify(calculation));
  if (version === GIFT_SETTLEMENT_CALCULATION_VERSION) return value;
  assert.equal(version, 6, '不支持的月度样本冻结版本');
  const quotes = [...(value.pricing?.giftSegments ?? []), ...(value.receipt?.quote.giftSegments ?? []),
    ...value.segments.map(segment => segment.quote)];
  for (const quote of quotes) {
    delete quote.suborderId;
    delete quote.startDate;
    delete quote.endDate;
  }
  for (const row of [...value.shares, ...value.segments, ...value.members.flatMap(member => member.segments),
    ...value.reports.flatMap(report => report.lines)]) delete row.suborderId;
  return value;
}

module.exports = { monthCalculationAtVersion };
