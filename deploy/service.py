"""Install or remove per-user macOS LaunchAgents for local Threadwatch collectors."""

import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import time

home = Path.home()
root = Path(os.environ.get("THREADWATCH_HOME", home / ".local/share/threadwatch")).expanduser()
app = root / "app"
python_bin = shutil.which("python3") or sys.executable
os.umask(0o077)
root.mkdir(exist_ok=True, parents=True)
root.chmod(0o700)
gui = "gui/" + str(os.getuid())

for role in sys.argv[2:]:
    label = "io.threadwatch." + role
    path = home / "Library/LaunchAgents" / (label + ".plist")
    subprocess.run(["launchctl", "bootout", gui + "/" + label], capture_output=True)
    if sys.argv[1] == "stop":
        path.unlink(missing_ok=True)
        continue
    entry = {
        "local": ["sync.py", "local"],
        "edge": ["sync.py", "edge"],
        "neon": ["neon.py"],
        "manager": ["manager.py"],
        "league": ["league.py"],
        "history": ["neon.py", "history"],
        "publish": ["publish.py"],
        "calendar": ["refresh.py", "github"],
        "activity": ["refresh.py", "activity"],
    }[role]
    log = str(root / (role + ".log"))
    spec = dict(
        Label=label,
        ProgramArguments=[python_bin, "-u", *entry],
        WorkingDirectory=str(app),
        RunAtLoad=True,
        KeepAlive=True,
        ThrottleInterval=15,
        EnvironmentVariables={
            "PATH": str(home / ".local/bin")
            + ":/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
        },
        StandardOutPath=log,
        StandardErrorPath=log,
    )
    path.write_bytes(plistlib.dumps(spec))
    for _ in range(10):
        r = subprocess.run(["launchctl", "bootstrap", gui, str(path)], capture_output=True)
        if not r.returncode:
            break
        time.sleep(1)
    else:
        raise RuntimeError(r.stderr.decode())
    print(label, "installed")
