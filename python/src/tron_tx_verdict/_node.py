import json
import re
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

from ._codec import RawData, hash_raw_data, is_hex, parse_raw_data

_TIMEOUT_SECONDS = 15
_EMPTY_ROOT = "0" * 64

#: Gets the URL and the JSON body as text. Returns the HTTP status and the answer as text.
Fetch = Callable[[str, str], Tuple[int, str]]


class NodeError(Exception):
    pass


@dataclass(frozen=True)
class Header:
    number: int
    id: str
    parent_id: str
    time: int


@dataclass(frozen=True)
class Log:
    address: str
    topics: List[str]
    data: str


@dataclass(frozen=True)
class Included:
    block: int
    outcome: str
    code: str
    raw: RawData
    logs: List[Log]


def is_whole(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def check_nodes(nodes: Any) -> List[str]:
    if (
        not isinstance(nodes, Sequence)
        or isinstance(nodes, (str, bytes))
        or not nodes
        or not all(isinstance(node, str) and re.match(r"https?://", node) for node in nodes)
    ):
        raise TypeError("nodes must be a list of http(s) URLs")
    urls = [node.rstrip("/") for node in nodes]
    if len(set(urls)) != len(urls):
        raise TypeError("nodes holds the same node twice")
    return urls


def _default_fetch(url: str, body: str) -> Tuple[int, str]:
    headers = {"content-type": "application/json", "user-agent": "tron-tx-verdict"}
    request = urllib.request.Request(url, data=body.encode(), headers=headers, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=_TIMEOUT_SECONDS) as response:
            return response.status, response.read().decode()
    except urllib.error.HTTPError as error:
        with error:
            return error.code, ""


def _list(value: Any) -> List[Any]:
    if value is None:
        return []
    if not isinstance(value, list):
        raise NodeError("unreadable answer")
    return value


class NodeReader:
    """Read-only client of one node. Every doubtful answer is a NodeError."""

    def __init__(self, url: str, fetch: Optional[Fetch]) -> None:
        self.url = url
        self._fetch = fetch or _default_fetch

    def _post(self, path: str, body: Dict[str, Any]) -> Dict[str, Any]:
        try:
            status, text = self._fetch(self.url + path, json.dumps(body, separators=(",", ":")))
        except Exception as error:
            raise NodeError(f"no answer: {error}") from error
        if status != 200:
            raise NodeError(f"HTTP {status}")
        try:
            answer = json.loads(text)
        except (ValueError, RecursionError) as error:
            raise NodeError("unreadable answer") from error
        if not isinstance(answer, dict):
            raise NodeError("unreadable answer")
        if "Error" in answer or "error" in answer:
            raise NodeError("the node returned an error")
        return answer

    def solid_head(self) -> Header:
        return _read_header(self._post("/walletsolidity/getblock", {"detail": False}))

    def solid_header(self, number: int) -> Header:
        header = _read_header(self._post("/walletsolidity/getblock", {"id_or_num": str(number), "detail": False}))
        if header.number != number:
            raise NodeError(f"wrong block for {number}")
        return header

    def solid_block(self, number: int) -> Tuple[Header, List[str]]:
        answer = self._post("/walletsolidity/getblockbynum", {"num": number})
        header = _read_header(answer)
        if header.number != number:
            raise NodeError(f"wrong block for {number}")
        transactions = _list(answer.get("transactions"))
        if not transactions and answer["block_header"]["raw_data"].get("txTrieRoot") != _EMPTY_ROOT:
            raise NodeError(f"block {number} came without its transactions")
        return header, [_read_txid(transaction) for transaction in transactions]

    def solid_transaction(self, txid: str) -> Optional[Included]:
        """None means that this node does not have the transaction in a solidified block."""
        transaction = self._post("/walletsolidity/gettransactionbyid", {"value": txid})
        info = self._post("/walletsolidity/gettransactioninfobyid", {"value": txid})
        if not transaction and not info:
            return None
        if not transaction or not info:
            raise NodeError("the node has only a part of the transaction")
        block = info.get("blockNumber")
        if _read_txid(transaction) != txid or info.get("id") != txid or block is None or not is_whole(block):
            raise NodeError("the answer is about another transaction")
        try:
            raw = parse_raw_data(transaction["raw_data_hex"])
        except TypeError as error:
            raise NodeError("unreadable raw_data_hex") from error
        logs = [_read_log(log) for log in _list(info.get("log"))]
        outcome, code = _read_outcome(transaction, info, raw)
        return Included(block=block, outcome=outcome, code=code, raw=raw, logs=logs)

    def has_unsolidified_transaction(self, txid: str) -> bool:
        """Not final: only tells "seen in a block" from "not seen"."""
        transaction = self._post("/wallet/gettransactionbyid", {"value": txid})
        if not transaction:
            return False
        if _read_txid(transaction) != txid:
            raise NodeError("the answer is about another transaction")
        return True


def _read_header(answer: Dict[str, Any]) -> Header:
    block_header = answer.get("block_header")
    raw = block_header.get("raw_data") if isinstance(block_header, dict) else None
    block_id = answer.get("blockID")
    if not isinstance(raw, dict) or not is_hex(block_id) or len(block_id) != 64:  # type: ignore[arg-type]
        raise NodeError("block missing")
    number, time, parent_id = raw.get("number"), raw.get("timestamp"), raw.get("parentHash")
    if not is_whole(number) or not is_whole(time) or not is_hex(parent_id):
        raise NodeError("unreadable block")
    if int(block_id[:16], 16) != number:  # type: ignore[index]
        raise NodeError("unreadable block")
    return Header(number=number, id=block_id, parent_id=parent_id, time=time)  # type: ignore[arg-type]


def _read_txid(transaction: Any) -> str:
    if not isinstance(transaction, dict) or not is_hex(transaction.get("raw_data_hex")):
        raise NodeError("transaction without raw_data_hex")
    txid = hash_raw_data(transaction["raw_data_hex"])
    if transaction.get("txID") != txid:
        raise NodeError("txID does not match raw_data_hex")
    return txid


def _read_log(log: Any) -> Log:
    if not isinstance(log, dict) or not is_hex(log.get("address")) or not isinstance(log.get("data", ""), str):
        raise NodeError("unreadable log")
    topics = _list(log.get("topics"))
    if not all(is_hex(topic) for topic in topics):
        raise NodeError("unreadable log")
    return Log(address=log["address"].lower(), topics=[topic.lower() for topic in topics], data=log.get("data", ""))


def _read_outcome(transaction: Dict[str, Any], info: Dict[str, Any], raw: RawData) -> Tuple[str, str]:
    results = _list(transaction.get("ret"))
    code = results[0].get("contractRet") if results and isinstance(results[0], dict) else None
    code = code if isinstance(code, str) else ""
    info_result = info.get("result")
    receipt = info.get("receipt")
    receipt_result = receipt.get("result") if isinstance(receipt, dict) else None
    if code == "SUCCESS" and info_result is None:
        if receipt_result == "SUCCESS" or (receipt_result is None and not raw.is_smart_contract):
            return "success", code
    if re.fullmatch(r"[A-Z_]+", code) and code not in ("SUCCESS", "DEFAULT") and info_result == "FAILED":
        return "failed", code
    return "unclear", code
