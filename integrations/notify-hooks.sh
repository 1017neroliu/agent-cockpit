# Agent Cockpit 事件钩子。仅传递已分类的状态，不传递通知内容。
cockpit_event() {
    local event_kind="$KIND"
    [ "$CMD" = test ] && event_kind=test
    python3 "$HOME/.agent-cockpit/integrations/events.py" "$AGENT" "$event_kind" "$1" "$2" "${3:-0}" "${4:-none}" >/dev/null 2>&1 || :
}
cockpit_channel() {
    local channel="$1" result state reason=none
    shift
    result=$("$@")
    case "$result" in
        *✗*|HTTP*) state=failed ;;
        *跳过*) state=skipped ;;
        *已排队*) printf "%s" "$result"; return ;;
        *已播放*) state=queued ;;
        *) state=accepted ;;
    esac
    case "$result" in
        *HTTP*) reason=http ;;
        *未填*|*未配置*) reason=config ;;
        *未找到*|*不存在*) reason=missing ;;
        *失败*) reason=delivery ;;
    esac
    cockpit_event "$channel" "$state" "${COCKPIT_RETRY:-0}" "$reason"
    printf '%s' "$result"
}
cockpit_quiet() {
    local interval start end now
    interval=$(conf_get quiet_hours '')
    [[ "$interval" =~ ^([01][0-9]|2[0-3]):[0-5][0-9]-([01][0-9]|2[0-3]):[0-5][0-9]$ ]] || return 1
    start=${interval%-*}; end=${interval#*-}; now=$(date +%H:%M)
    if [[ "$start" < "$end" ]]; then [[ "$now" < "$end" && ! "$now" < "$start" ]]
    else [[ "$start" != "$end" && ( "$now" < "$end" || ! "$now" < "$start" ) ]]; fi
}
