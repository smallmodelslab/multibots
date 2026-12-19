# Multibots for Mac with CrossyTop

This is a native macOS 13+ client for the same Multibots runtime as the
released desktop app. The standard downloads still use Electron.

From the repository root on a Mac with Xcode 26 or newer, Node 24 and Bun 1.4.4, run

```sh
bun install --frozen-lockfile --ignore-scripts
./crossytop/build.sh
open "dist/crossytop/Multibots CrossyTop.app"
```

The build verifies the pinned [Jitsi WebRTC](https://github.com/jitsi/webrtc/releases/tag/v124.0.2)
archive, bundles the Mac framework and its [license](WebRTC-LICENSE), and
signs the app locally for this Mac. It uses the checked-in Swift export, so
you can build the app without installing CrossyTop.

A normal launch connects to the local Multibots service and can install the
verified stable runtime if needed. With `MULTIBOTS_HOME` set, the app connects
only to a runtime already running in that directory.

The app registers its bundled whiteboard renderer with the local runtime.
Bots can request a PNG even after you close the window. The renderer and
the editor share the same native drawing code for shapes, text and images.

## Check the app

```sh
./crossytop/build.sh test
```

The test opens a Mac window behind other windows and uses a temporary profile,
a local model fixture and the runtime built from source. It checks the toolbar
against the chat pane after resizes, then exercises conversations, the
composer, attachments, pages, the whiteboard and reconnecting. It requires a
logged-in Mac session. Set `TEST_RUNTIME` to an absolute executable path to
test a packaged runtime. Set `SCREENSHOTS=1` to save window captures in
`dist/crossytop` with Screen Recording permission.

## Change the layout

[Multibots.cui](Multibots.cui) declares the window, menus, toolbar and
workspace. The leading sidebar lists conversations. The trailing panel shows
Activity and Library. AppKit centers the principal toolbar item over the chat.
In narrow chats with only Details open, the navigation controls move beside
it so the window buttons leave room for the title. The workspace minimum fits the
400-point chat, the divider and the 260-point Details panel.

After editing the layout, use a CrossyTop build with the AppKit delegate,
workspace, toolbar, message composer and SettingsPage components (CrossyTop #22).

```sh
CROSSY=/path/to/crossy bun crossytop/project.ts generate
./crossytop/build.sh test
```

Commit [Generated.swift](Generated.swift) with the layout. The build checks
the layout hash and inserts the native Swift sources at their include markers.
Edits to the Swift views or [runtime bridge](bridge.ts) need only a rebuild.
