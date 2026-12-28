# tron-tx-verdict

[English](README.md) | 简体中文 | [Русский](README.ru.md)

**TRON 广播成功了，但在任何区块里都查不到这笔交易，可以重新发送吗？** 反过来：**这笔 USDT（TRC-20）交易确实存在，但钱真的到账了吗？**

程序经常在这两个问题上判断错误，结果重复付款，或者给没有到账的充值入账。这个库读取公共 TRON 节点，给出一个明确的结论。只要有疑问，结论就是 `unknown`。

- `payoutVerdict`：第一笔付款是已经最终确认、仍可能上链，还是永远不会上链？
- `verifyPayment`：这笔交易是不是你等的那笔付款？

一种常见情况：交易已经在区块里，但以 `OUT_OF_ENERGY` 失败。这时 USDT 没有转出，燃烧的 TRX 也不会退回。2026 年 12 月，接收地址已有 USDT 时，一笔 USDT 转账需要 64,285 能量；没有 USDT 时需要 130,285 能量。没有能量就要燃烧 6.4285 或 13.0285 TRX，带宽最多再燃烧 0.345 TRX。重新付款之前，先检查发送地址的资源够不够。`npx tron-usdt-fee 接收地址` 会向公共节点查询所需能量。

本库只读：不能签名、不能广播，也不保管密钥。不需要 API 密钥，没有运行时依赖。

## 安装

```sh
# Node.js 22 或更新版本
npm install tron-tx-verdict

# Python 3.9 或更新版本
pip install tron-tx-verdict
```

两个版本的结果相同。Python 的函数名见 [Python README](python/README.md)（英文）。

## 示例

下面是两笔真实的主网交易。保存为 `example.mjs`，然后运行 `node example.mjs`。

```js
import { payoutVerdict, verifyPayment } from 'tron-tx-verdict'

const nodes = ['https://tron-rpc.publicnode.com', 'https://api.trongrid.io']

// 没有 API 密钥时，TronGrid 会拒绝过快的请求，所以这里在两次请求之间等待。
let last = Promise.resolve()
const slowFetch = async (url, init) => {
  if (!url.includes('trongrid')) return fetch(url, init)
  const turn = last
  last = turn.then(() => new Promise((resolve) => setTimeout(resolve, 1000)))
  await turn
  return fetch(url, { ...init, signal: AbortSignal.timeout(15_000) })
}

// 充值：这笔交易真的向这个地址转了 20,000 USDT 吗？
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

// 付款：这笔交易能量不足。它是最终结果吗？可以构造新交易吗？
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

输出：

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

## 付款：什么时候可以重新付？

第一次广播**之前**，先保存已签名的交易。不保存的话，事后谁也说不清当时发送了什么。

```js
await db.save(payoutId, signedTx)            // 先保存
await tronWeb.trx.sendRawTransaction(signedTx) // 再广播；响应可能丢失

