import assert from 'node:assert/strict'
import test from 'node:test'
import { parcelFact, parcelCourier } from '../src/mapFacts.ts'

const parcel = { origin: 'P1', fare: 10, capacity_units: 5, deadline_s: 340 }
const translate = (text, params) => text?.replace(/{{(\w+)}}/g, (_, key) => params[key])
const frame = {
  batch: 41,
  before: { parcels: { order: { status: 'waiting' } } },
  after: { parcels: { order: { status: 'cross_assigned', vehicle_id: 'P2-1', serving_platform: 'P2' } } },
  decisions: { order: 'RELEASE' },
  details: {
    order: {
      awards: [{ winner: 'P2', winner_bid: 8 }],
      intent_candidates: [{ platform: 'P2', vehicle_ids: ['P2-1', 'P2-2'] }],
      item_utility: 2,
    },
  },
}
const fact = (state, stage, sale) => parcelFact(state, stage, 'order', parcel, translate, sale)

test('decisions, bids, confirmed courier and credits appear in order', () => {
  assert.equal(fact(frame, 0).text, 'waiting')
  assert.equal(fact(frame, 1).text, 'Fare 10.00 · 5 units · 00:05:40')
  assert.equal(fact(frame, 2).text, 'RELEASE')
  assert.equal(fact(frame, 3).text, 'Winner P2 · 8.0000')
  assert.equal(fact(frame, 3).courier, undefined)
  assert.equal(parcelCourier(frame, 3, 'order'), undefined)
  assert.equal(parcelCourier(frame, 4, 'order'), 'P2-1')
  const sale = fact(frame, 4, { vehicle_id: 'P2-1', serving_platform_id: 'P2', cross_serving_utility_amount: 5 })
  assert.equal(sale.link, 'Cross-platform match')
  assert.equal(sale.text, 'Assigned · OP P1 2.0000 / P2 5.0000')
})

test('a rejected proposal never draws a confirmed assignment', () => {
  const proposal = { local_matches: [{ vehicle_id: 'C' }] }
  const local = { ...frame, after: frame.before, decisions: { order: 'LOCAL' }, details: { order: proposal } }
  assert.equal(fact(local, 2).link, 'Local proposal')
  proposal.evidence = [{ kind: 'local_validation', vehicle_id: 'C', rejected: true }]
  assert.equal(fact(local, 2).text, 'Proposal rejected')
  assert.equal(fact(local, 2).link, undefined)
  assert.equal(fact(local, 4).link, undefined)
})

test('a later receipt refers back to the original sale without posting its utility again', () => {
  const receipt = { assignment_frame: 41, utility: 2 }
  const later = { ...frame, batch: 57, before: frame.after, details: { order: { origin_receipt: receipt } } }
  assert.equal(fact(later, 4).text, 'Pickup · B41 sale · ΔOP 0')
  assert.equal(fact(later, 4).link, undefined)
})
