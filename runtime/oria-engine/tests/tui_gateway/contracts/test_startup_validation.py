"""Catalog registration must stay cheap and first-use validation must remain strict."""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
from pydantic import ValidationError

from tui_gateway.contracts.base import Params, Payload, Result


@pytest.mark.parametrize("base", [Params, Result, Payload])
def test_validators_compile_on_first_use_and_remain_strict_across_workers(base):
    builds = []

    class CheckedValue:
        @classmethod
        def __get_pydantic_core_schema__(cls, source_type, handler):
            builds.append(True)
            return handler(str)

    class Envelope(base):
        value: CheckedValue

    assert not builds
    gate = Barrier(4)

    def validate(i):
        gate.wait(timeout=5)
        with pytest.raises(ValidationError, match="extra_forbidden"):
            Envelope.model_validate({"value": str(i), "unknown": True})
        return Envelope.model_validate({"value": str(i)}).model_dump()

    with ThreadPoolExecutor(max_workers=4) as pool:
        assert list(pool.map(validate, range(4))) == [{"value": str(i)} for i in range(4)]
    assert len(builds) == 1
