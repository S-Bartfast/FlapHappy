<p align="center">
  <img src="ui/logo.png" alt="Flap Happy" width="640">
</p>

# Flap Happy

Flap Happy has a visible main control window for MSFS 2024 gliders and an optional external flight ribbon, with the same ribbon in the sim (including VR). The ribbon shows indicated airspeed (IAS), flap speed ranges and actual flap position. Keep the main app running to use either panel. For profiles with both loaded reference weights, live total flying weight shifts the speeds automatically and the weight indicator is read-only. Profiles without both weights retain the original manual ballast slider.

The app is Electron with `node-simconnect`. It owns the sim connection and serves the cockpit panel. The display is plain HTML/JS/CSS in a conservative subset so the sim's browser can run it.

Spec: `docs/flap-display-proposal.md` (rev 12). Mockup: `media/ui-mockup.png`. Screenshots of this build: `media/flaphappy-*.png`.

**[Illustrated user guide](docs/user-guide/README.md)** - learn the panel elements, display configurations, and the settings that control them. Open **User guide** from the main app for the bundled offline interactive version, or download [the self-contained HTML file](docs/user-guide/FlapHappy-user-guide.html) and open it in a browser.

## Run it (no programming needed)

You need either the portable exe or a folder with these files plus Node.js.

**Option A: portable exe.** Keep `FlapHappy-Portable.exe`, `Start Demo.cmd` and `Start Live.cmd` together in a writable folder (see "Build the exe" below). Double-click **Start Demo.cmd** to try simulated data without MSFS, or **Start Live.cmd** to use MSFS. Each launcher waits for this newly started app's visible main window and local panel feed, then closes its command window. If startup fails or an existing instance/port is in use, it reports the error and pauses rather than claiming success. If no confirmation arrives within 90 seconds, the launcher reports this without terminating the app. Nothing is installed.

The portable EXE still opens directly with its normal startup behavior. Both launchers use the same profile/settings location as before (`%APPDATA%\FlapHappy` on Windows); optionally pass `--user-data="C:\Path To Separate Data"` to use a different profile directory. Start Live explicitly clears the saved Demo toggle and preserves other preferences. The scripts use only CMD and Windows' standard wait utility; the executable writes a temporary per-launch acknowledgment. Windows may show separate security warnings for downloaded unsigned CMD/EXE files. Follow normal Windows or organizational security policy; the launchers do not modify trust settings.

**Option B: from this folder.**
1. Install Node.js LTS from https://nodejs.org (accept the defaults).
2. Double-click **`Start Flap Happy.bat`**. The first run downloads the components (a few minutes), then the window opens.
3. No simulator handy? Double-click **`Start Flap Happy (demo, no sim).bat`**. It runs on fake data with a control panel so you can try everything.

With MSFS 2024: start the sim first or after, either works. Flap Happy reconnects by itself. The main window shows connection status; the optional ribbon fills in once the sim is sending data. SimConnect needs no configuration or extra files; it connects over the sim's local connection.

### Main window and optional external panel

Start Flap Happy normally. The main control window always opens with its normal window
controls and can be minimized or closed to exit. The main window identifies the simulator connection, detected aircraft, active profile and external panel state separately. It also shows the Settings page below the cards, plus
a **Show external panel / Close external panel** button, and a separate **Open the external
panel on launch** checkbox (off by default). This checkbox is saved across restarts;
manually opening or closing the ribbon does not change it.

The external ribbon and in-sim panel use the same locally served display. The main process
owns the telemetry and saved profiles, so closing the external panel or minimizing the main
window does not stop the feed. External always-on-top and panel opacity (which also dims the in-sim panel), remain available in
Settings. Closing the main window exits the app and closes the external panel too.
A second launch (or `--show`) restores the existing main window; `--quit` exits the session.
The previous experimental windowless launch flag is no longer a windowless mode.

The Windows portable EXE displays a native Flap Happy loading splash while unpacking.
It closes automatically before Electron starts, including minimized and exit-only launches.

### Auto-hide in external views (optional)

