import { buildTx, Chain, simFetch, type Fault, type SimNode, type SimTx } from './sim.ts'
import type { Fetch, PayoutInput, Verdict } from '../src/index.ts'

export const A = 'http://node-a'
export const B = 'http://node-b'
export const T0 = 1_798_000_000_000
export const START = 70_000

export type Story = { name: string; nodes: Record<string, SimNode>; args: Omit<PayoutInput, 'nodes' | 'fetch'> & { nodes?: string[] } }

type Setup = {
  /** slots between blocks; 1 is a normal 3 second step */
  gaps?: number[]
  lifetime?: number
  includedAt?: number
  contractRet?: string
}

function chainWith({ gaps = Array<number>(40).fill(1), lifetime = 60_000, includedAt, contractRet }: Setup): { chain: Chain; tx: SimTx; last: number } {
  const chain = new Chain()
  const reference = chain.add(START, T0)
  const tx = buildTx({ expiration: T0 + lifetime, ref: reference, contractRet })
  let time = T0
  gaps.forEach((gap, index) => {
    time += gap * 3000
    const filler = buildTx({ expiration: time + 60_000, amount: index + 1 })
    chain.add(START + index + 1, time, includedAt === index + 1 ? [filler, tx] : [filler])
  })
  return { chain, tx, last: START + gaps.length }
}

const onBlock = (number: number, fault: Fault): SimNode['fault'] => (path, body) =>
  path.endsWith('getblockbynum') && body.num === START + number ? fault : undefined
const onPath = (ending: string, fault: Fault): SimNode['fault'] => (path) => (path.endsWith(ending) ? fault : undefined)

function story(name: string, setup: Setup, a: Partial<SimNode>, b: Partial<SimNode>, args: (tx: SimTx) => Story['args'] = (signedTx) => ({ signedTx })): Story {
  const { chain, tx, last } = chainWith(setup)
  return { name, nodes: { [A]: { chain, solid: last, ...a }, [B]: { chain, solid: last, ...b } }, args: args(tx) }
}

const byTxid = (fromBlock: number) => (tx: SimTx) => ({ txid: tx.txID, expiration: tx.raw_data.expiration, fromBlock })
/** The same chain, but the node says something else about the transaction. */
const claims = (setup: Setup): Partial<SimNode> => ({ chain: chainWith(setup).chain })
const forked = (): Chain => {
  const chain = new Chain('fork')
  for (let index = 0; index <= 40; index++) chain.add(START + index, T0 + index * 3000)
  return chain
}

