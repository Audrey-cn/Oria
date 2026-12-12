"""Cancellation identity is internal; desktop approval snapshots remain allowlisted."""
from tools import approval
from tools.approval_gateway_wait import _ApprovalEntry


def test_internal_cancellation_identity_does_not_expand_public_snapshot():
    key = 'newcc-cancel-identity-test'
    entry = _ApprovalEntry({'request_id': 'wire-request-1', 'command': 'printf hello',
                            'private_metadata': 'not-public'})
    with approval._lock:
        approval._gateway_queues[key] = [entry]
    try:
        public = approval.list_gateway_approvals(key)[0]
        assert 'request_id' not in public
        assert 'private_metadata' not in public
        internal = approval.list_gateway_approvals(key, _include_request_ids=True)[0]
        assert internal['request_id'] == 'wire-request-1'
        assert 'private_metadata' not in internal
        assert {k: v for k, v in internal.items() if k != 'request_id'} == public
    finally:
        with approval._lock:
            approval._gateway_queues.pop(key, None)
