<p align="center">
  <img src="ui/logo.png" alt="Flap Happy" width="640">
</p>

# Flap Happy

Flap Happy has a visible main control window for MSFS 2024 gliders and an optional external flight ribbon, with the same ribbon in the sim (including VR). The ribbon shows indicated airspeed (IAS), flap speed ranges and actual flap position. Keep the main app running to use either panel. For profiles with both loaded reference weights, live total flying weight shifts the speeds automatically and the weight indicator is read-only. Profiles without both weights retain the original manual ballast slider.

The app is Electron with `node-simconnect`. It owns the sim connection and serves the cockpit panel. The display is plain HTML/JS/CSS in a conservative subset so the sim's browser can run it.

Spec: `docs/flap-display-proposal.md` (rev 12). Mockup: `media/ui-mockup.png`. Screenshots of this build: `media/flaphappy-*.png`.

## Run it (no programming needed)

You need either the portable exe or a folder with these files plus Node.js.

**Option A: portable exe.** Someone builds `FlapHappy-1.0.0-portable.exe` once (see "Build the exe" below). Put it anywhere and double-click it. Nothing is installed. Windows SmartScreen may warn "Windows protected your PC" because the exe is not code-signed: click **More info** then **Run anyway**.

**Option B: from this folder.**
1. Install Node.js LTS from https://nodejs.org (accept the defaults).
2. Double-click **`Start Flap Happy.bat`**. The first run downloads the components (a few minutes), then the window opens.
3. No simulator handy? Double-click **`Start Flap Happy (demo, no sim).bat`**. It runs on fake data with a control panel so you can try everything.

With MSFS 2024: start the sim first or after, either works. Flap Happy reconnects by itself. The main window shows connection status; the optional ribbon fills in once the sim is sending data. SimConnect needs no configuration or extra files; it connects over the sim's local connection.

### Profiles, including WSG.org defaults

The main window has **Profile mode**. **Auto-detect** is the default: existing explicit local aircraft assignments are retained, and a known simulator add-on plus wingspan can be matched to an exact public WSG.org glider variant. Unmatched or ambiguous real aircraft do not silently inherit another glider's last-used profile. Choose an explicit fallback if wanted, or switch to **Manual** and select an active WSG.org or custom profile. Manual and fallback choices are retained separately.

Published WSG.org defaults load anonymously in the background (no account, sign-in or API key). Only validated data obtained during the current app session is used. Earlier downloaded catalog files are ignored. If WSG is unavailable, an exact matching bundled profile is used instead when available; the AS33-15-GF, AS33-18-GF and JS3-18-BC are included. Existing local profiles and offline bundled defaults remain available without the network. Existing local profiles and assignments are never replaced or re-seeded. Temporary automatic aircraft lookup failures retry with capped backoff while receiving fresh simulator telemetry; a local fallback remains usable.

Open **Settings and profiles** to edit a profile. The Edit profile picker separates WSG defaults from custom files. For a WSG profile, edit the speeds, weights, divider visibility or ballast mode as a draft and choose **Save as custom profile** with a unique name. The published reference remains unchanged. The saved pilot-owned copy is an ordinary local profile, independent of future catalog refreshes; select **Use for this aircraft** or **Use as active profile** to fly with it. Changed weight anchors require confirmation of the speed table at those weights. The optional `wsg_reference` object in the local profile records the original variant and display-only TAS reference as metres per second (`visual_vne_ms`); it does not set IAS VNE or make automatic assignments. The reference also preserves the copied speed-table weights for audit, even when manual ballast is selected. Older versions that require an actual IAS upper limit may show a copy without such a limit as incomplete.

Previous preview-era field adjustments remain in Settings without being applied to the official profile. **Open previous adjustments as draft** lets you review the adjustments reapplied to the current published reference and create a named copy when their mapping and weight context are still compatible; **Export previous adjustments** retains the original records even when the mapping is no longer compatible. Neither action deletes those records.

