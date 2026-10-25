from __future__ import annotations

import hashlib
import os
from datetime import date, datetime, timedelta, timezone
from typing import Any

from .integrations.github_integration import GitHubIntegration
from .integrations.leetcode_integration import LeetCodeIntegration


def build_dashboard_payload() -> dict[str, Any]:
    now = datetime.now(timezone.utc)
    github = _build_github_snapshot(now)
    leetcode = _build_leetcode_snapshot(now)

    return {
        "generated_at": now.isoformat(),
        "server_time": now.astimezone().isoformat(),
        "mode": "live" if _should_use_live_data() else "demo",
        "github": github,
        "leetcode": leetcode,
        "shortcuts": [
            {"key": "Ctrl/⌘ + K", "label": "Open command palette"},
            {"key": "R", "label": "Refresh data"},
            {"key": "G", "label": "Focus GitHub"},
            {"key": "L", "label": "Focus LeetCode"},
            {"key": "?", "label": "Toggle help"},
        ],
    }


def _build_github_snapshot(now: datetime) -> dict[str, Any]:
    demo = _demo_github_snapshot(now)
    if not _should_use_live_data():
        return demo

    username = os.getenv("GITHUB_USERNAME")
    token = os.getenv("GITHUB_TOKEN")

    try:
        settings = {"activity_days": 28, "max_repos": 6}
        if username:
            settings["username"] = username

        integration = GitHubIntegration(settings=settings)
        if token:
            integration.authenticate(token)

        user = integration.get_user_info()
        contributions = integration.get_activity_contributions(days=28)
        series = contributions.get("days", [])
        today_count = series[-1]["count"] if series else 0

        return {
            "source": "live",
            "name": user.get("name") or user.get("login") or "GitHub",
            "username": user.get("login") or username,
            "avatar_url": user.get("avatar_url"),
            "profile_url": user.get("html_url"),
            "headline": _activity_headline(today_count, "commits"),
            "today": {
                "label": "Committed today",
                "active": today_count > 0,
                "count": today_count,
            },
            "stats": {
                "followers": user.get("followers", 0),
                "public_repos": user.get("public_repos", 0),
                "streak": contributions.get("current_streak", 0),
                "best_streak": contributions.get("longest_streak", 0),
            },
            "graph": _normalize_series(series, 28),
        }
    except Exception as exc:
        demo["source"] = "demo"
        demo["note"] = str(exc)
        return demo


def _build_leetcode_snapshot(now: datetime) -> dict[str, Any]:
    demo = _demo_leetcode_snapshot(now)
    if not _should_use_live_data():
        return demo

    username = os.getenv("LEETCODE_USERNAME")
    token = os.getenv("LEETCODE_SESSION")

    try:
        settings = {"recent_submissions_limit": 5, "track_streaks": True}
        if username:
            settings["username"] = username

        integration = LeetCodeIntegration(settings=settings)
        if token:
            integration.authenticate(token)

        user = integration.get_user_info()
        streak = integration.get_streak(days=28)
        series = streak.get("days", []) if streak and streak.get("available", True) else []
        today_count = series[-1]["count"] if series else 0

        contest = integration.get_contest_ranking()
        solved = user.get("solved", {})

        return {
            "source": "live",
            "name": user.get("name") or user.get("username") or "LeetCode",
            "username": user.get("username") or username,
            "avatar_url": user.get("avatar_url"),
            "profile_url": user.get("profile_url"),
            "headline": _activity_headline(today_count, "solves"),
            "today": {
                "label": "Solved today",
                "active": today_count > 0,
                "count": today_count,
            },
            "stats": {
                "solved": solved.get("all", 0),
                "easy": solved.get("easy", 0),
                "medium": solved.get("medium", 0),
                "hard": solved.get("hard", 0),
                "streak": streak.get("current_streak", 0) if streak else 0,
                "best_streak": streak.get("longest_streak", 0) if streak else 0,
                "rating": contest.get("rating") if contest else None,
            },
            "graph": _normalize_series(series, 28),
        }
    except Exception as exc:
        demo["source"] = "demo"
        demo["note"] = str(exc)
        return demo


def _demo_github_snapshot(now: datetime) -> dict[str, Any]:
    series = _generate_demo_series("github", now.date(), 28, today_bias=0.7)
    today_count = series[-1]["count"] if series else 0
    return {
        "source": "demo",
        "name": "GitHub",
        "username": os.getenv("GITHUB_USERNAME") or "demo-user",
        "headline": _activity_headline(today_count, "commits"),
        "today": {
            "label": "Committed today",
            "active": today_count > 0,
            "count": today_count,
        },
        "stats": {
            "followers": 128,
            "public_repos": 42,
            "streak": _series_streak(series),
            "best_streak": 11,
        },
        "graph": series,
    }


def _demo_leetcode_snapshot(now: datetime) -> dict[str, Any]:
    series = _generate_demo_series("leetcode", now.date(), 28, today_bias=0.55)
    today_count = series[-1]["count"] if series else 0
    solved = 368
    return {
        "source": "demo",
        "name": "LeetCode",
        "username": os.getenv("LEETCODE_USERNAME") or "demo-user",
        "headline": _activity_headline(today_count, "solves"),
        "today": {
            "label": "Solved today",
            "active": today_count > 0,
            "count": today_count,
        },
        "stats": {
            "solved": solved,
            "easy": 171,
            "medium": 173,
            "hard": 24,
            "streak": _series_streak(series),
            "best_streak": 19,
            "rating": 1820,
        },
        "graph": series,
    }


def _should_use_live_data() -> bool:
    mock = os.getenv("MOCK")
    if mock is not None:
        return mock.strip().lower() in {"0", "false", "no", "live"}

    return any(
        os.getenv(name)
        for name in (
            "GITHUB_USERNAME",
            "GITHUB_TOKEN",
            "LEETCODE_USERNAME",
            "LEETCODE_SESSION",
        )
    )


def _normalize_series(series: list[dict[str, Any]], window: int) -> list[dict[str, Any]]:
    trimmed = series[-window:]
    if len(trimmed) < window:
        start = date.fromisoformat(trimmed[0]["date"]) if trimmed else datetime.now(timezone.utc).date()
        missing = window - len(trimmed)
        padding = [
            {"date": (start - timedelta(days=missing - index)).isoformat(), "count": 0}
            for index in range(missing)
        ]
        return padding + trimmed
    return trimmed


def _generate_demo_series(seed: str, today: date, days: int, today_bias: float) -> list[dict[str, Any]]:
    series: list[dict[str, Any]] = []
    seed_value = int(hashlib.sha256(seed.encode("utf-8")).hexdigest()[:8], 16)
    for offset in range(days):
        day = today - timedelta(days=days - offset - 1)
        phase = (seed_value + offset * 17) % 11
        base = phase % 4
        count = max(0, min(4, base + (1 if offset % 5 == 0 else 0)))
        if offset == days - 1:
            count = 1 if today_bias > 0.5 else 0
        elif offset > days - 4 and count == 0:
            count = 1
        series.append({"date": day.isoformat(), "count": count})
    return series


def _series_streak(series: list[dict[str, Any]]) -> int:
    streak = 0
    for item in reversed(series):
        if item["count"] == 0:
            break
        streak += 1
    return streak


def _activity_headline(count: int, noun: str) -> str:
    if count > 1:
        return f"{count} {noun} today"
    if count == 1:
        return f"1 {noun[:-1] if noun.endswith('s') else noun} today"
    return f"No {noun} yet today"
