from dataclasses import dataclass, field
from typing import Any, List, Mapping, Optional, Sequence, Tuple

from ._codec import RawData, hash_raw_data, is_hex, parse_raw_data, parse_txid
from ._node import Fetch, Header, NodeError, NodeReader, check_nodes, is_whole

_REF_BLOCK_CYCLE = 65_536
_REF_BLOCK_CANDIDATES = 4
_FROM_BLOCK_TOO_LATE = "fromBlock is not older than the expiration"


@dataclass
class Evidence:
    node: str
    solid_block: Optional[int] = None
    solid_time: Optional[int] = None
    scanned_from: Optional[int] = None
    scanned_to: Optional[int] = None
    error: Optional[str] = None


@dataclass(frozen=True)
class PayoutVerdict:
    #: confirmed_success, confirmed_failed, pending, expired_never_included or unknown
    verdict: str
    #: True only for expired_never_included
    safe_to_rebuild: bool
    reason: str
    txid: str
    evidence: List[Evidence] = field(default_factory=list)


@dataclass(frozen=True)
class _Target:
    txid: str
    expiration: int
    from_block: Optional[int]
    max_blocks: int
    raw: Optional[RawData] = None


@dataclass(frozen=True)
class _Observation:
    kind: str
    evidence: Evidence
    block: int = 0
    outcome: str = ""
    code: str = ""
    end_id: str = ""


def payout_verdict(
    nodes: Sequence[str],
    signed_tx: Optional[Mapping[str, Any]] = None,
    *,
    txid: Optional[str] = None,
    expiration: Optional[int] = None,
    from_block: Optional[int] = None,
    max_blocks: int = 300,
    fetch: Optional[Fetch] = None,
) -> PayoutVerdict:
    """Is it safe to build a new payment after an unclear broadcast?

    Give ``signed_tx`` (only its raw_data_hex is trusted), or ``txid`` with ``expiration``
    in milliseconds and ``from_block``.
    """
    urls = check_nodes(nodes)
    target = _read_target(signed_tx, txid, expiration, from_block, max_blocks)
    if signed_tx is not None and not _is_consistent(signed_tx, target):
        reason = "txID or raw_data does not match raw_data_hex, so it is unclear what was broadcast"
        return _result("unknown", reason, target.txid, [])
    observations = [_observe(NodeReader(url, fetch), target) for url in urls]
    verdict, reason = _decide(observations)
    return _result(verdict, reason, target.txid, [observation.evidence for observation in observations])


def _result(verdict: str, reason: str, txid: str, evidence: List[Evidence]) -> PayoutVerdict:
    return PayoutVerdict(verdict, verdict == "expired_never_included", reason, txid, evidence)


def _is_positive(value: Any) -> bool:
    return is_whole(value) and value > 0


def _read_target(signed_tx: Any, txid: Any, expiration: Any, from_block: Any, max_blocks: Any) -> _Target:
    if not _is_positive(max_blocks):
        raise TypeError("max_blocks must be a positive whole number")
    if from_block is not None and not _is_positive(from_block):
        raise TypeError("from_block must be a positive whole number")
    if signed_tx is not None:
        if txid is not None or expiration is not None:
            raise TypeError("give signed_tx, or txid with expiration and from_block, not both")
        if not isinstance(signed_tx, Mapping) or not is_hex(signed_tx.get("raw_data_hex")):
            raise TypeError("signed_tx needs raw_data_hex")
        raw = parse_raw_data(signed_tx["raw_data_hex"])
        if not _is_positive(raw.expiration):
            raise TypeError("signed_tx has no expiration")
        return _Target(hash_raw_data(signed_tx["raw_data_hex"]), raw.expiration, from_block, max_blocks, raw)
    if not _is_positive(expiration):
        raise TypeError("expiration must be milliseconds since 1970")
    if from_block is None:
        raise TypeError("from_block is required with txid and expiration")
    return _Target(parse_txid(txid), expiration, from_block, max_blocks)


def _is_consistent(signed_tx: Mapping[str, Any], target: _Target) -> bool:
    """/wallet/broadcasttransaction builds the transaction from raw_data and ignores raw_data_hex."""
    tx_id, raw_data = signed_tx.get("txID"), signed_tx.get("raw_data")
    if tx_id is not None and str(tx_id).lower() != target.txid:
        return False
    return not isinstance(raw_data, Mapping) or raw_data.get("expiration") in (None, target.expiration)


