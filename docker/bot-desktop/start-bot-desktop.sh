#!/bin/bash
set -euo pipefail
umask 077

fail() {
    printf '%s\n' "$*" >&2
    exit 1
}

: "${VNC_PASSWORD:?VNC_PASSWORD is required}"
export -n VNC_PASSWORD
[[ $VNC_PASSWORD != *$'\n'* && $VNC_PASSWORD != *$'\r'* ]] \
    || fail 'VNC_PASSWORD must be a single line'

resolution=${VNC_RESOLUTION:-1440x900}
[[ $resolution =~ ^[1-9][0-9]{1,3}x[1-9][0-9]{1,3}$ ]] \
    || fail 'Invalid VNC_RESOLUTION (expected WIDTHxHEIGHT)'

style=${ORIA_DESKTOP_STYLE:-gnome-clean}
case $style in
    gnome-clean) wallpaper_name=oria-obsidian ;;
    omarchy) wallpaper_name=oria-omarchy ;;
    *) fail "Unknown ORIA_DESKTOP_STYLE: $style" ;;
esac

# The interactive form writes the RFB password file without a password argument.
# VNC authentication uses eight bytes, irrespective of the input length.
password_file=$(mktemp /tmp/.oria-vncpass.XXXXXXXX)
trap 'rm -f -- "$password_file"' EXIT
if ! LC_ALL=C printf '%.8s\n%.8s\ny\n' "$VNC_PASSWORD" "$VNC_PASSWORD" \
    | x11vnc -storepasswd "$password_file" >/dev/null 2>&1; then
    fail 'Could not create the VNC password file'
fi
unset VNC_PASSWORD
chmod 600 "$password_file"
mv -fT -- "$password_file" /tmp/.vncpass
trap - EXIT

# System scope keeps a read-only user .gitconfig usable.
git config --system --get-all safe.directory '^/workspace$' >/dev/null \
    || git config --system --add safe.directory /workspace

assets=/usr/share/oria-bot-desktop
state=/run/oria-bot-desktop
theme=$assets/themes/$style
export DISPLAY=${DISPLAY:-:1}
export XDG_CONFIG_HOME=${XDG_CONFIG_HOME:-"$HOME/.config"}
export XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-"$state/xdg-runtime"}
mkdir -p -- "$state" "$XDG_CONFIG_HOME/xfce4/terminal" "$XDG_RUNTIME_DIR"
cp -- "$assets/themes/terminalrc" "$XDG_CONFIG_HOME/xfce4/terminal/terminalrc"

bootstrap_profiles() {
    local profile
    local -a profiles
    mkdir -p -- "$state/profiles"
    # A Docker restart can reuse the filesystem. Reflect this run's selection.
    rm -f -- "$state/profiles/"{browser,devtools,docs-rpe,always-on}
    [[ -n ${ORIA_PROFILES:-} ]] || return 0
    IFS=, read -r -a profiles <<< "${ORIA_PROFILES:-}"
    for profile in "${profiles[@]}"; do
        profile=${profile#"${profile%%[![:space:]]*}"}
        profile=${profile%"${profile##*[![:space:]]}"}
        case $profile in
            browser|devtools|docs-rpe|always-on) : > "$state/profiles/$profile" ;;
            '') ;;
            *) printf 'Ignoring unknown ORIA_PROFILES entry: %s\n' "$profile" >&2 ;;
        esac
    done
}

bootstrap_profiles
wallpaper=$assets/wallpapers/$wallpaper_name.svg
if command -v rsvg-convert >/dev/null \
    && rsvg-convert --output "$state/wallpaper.png" "$wallpaper"; then
    wallpaper=$state/wallpaper.png
fi

if [[ $style == gnome-clean ]]; then
    channels=$XDG_CONFIG_HOME/xfce4/xfconf/xfce-perchannel-xml
    mkdir -p -- "$channels" "$XDG_CONFIG_HOME/xfce4/panel" "$XDG_CONFIG_HOME/gtk-3.0"
    cp -- "$theme/"{xfce4-panel,xfwm4,xsettings}.xml "$channels/"
    sed "s|@WALLPAPER@|$wallpaper|g" "$theme/xfce4-desktop.xml" > "$channels/xfce4-desktop.xml"
    cp -R -- "$theme/panel/." "$XDG_CONFIG_HOME/xfce4/panel/"
    cp -- "$theme/gtk.css" "$XDG_CONFIG_HOME/gtk-3.0/gtk.css"
    export XDG_CURRENT_DESKTOP=XFCE
else
    mkdir -p -- "$XDG_CONFIG_HOME/rofi"
    cp -- "$theme/config.rasi" "$XDG_CONFIG_HOME/rofi/config.rasi"
    export XDG_CURRENT_DESKTOP=Openbox
    export GTK_THEME=Adwaita:dark
fi

Xvfb "$DISPLAY" -screen 0 "${resolution}x24" -nolisten tcp &
x_pid=$!
for ((attempt=0; attempt<100; attempt++)); do
    kill -0 "$x_pid" 2>/dev/null || fail 'Xvfb exited during startup'
    if xdotool getdisplaygeometry >/dev/null 2>&1; then
        break
    fi
    sleep 0.05
done
(( attempt < 100 )) || fail 'Xvfb did not become ready'

if [[ $style == gnome-clean ]]; then
    dbus-run-session -- bash -c '
        xfsettingsd --no-daemon &
        xfwm4 &
        xfdesktop &
        exec xfce4-panel
    ' &
else
    feh --no-fehbg --bg-fill "$wallpaper" || printf 'Could not set the Omarchy wallpaper\n' >&2
    dbus-run-session -- bash -c '
        openbox --config-file "$1" &
        exec tint2 -c "$2"
    ' _ "$theme/rc.xml" "$theme/tint2rc" &
fi

x11vnc -display "$DISPLAY" -listen 0.0.0.0 -rfbport 5901 -no6 \
    -forever -shared -rfbauth /tmp/.vncpass &
exec websockify 0.0.0.0:6080 127.0.0.1:5901