Create a custom profile, open an existing JSON file or choose a saved local profile in the editor. **Use for this aircraft** remembers a local profile for the current aircraft in Auto mode. Native local profiles continue to use the manual slider when there is no valid pair of loaded weight anchors. Live and Demo share the three read-only bundled defaults, separate from saved custom files and the current WSG.org catalog. Only exact known aircraft and flap mappings are automatically matched; other aircraft need a matching custom profile or an explicit fallback. Selecting a different profile primes its simulated flap count while allowing you to deliberately change that count for testing. Demo controls are remembered across sessions. Glider reference values and flap guidance are intended for Microsoft Flight Simulator only.

### Main window and optional external panel

Start Flap Happy normally. The main control window always opens with its normal window
controls and can be minimized or closed to exit. The main window identifies the simulator connection, detected aircraft, active profile and external panel state separately. It contains **Settings and profiles**,
a **Show external panel / Close external panel** button, and a separate **Open the external
panel on launch** checkbox (off by default). This checkbox is saved across restarts;
manually opening or closing the ribbon does not change it.

The external ribbon and in-sim panel use the same locally served display. The main process
owns the telemetry and saved profiles, so closing the external panel or minimizing the main
window does not stop the feed. External always-on-top, opacity and zoom remain available in
Settings. Closing the main window exits the app and closes the external panel too.
A second launch (or `--show`) restores the existing main window; `--quit` exits the session.
The previous experimental windowless launch flag is no longer a windowless mode.

### Auto-hide in external views (optional)

In Settings → Window and app, enable **Auto-hide from external views (in-sim panel only)**. It defaults off. Reinstall the cockpit panel from Settings to update an older installed wrapper. The panel stays loaded and becomes visible again in cockpit view. The desktop display is unaffected. The implementation recognizes the SDK's named chase, fixed, environment, showcase and drone states; ambiguous/unknown values remain visible. The [MSFS 2024 Camera Variables documentation](https://docs.flightsimulator.com/msfs2024/retail/programming-apis/simvars/camera-variables/) inconsistently describes value 9, so it is not used as proof of an external view. Live MSFS and VR validation is still needed.
### First use
1. Click **Settings and profiles** in the main window. The same button becomes **Close settings**.
   Only one **Save** button is shown; closing the editor retains an unsaved profile draft for later saving.
   Display preferences apply immediately and are saved after a short pause or on close; they do not require profile Save.
   The active flight profile follows the main session even while editing; an earlier aircraft's retained draft can
   be saved without assigning it to the newly detected aircraft.
2. A new install can use the shared **AS33-18-GF**, **AS33-15-GF**, and **JS3-18-BC** bundled defaults without creating personal files. Select a default manually or use automatic aircraft matching; Demo starts with AS33-18-GF when no profile is selected. Existing personal files remain untouched.
3. Select Manual ballast slider (the default for a new local profile) or Live flying weight. In Manual mode no weight anchors are required. Live mode requires both positive loaded Light and Heavy reference weights (kg), with Light below Heavy, before saving. Use the Weight unit toggle for whole kg or lb in the editor and both displays; profile files retain kg to two decimals. The bundled defaults use the WSG revision 27 loaded weights and flap speed tables for the 18 m AS33, 15 m AS33 and 18 m JS3 variants. Existing profiles infer the mode from the anchors; no extra mode field is stored. MSFS supplies actual weight in Live mode. The Settings live readout also shows the received total aircraft weight in whole kg or lb, independent of the profile mode, or marks it unavailable if telemetry is missing or stale. Manual ballast position is saved per profile. A profile with both weights never falls back to manual ballast on missing or stale telemetry.

