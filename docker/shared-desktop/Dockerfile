FROM debian:bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       xvfb openbox x11vnc websockify xterm python3 bash curl git ca-certificates fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/*

ENV DISPLAY=:1 VNC_RESOLUTION=1280x800
COPY start-desktop.sh /usr/local/bin/start-shared-desktop
RUN chmod 0755 /usr/local/bin/start-shared-desktop
WORKDIR /workspace
EXPOSE 6080/tcp
HEALTHCHECK --interval=3s --timeout=2s --start-period=10s --retries=3 \
    CMD python3 -c 'import socket; socket.create_connection(("127.0.0.1", 6080), 1).close(); assert socket.create_connection(("127.0.0.1", 5900), 1).recv(4) == b"RFB "'
ENTRYPOINT ["/usr/local/bin/start-shared-desktop"]
