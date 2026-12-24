"""Release gate, written separately from the TypeScript one, with its own small chain."""

import hashlib
import json
import os

from hypothesis import given, settings
from hypothesis import strategies as st

from tron_tx_verdict import payout_verdict

T0 = 1_798_000_000_000
START = 70_000
FAULTS = st.lists(st.sampled_from([None, "down", "429", "{}", "bodyless", "stale"]), max_size=12)


def varint(value):
    out = bytearray()
    while value > 127:
        out.append(value & 127 | 128)
        value >>= 7
    return bytes(out + bytes([value]))


def integer(field, value):
    return varint(field * 8) + varint(value)


def data(field, value):
    return varint(field * 8 + 2) + varint(len(value)) + value


def build_tx(expiration, number, block_id, amount):
    transfer = data(1, b"\x41" + b"\xaa" * 20) + data(2, b"\x41" + b"\xbb" * 20) + integer(3, amount)
    contract = integer(1, 1) + data(2, data(2, transfer))
    reference = data(1, number.to_bytes(8, "big")[-2:]) + data(4, bytes.fromhex(block_id)[8:16])
    raw = reference + integer(8, expiration) + data(11, contract)
    return {"txID": hashlib.sha256(raw).hexdigest(), "raw_data_hex": raw.hex(), "ret": [{"contractRet": "SUCCESS"}]}


class Node:
    def __init__(self, blocks, solid, indexed, faults):
        self.blocks, self.solid, self.indexed, self.faults = blocks, solid, indexed, iter(faults)

    def answer(self, path, body):
        fault = next(self.faults, None)
        if fault == "down":
            raise OSError("down")
        if fault == "429":
            return 429, ""
        if fault == "{}":
            return 200, "{}"
        solid = self.solid - (3 if fault == "stale" else 0)
        if "transaction" in path:
            for number, _, txs in self.blocks[: max(0, self.indexed + 1)]:
                for tx in txs:
                    if tx["txID"] == body["value"]:
                        info = {"id": tx["txID"], "blockNumber": number, "receipt": {}}
                        return 200, json.dumps(info if "info" in path else tx)
            return 200, "{}"
        index = int(body.get("num") or body.get("id_or_num") or START + solid) - START
        if not 0 <= index <= solid:
            return 200, "{}"
        _, block, txs = self.blocks[index]
        with_txs = path.endswith("getblockbynum") and txs and fault != "bodyless"
        return 200, json.dumps({**block, "transactions": txs} if with_txs else block)


@st.composite
def scenarios(draw):
    gaps = draw(st.lists(st.sampled_from([1, 1, 1, 1, 2, 5, 9]), min_size=10, max_size=25))
    lifetime = draw(st.integers(1, 60_000))
    times = [T0]
    for gap in gaps:
        times.append(times[-1] + gap * 3000)
    expiration = T0 + lifetime
    allowed = [index for index in range(1, len(times)) if times[index - 1] < expiration]
    included = draw(st.one_of(st.none(), st.sampled_from(allowed)))
    chains, tx = [], None
    for hidden in (False, True):
        blocks, parent = [], "0" * 64
        for index, time in enumerate(times):
            txs = [tx] if index == included and not hidden else []
            digest = hashlib.sha256(f"{parent}{time}{len(txs)}".encode()).hexdigest()
            block_id = f"{START + index:016x}{digest[16:]}"
            header = {"number": START + index, "timestamp": time, "parentHash": parent}
            header["txTrieRoot"] = digest if txs else "0" * 64
            blocks.append((START + index, {"blockID": block_id, "block_header": {"raw_data": header}}, txs))
            parent = block_id
            tx = tx or build_tx(expiration, START, block_id, 7)
        chains.append(blocks)
    last = len(times) - 1
    nodes = {}
    for index in range(draw(st.integers(1, 3))):
        solid = max(0, last - draw(st.one_of(st.just(0), st.integers(0, 20))))
        indexed = solid if draw(st.booleans()) else -1
        # One honest node is enough, the first one: the others may hide the transaction.
        chain = chains[1 if index and draw(st.booleans()) else 0]
        nodes[f"http://node{index}"] = Node(chain, solid, indexed, draw(st.one_of(st.just([]), FAULTS)))
    by_txid = {"txid": tx["txID"], "expiration": expiration, "from_block": START}
    arguments = draw(st.sampled_from([{"signed_tx": tx}, by_txid]))
    return nodes, arguments, included is not None, any(time >= expiration for time in times[:-1])


SAFE = []


@settings(max_examples=int(os.environ.get("PROPERTY_RUNS", "2000")), deadline=None)
@given(scenarios())
def check_gate(scenario):
    nodes, arguments, included, end_is_known = scenario

    def fetch(url, body):
        node, _, path = url.partition("/wallet")
        return nodes[node].answer(path, json.loads(body))

    result = payout_verdict(list(nodes), **arguments, fetch=fetch)
    assert result.safe_to_rebuild == (result.verdict == "expired_never_included")
    if result.safe_to_rebuild:
        SAFE.append(1)
        assert not included and end_is_known
    if result.verdict == "confirmed_success":
        assert included


def test_release_gate_safe_to_rebuild_is_never_wrong():
    check_gate()
    assert len(SAFE) > 20, "the property was hardly tested"
