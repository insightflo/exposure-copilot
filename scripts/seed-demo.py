#!/usr/bin/env python3
"""Seed a local Exposure stage-4 service with a realistic fleet history.

This is a demo-data script, not part of the product. It resets the backend and
replays a chronological quarter through the real public API so the OpenUI app has
live exposures, late exploits, accepted risk, a withdrawn advisory and a plan to
make on the current day.

Usage: EXPOSURE_URL=http://127.0.0.1:8091 python3 scripts/seed-demo.py
"""
from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request
import uuid

BASE = os.environ.get("EXPOSURE_URL", "http://127.0.0.1:8091").rstrip("/")
FEED = "exposure-feed-demo-token"
SCANNER = "exposure-scanner-demo-token"
OPS = "exposure-ops-demo-token"
TEAM_TOKENS = {
    "team-payments": "exposure-team-payments-demo-token",
    "team-platform": "exposure-team-platform-demo-token",
    "team-data": "exposure-team-data-demo-token",
    "team-ai": "exposure-team-ai-demo-token",
}

TEAMS = [
    {"team_id": tid, "token": TEAM_TOKENS[tid]}
    for tid in ("team-payments", "team-platform", "team-data", "team-ai")
]


def dep(deployment_id: str, team_id: str, criticality: int, windows: list[int]) -> dict:
    return {
        "deployment_id": deployment_id,
        "team_id": team_id,
        "criticality": criticality,
        "windows": windows,
    }


DEPLOYMENTS = [
    dep("prod-checkout", "team-payments", 5, [0, 1, 2, 3, 4, 5, 6]),
    dep("prod-ledger", "team-payments", 4, [0, 2, 4]),
    dep("staging-checkout", "team-payments", 2, [0, 1, 2, 3, 4, 5, 6]),
    dep("prod-gateway", "team-platform", 5, [0, 1, 2, 3, 4, 5, 6]),
    dep("prod-auth", "team-platform", 4, [1, 3, 5]),
    dep("prod-search", "team-platform", 3, [0, 2, 4]),
    dep("prod-notifier", "team-platform", 2, [2, 4, 6]),
    dep("prod-warehouse", "team-data", 4, [1, 3, 5]),
    dep("prod-etl", "team-data", 3, [0, 2, 4, 6]),
    dep("prod-vector", "team-ai", 3, [0, 1, 2, 3, 4, 5, 6]),
]


def request(method: str, path: str, token: str | None = None, body: dict | None = None) -> dict | None:
    data = None if body is None else json.dumps(body).encode("utf-8")
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if method == "POST" and path != "/_test/reset":
        headers["Idempotency-Key"] = str(uuid.uuid4())
    req = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=20) as response:
            raw = response.read()
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"{method} {path} → {exc.code}: {detail}") from exc


def post(path: str, token: str | None, body: dict | None = None) -> dict | None:
    return request("POST", path, token, body)


def release(day: int, package: str, versions: list[str]) -> None:
    for version in versions:
        post(
            "/releases",
            FEED,
            {"package": package, "version": version, "day": day, "ecosystem": "plain"},
        )


def scan(day: int, packages: dict[str, list[tuple[str, str]]]) -> None:
    for deployment_id, running in packages.items():
        post(
            f"/deployments/{deployment_id}/scans",
            SCANNER,
            {
                "day": day,
                "packages": [
                    {"package": package, "version": version, "ecosystem": "plain"}
                    for package, version in running
                ],
            },
        )


def advisory(
    day: int,
    advisory_id: str,
    package: str,
    introduced: str,
    fixed: str,
    severity: int,
    likelihood: int,
) -> None:
    post(
        "/advisories",
        FEED,
        {
            "advisory_id": advisory_id,
            "package": package,
            "ecosystem": "plain",
            "ranges": [{"introduced": introduced, "fixed": fixed}],
            "severity": severity,
            "likelihood": likelihood,
            "day": day,
        },
    )


