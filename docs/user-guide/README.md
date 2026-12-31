# Flap Happy: illustrated user guide

**For Microsoft Flight Simulator 2024 · Flap Happy 1.2.1**

Flap Happy displays the flap-speed ranges configured for your glider alongside
its current airspeed and flap position. The external desktop ribbon and the
in-sim panel share the same display, profile, telemetry and settings. This is
a simulator aid, not an aircraft flight manual. All illustrated flight data
below is simulated for explanation; use the correct profile for your glider.

The desktop app’s **User guide** button opens an offline interactive copy. In that version, hover, tap or use Tab on an image element for an explanation. The text below also works without interaction.

## Contents

- [Open the panel](#1-open-the-panel)
- [Read the full ribbon](#2-read-the-full-ribbon)
- [Simple flap indicator](#3-simple-flap-indicator)
- [VNE and the speed scales](#4-understand-vne-and-the-two-speed-scales)
- [Flying weight and manual ballast](#5-flying-weight-versus-manual-ballast)
- [Customize settings](#6-customize-your-settings)
- [Profile selection and changes](#7-profile-selection-and-changes)
- [Paused or disconnected](#8-paused-or-disconnected)

## 1. Open the panel

- **Start Live.cmd** connects to MSFS. **Start Demo.cmd** lets you explore the
  display without the simulator. In WSG Client, use Launch Live or Launch Demo.
- In the main window, check the connection, detected aircraft and active
  profile. Choose the correct profile if it is not matched automatically.
- Select **Show external panel** to open the desktop ribbon. **Open the external
  panel on launch** remembers whether it should open each time.
- For the cockpit or VR, use **Enable in-sim panel** in the main window’s
  **In-sim panel** card. The card shows installation status and installed version.
  Use **Update to …** when offered, or **Disable in-sim panel** to remove it.
  Choose the install destination in Settings → Window and app. Close MSFS before
  installing, updating or removing the panel, then restart MSFS and open Flap Happy
  from the simulator toolbar.

![Flap Happy main control window with connection, aircraft and profile cards](10-main-window.png)

Keep the main app running. Minimizing its window or closing the external panel
does not stop the in-sim panel or telemetry. Closing the main window exits
Flap Happy.

The portable EXE shows a startup splash while unpacking. To start minimized,
launch it with `--start-minimized=true`; a second launch restores the main window.

## 2. Read the full ribbon

![Full ribbon: IAS 80 kt; current flap N blue; suggested flap 3 amber; transition numbers; 550 kg flying weight; wind 18 kt and 650 ft AGL](01-ribbon.png)

| Display element | What it means | Where to configure it |
| --- | --- | --- |
| **IAS** and white marker | The large number on the right is current indicated airspeed. The blue bar and marker locate it on the profile's IAS scale. | Settings → Speed; Profile → stall, transitions and Max (Vne TAS). |
| **FLAPS** | The cells run from the slow-speed flap at the left to the fast-speed flap at the right. Their IAS boundaries reflect the profile and the current weight/ballast; the wider final band can accommodate the upper speed range. | Profile → flap rows and transition speeds. |
| **Blue flap cell** | The flap actually selected in the simulated aircraft; here, N. It does not mean the flap is recommended. | Correct profile and flap mapping. |
| **Amber flap cell** | The flap suggested by the configured speed bands at the received IAS; here, 3. | Settings → Highlight suggested flap. |
| **Numbers below the cells** | The current displayed IAS boundaries. The first is the configured stall endpoint when available, inner numbers are transitions, and the last is the displayed upper limit. | Settings → Flap transitions, Profile speed table, VNE ribbon scale. |
| **WEIGHT** | Actual loaded flying weight from MSFS; here, 550 kg. The blue bar position is relative to the configured light and heavy weights. | Settings → Weight / ballast bar, Weight units; Profile → Weight mode. |
| **AGL** | Height above the ground, here 650 ft. The white marker indicates height. The fill becomes green within the configured target band; otherwise it is blue. | Settings → AGL bar and Altitude; Profile → Advanced → AGL bar. |
| **Wind icon and value** | Ambient wind speed reported by MSFS, not direction or a headwind component. Here, 18 kt. | Settings → AGL bar, Wind speed and Wind units. |

With the example profile and current weight, 80 kt lies between the 75 and
90 kt boundaries, so the amber suggestion is 3. The blue N is still the
current physical flap.

### Group adjacent flap labels

![Grouped L-6-5 band highlighted blue with an L badge indicating the actual selected flap](02-grouped.png)

Some profiles intentionally hide one or more dividing transitions. In the
example, the L, 6 and 5 detents share a single displayed band. Turn on
**Settings → Group hidden flap labels** to display the combined label
L-6-5, rather than only the last label in the group (5).
The small blue L badge identifies the actual detent, even when multiple detents
occupy the same displayed band.

To control which bands merge, open the profile's speed table and toggle the
**Show divider** switch for each transition. Turning it off does not delete
the transition speed or physical flap position.

### Compact ribbon

![Minimal ribbon with only IAS and flap cells](03-minimal.png)

For a cleaner display, disable **Flap transitions**, **Weight / ballast bar**,
**AGL bar** and, if desired, **Highlight suggested flap** in Settings.
The display still uses the active profile and live weight internally.
Hiding AGL also hides its wind readout.

## 3. Simple flap indicator

![Simple mode: N in blue with an arrow toward faster flap 3](04-simple-faster.png)

Enable **Settings → Simple flap indicator** for the most compact flap
guidance. The large blue box is the actual flap; its arrow points toward
the suggested speed range. The separate amber box is the suggested flap.
In this example, N is current and a faster flap, 3, is suggested.

![Simple mode: flap 2 and a left-pointing arrow toward slower flap N](05-simple-slower.png)

The arrow can point left, toward a slower profile band, or right, toward a
faster band. These directions follow the displayed speed order, not a
universal numbering convention for every glider. No suggestion is shown
when the current band is already appropriate or the necessary data is
unavailable. The transition-number toggle is disabled in simple mode.
Weight/ballast and AGL remain independently configurable.

## 4. Understand VNE and the two speed scales

VNE in the profile is a **true airspeed (TAS)** limit, while stall and flap
transition speeds are **indicated airspeed (IAS)**. To draw a useful IAS
scale, Flap Happy estimates the equivalent IAS limit using the reported
air density. It uses the simulator's actual TAS, not the drawn approximation,
to detect a VNE exceedance.

### Dynamic IAS limit (default)

![Dynamic scale: right endpoint 125 kt, IAS 139 kt in red, blue fill at right edge](06-dynamic-vne.png)

The ribbon's upper endpoint moves with the estimated equivalent IAS limit.
When the TAS limit is exceeded, the IAS readout turns red and the blue
bar fills to the right edge. Bands beyond the available scale may be cropped.

### Fixed scale

![Fixed scale: nominal upper endpoint 152 kt; red limit line and red fill only up to the reached IAS of 139 kt](07-fixed-vne.png)

In **Settings → VNE ribbon scale → Fixed scale**, the nominal ribbon extent
stays fixed. A moving red line marks the estimated equivalent IAS limit;
the red portion extends only over the speed actually reached beyond it.
When TAS exceeds VNE, the IAS number turns red. The amber flap suggestion is
based on profile IAS bands, not on permissible speed; it does not mean the
exceedance is safe.

The two screenshots use the same illustrative flight state and profile (139 kt
IAS and 170 kt TAS). The presentation changes, not the VNE rule.

## 5. Flying weight versus manual ballast

![Manual ballast ribbon at 35 percent; displayed speed boundaries different from the loaded-weight example](08-manual-ballast.png)

- With **Live flying weight**, valid Light and Heavy reference weights in the
  profile allow the app to interpolate the stall and transition speeds from
  actual loaded aircraft weight. The WEIGHT indicator is read-only, and
  the actual displayed weight may extend outside the reference range (the
  bar is clamped). When the actual flying weight exceeds Heavy, the displayed
  weight turns red; speed calculations remain clamped to the Heavy reference.
  Missing or stale weight is not replaced by a manual guess.

![Overweight live flying weight shown in red above the profile Heavy reference](15-overweight.png)

- With **Manual ballast slider**, when the profile has one or both reference weights absent, use the BALLAST control to select the fraction from
  0% to 100%. The profile's light/heavy speed anchors are interpolated
  accordingly; the position is remembered per profile.
- **Weight / ballast bar** toggles visibility, not the chosen calculation mode.
  Configure weight mode and reference anchors in the Profile section, not by
  hiding the bar.

## 6. Customize your settings

![Settings section with the display-unit choices and panel switches](11-settings.png)

Display preferences apply immediately and are saved separately from the
profile. Both panels share them.

| Setting | Effect |
| --- | --- |
| Speed | IAS and transition labels in kt, km/h or mph. |
| Altitude | AGL in ft or m. |
| Weight | Flying weight in kg or lb. |
| Wind units | Follow airspeed, kt or m/s; independent of AGL. |
| VNE ribbon scale | Dynamic equivalent IAS upper limit or fixed nominal extent with a moving red limit marker. |
| Show all flap transitions | Reveal hidden dividers when valid speeds exist, without changing the profile. Unusable boundaries stay grouped. |
| Group hidden flap labels | Show the names of all detents in a merged band. Disabled while Show all flap transitions is on; the previous choice is retained. |
| Simple flap indicator | Replace the full IAS/flap ribbon with the large actual flap and directional suggestion. |
| Flap transitions | Show/hide the numeric speed boundaries; disabled in Simple mode. |
| Highlight suggested flap | Show amber recommended cell in the ordinary ribbon. |
| Weight / ballast bar | Show/hide the weight indicator or manual ballast slider. |
| AGL bar, Wind speed | Show/hide height and its wind readout separately; wind depends on AGL being enabled. |
| Download new profiles from WeSimGlide at startup | Check the WSG catalogue for available new or changed profiles. Check now can run the check manually. |

Under **Advanced**, adjust the IAS marker smoothing and bar shading,
plus AGL **Bottom**, **Top**, **Low** and **High**. Bottom and Top set the
bar range; Low and High define the green band. Marker smoothing changes
the visual response of IAS and AGL markers, not the raw IAS used for flap suggestions.

![Advanced settings: smoothing, shading, AGL range and green band](13-advanced.png)

Under **Window and app**, adjust panel opacity (external ribbon and in-sim panel) and
always-on-top, the in-sim panel background (Dark or Transparent), Demo mode and auto-hide in external simulator views. Configure
the in-sim panel install destination here (Default Community or Custom folder).
Use the In-sim panel card in the main window for enable, disable and update.

![Window and app display preferences; in-sim installation destination controls are below these](14-window-app.png)

If a companion launcher such as WSG Client supplies display-unit overrides,
those controls are locked for that session. Standalone preferences are retained.

## 7. Profile selection and changes

![Profile editor; reference weights, stall and transition speed fields, flap labels and divider switches](12-profile-editor.png)

The profile defines flap mapping, light/heavy stall and transition speeds,
VNE (TAS), loaded-weight anchors and aircraft matching. Select the correct
profile in the dropdown. WSG profile checks can offer new and changed profiles
with a difference review before applying updates. If changing a speed or
mapping, use the Profile section, review validation warnings and save the
profile deliberately. Display-only settings do not require a profile Save.

The blue actual flap and amber suggestion rely on accurate mapping and
the profile's speed data. If the aircraft is unmatched, the profile is
incomplete, or necessary telemetry is unavailable, resolve the status rather
than interpreting an absent or unknown indication as a valid recommendation.

## 8. Paused or disconnected

![Paused ribbon held at the last sample, with the Paused indicator at top left](09-paused.png)

During a confirmed simulator pause, the last rendered display is held and
labelled **Paused**, rather than being presented as current live telemetry.
It resumes with fresh simulator data. When there is no valid connection,
the panel may show waiting or unavailable data; check the connection and
active profile in the main window. Do not use a frozen or unavailable
display as current flight information.

---

[Back to Flap Happy README](../../README.md)

*Screenshots are generated using the actual shared renderer for 1.2.1 and
isolated simulated data, not live MSFS recordings. The examples illustrate
display behavior, not a prescription for flying a particular glider.*
