"""Issue #20 scaling primitives:
- Thread-safe per-tokenId sliding-window rate limiter (HTTP 429 + Retry-After)
- Short-lived internal session JWT exchange (TTL 60..300s)
- Bounded ThreadPoolExecutor async backtest job queue with SHA-256 content-hash cache
  and strict owner_id access control.
"""

from __future__ import annotations

import base64
from collections import deque
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
import hmac
import json
import math
import os
import secrets
import threading
import time
from typing import Any, Callable
import uuid

from fastapi import HTTPException

_SESSION_SECRET = os.environ.get("ZONETRADING_INTERNAL_JWT_SECRET") or secrets.token_hex(32)
_SESSION_PREFIX = "zt_sjwt_"


def _b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64url_decode(encoded: str) -> bytes:
    pad = "=" * (-len(encoded) % 4)
    return base64.urlsafe_b64decode(encoded + pad)


def issue_internal_session_jwt(
    *,
    user_id: str,
    email: str,
    token_id: str,
    token_name: str,
    scopes: list[str] | frozenset[str],
    ttl_seconds: int = 180,
) -> dict[str, Any]:
    """Mint a short-lived HMAC-SHA256 internal session token (TTL clamped 60..300s)."""
    ttl = max(60, min(300, int(ttl_seconds)))
    now = int(time.time())
    exp = now + ttl
    header = _b64url_encode(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode("utf-8"))
    payload_obj = {
        "sub": user_id,
        "email": email,
        "tid": token_id,
        "tname": token_name,
        "scopes": sorted(str(s) for s in scopes),
        "iat": now,
        "exp": exp,
    }
    payload = _b64url_encode(json.dumps(payload_obj, separators=(",", ":")).encode("utf-8"))
    signing_input = f"{header}.{payload}".encode("ascii")
    sig = _b64url_encode(hmac.new(_SESSION_SECRET.encode("utf-8"), signing_input, hashlib.sha256).digest())
    token = f"{_SESSION_PREFIX}{header}.{payload}.{sig}"
    return {
        "sessionToken": token,
        "tokenType": "Bearer",
        "expiresIn": ttl,
        "expiresAt": datetime.fromtimestamp(exp, tz=timezone.utc).isoformat(),
        "tokenId": token_id,
        "scopes": payload_obj["scopes"],
    }


def verify_internal_session_jwt(raw_token: str) -> dict[str, Any] | None:
    """Verify a short-lived internal session JWT; returns claims dict or None."""
    if not raw_token or not raw_token.startswith(_SESSION_PREFIX):
        return None
    jwt_part = raw_token[len(_SESSION_PREFIX):]
    parts = jwt_part.split(".")
    if len(parts) != 3:
        return None
    header, payload, sig = parts
    signing_input = f"{header}.{payload}".encode("ascii")
    expected_sig = _b64url_encode(
        hmac.new(_SESSION_SECRET.encode("utf-8"), signing_input, hashlib.sha256).digest()
    )
    if not hmac.compare_digest(sig, expected_sig):
        return None
    try:
        claims = json.loads(_b64url_decode(payload).decode("utf-8"))
    except Exception:
        return None
    if not isinstance(claims, dict):
        return None
    exp = int(claims.get("exp") or 0)
    if exp <= int(time.time()):
        raise HTTPException(
            401,
            {
                "code": "session_jwt_expired",
                "message": "Short-lived internal session JWT has expired. Re-exchange PAT.",
            },
        )
    return claims


@dataclass(frozen=True)
class RateLimitRule:
    limit: int
    window_seconds: int


