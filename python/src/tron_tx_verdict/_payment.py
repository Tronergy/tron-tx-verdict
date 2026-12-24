import re
from dataclasses import dataclass, field
from typing import Any, Callable, List, Optional, Sequence, Tuple, TypeVar, Union

from ._codec import format_address, parse_address, parse_txid
from ._node import Fetch, Included, NodeError, NodeReader, check_nodes, is_whole

#: keccak256("Transfer(address,address,uint256)")
_TRANSFER_TOPIC = "ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"


@dataclass(frozen=True)
class Transfer:
    #: None for a TRX transfer
    log_index: Optional[int]
    from_address: str
    to_address: str
    amount: str


@dataclass(frozen=True)
class PaymentResult:
    ok: bool
    #: ok, not_found, not_final, reverted, wrong_token, wrong_receiver, wrong_sender, too_little,
    #: too_much or node_unavailable
    reason: str
    #: Sum of ``transfers`` in the smallest unit. Set when the transaction is final and succeeded.
    received: Optional[str] = None
    #: Only the transfers that match token, receiver and, if given, sender.
    transfers: List[Transfer] = field(default_factory=list)
    #: Only with node_unavailable: which node failed and why, or that the nodes disagree.
    error: Optional[str] = None


_Payment = Tuple[Optional[int], str, str, int]
_Answer = Union[str, List[_Payment]]
_T = TypeVar("_T")


def verify_payment(
    nodes: Sequence[str],
    txid: str,
    token: str,
    to: str,
    amount: Union[int, str],
    from_address: Optional[str] = None,
    *,
    fetch: Optional[Fetch] = None,
) -> PaymentResult:
    """Is this transaction exactly the payment you expect?

    ``token`` is "TRX" or the address of the token contract, ``amount`` is in the smallest unit.
    """
    readers = [NodeReader(url, fetch) for url in check_nodes(nodes)]
    txid = parse_txid(txid)
    token_hex = None if token == "TRX" else parse_address(token, "token")
    receiver = parse_address(to, "to")
    sender = None if from_address is None else parse_address(from_address, "from_address")
    expected = _parse_amount(amount)

    try:
        answer = _agree(readers, txid, token_hex)
    except NodeError as error:
        return PaymentResult(False, "node_unavailable", error=str(error))
    if isinstance(answer, str):
        return PaymentResult(False, "not_found" if answer == "absent" else answer)

    to_receiver = [payment for payment in answer if payment[2] == receiver]
    matching = [payment for payment in to_receiver if sender is None or payment[1] == sender]
    received = sum(payment[3] for payment in matching)
    if not answer:
        reason = "wrong_token"
    elif not to_receiver:
        reason = "wrong_receiver"
    elif not matching:
        reason = "wrong_sender"
    elif received < expected:
        reason = "too_little"
    elif received > expected:
        reason = "too_much"
    else:
        reason = "ok"
    transfers = [Transfer(index, format_address(a), format_address(b), str(value)) for index, a, b, value in matching]
    return PaymentResult(reason == "ok", reason, str(received), transfers)


def _parse_amount(value: Any) -> int:
    amount = int(value) if isinstance(value, str) and re.fullmatch(r"[0-9]+", value) else value
    if not is_whole(amount) or amount <= 0:
        raise TypeError("amount must be a positive int or a string of digits, in the smallest unit")
    return int(amount)


def _agree(readers: List[NodeReader], txid: str, token: Optional[str]) -> _Answer:
    """One answer for all nodes. A payment is accepted only if every node reports the same."""
    answers = _ask_all(readers, lambda reader: _read(reader, txid, token))
    if all(answer == "absent" for answer in answers):
        seen = _ask_all(readers, lambda reader: reader.has_unsolidified_transaction(txid))
        return "not_final" if any(seen) else "absent"
    if "absent" in answers or "not_final" in answers:
        return "not_final"
    if any(answer != answers[0] for answer in answers):
        raise NodeError("the nodes disagree")
    return answers[0]


def _ask_all(readers: List[NodeReader], ask: Callable[[NodeReader], _T]) -> List[_T]:
    answers = []
    for reader in readers:
        try:
            answers.append(ask(reader))
        except NodeError as error:
            raise NodeError(f"{reader.url}: {error}") from error
    return answers


def _read(reader: NodeReader, txid: str, token: Optional[str]) -> _Answer:
    found = reader.solid_transaction(txid)
    if not found:
        return "absent"
    if found.block > reader.solid_head().number:
        return "not_final"
    if found.outcome == "failed":
        return "reverted"
    if found.outcome != "success":
        raise NodeError("the result of the transaction is unclear")
    if token is None:
        return [(None, *found.raw.trx_transfer)] if found.raw.trx_transfer else []
    return _token_payments(found, token)


def _token_payments(found: Included, token: str) -> List[_Payment]:
    payments: List[_Payment] = []
    for index, log in enumerate(found.logs):
        if log.address != token or len(log.topics) != 3 or log.topics[0] != _TRANSFER_TOPIC:
            continue
        if re.fullmatch(r"[0-9a-fA-F]{64}", log.data):
            payments.append((index, log.topics[1][-40:], log.topics[2][-40:], int(log.data, 16)))
    return payments
