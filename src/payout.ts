import { hashRawData, isHex, parseRawData, parseTxid, type RawData } from './codec.ts'
import { checkNodes, isObject, NodeError, NodeReader, type Fetch, type Header } from './node.ts'

const DEFAULT_MAX_BLOCKS = 300
const REF_BLOCK_CYCLE = 65_536
const REF_BLOCK_CANDIDATES = 4
const FROM_BLOCK_TOO_LATE = 'fromBlock is not older than the expiration'

export type Verdict = 'confirmed_success' | 'confirmed_failed' | 'pending' | 'expired_never_included' | 'unknown'

export type Evidence = {
  node: string
  solidBlock: number | null
  solidTime: number | null
  scannedFrom?: number
  scannedTo?: number
  error?: string
}

export type PayoutVerdict = {
  verdict: Verdict
  /** true only for expired_never_included */
  safeToRebuild: boolean
  reason: string
  txid: string
  evidence: Evidence[]
}

/** The signed transaction as TronWeb or tronpy returns it. Only raw_data_hex is trusted. */
export type SignedTransaction = { raw_data_hex: string; txID?: string; raw_data?: unknown }

export type PayoutInput = {
  nodes: string[]
  /** Most blocks to read from each node. Default 300. */
  maxBlocks?: number
  fetch?: Fetch
} & (
  | { signedTx: SignedTransaction; fromBlock?: number; txid?: never; expiration?: never }
  | { txid: string; expiration: number; fromBlock: number; signedTx?: never }
)

type Target = { txid: string; expiration: number; fromBlock?: number; raw?: RawData; maxBlocks: number }

type Observation = { evidence: Evidence } & (
  | { kind: 'included'; block: number; outcome: string; code: string }
  | { kind: 'absent'; endId: string }
  | { kind: 'pending' | 'unclear' | 'error' }
)

export async function payoutVerdict(input: PayoutInput): Promise<PayoutVerdict> {
  const nodes = checkNodes(input.nodes)
  const target = readTarget(input)
  if (input.signedTx && !isConsistent(input.signedTx, target)) {
    return result('unknown', 'txID or raw_data does not match raw_data_hex, so it is unclear what was broadcast', target.txid, [])
  }
  const observations = await Promise.all(nodes.map((node) => observe(new NodeReader(node, input.fetch), target)))
  const [verdict, reason] = decide(observations)
  return result(verdict, reason, target.txid, observations.map((observation) => observation.evidence))
}

function result(verdict: Verdict, reason: string, txid: string, evidence: Evidence[]): PayoutVerdict {
  return { verdict, safeToRebuild: verdict === 'expired_never_included', reason, txid, evidence }
}

const isPositive = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0

function readTarget(input: PayoutInput): Target {
  const { signedTx, fromBlock, maxBlocks = DEFAULT_MAX_BLOCKS } = input
  if (!isPositive(maxBlocks)) throw new TypeError('maxBlocks must be a positive whole number')
  if (fromBlock !== undefined && !isPositive(fromBlock)) throw new TypeError('fromBlock must be a positive whole number')
  if (signedTx !== undefined) {
    if (input.txid !== undefined || input.expiration !== undefined) {
      throw new TypeError('give signedTx, or txid with expiration and fromBlock, not both')
    }
    if (!isObject(signedTx) || !isHex(signedTx.raw_data_hex)) throw new TypeError('signedTx needs raw_data_hex')
    const raw = parseRawData(signedTx.raw_data_hex)
    if (!isPositive(raw.expiration)) throw new TypeError('signedTx has no expiration')
    return { txid: hashRawData(signedTx.raw_data_hex), expiration: raw.expiration, raw, fromBlock, maxBlocks }
  }
  if (!isPositive(input.expiration)) throw new TypeError('expiration must be milliseconds since 1970')
  if (fromBlock === undefined) throw new TypeError('fromBlock is required with txid and expiration')
  return { txid: parseTxid(input.txid), expiration: input.expiration, fromBlock, maxBlocks }
}

/** /wallet/broadcasttransaction builds the transaction from raw_data and ignores raw_data_hex. */
function isConsistent(signedTx: SignedTransaction, target: Target): boolean {
  const { txID, raw_data: rawData } = signedTx
  if (txID !== undefined && txID !== null && String(txID).toLowerCase() !== target.txid) return false
  return !isObject(rawData) || (rawData.expiration ?? target.expiration) === target.expiration
}

