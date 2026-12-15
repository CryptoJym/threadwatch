"""Portable runtime configuration. Reads ~/.config/threadwatch/config.json and environment variables."""

from __future__ import annotations

import json
import math
import os
import shutil
import socket
from pathlib import Path
from zoneinfo import ZoneInfo

DEFAULT_PROJECTS = (
    "openai/codex",
    "google-gemini/gemini-cli",
    "anomalyco/opencode",
    "cline/cline",
    "QwenLM/qwen-code",
    "zed-industries/zed",
    "Kilo-Org/kilocode",
)

DEFAULT_FOCUS_BUCKETS = (
    {
        "id": "core_shipping",
        "name": "Core Shipping",
        "description": "Shipping core product features, user-facing releases, and critical fixes.",
        "high_leverage": True,
        "target_share": 0.40,
    },
    {
        "id": "revenue_clients",
        "name": "Revenue & Clients",
        "description": "Customer deliverables, onboarding, growth, and direct revenue work.",
        "high_leverage": True,
        "target_share": 0.20,
    },
    {
        "id": "infra_leverage",
        "name": "Infrastructure & Leverage",
        "description": "Automation, tooling, tests, reliability, and force-multiplying systems.",
        "high_leverage": True,
        "target_share": 0.20,
    },
    {
        "id": "strategy_research",
        "name": "Strategy & Research",
        "description": "Architecture planning, technical exploration, and roadmap decisions.",
        "high_leverage": True,
        "target_share": 0.10,
    },
    {
        "id": "ops_maintenance",
        "name": "Operations & Maintenance",
        "description": "Routine upkeep, triage, dependency chores, and reactive support.",
        "high_leverage": False,
        "target_share": 0.05,
    },
    {
        "id": "personal",
        "name": "Personal",
        "description": "Personal life, learning, and non-work projects.",
        "high_leverage": False,
        "target_share": 0.05,
    },
)

SUPPORTED_SELF_METRICS = (
    "quality",
    "focus",
    "efficiency",
    "improvements",
    "tasks",
    "velocity",
    "streak",
)

DEFAULT_SELF_METRICS = {
    "quality": 30,
    "focus": 30,
    "efficiency": 25,
    "improvements": 15,
}


def config_path() -> Path:
    raw = os.environ.get("THREADWATCH_CONFIG")
    if raw:
        return Path(raw).expanduser()
    return Path.home() / ".config" / "threadwatch" / "config.json"


def load_config() -> dict:
    path = config_path()
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _get(env_key: str, cfg_key: str, default=None):
    val = os.environ.get(env_key)
    if val is not None and val != "":
        return val
    cfg = load_config()
    if cfg_key in cfg and cfg[cfg_key] not in (None, ""):
        return cfg[cfg_key]
    return default


def timezone_name() -> str:
    return str(_get("THREADWATCH_TZ", "timezone", "UTC"))


def tz() -> ZoneInfo:
    return ZoneInfo(timezone_name())


def owner_login() -> str:
    return str(_get("THREADWATCH_OWNER", "github_login", "")).strip()


def display_name() -> str:
    name = str(_get("THREADWATCH_DISPLAY_NAME", "display_name", "")).strip()
    if name:
        return name
    login = owner_login()
    return f"@{login}" if login else "Builder"


def avatar_url() -> str:
    explicit = str(_get("THREADWATCH_AVATAR_URL", "avatar_url", "")).strip()
    if explicit:
        return explicit
    login = owner_login()
    return f"https://github.com/{login}.png?size=240" if login else ""


def host_label() -> str:
    default_host = socket.gethostname().split(".")[0] or "Local"
    return str(_get("THREADWATCH_HOST_LABEL", "host_label", default_host))


def hub_host() -> str:
    return str(_get("THREADWATCH_HUB_HOST", "hub_host", "")).strip()


def publish_endpoint() -> str:
    return str(_get("THREADWATCH_ENDPOINT", "publish_endpoint", "")).strip()


def companies() -> list[str]:
    env_val = os.environ.get("THREADWATCH_COMPANIES", "").strip()
    if env_val:
        return [item.strip() for item in env_val.split(",") if item.strip()]
    cfg_val = load_config().get("companies")
    if isinstance(cfg_val, list):
        return [str(item).strip() for item in cfg_val if str(item).strip()]
    return []


def league_projects() -> tuple[str, ...]:
    env_val = os.environ.get("THREADWATCH_PROJECTS", "").strip()
    if env_val:
        items = tuple(item.strip() for item in env_val.split(",") if item.strip())
        if items:
            return items
    cfg_val = load_config().get("league_projects")
    if isinstance(cfg_val, list) and cfg_val:
        return tuple(str(item).strip() for item in cfg_val if str(item).strip())
    return DEFAULT_PROJECTS


def release_sites() -> list[tuple[str, str, str]]:
    cfg_val = load_config().get("release_sites")
    if not isinstance(cfg_val, list):
        return []
    sites = []
    for item in cfg_val:
        if isinstance(item, dict) and all(k in item for k in ("site", "repo", "environment")):
            sites.append((str(item["site"]), str(item["repo"]), str(item["environment"])))
        elif isinstance(item, (list, tuple)) and len(item) == 3:
            sites.append((str(item[0]), str(item[1]), str(item[2])))
    return sites


