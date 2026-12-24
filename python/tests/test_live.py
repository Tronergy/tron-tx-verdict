"""Read-only, off by default: LIVE=1 pytest tests/test_live.py"""

import json
import os
import time

import pytest
from test_payout_property import build_tx

from tron_tx_verdict import payout_verdict, verify_payment
from tron_tx_verdict._node import _default_fetch

PUBLICNODE = "https://tron-rpc.publicnode.com"
TRONGRID = "https://api.trongrid.io"
NODES = [PUBLICNODE, TRONGRID]
pytestmark = pytest.mark.skipif(not os.environ.get("LIVE"), reason="LIVE is not set")


def paced(url, body):
    """TronGrid without a key: at most one call in 0.6 seconds. After a 429 it waits and asks again."""
    for _ in range(6):
        status, text = _default_fetch(url, body)
        if url.startswith(TRONGRID):
            time.sleep(0.6)
        if status != 429:
            break
        time.sleep(6)
    return status, text


def header(number=None):
    body = {"detail": False, **({"id_or_num": str(number)} if number else {})}
    answer = json.loads(paced(f"{PUBLICNODE}/walletsolidity/getblock", json.dumps(body))[1])
    raw = answer["block_header"]["raw_data"]
    return raw["number"], answer["blockID"], raw["timestamp"]


def test_never_broadcast_is_expired():
    number, block_id, block_time = header(header()[0] - 40)
    transaction = build_tx(block_time + 15_000, number, block_id, 7)
    result = payout_verdict(NODES, transaction, fetch=paced)
    assert result.verdict == "expired_never_included", result


def test_usdt_payment():
    result = verify_payment(
        NODES,
        "7add1c2ae7a1fd7f8c42bcbde096f73bec685da4f87db4238e71b29f1414580d",
        token="TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
        to="41138fe4cb9d87620ea90af738aa5dce00f84f8843",
        amount=20_000_000_000,
        fetch=paced,
    )
    assert result.reason == "ok", result