async function observe(node: NodeReader, target: Target): Promise<Observation> {
  const evidence: Evidence = { node: node.url, solidBlock: null, solidTime: null }
  try {
    const found = await node.solidTransaction(target.txid)
    const head = await node.solidHead()
    evidence.solidBlock = head.number
    evidence.solidTime = head.time
    if (found) {
      if (found.block > head.number) return { kind: 'pending', evidence }
      return { kind: 'included', block: found.block, outcome: found.outcome, code: found.code, evidence }
    }
    if (head.time < target.expiration) return { kind: 'pending', evidence }
    return await scan(node, target, head, evidence)
  } catch (error) {
    if (!(error instanceof NodeError)) throw error
    evidence.error = error.message
    return { kind: 'error', evidence }
  }
}

/**
 * Reads every block from the start to the end block. java-tron accepts a transaction in a block only
 * if expiration > time of the parent block (Manager.validateCommon), so the end block is the first
 * one whose parent is at or past the expiration. No later block can hold the transaction.
 */
async function scan(node: NodeReader, target: Target, head: Header, evidence: Evidence): Promise<Observation> {
  const start = await findStart(node, target, head)
  let previous: Header | undefined
  for (let number = start; number <= head.number; number++) {
    if (number - start >= target.maxBlocks) throw new NodeError('the range is longer than maxBlocks')
    const block = await node.solidBlock(number)
    if (previous && block.parentId !== previous.id) throw new NodeError(`block ${number} does not follow block ${number - 1}`)
    if (number === target.fromBlock && block.time >= target.expiration) {
      throw new NodeError(FROM_BLOCK_TOO_LATE)
    }
    evidence.scannedFrom = start
    evidence.scannedTo = number
    if (block.txids.includes(target.txid)) return { kind: 'unclear', evidence }
    if (previous && previous.time >= target.expiration) return { kind: 'absent', endId: block.id, evidence }
    previous = block
  }
  return { kind: 'pending', evidence }
}

async function findStart(node: NodeReader, target: Target, head: Header): Promise<number> {
  const { raw, fromBlock } = target
  if ((fromBlock ?? 0) > head.number) throw new NodeError(FROM_BLOCK_TOO_LATE)
  if (!raw) return fromBlock as number
  const reference = await findReferenceBlock(node, raw, Math.min(head.number, (fromBlock ?? head.number) + REF_BLOCK_CYCLE))
  return Math.max(reference, fromBlock ?? 0)
}

/** ref_block_bytes is the end of the block number, ref_block_hash is bytes 8 to 15 of the block ID. */
async function findReferenceBlock(node: NodeReader, raw: RawData, newest: number): Promise<number> {
  const ending = Number.parseInt(raw.refBlockBytes, 16)
  let candidate = newest - ((((newest - ending) % REF_BLOCK_CYCLE) + REF_BLOCK_CYCLE) % REF_BLOCK_CYCLE)
  for (let tries = 0; tries < REF_BLOCK_CANDIDATES && candidate > 0; tries++) {
    const header = await node.solidHeader(candidate)
    if (header.id.slice(16, 32) === raw.refBlockHash) return candidate
    candidate -= REF_BLOCK_CYCLE
  }
  throw new NodeError('the reference block of the transaction was not found on this chain')
}

function decide(observations: Observation[]): [Verdict, string] {
  const included = observations.filter((observation) => observation.kind === 'included')
  const [first] = included
  if (first) {
    const agreed = included.every(
      ({ block, outcome, code }) => block === first.block && outcome === first.outcome && code === first.code,
    )
    const denied = observations.some(
      ({ kind, evidence }) => (kind === 'absent' || kind === 'pending') && (evidence.solidBlock as number) >= first.block,
    )
    if (!agreed || denied) return ['unknown', 'the nodes disagree about this transaction, ask again later']
    if (first.outcome === 'success') return ['confirmed_success', `succeeded in solidified block ${first.block}`]
    if (first.outcome === 'failed') {
      return [
        'confirmed_failed',
        `failed with ${first.code} in solidified block ${first.block}; this is final, a new payment is your own decision`,
      ]
    }
    return ['unknown', `in solidified block ${first.block}, but the result is unclear`]
  }
  if (observations.some(({ kind }) => kind === 'error')) {
    return ['unknown', 'not every node gave a complete answer, see evidence']
  }
  if (observations.some(({ kind }) => kind === 'unclear')) {
    return ['unknown', 'the transaction is in a solidified block, but the node has no result for it yet']
  }
  if (observations.some(({ kind }) => kind === 'pending')) {
    return ['pending', 'not final yet, the transaction can still be or become part of the chain']
  }
  const ends = new Set(observations.map((observation) => (observation.kind === 'absent' ? observation.endId : '')))
  if (ends.size !== 1) return ['unknown', 'the nodes disagree about the end block']
  return ['expired_never_included', 'expired, and no solidified block that could hold it does']
}
