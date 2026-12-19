"""Race-safe resolution for worker queue message delivery.

The HTTP send path and the background orchestration tick may attempt to
deliver the same queued message to a finished worker at the same time. Only
one deliverer wins; the loser must report the persisted delivered outcome
instead of a misleading 409/queued response (which would make a CLI retry
enqueue a duplicate message).
"""
import time


def wait_for_worker_delivery(store, run_id, message_id, current=None,
                             timeout=10.0):
    """Wait briefly while another deliverer finishes a worker message."""
    row = current or store.get_queue_message(run_id, message_id)
    deadline = time.time() + timeout
    while (row and row.get("status") == "delivering" and
            time.time() < deadline):
        time.sleep(0.02)
        row = store.get_queue_message(run_id, message_id)
    return row


def delivered_worker_message_response(store, message, target="", mode="",
                                       status_code=201, replayed=False):
    """Build the followup-style response for an already-delivered message."""
    delivered = message or {}
    delivery_id = (
        delivered.get("deliveredToDispatchId") or
        delivered.get("deliveryDispatchId") or "")
    dispatch = store._dispatch(delivery_id) if delivery_id else None
    task_id = (
        delivered.get("deliveryTaskId") or
        (dispatch or {}).get("taskId") or "")
    try:
        task = store._task(task_id) if task_id else None
    except Exception:
        task = None
    payload = {
        "ok": True,
        "action": delivered.get("deliveryAction") or "followup",
        "message": delivered,
        "queueMessage": delivered,
        "task": store.public_task(task) if task else None,
        "dispatch": store.public_dispatch(dispatch) if dispatch else None,
        "target": target or delivered.get("target") or "",
        "mode": mode or delivered.get("mode") or "",
        "status": "delivered",
        "keepOpen": bool(delivered.get("keepOpen")),
        "deliveryBoundary": delivered.get("deliveryBoundary") or "",
    }
    if replayed:
        payload["replayed"] = True
        payload["idempotent"] = True
    return int(status_code), payload


def resolve_delivered_outcome(store, run_id, outcome, message_id, target,
                              mode="", status_code=201):
    """Return a delivered success response when a concurrent tick won.

    Returns ``None`` when the normal queued/error response still applies.
    """
    if outcome is None:
        current = wait_for_worker_delivery(
            store, run_id, message_id,
            store.get_queue_message(run_id, message_id))
        if current and current.get("status") == "delivered":
            return delivered_worker_message_response(
                store, current, target=target, mode=mode,
                status_code=status_code)
        return None
    if isinstance(outcome, dict) and outcome.get("error"):
        current = (
            outcome.get("message") or
            store.get_queue_message(run_id, message_id))
        if current and current.get("status") == "delivering":
            current = wait_for_worker_delivery(
                store, run_id, message_id, current)
        if current and current.get("status") == "delivered":
            return delivered_worker_message_response(
                store, current, target=target, mode=mode,
                status_code=status_code)
    return None


def replay_worker_message(store, run_id, message, deliver):
    """Handle an idempotent replay for a worker-targeted queue message."""
    current = message or {}
    if current.get("targetType") != "worker":
        return None
    if current.get("status") == "delivering":
        current = wait_for_worker_delivery(
            store, run_id, current.get("id") or "", current)
    if current.get("status") == "delivered":
        return delivered_worker_message_response(
            store, current, status_code=200, replayed=True)
    if current.get("status") == "queued":
        code, payload = deliver(current)
        if isinstance(payload, dict):
            payload = dict(payload)
            payload["replayed"] = True
            payload["idempotent"] = True
        return code, payload
    return None
