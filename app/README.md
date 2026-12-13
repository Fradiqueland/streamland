# Streamland development guide

[Overview and downloads](../README.md) · [User guide](../docs/Streamland-2.3.1.pdf) · [Build workflows](../.github/workflows)

## Run from source

Use Node.js 24 or later and npm. Put FFmpeg and FFprobe on your PATH for playback, recording and media tests. Install yt-dlp for supported YouTube sources. You can also configure tool paths in the app.

Run these commands from the repository root.

```sh
cd app
npm ci --ignore-scripts
npm start
```

The development server opens the studio in your browser. Keep the terminal open while using it. Stop it with Ctrl+C. Desktop file pickers, system permissions and screen capture can differ in the packaged app.

## Verify a change

Run from the `app` directory.

| Command | Coverage |
| --- | --- |
| `npm run check` | JavaScript syntax |
| `npm test` | Application logic, interface interactions and media regressions |
| `npm run test:live` | Live capture and local media transport |
| `npm run test:review` | Ten repeated review cycles with local reports |

Some checks require native Windows APIs or a prepared media runtime. The optional account-service integration test requires the separately deployed service source in a sibling `account-service` directory at the repository root.

## Source map

| Path | Responsibility |
| --- | --- |
| [public](public/) | Studio interface, channel setup, recording controls and translations |
| [src](src/) | Local HTTP service, media processing, scheduling and storage |
| [electron](electron/) | Desktop entry point, capture permissions and windows |
| [scripts](scripts/) | Runtime preparation, packaging and verification |
| [test](test/) | Regression tests and controlled transport fixtures |
| [vendor](vendor/) | Runtime manifests, checksums and third-party notices |

## Desktop packaging

The [Windows workflow](../.github/workflows/build-electron-windows.yml) prepares the media tools and assembles the Electron installer. The [Mac workflow](../.github/workflows/build-mac.yml) builds the native launcher and checks the application bundle. See each workflow for platform tools and build order.

The 2.3.1 desktop application was recovered from the distributed Windows build. The supporting scripts and tests were restored from the earlier development checkout and adapted for this snapshot. The original Linux and Windows Portable packaging scripts were unavailable. Use the published packages for end-user installation.

Keep personal media, profiles, OAuth credentials, session URLs, stream keys and generated installers outside commits. To report a problem, include the edition, operating system, steps to reproduce and a redacted error message.