Your data lives in `%APPDATA%\FlapHappy\`:
- `profiles\<name>.json`: one file per profile (readable, shareable; drag a `.json` onto the window to import).
- `settings.json`: separate main/external window bounds, external-on-launch preference, zoom, selected profile, and display units. Manual ballast preferences are retained per profile and used only when either weight anchor is absent.

Saving writes a `.bak` next to the file first; deleted profiles are kept as `.deleted.bak`.

## Developer setup

```
npm install
npm run start:demo     # Electron window on simulated data + dev panel
npm start              # Electron window talking to MSFS via SimConnect
npm run harness        # build + static server; open http://127.0.0.1:5173/?seed=demo in Chrome/Edge
npm run check          # typecheck + unit tests + build + Coherent-safe lint
npm run test:ui        # browser + Electron tests (Playwright with a system Chrome; Linux needs xvfb-run for Electron)
```

Browser harness query options: `?seed=demo|none`, `&dev=0` (hide dev panel), `&compact=1`. Only `demo` loads the three built-in profiles.

### Command-line flags

Use these after `npm start --` or on the Windows executable. Flags with values accept either
`--name=value` or `--name value`; quote paths containing spaces. Boolean flags use the bare switch
(or explicitly `=true` / `=false`).

| Flag | Meaning |
| --- | --- |
| `--source=simconnect\|simulated\|replay` | Data source (default `simconnect`). A saved Demo-mode setting takes precedence; `simulated` always selects Demo. |
| `--dev` | Show the development controls (always on for `--source=simulated`). |
| `--record=<file.jsonl>` | Append connected telemetry samples to a trace file. |
| `--trace=<file.jsonl>` | Input trace when using `--source=replay`; required for replay. |
| `--speed=<number>` | Replay speed multiplier (positive finite number, default 1). |
| `--loop` | Repeat the replay trace. |
| `--protocol=SunRise\|KittyHawk\|FSX_SP2\|FSX_SP1` | SimConnect protocol (default `SunRise`, MSFS 2024). |
| `--user-data=<absolute-folder>` | Use an alternate data folder in place of `%APPDATA%\FlapHappy`. Use the same folder for subsequent launches or exit requests. |
| `--show` | Conventional second-launch argument: restore/focus the running main window, or start it normally if not running. An ordinary launch does the same. |
| `--quit` | Ask the running instance to exit; if none is running for that data folder, exit without starting one. |
| `--compact` | Legacy compatibility switch; does not change the framed main window. |
| `--smoke` | Developer startup check: print a smoke result and exit with a success/failure code. |
| `--screenshot=<file.png>` | Developer capture of the main window after startup, then exit. Use an existing writable output directory; may be combined with `--smoke`. |
| `--airspeed-unit=kt\|kmh\|mph` | Session-only indicated airspeed unit. |
| `--weight-unit=kg\|lb` | Session-only flying-weight unit. |
| `--altitude-unit=ft\|m` | Session-only altitude/AGL unit. |
| `--wind-unit=kt\|mps` | Session-only independent wind-speed unit. |

A launcher may supply any combination of these options. Invalid or omitted values leave the effective choices unchanged. Launch-supplied choices are locked for the process and preserve saved standalone preferences. A second launch applies only valid supplied units to the running session. Standalone Wind units can follow airspeed (the default), use knots, or use m/s. Both panels share the effective units. Demo inputs remain explicitly labelled in native test units.

On a second launch, the existing instance is restored; data source, replay, recording and
developer arguments do not reconfigure that running instance.

Unknown or obsolete flags such as `--panel-only` and `--serve` are ignored; they do not create a
hidden or server-only mode. Use `npm run harness` for the browser harness.
Unrecognized source/protocol values use their defaults; invalid replay multipliers use 1.
Path switches need actual paths; in particular, never pass a bare or empty `--user-data`.
Replay needs a readable trace, and recording/screenshot output paths must be writable.

Examples:
- `npm start -- --source=simulated` (no simulator needed).
- `npm start -- --source=replay --trace=tests/fixtures/sample-trace.jsonl --speed=2 --loop`.

The sample trace is in `tests/fixtures/sample-trace.jsonl`. Use `--record` to capture a trace for later replay
(useful for bug reports).

### Build the exe (on Windows)

Double-click **`Build portable exe.bat`**, or:

```
npm install
npm run dist:portable      # release\FlapHappy-1.0.0-portable.exe
npm run dist:win           # portable + installer
```

The exe is unsigned. Its icon is the same glider as the VR toolbar. The config was also cross-built once on Linux as a sanity check, but that exe has not been run on Windows.

## How it is organised

```
core/       pure TypeScript, no DOM/Node: profile model, validation, ballast math, scale/marker math,
            current-flap resolver (index -> percent -> L: var -> "FLAP ?"), display-model builder
