import assert from 'node:assert/strict'
import { createServer, type RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { payoutVerdict, verifyPayment, type PayoutInput, type PaymentInput } from '../src/index.ts'
import { formatAddress, parseAddress } from '../src/codec.ts'
import { paymentFetch, payments, TOKEN } from './payments.ts'
import { A, B, fetchFor, stories, START, T0 } from './scenarios.ts'
import { answer, BOB, buildTx, Chain, type SimNode } from './sim.ts'

for (const [verdict, story] of stories) {
  test(`payout: ${story.name}`, async () => {
    const result = await payoutVerdict({ nodes: [A, B], ...story.args, fetch: fetchFor(story) } as PayoutInput)
    assert.equal(result.verdict, verdict)
    assert.equal(result.safeToRebuild, verdict === 'expired_never_included')
  })
}

for (const { name, reason, nodes, args, received, count } of payments) {
  test(`payment: ${name}`, async () => {
    const result = await verifyPayment({ ...args, fetch: paymentFetch(nodes) })
    assert.equal(result.reason, reason)
    assert.equal(result.ok, reason === 'ok')
    if (received !== undefined) assert.equal(result.received, received)
    if (count !== undefined) assert.equal(result.transfers.length, count)
  })
}

test('node_unavailable tells which node failed and why, any other reason has no error', async () => {
  const error = async (name: string) => {
    const entry = payments.find((payment) => payment.name === name)
    assert.ok(entry)
    return (await verifyPayment({ ...entry.args, fetch: paymentFetch(entry.nodes) })).error
  }
  assert.equal(await error('one node answers 429'), 'http://node-1: HTTP 429')
  assert.equal(await error('one node says not found, the other is down'), 'http://node-1: no answer: down')
  assert.equal(await error('unsolidified lookup returns another transaction'), 'http://node-0: the answer is about another transaction')
  assert.equal(await error('nodes report different amounts'), 'the nodes disagree')
  assert.equal(await error('one node is behind'), undefined)
})

test('a transaction with 80,000 repeated fields does not block the process', async () => {
  const large = buildTx({ expiration: 1_798_000_060_000, amount: 100, tail: '1864'.repeat(80_000) })
  const ordinary = payments.find(({ name }) => name === 'TRX')
  assert.ok(ordinary)
  const nodes = Object.fromEntries(
    Object.entries(ordinary.nodes).map(([url, node]) => [url, { ...node, tx: large, info: { ...node.info, id: large.txID } }]),
  )
  const start = performance.now()
  const result = await verifyPayment({ ...ordinary.args, txid: large.txID, fetch: paymentFetch(nodes) })
  assert.equal(result.reason, 'ok')
  assert.ok(performance.now() - start < 3000)
})

test('transfers tell index, sender, receiver and amount', async () => {
  const both = payments.find(({ name }) => name === 'two transfers are summed and listed')
  const trx = payments.find(({ name }) => name === 'TRX')
  assert.ok(both && trx)
  const to = formatAddress(BOB.slice(2))
  assert.deepEqual(await verifyPayment({ ...both.args, fetch: paymentFetch(both.nodes) }), {
    ok: true,
    reason: 'ok',
    received: '100',
    transfers: [
      { logIndex: 0, from: formatAddress('a'.repeat(40)), to, amount: '40' },
      { logIndex: 1, from: formatAddress('e'.repeat(40)), to, amount: '60' },
    ],
  })
  const { transfers } = await verifyPayment({ ...trx.args, fetch: paymentFetch(trx.nodes) })
  assert.deepEqual(transfers, [{ logIndex: null, from: formatAddress('a'.repeat(40)), to, amount: '100' }])
})

test('evidence tells what each node showed and scanned', async () => {
  const story = stories.find(([, { name }]) => name === '429 in the middle of a scan')?.[1]
  assert.ok(story)
  const { evidence, txid } = await payoutVerdict({ nodes: [`${A}//`, B], ...story.args, fetch: fetchFor(story) } as PayoutInput)
  const solidTime = T0 + 40 * 3000
  assert.deepEqual(evidence, [
    { node: A, solidBlock: START + 40, solidTime, scannedFrom: START, scannedTo: START + 21 },
    { node: B, solidBlock: START + 40, solidTime, scannedFrom: START, scannedTo: START + 8, error: 'HTTP 429' },
  ])
  assert.equal(txid, (story.args.signedTx as { txID: string }).txID)
})

/** Pinned to bugs that would only show in the text of the reason. */
test('reasons', async () => {
  const reasons = new Map<string, string>()
  for (const [, story] of stories) {
    reasons.set(story.name, (await payoutVerdict({ nodes: [A, B], ...story.args, fetch: fetchFor(story) } as PayoutInput)).reason)
  }
  assert.equal(
    reasons.get('failed with OUT_OF_ENERGY'),
    `failed with OUT_OF_ENERGY in solidified block ${START + 3}; this is final, a new payment is your own decision`,
  )
  assert.match(reasons.get('nodes on different chains') ?? '', /disagree about the end block/)
  assert.match(reasons.get('one node is exactly at the block that holds it, without it') ?? '', /nodes disagree/)
  assert.match(reasons.get('txid form, blocks hold it, lookups are behind') ?? '', /is in a solidified block/)
  assert.match(reasons.get('txID in the JSON was changed') ?? '', /unclear what was broadcast/)
})

const reader = (blocks: (chain: Chain) => void, tx: ReturnType<typeof buildTx>, change: (path: string, body: Record<string, unknown>, text: string) => string) => {
  const chain = new Chain()
  blocks(chain)
  const node: SimNode = { chain, solid: chain.blocks.at(-1)?.number ?? 0 }
  return payoutVerdict({
    nodes: [A],
    txid: tx.txID,
    expiration: tx.raw_data.expiration,
    fromBlock: START,
    fetch: async (url, init) => {
      const { pathname } = new URL(url)
      const body = JSON.parse(init.body as string)
      const [status, text] = answer(node, pathname, body)
      return new Response(change(pathname, body, text), { status })
    },
  })
}
const steps = (chain: Chain) => {
  for (let index = 0; index < 9; index++) chain.add(START + index, T0 + index * 3000, [buildTx({ expiration: T0, amount: index + 1 })])
}

for (const [name, change, error] of [
  ['a block that does not follow the last one', (json: any) => ({ ...json, block_header: { ...json.block_header, raw_data: { ...json.block_header.raw_data, parentHash: 'ab'.repeat(32) } } }), /^block 70003 does not follow block 70002$/],
  ['another block than asked for', (json: any) => ({ ...json, blockID: '01'.repeat(8) + json.blockID.slice(16) }), /unreadable block/],
  ['a block with a cut blockID', (json: any) => ({ ...json, blockID: json.blockID.slice(2) }), /block missing/],
  ['a block with time as text', (json: any) => ({ ...json, block_header: { raw_data: { ...json.block_header.raw_data, timestamp: '1' } } }), /unreadable block/],
  ['a block with number as text', (json: any) => ({ ...json, block_header: { raw_data: { ...json.block_header.raw_data, number: '1' } } }), /unreadable block/],
  ['a block without parentHash', (json: any) => ({ ...json, block_header: { raw_data: { ...json.block_header.raw_data, parentHash: undefined } } }), /unreadable block/],
  ['transactions that are not a list', (json: any) => ({ ...json, transactions: {} }), /unreadable answer/],
  ['a transaction without raw_data_hex', (json: any) => ({ ...json, transactions: [{ txID: 'ab'.repeat(32) }] }), /without raw_data_hex/],
  ['a transaction with a changed txID', (json: any) => ({ ...json, transactions: [{ ...json.transactions[0], txID: 'ab'.repeat(32) }] }), /does not match/],
  ['a block without a header', (json: any) => ({ blockID: json.blockID }), /block missing/],
  ['a list in place of a block', () => [], /unreadable answer/],
] as [string, (json: any) => unknown, RegExp][]) {
  test(`scan stops at ${name}`, async () => {
    const tx = buildTx({ expiration: T0 + 15_000 })
    const result = await reader(steps, tx, (path, body, text) =>
      path.endsWith('getblockbynum') && body.num === START + 3 ? JSON.stringify(change(JSON.parse(text))) : text,
    )
    assert.equal(result.verdict, 'unknown')
    assert.match(result.evidence[0]?.error ?? '', error)
  })
}

test('scan refuses a valid block with the wrong number', async () => {
  const chain = new Chain()
  steps(chain)
  const other = answer({ chain, solid: START + 8 }, '/walletsolidity/getblockbynum', { num: START + 4 })[1]
  const result = await reader(steps, buildTx({ expiration: T0 + 15_000 }), (path, body, text) =>
    path.endsWith('getblockbynum') && body.num === START + 3 ? other : text,
  )
  assert.match(result.evidence[0]?.error ?? '', /wrong block for 70003/)
})

test('an empty block is accepted only with the empty transaction root', async () => {
  const result = await reader((chain) => {
    for (let index = 0; index < 9; index++) chain.add(START + index, T0 + index * 3000)
  }, buildTx({ expiration: T0 + 15_000 }), (_path, _body, text) => text)
  assert.equal(result.verdict, 'expired_never_included')
})

test('reference block: older cycles are searched, a wrong number is refused', async () => {
  const cycle = 65_536
  const run = async (blockCycles: number, extra: object = {}, change = (header: any) => header) => {
    const reference = { number: START, blockID: START.toString(16).padStart(16, '0') + '5'.repeat(48) }
    const tx = buildTx({ expiration: T0, ref: reference })
    const top = START + blockCycles * cycle + 7
    const asked: number[] = []
    const result = await payoutVerdict({
      nodes: [A],
      signedTx: tx,
      ...extra,
      fetch: async (url, init) => {
        const body = JSON.parse(init.body as string)
        if (/bynum/.test(url)) return new Response('{}')
        if (/byid/.test(url)) return new Response('{}')
        const number = Number(body.id_or_num ?? top)
        if (body.id_or_num) asked.push(number)
        const blockID = number.toString(16).padStart(16, '0') + (number === START ? '5' : '6').repeat(48)
        return new Response(JSON.stringify(change({ blockID, block_header: { raw_data: { number, timestamp: T0 + 9, parentHash: 'a'.repeat(64) } } })))
      },
    })
    return { asked: asked.map((number) => (number - START) / cycle), error: result.evidence[0]?.error }
  }
  assert.deepEqual(await run(0), { asked: [0], error: 'block missing' })
  assert.deepEqual(await run(3), { asked: [3, 2, 1, 0], error: 'block missing' })
  assert.deepEqual(await run(4), { asked: [4, 3, 2, 1], error: 'the reference block of the transaction was not found on this chain' })
  assert.deepEqual(await run(9, { fromBlock: START + 5 }), { asked: [1, 0], error: 'block missing' })
  const moved = await run(0, {}, (header) => (header.block_header.raw_data.number === START ? { ...header, blockID: (START + 1).toString(16).padStart(16, '0') + '5'.repeat(48), block_header: { raw_data: { ...header.block_header.raw_data, number: START + 1 } } } : header))
  assert.equal(moved.error, 'wrong block for 70000')
})

const tx = buildTx({ expiration: T0 })
const payout = (change: object) => () => payoutVerdict({ nodes: [A], signedTx: tx, fetch: async () => assert.fail('no request expected'), ...change } as PayoutInput)
const payment = (change: object) => () => verifyPayment({ nodes: [A], txid: tx.txID, token: TOKEN, to: BOB, amount: '1', fetch: async () => assert.fail('no request expected'), ...change } as PaymentInput)
const form = { signedTx: undefined, txid: tx.txID, expiration: T0, fromBlock: 5 }

for (const [name, run, message] of [
  ['no nodes', payout({ nodes: [] }), /list of http/],
  ['nodes as text', payout({ nodes: A }), /list of http/],
  ['node without http', payout({ nodes: ['api.trongrid.io'] }), /list of http/],
  ['one of two nodes without http', payout({ nodes: [A, 'api.trongrid.io'] }), /list of http/],
  ['http inside a node', payout({ nodes: ['x-http://a'] }), /list of http/],
  ['the same node twice', payout({ nodes: [A, `${A}/`] }), /twice/],
  ['maxBlocks 0', payout({ maxBlocks: 0 }), /maxBlocks/],
  ['maxBlocks 1.5', payout({ maxBlocks: 1.5 }), /maxBlocks/],
  ['fromBlock 0', payout({ fromBlock: 0 }), /fromBlock/],
  ['fromBlock as text', payout({ fromBlock: '5' }), /fromBlock/],
  ['signedTx with txid', payout({ txid: tx.txID }), /not both/],
  ['signedTx with expiration', payout({ expiration: T0 }), /not both/],
  ['signedTx as text', payout({ signedTx: 'ab' }), /raw_data_hex/],
  ['signedTx without raw_data_hex', payout({ signedTx: { txID: tx.txID } }), /raw_data_hex/],
  ['raw_data_hex cut off', payout({ signedTx: { raw_data_hex: tx.raw_data_hex.slice(0, -2) } }), /not a TRON transaction/],
  ['raw_data_hex cut in a field', payout({ signedTx: { raw_data_hex: tx.raw_data_hex.slice(0, 60) } }), /not a TRON transaction/],
  ['raw_data_hex with an unknown wire type', payout({ signedTx: { raw_data_hex: `0d01${'00'.repeat(5)}` } }), /not a TRON transaction/],
  ['raw_data_hex with a 32-bit field at the end', payout({ signedTx: { raw_data_hex: `${tx.raw_data_hex}7d0400000000` } }), /not a TRON transaction/],
  ['raw_data_hex with a field longer than the data', payout({ signedTx: { raw_data_hex: `${tx.raw_data_hex}7a05aa` } }), /not a TRON transaction/],
  ['raw_data_hex with field number 0', payout({ signedTx: { raw_data_hex: `${tx.raw_data_hex}0001` } }), /not a TRON transaction/],
  ['raw_data_hex with an endless number', payout({ signedTx: { raw_data_hex: `40${'ff'.repeat(12)}` } }), /not a TRON transaction/],
  ['raw_data_hex with a number of 11 bytes', payout({ signedTx: { raw_data_hex: `40${'ff'.repeat(10)}01` } }), /not a TRON transaction/],
  ['raw_data_hex with half a byte', payout({ signedTx: { raw_data_hex: `${tx.raw_data_hex}0` } }), /needs raw_data_hex/],
  ['raw_data_hex with text before it', payout({ signedTx: { raw_data_hex: `zz${tx.raw_data_hex}` } }), /needs raw_data_hex/],
  ['raw_data_hex with text behind it', payout({ signedTx: { raw_data_hex: `${tx.raw_data_hex}zz` } }), /needs raw_data_hex/],
  ['raw_data_hex with two contracts', payout({ signedTx: { raw_data_hex: '5a005a00' } }), /one contract/],
  ['raw_data_hex with an empty contract only', payout({ signedTx: { raw_data_hex: '5a00' } }), /no expiration/],
  ['raw_data_hex with bytes as expiration', payout({ signedTx: { raw_data_hex: '42025a005a00' } }), /no expiration/],
  ['raw_data_hex without a contract', payout({ signedTx: { raw_data_hex: '4001' } }), /one contract/],
  ['raw_data_hex without expiration', payout({ signedTx: { raw_data_hex: buildTx({ expiration: 0 }).raw_data_hex } }), /no expiration/],
  ['txid form without fromBlock', payout({ ...form, fromBlock: undefined }), /fromBlock is required/],
  ['txid form without expiration', payout({ ...form, expiration: undefined }), /expiration/],
  ['short txid', payout({ ...form, txid: 'abcd' }), /txid/],
  ['no txid', payout({ ...form, txid: undefined }), /txid/],
  ['txid that is not hex', payout({ ...form, txid: 'zz'.repeat(32) }), /txid/],
  ['txid with 0x inside', payout({ ...form, txid: `${tx.txID.slice(0, 32)}0x${tx.txID.slice(32)}` }), /txid/],
  ['amount as a number', payment({ amount: 1_000_000 }), /amount/],
  ['amount 0', payment({ amount: 0n }), /amount/],
  ['negative amount', payment({ amount: -1n }), /amount/],
  ['amount with a dot', payment({ amount: '1.5' }), /amount/],
  ['empty amount', payment({ amount: '' }), /amount/],
  ['token by name', payment({ token: 'USDT' }), /token is not/],
  ['receiver with a typo', payment({ to: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6u' }), /to is not/],
  ['sender null', payment({ from: null }), /from is not/],
  ['address of another chain with a good checksum', payment({ to: 'TZJozAg1ruapycCicgz31GxvYJ1G1qELV7' }), /to is not/],
  ['41 receiver with text before it', payment({ to: `x${BOB}` }), /to is not/],
  ['0x receiver with text before it', payment({ to: `x0x${BOB.slice(2)}` }), /to is not/],
  ['0x receiver with trailing text', payment({ to: `0x${BOB.slice(2)}00` }), /to is not/],
  ['T receiver with trailing text', payment({ to: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6tt' }), /to is not/],
  ['T receiver with text before it', payment({ to: 'xTR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t' }), /to is not/],
  ['receiver with trailing text', payment({ to: `${BOB}00` }), /to is not/],
] as [string, () => Promise<unknown>, RegExp][]) {
  test(`refused: ${name}`, () => assert.rejects(run, (error: Error) => error instanceof TypeError && message.test(error.message)))
}

test('addresses', () => {
  const usdt = 'a614f803b6fd780986a42c78ec9c7f77e6ded13c'
  assert.equal(parseAddress('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', 'to'), usdt)
  assert.equal(parseAddress(`41${usdt.toUpperCase()}`, 'to'), usdt)
  assert.equal(parseAddress(`0x${usdt}`, 'to'), usdt)
  assert.equal(formatAddress(usdt), 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t')
})

for (const [text, error] of [
  ['null', 'unreadable answer'],
  ['"text"', 'unreadable answer'],
  ['{"Error":"class java.lang.NullPointerException"}', 'the node returned an error'],
  ['{"success":false,"error":"limit"}', 'the node returned an error'],
  [JSON.stringify({ ...buildTx({ expiration: 5 }), id: 'x' }), 'the answer is about another transaction'],
] as const) {
  test(`every answer is ${text.slice(0, 40)}`, async () => {
    const { verdict, evidence } = await payoutVerdict({ nodes: [A], signedTx: tx, fetch: async () => new Response(text) })
    assert.equal(verdict, 'unknown')
    assert.equal(evidence[0]?.error, error)
  })
}

test('a bug in the caller fetch result is not hidden as a node error', async () => {
  const fetch = async () => ({ status: 200, text: async () => '{}' }) as Response
  assert.equal((await payoutVerdict({ nodes: [A], signedTx: tx, fetch })).verdict, 'unknown')
})

test('over real HTTP: default fetch, 429 and a closed port', async () => {
  const chain = new Chain()
  const reference = chain.add(START, T0)
  steps({ add: (number: number, time: number, txs: never) => (number === START ? reference : chain.add(number, time, txs)) } as unknown as Chain)
  const signedTx = buildTx({ expiration: T0 + 15_000, ref: reference })
  let busy = false
  const listener: RequestListener = async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    const [status, text] = busy ? [429, 'busy'] : answer({ chain, solid: START + 8 }, request.url ?? '', JSON.parse(body))
    assert.equal(request.headers['content-type'], 'application/json')
    // Without this, the last call can reuse a connection that the closing server ends, instead of finding a closed port.
    response.writeHead(status, { connection: 'close' }).end(text)
  }
  const server = createServer(listener).listen(0)
  await new Promise((resolve) => server.once('listening', resolve))
  const node = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  assert.equal((await payoutVerdict({ nodes: [node], signedTx })).verdict, 'expired_never_included')
  busy = true
  const refused = await payoutVerdict({ nodes: [node], signedTx })
  assert.equal(refused.evidence[0]?.error, 'HTTP 429')
  await new Promise((resolve) => server.close(resolve))
  const closed = await payoutVerdict({ nodes: [node], signedTx })
  assert.equal(closed.verdict, 'unknown')
  assert.match(closed.evidence[0]?.error ?? '', /^no answer: .*ECONN/)
})
