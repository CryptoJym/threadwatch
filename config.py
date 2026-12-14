"""Portable runtime configuration. Reads ~/.config/threadwatch/config.json and environment variables."""

from __future__ import annotations

import json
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
