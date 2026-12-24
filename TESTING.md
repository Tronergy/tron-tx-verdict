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

StrykerJS changed the TypeScript source in 1,001 ways on 24 December 2026. The tests found 977 (97.6 %). The other 24:

| Survivors | Why no test can or needs to find them |
| --- | --- |
| 8 default values in `codec.ts`, `node.ts` and `payout.ts` | The other value ends in the same branch, for example any text that is not hex |
| 2 parts of the answer for an unclear result | Everything that is not `success` or `failed` is treated the same |
| 4 parts of address patterns | The checksum, or the comparison with the receiver, refuses the same addresses |
| 2 checks of `candidate > 0` | Block 0 or a negative number gives the same `unknown` |
| 3 `instanceof NodeError` checks | They only pass on bugs in this package, and no input causes one |
| 5 type checks, early exits and texts in front of code that refuses the same input | Same result |

The Python code is a port. It is tested by the vectors and its own property test, not by mutation.

## One-off checks of the second review

Made on 24 December 2026, before the first release. The scripts are not in the repository.

- 400,000 random `TransferContract` encodings, also broken ones, read by this package and by protobuf-java 3.25.8, the version in java-tron 4.8.3. The review found that Java cuts a field tag to 32 bits, so a sender could show this package a higher TRX amount than the chain paid. Such transactions are now refused, and in this comparison no transaction showed another sender, another receiver or a higher amount.
- 16,480 recorded answers with random changes: TypeScript and Python gave the same result each time, and no change turned another answer into `ok` or `expired_never_included`.
- 12 failure stories against [tron-mock-node](https://github.com/Tronergy/tron-mock-node) over HTTP, in both languages.
- 36 fresh mainnet cases on PublicNode, compared with values read from the blocks and logs by a separate script.

## One-off checks of the third review

Made on 24 December 2026, also before the first release. The scripts are not in the repository.

- 810,000 random or broken `raw_data` encodings, read by both languages and by protobuf-java 3.25.8 with the `Tron.proto` of java-tron 4.8.3. TypeScript and Python gave the same result each time. If protobuf-java read a valid transfer with an amount above 0 that it writes back as the same bytes, this package showed the same transfer or refused it.
- Two defects were found and fixed. A known field number with another wire type hid the real value, so a real TRX payment got `too_little`, `wrong_token` or `node_unavailable`. A transaction with 80,000 repeated fields blocked Node.js for 11 seconds or more.
- One difference is left. Protobuf-java can read an amount written with 10 bytes as negative, and this package reads it as positive. It cannot be in a block, because java-tron refuses a transfer with an amount of 0 or less.
- 5,586 mainnet transactions from 14 blocks on PublicNode: none was refused, and 1,692 TRX transfers and 1,154 USDT payments gave `ok`.
- Mutation testing again for the changed `codec.ts`: 201 changes, 191 found. The other 10 change no answer about a transaction that can be in a block.
