import type { Fetch } from '../src/index.ts'

export const PUBLICNODE = 'https://tron-rpc.publicnode.com'
export const TRONGRID = 'https://api.trongrid.io'

let queue = Promise.resolve()
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** One TronGrid call at a time, at least 0.6 seconds apart. After a 429 it waits and asks again. */
export function pacedFetch(record?: (key: string, response: [number, string]) => void): Fetch {
  return async (url, init) => {
    const { signal: _started, ...rest } = init
    const call = async (): Promise<[number, string]> => {
      const response = await fetch(url, rest)
      return [response.status, await response.text()]
    }
    const paced = async (): Promise<[number, string]> => {
      for (let tries = 1; ; tries++) {
        const answer = await call()
        await sleep(600)
        if (answer[0] !== 429 || tries === 6) return answer
        await sleep(6000)
      }
    }
    const turn = url.startsWith(TRONGRID) ? queue.then(paced) : call()
    if (url.startsWith(TRONGRID)) queue = turn.then(() => undefined, () => undefined)
    const answer = await turn
    record?.(`${url} ${init.body}`, answer)
    return new Response(answer[1], { status: answer[0] })
  }
}
