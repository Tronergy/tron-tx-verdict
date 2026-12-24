"""The same vectors as the TypeScript package: every node answer and every result field must agree."""

import dataclasses
import json
import pathlib

import pytest

from tron_tx_verdict import payout_verdict, verify_payment

VECTORS = pathlib.Path(__file__).parents[2] / "vectors"
NAMES = {
    "signedTx": "signed_tx",
    "fromBlock": "from_block",
    "maxBlocks": "max_blocks",
    "from": "from_address",
    "safe_to_rebuild": "safeToRebuild",
    "solid_block": "solidBlock",
    "solid_time": "solidTime",
    "scanned_from": "scannedFrom",
    "scanned_to": "scannedTo",
    "log_index": "logIndex",
    "from_address": "from",
    "to_address": "to",
}
ALWAYS_PRESENT = {"solidBlock", "solidTime", "logIndex"}


def as_typescript(value):
    if isinstance(value, list):
        return [as_typescript(item) for item in value]
    if not isinstance(value, dict):
        return value
    renamed = {NAMES.get(key, key): as_typescript(item) for key, item in value.items()}
    return {key: item for key, item in renamed.items() if item is not None or key in ALWAYS_PRESENT}


def cases():
    for path in sorted(VECTORS.glob("*.json")):
        data = json.loads(path.read_text())
        for vector in data["vectors"]:
            yield pytest.param(data["texts"], vector, id=f"{path.stem}: {vector['name']}")


@pytest.mark.parametrize("texts,vector", list(cases()))
def test_same_result_as_typescript(texts, vector):
    def fetch(url, body):
        known = vector["answers"].get(f"{url} {body}")
        if known is None:
            raise OSError("down")
        return known[0], texts[known[1]]

    call = {"payoutVerdict": payout_verdict, "verifyPayment": verify_payment}[vector["call"]]
    arguments = {NAMES.get(key, key): value for key, value in vector["args"].items()}
    assert as_typescript(dataclasses.asdict(call(**arguments, fetch=fetch))) == vector["expect"]
