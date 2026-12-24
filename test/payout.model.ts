import * as fc from 'fast-check'
import { buildTx, Chain, simFetch, type Fault, type SimNode } from './sim.ts'

const T0 = 1_798_000_000_000
const START = 70_000

const faults = fc.constantFrom<Fault | undefined>(undefined, 'down', '429', '{}', 'bodyless', 'stale', 'garbage')

export const scenario = fc.record({
  gaps: fc.array(fc.oneof({ weight: 5, arbitrary: fc.constant(1) }, { weight: 1, arbitrary: fc.integer({ min: 2, max: 9 }) }), { minLength: 12, maxLength: 30 }),
  refIndex: fc.integer({ min: 0, max: 4 }),
  lifetime: fc.integer({ min: 1, max: 60_000 }),
  /** which of the blocks that may hold the transaction does; null: never included */
  included: fc.option(fc.nat(30), { nil: null, freq: 2 }),
  others: fc.boolean(),
  contractRet: fc.constantFrom('SUCCESS', 'OUT_OF_ENERGY'),
  form: fc.constantFrom('signedTx', 'signedTx+fromBlock', 'txid'),
  maxBlocks: fc.constantFrom(5, 300),
  nodes: fc.array(
    fc.record({
      lag: fc.oneof(fc.constant(0), fc.nat(20)),
      indexLag: fc.oneof(fc.constant(0), fc.constant(99)),
      faulty: fc.array(faults, { maxLength: 12 }),
      omits: fc.boolean(),
    }),
    { minLength: 1, maxLength: 3 },
  ),
})

type Scenario = typeof scenario extends fc.Arbitrary<infer T> ? T : never

export function play(input: Scenario, healthy = false) {
  const times = input.gaps.reduce<number[]>((all, gap) => [...all, (all.at(-1) as number) + gap * 3000], [T0])
  const real = new Chain()
  const liar = new Chain()
  let tx = buildTx({ expiration: 1 })
  let includedAt: number | null = null
  let allowed: number[] = []
  for (const [index, time] of times.entries()) {
    const filler = input.others ? [buildTx({ expiration: time + 60_000, amount: index + 1 })] : []
    const mine = includedAt === index ? [tx] : []
    const block = real.add(START + index, time, [...filler, ...mine])
    liar.add(START + index, time, filler)
    if (index === input.refIndex) {
      tx = buildTx({ expiration: time + input.lifetime, ref: block, contractRet: input.contractRet, amount: 999 })
      // Manager.validateCommon: expiration > time of the parent block
      allowed = times.flatMap((_, at) => (at > index && time + input.lifetime > (times[at - 1] as number) ? [at] : []))
      includedAt = input.included === null ? null : (allowed[input.included % allowed.length] ?? null)
    }
  }
  const last = START + times.length - 1
  const nodes: Record<string, SimNode> = {}
  input.nodes.forEach((node, index) => {
    const solid = healthy ? last : Math.max(START + input.refIndex, last - node.lag)
    let request = 0
    nodes[`http://node${index}`] = {
      // One honest node is enough, the first one: the others may hide the transaction.
      chain: !healthy && node.omits && index > 0 ? liar : real,
      solid,
      indexed: healthy ? solid : solid - node.indexLag,
      fault: () => (healthy ? undefined : node.faulty[request++]),
    }
  })
  const common = { nodes: Object.keys(nodes), maxBlocks: healthy ? 300 : input.maxBlocks }
  const fromBlock = START + input.refIndex
  const expiration = tx.raw_data.expiration
  const args =
    input.form === 'txid'
      ? { ...common, txid: tx.txID, expiration, fromBlock }
      : { ...common, signedTx: tx, ...(input.form === 'signedTx' ? {} : { fromBlock }) }
  const endKnown = times.some((time, index) => index < times.length - 1 && time >= expiration)
  return { args, nodes, included: includedAt !== null, endKnown, contractRet: input.contractRet }
}
