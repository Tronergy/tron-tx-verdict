import time

import requests
from tron_tx_verdict import payout_verdict, verify_payment

NODES = ["https://tron-rpc.publicnode.com", "https://api.trongrid.io"]


# Optional. TronGrid refuses quick calls without an API key, so this fetch waits between them.
def slow_fetch(url, body):
    if "trongrid" in url:
        time.sleep(1)
    answer = requests.post(url, data=body, headers={"content-type": "application/json"}, timeout=15)
    return answer.status_code, answer.text


# Deposit: is this transaction really 20,000 USDT to this address?
payment = verify_payment(
    NODES,
    "7add1c2ae7a1fd7f8c42bcbde096f73bec685da4f87db4238e71b29f1414580d",
    token="TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
    to="TBkeDcexBphUUSU6y4DnZsY4MpdeKJnTJN",
    amount=20_000_000_000,
    fetch=slow_fetch,
)
print(payment.ok, payment.reason, payment.received)

# Payout: this one ran out of energy. Is it final, and may I build a new one?
payout = payout_verdict(
    NODES,
    txid="5a801d8d6967834569c5ffd26c9586062e2590e1a91e37083492e1f494fe8fad",
    expiration=1798122087000,
    from_block=89149000,
    fetch=slow_fetch,
)
print(payout.verdict, payout.safe_to_rebuild)
print(payout.reason)
