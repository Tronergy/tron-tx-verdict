import { payoutVerdict, verifyPayment } from 'tron-tx-verdict'

const nodes = ['https://tron-rpc.publicnode.com', 'https://api.trongrid.io']

// TronGrid refuses quick calls without an API key, so this fetch waits between them.
let last = Promise.resolve()
const slowFetch = async (url, init) => {
  if (!url.includes('trongrid')) return fetch(url, init)
  const turn = last
  last = turn.then(() => new Promise((resolve) => setTimeout(resolve, 1000)))
  await turn
  return fetch(url, { ...init, signal: AbortSignal.timeout(15_000) })
}

// Deposit: is this transaction really 20,000 USDT to this address?
const txid = '7add1c2ae7a1fd7f8c42bcbde096f73bec685da4f87db4238e71b29f1414580d'
const payment = await verifyPayment({
  nodes,
  txid,
  token: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
  to: 'TBkeDcexBphUUSU6y4DnZsY4MpdeKJnTJN',
  amount: '20000000000',
  fetch: slowFetch,
})
console.log(payment)

// Payout: this one ran out of energy. Is it final, and may I build a new one?
const payout = await payoutVerdict({
  nodes,
  txid: '5a801d8d6967834569c5ffd26c9586062e2590e1a91e37083492e1f494fe8fad',
  expiration: 1798122087000,
  fromBlock: 89149000,
  fetch: slowFetch,
})
console.log(payout.verdict, payout.safeToRebuild)
console.log(payout.reason)
