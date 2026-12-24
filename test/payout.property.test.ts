import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as fc from 'fast-check'
import { payoutVerdict } from '../src/index.ts'
import { play, scenario } from './payout.model.ts'
import { simFetch } from './sim.ts'

const RUNS = Number(process.env.PROPERTY_RUNS ?? 3000)

test('RELEASE GATE: safeToRebuild is never true if the transaction is or can still be in the chain', async () => {
  let safe = 0
  await fc.assert(
    fc.asyncProperty(scenario, async (input) => {
      const { args, nodes, included, endKnown } = play(input)
      const result = await payoutVerdict({ ...args, fetch: simFetch(nodes) })
      if (result.safeToRebuild) {
        safe++
        assert.equal(included, false)
        assert.equal(endKnown, true)
      }
      assert.equal(result.safeToRebuild, result.verdict === 'expired_never_included')
      if (result.verdict.startsWith('confirmed')) assert.equal(included, true)
    }),
    { numRuns: RUNS },
  )
  assert.ok(safe > RUNS / 100, `the property was hardly tested: ${safe} safe answers`)
})

test('healthy nodes always give the exact answer', async () => {
  await fc.assert(
    fc.asyncProperty(scenario, async (input) => {
      const { args, nodes, included, endKnown, contractRet } = play(input, true)
      const { verdict } = await payoutVerdict({ ...args, fetch: simFetch(nodes) })
      const final = contractRet === 'SUCCESS' ? 'confirmed_success' : 'confirmed_failed'
      assert.equal(verdict, included ? final : endKnown ? 'expired_never_included' : 'pending')
    }),
    { numRuns: RUNS },
  )
})
