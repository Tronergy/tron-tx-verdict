# tron-tx-verdict

English | [简体中文](https://github.com/Tronergy/tron-tx-verdict/blob/main/README.zh-CN.md)

**The TRON broadcast was successful, but the transaction is not found in any block. Is it safe to send again?** And the other side: **this USDT (TRC-20) transaction exists, but did it really pay me?**

Programs often get these two wrong, and then they pay twice or credit money that never came. This package reads public TRON nodes and gives one clear answer. If there is any doubt, the answer is `unknown`.

- `payoutVerdict`: is the first payout final, still possible, or gone for good?
- `verifyPayment`: is this transaction exactly the payment you expect?

One common case: the transaction is in a block, but it ended with `OUT_OF_ENERGY`. Then no USDT moved, and the burned TRX is gone. In December 2026 a USDT transfer needs 64,285 energy if the recipient holds USDT and 130,285 if it holds none. Without energy that is 6.4285 or 13.0285 TRX, plus up to 0.345 TRX for bandwidth. Check the sender for this before you build a second payment. `npx tron-usdt-fee RECIPIENT` asks a public node for the number.

It is read-only. It cannot sign, broadcast or hold keys. No API key, no runtime dependencies.

## Install

```sh
# Node.js 22 or later
npm install tron-tx-verdict

# Python 3.9 or later
pip install tron-tx-verdict
```

The npm package is ESM only. In a CommonJS file, `require('tron-tx-verdict')` works from Node.js 22.12, and `await import('tron-tx-verdict')` always works.

Both give the same results. The Python names are in the [Python README](https://github.com/Tronergy/tron-tx-verdict/blob/main/python/README.md).

## Example

These are two real mainnet transactions. Save it as `example.mjs` and run `node example.mjs`.

```js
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
```

Output:

```text
{
  ok: true,
  reason: 'ok',
  received: '20000000000',
  transfers: [
    {
      logIndex: 0,
      from: 'THEoo4gXfWMjuNyn8w8TMV1JvviFQxg45N',
      to: 'TBkeDcexBphUUSU6y4DnZsY4MpdeKJnTJN',
      amount: '20000000000'
    }
  ]
}
confirmed_failed false
failed with OUT_OF_ENERGY in solidified block 89149010; this is final, a new payment is your own decision
```

## Payout: when may I pay again?

Save the signed transaction **before** the first broadcast. Without it, nobody can tell later what was sent.

```js
await db.save(payoutId, signedTx)            // first save
await tronWeb.trx.sendRawTransaction(signedTx) // then broadcast; the answer may be lost

// Later, for example every 30 seconds:
const { verdict, safeToRebuild, reason } = await payoutVerdict({ nodes, signedTx })
if (verdict === 'confirmed_success') markPaid(payoutId)
else if (safeToRebuild) buildNewPayment(payoutId)
else if (verdict === 'confirmed_failed') askAPerson(payoutId, reason)
// pending and unknown: do nothing, ask again later
```

| `verdict` | Meaning | `safeToRebuild` |
| --- | --- | --- |
| `confirmed_success` | In a solidified block, and it succeeded | false |
| `confirmed_failed` | In a solidified block, and it failed. This is final. A new payment is your own decision | false |
| `pending` | It can still be included, or it is not final yet. Ask again later | false |
| `expired_never_included` | It is in no block and can never be in one | **true** |
| `unknown` | A node failed, or the nodes disagree. `evidence` tells which one and why. Ask again later | false |

**No signed transaction saved?** Give `txid`, `expiration` (milliseconds) and `fromBlock` in place of `signedTx`. `fromBlock` is the **solidified** head block number (`/walletsolidity/getnowblock`) that you saved before the first broadcast. The newest block of `/wallet` is not safe here: it can still be replaced. If it is too high, the block that holds the payment is not read, so never guess it.

The txid is calculated from `raw_data_hex`. If `txID` or `raw_data.expiration` in your object does not fit, the answer is `unknown`, because `/wallet/broadcasttransaction` builds the transaction from `raw_data` and ignores the hex.

## Deposit: did this transaction pay me?

`verifyPayment({ nodes, txid, token, to, amount, from? })`

- `token`: `'TRX'`, or the address of the token contract. USDT is `TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t`.
- `amount`: in the smallest unit, as a string or `bigint`. 1 USDT is `'1000000'`. A JavaScript number is refused, because it loses digits above 2^53.
- Addresses: `T...`, `41...` or `0x...`.

| `reason` | Meaning |
| --- | --- |
| `ok` | Final, succeeded, and exactly the expected amount |
| `not_found` | No node knows it now. It can still appear later |
| `not_final` | Not in a solidified block on every node yet. Ask again later |
| `reverted` | It failed. No payment |
| `wrong_token` | No transfer of this token in it |
| `wrong_receiver`, `wrong_sender` | The token moved, but between other addresses |
| `too_little`, `too_much` | Another amount. `received` has the real one |
| `node_unavailable` | A node failed, gave an unclear answer, or the nodes disagree. `error` tells which node and why. Ask again later |

`transfers` holds only the transfers that match token, receiver and sender. `received` is their sum.

## Options

- `nodes`: every node is asked. A payment is `ok`, and a payout is `expired_never_included`, only if all of them agree. A `confirmed_...` answer needs one node, if the others are down or behind.
- `fetch`: your own function, to add an API key or to wait between calls:

```js
const withKey = (url, init) =>
  fetch(url, url.includes('trongrid') ? { ...init, headers: { ...init.headers, 'TRON-PRO-API-KEY': key } } : init)
```

- `maxBlocks` (`payoutVerdict` only): most blocks to read from each node. Default 300.

Wrong arguments throw a `TypeError` before any request. Node problems never throw.

## How `expired_never_included` is proved

A TRON node accepts a transaction in a block only if its expiration is later than the time of the parent block ([Manager.validateCommon](https://github.com/tronprotocol/java-tron/blob/d0c6f76fc811345e82d0567b61f4528156345ab5/framework/src/main/java/org/tron/core/db/Manager.java#L829-L862)). The check `checkExpiration(getNextBlockSlotTime())`, active on mainnet, is stricter still. When slots are missed, a block can have a time *after* the expiration and still hold the transaction. So "expiration plus a few seconds" proves nothing.

The package answers `expired_never_included` only if all of this is true for **every** node in your list:

1. The node answered every question.
2. Its solidified head has reached the first block whose parent is at or past the expiration.
3. All blocks from the start to that block were read, each follows the one before it, and none holds the transaction.
4. The nodes agree on the ID of that last block.

The start is the reference block inside the transaction, checked by its hash, or your `fromBlock`. An empty answer `{}` is never proof: a node that is behind gives the same answer. Any gap, 429, timeout or contradiction gives `unknown`. TronGrid without an API key answers 429 to quick calls, so give it a key or a slow `fetch` as in the example.

## Limits

- **Record used txids yourself.** The package keeps no state. Without your own unique index on the txid, one payment can be credited twice.
- **`ok` does not tell whose payment it was.** Everybody can read the txid of a payment on the chain and claim it, also an old one. Give each order its own address, or compare `from` with an address that the customer proved to own.
- **`unknown` can stay.** For example, the reference block was on a fork that lost. Then a person must look.
- **It trusts your nodes.** There is no guarantee against dishonest nodes. Use two that are run by different parties. One honest node in the list is enough to prevent a wrong `expired_never_included`.
- **TRX covers plain transfers only.** TRX sent inside a contract call gives `wrong_token`, even if you received it.
- **Several transfers in one transaction** to the same receiver are listed one by one, and their sum is compared.
- **One answer is about one transaction.** If you already built a second payment, check that one too.
- **A scan costs traffic.** It reads whole blocks from each node, one call per block. A transaction with 60 seconds to live needs 20 to 40 blocks, and two blocks we measured had 317 KB and 517 KB. The limit is `maxBlocks` (default 300). One with 24 hours to live spans about 28,800 blocks.
- **Old transactions:** the reference block is searched about 9 days back. For older ones, also give `fromBlock`.
- **Your own node:** the paths under `/walletsolidity` must be served from solidified data. In java-tron that is the solidity HTTP service, which has its own port. `not_final` also needs `/wallet/gettransactionbyid`.
- `evidence` and `error` hold the node URLs. If yours contain a key, do not log them.

## Tests

The release gate is a property test: over random block schedules, missed slots, lagging, failing and lying nodes, `safeToRebuild` is never true if the transaction is in the chain or can still get in. TypeScript and Python each have their own version of it, and both run the same recorded mainnet answers. Details, with the result of mutation testing: [TESTING.md](https://github.com/Tronergy/tron-tx-verdict/blob/main/TESTING.md).

## Why the usual checks fail

- **A successful broadcast is not a payment.** The node accepted the transaction, but no block has to include it. See java-tron issues [5607](https://github.com/tronprotocol/java-tron/issues/5607), [4312](https://github.com/tronprotocol/java-tron/issues/4312) and [2083](https://github.com/tronprotocol/java-tron/issues/2083).
- **"Not found" is not "failed".** The node may be behind, or the transaction may arrive in the next block.
- **A transaction in a block can have failed.** `OUT_OF_ENERGY` and `REVERT` transactions are in blocks too, and moved no tokens.
- **The name USDT means nothing.** In blocks 89120000 to 89121499 (23 December 2026) we found token transfers of 10 other contracts whose symbol is exactly `USDT`.
- **The call data is not the transfer.** Payments also come through `transferFrom` or other contracts. Only the `Transfer` log of the token contract counts.

## Who makes this

[Tronergy](https://tronergy.io) makes this package. We rent TRON energy. The package works fully without us and never calls our servers. It is not an official TRON or Tether project.

Renting energy does not change any answer here. It helps in one case: the sender has too little energy and too little TRX to pay for the call, which ends in `OUT_OF_ENERGY`. Energy is sold as 65,000 or 131,000 for one USDT transfer. It does not help if the `fee_limit` is too low, because the limit counts rented energy too ([source](https://github.com/tronprotocol/java-tron/blob/d0c6f76fc811345e82d0567b61f4528156345ab5/actuator/src/main/java/org/tron/core/actuator/VMActuator.java#L601-L622)). If you send a few transfers from a wallet that holds TRX, just let the network burn the fee.

More: [docs.tronergy.io](https://docs.tronergy.io) · [tron-usdt-fee](https://github.com/Tronergy/tron-usdt-fee), the cost of one USDT transfer.

## Licence

[MIT](https://github.com/Tronergy/tron-tx-verdict/blob/main/LICENSE)
