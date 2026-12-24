import { createHash } from 'node:crypto'

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const TRANSFER_CONTRACT_TYPE = 1n
const SMART_CONTRACT_TYPES = [30n, 31n]

const sha256 = (data: Uint8Array): Buffer => createHash('sha256').update(data).digest()

export const isHex = (value: unknown): value is string =>
  typeof value === 'string' && value.length % 2 === 0 && /^[0-9a-f]+$/i.test(value)

export function hashRawData(rawDataHex: string): string {
  return sha256(Buffer.from(rawDataHex, 'hex')).toString('hex')
}

export function parseTxid(value: unknown): string {
  const text = typeof value === 'string' ? value.replace(/^0x/i, '') : ''
  if (!isHex(text) || text.length !== 64) throw new TypeError('txid must be 64 hex characters')
  return text.toLowerCase()
}

/** Accepts T..., 41 + 40 hex and 0x + 40 hex. Returns the 40 hex characters. */
export function parseAddress(value: unknown, name: string): string {
  if (typeof value === 'string') {
    if (/^41[0-9a-f]{40}$/i.test(value)) return value.slice(2).toLowerCase()
    if (/^0x[0-9a-f]{40}$/i.test(value)) return value.slice(2).toLowerCase()
    if (/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(value)) {
      let number = 0n
      for (const char of value) number = number * 58n + BigInt(BASE58.indexOf(char))
      const hex = number.toString(16)
      if (hex.startsWith('41') && hex.slice(42) === checksum(hex.slice(0, 42))) {
        return hex.slice(2, 42)
      }
    }
  }
  throw new TypeError(`${name} is not a TRON address`)
}

export function formatAddress(hex40: string): string {
  const payload = `41${hex40}`
  let number = BigInt(`0x${payload}${checksum(payload)}`)
  let text = ''
  while (number > 0n) {
    text = BASE58[Number(number % 58n)] + text
    number /= 58n
  }
  return text
}

function checksum(payloadHex: string): string {
  return sha256(sha256(Buffer.from(payloadHex, 'hex'))).toString('hex').slice(0, 8)
}

type Fields = Map<number, (bigint | Buffer)[]>

/** Reads the protobuf wire format. Throws on anything cut off or unknown. */
function readFields(data: Buffer): Fields {
  const fields: Fields = new Map()
  let position = 0
  const varint = (): bigint => {
    let value = 0n
    for (let shift = 0n; shift < 70n; shift += 7n) {
      const byte = data[position++]
      if (byte === undefined) break
      value |= BigInt(byte & 0x7f) << shift
      if (byte < 0x80) return BigInt.asIntN(64, value)
    }
    throw new TypeError('raw_data_hex is not a TRON transaction')
  }
  while (position < data.length) {
    const tag = Number(varint())
    // Protobuf for Java keeps only the low 32 bits of a tag. A longer one could show another amount here than on the chain.
    if (tag < 8 || tag > 0xffffffff) throw new TypeError('raw_data_hex is not a TRON transaction')
    let value: bigint | Buffer
    if (tag % 8 === 0) {
      value = varint()
    } else {
      const length = Number(varint())
      value = data.subarray(position, position + length)
      position += length
      if (tag % 8 !== 2 || value.length !== length) {
        throw new TypeError('raw_data_hex is not a TRON transaction')
      }
    }
    const number = Math.floor(tag / 8)
    const values = fields.get(number)
    if (values) values.push(value)
    else fields.set(number, [value])
  }
  return fields
}

/** The last value of the right wire type counts. Protobuf treats a value of another wire type as an unknown field. */
const integer = (fields: Fields, number: number): bigint =>
  fields.get(number)?.findLast((value) => typeof value === 'bigint') ?? 0n
const bytes = (fields: Fields, number: number): Buffer =>
  fields.get(number)?.findLast((value) => Buffer.isBuffer(value)) ?? Buffer.alloc(0)

export type RawData = {
  expiration: number
  refBlockBytes: string
  refBlockHash: string
  isSmartContract: boolean
  trxTransfer: { from: string; to: string; amount: bigint } | null
}

/** Field numbers: java-tron protocol/src/main/protos/core/Tron.proto, message Transaction.raw. */
export function parseRawData(rawDataHex: string): RawData {
  const raw = readFields(Buffer.from(rawDataHex, 'hex'))
  const contracts = raw.get(11) ?? []
  const only = contracts.length === 1 ? contracts[0] : undefined
  if (!Buffer.isBuffer(only)) throw new TypeError('raw_data_hex must hold exactly one contract')
  const contract = readFields(only)
  const type = integer(contract, 1)
  let trxTransfer: RawData['trxTransfer'] = null
  if (type === TRANSFER_CONTRACT_TYPE) {
    const transfer = readFields(bytes(readFields(bytes(contract, 2)), 2))
    const [from, to] = [bytes(transfer, 1).toString('hex'), bytes(transfer, 2).toString('hex')]
    if (![from, to].every((address) => /^41[0-9a-f]{40}$/.test(address))) {
      throw new TypeError('raw_data_hex is not a TRON transaction')
    }
    trxTransfer = { from: from.slice(2), to: to.slice(2), amount: integer(transfer, 3) }
  }
  return {
    expiration: Number(integer(raw, 8)),
    refBlockBytes: bytes(raw, 1).toString('hex'),
    refBlockHash: bytes(raw, 4).toString('hex'),
    isSmartContract: SMART_CONTRACT_TYPES.includes(type),
    trxTransfer,
  }
}
