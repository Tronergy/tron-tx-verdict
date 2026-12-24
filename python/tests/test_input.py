import http.server
import threading

import pytest

from tron_tx_verdict import payout_verdict, verify_payment

NODE = ["http://node"]
TXID = "ab" * 32
USDT = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t"


def no_request(url, body):
    raise AssertionError("no request expected")


@pytest.mark.parametrize(
    "change,message",
    [
        ({"nodes": []}, "list of http"),
        ({"nodes": "http://node"}, "list of http"),
        ({"nodes": ["api.trongrid.io"]}, "list of http"),
        ({"nodes": ["http://node", "http://node/"]}, "twice"),
        ({"max_blocks": 0}, "max_blocks"),
        ({"from_block": 0}, "from_block"),
        ({"from_block": True}, "from_block"),
        ({"from_block": None}, "from_block is required"),
        ({"expiration": None}, "expiration"),
        ({"expiration": 1.5}, "expiration"),
        ({"txid": "abcd"}, "txid"),
        ({"signed_tx": {"raw_data_hex": "4001"}}, "not both"),
        ({"signed_tx": {}, "txid": None, "expiration": None}, "raw_data_hex"),
        ({"signed_tx": {"raw_data_hex": "4001"}, "txid": None, "expiration": None}, "one contract"),
        ({"signed_tx": {"raw_data_hex": "0aff"}, "txid": None, "expiration": None}, "not a TRON transaction"),
        ({"signed_tx": {"raw_data_hex": "40ff"}, "txid": None, "expiration": None}, "not a TRON transaction"),
        ({"signed_tx": {"raw_data_hex": "0d01"}, "txid": None, "expiration": None}, "not a TRON transaction"),
        ({"signed_tx": {"raw_data_hex": "7d0400000000"}, "txid": None, "expiration": None}, "not a TRON transaction"),
        ({"signed_tx": {"raw_data_hex": "0001"}, "txid": None, "expiration": None}, "not a TRON transaction"),
    ],
)
def test_payout_input(change, message):
    arguments = {"nodes": NODE, "txid": TXID, "expiration": 5, "from_block": 5, "fetch": no_request, **change}
    with pytest.raises(TypeError, match=message):
        payout_verdict(**arguments)


@pytest.mark.parametrize(
    "change,message",
    [
        ({"amount": 1.0}, "amount"),
        ({"amount": True}, "amount"),
        ({"amount": 0}, "amount"),
        ({"amount": -1}, "amount"),
        ({"amount": "1.5"}, "amount"),
        ({"amount": "١"}, "amount"),
        ({"token": "USDT"}, "token is not"),
        ({"to": USDT[:-1] + "u"}, "to is not"),
        ({"to": "TZJozAg1ruapycCicgz31GxvYJ1G1qELV7"}, "to is not"),
        ({"from_address": ""}, "from_address is not"),
    ],
)
def test_payment_input(change, message):
    arguments = {"nodes": NODE, "txid": TXID, "token": USDT, "to": USDT, "amount": 1, "fetch": no_request, **change}
    with pytest.raises(TypeError, match=message):
        verify_payment(**arguments)


@pytest.mark.parametrize("text", ["[" * 200_000, '{"a":' * 200_000, "9" * 6000, '{"Error":"合约错误 ❌"}', "\ufeff{}", ""])
def test_nonsense_from_a_node_never_raises(text):
    def nonsense(url, body):
        return 200, text

    assert payout_verdict(NODE, txid=TXID, expiration=5, from_block=5, fetch=nonsense).verdict == "unknown"
    assert verify_payment(NODE, TXID, USDT, USDT, 1, fetch=nonsense).reason == "node_unavailable"


def test_default_fetch_over_real_http():
    seen = []

    class Handler(http.server.BaseHTTPRequestHandler):
        status = 200

        def do_POST(self):
            seen.append((self.path, self.rfile.read(int(self.headers["content-length"])).decode()))
            self.send_response(self.status)
            self.end_headers()
            self.wfile.write(b"{}")

        def log_message(self, *_):
            pass

    server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    node = f"http://127.0.0.1:{server.server_port}"
    payment = {"nodes": [node], "txid": TXID, "token": USDT, "to": USDT, "amount": 1}
    assert verify_payment(**payment).reason == "not_found"
    assert seen[0] == ("/walletsolidity/gettransactionbyid", '{"value":"' + TXID + '"}')
    Handler.status = 429
    result = payout_verdict([node], txid=TXID, expiration=5, from_block=5)
    assert (result.verdict, result.evidence[0].error) == ("unknown", "HTTP 429")
    server.shutdown()
    server.server_close()
    assert verify_payment(**payment).reason == "node_unavailable"
    closed = payout_verdict([node], txid=TXID, expiration=5, from_block=5)
    assert closed.verdict == "unknown"
    assert closed.evidence[0].error.startswith("no answer: ")
