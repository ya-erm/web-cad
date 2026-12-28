"""Add the WebCAD route to the VM's bind-mounted Caddyfile, keeping its inode."""
import fcntl
from pathlib import Path
import subprocess
import time

root = Path('/root/caddy')
config = root / 'Caddyfile'
route = Path(__file__).with_name('Caddyfile.fragment').read_text()
def caddy(action, content):
    subprocess.run(['docker', 'exec', '-i', 'caddy', 'caddy', action, '--config', '-', '--adapter', 'caddyfile'],
                   input=content, text=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)

with (root / 'deployment.lock').open('a') as lock:
    fcntl.flock(lock, fcntl.LOCK_EX)
    original = config.read_text()
    if route in original:
        raise SystemExit('Already installed')
    marker = 'vm.ya-erm.ru {\n'
    previous = route.replace('8MB', '160KB')
    if original.count(previous) == 1:
        new = original.replace(previous, route, 1)
    elif not original.startswith(marker) or '/webcad-ai/' in original:
        raise SystemExit('Check existing route')
    else:
        new = marker + route + '\n' + original[len(marker):]
    caddy('validate', new)
    backup = root / ('Caddyfile.before-webcad-' + str(time.time_ns()))
    backup.touch(mode=0o600, exist_ok=False)
    backup.write_text(original)
    if config.read_text() != original:
        raise SystemExit('Concurrent change')
    try:
        config.write_text(new)
        caddy('reload', new)
    except Exception:
        config.write_text(original)
        caddy('reload', original)
        raise
    print('Installed, previous config in', backup)