def gh_bin() -> str:
    return str(_get("THREADWATCH_GH_BIN", "gh_bin", shutil.which("gh") or "gh"))


def agy_bin() -> str:
    default_agy = shutil.which("agy") or str(Path.home() / ".local/bin/agy")
    return str(_get("THREADWATCH_AGY_BIN", "agy_bin", default_agy))


def classifier_model() -> str:
    return str(_get("THREADWATCH_CLASSIFIER_MODEL", "classifier_model", "gemini-4-neon"))


def classifier_effort() -> str:
    return str(_get("THREADWATCH_CLASSIFIER_EFFORT", "classifier_effort", "xhigh"))


def focus_buckets() -> list[dict]:
    cfg_val = load_config().get("focus_buckets")
    if isinstance(cfg_val, list):
        parsed = []
        seen = set()
        for item in cfg_val:
            if not isinstance(item, dict):
                continue
            bid = str(item.get("id", "")).strip()
            name = str(item.get("name", "")).strip()
            if not bid or not name or bid in seen:
                continue
            seen.add(bid)
            raw_share = item.get("target_share", 0.0)
            try:
                share = float(raw_share)
            except (TypeError, ValueError):
                share = 0.0
            share = max(0.0, min(1.0, share))
            parsed.append(
                {
                    "id": bid,
                    "name": name,
                    "description": str(item.get("description", "")).strip(),
                    "high_leverage": bool(item.get("high_leverage", True)),
                    "target_share": share,
                }
            )
        if parsed:
            return parsed
    return [dict(item) for item in DEFAULT_FOCUS_BUCKETS]


def priority_projects() -> list[str]:
    env_val = os.environ.get("THREADWATCH_PRIORITY_PROJECTS", "").strip()
    if env_val:
        return [item.strip() for item in env_val.split(",") if item.strip()]
    cfg_val = load_config().get("priority_projects")
    if isinstance(cfg_val, list):
        return [str(item).strip() for item in cfg_val if str(item).strip()]
    return []


def self_metric_weights() -> dict[str, int]:
    cfg_val = load_config().get("self_metrics")
    if isinstance(cfg_val, dict):
        parsed = {}
        for k, v in cfg_val.items():
            key = str(k).strip().lower()
            if key not in SUPPORTED_SELF_METRICS:
                continue
            if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
                continue
            weight = int(round(v))
            if weight > 0:
                parsed[key] = weight
        if parsed and sum(parsed.values()) > 0:
            return parsed
    return dict(DEFAULT_SELF_METRICS)


def manager_model() -> str:
    return str(_get("THREADWATCH_MANAGER_MODEL", "manager_model", classifier_model())).strip()


def manager_effort() -> str:
    return str(_get("THREADWATCH_MANAGER_EFFORT", "manager_effort", classifier_effort())).strip()


def manager_rollover_cycles() -> int:
    raw = _get("THREADWATCH_MANAGER_ROLLOVER", "manager_rollover_cycles", 24)
    try:
        val = int(raw)
        return val if val >= 1 else 24
    except (TypeError, ValueError):
        return 24


def manager_fallback_host() -> str:
    return str(_get("THREADWATCH_MANAGER_FALLBACK_HOST", "manager_fallback_host", "")).strip()


def manager_fallback_dir() -> str:
    return str(_get("THREADWATCH_MANAGER_FALLBACK_DIR", "manager_fallback_dir", "")).strip()


def manager_fallback_python() -> str:
    return str(
        _get("THREADWATCH_MANAGER_FALLBACK_PYTHON", "manager_fallback_python", "python3")
    ).strip()


def hindsight_url() -> str:
    return str(_get("THREADWATCH_HINDSIGHT_URL", "hindsight_url", "")).strip().rstrip("/")


def hindsight_bank() -> str:
    return str(_get("THREADWATCH_HINDSIGHT_BANK", "hindsight_bank", "threadwatch-manager")).strip()


def manager_chat_base_url() -> str:
    explicit = str(_get("THREADWATCH_MANAGER_CHAT_URL", "manager_chat_url", "")).strip().rstrip("/")
    if explicit:
        return explicit
    pub = publish_endpoint()
    if pub.endswith("/publish"):
        return pub[: -len("/publish")]
    return ""


def credentials_path() -> Path:
    raw = os.environ.get("THREADWATCH_CREDENTIALS")
    if raw:
        return Path(raw).expanduser()
    return config_path().parent / "credentials.json"


def device_token() -> str:
    env_val = os.environ.get("THREADWATCH_DEVICE_TOKEN", "").strip()
    if env_val:
        return env_val
    cfg_val = load_config().get("device_token")
    if isinstance(cfg_val, str) and cfg_val.strip():
        return cfg_val.strip()
    cred_file = credentials_path()
    if cred_file.is_file():
        try:
            data = json.loads(cred_file.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                tok = data.get("device_token")
                if isinstance(tok, str) and tok.strip():
                    return tok.strip()
        except (OSError, ValueError):
            pass
    return ""
