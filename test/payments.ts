import { createHash } from 'node:crypto'
import type { Fetch, PaymentInput, PaymentReason } from '../src/index.ts'
import { ALICE, BOB, buildTx } from './sim.ts'

export const TOKEN = '41'.padEnd(42, 'c')
const FAKE = '41'.padEnd(42, 'd')
const CAROL = '41'.padEnd(42, 'e')
const TRANSFER = 'ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const APPROVAL = '8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925'
const word = (hex: string): string => hex.padStart(64, '0')

export const log = (from: string, to: string, amount: bigint, token = TOKEN, signature = TRANSFER) => ({
  address: token.slice(2),
  topics: [signature, word(from.slice(2)), word(to.slice(2))],
  data: word(amount.toString(16)),
})

const call = (contractRet = 'SUCCESS') => buildTx({ expiration: 1_798_000_060_000, type: 31, contractRet })
const plain = (amount: bigint, contractRet = 'SUCCESS') => buildTx({ expiration: 1_798_000_060_000, amount, contractRet })

type Json = Record<string, unknown>
type NodeState = { tx?: Json; info?: Json; unsolidified?: Json; head?: number; status?: number; down?: string }
export type PaymentCase = { name: string; reason: PaymentReason; nodes: Record<string, NodeState>; args: Omit<PaymentInput, 'fetch'>; received?: string; count?: number }

const BLOCK = 500
const state = (tx: ReturnType<typeof buildTx>, info: Json = {}): NodeState => {
  const code = tx.ret[0]?.contractRet
  const failed = code === 'SUCCESS' ? {} : { result: 'FAILED' }
  return { tx, info: { id: tx.txID, blockNumber: BLOCK, receipt: { result: code }, ...failed, ...info }, head: 510 }
}
const usdt = (...logs: Json[]): NodeState => state(call(), { log: logs })

function one(reason: PaymentReason, name: string, node: NodeState, args: Partial<PaymentInput> = {}, expected: { received?: string; count?: number } = {}): PaymentCase {
  return many(reason, name, [node, node], args, expected)
}
function many(reason: PaymentReason, name: string, states: NodeState[], args: Partial<PaymentInput> = {}, expected: { received?: string; count?: number } = {}): PaymentCase {
  const nodes = Object.fromEntries(states.map((entry, index) => [`http://node-${index}`, entry]))
  const txid = (states.find((entry) => entry.tx)?.tx?.txID as string | undefined) ?? 'ab'.repeat(32)
  return { name, reason, nodes, args: { nodes: Object.keys(nodes), txid, token: TOKEN, to: BOB, amount: '100', ...args }, ...expected }
}

const BIG = 2n ** 53n + 1n
const paid = usdt(log(ALICE, BOB, 100n))
/** SHA-256 of the bytes 40 01 */
const NOT_A_TX_ID = createHash('sha256').update(Buffer.from('4001', 'hex')).digest('hex')
const NFT = { ...log(ALICE, BOB, 0n), topics: [...log(ALICE, BOB, 0n).topics, word('64')], data: '' }

