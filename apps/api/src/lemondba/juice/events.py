"""In-process fan-out of investigation timeline events to live subscribers (SSE).

Events are persisted first; the bus is only the live tail. A client that connects late or
reconnects replays from the database and then follows the bus.
"""

from __future__ import annotations

import asyncio
from typing import Any

TERMINAL_STATUSES = frozenset({"completed", "failed", "cancelled", "interrupted"})


class EventBus:
    def __init__(self) -> None:
        self._subscribers: dict[str, set[asyncio.Queue[dict[str, Any]]]] = {}

    def subscribe(self, investigation_id: str) -> asyncio.Queue[dict[str, Any]]:
        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=1000)
        self._subscribers.setdefault(investigation_id, set()).add(queue)
        return queue

    def unsubscribe(self, investigation_id: str, queue: asyncio.Queue[dict[str, Any]]) -> None:
        subscribers = self._subscribers.get(investigation_id)
        if subscribers is None:
            return
        subscribers.discard(queue)
        if not subscribers:
            self._subscribers.pop(investigation_id, None)

    def publish(self, investigation_id: str, event: dict[str, Any]) -> None:
        for queue in list(self._subscribers.get(investigation_id, ())):
            if queue.full():
                # A stalled client must not block the investigation; it can replay later.
                continue
            queue.put_nowait(event)
