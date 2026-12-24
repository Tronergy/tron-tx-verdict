import { readFileSync, writeFileSync } from 'node:fs'
import { payoutVerdict, verifyPayment, type Fetch, type PaymentInput, type PayoutInput } from '../src/index.ts'

/** One file format for both languages: arguments, every node answer, and the result. */
export type Vector = {
  name: string
  call: 'payoutVerdict' | 'verifyPayment'
  args: Record<string, unknown>
  /** "<url> <request body>" to [HTTP status, index in texts]. No entry: the node is down. */
  answers: Record<string, [number, number]>
  expect: unknown
}
export type VectorFile = { source: string; texts: string[]; vectors: Vector[] }

const file = (name: string): URL => new URL(`../vectors/${name}.json`, import.meta.url)
export const load = (name: string): VectorFile => JSON.parse(readFileSync(file(name), 'utf8'))
export const save = (name: string, data: VectorFile): void => writeFileSync(file(name), serialize(data))
export const serialize = ({ source, texts, vectors }: VectorFile): string =>
  `{"source":${JSON.stringify(source)},"texts":[\n${texts.map((text) => JSON.stringify(text)).join(',\n')}\n],"vectors":[\n${vectors.map((vector) => JSON.stringify(vector)).join(',\n')}\n]}\n`

export const run = (call: Vector['call'], args: unknown, fetch: Fetch): Promise<unknown> =>
  call === 'payoutVerdict' ? payoutVerdict({ ...(args as PayoutInput), fetch }) : verifyPayment({ ...(args as PaymentInput), fetch })

export function replay(data: VectorFile, vector: Vector): Promise<unknown> {
  return run(vector.call, vector.args, async (url, init) => {
    const known = vector.answers[`${url} ${init.body}`]
    if (!known) throw new Error('down')
    return new Response(data.texts[known[1]], { status: known[0] })
  })
}

export class Recorder {
  readonly data: VectorFile
  private readonly index = new Map<string, number>()
  constructor(source: string) {
    this.data = { source, texts: [], vectors: [] }
  }
  async add(name: string, call: Vector['call'], args: object, makeFetch: (record: (key: string, response: [number, string]) => void) => Fetch): Promise<unknown> {
    const seen: [string, [number, string]][] = []
    const expect = await run(call, args, makeFetch((key, response) => void seen.push([key, response])))
    // verifyPayment returns at the first failed node. The calls to the others end a moment later.
    await new Promise((resolve) => setTimeout(resolve, 5))
    // Sorted, because the nodes are read at the same time and their order can change.
    seen.sort(([left], [right]) => (left < right ? -1 : 1))
    const answers = Object.fromEntries(seen.map(([key, [status, text]]): [string, [number, number]] => {
      if (!this.index.has(text)) this.index.set(text, this.data.texts.push(text) - 1)
      return [key, [status, this.index.get(text) as number]]
    }))
    this.data.vectors.push({ name, call, args: args as Vector['args'], answers, expect: JSON.parse(JSON.stringify(expect)) })
    return expect
  }
}