export const payments: PaymentCase[] = [
  one('ok', 'one transfer', paid, {}, { received: '100', count: 1 }),
  one('ok', 'sender given', paid, { from: ALICE }),
  one('ok', 'addresses as 0x and T', paid, { token: `0x${TOKEN.slice(2)}`, to: `0x${'B'.repeat(40)}` }),
  one('ok', 'amount above 2^53', usdt(log(ALICE, BOB, BIG)), { amount: BIG.toString() }, { received: BIG.toString() }),
  one('too_much', 'one unit above 2^53 is not lost', usdt(log(ALICE, BOB, BIG)), { amount: (BIG - 1n).toString() }),
  one('ok', 'two transfers are summed and listed', usdt(log(ALICE, BOB, 40n), log(CAROL, BOB, 60n)), {}, { received: '100', count: 2 }),
  one('too_little', 'two senders, one of them asked for', usdt(log(ALICE, BOB, 40n), log(CAROL, BOB, 60n)), { from: ALICE }, { received: '40', count: 1 }),
  one('ok', 'transfer to another receiver is not counted', usdt(log(ALICE, CAROL, 7n), log(ALICE, BOB, 100n)), {}, { received: '100', count: 1 }),
  one('too_little', 'less than expected', usdt(log(ALICE, BOB, 99n)), {}, { received: '99', count: 1 }),
  one('too_much', 'more than expected', usdt(log(ALICE, BOB, 101n)), {}, { received: '101', count: 1 }),
  one('wrong_token', 'fake token', usdt(log(ALICE, BOB, 100n, FAKE)), {}, { received: '0', count: 0 }),
  one('wrong_token', 'fake token beside other events of the real one', usdt(log(ALICE, BOB, 100n, FAKE), log(ALICE, BOB, 100n, TOKEN, APPROVAL)), {}),
  one('wrong_token', 'call without logs', state(call())),
  one('wrong_token', 'NFT transfer has four topics', usdt(NFT)),
  one('wrong_token', 'transfer without data', usdt({ ...log(ALICE, BOB, 1n), data: undefined })),
  one('wrong_token', 'transfer with two topics', usdt({ ...log(ALICE, BOB, 1n), topics: log(ALICE, BOB, 1n).topics.slice(0, 2) })),
  one('wrong_token', 'log without topics', usdt({ address: TOKEN.slice(2) })),
  one('wrong_receiver', 'wrong receiver', usdt(log(ALICE, CAROL, 100n)), {}, { received: '0', count: 0 }),
  one('wrong_sender', 'wrong sender', paid, { from: CAROL }, { received: '0', count: 0 }),
  one('reverted', 'reverted', state(call('REVERT'))),
  one('reverted', 'out of energy, with a log that must not count', state(call('OUT_OF_ENERGY'), { log: [log(ALICE, BOB, 100n)] })),
  one('ok', 'TRX', state(plain(100n), { receipt: {} }), { token: 'TRX' }, { received: '100', count: 1 }),
  one('ok', 'TRX above 2^53', state(plain(BIG), { receipt: {} }), { token: 'TRX', amount: BIG.toString() }),
  // The tag 98 80 80 80 10 is field 3 plus 2^32. Protobuf 3.25.8 for Java, as in java-tron 4.8.3, reads it as field 3: the real amount is 1.
  one('node_unavailable', 'TRX with a second amount behind an overlong tag', state(buildTx({ expiration: 1_798_000_060_000, amount: 100, tail: '988080801001' }), { receipt: {} }), { token: 'TRX' }),
  one('node_unavailable', 'TRX transfer with field number 0', state(buildTx({ expiration: 1_798_000_060_000, amount: 100, tail: '0001' }), { receipt: {} }), { token: 'TRX' }),
  // A known field number with another wire type is an unknown field for protobuf. The real sender, receiver, amount and type stay.
  one('ok', 'TRX with the amount once more in another wire type', state(buildTx({ expiration: 1_798_000_060_000, amount: 100, tail: '1a00' }), { receipt: {} }), { token: 'TRX', from: ALICE }, { received: '100', count: 1 }),
  one('ok', 'TRX with the sender once more in another wire type', state(buildTx({ expiration: 1_798_000_060_000, amount: 100, tail: '0801' }), { receipt: {} }), { token: 'TRX', from: ALICE }, { received: '100', count: 1 }),
  one('ok', 'TRX with the receiver once more in another wire type', state(buildTx({ expiration: 1_798_000_060_000, amount: 100, tail: '1001' }), { receipt: {} }), { token: 'TRX', from: ALICE }, { received: '100', count: 1 }),
  one('ok', 'TRX with the contract type once more in another wire type', state(buildTx({ expiration: 1_798_000_060_000, amount: 100, contractTail: '0a00' }), { receipt: {} }), { token: 'TRX', from: ALICE }, { received: '100', count: 1 }),
  one('ok', 'TRX with the parameter once more in another wire type', state(buildTx({ expiration: 1_798_000_060_000, amount: 100, contractTail: '1001' }), { receipt: {} }), { token: 'TRX', from: ALICE }, { received: '100', count: 1 }),
  one('node_unavailable', 'TRX transfer without a readable sender', state(buildTx({ expiration: 1_798_000_060_000, amount: 100, tail: '0a00' }), { receipt: {} }), { token: 'TRX' }),
  one('node_unavailable', 'TRX transfer without a readable receiver', state(buildTx({ expiration: 1_798_000_060_000, amount: 100, tail: '1200' }), { receipt: {} }), { token: 'TRX' }),
  one('node_unavailable', 'TRX transfer with a receiver that is one byte too long', state(buildTx({ expiration: 1_798_000_060_000, amount: 100, to: `${BOB}00` }), { receipt: {} }), { token: 'TRX' }),
  one('ok', 'fields that are null count as missing', state(plain(100n), { receipt: { result: null }, result: null, log: null }), { token: 'TRX' }),
  one('wrong_receiver', 'TRX to somebody else', state(plain(100n), { receipt: {} }), { token: 'TRX', to: CAROL }),
  one('wrong_sender', 'TRX from somebody else', state(plain(100n), { receipt: {} }), { token: 'TRX', from: CAROL }),
  one('reverted', 'TRX transfer failed', state(plain(100n, 'FAILED'), { receipt: {} }), { token: 'TRX' }),
  one('wrong_token', 'TRX expected, token call found', paid, { token: 'TRX' }),
  one('wrong_token', 'token expected, TRX found', state(plain(100n), { receipt: {} })),
  one('wrong_token', 'transfer with too much data', usdt({ ...log(ALICE, BOB, 100n), data: `${log(ALICE, BOB, 100n).data}00` })),
  one('wrong_token', 'transfer with something before the data', usdt({ ...log(ALICE, BOB, 100n), data: `00${log(ALICE, BOB, 100n).data}` })),
  one('node_unavailable', 'TRX transfer with a failed receipt', state(plain(100n), { receipt: { result: 'REVERT' } }), { token: 'TRX' }),
  one('node_unavailable', 'result code with other text before it', state(call('x REVERT'))),
  one('node_unavailable', 'result code with other text behind it', state(call('REVERT x'))),
  one('node_unavailable', 'result code as a number', { ...paid, tx: { ...paid.tx, ret: [{ contractRet: 2 }] }, info: { ...paid.info, result: 'FAILED' } }),
  one('node_unavailable', 'contract call without a receipt result', state(call(), { receipt: {} })),
  one('node_unavailable', 'contract call without a receipt', state(call(), { receipt: undefined })),
  one('node_unavailable', 'success and FAILED together', state(call(), { result: 'FAILED' })),
  one('node_unavailable', 'failure code without FAILED', state(call('REVERT'), { result: undefined })),
  one('node_unavailable', 'receipt says something else', state(call(), { receipt: { result: 'REVERT' } })),
  one('node_unavailable', 'DEFAULT result', state(call('DEFAULT'))),
  one('node_unavailable', 'no result', { ...paid, tx: { ...paid.tx, ret: undefined } }),
  one('node_unavailable', 'strange result code', state(call('oops'))),
  one('node_unavailable', 'logs are not a list', state(call(), { log: {} })),
  one('node_unavailable', 'a log is not an object', state(call(), { log: ['x'] })),
  one('node_unavailable', 'a log without address', state(call(), { log: [{ topics: [] }] })),
  one('node_unavailable', 'a log with a number as data', state(call(), { log: [{ ...log(ALICE, BOB, 1n), data: 1 }] })),
  one('node_unavailable', 'a log with a number as topic', state(call(), { log: [{ ...log(ALICE, BOB, 1n), topics: [1] }] })),
  one('node_unavailable', 'info of another transaction', state(call(), { id: 'cd'.repeat(32) })),
  one('node_unavailable', 'info without a block', state(call(), { blockNumber: undefined })),
  one('node_unavailable', 'txID in the answer does not match raw_data_hex', { ...paid, tx: { ...paid.tx, raw_data_hex: plain(1n).raw_data_hex } }),
  one('node_unavailable', 'a full other transaction', { ...paid, tx: plain(1n) }, { txid: paid.tx?.txID as string }),
  one('node_unavailable', 'answer without raw_data_hex', { ...paid, tx: { txID: paid.tx?.txID } }),
  one('node_unavailable', 'raw_data_hex is not a transaction', { ...paid, tx: { txID: NOT_A_TX_ID, raw_data_hex: '4001' }, info: { ...paid.info, id: NOT_A_TX_ID } }),
  one('node_unavailable', 'info only', { ...paid, tx: {} }, { txid: paid.tx?.txID as string }),
  one('node_unavailable', 'transaction only', { ...paid, info: {} }),
  one('node_unavailable', 'error text in a 200 answer', { ...paid, tx: { Error: 'class java.lang.NullPointerException' } }, { txid: paid.tx?.txID as string }),
  one('node_unavailable', 'TronGrid error object', { ...paid, tx: { success: false, error: 'limit' } }, { txid: paid.tx?.txID as string }),
  one('not_final', 'block above the solidified head', { ...paid, head: BLOCK - 1 }),
  one('ok', 'block is the solidified head', { ...paid, head: BLOCK }),
  one('not_found', 'nobody knows it', { head: 510 }),
  one('not_final', 'seen, not solidified', { unsolidified: call(), head: 510 }, { txid: call().txID }),
  many('not_final', 'seen by one node, not solidified', [{ head: 510 }, { unsolidified: call(), head: 510 }], { txid: call().txID }),
  one('node_unavailable', 'unsolidified lookup returns another transaction', { unsolidified: plain(1n), head: 510 }, { txid: call().txID }),
  many('not_final', 'block is above the solidified head of one node', [paid, { ...paid, head: BLOCK - 1 }]),
  many('not_final', 'one node is behind', [paid, { head: 490 }]),
  many('not_final', 'one node is behind, the first', [{ head: 490 }, paid]),
  many('node_unavailable', 'one node is down', [paid, { down: 'down' }]),
  many('node_unavailable', 'one node answers 429', [paid, { ...paid, status: 429 }]),
  many('node_unavailable', 'one node says not found, the other is down', [{ head: 510 }, { down: 'down' }]),
  many('node_unavailable', 'nodes report different amounts', [paid, usdt(log(ALICE, BOB, 99n))]),
  many('node_unavailable', 'nodes report different results', [paid, { ...paid, info: { ...paid.info, log: [] } }]),
  many('ok', 'one node only', [paid]),
]

export function paymentFetch(nodes: Record<string, NodeState>, record?: (key: string, response: [number, string]) => void): Fetch {
  return async (url, init) => {
    const { origin, pathname } = new URL(url)
    const node = nodes[origin] as NodeState
    if (node.down) throw new Error(node.down)
    const head = {
      blockID: (node.head ?? 0).toString(16).padStart(16, '0') + 'f'.repeat(48),
      block_header: { raw_data: { number: node.head, timestamp: 1_798_000_003_000, parentHash: 'e'.repeat(64) } },
    }
    const known: Record<string, unknown> = {
      '/walletsolidity/gettransactionbyid': node.tx,
      '/walletsolidity/gettransactioninfobyid': node.info,
      '/walletsolidity/getblock': head,
      '/wallet/gettransactionbyid': node.unsolidified,
    }
    const response: [number, string] = [node.status ?? 200, JSON.stringify(known[pathname] ?? {})]
    record?.(`${url} ${init.body}`, response)
    return new Response(response[1], { status: response[0] })
  }
}