In Settings → Window and app, enable **Auto-hide from external views (in-sim panel only)**. It defaults off. Use Update in the main window’s In-sim panel card to update an older installed wrapper. The panel stays loaded and becomes visible again in cockpit view. The desktop display is unaffected. The implementation recognizes the SDK's named chase, fixed, environment, showcase and drone states; ambiguous/unknown values remain visible. The [MSFS 2024 Camera Variables documentation](https://docs.flightsimulator.com/msfs2024/retail/programming-apis/simvars/camera-variables/) inconsistently describes value 9, so it is not used as proof of an external view. Live MSFS and VR validation is still needed.
### First use
1. The Settings page is always shown below the status cards in the main window; there is no button to open or close it.
   Only one **Save** button is shown; an unsaved profile draft is kept until you save it.
   IAS stall/transition fields allow one decimal. Re-entering or reverting to an unchanged displayed value does not create a draft or round stored speeds; a real edit still uses the existing native m/s conversion.
   Display preferences apply immediately and are saved after a short pause or on close; they do not require profile Save.
   The active flight profile follows the main session even while editing; an earlier aircraft's retained draft can
   be saved without assigning it to the newly detected aircraft.
2. A new install, or an empty profile folder, gets **AS33-18m**, **AS33-15m**, and **JS3**. AS33-18m opens first. Profiles already in the folder are not copied again.
3. Select Manual ballast slider (the default for a new local profile) or Live flying weight. In Manual mode no weight anchors are required. Live mode requires both positive loaded Light and Heavy reference weights (kg), with Light below Heavy, before saving. Use the Weight unit toggle for whole kg or lb in the editor and both displays; profile files retain kg to two decimals. The bundled examples include provisional loaded-weight anchors from the WSG 18 m AS33, 15 m AS33 and 18 m JS3 reference profiles, retaining the original illustrative speed tables. Existing profiles infer the mode from the anchors; no extra mode field is stored. MSFS supplies actual weight in Live mode. The Settings live readout also shows the received total aircraft weight in whole kg or lb, independent of the profile mode, or marks it unavailable if telemetry is missing or stale. Manual ballast position is saved per profile. A profile with both weights never falls back to manual ballast on missing or stale telemetry.

Your data lives in `%APPDATA%\FlapHappy\`:
- `profiles\<name>.json`: one file per profile (readable, shareable; drag a `.json` onto the window to import).
- `settings.json`: separate main/external window bounds, external-on-launch preference, selected profile, and display units. Manual ballast preferences are retained per profile and used only when either weight anchor is absent.

Saving writes a `.bak` next to the file first.

## Developer setup

```
npm install
npm run start:demo     # Electron window on simulated data + dev panel
npm start              # Electron window talking to MSFS via SimConnect
npm run harness        # build + static server; open http://127.0.0.1:5173/?seed=demo in Chrome/Edge
npm run check          # typecheck + unit tests + build + Coherent-safe lint
npm run test:ui        # browser + Electron tests (Playwright with a system Chrome; Linux needs xvfb-run for Electron)
```

The Demo Tool starts with raw simulated flap index/count and weight controls, independent of the app profile. Select a saved profile from the Demo Tool dropdown to immediately use its physical flap labels and detent stepping. A loaded profile is remembered across restarts; **No Profile** returns to raw controls. The Demo Tool never activates or edits the app profile. Relative scenarios use the Demo Tool profile (or raw fallback values); the weight sweep requires a loaded profile with valid weight anchors.

Browser harness query options: `?seed=demo|none`, `&dev=0` (hide dev panel), `&compact=1`. Only `demo` loads the eleven built-in profiles.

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
| `--start-minimized` | Start the main window minimized to the taskbar without stopping telemetry or the in-sim panel. An ordinary second launch restores the window. Does not change saved preferences or the external panel launch setting. |
| `--compact` | Legacy compatibility switch; does not change the framed main window. |
| `--smoke` | Developer startup check: print a smoke result and exit with a success/failure code. |
| `--screenshot=<file.png>` | Developer capture of the main window after startup, then exit. Use an existing writable output directory; may be combined with `--smoke`. |
| `--no-wsg-fetch` | Turn off all WeSimGlide profile downloads for this session: no check at startup, and **Check now** reports that downloading is off. The automated tests use it so they never touch the network. |
| `--airspeed-unit=kt\|kmh\|mph` | Session-only indicated airspeed unit. |
| `--weight-unit=kg\|lb` | Session-only flying-weight unit. |
| `--altitude-unit=ft\|m` | Session-only altitude/AGL unit. |
| `--wind-unit=kt\|mps` | Session-only independent wind-speed unit. |

A launcher may supply any combination of these options. Invalid or omitted values leave the effective choices unchanged. Launch-supplied choices are locked for the process and preserve saved standalone preferences. A second launch applies only valid supplied units to the running session. Standalone Wind units can follow airspeed (the default), use knots, or use m/s. Both panels share the effective units. Demo inputs remain explicitly labelled in native test units.

### Try TAS VNE in Demo

Select a profile, open the external panel, and leave the IAS control fixed while changing **MSL altitude**. Demo estimates density using the standard atmosphere from -2,000 to 36,000 ft MSL. The separate AGL input still drives the height bar. **Density override** accepts 0.20 to 1.60 kg/m³ when you want to enter an exact density. Clear it to use the altitude estimate again. The readout shows the synthetic density and derived TAS. At sea level in the standard atmosphere (1.225 kg/m³), synthetic TAS equals IAS. Increasing altitude at fixed IAS decreases the dynamic IAS limit and increases TAS. The default dynamic ribbon ends at the converted IAS limit, with only the on-scale flap bands visible. The bar stays blue; when TAS exceeds VNE, the bar is full and the IAS digits turn red. The optional Fixed scale keeps the nominal extent and draws a moving red limit line; red fill extends only over the amount of IAS actually reached beyond the line. A screen-reader announcement identifies a TAS exceedance.

For the bundled AS33-18-GF profile, try 120 kt IAS at 0 ft, then 20,000 ft. For an exact boundary, set density to 1.225 and enter the profile's TAS limit in knots in the numeric IAS field. Demo inputs are remembered separately from profiles and can be cleared with **Reset Demo controls**.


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
npm run dist:portable      # release\FlapHappy-Portable.exe + Start Demo.cmd + Start Live.cmd
npm run dist:win           # portable + installer
```

