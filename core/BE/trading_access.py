"""Local operator grants; browser requests can never grant themselves access."""

import argparse
from contextlib import contextmanager
from datetime import datetime, timezone

from fastapi import Header, HTTPException

from BE.user_sync import _connect, _current_user


@contextmanager
def access_connection():
    db = _connect()
    db.execute("""CREATE TABLE IF NOT EXISTS trading_live_access (
        email TEXT PRIMARY KEY COLLATE NOCASE, granted_at TEXT NOT NULL
    )""")
    db.commit()
    try:
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def has_live_access(email: str) -> bool:
    # Locked accounts (desktop user administration) never trade live.
    from BE.user_access import is_locked_email

    if is_locked_email(email):
        return False
    with access_connection() as db:
        return (
            db.execute(
                "SELECT 1 FROM trading_live_access WHERE email=? COLLATE NOCASE",
                (email.strip(),),
            ).fetchone()
            is not None
        )


def require_live_access(authorization: str | None = Header(default=None)):
    if not authorization:
        raise HTTPException(401, "Sign in to access live trading.")
    user = _current_user(authorization)
    if not has_live_access(user["email"]):
        raise HTTPException(403, "This account has paper trading access only.")
    return user


def set_live_access(email: str, enabled: bool):
    email = email.strip().casefold()
    if (
        email.count("@") != 1
        or not all(email.split("@"))
        or "*" in email
        or len(email) > 254
        or any(c.isspace() for c in email)
    ):
        raise ValueError("Enter an exact email address, not a domain or wildcard.")
    with access_connection() as db:
        if enabled:
            db.execute(
                "INSERT OR IGNORE INTO trading_live_access(email,granted_at) VALUES(?,?)",
                (email, datetime.now(timezone.utc).isoformat()),
            )
        else:
            db.execute("DELETE FROM trading_live_access WHERE email=?", (email,))
    from BE.user_access import invalidate_cache

    invalidate_cache()


def main():
    parser = argparse.ArgumentParser(
        description="Manage ZoneTrading live access locally."
    )
    parser.add_argument("action", choices=["grant", "revoke", "list"])
    parser.add_argument("email", nargs="?")
    args = parser.parse_args()
    if args.action == "list":
        with access_connection() as db:
            for row in db.execute(
                "SELECT email,granted_at FROM trading_live_access ORDER BY email"
            ):
                print(f"{row['email']}  {row['granted_at']}")
        return
    if not args.email:
        parser.error("An exact email address is required.")
    set_live_access(args.email, args.action == "grant")
    print(
        f"Live access {'granted' if args.action == 'grant' else 'revoked'}: {args.email.strip().casefold()}"
    )


if __name__ == "__main__":
    main()
