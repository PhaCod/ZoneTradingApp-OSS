"""Users and access policy for the Users tab (no Tk; tested directly).

Calls Core's in-process service ``BE.user_access`` (same users database, Core's
password hasher). Nothing here is reachable over HTTP. Instance choices come from
the configured MT5 instances (``mt5Instances`` in config.json).
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

from zonetrading_server.environment import ensure_core_importable

ensure_core_importable()

from BE import runtime_config, user_access  # noqa: E402
from BE.user_access import (  # noqa: E402
    DEFAULT_TERMINAL,
    GUEST_NO_MT5,
    UserAccess,
    UserAdminError,
)

PASSWORD_MIN_LENGTH = user_access.PASSWORD_MIN_LENGTH
TRADE_ROLES = ("trade", "both")
DATA_ROLES = ("data", "both")


@dataclass(frozen=True)
class InstanceChoice:
    id: str
    name: str
    role: str


@dataclass
class UserForm:
    """Values entered in the create/edit dialog."""

    email: str = ""
    display_name: str = ""
    enabled: bool = True
    live_trading: bool = False
    mt5_indicators: bool = False  # may run uploaded MT5 indicators
    trade_instances: list[str] = field(default_factory=list)
    data_source: str = DEFAULT_TERMINAL  # default source for new charts
    data_sources: list[str] = field(default_factory=list)  # all granted sources
    password: str = ""
    confirm: str = ""

    def sources(self) -> list[str]:
        """Granted sources with the default first (legacy forms: default only)."""

        return [self.data_source] + [
            item for item in self.data_sources if item != self.data_source
        ]

    @classmethod
    def from_user(cls, user: UserAccess) -> "UserForm":
        return cls(
            email=user.email,
            display_name=user.display_name or "",
            enabled=not user.locked,
            live_trading=user.live_allowed,
            mt5_indicators=user.mt5_indicators,
            trade_instances=list(user.trade_instances),
            data_source=user.data_source,
            data_sources=list(user.sources),
        )


@dataclass(frozen=True)
class AccessPolicy:
    registration_enabled: bool
    guest_access: bool
    guest_data_source: str


def check_password(password: str, confirm: str) -> str:
    user_access.validate_password(password)
    if password != confirm:
        raise UserAdminError("password_mismatch", "confirm")
    return password


class UserService:
    def __init__(
        self,
        config_path: Path,
        instances: Callable[[], list[Any]] | None = None,
        environ: dict[str, str] | None = None,
    ) -> None:
        self.config_path = Path(config_path)
        self._instances = instances or (lambda: [])
        self._environ = os.environ if environ is None else environ

    # --- instances ------------------------------------------------------------

    def instance_choices(self) -> list[InstanceChoice]:
        return [
            InstanceChoice(item.id, item.name, item.role) for item in self._instances()
        ]

    def trade_choices(self) -> list[InstanceChoice]:
        """The default terminal plus instances with role trade/both."""

        default = InstanceChoice(DEFAULT_TERMINAL, DEFAULT_TERMINAL, "both")
        return [default] + [c for c in self.instance_choices() if c.role in TRADE_ROLES]

    def data_choices(self) -> list[InstanceChoice]:
        default = InstanceChoice(DEFAULT_TERMINAL, DEFAULT_TERMINAL, "both")
        return [default] + [c for c in self.instance_choices() if c.role in DATA_ROLES]

    def guest_choices(self) -> list[InstanceChoice]:
        """Guest sources, plus ``none``: no MT5 data, free exchange data only."""
        return self.data_choices() + [InstanceChoice(GUEST_NO_MT5, GUEST_NO_MT5, "both")]

    def instance_name(self, instance_id: str) -> str:
        for choice in self.instance_choices():
            if choice.id == instance_id:
                return choice.name
        return instance_id

    def _check_instances(self, form: UserForm) -> None:
        trade_ids = {choice.id for choice in self.trade_choices()}
        data_ids = {choice.id for choice in self.data_choices()}
        for item in form.trade_instances:
            if item not in trade_ids:
                raise UserAdminError("unknown_instance", "tradeInstances")
        for item in form.sources():
            if item not in data_ids:
                raise UserAdminError("unknown_instance", "dataSources")

    # --- users ----------------------------------------------------------------

    def users(self) -> list[UserAccess]:
        return user_access.list_users()

    def has_users(self) -> bool:
        return user_access.user_count() > 0

    def row(self, user: UserAccess, t: Callable[..., str]) -> tuple[str, ...]:
        """Display values for the list (translator supplies yes/no/default)."""

        def label(instance_id: str) -> str:
            if instance_id == DEFAULT_TERMINAL:
                return t("users.default_terminal")
            return self.instance_name(instance_id)

        return (
            user.email,
            user.display_name or "",
            t("users.yes") if not user.locked else t("users.locked"),
            t("users.yes") if user.live_allowed else t("users.no"),
            ", ".join(label(item) for item in user.trade_instances) or "—",
            ", ".join(
                label(item) + (" *" if index == 0 and len(user.sources) > 1 else "")
                for index, item in enumerate(user.sources)
            ),
        )

    def create(self, form: UserForm) -> UserAccess:
        user_access.normalize_email(form.email)
        check_password(form.password, form.confirm)
        self._check_instances(form)
        return user_access.create_user(
            form.email,
            form.password,
            display_name=form.display_name,
            enabled=form.enabled,
            live_trading=form.live_trading,
            trade_instances=form.trade_instances,
            data_source=form.data_source,
            data_sources=form.sources(),
            mt5_indicators=form.mt5_indicators,
        )

    def update(self, user_id: str, form: UserForm) -> UserAccess:
        """Edit permissions. Stale grants of removed instances may be kept."""

        current = user_access.get_user(user_id)
        kept = [
            item for item in form.trade_instances if item in current.trade_instances
        ]
        # Stale grants of removed instances may be kept, but nothing new.
        new_sources = [i for i in form.sources() if i not in current.sources]
        check = UserForm(
            trade_instances=[i for i in form.trade_instances if i not in kept],
            data_source=new_sources[0] if new_sources else DEFAULT_TERMINAL,
            data_sources=new_sources,
        )
        self._check_instances(check)
        return user_access.update_user(
            user_id,
            display_name=form.display_name,
            enabled=form.enabled,
            live_trading=form.live_trading,
            trade_instances=form.trade_instances,
            data_source=form.data_source,
            data_sources=form.sources(),
            mt5_indicators=form.mt5_indicators,
        )

    def reset_password(self, user_id: str, password: str, confirm: str) -> UserAccess:
        check_password(password, confirm)
        return user_access.reset_password(user_id, password)

    def set_locked(self, user_id: str, locked: bool) -> UserAccess:
        return user_access.set_locked(user_id, locked)

    def delete(self, user_id: str) -> None:
        user_access.delete_user(user_id)

    # --- policy ---------------------------------------------------------------

    def policy(self) -> AccessPolicy:
        resolved = runtime_config.load(self.config_path, environ=self._environ)
        return AccessPolicy(
            resolved.registration == "enabled",
            resolved.guest_access,
            resolved.guest_data_source,
        )

    def save_policy(self, policy: AccessPolicy) -> AccessPolicy:
        """Persist to config.json and apply to the running Core immediately."""

        source = user_access.normalize_instance(
            policy.guest_data_source, "guestDataSource"
        )
        if source not in {choice.id for choice in self.guest_choices()}:
            raise UserAdminError("unknown_instance", "guestDataSource")
        with runtime_config.config_update(self.config_path) as values:
            values["registration"] = (
                "enabled" if policy.registration_enabled else "disabled"
            )
            values["guestAccess"] = bool(policy.guest_access)
            values["guestDataSource"] = source
        # The environment overrides config.json (apply_environment exported it).
        self._environ[runtime_config.REGISTRATION_ENV] = values["registration"]
        self._environ[runtime_config.GUEST_ACCESS_ENV] = (
            "true" if policy.guest_access else "false"
        )
        self._environ[runtime_config.GUEST_DATA_SOURCE_ENV] = source
        runtime_config.reset_access_policy_cache()
        return self.policy()


def error_text(t: Callable[..., str], error: Exception) -> str:
    """Translated message for a ``UserAdminError`` (or any unexpected error)."""

    code = getattr(error, "code", None) or type(error).__name__
    key = f"users.error.{code}"
    text = t(key, n=PASSWORD_MIN_LENGTH, code=code)
    return text if text != key else t("users.error.generic", code=code)