The portable filename is stable; its embedded Windows version comes from the app version in package.json. Distribute the three portable files together. The exe is unsigned. Its icon is the same glider as the VR toolbar.

## How it is organised

```
core/       pure TypeScript, no DOM/Node: profile model, validation, ballast math, scale/marker math,
            current-flap resolver (index -> percent -> L: var -> "FLAP ?"), display-model builder
ui/         plain DOM view code (strip, weight indicator / manual ballast slider, settings editor, app orchestrator)
adapters/   DataSource / ProfileStore / Host implementations:
              simulated/  SimulatedSource, ScenarioPlayer, ReplaySource, MemoryProfileStore, dev panel
              electron/   SimConnectSource (main process), FileProfileStore, bridge adapters (IPC)
app-electron/  main process, preload (whitelisted bridge), CLI parsing
profiles/   eleven built-in WSG glider profiles shipped with the app
build/      esbuild build, harness server, Coherent-safe lint
tests/      unit (core + adapters) and ui (Playwright)
```

The desktop UI talks to three adapter interfaces (data, profiles, and host). The main process keeps SimConnect and serves a shared ribbon page on localhost for the in-sim and external windows.

Coherent-safe rules, enforced by `npm run lint:coherent` and by compiling the renderer to ES2015 and checking it with es-check: flexbox and absolute positioning only (no grid, `gap`, CSS variables), no `ResizeObserver`, `localStorage`, `fetch`, clipboard, pointer events, `Object.entries`, `padStart`; mouse and touch events only.

The **Settings** section (display switches and units, and the **Download new profiles from WeSimGlide at startup** switch with its **Check now** button) and the **Profile** section (profile name, its **Matches aircraft** list, **Save As...**, flying weight mode, the flap table with its Max (Vne TAS) and Min (stall) rows, and **+ Add flap row**) at the top of the Settings page start collapsed, like **About** at the bottom. Open or close each one independently; changing a switch or unit does not close it. Your choices are remembered independently across app restarts. If there is no profile yet, the "No profile yet" hint stays visible while they are collapsed.

The **About** section at the bottom of Settings starts collapsed. Expand it to see the app version, credits, project/support links and **Copy version info**. It does not affect the profile draft.

### WSG profile reference files

