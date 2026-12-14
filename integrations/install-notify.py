"""仅修改已识别的 Bash 通知核心，保留备份并验证语法。"""
from pathlib import Path
import shutil, subprocess, time, os
home=Path.home()
core=home/'.agent-notify/core/notify.sh'
assets=home/'.agent-cockpit/integrations'
assets.mkdir(parents=True, exist_ok=True)
for name in ['events.py','notify-hooks.sh']:
    src=Path(__file__).with_name(name)
    if src.resolve() != (assets/name).resolve(): shutil.copy2(src,assets/name)
s=core.read_text()
if 'notify-hooks.sh' in s: raise SystemExit(0)
def change(old,new):
    global s
    if s.count(old)!=1: raise SystemExit('通知组件版本不兼容，未替换')
    s=s.replace(old,new)
change('set -u','set -u\nsource "$HOME/.agent-cockpit/integrations/notify-hooks.sh"')
change('    if ! agent_enabled "$AGENT"; then','''    if [ "$CMD" != test ] && cockpit_quiet; then cockpit_event policy quiet; return 0; fi
    if ! agent_enabled "$AGENT"; then
        cockpit_event policy muted''')
for name,func in [('terminal','terminal'),('local_sound','sound'),('desktop_popup','popup'),('bark','bark'),('wled','wled')]:
    change('$(ch_'+func+' ', '$(cockpit_channel '+name+' ch_'+func+' ')
for func in ['bark','wled']:
    begin=s.index('ch_'+func+'()'); end=s.index('\n}',begin)
    block=s[begin:end]; i=block.rindex('    else\n'); j=block.rindex('    fi')
    params='"$1" "$2" "$3" "$4"' if func=='bark' else '"$1"'
    change(block,block[:i]+f'''    else
        (cockpit_channel {func} ch_{func} {params} yes >/dev/null 2>&1 & ) 2>/dev/null
        echo "已排队"
'''+block[j:])
change('        notify-send -a "$(agent_label "$AGENT")" -u "$3" -t 10000 "$1" "$2" >/dev/null 2>&1','        notify-send -a "$(agent_label "$AGENT")" -u "$3" -t 10000 "$1" "$2" >/dev/null 2>&1 || { echo "✗ 发送失败"; return; }')
change('    ENABLED_AGENTS=$(conf_get agents "")','''    ENABLED_AGENTS=$(conf_get agents "")
    if [ "$(conf_get auto_mode no)" = yes ]; then
        if [ "$PRESENCE" = away ]; then LOCAL_SOUND=no; DESKTOP_POPUP=no; BARK=yes
        else LOCAL_SOUND=yes; DESKTOP_POPUP=yes; BARK=no; fi
    fi''')
change('do_mode() {','''do_mode() {
    case "$1" in
      auto) set_opt auto_mode yes; return ;;
      phone|local|all|off) set_opt auto_mode no ;;
    esac''')
change('        echo "已设置 $1=$2 (立即生效)"','        echo "已设置 $1（立即生效）"')
tmp=core.with_suffix('.cockpit-tmp'); tmp.write_text(s);tmp.chmod(0o700)
subprocess.run(['bash','-n',str(tmp)],check=True)
backup=core.with_name('notify.sh.bak-cockpit-'+str(int(time.time())))
shutil.copy2(core,backup);os.replace(tmp,core);print(backup)
