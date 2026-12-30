# TV Launcher

A home screen for a TV's browser, made for LG webOS: a dock of apps over rotating
nature photos, a waiting screen, live IPTV with a programme guide, and a media
browser for a [home-media-tv](https://github.com/kalpak44/home-media-tv) server.
You set everything up from a phone or a computer by scanning the QR code on the TV.

![Home: clock and greeting over a mountain lake, a dock of five tiles](docs/screenshots/home.jpg)

- **Dock**: web apps such as Lampa or CouchTube, plus the built-in IPTV and Media.
  Hold OK on a tile and it lifts and jiggles; the arrows slide it along the dock.
- **Waiting screen**: after a few idle minutes, photos pan and crossfade with a clock
  that changes corner on every photo. A web app opens behind a short splash screen.
- **IPTV**: opens on the categories: Favorites, Recent, then the playlist's own
  categories in its order. Every channel shows what is on now and next, with a full
  guide beside the list. Up and Down switch channels while you watch. Hold OK for a ring:
  favorites, the archive (past shows by day, for channels the provider records), the
  current show from its start, and the audio track when there is more than one.
- **Media**: folders, a video player that resumes where you stopped, and a photo
  viewer. Hold OK for the same ring of actions as the Android client: filter, rename,
  info, rotate and delete, with OK pressed twice to delete.
- **Manage page** at `/manage`: add, edit, reorder and remove apps; paste the playlist
  and the guide address; set the media server; choose which categories appear; send a
  link to the TV.

![The manage QR code shown on the TV](docs/screenshots/manage-qr.jpg)

## How it works

A Go server (standard library only) stores the configuration on its volume and pushes
every change to open TVs over server-sent events. The playlist address usually carries
a subscriber token. The server keeps it and never returns it to any client.

Every 6 hours the server fetches the playlist. Every 12 hours it stream-parses the
XMLTV guide, keeping only the channels the playlist plays, back as far as their archive
reaches. Flussonic archives are played as `…/video-<start>-<duration>.m3u8`, and an
audio track is picked by asking Flussonic for `tracks-v1aN` instead of the muxed rendition. Channels are matched by
name, and time-shifted copies such as `Channel +2` get the base channel's guide two
hours later. Streams go through the server, because IPTV streams are usually plain
`http` and an `https` page cannot load them. The server relays only URLs it has signed
itself, so it is not an open proxy.

The Media app goes through `/media/` on the same server. That way the page has one
origin, and the media server's token stays on the server.

The web app is plain JavaScript bundled for Chrome 68, the engine of webOS 5.

## Remote

| Where | Key | Does |
|---|---|---|
| Home | ◀ ▶ / OK | Choose / open an app |
| Home | Hold OK, then ◀ ▶, OK | Lift the app, slide it, drop it |
| Home | ▲ | The QR code for the manage page, and what the phone sent |
| IPTV guide | ◀ ▶ | Categories / channels |
| IPTV guide | OK / yellow | Watch / add to or remove from favorites |
| IPTV | Hold OK | Ring: ▲ favorite, ◀ archive, ▶ from the start, ▼ audio track |
| IPTV archive | ◀ ▶ / OK | Day / watch the show |
| Archive playing | ◀ ▶, OK, Back | Seek (faster while held), pause, back to the guide |
| IPTV watching | ▲ ▼, CH ± | Previous / next channel in the category |
| IPTV watching | OK or Back | The guide, on the channel playing, to switch |
| IPTV guide | Back | Home |
| Media | OK / Back | Open / up a folder |
| Media | Hold OK | Ring: ▲ filter, ◀ rename, ▶ info, ▼ delete (OK twice) |
| Media | Green | Sort by name, newest or largest |
| Video | OK, ◀ ▶ | Pause, seek (faster while held) |
| Video | ▲ or Hold OK | Ring: ◀ start over, ▶ next, ▲ audio and subtitles the browser exposes |
| Photos | ◀ ▶ / Hold OK | Previous, next / ring: ◀ ▶ rotate, ▲ info, ▼ delete |

The browser's own player decides which audio and subtitle tracks of an MKV file it
exposes. On many TVs it shows only the default ones.

## Run

```sh
docker run -d --name tv-launcher -p 8093:8080 -v tv-launcher:/data ghcr.io/kalpak44/tv-launcher:latest
```

Open `http://<host>:8093` on the TV, then press Up and scan the code. In Media Station X,
enter the launcher's address as the start parameter; it serves `/msx/start.json`.

| Variable | Default | Meaning |
| --- | --- | --- |
| `LISTEN_ADDR` | `:8080` | Listen address |
| `DATA_DIR` | `/data` | Configuration, the playlist, sent links and the proxy key |
| `PUBLIC_URL` | the TV's own address | Base of the manage page's QR code |
| `SEED_APPS` | | `Name\|URL\|Icon;…`, used only before a configuration exists |
| `MEDIA_URL` | | Initial media server address; the manage page can change it |
| `IPTV_USER_AGENT` | a webOS browser | User-Agent sent for the playlist, guide and streams |

The manage page has no sign-in. Anyone on the network can change the configuration,
so do not expose it to the internet.

## Develop

```sh
cd web && npm ci && npm run watch &
cd server && DATA_DIR=../data WEB_DIR=../web/dist go run .
```

Wallpaper credits are in [web/public/wallpapers/CREDITS.md](web/public/wallpapers/CREDITS.md).