The eleven JSON files in `profiles/` are MSFS-only reference snapshots from the anonymous [WSG catalog v2](https://wesimglide.org/api/flap-happy/catalog-v2.json), revision 27 (2026-12-03), with matching variant reference data. They were generated using the fetch/conversion/export path in PR #17 at `bdd35ef328fc20c0bd2e0ec50e315b760ba811c8`: `SessionWsgSource.catalog()` and `.variant(key)`, `wsgFlightProfile(match, {})`, then `exportProfileJson` with the lowercase variant ID, published TAS VNE and provenance note. The current native format also explicitly records `vne_kind: "tas"`, matching the merged TAS VNE feature. The conversion retains exact physical detents, exclusions, weight anchors and IAS pairs, rounding speed fields to two decimal places in m/s. All eleven are registered built-ins: on launch, the desktop creates missing profile files from their exact bundled JSON and never overwrites existing pilot-owned files. The browser Demo also exposes all eleven. These are simulator starter values, not real-aircraft flight instructions. The bundled files are what you get on first launch and when offline; the desktop app can also look for newer ones on WeSimGlide (see below).

### New and updated profiles from WeSimGlide

Each time the desktop app starts, once its window is up, it can check the public WeSimGlide (WSG) catalogue for gliders that have no profile in your profile folder, and for profiles in your folder whose WeSimGlide data differs from the published version. This is controlled by **Settings → Download new profiles from WeSimGlide at startup**, which is on by default. **Check now**, next to the switch, runs the same check whenever you like, even with the switch off.

- **You are asked first.** Nothing is written to your profile folder until you accept. The notice at the top of Settings names each missing profile ("**as33-18-gf** is not in your profile folder.") with **Add**, and each differing profile ("**as33-18-gf** differs from the WeSimGlide version (transition speeds, weights).") with **Update**. When there are several, **Add all** and **Update all** appear at the bottom. **Not now** hides the notice until the next check. When there is nothing to offer, **Check now** says "Everything is up to date".
- **Existing profiles change only when you choose Update.** A profile is matched to the catalogue by its file name (the lower-case glider key, for example `as33-18-gf`). **Add** never touches a file that is already there, even if it has been edited. A profile you deleted is offered again at the next check. A file that cannot be read is skipped and never offered for overwriting.
- **What counts as different** is only the data WeSimGlide supplies: flap names and order, transition speeds, which transitions are hidden, stall speeds, VNE, loaded weights and aircraft match titles, compared at the precision files are saved with. Your own settings (aircraft match titles, ballast, current-flap source, notes) never count, and a profile you have only opened and saved without changing those values is not offered for update.
- **Updating** replaces just that WeSimGlide data in your profile. Its name, ballast settings, current-flap source and notes are kept, and so are your own aircraft match titles: the WeSimGlide titles are added to them. Hover the "i" next to a row for a reminder of this.
- **Choose which differences to take.** **Show details** under a differing profile lists each difference on its own: a flap's name, one transition's speeds, whether a transition is hidden, stall speeds, VNE and weights, with your value beside the WeSimGlide one in your display units. Every difference starts switched on. Switch off any you want to keep as they are, and the button changes to **Update selected**. Each difference sits on one line with its switch. If the number of flaps differs, the flaps and the transitions between them are a single entry, because they cannot be taken one at a time. Differences you switch off are offered again at the next check.
- **Your previous version is kept.** Before an update, the current profile file is copied, unchanged, to the same folder as `<profile>.json.<YYYYMMDD-HHMMSS>.bak` (local time), for example `as33-18-gf.json.20261205-090807.bak`. It does not end in `.json`, so it is not listed as a profile and cannot take over automatic selection for your aircraft. To go back to it, close Flap Happy, rename the profile you want to replace (or move it aside), and copy the backup to the profile's name ending in `.json`. These backups are never deleted automatically and each update adds one, so remove old ones from the profiles folder when you no longer need them. Ordinary saves also keep the usual single `.bak` copy, which each save overwrites.
- **What is added** is a normal pilot-owned profile, converted from the catalogue to the Flap Happy format with the same exact values as the bundled files: flap names, transition speeds, hidden transitions, stall speeds, TAS VNE and loaded weights. Its notes say which catalogue revision it came from. It also carries the simulator aircraft titles Flap Happy knows for that glider, so the profile is selected automatically when you load it. A few gliders have no confirmed title yet; for those, add a title in the profile's **Matches aircraft** list, or choose the profile once and Flap Happy remembers the choice for that aircraft.
- **What is sent:** only anonymous read requests to `wesimglide.org` for the public catalogue and the matching glider reference data. Nothing about your simulator, aircraft, settings or profiles is sent. Responses are limited in size and time, redirects are refused, and every profile is validated before it is offered. An entry that fails validation is skipped.
- **Offline or unavailable:** nothing happens at startup. **Check now** says "Could not reach WeSimGlide". Your bundled and saved profiles keep working.
- **Session switch:** `--no-wsg-fetch` turns all of this off for one run (see the command-line table).

### Profiles in brief
A profile has N flap rows (any N from 0 up; each row: a label; its sim handle index is its position in the list, counting from 0 at the fastest row) and exactly N-1 transitions, plus Vs and Vne. Flap labels support up to eight characters (for example, `Partial`); longer-than-four-character labels may be scaled smaller to fit. Saved speeds are metres per second to two decimal places; the display converts them to whole kt or km/h. With both anchors supplied, the read-only weight indicator interpolates stall and transition speeds between the explicit Light and Heavy loaded weights. Weights outside this interval clamp only the interpolation; absent or stale telemetry leaves the ribbon unavailable in this mode. If either anchor is blank, the manual ballast slider instead uses the original No/Max Ballast speed columns and saved per-profile position, independent of total-weight telemetry. Existing user profiles retain their speed columns and manual fallback; no reference weights are guessed for them. Only the canonical weight_kg pair is used; obsolete ballast.auto mass_no_ballast_kg and mass_max_ballast_kg keys are ignored and omitted on re-save. VNE is one TAS speed, saved as `vne_ms` in m/s. Older vne_kind metadata is accepted but does not change its TAS meaning. The warning compares raw simulator AIRSPEED TRUE against VNE independently of IAS smoothing, ballast and density. By default, the ribbon spans stall IAS to VNE multiplied by the square root of the ambient density ratio (sea-level standard density: 1.225 kg/m3), clipping flap bands beyond that range; theoretical simple-mode guidance still uses the complete IAS transitions. The global VNE ribbon scale setting can instead use Fixed scale, preserving all flap bands with a moving red IAS limit and shading only completed IAS fill beyond that limit. With missing density or a limit at/below stall, the dynamic ribbon explicitly shows fixed geometry as a fallback without inventing an IAS limit. Missing TAS suppresses the overspeed warning; stale, paused and disconnected telemetry clears the live limit and warning. Older recordings remain readable. This is simulator display guidance, not real-aircraft flight instrumentation. Validation (inline, with a summary box) requires strictly ascending speeds at both weight endpoints; buckets narrower than 4 kt warn, narrower than 2 kt are errors. The display shows an error/incomplete message instead of misleading data when a profile is not valid.

**Simple flap indicator (optional).** In Settings, enable Simple flap indicator to replace the IAS, flap ribbon and transition numbers with a large centered current flap and a directional recommendation: a filled triangle points left to a slower profile row or right to a faster one, with a centered amber label. No recommendation is shown if the current row is already correct, the IAS is above the applicable range or unavailable, or telemetry/profile/mapping is not valid. Valid in-flight IAS below the ribbon floor, including zero, still suggests the slowest available flap if needed. This uses the profile's ordered speed buckets and current ballast setting; it does not introduce a new speed table. It is off by default, persists locally, and is shared by the desktop and cockpit panel. The Flap transitions switch is disabled while Simple mode is selected but keeps its prior value; the Ballast and AGL bars remain independently configurable.

## Choices and deviations worth knowing
- Schema ids are `flaphappy.profile/3` and `flaphappy.settings/1`. Files with another schema id are rejected. The optional `weight_kg` object stores `light` and `heavy` loaded masses in kg. Older app versions can read the existing speed data but do not preserve the new weight anchors if they re-save a profile.
- Minimum window content width is 560 px, growing with the flap count (`N*64+256`), so very large N scales instead of getting unreadable.
- Extra warnings were added when the profile has more rows than the sim reports handle positions for ("live count" check).
- The renderer is compiled with esbuild target `es2015` (not newer) to match the Coherent engine.
- There is no `--serve` mode; the browser harness is `npm run harness`.
- All eleven bundled WSG profile JSON files are copied into missing profile slots on launch. AS33-18-GF opens first on a clean installation. An ID that is already present is not written again.
- The dev panel, scenarios and fault injection (index missing/out of range, percent only, L: var only, unreadable, stale) exist so the whole fallback chain can be exercised without the sim.

## Tests
- `npm test`: unit tests for the profile model, display and weight/ballast math, data adapters and main-process session.
- `npm run test:ui`: browser and Windows Electron tests for the editor, both panel views, shared live weight/manual ballast, visible main-window lifecycle, launch preference and restart persistence.

## Only verifiable on Windows with MSFS 2024
Everything above runs and is tested without the sim. These need a real Windows machine and MSFS:
1. `node-simconnect` connects to MSFS 2024 with the `SunRise` protocol and no extra DLL/config; reconnects after the sim is closed and restarted.
2. The data definition really returns what the code expects for the AS 33 Me: flap handle index and count, flap percent, aircraft `TITLE` (used for auto-selecting a profile), and the optional `L:` variable (set in Advanced).
3. Which handle indices the AS 33 Me actually reports. The editor shows the live handle index and marks its row, so the row order can be checked against the lever.
4. Sample rate and behaviour on pause, menus, loading and slew (the "Paused" / "No data" states). Confirmed simulator pause holds the last fresh ribbon, including flap indication, weight, IAS, AGL and wind, with a small Paused label. Normal missing data does not hold an old ribbon.
5. Always-on-top over MSFS in windowed, borderless and true fullscreen modes (the app uses the highest topmost level; exclusive fullscreen may still hide it).
6. Packaging: the portable exe starts, SmartScreen behaviour, `%APPDATA%\FlapHappy` creation, file open/save dialogs, "Open profiles folder".
7. Cockpit panel: main window → In-sim panel → **Enable in-sim panel**, then restart MSFS. In the cockpit (including VR) press Tab and open **Flap Happy**. The main application must be running; the external flight ribbon is optional.
8. The `--record` trace from a real flight replays correctly with `--source=replay`.

The visible main window and Settings controls adjust to the available width; narrower windows wrap controls instead of requiring horizontal scrolling.

### In-sim panel installation management

Settings → Window and app → In-sim panel: choose the detected MSFS 2024 Community folder or an existing custom add-ons library parent. Browse is available only for a custom destination. Selecting the detected Community folder directly normalizes to Default Community.

In the main window, Enable installs the verified bundled panel, and Disable removes a verified physical install. An installed older package exposes Update and a Settings badge. Equal or newer versions are not overwritten. This is a bundled-version check, not a desktop release checker. Close MSFS before making changes. A custom package may be linked by MSFS Addons Linker; Flap Happy never creates or removes those links. Unlink before removing. Changing destination does not move the existing package; remove/unlink the old installation explicitly first. If a target is unfamiliar, damaged, duplicated or linked to another package, the app refuses to overwrite it. Updates stage on the destination volume outside Community and roll back on a failed swap.

### Merged flap bands
In Settings, each transition has a **Show divider** switch. On displays its Min weight and Max weight speed inputs; Off hides them, greys the transition row and merges the adjacent bands. Stored speed values are retained and restored when the divider is shown again. Consecutive exclusions form a single band. The actual simulator handle and its exact label are preserved, and excluded speeds are not required until their divider is shown again. The existing profile format and default behavior are unchanged.

**Show all flap transitions** (Display, off by default) overrides hidden dividers where the profile provides valid, increasing IAS speeds. Missing or conflicting speeds remain grouped rather than being invented. This applies to desktop and in-sim displays without changing or saving the profile. While enabled, the grouping switch is disabled, retaining its previous preference.

**Group hidden flap labels** (Display, off by default) controls the label text for adjacent flap detents with a hidden divider. Off displays the surviving last label (e.g. `5`); On displays all labels (e.g. `L-6-5`). Divider positions, exact handle mapping and recommendation groups remain the same. The global setting updates both open displays immediately, without saving profile edits. If all dividers are visible, grouping makes no visual difference. Showing or hiding dividers or trigger labels does not rescale the IAS, weight or AGL rows; the trigger label row can still use or reclaim its own space.

### Responsive speed-trigger labels
When **Flap transitions** is enabled, the whole-number speed labels occupy a single row where their measured text widths fit. Crowded labels alternate between two rows while remaining aligned with the real dividers. Extremely dense values remain available on the dividers rather than overlapping neighboring text. The IAS calculations and units are unchanged.

### Optional stall IAS

Existing stall IAS remains authoritative when supplied. Leave both stall inputs blank to use an inferred display-only lower edge: one median gap below the first shown transition, clamped at zero, or zero with fewer than two shown transitions. This edge is not a stall speed and does not generate a LOW warning. Existing native Vne and profile file formats are unchanged.

### Recommendation highlight
Enable **Highlight suggested flap** in Settings to highlight the different flap band suggested by the current IAS in the full ribbon (light amber). The actual handle stays blue. It defaults off, and no highlight is shown on the ground, when the live handle/IAS or valid speeds are unavailable, above the applicable IAS range, or when the suggestion matches the actual band. Valid in-flight IAS below the lower edge, including zero, retains the slowest-band highlight independently of the existing 25 kt visual greying threshold.