// 之后定期检查，例如每 30 秒一次：
const { verdict, safeToRebuild, reason } = await payoutVerdict({ nodes, signedTx })
if (verdict === 'confirmed_success') markPaid(payoutId)
else if (safeToRebuild) buildNewPayment(payoutId)
else if (verdict === 'confirmed_failed') askAPerson(payoutId, reason)
// pending 和 unknown：什么都不做，稍后再查
```

| `verdict` | 含义 | `safeToRebuild` |
| --- | --- | --- |
| `confirmed_success` | 已在固化区块中，执行成功 | false |
| `confirmed_failed` | 已在固化区块中，执行失败。这是最终结果，是否重新付款由你决定 | false |
| `pending` | 仍可能上链，或者还没有最终确认。稍后再查 | false |
| `expired_never_included` | 不在任何区块中，以后也不可能上链 | **true** |
| `unknown` | 有节点出错，或者节点之间不一致。`evidence` 说明是哪个节点、什么原因。稍后再查 | false |

**没有保存已签名的交易？** 用 `txid`、`expiration`（毫秒）和 `fromBlock` 代替 `signedTx`。`fromBlock` 是第一次广播之前保存的**固化**区块高度（`/walletsolidity/getnowblock`）。这里不能用 `/wallet` 的最新区块，因为它还可能被替换。如果 `fromBlock` 太高，包含这笔付款的区块就不会被读取，所以千万不要猜。

txid 由 `raw_data_hex` 计算得出。如果对象里的 `txID` 或 `raw_data.expiration` 与它不符，结论是 `unknown`，因为 `/wallet/broadcasttransaction` 用 `raw_data` 构造交易，会忽略这段十六进制。

## 充值：这笔交易付给我了吗？

`verifyPayment({ nodes, txid, token, to, amount, from? })`

- `token`：`'TRX'` 或代币合约地址。USDT 是 `TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t`。
- `amount`：最小单位，用字符串或 `bigint`。1 USDT 是 `'1000000'`。不接受 JavaScript 的 number，因为超过 2^53 会丢失精度。
- 地址格式：`T...`、`41...` 或 `0x...`。

| `reason` | 含义 |
| --- | --- |
| `ok` | 已最终确认，执行成功，金额完全一致 |
| `not_found` | 现在没有节点知道这笔交易，以后仍可能出现 |
| `not_final` | 还没有在每个节点上都进入固化区块。稍后再查 |
| `reverted` | 执行失败，没有付款 |
| `wrong_token` | 交易里没有这种代币的转账 |
| `wrong_receiver`、`wrong_sender` | 代币转了，但地址不对 |
| `too_little`、`too_much` | 金额不符，实际金额见 `received` |
| `node_unavailable` | 节点出错、返回不明确，或者节点之间不一致。`error` 说明是哪个节点、什么原因。稍后再查 |

`transfers` 只包含代币、接收地址和发送地址都符合的转账，`received` 是它们的总和。

## 选项

- `nodes`：每个节点都会查询。只有全部节点一致，付款才是 `ok`，或者交易才是 `expired_never_included`。如果其他节点离线或落后，`confirmed_...` 有一个节点确认就够了。
- `fetch`：你自己的请求函数，用来加 API 密钥，或在请求之间等待：

```js
const withKey = (url, init) =>
  fetch(url, url.includes('trongrid') ? { ...init, headers: { ...init.headers, 'TRON-PRO-API-KEY': key } } : init)
