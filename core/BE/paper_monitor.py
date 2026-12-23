"""Paper orders keep progressing while the browser is closed."""

import asyncio
import json
import logging
from fastapi import HTTPException
from BE.trading_sessions import (
    trading_connection,
    market_provider,
    refresh_book,
    write_book,
)

logger = logging.getLogger(__name__)


def update_paper_accounts(market):
    with trading_connection() as db:
        rows = db.execute(
            "SELECT owner_id,payload FROM paper_trading_accounts"
        ).fetchall()
    symbols = {
        item["symbolName"]
        for row in rows
        for item in (lambda book: book["positions"] + book["orders"])(
            json.loads(row["payload"])
        )
    }
    quotes = {}
    for symbol in symbols:
        try:
            quotes[symbol] = market(symbol)
        except HTTPException:
            continue

    def cached_market(symbol):
        if symbol not in quotes:
            raise HTTPException(503, "A current market quote is unavailable.")
        return quotes[symbol]

    for row in rows:
        previous = json.loads(row["payload"])
        if not previous["positions"] and not previous["orders"]:
            continue
        with trading_connection() as db:
            db.execute("BEGIN IMMEDIATE")
            # Re-read after taking the transaction lock, retaining concurrent edits.
            current = db.execute(
                "SELECT payload FROM paper_trading_accounts WHERE owner_id=?",
                (row["owner_id"],),
            ).fetchone()
            if not current:
                continue
            book = json.loads(current["payload"])
            refresh_book(book, cached_market)
            if json.dumps(book) != current["payload"]:
                write_book(db, row["owner_id"], book)


def mount_paper_monitor(app):
    task = None

    async def monitor():
        while True:
            try:
                await asyncio.to_thread(update_paper_accounts, market_provider())
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("Paper account update failed")
            await asyncio.sleep(1)

    @app.on_event("startup")
    async def start():
        nonlocal task
        task = asyncio.create_task(monitor())

    @app.on_event("shutdown")
    async def stop():
        if task:
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass
