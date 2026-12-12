# Oria Bot-Computer

The Debian Bookworm Slim image includes Xvfb, x11vnc and websockify, both desktop
presets, a terminal and file manager, Papirus icons, Noto CJK and JetBrains Mono
fonts. It also includes Git, an SSH client, Python with venv, Node.js, npm, curl
and X11 clipboard and automation tools. The working directory is `/workspace`.

## Desktop presets

| `ORIA_DESKTOP_STYLE`    | Desktop                                                                                                                                                                                         |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gnome-clean` (default) | XFCE with Adwaita-dark, a 28 px top bar, a small terminal and workspace dock, and an icon-free desktop.                                                                                         |
| `omarchy`               | Openbox with a 1 px obsidian border and a dock-free 24 px tint2 bar showing workspaces, time and memory. Super+Space opens Rofi, Super+Enter opens a terminal, and Super+1–4 switch workspaces. |

Both include an original 1920×1080 obsidian wallpaper. Set `VNC_RESOLUTION` to
change the virtual display size from `1440x900`.

## Profiles

Set `ORIA_PROFILES` to a comma-separated list, such as `browser,devtools`.
Startup records the selections as files under `/run/oria-bot-desktop/profiles/`
for an external provisioner to consume. Profile selection works offline.

| Profile     | Intended use                                |
| ----------- | ------------------------------------------- |
| `browser`   | Browser tooling                             |
| `devtools`  | Additional development tooling              |
| `docs-rpe`  | Documents and RPE tooling                   |
| `always-on` | Long-running sessions managed by the caller |

## Build and run

From the repository root, build and load an image for the local architecture:

```sh
docker buildx build --load -t oria/bot-desktop:local docker/bot-desktop
```

With a Buildx builder that supports both platforms, write a multi-arch OCI archive:

```sh
docker buildx build --platform linux/amd64,linux/arm64 \
  --output type=oci,dest=oria-bot-desktop.oci.tar docker/bot-desktop
```

Supply `VNC_PASSWORD` through the environment and start the container:

```sh
docker run --init --rm --name oria-bot-desktop -e VNC_PASSWORD \
  -p 127.0.0.1:5901:5901 -p 127.0.0.1:6080:6080 \
  -e ORIA_DESKTOP_STYLE=omarchy -e ORIA_PROFILES=devtools \
  oria/bot-desktop:local
```

## Security boundaries

- RFB on port 5901 and the WebSocket proxy on port 6080 listen on all IPv4
  interfaces inside the container. The `-p 127.0.0.1:5901:5901` and
  `-p 127.0.0.1:6080:6080` mappings restrict the published ports to host
  loopback. Other containers that can reach this container on a shared network
  can still reach its listeners.
- The entrypoint reads the password from the environment, feeds it to x11vnc via
  stdin, stores the RFB auth file with mode `0600`, and unsets the password before
  launching the session. Classic VNC authentication uses the first eight bytes.
  Treat access to Docker and its container metadata as privileged.
- If you supply a host `.gitconfig`, mount it read-only at `/root/.gitconfig`.
  Git's system configuration trusts exactly `/workspace`. Never mount host
  `~/.ssh` into the container.
