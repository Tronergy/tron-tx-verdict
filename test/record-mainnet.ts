import { pacedFetch, PUBLICNODE, TRONGRID } from './live-nodes.ts'
import { mainnetPayments, mainnetPayouts } from './mainnet.ts'
import { Recorder, save } from './vectors.ts'

/** Records real answers of two public nodes. Read-only. Run by hand: node test/record-mainnet.ts */
const recorder = new Recorder(`TRON mainnet, ${PUBLICNODE} and ${TRONGRID}, recorded ${new Date().toISOString()}`)
const nodes = [PUBLICNODE, TRONGRID]
for (const { name, args } of mainnetPayments) {
  console.log(name, await recorder.add(name, 'verifyPayment', { nodes, ...args }, pacedFetch))
}
for (const { name, args } of mainnetPayouts) {
  console.log(name, await recorder.add(name, 'payoutVerdict', { nodes, ...args }, pacedFetch))
}
save('mainnet', recorder.data)
