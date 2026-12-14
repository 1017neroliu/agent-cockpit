"""只接受枚举值，通知正文和命令输出不进入历史。"""
import fcntl, json, os, sys, time, tempfile
from pathlib import Path
os.umask(0o077)
base = Path.home() / '.agent-cockpit' / 'notifications'
base.mkdir(parents=True, exist_ok=True, mode=0o700)
file = base / 'events.jsonl'
now = int(time.time() * 1000)
agent, kind, channel, status, attempt, reason = sys.argv[1:]
if agent not in ('pi', 'codex', 'claude-code', 'agent'): agent = 'agent'
if kind not in ('test', 'done', 'stuck', 'error', 'interrupted'): kind = 'other'
if channel not in ('terminal', 'local_sound', 'desktop_popup', 'wled', 'bark', 'policy'): sys.exit(1)
if status not in ('accepted', 'failed', 'queued', 'skipped', 'muted', 'quiet'): sys.exit(1)
with (base / '.lock').open('a') as lock:
    fcntl.flock(lock, fcntl.LOCK_EX)
    rows = []
    if file.exists():
        with file.open() as stream:
            for line in stream:
                if json.loads(line)['time'] > now-2592000000: rows.append(line)
    rows.append(json.dumps(dict(time=now, agent=agent, kind=kind, channel=channel, status=status, retry=int(attempt), reason={"http":"HTTP 请求失败","config":"缺少配置","missing":"文件或依赖不可用","delivery":"发送失败"}.get(reason,"")))+'\n')
    with tempfile.NamedTemporaryFile('w',dir=base,delete=False) as temp:
        temp.writelines(rows[-5000:])
    os.replace(temp.name,file)
