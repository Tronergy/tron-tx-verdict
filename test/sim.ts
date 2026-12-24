import { createHash } from 'node:crypto'
import type { Fetch } from '../src/index.ts'

/** A small TRON chain and nodes that serve it over the real HTTP paths. */

const sha = (text: string): string => createHash('sha256').update(text).digest('hex')
const varint = (value: bigint): string => {
  let hex = ''
  for (let rest = BigInt.asUintN(64, value); ; rest >>= 7n) {
    if (rest < 128n) return hex + rest.toString(16).padStart(2, '0')
    hex += Number((rest & 127n) | 128n).toString(16)
  }
}
const int = (field: number, value: number | bigint): string => varint(BigInt(field * 8)) + varint(BigInt(value))
const bytes = (field: number, hex: string): string => varint(BigInt(field * 8 + 2)) + varint(BigInt(hex.length / 2)) + hex

export const ALICE = '41'.padEnd(42, 'a')
export const BOB = '41'.padEnd(42, 'b')

export type SimTx = { txID: string; raw_data_hex: string; signature: string[]; ret: { contractRet: string }[]; raw_data: { expiration: number } }

export function buildTx(options: {
  expiration: number
  ref?: { number: number; blockID: string }
  amount?: number | bigint
  type?: number
  contractRet?: string
  from?: string
  to?: string
  /** More bytes at the end of the TransferContract */
  tail?: string
  /** More bytes at the end of the Contract */
  contractTail?: string
}): SimTx {
  const { expiration, ref, amount = 5, type = 1, contractRet = 'SUCCESS', from = ALICE, to = BOB, tail = '', contractTail = '' } = options
  const value = bytes(1, from) + bytes(2, to) + (amount === 0 ? '' : int(3, amount)) + tail
  const url = Buffer.from('type.googleapis.com/protocol.TransferContract').toString('hex')
  const rawDataHex =
    bytes(1, ref ? ref.number.toString(16).padStart(16, '0').slice(-4) : '0000') +
    bytes(4, ref ? ref.blockID.slice(16, 32) : '00'.repeat(8)) +
    int(8, expiration) +
    bytes(11, int(1, type) + bytes(2, bytes(1, url) + bytes(2, value)) + contractTail) +
    int(14, 1_798_000_000_000)
  const txID = createHash('sha256').update(Buffer.from(rawDataHex, 'hex')).digest('hex')
  return { txID, raw_data_hex: rawDataHex, signature: ['00'.repeat(65)], ret: [{ contractRet }], raw_data: { expiration } }
}

export type SimBlock = { number: number; time: number; blockID: string; parentHash: string; txs: SimTx[] }

export class Chain {
  blocks: SimBlock[] = []
  readonly salt: string
  constructor(salt = '') {
    this.salt = salt
  }
  add(number: number, time: number, txs: SimTx[] = []): SimBlock {
    const parentHash = this.blocks.at(-1)?.blockID ?? '0'.repeat(64)
    const digest = sha(`${this.salt}${parentHash}${number}${time}${txs.map((tx) => tx.txID)}`)
    const block = { number, time, blockID: number.toString(16).padStart(16, '0') + digest.slice(16), parentHash, txs }
    this.blocks.push(block)
    return block
  }
  get(number: number): SimBlock | undefined {
    return this.blocks.find((block) => block.number === number)
  }
  find(txid: string): SimBlock | undefined {
    return this.blocks.find((block) => block.txs.some((tx) => tx.txID === txid))
  }
}

export type Fault = 'down' | '429' | '{}' | 'bodyless' | 'stale' | 'garbage'
export type SimNode = {
  chain: Chain
  solid: number
  /** Newest block whose transactions the lookup by ID knows. Default: solid. */
  indexed?: number
  /** Result code that this node reports in place of the real one. */
  result?: string
  /** The info of this node says FAILED, whatever the result code is. */
  infoFailed?: boolean
  /** Newest block of /wallet. Default: the whole chain. */
  head?: number
  fault?: (path: string, body: Record<string, unknown>) => Fault | undefined
}

function header(block: SimBlock) {
  return {
    blockID: block.blockID,
    block_header: {
      raw_data: {
        timestamp: block.time,
        txTrieRoot: block.txs.length ? sha(block.blockID) : '0'.repeat(64),
        parentHash: block.parentHash,
        number: block.number,
      },
    },
  }
}

export function answer(node: SimNode, path: string, body: Record<string, unknown>): [number, string] {
  const fault = node.fault?.(path, body)
  if (fault === 'down') throw new Error('down')
  if (fault === '429') return [429, 'too many requests']
  if (fault === '{}') return [200, '{}\n']
  if (fault === 'garbage') return [200, '<html>']
  const behind = fault === 'stale' ? 3 : 0
  const solid = node.solid - behind
  let result: unknown = {}
  if (path === '/walletsolidity/getblock') {
    const number = body.id_or_num === undefined ? solid : Number(body.id_or_num)
    const block = number <= solid ? node.chain.get(number) : undefined
    if (block) result = header(block)
  } else if (path === '/walletsolidity/getblockbynum') {
    const block = (body.num as number) <= solid ? node.chain.get(body.num as number) : undefined
    if (block) result = { ...header(block), ...(block.txs.length && fault !== 'bodyless' ? { transactions: block.txs } : {}) }
  } else {
    const newest = path.startsWith('/wallet/') ? (node.head ?? Infinity) : (node.indexed ?? node.solid) - behind
    const block = node.chain.find(body.value as string)
    const tx = block?.txs.find((entry) => entry.txID === body.value)
    if (block && tx && block.number <= newest) {
      const code = node.result ?? tx.ret[0]?.contractRet
      result = path.endsWith('gettransactionbyid')
        ? { ...tx, ret: [{ contractRet: code }] }
        : { id: tx.txID, blockNumber: block.number, receipt: {}, ...(code === 'SUCCESS' && !node.infoFailed ? {} : { result: 'FAILED' }) }
    }
  }
  return [200, JSON.stringify(result)]
}

export function simFetch(nodes: Record<string, SimNode>, record?: (key: string, response: [number, string]) => void): Fetch {
  return async (url, init) => {
    const { origin, pathname } = new URL(url)
    const node = nodes[origin]
    if (!node) throw new Error('down')
    const response = answer(node, pathname, JSON.parse(init.body as string))
    record?.(`${url} ${init.body}`, response)
    return new Response(response[1], { status: response[0] })
  }
}