def main() -> int:
    # A clean, deterministic fleet. The reset is the only test-only call.
    request(
        "POST",
        "/_test/reset",
        None,
        {
            "teams": TEAMS,
            "deployments": DEPLOYMENTS,
            "feed_token": FEED,
            "scanner_token": SCANNER,
            "ops_token": OPS,
        },
    )

    # Day 0 — first scans. Every package version was released first.
    release(0, "openssl", ["1.1.0", "1.1.1"])
    release(0, "libwebp", ["1.0.0", "1.0.1"])
    release(0, "logkit", ["2.10.0"])
    release(0, "netty", ["4.1.90"])
    release(0, "requests", ["2.28.0"])
    release(0, "tomlkit", ["0.10.0"])
    scan(
        0,
        {
            "prod-checkout": [("openssl", "1.1.1"), ("libwebp", "1.0.0"), ("logkit", "2.10.0")],
            "prod-ledger": [("openssl", "1.1.0"), ("netty", "4.1.90"), ("requests", "2.28.0")],
            "staging-checkout": [("libwebp", "1.0.0"), ("logkit", "2.10.0")],
            "prod-gateway": [("openssl", "1.1.1"), ("libwebp", "1.0.1"), ("netty", "4.1.90")],
            "prod-auth": [("openssl", "1.1.0"), ("requests", "2.28.0")],
            "prod-search": [("libwebp", "1.0.0"), ("logkit", "2.10.0")],
            "prod-notifier": [("logkit", "2.10.0")],
            "prod-warehouse": [("requests", "2.28.0"), ("tomlkit", "0.10.0")],
            "prod-etl": [("logkit", "2.10.0"), ("netty", "4.1.90")],
            "prod-vector": [("libwebp", "1.0.0"), ("requests", "2.28.0")],
        },
    )

    # Day 1 — an exploited RCE in openssl is published before its fix ships.
    advisory(1, "ADV-2026-001", "openssl", "1.1.0", "1.1.4", 95, 700)

    # Day 2 — fixed openssl and libwebp releases, then the libwebp advisory.
    release(2, "openssl", ["1.1.4"])
    release(2, "libwebp", ["1.1.0", "1.2.0"])
    advisory(2, "ADV-2026-002", "libwebp", "1.0.0", "1.1.0", 78, 300)

    # Day 3 — upgrades ship and two more advisories arrive.
    release(3, "logkit", ["2.12.0"])
    release(3, "netty", ["4.1.100", "4.1.105"])
    release(3, "requests", ["2.31.0", "2.32.0"])
    release(3, "openssl", ["2.0.0"])
    release(3, "tomlkit", ["0.12.0"])
    advisory(3, "ADV-2026-003", "logkit", "2.10.0", "2.12.0", 65, 200)
    advisory(3, "ADV-2026-004", "netty", "4.1.90", "4.1.100", 58, 120)

    # Day 4 — requests advisory.
    advisory(4, "ADV-2026-005", "requests", "2.28.0", "2.31.0", 45, 80)

    # Day 5 — a lower-severity tomlkit advisory that is later withdrawn.
    advisory(5, "ADV-2026-006", "tomlkit", "0.10.0", "0.12.0", 35, 60)

    # Day 6 — openssl is now known exploited in the wild.
    post("/advisories/ADV-2026-001/exploited", FEED, {"day": 6})

    # Day 8 — the gateway team rolls openssl and netty; libwebp stays behind.
    scan(8, {"prod-gateway": [("openssl", "1.1.4"), ("libwebp", "1.0.1"), ("netty", "4.1.100")]})

    # Day 9 — ADV-2026-002 is amended: worse severity, and only 1.2.0 clears it.
    post(
        "/advisories/ADV-2026-002/amendments",
        FEED,
        {"day": 9, "ranges": [{"introduced": "1.0.0", "fixed": "1.2.0"}], "severity": 88},
    )

    # Day 11 — two teams accept risk instead of upgrading immediately.
    post(
        "/acceptances",
        TEAM_TOKENS["team-data"],
        {"deployment_id": "prod-warehouse", "advisory_id": "ADV-2026-005", "until": 45, "day": 11},
    )
    post(
        "/acceptances",
        TEAM_TOKENS["team-ai"],
        {"deployment_id": "prod-vector", "advisory_id": "ADV-2026-002", "until": 30, "day": 11},
    )

    # Day 12 — ADV-2026-006 is withdrawn; tomlkit exposes nothing again.
    post("/advisories/ADV-2026-006/withdrawal", FEED, {"day": 12})

    # Day 13 — several teams roll upgrades; the ETL fleet still runs old netty.
    scan(13, {"prod-ledger": [("openssl", "1.1.4"), ("netty", "4.1.90"), ("requests", "2.28.0")]})
    scan(13, {"prod-etl": [("logkit", "2.12.0"), ("netty", "4.1.90")]})
    scan(13, {"prod-notifier": [("logkit", "2.12.0")]})

    # Day 16 — auth rolls both of its vulnerable packages.
    scan(16, {"prod-auth": [("openssl", "1.1.4"), ("requests", "2.31.0")]})

    # Day 18 — the fleet learns netty has been exploited since day 14.
    post("/advisories/ADV-2026-004/exploited", FEED, {"day": 18, "since": 14})
    # A no-op rescan establishes today as day 18 for the whole service.
    scan(18, {"prod-checkout": [("openssl", "1.1.1"), ("libwebp", "1.0.0"), ("logkit", "2.10.0")]})

    summary = request("GET", "/summary", OPS)
    exposures = request("GET", "/exposures?as_of=18", OPS)
    print(json.dumps({"summary": summary, "exposure_count": len(exposures["exposures"])}, indent=2))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:  # noqa: BLE001 - CLI script reports the failing API call
        print(f"seed failed: {exc}", file=sys.stderr)
        sys.exit(1)
