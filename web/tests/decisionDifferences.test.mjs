import assert from 'node:assert/strict'
import test from 'node:test'
import { comparisonUrl, idsAt, traceGroups } from '../src/decisionDifferences.ts'

test('pool differences keep the original action rule and dimension order', () => {
  const point = { divergences: ['p'], differences: { assignment: ['a', 'b'] } }
  assert.deepEqual(idsAt(point, 'pool'), ['p'])
  assert.deepEqual(idsAt(point, 'assignment'), ['a', 'b'])
  assert.deepEqual(idsAt(point, 'bid'), [])
})

test('focus queries keep pins and archived view while reading the full physical clock', () => {
  const url = '/api/runs/run/trajectory/batch?decision_time_s=120&view=v&pins=p'
  assert.equal(comparisonUrl(url, '', 'first,second'),
    '/api/runs/run/trajectory?view=v&pins=p&pair=first%2Csecond&differences=true')
  assert.equal(comparisonUrl(url, '/courier', '', 'P1-Courier0001'),
    '/api/runs/run/trajectory/courier?view=v&pins=p&vehicle_id=P1-Courier0001')
})

test('only adjacent, documented and identical retries fold together', () => {
  const retry = {
    before: { status: 'cross_pool' }, after: { status: 'cross_pool' }, events: ['auction_attempts'],
    dimensions: { bid: [], feasibility: { checks: [] } }, in_scope: true,
  }
  const rows = [1, 2, 4, 5, 6, 7, 8, 9].map(batch => ({ batch, ...retry }))
  rows[3].dimensions = { bid: [{ platform: 'P2', amount: 13 }] }
  rows[4].dimensions = rows[5].dimensions = undefined
  rows[7].after = { status: 'cross_assigned' }
  rows[7].events = ['awards', 'assignment']
  assert.deepEqual(traceGroups(rows).map(g => g.map(e => e.batch)), [[1, 2], [4], [5], [6], [7], [8], [9]])
})
