import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { PaymentResult, PayoutVerdict } from '../src/index.ts'
import { generate } from './generate-vectors.ts'
import { mainnetPayments, mainnetPayouts } from './mainnet.ts'
import { load, replay, serialize } from './vectors.ts'

test('the simulated vectors are up to date (npm run vectors)', async () => {
  assert.ok(serialize(await generate()) === readFileSync(new URL('../vectors/simulated.json', import.meta.url), 'utf8'))
})

const mainnet = load('mainnet')
for (const vector of mainnet.vectors) {
  test(`mainnet: ${vector.name}`, async () => {
    const result = await replay(mainnet, vector)
    assert.deepEqual(JSON.parse(JSON.stringify(result)), vector.expect)
    const payment = mainnetPayments.find(({ name }) => name === vector.name)
    if (payment) {
      assert.equal((result as PaymentResult).reason, payment.reason)
      assert.equal((result as PaymentResult).transfers.length, payment.count)
    } else {
      const payout = mainnetPayouts.find(({ name }) => name === vector.name)
      assert.equal((result as PayoutVerdict).verdict, payout?.verdict)
    }
  })
}
