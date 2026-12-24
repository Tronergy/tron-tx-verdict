import { hashRawData, isHex, parseRawData, type RawData } from './codec.ts'

const TIMEOUT_MS = 15_000
const EMPTY_ROOT = '0'.repeat(64)

type Json = Record<string, unknown>
export type Fetch = (url: string, init: RequestInit) => Promise<Response>

export type Header = { number: number; id: string; parentId: string; time: number }
export type Block = Header & { txids: string[] }
export type Log = { address: string; topics: string[]; data: string }
export type Included = {
  block: number
  outcome: 'success' | 'failed' | 'unclear'
  code: string
  raw: RawData
  logs: Log[]
}

export class NodeError extends Error {}

export const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isEmpty = (value: Json): boolean => Object.keys(value).length === 0
const list = (value: unknown): unknown[] => {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw new NodeError('unreadable answer')
  return value
}

export function checkNodes(nodes: unknown): string[] {
  if (!Array.isArray(nodes) || nodes.length === 0 || !nodes.every((node) => /^https?:\/\//.test(String(node)))) {
    throw new TypeError('nodes must be a list of http(s) URLs')
  }
  const urls = nodes.map((node) => String(node).replace(/\/+$/, ''))
  if (new Set(urls).size !== urls.length) throw new TypeError('nodes holds the same node twice')
  return urls
}

/** Read-only client of one node. Every doubtful answer is a NodeError. */
export class NodeReader {
  readonly url: string
  private readonly fetch: Fetch

  constructor(url: string, fetch: Fetch = globalThis.fetch) {
    this.url = url
    this.fetch = fetch
  }

  private async post(path: string, body: Json): Promise<Json> {
    let status: number
    let text: string
    try {
      const response = await this.fetch(`${this.url}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      status = response.status
      text = await response.text()
    } catch (error) {
      const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error
      throw new NodeError(`no answer: ${cause instanceof Error ? cause.message : String(cause)}`)
    }
    if (status !== 200) throw new NodeError(`HTTP ${status}`)
    let answer: unknown
    try {
      answer = JSON.parse(text)
    } catch {
      throw new NodeError('unreadable answer')
    }
    if (!isObject(answer)) throw new NodeError('unreadable answer')
    if ('Error' in answer || 'error' in answer) throw new NodeError('the node returned an error')
    return answer
  }

  async solidHead(): Promise<Header> {
    return readHeader(await this.post('/walletsolidity/getblock', { detail: false }))
  }

  async solidHeader(number: number): Promise<Header> {
    const header = readHeader(await this.post('/walletsolidity/getblock', { id_or_num: String(number), detail: false }))
    if (header.number !== number) throw new NodeError(`wrong block for ${number}`)
    return header
  }

  async solidBlock(number: number): Promise<Block> {
    const answer = await this.post('/walletsolidity/getblockbynum', { num: number })
    const header = readHeader(answer)
    if (header.number !== number) throw new NodeError(`wrong block for ${number}`)
    const transactions = list(answer.transactions)
    const root = ((answer.block_header as Json).raw_data as Json).txTrieRoot
    if (transactions.length === 0 && root !== EMPTY_ROOT) {
      throw new NodeError(`block ${number} came without its transactions`)
    }
    return { ...header, txids: transactions.map(readTxid) }
  }

  /** null means that this node does not have the transaction in a solidified block. */
  async solidTransaction(txid: string): Promise<Included | null> {
    const transaction = await this.post('/walletsolidity/gettransactionbyid', { value: txid })
    const info = await this.post('/walletsolidity/gettransactioninfobyid', { value: txid })
    if (isEmpty(transaction) && isEmpty(info)) return null
    if (isEmpty(transaction) || isEmpty(info)) throw new NodeError('the node has only a part of the transaction')
    const block = info.blockNumber
    if (readTxid(transaction) !== txid || info.id !== txid || !Number.isSafeInteger(block)) {
      throw new NodeError('the answer is about another transaction')
    }
    const raw = readRawData(transaction.raw_data_hex as string)
    return { block: block as number, raw, logs: list(info.log).map(readLog), ...readOutcome(transaction, info, raw) }
  }

  /** Not final: only tells "seen in a block" from "not seen". */
  async hasUnsolidifiedTransaction(txid: string): Promise<boolean> {
    const transaction = await this.post('/wallet/gettransactionbyid', { value: txid })
    if (isEmpty(transaction)) return false
    if (readTxid(transaction) !== txid) throw new NodeError('the answer is about another transaction')
    return true
  }
}

function readHeader(answer: Json): Header {
  const raw = isObject(answer.block_header) ? answer.block_header.raw_data : undefined
  const id = answer.blockID
  if (!isObject(raw) || !isHex(id) || id.length !== 64) throw new NodeError('block missing')
  const { number, timestamp: time, parentHash: parentId } = raw
  if (!Number.isSafeInteger(number) || !Number.isSafeInteger(time) || !isHex(parentId)) {
    throw new NodeError('unreadable block')
  }
  if (Number.parseInt(id.slice(0, 16), 16) !== number) throw new NodeError('unreadable block')
  return { number: number as number, id, parentId, time: time as number }
}

function readTxid(transaction: unknown): string {
  if (!isObject(transaction) || !isHex(transaction.raw_data_hex)) throw new NodeError('transaction without raw_data_hex')
  const txid = hashRawData(transaction.raw_data_hex)
  if (transaction.txID !== txid) throw new NodeError('txID does not match raw_data_hex')
  return txid
}

function readRawData(rawDataHex: string): RawData {
  try {
    return parseRawData(rawDataHex)
  } catch {
    throw new NodeError('unreadable raw_data_hex')
  }
}

function readLog(log: unknown): Log {
  if (!isObject(log) || !isHex(log.address) || (log.data !== undefined && typeof log.data !== 'string')) {
    throw new NodeError('unreadable log')
  }
  const topics = list(log.topics)
  if (!topics.every(isHex)) throw new NodeError('unreadable log')
  return { address: log.address.toLowerCase(), topics: topics.map((topic) => topic.toLowerCase()), data: log.data ?? '' }
}

function readOutcome(transaction: Json, info: Json, raw: RawData): Pick<Included, 'outcome' | 'code'> {
  const first = list(transaction.ret)[0]
  const code = isObject(first) && typeof first.contractRet === 'string' ? first.contractRet : ''
  const failure = info.result ?? undefined
  const receipt = (isObject(info.receipt) ? info.receipt.result : undefined) ?? undefined
  if (code === 'SUCCESS' && failure === undefined && (receipt === 'SUCCESS' || (receipt === undefined && !raw.isSmartContract))) {
    return { outcome: 'success', code }
  }
  if (/^[A-Z_]+$/.test(code) && !['SUCCESS', 'DEFAULT'].includes(code) && failure === 'FAILED') {
    return { outcome: 'failed', code }
  }
  return { outcome: 'unclear', code }
}
