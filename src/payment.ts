import { formatAddress, parseAddress, parseTxid } from './codec.ts'
import { checkNodes, NodeError, NodeReader, type Fetch, type Included } from './node.ts'

/** keccak256("Transfer(address,address,uint256)") */
const TRANSFER_TOPIC = 'ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'

export type PaymentReason =
  | 'ok'
  | 'not_found'
  | 'not_final'
  | 'reverted'
  | 'wrong_token'
  | 'wrong_receiver'
  | 'wrong_sender'
  | 'too_little'
  | 'too_much'
  | 'node_unavailable'

export type Transfer = { logIndex: number | null; from: string; to: string; amount: string }

export type PaymentResult = {
  ok: boolean
  reason: PaymentReason
  /** Sum of `transfers` in the smallest unit. Set when the transaction is final and succeeded. */
  received?: string
  /** Only the transfers that match token, receiver and, if given, sender. */
  transfers: Transfer[]
  /** Only with node_unavailable: which node failed and why, or that the nodes disagree. */
  error?: string
}

export type PaymentInput = {
  nodes: string[]
  txid: string
  /** 'TRX' or the address of the token contract */
  token: string
  to: string
  /** Smallest unit. A JavaScript number is refused. */
  amount: string | bigint
  from?: string
  fetch?: Fetch
}

type Payment = { from: string; to: string; amount: bigint; logIndex: number | null }
type Answer = 'absent' | 'not_final' | 'reverted' | Payment[]

export async function verifyPayment(input: PaymentInput): Promise<PaymentResult> {
  const readers = checkNodes(input.nodes).map((node) => new NodeReader(node, input.fetch))
  const txid = parseTxid(input.txid)
  const token = input.token === 'TRX' ? null : parseAddress(input.token, 'token')
  const to = parseAddress(input.to, 'to')
  const from = input.from === undefined ? null : parseAddress(input.from, 'from')
  const amount = parseAmount(input.amount)

  let answer: Answer
  try {
    answer = await agree(readers, txid, token)
  } catch (error) {
    if (!(error instanceof NodeError)) throw error
    return { ok: false, reason: 'node_unavailable', transfers: [], error: error.message }
  }
  if (answer === 'absent') return { ok: false, reason: 'not_found', transfers: [] }
  if (typeof answer === 'string') return { ok: false, reason: answer, transfers: [] }

  const toReceiver = answer.filter((payment) => payment.to === to)
  const matching = toReceiver.filter((payment) => from === null || payment.from === from)
  const received = matching.reduce((sum, payment) => sum + payment.amount, 0n)
  let reason: PaymentReason = 'ok'
  if (answer.length === 0) reason = 'wrong_token'
  else if (toReceiver.length === 0) reason = 'wrong_receiver'
  else if (matching.length === 0) reason = 'wrong_sender'
  else if (received < amount) reason = 'too_little'
  else if (received > amount) reason = 'too_much'
  return {
    ok: reason === 'ok',
    reason,
    received: received.toString(),
    transfers: matching.map((payment) => ({
      logIndex: payment.logIndex,
      from: formatAddress(payment.from),
      to: formatAddress(payment.to),
      amount: payment.amount.toString(),
    })),
  }
}

function parseAmount(value: unknown): bigint {
  const amount = typeof value === 'string' && /^[0-9]+$/.test(value) ? BigInt(value) : value
  if (typeof amount !== 'bigint' || amount <= 0n) {
    throw new TypeError('amount must be a positive bigint or a string of digits, in the smallest unit')
  }
  return amount
}

/** One answer for all nodes. A payment is accepted only if every node reports the same. */
async function agree(readers: NodeReader[], txid: string, token: string | null): Promise<Answer> {
  const answers = await askAll(readers, (reader) => read(reader, txid, token))
  if (answers.every((answer) => answer === 'absent')) {
    const seen = await askAll(readers, (reader) => reader.hasUnsolidifiedTransaction(txid))
    return seen.includes(true) ? 'not_final' : 'absent'
  }
  if (answers.some((answer) => answer === 'absent' || answer === 'not_final')) return 'not_final'
  const [first] = answers
  if (answers.some((answer) => fingerprint(answer) !== fingerprint(first))) throw new NodeError('the nodes disagree')
  return first as Answer
}

/** Asks all nodes at the same time. If some fail, it reports the first of them in the order of the list. */
async function askAll<T>(readers: NodeReader[], ask: (reader: NodeReader) => Promise<T>): Promise<T[]> {
  const answers = await Promise.allSettled(readers.map(ask))
  return answers.map((answer, index) => {
    if (answer.status === 'fulfilled') return answer.value
    if (!(answer.reason instanceof NodeError)) throw answer.reason
    throw new NodeError(`${readers[index]?.url}: ${answer.reason.message}`)
  })
}

const fingerprint = (answer: Answer | undefined): string =>
  JSON.stringify(answer, (_key, value) => (typeof value === 'bigint' ? value.toString() : value))

async function read(reader: NodeReader, txid: string, token: string | null): Promise<Answer> {
  const found = await reader.solidTransaction(txid)
  if (!found) return 'absent'
  const head = await reader.solidHead()
  if (found.block > head.number) return 'not_final'
  if (found.outcome === 'failed') return 'reverted'
  if (found.outcome !== 'success') throw new NodeError('the result of the transaction is unclear')
  return token === null ? trxPayments(found) : tokenPayments(found, token)
}

function trxPayments(found: Included): Payment[] {
  return found.raw.trxTransfer ? [{ ...found.raw.trxTransfer, logIndex: null }] : []
}

function tokenPayments(found: Included, token: string): Payment[] {
  return found.logs.flatMap(({ address, topics, data }, logIndex) => {
    const [signature, sender, receiver, extra] = topics
    if (address !== token || signature !== TRANSFER_TOPIC || !sender || !receiver || extra) return []
    if (!/^[0-9a-f]{64}$/i.test(data)) return []
    return [{ from: sender.slice(-40), to: receiver.slice(-40), amount: BigInt(`0x${data}`), logIndex }]
  })
}