/** With 60 s of life the parent of block 21 is block 20, at exactly the expiration: 21 is the end block. */
export const stories: [Verdict, Story][] = [
  ['confirmed_success', story('broadcast timed out after the node accepted it', { includedAt: 3 }, {}, {})],
  ['expired_never_included', story('accepted, then dropped', {}, {}, {})],
  ['pending', story('refused, then DUP_TRANSACTION_ERROR on retry, before the expiry', {}, { solid: START + 10 }, { solid: START + 10 })],
  ['expired_never_included', story('refused, then DUP_TRANSACTION_ERROR on retry, after the expiry', {}, {}, {})],
  ['confirmed_failed', story('failed with OUT_OF_ENERGY', { includedAt: 3, contractRet: 'OUT_OF_ENERGY' }, {}, {})],
  ['unknown', story('result code is missing', { includedAt: 3, contractRet: 'DEFAULT' }, {}, {})],
  ['pending', story('included, not solidified', { includedAt: 12 }, { solid: START + 10 }, { solid: START + 10 })],
  ['pending', story('one node lags before the expiry', {}, {}, { solid: START + 19 })],
  ['confirmed_success', story('one node lags behind the block that holds it', { includedAt: 12 }, {}, { solid: START + 11 })],
  ['unknown', story('one node is exactly at the block that holds it, without it', { includedAt: 12 }, {}, { solid: START + 12, indexed: START + 11 })],
  ['pending', story('head is one block before the end block', {}, { solid: START + 20 }, { solid: START + 20 })],
  ['expired_never_included', story('head is the end block', {}, { solid: START + 21 }, { solid: START + 21 })],
  ['unknown', story('one node is down, never included', {}, {}, { fault: () => 'down' })],
  ['confirmed_success', story('one node is down, included', { includedAt: 3 }, {}, { fault: () => 'down' })],
  ['unknown', story('both nodes are down', {}, { fault: () => 'down' }, { fault: () => 'down' })],
  ['unknown', story('{} from lookups that are behind, blocks hold it', { includedAt: 3 }, { indexed: START }, { indexed: START })],
  ['confirmed_success', story('{} from one lookup that is behind', { includedAt: 3 }, { indexed: START }, {})],
  ['unknown', story('{} from everything', { includedAt: 3 }, { fault: () => '{}' }, { fault: () => '{}' })],
  ['confirmed_success', story('only the info is missing', { includedAt: 3 }, { fault: onPath('gettransactioninfobyid', '{}') }, {})],
  ['confirmed_success', story('only the transaction is missing', { includedAt: 3 }, { fault: onPath('gettransactionbyid', '{}') }, {})],
  ['unknown', story('429 in the middle of a scan', {}, {}, { fault: onBlock(9, '429') })],
  ['unknown', story('a block is missing in the middle of a scan', {}, {}, { fault: onBlock(9, '{}') })],
  ['unknown', story('a block comes without its transactions', {}, {}, { fault: onBlock(9, 'bodyless') })],
  ['unknown', story('an HTML page in place of a block', {}, {}, { fault: onBlock(9, 'garbage') })],
  ['unknown', { ...story('nodes on different chains', {}, {}, {}, byTxid(START)), nodes: { [A]: { chain: chainWith({}).chain, solid: START + 40 }, [B]: { chain: forked(), solid: START + 40 } } }],
  ['unknown', { ...story('reference block is not on this chain', {}, {}, {}), nodes: { [A]: { chain: forked(), solid: START + 40 }, [B]: { chain: forked(), solid: START + 40 } } }],
  ['unknown', story('missed slots: block time after the expiration, parent time before it, transaction inside', { gaps: [...Array<number>(19).fill(1), 5, 1, 1], includedAt: 20 }, { indexed: START }, { indexed: START })],
  ['confirmed_success', story('missed slots: the same block, found by lookup', { gaps: [...Array<number>(19).fill(1), 5, 1, 1], includedAt: 20 }, {}, {})],
  ['expired_never_included', story('missed slots: the same block, without the transaction', { gaps: [...Array<number>(19).fill(1), 5, 1, 1] }, {}, {})],
  ['pending', story('missed slots: that block is the head, its child is not there yet', { gaps: [...Array<number>(19).fill(1), 5, 1, 1] }, { solid: START + 20 }, { solid: START + 20 })],
  ['pending', story('one millisecond after a block', { lifetime: 57_001 }, { solid: START + 20 }, { solid: START + 20 })],
  ['expired_never_included', story('txid form, never included', {}, {}, {}, byTxid(START + 1))],
  ['unknown', story('txid form, blocks hold it, lookups are behind', { includedAt: 3 }, { indexed: START }, { indexed: START }, byTxid(START + 1))],
  ['unknown', story('fromBlock is at the expiration', {}, {}, {}, byTxid(START + 20))],
  ['expired_never_included', story('fromBlock is the last block before the expiration', {}, {}, {}, byTxid(START + 19))],
  ['unknown', story('fromBlock is newer than the head', {}, {}, {}, byTxid(START + 41))],
  ['unknown', story('fromBlock equals the head, which is at the expiration', {}, { solid: START + 20 }, { solid: START + 20 }, byTxid(START + 20))],
  ['expired_never_included', story('fromBlock shortens the scan', {}, {}, {}, (signedTx) => ({ signedTx, fromBlock: START + 15, maxBlocks: 7 }))],
  ['expired_never_included', story('fromBlock before the reference block', {}, {}, {}, (signedTx) => ({ signedTx, fromBlock: START - 50 }))],
  ['expired_never_included', story('range is exactly maxBlocks', {}, {}, {}, (signedTx) => ({ signedTx, maxBlocks: 22 }))],
  ['unknown', story('range is one above maxBlocks', {}, {}, {}, (signedTx) => ({ signedTx, maxBlocks: 21 }))],
  ['unknown', story('txID in the JSON was changed', { includedAt: 3 }, {}, {}, (tx) => ({ signedTx: { ...tx, txID: 'ab'.repeat(32) } }))],
  ['unknown', story('expiration in raw_data was changed', { includedAt: 3 }, {}, {}, (tx) => ({ signedTx: { ...tx, raw_data: { expiration: 1 } } }))],
  ['confirmed_success', story('signedTx without txID and raw_data', { includedAt: 3 }, {}, {}, (tx) => ({ signedTx: { raw_data_hex: tx.raw_data_hex } }))],
  ['confirmed_success', story('txid with 0x and capitals', { includedAt: 3 }, {}, {}, (tx) => ({ ...byTxid(START)(tx), txid: `0x${tx.txID.toUpperCase()}` }))],
  ['confirmed_success', story('signedTx with null as txID and expiration', { includedAt: 3 }, {}, {}, (tx) => ({ signedTx: { ...tx, txID: null as unknown as undefined, raw_data: { expiration: null } } }))],
  ['unknown', story('nodes report different blocks', { includedAt: 3 }, {}, claims({ includedAt: 4 }))],
  ['unknown', story('nodes report different results', { includedAt: 3 }, {}, { ...claims({ includedAt: 3 }), result: 'OUT_OF_ENERGY' })],
  ['unknown', story('one node contradicts itself about the result', { includedAt: 3 }, {}, { infoFailed: true })],
  ['confirmed_success', story('raw_data without expiration', { includedAt: 3 }, {}, {}, (tx) => ({ signedTx: { ...tx, raw_data: {} } }))],
  ['unknown', story('nodes report different failures', { includedAt: 3, contractRet: 'REVERT' }, {}, { result: 'OUT_OF_ENERGY' })],
  ['unknown', story('one node read every block and does not have it', { includedAt: 3 }, {}, claims({}))],
  ['confirmed_success', story('the block that holds it is the head', { includedAt: 12 }, { solid: START + 12 }, { solid: START + 12 })],
  ['pending', story('lookup is ahead of the head', { includedAt: 12 }, { solid: START + 11, indexed: START + 12 }, { solid: START + 11, indexed: START + 12 })],
  ['expired_never_included', { ...story('one node only', {}, {}, {}), args: { ...story('', {}, {}, {}).args, nodes: [A] } }],
]

export const fetchFor = (entry: Story, record?: Parameters<typeof simFetch>[1]): Fetch => simFetch(entry.nodes, record)
