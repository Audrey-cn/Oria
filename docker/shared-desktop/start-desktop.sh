#!/bin/bash
set -eu

: "${VNC_PASSWORD:?VNC_PASSWORD is required}"
resolution=${VNC_RESOLUTION:-1280x800}
[[ $resolution =~ ^[1-9][0-9]{1,3}x[1-9][0-9]{1,3}$ ]] || { echo 'Invalid VNC_RESOLUTION' >&2; exit 1; }
umask 077
# RFB authentication uses the first eight bytes. Feed the interactive form via
# stdin so neither the password nor its prefix appears in process arguments.
export -n VNC_PASSWORD
printf '%.8s\n%.8s\ny\n' "$VNC_PASSWORD" "$VNC_PASSWORD" | x11vnc -storepasswd /tmp/.vncpass >/dev/null 2>&1
chmod 600 /tmp/.vncpass
unset VNC_PASSWORD

export DISPLAY=:1
Xvfb "$DISPLAY" -screen 0 "${resolution}x24" -nolisten tcp &
x_pid=$!
for ((i=0; i<100; i++)); do
    [[ -S /tmp/.X11-unix/X1 ]] && break
    kill -0 "$x_pid" || exit 1
    sleep 0.05
done
[[ -S /tmp/.X11-unix/X1 ]] || { echo 'X display did not start' >&2; exit 1; }

openbox &
xterm -fa 'DejaVu Sans Mono' -fs 11 &
x11vnc -display "$DISPLAY" -rfbport 5900 -localhost -forever -shared -rfbauth /tmp/.vncpass &
exec websockify 0.0.0.0:6080 127.0.0.1:5900
