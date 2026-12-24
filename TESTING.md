# Testing

```sh
npm ci
npm test                          # TypeScript
npm run test:live                 # two public nodes, read-only, at most one TronGrid call in 0.6 s
npm run mutation                  # about 7 minutes
npm run vectors                   # after a change of behaviour; review the diff
cd python && python -m pip install . pytest hypothesis mypy
python -m pytest                  # Python, with the same vectors
LIVE=1 python -m pytest tests/test_live.py
```

## What is tested

- **Release gate** (`test/payout.property.test.ts`, `python/tests/test_payout_property.py`): random block schedules with missed slots, one to three nodes that lag, fail, send empty or cut answers or hide the transaction, with at least one honest node. `safeToRebuild` must never be true if the transaction is in the chain or can still get in. Before a release, run both with `PROPERTY_RUNS=50000`.
- **Failure stories** (`test/scenarios.ts`): timeout after the node accepted it, accepted then dropped, DUP after a refusal, lagging node, node down, `{}`, nodes that disagree, 429 inside a scan, and the exact edge of the expiration with missed slots.
- **Vectors** (`vectors/`): every node answer and every result, replayed in both languages. `simulated.json` comes from the simulated chain in `test/sim.ts`. `mainnet.json` holds real answers of two public nodes, recorded by `test/record-mainnet.ts`. The expected results in `test/mainnet.ts` were read from the chain by hand.
- **Wrong arguments, addresses and default HTTP** in both languages.

## Mutation testing

StrykerJS changed the TypeScript source in 960 ways on 24 December 2026. The tests found 934 (97.3 %). One of the 26 survivors was a real gap, a node URL with text before `http://`, and got a test. The other 25:

| Survivors | Why no test can or needs to find them |
| --- | --- |
| 6 texts of node errors in `node.ts` and `payment.ts` | `verifyPayment` answers `node_unavailable` and does not show the text |
| 7 default values (`codec.ts` 17 and 110, `node.ts` 156, 161 and 169, `payout.ts` 185) | The other value ends in the same branch, for example any text that is not hex |
| 3 parts of the `T...` address pattern | The checksum refuses the same addresses |
| 2 checks of `candidate > 0` | Block 0 or a negative number gives the same `unknown` |
| 2 `instanceof NodeError` checks | They only pass on bugs in this package, and no input causes one |
| 5 type checks and early exits in front of a check that refuses the same input | Same result |

The Python code is a port. It is tested by the vectors and its own property test, not by mutation.
