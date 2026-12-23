# Security Policy

## Architecture & Security Model

ZoneTrading is designed as a **local-first, non-custodial** trading workstation:
- Broker API credentials are stored locally in an encrypted Vault (never committed to git, never logged, never written to `localStorage`).
- Autonomous execution defaults to `APPROVAL_REQUIRED` (OFF) and requires explicit human JWT opt-in.
- Emergency Kill Switch (`423 Locked`) and Risk Policy gates strictly protect live execution routes, while always allowing `reduce_only=True` protective exits.

## Reporting a Vulnerability

If you discover a security vulnerability, please **do not** open a public issue. Instead, report it privately via GitHub Security Advisories on this repository so it can be assessed and patched before public disclosure.
