"""Synthetic scenario generator for the LemonDBA demo database.

    python -m lemondba_demo blocking --hold-seconds 900

Safety:
* It connects only to LEMONDBA_DEMO_WORKLOAD_DSN. It never reads LemonDBA's own target
  configuration and cannot be pointed at a user-configured connection from the application.
* Before doing anything it checks for the marker row that only the synthetic demo database
  contains, and exits if the marker is missing.
* Every scenario is bounded in time and rolls back: the demo data is left unchanged.
"""

from __future__ import annotations

import argparse
import json
import os
import signal
import sys
import threading
import time

import psycopg

MARKER_SQL = "SELECT value FROM lemondba_demo_meta.marker WHERE key = 'environment'"
MARKER_VALUE = "lemondba-synthetic-demo"
MAX_HOLD_SECONDS = 1800
PRODUCT_ID = 42

stop = threading.Event()


def log(event: str, **fields: object) -> None:
    print(json.dumps({"event": event, **fields}), flush=True)


def dsn() -> str:
    value = os.environ.get("LEMONDBA_DEMO_WORKLOAD_DSN")
    if not value:
        sys.exit("LEMONDBA_DEMO_WORKLOAD_DSN is not set")
    return value


def connect(application: str) -> psycopg.Connection:
    return psycopg.connect(dsn(), application_name=f"lemondba-demo:{application}")


def require_demo_database() -> None:
    try:
        with connect("guard") as conn:
            row = conn.execute(MARKER_SQL).fetchone()
    except psycopg.Error as exc:
        sys.exit(f"refusing to run: cannot verify the demo marker ({type(exc).__name__})")
    if row is None or row[0] != MARKER_VALUE:
        sys.exit("refusing to run: this is not the LemonDBA synthetic demo database")


def blocked_session(application: str, statement: str, delay: float) -> None:
    """Runs a statement that conflicts with the blocker's row lock, then rolls back."""
    if stop.wait(delay):
        return
    try:
        with connect(application) as conn:
            log("waiting_for_lock", application=application, pid=conn.info.backend_pid)
            conn.execute("SET lock_timeout = 0")
            conn.execute(statement, (PRODUCT_ID,))
            conn.rollback()
            log("lock_acquired_then_rolled_back", application=application)
    except psycopg.Error as exc:
        log("blocked_session_ended", application=application, error=type(exc).__name__)


def blocking(hold_seconds: int) -> None:
    """Scenario A: one transaction holds a row lock while two sessions wait for it."""
    hold_seconds = max(10, min(hold_seconds, MAX_HOLD_SECONDS))
    waiters = [
        threading.Thread(
            target=blocked_session,
            args=(
                "checkout",
                "UPDATE shop.inventory SET quantity_on_hand = quantity_on_hand - 1 "
                "WHERE product_id = %s",
                2.0,
            ),
            daemon=True,
        ),
        threading.Thread(
            target=blocked_session,
            args=(
                "fulfilment-pick",
                "SELECT quantity_on_hand FROM shop.inventory WHERE product_id = %s FOR UPDATE",
                4.0,
            ),
            daemon=True,
        ),
    ]
    with connect("inventory-adjustment") as blocker:
        blocker.execute(
            "UPDATE shop.inventory SET quantity_on_hand = quantity_on_hand - 1, "
            "updated_at = now() WHERE product_id = %s",
            (PRODUCT_ID,),
        )
        # The transaction is now left open on purpose: idle in transaction, holding the lock.
        log("blocker_holding_lock", pid=blocker.info.backend_pid, hold_seconds=hold_seconds)
        for waiter in waiters:
            waiter.start()
        deadline = time.monotonic() + hold_seconds
        while time.monotonic() < deadline and not stop.is_set():
            stop.wait(1.0)
        blocker.rollback()
        log("blocker_rolled_back")
    stop.set()
    for waiter in waiters:
        waiter.join(timeout=15)
    log("scenario_finished", data_changed=False)


def main() -> None:
    parser = argparse.ArgumentParser(prog="lemondba_demo", description=__doc__.split("\n")[0])
    commands = parser.add_subparsers(dest="scenario", required=True)
    blocking_cmd = commands.add_parser("blocking", help="Scenario A: lock blocking")
    blocking_cmd.add_argument("--hold-seconds", type=int, default=900)
    args = parser.parse_args()

    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())
    require_demo_database()
    if args.scenario == "blocking":
        blocking(args.hold_seconds)


if __name__ == "__main__":
    main()
