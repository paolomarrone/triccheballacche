# triccheballacche

A minimal scriptable DAW: Janet scores, C audio, Perone, CLAP, LV2 and VST3 plugins.
Native and browser editors share the interface, audio engine and 2D/3D score view.
Music can be finite or repeat indefinitely, with quantized live updates.

Linux, Windows x64 and Chromium/Wasm are supported; macOS is unverified. This is a development project: APIs may change, scripts and plugins
must be trusted, and plugin crashes are not isolated.

## Build and run

Run commands from the repository root. Install a C compiler, GNU Make, git, curl,
Meson, Ninja and pkg-config. The plugin library also needs C++17, Node.js and
Python 3.9+ for the sampled piano. Make initializes the pinned Brickworks,
Tibia and A-SID submodules in `deps/` as needed.
The CLI uses only the Brickworks submodule. Other dependencies are
fetched at pinned versions into `.deps/`; Janet and Spork's JSON module are embedded.
After switching revisions, run `git submodule sync && git submodule update --init`.

```sh
make -j4 cli library
mkdir -p renders
./build/cli examples/patterns.janet renders/patterns.wav 48000
./build/cli --play examples/groove.janet 48000
```

| Target | Output |
| --- | --- |
| `make` / `make cli` | `build/cli`: playback and WAV export. |
| `make gui` | `build/gui`: native editor. |
| `make library` | 40 Brickworks and 39 MDA bundles in `build/library/`, plus drums, shape, echo, piano, A-SID and Tibia's test effect in `plugins/`. |
| `make web` | `build/web/player.{mjs,wasm}` and a catalog of scripts and prebuilt Wasm bundles. |
| `make web-offline` | `build/web/offline.{mjs,wasm}`: offline rendering runtime. |
| `make tools` | `build/tools/{perone-host,plugin-scan}`: plugin diagnostics. |

The Brickworks and MDA plugins have HTML/CSS/JS UIs shared by native and Wasm. MDA retains
its C++ DSP, normalized 0–1 parameters and factory presets; the host remains C.
Looplex reserves 200 seconds during preparation; its Reset control applies the
selected length without reallocating during audio processing. Recorded loops
are not included in presets.

On Linux, the native editor needs X11 development libraries, CMake, ALSA headers,
GTK 3 and WebKitGTK 4.1 or 4.0 runtime libraries.
WebUI and PortMidi are fetched automatically.

```sh
make -j4 gui library
./build/gui
./build/gui --serve
```

Both editors open [Groove](examples/groove.janet) by default. Press Play, change
a kick or a bass note and press ↻ to hear the change on the next bar.

`--serve` uses a browser to control the **native** engine; audio and plugin windows
remain on the server machine. It survives page reloads and tab closure; Ctrl+C
stops it. Reopening restores the running score, but reloads the startup file from
disk; unsaved text belongs to the previous page.

For audio running **in the browser**, install Emscripten **7.0.3** and Node.js.
The build uses `emcc` and `em++` from your `PATH`. If you installed the SDK
in `.deps/emsdk`, run `. .deps/emsdk/emsdk_env.sh` in the current shell first.

```sh
make -j4 library PERONE_PLATFORM=wasm32
make web
node test/server.mjs
```

Open <http://localhost:8000/editor/index.html>.
Hosting needs HTTPS or localhost, COOP/COEP headers, AudioWorklet and shared
memory. The test server supplies the headers. The score view needs WebGL 2;
editing and audio work without it. Pass absolute `EMCC`/`EMXX` paths if needed.

`make web` packages existing Wasm plugins; it does not compile them. Override
`WEB_CONTENT` to choose scripts and bundle directories, for example
`make web WEB_CONTENT="lib examples build/library/brickworks"`.
`?project=URL` selects another catalog. These are development assets, not a
complete release package.
The editor loads scripts and metadata at startup, then downloads and compiles
only the DSP modules needed by an applied score and reuses them throughout the
session. The examples menu lists scores that prepare with the published plugins.

### Windows x64

