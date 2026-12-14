"""Local collector daemon. Writes directly to the local ledger or forwards via SSH to an optional hub."""

from concurrent.futures import ThreadPoolExecutor
import gzip
import json
import os
import subprocess
import sys
import time

import config
from ledger import ROOT, accept, dump, init, now
from sources import Collector


def receive(host=None):
    packet = json.loads(gzip.decompress(sys.stdin.buffer.read()))
    accept(packet, host or packet.get("host") or "Remote")
    print("committed")


def flush():
    hub = config.hub_host()
    if not hub:
        raise RuntimeError("Set THREADWATCH_HUB_HOST or hub_host in config.json for edge forwarding")
    for path in sorted((ROOT / "outbox").glob("*.gz")):
        command = [
            "ssh",
            "-oBatchMode=yes",
            "-oConnectTimeout=8",
            "-oControlPath=~/.ssh/tw-%C",
            "-oControlMaster=auto",
            "-oControlPersist=6m",
            hub,
            "cd ~/.local/share/threadwatch/app && python3 sync.py receive",
        ]
        with path.open("rb") as file:
            result = subprocess.run(command, stdin=file, stdout=subprocess.PIPE, timeout=50)
        if result.returncode or result.stdout.strip() != b"committed":
            raise RuntimeError("Hub unavailable")
        path.unlink()


def collect(local=True, once=False):
    out = ROOT / "outbox"
    label = config.host_label()
    if local:
        init()
    else:
        out.mkdir(mode=0o700, parents=True, exist_ok=True)
    fast, slow = Collector(), Collector()
    pool = ThreadPoolExecutor(max_workers=1)
    pending = None
    last_slow = 0
    extra = {}
    last = 0
    while True:
        if pending is None and now() - last_slow >= 24:
            pending = pool.submit(slow.collect, ("T3", "Grok", "Cursor", "Claude"))
        packet = fast.collect(("Codex", "Antigravity"))
        if pending is not None and (once or pending.done()):
            data = pending.result()
            last_slow = data["at"]
            extra = data["health"]
            packet["events"] += data["events"]
            packet["pulses"].update(data["pulses"])
            pending = None
        packet["health"].update(extra)
        packet["host"] = label
        if packet["events"] or now() - last >= 30:
            if local:
                accept(packet, label)
            else:
                dest = out / (str(time.time_ns()) + ".gz")
                dest.with_suffix(".tmp").write_bytes(
                    gzip.compress(dump(packet).encode(), compresslevel=2)
                )
                dest.with_suffix(".tmp").replace(dest)
            last = now()
        if not local:
            try:
                flush()
            except (OSError, RuntimeError, subprocess.TimeoutExpired) as e:
                print(type(e).__name__, "queued for retry", flush=True)
        if once:
            break
        time.sleep(6)


if __name__ == "__main__":
    os.umask(0o077)
    mode = sys.argv[1] if len(sys.argv) > 1 else "local"
    if mode == "receive":
        receive(sys.argv[2] if len(sys.argv) > 2 else None)
    else:
        collect(mode != "edge", "--once" in sys.argv)
