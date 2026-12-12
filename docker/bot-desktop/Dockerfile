FROM debian:bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       xvfb x11vnc websockify xfce4-panel xfwm4 xfdesktop4 xfce4-terminal thunar \
       xfce4-settings greybird-gtk-theme openbox tint2 rofi feh papirus-icon-theme \
       fonts-noto-cjk fonts-jetbrains-mono fonts-dejavu-core git openssh-client \
       python3 python3-venv nodejs npm curl ca-certificates dbus-x11 xclip xdotool \
       procps librsvg2-bin \
    && rm -rf /var/lib/apt/lists/*

ENV DISPLAY=:1 VNC_RESOLUTION=1440x900 ORIA_DESKTOP_STYLE=gnome-clean ORIA_PROFILES="" LANG=C.UTF-8
COPY wallpapers/ /usr/share/oria-bot-desktop/wallpapers/
COPY themes/ /usr/share/oria-bot-desktop/themes/
RUN ln -s /usr/share/oria-bot-desktop/themes/omarchy/Oria-Obsidian /usr/share/themes/Oria-Obsidian
COPY start-bot-desktop.sh /usr/local/bin/start-bot-desktop.sh
RUN chmod 0755 /usr/local/bin/start-bot-desktop.sh

WORKDIR /workspace
EXPOSE 5901/tcp 6080/tcp
HEALTHCHECK --interval=5s --timeout=3s --start-period=15s --retries=3 \
    CMD ["python3", "-c", "import re, socket, sys; conn = socket.create_connection(('127.0.0.1', 5901), timeout=1); banner = conn.makefile('rb').read(12); sys.exit(0 if re.fullmatch(rb'RFB [0-9]{3}\\.[0-9]{3}\\n', banner) else 1)"]
ENTRYPOINT ["/usr/local/bin/start-bot-desktop.sh"]
