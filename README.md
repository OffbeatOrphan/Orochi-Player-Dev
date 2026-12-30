# Orochi Player

Browse films and shows and play them through [Codename: Kaiju](https://github.com/OffbeatOrphan/Codename-Kaiju) in `mpv` on Linux at their original quality.

## What you need

- A Linux computer (64-bit Intel or AMD)
- `mpv` installed
- A running [Codename: Kaiju](https://github.com/OffbeatOrphan/Codename-Kaiju) setup
- A free API key from [TMDB](https://www.themoviedb.org), which the titles and pictures come from

## Install

Open the [latest release](https://github.com/OffbeatOrphan/Orochi-Player/releases/latest) when the first release is published.

## When a film stops or freezes

Orochi Player keeps a small log of what you played and what went wrong, so that the reason can be found later. It stays on your computer and is sent nowhere: `~/.config/io.github.offbeatorphan.orochiplayer/field-notes.jsonl`, with an older part in `field-notes.old.jsonl` beside it. It names what you watched and searched for, but holds no address, install link or key. You can delete both files at any time.

## Developing

[DEVELOPING.md](DEVELOPING.md) says how Orochi Player is built and tested. The decisions behind it are in [docs/adr](docs/adr/).

Keep passwords, API keys, logs and your own settings out of Git.

## License

[MIT](LICENSE).