Requires Windows 10 version 1903 or newer. Install [MSYS2](https://www.msys2.org/),
open **MSYS2 UCRT64**, then:

```sh
pacman -Syu
pacman -S --needed make git diffutils mingw-w64-ucrt-x86_64-{gcc,cmake,meson,pkgconf,nodejs,python}
make -j4 cli gui tools library
make test test-clap test-brickworks
./build/gui.exe
```

Restart the shell if the MSYS2 update requests it. The same Make targets produce
native Windows binaries with an `.exe` suffix and statically linked compiler
runtimes. They also run from PowerShell without MSYS2 in `PATH`; keep DLLs, bundles,
`editor/` and scores alongside the build. Run from the repository root and close
programs before rebuilding. Repository paths may contain spaces; use relative
dependency overrides. Executables embed a UTF-8 process manifest.

The editor needs the Microsoft Edge WebView2 Runtime; Make fetches its pinned
loader DLL. For Wasm, install `mingw-w64-ucrt-x86_64-emscripten` and reopen UCRT64.
The build sets `BINARYEN_CORES=1` on MSYS2 to avoid a Binaryen 133 worker-pool hang;
`make -j` still builds independent targets concurrently.

Windows validation covers core tests, the 79 Brickworks/MDA DSPs and their web
UIs, native/Wasm rendering, editor playback/settings, WebView2 and CLAP
audio/state/windows. LV2/VST3 with real plugins and MIDI hardware still need
Windows validation. Native Perone UI ABI v1 only defines X11 and web; use web
UIs or shared parameter controls on Windows.
Run `node test/windows.mjs` for the editor smoke test (`CHROMIUM` may point to
Edge), `make test-webview` and `make test-clap-ui` for native windows.
LV2/VST3 fixtures and Unix fault-injection tests remain Linux-only.

Plugin path lists use `;`. Discovery defaults to
`%LOCALAPPDATA%/Programs/Common/{CLAP,VST3}`, `%APPDATA%/LV2` and
`%COMMONPROGRAMFILES%/{CLAP,LV2,VST3}`; settings live in
`%APPDATA%/triccheballacche/settings.json`. Prefer forward slashes in Janet paths.

## Write music

Save as `score.janet` in the repository root after building the library:

```janet
(import ./lib/pattern :as p)
(import ./lib/sounds :as s)

(def bass (daw/plugin :bass ;s/acid-bass))
(daw/output (daw/track bass {:gain 0.3}))
(daw/tempo 132)

(def notes (p/steps 0.5 [36 nil 43 39]))
(daw/score (p/loop (p/map |[:note bass $ 100] notes)))
```

[lib/sounds.janet](lib/sounds.janet) includes `sub`, `acid-bass`, `soft-keys`, `organ-stab`,
`glass-bell` and `slow-pad`. Each holds a plugin reference and its initial parameters.
Janet's `;` passes the pair as two arguments. Later dictionaries override earlier
values, e.g. `(daw/plugin :bass ;s/acid-bass {:vcf_cutoff 820})`.

Run `./build/cli --play score.janet` or `./build/gui score.janet`. Imports are
relative to the score; plugin paths are relative to the host's working directory.
For a finite score, use `(daw/score pattern {:duration 30})`; export with
`./build/cli score.janet renders/score.wav`. A graph without scheduled events needs
neither `daw/score` nor `daw/end`. Play enables MIDI and plugin monitoring for
that graph, and Stop switches it off. WAV export requires a positive duration.

- **Graph:** `daw/plugin` creates an instance, `daw/through` connects an effect,
  `daw/mix` combines signals and `daw/output` selects the output. `daw/track` adds
  gain/pan and a visible lane, with optional `:effects`; `daw/master` adds a master
  mixer. Reusing a handle shares its audio. Mix before a shared effect; cycles
  and disconnected nodes are errors.
- **Patterns:** immutable data in quarter-note beats. `p/steps`, `p/events` and
  `p/curve` create them; `p/serial`, `p/parallel`, `p/map`, `p/stretch`, `p/reverse`
  and `p/loop` compose them. Notes use `[:note node pitch velocity]` on intervals;
  automation uses `[:param node parameter value]` on points. Repetitions are
  queried as needed. Janet runs once per revision, outside the audio callback.
- **Seconds:** `daw/note`, `daw/param`, `daw/midi-event` and `daw/end` build an
  absolute timeline. `daw/schedule start bpm pattern` places a finite pattern in it.
- **Export:** stereo float32 WAV by default, without clipping or normalization.
  `(daw/end 30 {:format :pcm16 :normalize 0.94})` selects PCM16 and a target peak.
  Native exports must fit in a RIFF WAV file (approximately 4 GiB).
  Leave time for release and effect tails. Playback ignores export normalization.
  CLI defaults to 44100 Hz (last argument overrides); editors start at 48000 Hz.

Function documentation is in [lib/daw.janet](lib/daw.janet),
[lib/pattern.janet](lib/pattern.janet) and [lib/music.janet](lib/music.janet).
`daw/info` and `daw/product` expose plugin metadata.

## Editor

**Open** (Ctrl/Command+O) shows **New score**, drafts and ten recent files.
You can also type a path and press Enter. Esc cancels the path edit.
Examples open as **New** scores with independent histories. Only edits
trigger a discard prompt. Save (Ctrl/Command+S) suggests a name in `scores/`,
which Git ignores. Add Shift for **Save As**. Moving a score may break relative imports.

Drafts stay local and separate from History. After an interruption, choose
**Recover draft** to open a copy. Saving or discarding clears the active draft.
Desktop recents point to files. Web recents keep local copies in IndexedDB.
**Download** also updates the browser session. Confirmed replacements keep
the previous text in History.

**Sounds** (♫) previews instruments and [presets](lib/sounds.janet) over the
current mix. Create a playable score or insert a plugin at the cursor. After
Play or Ctrl/Command+Enter, you can also replace a directly declared instrument
without automation. The edit keeps its ID and notes. Undo restores the previous sound.

| Control | Behavior |
| --- | --- |
| ▶ / ↻ / ■ · Ctrl/Command+Space | Play from rest, apply edits during playback, or stop. Esc stops even with unapplied edits. Stopping a timeline holds position and keeps MIDI and effect tails active. |
| ● | Record incoming MIDI and manual plugin edits. Press again or stop to review the take. An active A–B loop records one full pass. |
| Ctrl/Command+Enter | Evaluate without starting playback. **Load plugins** does this in the empty plugin panel. |
| Desktop window | Drag the grip beside Examples to move the window. Double-click to maximize or restore. |
| Chat | Drag the left edge or use the arrow keys to resize. Double-click the edge to reset its width. |
| Ruler / time field | Click or enter seconds to seek. Seeking resets effects, restores controls and disables the loop if you leave its range. |
| Loop | Drag on the 2D ruler to loop a range. Drag either edge to resize or the middle to move. Hold Shift to snap to beats. The button recalls the last range or sets four beats at the playhead. |
| Follow | Keep the playhead visible. |
| Automation | Show/hide curves; each lane's checklist selects parameters. Audio automation is unaffected. |
| Routing node | Inspect its signal path in the plugin panel. Background/Escape clears selection. Routing is read-only. |
| M / S | Mute/solo tracks and routed groups for audition. |
| Plugin window icon | Detach controls/web UI into a floating window, fullscreen on small screens. Native-only UIs open their original window. Closing returns web controls to the panel. |
| Plugin `{}` | Copy changed inputs or a reusable Janet sound. Review the diff and **Apply to score** for a unique `daw/plugin` call in the current file. |
| Plugin ↓ / ↑ | Import/export `.tbpreset.json` (up to 16 MiB). Both pause playback. |

At B, playback returns to A. Notes spanning A restart and effect tails continue.
Live edits take effect on the next grid boundary or at B, whichever comes first.
The loop survives edits to the same score and never affects WAV export.

Opening a file stops playback and unloads the previous score once the new file
has been read. Cancelling the picker or failing to read the file preserves the
current session. Play prepares and starts the new score. During playback, ↻
restarts an absolute timeline or queues a `daw/score` revision on the next beat
grid (`:quantum`, default 4). Live revisions require stable plugin identities
and matching graph, tempo, duration and plugin configurations. Stop before
changing those. Errors leave the current music running. Stop or seek cancels a
queued revision.
Score preparation has a one-minute time limit in both native and web editors.

In 2D, drag or Shift+wheel pans time, wheel zooms time, and Ctrl/Command+wheel
resizes tracks. Wheel over names scrolls tracks. Touch supports drag and pinch.
The left divider resizes the routing map. In 3D, drag orbits, right-drag pans and
Alt+wheel zooms time; Reset view restores camera and zoom at the playhead.
Code/Score switches views on small screens. Notes, curves and execution highlights
link back to the code.

The CodeJar editor provides Janet highlighting, indentation, paired brackets and
undo/redo. Known limits: whole-document paste can append a newline, and delayed
highlighting can reclaim focus immediately after typing.

An amber **{}** marks temporary input changes. **Revert** resets them in the
open controls. **Apply to score** makes one undoable edit. Save separately.
Seeking or reevaluating can reset manual edits. **Sound** shows the plugin reference and input
settings, with automated inputs at their initial values. Use presets for private
plugin state.

Knobs in library UIs support vertical drag, Shift for fine adjustment,
double-click reset and numeric entry (normalized 0–1 for MDA).

In Settings → Audio, turn audio off to change sample rate.
The next evaluation rebuilds the graph. Native plugin paths accept `~/`, folders
and bundles. Apply saves and rescans; Rescan only refreshes discovery. Empty lists
disable discovery, while explicit score paths still work. Paths also affect CLI
lookup and, on Linux, persist in `$XDG_CONFIG_HOME/triccheballacche/settings.json`
(default `~/.config/…`). The browser lists its published Perone catalog.
Restart after rebuilding a loaded native plugin.

### History

The clock beside the path opens History. Click a version to compare or preview.
Leaving a preview started from rest restores the prepared score, position,
A–B and track mutes/solos. Rebuilding the graph resets plugin instances and MIDI bindings.
Double-click or choose **Load** to make it current and keep browsing. Close
History and undo once to return to your draft. Loading leaves the file and
history untouched. Edit an earlier version and save to start a branch.

The tree groups consecutive saves on each branch. **Save version** names a
snapshot without writing the file. Named versions, chat edits you **Keep**
and branch points stay visible.

History covers the current Janet file only. It lives under `versions/` beside
native settings or in IndexedDB in the browser. Each web catalog URL has its own
history, including the query string and ignoring the fragment. **Import earlier
site history** copies versions saved before this separation. They may include
edits from other projects at the same file path. The originals stay available.
Each version references its parent and a SHA-256 digest of the text. Identical
scores share storage within a document.

### Chat

Try **Groove**. Play it, select **Bass** on the timeline and loop the last bar.
Hum a phrase into the microphone and ask “Use this rhythm on the bass, just
here.” Review the change, then **Preview**. Ask for a variation or use
**Compare…** to hear how the two mixes differ. **Keep** accepts one edit.

Choose a provider in Settings → Chat. Each request includes the score, selected
line numbers and up to six recent exchanges with that account or endpoint.
While tracking, chat also receives the playhead time, any A–B range and changes
to visible plugin inputs without automation. Ask it to use the current setup, or
choose **{} → Attach to chat** on one or more plugins to attach their settings to
the next message. Attachments keep their values even if you move a knob later.
Only **Send** shares them. No audio is included unless requested separately.
With Loop on, “this part” refers to that range. For a prepared score, chat gets
the tempo, position, selected track, routing node or note and a short summary
of the loop or current bar. Positions use the ruler's four-beat grid. Notes
starting together with the same duration are grouped. Models with tool support
can inspect the loop's scheduled notes, automation, routing and source lines
once per turn. Dense passages are summarized.

After **Preview**, the proposal lists changed tracks and flags edits outside the
selected track or A–B range. If the original was unprepared, play **Original**
once to compare. The editor checks scheduled notes, MIDI, automation and initial
settings locally. Repeating events are checked once per cycle. Above 16,384
events the comparison is unavailable. The next message includes the summary.
Use **Compare…** to check what the changes sound like.

Chat compares edits with the last score in that conversation. The provider also
receives Janet signatures, plugin names and IDs, available sounds and the input
parameters of plugins in use or mentioned in the score or request. Large
catalogs are shortened. Search paths and scan errors stay local.

- **ChatGPT** (native, including local `--serve`). Choose **Continue with ChatGPT**,
  authorize [plan usage](https://developers.openai.com/siwc/token-sharing-open-source)
  in your browser on the same machine and select a model. Requires Node.js 22.13+
  on PATH, `native/*.mjs` and the system keyring (Linux Secret Service via libsecret
  or Windows Credential Manager). The keyring protects the encryption key for
  `chatgpt.db`. Signing out removes tokens and retains the account registration.
- **OpenAI-compatible** (native and Wasm). Set a Chat Completions URL, model and
  optional key. Use HTTPS or localhost and allow the editor origin via CORS.
  Keep a key in the system keyring or browser tab with **Save in keyring** or
  **Keep in tab**. **Forget key** removes it.

**Reasoning** controls chat effort. **Default** lets the provider choose.
Only override it for models that support reasoning effort.
Preferences live beside native settings in `chat.json` or in browser local storage.
URLs with query strings stay in memory.

For a hummed melody, choose **Notes** on a microphone or file attachment.
The editor estimates one pitch at a time and puts editable rows in the message
with start and duration in seconds, MIDI pitch and velocity. **Send** shares
the edited text and keeps the recording local. This needs no audio key.
Use a clean solo line up to a minute long. Speech, vibrato and background
instruments can confuse the pitch estimate.

For audio analysis, add an OpenAI API key under **Settings → Chat → Audio**.
Attach one clip per message.

- **Microphone** · Hold or click to start and stop. Speak, hum or beatbox in one take (60 s).
- **File** · WAV, MP3, M4A, WebM or Ogg, up to 32 MiB.
- **Mix** · Record from the playhead or capture the next full A–B loop
  (up to 16 s or 1,536,000 frames). Starts playback if stopped.

Preview locally. Without **Notes**, **Send** shares the clip with GPT-6.3 Astra.
When the microphone report includes music, chat also receives local note
estimates when available. For vocal percussion, say “Use this groove for
the drums”, beatbox, then choose **Send**. The report marks the passages
to analyze. The editor estimates each hit's timing, accent and likely sound
(kick, snare, closed or open hi-hat) locally, without snapping hits to a grid.
The sound labels are approximate. You can also ask to use the rhythm for a bass line.

Ask by voice or text to hear the mix or up to two separate track, bus or plugin outputs from
the same pass. If needed, **Prepare** runs the current Janet score locally.
Review the selection and choose **Play & send** (**Send audio** during playback)
or **Skip**. For a full mix, **Prepare & send mix** can cover both steps.
Microphone and playback analysis are billed separately.

With a draft and an active loop up to 16 seconds, ask to compare both versions
or choose **Compare…**. **Compare & send** records the current mix, runs the
other version locally and captures the same range. Playback stays on the
second version. The two clips are labelled **Original** and **Draft** regardless
of capture order. The audio service receives both together for one analysis.

For clips up to a minute, Astra can inspect two ranges in total, choosing
the output, frequency band and spectrogram or measurements (spectral peaks
and periodicity). Each inspection resends all selected audio with the results.
One listen uses one to three API requests, billed separately from ChatGPT.
**Audio → Reasoning** defaults to **Low** (1,024 output tokens per request,
including reasoning). Higher levels allow up to 25,000. Chat receives a
description and spoken microphone instructions. Follow-ups reuse recent
reports without resending the recordings.

Replay clips and individual outputs in the conversation. Playback stays
local. **Clear**, opening a score or reloading releases the recordings.

Ask for revisions before **Keep**. Each request works from the latest draft.
Small edits can replace exact passages. Ambiguous or overlapping matches
leave the draft intact. Full-score proposals still work.
Review **Diff** before **Preview**, which executes the proposed Janet code with
the same permissions as your score. Compatible live edits switch on the grid.
Stop first to change the graph. In the message box, Ctrl/Command+Enter switches
between **Preview** and **Original** while a draft is open. If preview fails,
**Keep** is disabled until a successful retry or a new proposal. **Ask to fix**
or the next message sends a short diagnostic with the draft. Review each
correction before running it. **Discard** drops the proposal and **Keep**
makes one undoable edit. Save separately.

## MIDI

Connect devices to score nodes in Settings → MIDI. Ctrl/Command+Enter enables monitoring
without starting the timeline. Turning audio off releases device-held notes;
new graphs clear bindings, live revisions retain them. Native Refresh disconnects
ports and rescans. Bindings are session-only. Native uses PortMidi; browsers use
Web MIDI with device/SysEx permission where supported.

Try [midi.janet](examples/midi.janet). Prepare it, connect a keyboard to **keys**,
press ● and play. Move a plugin control to record automation. Without a timeline,
recording starts a new one. During playback with A–B enabled, recording waits
for the next A and ends at B.

**Replay** plays the last take’s local stereo mix without moving the playhead
or sending MIDI. The mix holds up to 128 MiB (about 5 min 49 s at 48 kHz).
**Attach to chat** adds the take as Janet. Only **Send** shares it.
Click the attachment to reopen it. After another recording or a score change,
the Janet remains available in the conversation.

**Apply to score** inserts one undoable block before a unique top-level
`daw/end` or `daw/score`. **Copy** also works with custom score builders.
Times are in seconds, without quantization. Named nodes use `(daw/node :keys)`.
Takes include MIDI channel messages and visible, automatable plugin inputs
without existing automation. Use the host controls for plugins with private UIs.
The limit is 16,384 input events per take. Held notes end with the take.

```janet
(def keys (daw/midi :keys))
(daw/midi-through keys synth)    # MIDI routing is separate from audio.
(daw/midi-output keys)           # Retain output for an external device.
(daw/note keys 0 0.5 60 100 3)   # Optional channel 0–15; default 0.
(daw/midi-event keys 0 [0xb3 1 64])
```

Patterns accept `[:midi node [bytes...]]` and `[:note node pitch velocity channel]`.
Routing supports fan-in/out and MIDI-only plugins, preserving sample offsets.
Device input enters at the next audio block; output follows the audio clock with
OS/browser timer precision. Offline rendering excludes devices.

CLAP/LV2/VST3 expose at most one MIDI input/output, with MIDI 1.0 and SysEx up to
1 KiB (256 events / 16 KiB per stream; overflow stops playback). Perone supports
short MIDI messages on input and, with DSP ABI v3, on output. CLAP controllers
require the MIDI dialect. VST3 uses plugin MIDI mappings. MIDI 2.0, per-note
expression and `.mid` import/export are not implemented.

## Plugins

| Format | Reference to `daw/plugin` | Parameters / UI |
| --- | --- | --- |
| Perone | `{:format :perone :id "piano"}` or `"path/to/plugin.perone"` | `product.json` parameter IDs; native X11 or web UI. Native and Wasm DSP. |
| CLAP | `{:format :clap :id "plugin.id"}` | Native numeric IDs; X11/Win32 UI. |
| LV2 | `{:format :lv2 :id "urn:plugin:uri"}` | Port symbols; X11/Win32 UI. |
| VST3 | `{:format :vst3 :id "32-digit-processor-class-id"}` | Native numeric IDs; normalized 0–1 values, integer indices for discrete parameters; X11/Win32 UI. |

References without `:path` search the configured plugin locations. Perone uses
`product.bundleName` as its ID, independent of the bundle's directory name; the
browser searches its published catalog. Settings lists the IDs. The first bundle
with valid metadata and a DSP for the host wins, in search-path or catalog order.

For any format, add `:path` to select an explicit module or bundle, even outside
the search paths. Relative paths use the host's working directory; absolute paths
are also accepted. With `:path`, `:id` can be omitted for a single supported plugin;
when supplied, it must match that bundle. Perone also retains the string shorthand.

```janet
(def piano (daw/plugin :keys {:format :perone :id "piano"}))
(def local (daw/plugin {:format :perone :path "./vendor/custom.perone"}))
```

The optional leading keyword (`:keys`) identifies the instance for live updates.
CLAP/LV2/VST3 run in the native host only. No Janet wrapper is needed.
`build/tools/plugin-scan PATH` lists their IDs, parameters and rejection reasons.

Perone bundles contain `product.json`, `<platform>/<bundleName>.so` (`.dll` on
Windows) or `wasm32/<bundleName>.wasm`, and optional UI assets. Copy the whole bundle.
The host supports DSP ABI v3 and existing ABI v2 audio plugins, plus native UI
ABI v1; web UIs declare `product.ui.web` and may load their own Wasm.
Perone transport supplies play state, BPM and beat. A Perone plugin may have one
MIDI input and one MIDI output, with parameters and no audio buses. Connect it
with `daw/midi-through` and automate its parameters normally. MIDI output uses
short messages with sample offsets; SysEx is outside the Perone ABI.

| Discovery override | Default |
| --- | --- |
| `BRICKWORKS_PERONE` | `build/library/brickworks` |
| `MDA_PERONE` | `build/library/mda` |
| `ASID_PERONE` | `plugins/asid/build/plugin.perone` |
| `TIBIA_PERONE` | `plugins/tibia/build/plugin.perone` |
| `ASID_LV2` | Optional A-SID bundle searched before the LV2 paths. |
| `CLAP_PATH`, `VST3_PATH` | Colon-separated additions to `~/.<format>`, `/usr/local/lib/<format>`, `/usr/lib/<format>`. |
| `LV2_PATH` | Replaces the same default locations for LV2 when set. |

Perone searches `plugins/` after explicit overrides. Sibling checkouts are never
searched automatically. Each platform lists only bundles with its DSP.
Native discovery runs in a separate process with a timeout/cache; playback uses
independent instances and cached modules in the host. Original GUIs and shared
parameter panels use the same DSP. Unavailable plugins include a rejection reason.

The graph routes main mono/stereo buses; additional inputs receive silence and
additional outputs are not routed. CLAP/LV2/VST3 mono effects are not implicitly
duplicated on stereo signals. Parallel paths are latency-compensated; leave room
for output latency and tails in the score. WAV export requests offline processing;
a plugin that rejects it prevents export. Structural plugin changes require
preparing the score again.

LV2 supports Atom MIDI/transport, workers and bundle default state. Unknown required
features/options and fixed/power-of-two blocks are unsupported. CV and non-sequence
Atom ports must be optional. Atom buffers honor declared sizes (64 KiB default, 1 MiB limit);
worker messages are limited to 4 KiB. Numeric `patch` properties are not Janet
parameters; original UIs can exchange Atom messages. GTK/Qt-only UIs are not embedded.

Presets use Perone callbacks or input parameters, CLAP state, LV2 portable
properties/input ports, or VST3 processor/controller state (not `.vstpreset`).
Perone's envelope is shared across native/Wasm; custom payload portability belongs
to the plugin. External files remain references. LV2 `makePath` and non-portable
state are unsupported. Failed imports can partially change a plugin. Whole-project
persistence is not implemented.

Local plugins use the same submodules as the library:

```sh
make -C plugins
make -C plugins PERONE_PLATFORM=wasm32
```

Override `TIBIA` and `BRICKWORKS` to use other checkouts. A custom Tibia checkout
needs the Perone templates. On Windows, use relative
paths without spaces, resolved from `plugins/<name>/` (`plugins/brickworks/` for the pair).

This builds the canonical `synth_mono` and `fx_svf` bundles in `build/library/brickworks/`,
and `tibia_test`, `drums`, `shape` and `echo` in `plugins/<name>/build/plugin.perone`.
On an existing checkout, remove any old `plugins/{synth_mono,fx_svf}/build/` copies from the catalog.
Drums uses notes 0–6: kick, snare, hat, open
hat, crash, high tom, low tom. The library builds the original `tibia-test` effect
separately from the local `tibia_test` fixture. A-SID and Tibia use the host's
parameter controls. For `make test-ui`, build the original native UI bundles
separately and set `TIBIA_PERONE` (C), `TIBIA_CXX_PERONE` (C++) and `ASID_PERONE`
to their bundle directories.

`make test-brickworks` checks pitch bend and block-size independence on both Mono and Poly.

## Examples

`make library` supplies the plugins for 17 scores, including the piano samples.
The native Examples menu checks the plugin IDs in each score against the current
scan. Use Settings → Plugins → Rescan after installing plugins. All scores can
also be opened directly from `examples/`.

The scan reads `daw/plugin` calls without running the score. It looks up each
plugin by format and ID, whether supplied directly, through a top-level `def`,
or through a preset from `lib/sounds`. It ignores unused references and quoted
calls. Computed IDs are resolved at playback. `make test-examples` compares
the detected plugins with the prepared audio graph.

| Examples | Requirements / focus |
| --- | --- |
| [Groove](examples/groove.janet) | Four-bar electro-funk loop with editable drums, bass and chords. |
| [Sutura](examples/sutura.janet) | Three-minute avant-techno piece for synthetic voice, bent electric piano and pitched percussion. Uses the standard library. |
| [patterns](examples/patterns.janet), [controls](examples/controls.janet), [Rame](examples/rame.janet) | Canonical Brickworks library; patterns, automation and plugin UIs. |
| [mda](examples/mda.janet) | MDA library instruments and effects. |
| [live](examples/live.janet), [routing](examples/routing.janet), [midi](examples/midi.janet), [Polpo](examples/polpo.janet), [Oculus](examples/oculus.janet) | Local plugins; loops, routing, MIDI and complete pieces. |
| [gui](examples/gui.janet) | A-SID and Tibia effects with automated parameters. |
| [Denti](examples/denti.janet), [Sempiterno](examples/sempiterno.janet), [Falalalan](examples/falalalan.janet) | Local plugins and A-SID. |
| [Campagnola](examples/campagnola.janet), [Insetti di vetro](examples/insetti-di-vetro.janet) | Sampled piano. |
| [surge](examples/surge.janet) | Surge XT/Effects 1.3.4; choose CLAP, LV2 or VST3 in the score. |
| [Crocevia](examples/crocevia.janet) | Perone, Surge CLAP, A-SID LV2 (`ASID_LV2` override) and Brickworks comb VST3. |
| [Denoiser](examples/denoiser.janet) | Perone, Clack.DIGITAL Ue Ue Wah and Bertom Denoiser Classic VST3. |
| [Due corpi](examples/due-corpi.janet) | Samplo/Vitsel CLAP, local drums and Brickworks. |

For Due corpi, generate its SFZ bank with `python examples/due-corpi.py DIRECTORY`
in Samplo's library; `SAMPLO_INSTRUMENT` selects its index (default 0). Samplo 1.2.7
skips instrument 0 at startup and plays a test tone; that needs an upstream fix.
Imported themes live in `examples/sources/`, outside the examples dropdown.

## Development

Core C files own scores, sequencing, sessions and projection. `dsp.h` is the plugin
contract; `host/` implements native formats and module caching. `native/` holds
shared native applications/services; `posix/` and `win32/` supply system backends.
`x11/` and `win32/` host plugin windows. `web/` is the browser backend, `editor/`
the shared UI, `lib/` the Janet API. Plugin DSP and UI sources
live in `plugins/`. Keep system calls/platform headers out of core and `host/`.
Use English for prose/comments; keep musical names. Formatting is defined by
`.editorconfig` and `.clang-format` (clang-format 21).

```sh
make -j4 check                     # Native tests, JavaScript, plugin formats and bundled examples
make -j4 test-js                   # Node.js 22.13+ only, no browser or compilation
make -j4 test-examples             # Build the library and render the start of each bundled score
make format-check
make test-web test-editor-ui test-chat  # Emscripten, Node.js, Chromium, native audio
make test-mda test-brickworks-ui   # Also requires the production plugin library
```

`make check` needs no display or audio device. It runs `test`, `test-js`,
`test-clap`, `test-examples` and `test-analysis`, plus `test-lv2`, `test-vst3` and `test-midi` on Linux.

Optional checks after `make check` use local recordings or a Chat Completions server.

```sh
node test/voice.mjs /path/to/vocadito
node test/voice.mjs /path/to/AVP_Dataset --beatbox
node test/voice.mjs /path/to/speech-or-percussion --controls
node test/agent.mjs http://127.0.0.1:8080/v1 MODEL
```

The [vocadito](https://zenodo.org/records/5578807) test matches annotator 1
within 50 ms and half a semitone, ignoring duration. The [AVP](https://zenodo.org/records/3250230)
test uses the annotated improvisations outside `Discarded`, matches hits
within 50 ms and scores sound labels separately on matched hits. It treats
each clip as one beatbox passage. Controls count clips
with detected notes in a folder of mono PCM16 WAV files. The model test sends
three requests about `groove.janet` to the specified server and measures
latency and exact edits. Only the reference edits run locally.

Prebuild the library for both native and Wasm before `test-mda`.
`make test-mda-build` checks port preparation with LF/CRLF checkouts without Wasm or a browser.
`make test` uses local fixtures without an audio device or sibling checkout.
On Linux, format tests need X11 headers/library, but no display; `test-<format>-ui` needs
X11 and `test-<format>-editor` also needs Chromium/audio. Focused checks live in
[Makefile](Makefile) and [test/](test/); set `CHROMIUM` to override the browser.
Tests/artifacts go in `build/`, exported audio in `renders/`. `make clean` preserves
`.deps/` and local plugin builds; `make -C plugins clean` removes the latter.
Use one `make -j` invocation for targets sharing a build directory.

Git pins the Brickworks, Tibia and A-SID submodules. Other dependency pins live in
[Makefile](Makefile), [plugins/deps.mk](plugins/deps.mk),
[plugins/mda/library.mk](plugins/mda/library.mk) and [tools/lv2-deps.sh](tools/lv2-deps.sh).
Fixes in [patches/](patches/) apply to generated copies, leaving downloads intact.

## License

Copyright (C) 2024–2026 Paolo Marrone. Original code, documentation and original
example contributions are **GPL-3.0-only**; see [LICENSE](LICENSE).
Third-party code and musical material retain their terms; credits and notices
are in [THIRD_PARTY_LICENSES](THIRD_PARTY_LICENSES), including piano samples,
Three.js and CodeJar. Distributions must include notices and corresponding source,
dependency versions and local patches as required by their licenses.
