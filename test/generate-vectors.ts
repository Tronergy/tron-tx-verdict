import * as fc from 'fast-check'
import { play, scenario } from './payout.model.ts'
import { paymentFetch, payments } from './payments.ts'
import { A, B, fetchFor, stories } from './scenarios.ts'
import { simFetch } from './sim.ts'
import { Recorder, save, type VectorFile } from './vectors.ts'

/** The simulated vectors. Random schedules come from a fixed seed. */
export async function generate(): Promise<VectorFile> {
  const recorder = new Recorder('simulated chain, made by test/generate-vectors.ts')
  for (const [, story] of stories) {
    await recorder.add(story.name, 'payoutVerdict', { nodes: [A, B], ...story.args }, (record) => fetchFor(story, record))
  }
  for (const [index, input] of (await fc.sample(scenario, { seed: 20261224, numRuns: 120 })).entries()) {
    const { args, nodes } = play(input, index % 3 === 0)
    await recorder.add(`random schedule ${index}`, 'payoutVerdict', args, (record) => simFetch(nodes, record))
  }
  for (const { name, args, nodes } of payments) {
    await recorder.add(name, 'verifyPayment', args, (record) => paymentFetch(nodes, record))
  }
  return recorder.data
}

if (import.meta.main) save('simulated', await generate())
