import { test } from 'node:test'
import assert from 'node:assert/strict'
import { obligationAccuracy } from './admin-obligations-accuracy.mjs'

test('the score counts date and amount separately and lists misses without document text', () => {
  const r = obligationAccuracy([
    { id: 'ok', due: '2027-01-02', amount: null, text: 'Renewal date: 2 January 2027' },
    { id: 'bad', due: '2027-01-02', amount: 5, text: 'nothing here' },
  ])
  assert.deepEqual(r, { documents: 2, date: 50, amount: 50, target: 95, misses: [{ id: 'bad', date: false, amount: false }] })
})

test('the synthetic set meets the 95% target for date and amount', () => {
  const r = obligationAccuracy()
  assert.ok(r.documents >= 24)
  assert.ok(r.date >= 95 && r.amount >= 95, JSON.stringify(r))
})
