import hashlib
import re
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple, Union

_BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
_TRANSFER_CONTRACT_TYPE = 1
_SMART_CONTRACT_TYPES = (30, 31)
_NOT_A_TRANSACTION = "raw_data_hex is not a TRON transaction"


def is_hex(value: Any) -> bool:
    return isinstance(value, str) and len(value) % 2 == 0 and re.fullmatch(r"[0-9a-fA-F]+", value) is not None


def hash_raw_data(raw_data_hex: str) -> str:
    return hashlib.sha256(bytes.fromhex(raw_data_hex)).hexdigest()


def parse_txid(value: Any) -> str:
    text = re.sub(r"^0[xX]", "", value) if isinstance(value, str) else ""
    if not is_hex(text) or len(text) != 64:
        raise TypeError("txid must be 64 hex characters")
    return text.lower()


def _checksum(payload: bytes) -> bytes:
    return hashlib.sha256(hashlib.sha256(payload).digest()).digest()[:4]


def parse_address(value: Any, name: str) -> str:
    """Accepts T..., 41 + 40 hex and 0x + 40 hex. Returns the 40 hex characters."""
    if isinstance(value, str):
        if re.fullmatch(r"(41|0[xX])[0-9a-fA-F]{40}", value):
            return value[2:].lower()
        if re.fullmatch(r"T[1-9A-HJ-NP-Za-km-z]{33}", value):
            number = 0
            for char in value:
                number = number * 58 + _BASE58.index(char)
            if number < 1 << 200:
                data = number.to_bytes(25, "big")
                if data[0] == 0x41 and data[21:] == _checksum(data[:21]):
                    return data[1:21].hex()
    raise TypeError(f"{name} is not a TRON address")


def format_address(hex40: str) -> str:
    payload = bytes.fromhex("41" + hex40)
    number = int.from_bytes(payload + _checksum(payload), "big")
    text = ""
    while number:
        number, digit = divmod(number, 58)
        text = _BASE58[digit] + text
    return text


Field = Union[int, bytes]


def _read_fields(data: bytes) -> Dict[int, List[Field]]:
    """Reads the protobuf wire format. Raises on anything cut off or unknown."""
    fields: Dict[int, List[Field]] = {}
    position = 0

    def varint() -> int:
        nonlocal position
        value = 0
        for shift in range(0, 70, 7):
            if position >= len(data):
                break
            byte = data[position]
            position += 1
            value |= (byte & 0x7F) << shift
            if byte < 0x80:
                value &= (1 << 64) - 1
                return value - (1 << 64) if value >> 63 else value
        raise TypeError(_NOT_A_TRANSACTION)

    while position < len(data):
        tag = varint()
        # Protobuf for Java keeps only the low 32 bits of a tag. A longer one could show another amount here than on the chain.
        if not 8 <= tag <= 0xFFFFFFFF:
            raise TypeError(_NOT_A_TRANSACTION)
        value: Field
        if tag % 8 == 0:
            value = varint()
        else:
            length = varint()
            if tag % 8 != 2 or length < 0 or position + length > len(data):
                raise TypeError(_NOT_A_TRANSACTION)
            value = data[position : position + length]
            position += length
        fields.setdefault(tag // 8, []).append(value)
    return fields


# The last value of the right wire type counts. Protobuf treats a value of another wire type as an unknown field.
def _integer(fields: Dict[int, List[Field]], number: int) -> int:
    return next((value for value in reversed(fields.get(number, [])) if isinstance(value, int)), 0)


def _bytes(fields: Dict[int, List[Field]], number: int) -> bytes:
    return next((value for value in reversed(fields.get(number, [])) if isinstance(value, bytes)), b"")


@dataclass(frozen=True)
class RawData:
    expiration: int
    ref_block_bytes: str
    ref_block_hash: str
    is_smart_contract: bool
    trx_transfer: Optional[Tuple[str, str, int]]


def parse_raw_data(raw_data_hex: str) -> RawData:
    """Field numbers: java-tron protocol/src/main/protos/core/Tron.proto, message Transaction.raw."""
    raw = _read_fields(bytes.fromhex(raw_data_hex))
    contracts = raw.get(11, [])
    if len(contracts) != 1 or not isinstance(contracts[0], bytes):
        raise TypeError("raw_data_hex must hold exactly one contract")
    contract = _read_fields(contracts[0])
    contract_type = _integer(contract, 1)
    trx_transfer = None
    if contract_type == _TRANSFER_CONTRACT_TYPE:
        transfer = _read_fields(_bytes(_read_fields(_bytes(contract, 2)), 2))
        sender, receiver = _bytes(transfer, 1).hex(), _bytes(transfer, 2).hex()
        if not all(re.fullmatch("41[0-9a-f]{40}", address) for address in (sender, receiver)):
            raise TypeError(_NOT_A_TRANSACTION)
        trx_transfer = (sender[2:], receiver[2:], _integer(transfer, 3))
    return RawData(
        expiration=_integer(raw, 8),
        ref_block_bytes=_bytes(raw, 1).hex(),
        ref_block_hash=_bytes(raw, 4).hex(),
        is_smart_contract=contract_type in _SMART_CONTRACT_TYPES,
        trx_transfer=trx_transfer,
    )