class TokenRateLimiter:
    """Thread-safe per-tokenId sliding-window rate limiter."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._buckets: dict[tuple[str, str], deque[float]] = {}

    def _rule_for(self, category: str) -> RateLimitRule:
        if category == "backtest":
            limit = int(os.environ.get("ZONETRADING_RATE_LIMIT_BACKTESTS_PER_MIN", "10"))
            return RateLimitRule(limit=max(1, limit), window_seconds=60)
        if category == "proposal":
            limit = int(os.environ.get("ZONETRADING_RATE_LIMIT_PROPOSALS_PER_HOUR", "20"))
            return RateLimitRule(limit=max(1, limit), window_seconds=3600)
        limit = int(os.environ.get("ZONETRADING_RATE_LIMIT_READS_PER_MIN", "120"))
        return RateLimitRule(limit=max(1, limit), window_seconds=60)

    def check(self, token_key: str, category: str) -> None:
        if os.environ.get("ZONETRADING_RATE_LIMIT_DISABLED", "0") == "1":
            return
        rule = self._rule_for(category)
        now = time.monotonic()
        cutoff = now - rule.window_seconds
        bucket_key = (str(token_key or "anonymous"), category)

        with self._lock:
            dq = self._buckets.setdefault(bucket_key, deque())
            while dq and dq[0] <= cutoff:
                dq.popleft()
            if len(dq) >= rule.limit:
                oldest = dq[0]
                retry_after = max(1, int(math.ceil((oldest + rule.window_seconds) - now)))
                raise HTTPException(
                    status_code=429,
                    detail={
                        "code": "rate_limit_exceeded",
                        "category": category,
                        "limit": rule.limit,
                        "windowSeconds": rule.window_seconds,
                        "retryAfterSeconds": retry_after,
                        "message": (
                            f"Rate limit exceeded for {category} "
                            f"({rule.limit} requests / {rule.window_seconds}s). "
                            f"Retry after {retry_after}s."
                        ),
                    },
                    headers={"Retry-After": str(retry_after)},
                )
            dq.append(now)

    def reset(self) -> None:
        with self._lock:
            self._buckets.clear()


def compute_backtest_cache_key(
    *,
    source: str,
    bars: dict[str, Any],
    params: dict[str, Any],
) -> str:
    canonical = json.dumps(
        {"source": source, "bars": bars, "params": params},
        sort_keys=True,
        separators=(",", ":"),
        default=str,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


class AsyncBacktestJobManager:
    """Thread-safe bounded async backtest job queue with SHA-256 result cache & owner isolation."""

    def __init__(self, *, max_workers: int = 4, max_cache_entries: int = 256) -> None:
        self._lock = threading.Lock()
        self._executor = ThreadPoolExecutor(
            max_workers=max(1, int(max_workers)),
            thread_name_prefix="zt-backtest",
        )
        self._jobs: dict[str, dict[str, Any]] = {}
        self._futures: dict[str, Future[Any]] = {}
        self._cache: dict[str, dict[str, Any]] = {}
        self._cache_order: deque[str] = deque()
        self._max_cache_entries = max_cache_entries

    def submit(
        self,
        *,
        owner_id: str,
        cache_key: str,
        runner: Callable[[], dict[str, Any]],
        metadata: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        now_iso = datetime.now(timezone.utc).isoformat()
        job_id = f"job_{uuid.uuid4().hex[:16]}"

        with self._lock:
            cached = self._cache.get(cache_key)
            if cached is not None:
                job = {
                    "jobId": job_id,
                    "ownerId": owner_id,
                    "status": "completed",
                    "cacheHit": True,
                    "cacheKey": cache_key,
                    "metadata": dict(metadata or {}),
                    "result": dict(cached),
                    "error": None,
                    "createdAt": now_iso,
                    "completedAt": now_iso,
                }
                self._jobs[job_id] = job
                return self._public_job(job)

            job = {
                "jobId": job_id,
                "ownerId": owner_id,
                "status": "queued",
                "cacheHit": False,
                "cacheKey": cache_key,
                "metadata": dict(metadata or {}),
                "result": None,
                "error": None,
                "createdAt": now_iso,
                "completedAt": None,
            }
            self._jobs[job_id] = job

        def _execute() -> None:
            with self._lock:
                cur = self._jobs.get(job_id)
                if cur is None or cur["status"] == "cancelled":
                    return
                cur["status"] = "running"

            try:
                res = runner()
                done_iso = datetime.now(timezone.utc).isoformat()
                with self._lock:
                    cur = self._jobs.get(job_id)
                    if cur is None or cur["status"] == "cancelled":
                        return
                    cur["status"] = "completed"
                    cur["result"] = res
                    cur["completedAt"] = done_iso
                    if isinstance(res, dict) and res.get("ok"):
                        if cache_key not in self._cache:
                            self._cache_order.append(cache_key)
                            while len(self._cache_order) > self._max_cache_entries:
                                oldest_key = self._cache_order.popleft()
                                self._cache.pop(oldest_key, None)
                        self._cache[cache_key] = dict(res)
            except Exception as exc:
                done_iso = datetime.now(timezone.utc).isoformat()
                with self._lock:
                    cur = self._jobs.get(job_id)
                    if cur is None or cur["status"] == "cancelled":
                        return
                    cur["status"] = "failed"
                    cur["error"] = str(exc)
                    cur["completedAt"] = done_iso

        fut = self._executor.submit(_execute)
        with self._lock:
            self._futures[job_id] = fut
            return self._public_job(self._jobs[job_id])

    def get_job(self, owner_id: str, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            job = self._jobs.get(job_id)
            if job is None or job["ownerId"] != owner_id:
                return None
            return self._public_job(job)

    def cancel_job(self, owner_id: str, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            job = self._jobs.get(job_id)
            if job is None or job["ownerId"] != owner_id:
                return None
            fut = self._futures.get(job_id)
            if fut is not None:
                fut.cancel()
            if job["status"] in ("queued", "running"):
                job["status"] = "cancelled"
                job["completedAt"] = datetime.now(timezone.utc).isoformat()
            return self._public_job(job)

    def reset(self) -> None:
        with self._lock:
            self._jobs.clear()
            self._futures.clear()
            self._cache.clear()
            self._cache_order.clear()

    @staticmethod
    def _public_job(job: dict[str, Any]) -> dict[str, Any]:
        return {
            "jobId": job["jobId"],
            "status": job["status"],
            "cacheHit": job["cacheHit"],
            "cacheKey": job["cacheKey"],
            "metadata": dict(job["metadata"]),
            "result": job["result"],
            "error": job["error"],
            "createdAt": job["createdAt"],
            "completedAt": job["completedAt"],
        }


rate_limiter = TokenRateLimiter()
backtest_job_manager = AsyncBacktestJobManager(
    max_workers=int(os.environ.get("ZONETRADING_BACKTEST_WORKERS", "4"))
)