ui/         plain DOM view code (strip, weight indicator / manual ballast slider, settings editor, app orchestrator)
adapters/   DataSource / ProfileStore / Host implementations:
              simulated/  SimulatedSource, ScenarioPlayer, ReplaySource, MemoryProfileStore, dev panel
              electron/   SimConnectSource (main process), FileProfileStore, bridge adapters (IPC)
app-electron/  main process, preload (whitelisted bridge), CLI parsing
profiles/   built-in profiles shipped with the app (AS33-18m, AS33-15m, JS3)
build/      esbuild build, harness server, Coherent-safe lint
tests/      unit (core + adapters) and ui (Playwright)
```

The desktop UI talks to three adapter interfaces (data, profiles, and host). The main process keeps SimConnect and serves a shared ribbon page on localhost for the in-sim and external windows.

Coherent-safe rules, enforced by `npm run lint:coherent` and by compiling the renderer to ES2015 and checking it with es-check: flexbox and absolute positioning only (no grid, `gap`, CSS variables), no `ResizeObserver`, `localStorage`, `fetch`, clipboard, pointer events, `Object.entries`, `padStart`; mouse and touch events only.

### Profiles in brief
A profile has N flap rows (any N from 0 up; each row: a label; its sim handle index is its position in the list, counting from 0 at the fastest row) and exactly N-1 transitions, plus Vs and Vne. Saved speeds are metres per second to two decimal places; the display converts them to whole kt or km/h. With both anchors supplied, the read-only weight indicator interpolates stall and transition speeds between the explicit Light and Heavy loaded weights. Weights outside this interval clamp only the interpolation; absent or stale telemetry leaves the ribbon unavailable in this mode. If either anchor is blank, the manual ballast slider instead uses the original No/Max Ballast speed columns and saved per-profile position, independent of total-weight telemetry. Existing user profiles retain their speed columns and manual fallback; no reference weights are guessed for them. Only the canonical weight_kg pair is used; obsolete ballast.auto mass_no_ballast_kg and mass_max_ballast_kg keys are ignored and omitted on re-save. VNE is one speed, saved as `vne_ms`. Validation (inline, with a summary box) requires strictly ascending speeds at both weight endpoints; buckets narrower than 4 kt warn, narrower than 2 kt are errors. The display shows an error/incomplete message instead of misleading data when a profile is not valid.

**Simple flap indicator (optional).** In Settings, enable Simple flap indicator to replace the IAS, flap ribbon and transition numbers with a large centered current flap and a directional recommendation: a filled triangle points left to a slower profile row or right to a faster one, with a centered amber label. No recommendation is shown if the current row is already correct, the IAS is above the applicable range or unavailable, or telemetry/profile/mapping is not valid. Valid in-flight IAS below the ribbon floor, including zero, still suggests the slowest available flap if needed. This uses the profile's ordered speed buckets and current ballast setting; it does not introduce a new speed table. It is off by default, persists locally, and is shared by the desktop and cockpit panel. The Flap transitions switch is disabled while Simple mode is selected but keeps its prior value; the Ballast and AGL bars remain independently configurable.

## Choices and deviations worth knowing
- Schema ids are `flaphappy.profile/3` and `flaphappy.settings/1`. Files with another schema id are rejected. The optional `weight_kg` object stores `light` and `heavy` loaded masses in kg. Older app versions can read the existing speed data but do not preserve the new weight anchors if they re-save a profile.
- Minimum window content width is 560 px, growing with the flap count (`N*64+256`), so very large N scales instead of getting unreadable.
- Extra warnings were added when the profile has more rows than the sim reports handle positions for ("live count" check).
- The renderer is compiled with esbuild target `es2015` (not newer) to match the Coherent engine.
- There is no `--serve` mode; the browser harness is `npm run harness`.
- The bundled AS33-18-GF, AS33-15-GF and JS3-18-BC profiles are available as shared virtual offline defaults in Live and Demo. Legacy virtual Demo selections are migrated to the shared bundled-default IDs; existing personal profile files and aircraft assignments are retained.
- The dev panel, scenarios and fault injection (index missing/out of range, percent only, L: var only, unreadable, stale) exist so the whole fallback chain can be exercised without the sim.

## Tests
- `npm test`: unit tests for the profile model, display and weight/ballast math, data adapters and main-process session.
- `npm run test:ui`: browser and Windows Electron tests for the editor, both panel views, shared live weight/manual ballast, visible main-window lifecycle, launch preference and restart persistence.

## Only verifiable on Windows with MSFS 2024
Everything above runs and is tested without the sim. These need a real Windows machine and MSFS:
1. `node-simconnect` connects to MSFS 2024 with the `SunRise` protocol and no extra DLL/config; reconnects after the sim is closed and restarted.
2. The data definition really returns what the code expects for the AS 33 Me: flap handle index and count, flap percent, aircraft `TITLE` (used for auto-selecting a profile), and the optional `L:` variable (set in Advanced).
3. Which handle indices the AS 33 Me actually reports. The editor shows the live handle index and marks its row, so the row order can be checked against the lever.
4. Sample rate and behaviour on pause, menus, loading and slew (the "Paused" / "No data" states).
5. Always-on-top over MSFS in windowed, borderless and true fullscreen modes (the app uses the highest topmost level; exclusive fullscreen may still hide it).
6. Packaging: the portable exe starts, SmartScreen behaviour, `%APPDATA%\FlapHappy` creation, file open/save dialogs, "Open profiles folder".
7. Cockpit panel: Settings → Window and app → **Enable in-sim panel**, then restart MSFS. In the cockpit (including VR) press Tab and open **Flap Happy**. The main application must be running; the external flight ribbon is optional.
8. The `--record` trace from a real flight replays correctly with `--source=replay`.

The visible main window and Settings controls adjust to the available width; narrower windows wrap controls instead of requiring horizontal scrolling.

### In-sim panel installation management

Settings → Window and app → In-sim panel: choose the detected MSFS 2024 Community folder or an existing custom add-ons library parent. Browse is available only for a custom destination. Selecting the detected Community folder directly normalizes to Default Community.

Enable installs the verified bundled panel, disabling removes a verified physical install. An installed older package exposes Update and a Settings badge. Equal or newer versions are not overwritten. This is a bundled-version check, not a desktop release checker. Close MSFS before making changes. A custom package may be linked by MSFS Addons Linker; Flap Happy never creates or removes those links. Unlink before removing. Changing destination does not move the existing package; remove/unlink the old installation explicitly first. If a target is unfamiliar, damaged, duplicated or linked to another package, the app refuses to overwrite it. Updates stage on the destination volume outside Community and roll back on a failed swap.

### Merged flap bands
In Settings, each transition has a **Show divider** switch. On displays its Min weight and Max weight speed inputs; Off hides them, greys the transition row and merges the adjacent bands. Stored speed values are retained and restored when the divider is shown again. Consecutive exclusions form a single band. The actual simulator handle and its exact label are preserved, and excluded speeds are not required until their divider is shown again. The existing profile format and default behavior are unchanged.

**Group hidden flap labels** (Display, off by default) controls the label text for adjacent flap detents with a hidden divider. Off displays the surviving last label (e.g. `5`); On displays all labels (e.g. `L-6-5`). Divider positions, exact handle mapping and recommendation groups remain the same. The setting is shared by the desktop and in-sim display.

### Responsive speed-trigger labels
When **Flap transitions** is enabled, the whole-number speed labels occupy a single row where their measured text widths fit. Crowded labels alternate between two rows while remaining aligned with the real dividers. Extremely dense values remain available on the dividers rather than overlapping neighboring text. The IAS calculations and units are unchanged.

### Optional stall IAS

Existing stall IAS remains authoritative when supplied. Leave both stall inputs blank to use an inferred display-only lower edge: one median gap below the first shown transition, clamped at zero, or zero with fewer than two shown transitions. This edge is not a stall speed and does not generate a LOW warning. Existing native Vne and profile file formats are unchanged.

### Recommendation highlight
Enable **Highlight suggested flap** in Settings to highlight the different flap band suggested by the current IAS in the full ribbon (light amber). The actual handle stays blue. It defaults off, and no highlight is shown on the ground, when the live handle/IAS or valid speeds are unavailable, above the applicable IAS range, or when the suggestion matches the actual band. Valid in-flight IAS below the lower edge, including zero, retains the slowest-band highlight independently of the existing 25 kt visual greying threshold.