def _observe(node: NodeReader, target: _Target) -> _Observation:
    evidence = Evidence(node.url)
    try:
        found = node.solid_transaction(target.txid)
        head = node.solid_head()
        evidence.solid_block = head.number
        evidence.solid_time = head.time
        if found:
            if found.block > head.number:
                return _Observation("pending", evidence)
            return _Observation("included", evidence, block=found.block, outcome=found.outcome, code=found.code)
        if head.time < target.expiration:
            return _Observation("pending", evidence)
        return _scan(node, target, head, evidence)
    except NodeError as error:
        evidence.error = str(error)
        return _Observation("error", evidence)


def _scan(node: NodeReader, target: _Target, head: Header, evidence: Evidence) -> _Observation:
    """Reads every block from the start to the end block.

    java-tron accepts a transaction in a block only if expiration > time of the parent block
    (Manager.validateCommon), so the end block is the first one whose parent is at or past the
    expiration. No later block can hold the transaction.
    """
    start = _find_start(node, target, head)
    previous: Optional[Header] = None
    for number in range(start, head.number + 1):
        if number - start >= target.max_blocks:
            raise NodeError("the range is longer than maxBlocks")
        block, txids = node.solid_block(number)
        if previous and block.parent_id != previous.id:
            raise NodeError(f"block {number} does not follow block {number - 1}")
        if number == target.from_block and block.time >= target.expiration:
            raise NodeError(_FROM_BLOCK_TOO_LATE)
        evidence.scanned_from = start
        evidence.scanned_to = number
        if target.txid in txids:
            return _Observation("unclear", evidence)
        if previous and previous.time >= target.expiration:
            return _Observation("absent", evidence, end_id=block.id)
        previous = block
    return _Observation("pending", evidence)


def _find_start(node: NodeReader, target: _Target, head: Header) -> int:
    if target.from_block is not None and target.from_block > head.number:
        raise NodeError(_FROM_BLOCK_TOO_LATE)
    if target.raw is None:
        return target.from_block or 0
    newest = min(head.number, (target.from_block or head.number) + _REF_BLOCK_CYCLE)
    return max(_find_reference_block(node, target.raw, newest), target.from_block or 0)


def _find_reference_block(node: NodeReader, raw: RawData, newest: int) -> int:
    """ref_block_bytes is the end of the block number, ref_block_hash is bytes 8 to 15 of the block ID."""
    ending = int(raw.ref_block_bytes or "0", 16)
    candidate = newest - (newest - ending) % _REF_BLOCK_CYCLE
    for _ in range(_REF_BLOCK_CANDIDATES):
        if candidate <= 0:
            break
        if node.solid_header(candidate).id[16:32] == raw.ref_block_hash:
            return candidate
        candidate -= _REF_BLOCK_CYCLE
    raise NodeError("the reference block of the transaction was not found on this chain")


def _decide(observations: List[_Observation]) -> Tuple[str, str]:
    kinds = {observation.kind for observation in observations}
    included = [observation for observation in observations if observation.kind == "included"]
    if included:
        first = included[0]
        agreed = all((o.block, o.outcome, o.code) == (first.block, first.outcome, first.code) for o in included)
        denied = any(
            o.kind in ("absent", "pending") and (o.evidence.solid_block or 0) >= first.block for o in observations
        )
        if not agreed or denied:
            return "unknown", "the nodes disagree about this transaction, ask again later"
        if first.outcome == "success":
            return "confirmed_success", f"succeeded in solidified block {first.block}"
        if first.outcome == "failed":
            return (
                "confirmed_failed",
                f"failed with {first.code} in solidified block {first.block}; "
                "this is final, a new payment is your own decision",
            )
        return "unknown", f"in solidified block {first.block}, but the result is unclear"
    if "error" in kinds:
        return "unknown", "not every node gave a complete answer, see evidence"
    if "unclear" in kinds:
        return "unknown", "the transaction is in a solidified block, but the node has no result for it yet"
    if "pending" in kinds:
        return "pending", "not final yet, the transaction can still be or become part of the chain"
    if len({observation.end_id for observation in observations}) != 1:
        return "unknown", "the nodes disagree about the end block"
    return "expired_never_included", "expired, and no solidified block that could hold it does"
