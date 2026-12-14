"""Run Gunicorn and, when configured, one Firebase sender in the app container."""
import os
import signal
import subprocess
import threading
import time

from crm_push_hours import seconds_until_delivery


def main():
    web = [
        'gunicorn', '--bind', '0.0.0.0:' + (os.getenv('PORT') or '8080'),
        '--workers', '2', '--threads', '4', '--timeout', '60', 'server:create_app()',
    ]
    push = ['flask', '--app', 'server:create_app', 'push-worker']
    if not (os.getenv('FCM_PROJECT_ID') and os.getenv('FCM_SERVICE_ACCOUNT_JSON')):
        os.execvp(web[0], web)

    stopping = threading.Event()

    def stop(signum, frame):
        stopping.set()

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)

    web_env = dict(os.environ)
    del web_env['FCM_SERVICE_ACCOUNT_JSON']
    server = subprocess.Popen(web, env=web_env)
    sender = None
    retry_at = 0
    try:
        while not stopping.is_set() and server.poll() is None:
            now = time.monotonic()
            if (not seconds_until_delivery(time.time()) and now >= retry_at
                    and (sender is None or sender.poll() is not None)):
                print('Starting CRM push worker', flush=True)
                sender = subprocess.Popen(push)
                retry_at = now + 30
            stopping.wait(1)
        return server.returncode or 0
    finally:
        children = [child for child in (server, sender) if child is not None]
        for child in children:
            if child.poll() is None:
                child.terminate()
        deadline = time.monotonic() + 30
        for child in children:
            try:
                child.wait(timeout=max(0, deadline - time.monotonic()))
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()


if __name__ == '__main__':
    raise SystemExit(main())
