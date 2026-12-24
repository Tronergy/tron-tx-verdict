import type { PaymentReason, Verdict } from '../src/index.ts'

export const USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'

type PaymentArgs = { txid: string; token: string; to: string; amount: string; from?: string }
export type MainnetPayment = { name: string; date: string; reason: PaymentReason; count: number; args: PaymentArgs }

/** Real transactions. The expected values were read from the logs and the raw data by hand, not with this package. */
const success = { txid: '7add1c2ae7a1fd7f8c42bcbde096f73bec685da4f87db4238e71b29f1414580d', token: USDT, to: '41138fe4cb9d87620ea90af738aa5dce00f84f8843', amount: '20000000000' }
const two = { txid: '6138985538272c99ed9618f261c6894b6ad5ca917eda77ae4a29dd62208d335e', token: USDT, to: '417308814e58b811bc31a9356f7657dc3dd4a42074' }
const fake = { txid: '724acd0aa676035b796ee15873f8ca549a12efbaf1f3a9b3abd41ae92d53ca90', to: '4173eb1f0d231b1ce8b3893c18ea51ddfd266266f6', amount: '5000000' }
const trx = { txid: 'aef94ae4a5e651e5656ec1bdc9838ae88d19fd6c85f5421fda211de161591ad9', token: 'TRX', to: '41a2b9496b4f520e5edb56ee5be63b6fc1464cd743', amount: '1000000' }

export const mainnetPayments: MainnetPayment[] = [
  { name: 'USDT success', date: '2026-12-24 14:20:00', reason: 'ok', count: 1, args: { ...success, from: '414fbc29ef6c7f44ce9a2d10af869bb0cffee27fdf' } },
  { name: 'USDT success, wrong receiver expected', date: '2026-12-24 14:20:00', reason: 'wrong_receiver', count: 0, args: { ...success, to: trx.to } },
  { name: 'USDT success, one unit more expected', date: '2026-12-24 14:20:00', reason: 'too_little', count: 1, args: { ...success, amount: '20000000001' } },
  { name: 'USDT OUT_OF_ENERGY', date: '2026-12-24 14:20:30', reason: 'reverted', count: 0, args: { txid: '5a801d8d6967834569c5ffd26c9586062e2590e1a91e37083492e1f494fe8fad', token: USDT, to: '41622b2be0e397a1f341bc806ff7b03dedbd6f692c', amount: '3056000000' } },
  { name: 'USDT REVERT', date: '2026-12-24 14:20:33', reason: 'reverted', count: 0, args: { txid: 'd2a117b94d00548b0b7e2ed560e1452ad95adfa80c72488ccd2ff950f654ae25', token: USDT, to: '41b4d5e270d3aca90b23912763fd749f587c96db44', amount: '648477499' } },
  { name: 'plain TRX transfer', date: '2026-12-24 14:20:00', reason: 'ok', count: 1, args: { ...trx, from: '41701933cc674b6d33a50c36a588dfdc55d5284615' } },
  { name: 'fake token with the symbol USDT and the name Tether USD', date: '2026-12-23 14:24:00', reason: 'wrong_token', count: 0, args: { ...fake, token: USDT } },
  { name: 'the same fake token, asked for by its own address', date: '2026-12-23 14:24:00', reason: 'ok', count: 1, args: { ...fake, token: '41a864fa82697ed76927789a6ad8f5282ac61b7218' } },
  { name: 'USDT transferFrom, owner is the sender', date: '2026-12-24 14:20:18', reason: 'ok', count: 1, args: { txid: '0ed4fb4f0866c23c73d597b327417a34c98ec1ce07834e5d3e1f28bf8e6777d8', token: USDT, to: '4166b19aee57cb200983e8f6d6470b12494f26b095', amount: '684820000', from: '41167e3fd4eef7d419f81dcb37b2b49749a290c665' } },
  { name: 'USDT transferFrom, caller is not the sender', date: '2026-12-24 14:20:18', reason: 'wrong_sender', count: 0, args: { txid: '0ed4fb4f0866c23c73d597b327417a34c98ec1ce07834e5d3e1f28bf8e6777d8', token: USDT, to: '4166b19aee57cb200983e8f6d6470b12494f26b095', amount: '684820000', from: '416d15544c6c2f5f4e790d84035d2c5e04cae669ec' } },
  { name: 'two USDT transfers to one receiver', date: '2026-12-23 14:15:33', reason: 'ok', count: 2, args: { ...two, amount: '115598500' } },
  { name: 'two USDT transfers, one sender asked for', date: '2026-12-23 14:15:33', reason: 'ok', count: 1, args: { ...two, amount: '12079838', from: '41461fdb085d42a7e1efcf34b62ac887810065966c' } },
  { name: 'TRX sent inside a contract call', date: '2026-12-24 14:20:00', reason: 'wrong_token', count: 0, args: { txid: 'c14a6d74cc3664e9cb66c6f47b8e668271d4078b44b43cabf63987330c9c9340', token: 'TRX', to: '41b8835cc6872442301fb9b7dc0fb582529bc2a665', amount: '1' } },
  { name: 'txid that does not exist', date: '-', reason: 'not_found', count: 0, args: { ...success, txid: 'ab'.repeat(32) } },
]

const lookup = (txid: string) => ({ txid, expiration: 1_798_122_060_000, fromBlock: 89_149_000 })
export const mainnetPayouts: { name: string; verdict: Verdict; args: ReturnType<typeof lookup> }[] = [
  { name: 'payout: USDT success', verdict: 'confirmed_success', args: lookup(success.txid) },
  { name: 'payout: USDT OUT_OF_ENERGY', verdict: 'confirmed_failed', args: lookup('5a801d8d6967834569c5ffd26c9586062e2590e1a91e37083492e1f494fe8fad') },
  { name: 'payout: TRX transfer', verdict: 'confirmed_success', args: lookup(trx.txid) },
]
