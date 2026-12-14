[![Streamland — Go live from your desktop on Windows, macOS and Linux](docs/streamland.png)](docs/dashboard.png)

<p align="center">
  <strong>Streamland 2.3.3</strong> &nbsp; · &nbsp; Free desktop streaming studio &nbsp; · &nbsp; 10 languages
</p>
<p align="center">
  <a href="#downloads"><strong>Downloads</strong></a> &nbsp; · &nbsp;
  <a href="#your-first-stream">Quick start</a> &nbsp; · &nbsp;
  <a href="docs/Streamland-2.3.3.pdf">PDF guide</a> &nbsp; · &nbsp;
  <a href="docs/dashboard.png">Full screenshot</a> &nbsp; · &nbsp;
  <a href="app/README.md">Developer guide</a>
</p>

**Streamland** lets you broadcast a playlist, a camera or your screen to multiple destinations at once. Run a music channel from a folder of videos, present a live workshop or record a tutorial on your computer. You can send the same programme to YouTube and a Facebook Page, or connect a custom RTMP or RTMPS destination.

## Downloads

| Edition | Getting started | Version 2.3.3 |
| :--- | :--- | :--- |
| **Windows** · x64 | Extract the ZIP and run the setup executable. | **[Download for Windows](https://github.com/Fradiqueland/streamland/releases/latest/download/Streamland-Windows.zip)** |
| **macOS Universal** · Intel & Apple Silicon | Extract the ZIP and open the PKG on macOS 13.5 or later. | **[Download for Mac](https://github.com/Fradiqueland/streamland/releases/latest/download/Streamland-Mac-Universal.zip)** |
| **Windows Portable** · x64 | Extract the entire folder to a writable drive and run `Streamland.exe`. | **[Download Windows Portable](https://github.com/Fradiqueland/streamland/releases/latest/download/Streamland-Windows-Portable.zip)** |
| **Linux** · x86-64 | Unzip the download, extract the .tar.gz in your home directory and run `./Streamland`. | **[Download for Linux](https://github.com/Fradiqueland/streamland/releases/latest/download/Streamland-Linux-x86_64.zip)** |

Each ZIP includes the [illustrated guide](docs/Streamland-2.3.3.pdf) in ten languages. You can also [download just the tutorial](https://github.com/Fradiqueland/streamland/releases/latest/download/Streamland-Tutorial.zip). Choose **Other versions** in the sidebar to see the other editions from inside the app.

## New in 2.3.3

In **Tools → Download video**, use **Choose folder** to save YouTube videos you have permission to download. Streamland remembers the folder, uses the video title as the MP4 filename and adds a number if the name is taken. After the download, select **Show in folder** to locate the file.

Click **Update all** in the component notice or Settings to update yt-dlp, FFmpeg and FFprobe together with Electron on Windows and Linux or Node.js on Mac. Streamland checks each download against the publisher’s SHA-256 and tests the executables before activating the set. Custom tool paths take priority.

Reopen Streamland when prompted to finish switching engines. If the update fails, Streamland automatically keeps or restores the previous working set. Version 2.3.3 includes yt-dlp 2026.12.12.

## Inside the studio

| | What you can do |
| :--- | :--- |
| **Video library** | Import folders and subfolders, filter by filename prefix and add a whole group of videos to a playlist in one step. |
| **Playlists & schedules** | Arrange clips, choose 720p or 1080p, repeat a sequence or schedule a broadcast for later. |
| **Live production** | Share a window or screen, switch cameras and play an intro, a clip or an outro during your show. |
| **On-screen graphics** | Add a logo and two scrolling text banners. Save a scene to reuse its layout. |
| **Recording** | Record video or audio locally. The standalone recorder saves video without a permanent watermark. |
| **Channels & recovery** | Group destinations, monitor sessions, retry dropped connections and back up your project. |

## Your first stream

1. **Import your videos.** Open **Video Library → Import videos → Add folder and subfolders**. Pick a folder, review the files and confirm.
2. **Build the programme.** Create a playlist and choose **All local videos → Add to sequence**. Drag clips into order, enable **Repeat playlist** for continuous playback and save.
3. **Connect a destination.** Open **Channels**, add a channel and check its streaming permissions. To broadcast to two platforms, add both destinations.
4. **Rehearse.** In **Tools**, run a local streaming test. Check the picture and sound before sending anything to a live channel.
5. **Go live.** Select your playlist and destinations, review the countdown and repeat settings, then confirm the broadcast.

> **Using video links?** A YouTube channel can receive your broadcast even when YouTube restricts playback of a source link. Test links on the computer that will stream them. For unattended shows, use local MP4 files and keep them at their original paths.

<details>
<summary><strong>Updating or moving to a different computer</strong></summary>

End active sessions, create an encrypted backup and close Streamland before updating. Keep a separate copy of the original media. On Windows Portable, preserve the private <code>Streamland-data</code> folder next to the executable. After moving, verify file paths and channel access in Tools.

</details>

<details>
<summary><strong>Interface and tutorial languages</strong></summary>

English · Português (Portugal) · Español · Français · हिन्दी · العربية · 中文 · বাংলা · Русский · Bahasa Indonesia

Open the [PDF tutorial](docs/Streamland-2.3.3.pdf) and select your language from the index. The English section starts on page 25.

</details>

---

<p align="center">
  Created by <a href="https://antoniofradique.net/"><strong>Antonio Fradique</strong></a>
  &nbsp; · &nbsp; <a href="https://fradiqueland.antoniofradique.net/streamland-live-streaming-software/">Streamland website</a>
  &nbsp; · &nbsp; <a href="https://github.com/Fradiqueland/streamland/issues">Report an issue</a>
</p>
