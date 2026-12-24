import assert from 'node:assert/strict'
import { test } from 'node:test'
import { payoutVerdict, verifyPayment } from '../src/index.ts'
import { pacedFetch, PUBLICNODE, TRONGRID } from './live-nodes.ts'
import { mainnetPayments } from './mainnet.ts'
import { buildTx } from './sim.ts'

/** Read-only, off by default: npm run test:live */
const options = { skip: !process.env.LIVE, timeout: 300_000 }
const nodes = [PUBLICNODE, TRONGRID]
const fetch = pacedFetch()

const solidHeader = async (number?: number) => {
  const body = JSON.stringify({ detail: false, ...(number ? { id_or_num: String(number) } : {}) })
  const response = await fetch(`${PUBLICNODE}/walletsolidity/getblock`, { method: 'POST', body })
  const { blockID, block_header: header } = (await response.json()) as { blockID: string; block_header: { raw_data: { number: number; timestamp: number } } }
  return { blockID, ...header.raw_data }
}

test('live: a transaction that was never broadcast is expired_never_included', options, async () => {
  const reference = await solidHeader((await solidHeader()).number - 40)
  // Made here from a real reference block, unsigned and never sent.
  const signedTx = buildTx({ expiration: reference.timestamp + 15_000, ref: reference })
  const result = await payoutVerdict({ nodes, signedTx, fetch })
  assert.equal(result.verdict, 'expired_never_included', JSON.stringify(result))
  assert.equal(result.evidence.length, 2)
  assert.ok(result.evidence.every(({ scannedFrom, scannedTo = 0 }) => scannedFrom === reference.number && scannedTo > reference.number))
})

test('live: a transaction that can still be included is pending', options, async () => {
  const head = await solidHeader()
  const result = await payoutVerdict({ nodes, signedTx: buildTx({ expiration: Date.now() + 600_000, ref: head }), fetch })
  assert.equal(result.verdict, 'pending', JSON.stringify(result))
  assert.equal(result.safeToRebuild, false)
})

for (const { name, reason, args } of mainnetPayments.filter(({ name }) => ['USDT success', 'USDT OUT_OF_ENERGY', 'plain TRX transfer'].includes(name))) {
  test(`live: ${name}`, options, async () => {
    assert.equal((await verifyPayment({ nodes, ...args, fetch })).reason, reason)
  })
}