```

- `maxBlocks`（只用于 `payoutVerdict`）：每个节点最多读取多少个区块，默认 300。

参数错误会在发出请求之前抛出 `TypeError`。节点问题不会抛出异常。

## 怎样证明 `expired_never_included`

只有交易的过期时间晚于父区块时间，TRON 节点才会把它放进区块（[Manager.validateCommon](https://github.com/tronprotocol/java-tron/blob/d0c6f76fc811345e82d0567b61f4528156345ab5/framework/src/main/java/org/tron/core/db/Manager.java#L829-L862)）。主网上已启用的 `checkExpiration(getNextBlockSlotTime())` 更严格。出块有空缺时，一个区块的时间可以*晚于*过期时间，却仍然包含这笔交易。所以“过期时间再加几秒”证明不了什么。

只有列表中的**每个**节点都满足下面的条件，结论才是 `expired_never_included`：

1. 节点回答了所有请求。
2. 它的固化高度已经到达第一个“父区块时间不早于过期时间”的区块。
3. 从起点到这个区块，所有区块都已读取，前后相连，而且都不包含这笔交易。
4. 各节点最后一个区块的 ID 相同。

起点是交易里的引用区块（会核对哈希），或者你给出的 `fromBlock`。空响应 `{}` 不能作为证据：落后的节点也会这样返回。只要有缺口、429、超时或矛盾，结论就是 `unknown`。没有 API 密钥时，TronGrid 会对过快的请求返回 429，所以请使用密钥，或像示例那样放慢 `fetch`。

## 限制

- **要自己记录已使用的 txid。** 本库不保存任何状态。如果没有给 txid 加唯一索引，同一笔付款可能入账两次。
- **`ok` 不说明这是谁付的。** 任何人都能在链上看到 txid，并声称是自己付的，旧交易也一样。请给每个订单分配独立的接收地址，或者把 `from` 与客户已证明属于自己的地址比较。
- **`unknown` 可能一直存在。** 例如引用区块在被放弃的分叉上。这时需要人工检查。
- **它信任你的节点。** 节点作假时没有保证。请使用由不同机构运行的两个节点。列表里只要有一个诚实的节点，就能避免错误的 `expired_never_included`。
- **TRX 只支持普通转账。** 合约调用里转出的 TRX 会得到 `wrong_token`，即使你确实收到了。
- **一笔交易里有多笔转账** 付给同一个接收地址时，会逐笔列出，并比较总和。
- **一次只判断一笔交易。** 如果已经构造了第二笔付款，也要检查那一笔。
- **扫描会消耗流量。** 它从每个节点读取完整区块，每个区块一次请求。有效期 60 秒的交易需要读 20 到 40 个区块，我们测过的两个区块分别是 317 KB 和 517 KB。有效期 24 小时的交易约跨 28,800 个区块。
- **较早的交易：** 引用区块只往前查大约 9 天。更早的交易还要给出 `fromBlock`。
- **自建节点：** `/walletsolidity` 下的路径必须提供固化数据。在 java-tron 里，这是单独端口上的 solidity HTTP 服务。判断 `not_final` 还需要 `/wallet/gettransactionbyid`。
- `evidence` 和 `error` 里有节点 URL。如果 URL 里带密钥，不要写进日志。

## 测试

发布前必须通过性质测试：在随机的出块时间、空缺、落后、出错和作假的节点下，只要交易在链上或仍可能上链，`safeToRebuild` 就绝不能为 true。TypeScript 和 Python 各有一套，并使用同一批录制的主网响应。细节和变异测试结果见 [TESTING.md](TESTING.md)（英文）。

## 常见做法为什么会出错

- **广播成功不等于付款成功。** 节点接受了交易，但没有区块必须收录它。见 java-tron issue [5607](https://github.com/tronprotocol/java-tron/issues/5607)、[4312](https://github.com/tronprotocol/java-tron/issues/4312) 和 [2083](https://github.com/tronprotocol/java-tron/issues/2083)。
- **“查不到”不等于“失败”。** 节点可能落后，交易也可能在下一个区块里出现。
- **在区块里的交易也可能失败。** `OUT_OF_ENERGY` 和 `REVERT` 的交易同样会进入区块，但没有转移代币。
- **代币叫 USDT 说明不了什么。** 在区块 89120000 到 89121499（2026 年 12 月 23 日）中，我们发现另外 10 个合约的代币符号也正好是 `USDT`。
- **调用数据不等于转账结果。** 付款也可能通过 `transferFrom` 或其他合约完成。只有代币合约的 `Transfer` 日志算数。

## 开发者

由 [Tronergy](https://tronergy.io/zh/) 开发，我们提供 TRON 能量租用服务。本库不依赖我们，也不会访问我们的服务器。它不是 TRON 或 Tether 的官方项目。

租用能量不会改变这里的任何结论。它只在一种情况下有用：发送地址的能量太少，TRX 也不够支付合约调用，最后以 `OUT_OF_ENERGY` 失败。一笔 USDT 转账对应 65,000 或 131,000 能量。如果是 `fee_limit` 太低，租用能量没有用，因为租来的能量也计入这个上限（[源码](https://github.com/tronprotocol/java-tron/blob/d0c6f76fc811345e82d0567b61f4528156345ab5/actuator/src/main/java/org/tron/core/actuator/VMActuator.java#L601-L622)）。如果钱包里有 TRX，而且只是偶尔转几笔，让网络直接燃烧 TRX 就好。

更多：[监听 USDT 充值](https://docs.tronergy.io/zh/docs/guides/usdt-deposits) · [tron-usdt-fee](https://github.com/Tronergy/tron-usdt-fee/blob/main/README.zh-CN.md)，一笔 USDT 转账要花多少手续费 · [tron-error-explainer](https://github.com/Tronergy/tron-error-explainer/blob/main/README.zh-CN.md)，TRON 报错是什么意思

## 许可证

[MIT](LICENSE)。本页译自[英文版](README.md)，如有出入，以英文版为准。
