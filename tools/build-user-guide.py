"""Rebuild the single-file offline guide from Markdown, screenshots and hotspot rectangles.

Requires markdown-it-py for contributors regenerating the guide; the generated HTML
is checked in and ordinary builds/readers need no Python or network.
"""
from pathlib import Path
import base64
import html
import re
import struct
from markdown_it import MarkdownIt

ROOT = Path(__file__).resolve().parents[1]
DOC = ROOT / "docs" / "user-guide"
maps = {}

def add(name, *items):
    maps[name] = list(items)

def ribbon(name, *, grouped=False, fixed=False, vne=False, minimal=False, paused=False, manual=False):
    dy = 12 if grouped else 0
    items = [
        (12, 17, 128, 65, "IAS", "Indicated airspeed, shown in the selected Speed unit."),
        (150, 21, 722, 63, "IAS bar and marker", "The blue fill and white marker locate the received IAS within the displayed scale."),
        (874, 21, 135, 63, "IAS readout", "Current indicated airspeed." + (" Red digits indicate that actual TAS exceeds the profile limit." if vne else "")),
        (12, 89, 128, 40 if grouped else 66, "FLAPS", "Physical flap position and the configured IAS bands, in slow-to-fast order."),
    ]
    if grouped:
        items += [(152, 102, 146, 59,"Grouped L-6-5","One merged band contains three physical detents. Settings > Group hidden flap labels displays the combined label."),
                  (21, 136, 123, 28,"Actual detent badge","L is the actual selected flap, even though the blue band contains L, 6 and 5.")]
    else:
        current = (297,96,81,58) if not vne else ((279,96,71,58) if fixed else (319,96,91,58))
        if manual: current=(290,96,78,58)
        items += [(current[0], current[1], current[2],current[3], "Actual flap", "Blue means the selected physical flap, not the recommendation.")]
        if not minimal and (not vne or fixed):
            box=(632,96,375,58) if fixed else ((455,96,125,58) if manual else (469,96,127,58))
            items.append((*box,"Suggested flap","Amber identifies the flap suggested by the IAS bands. It does not imply a safe airspeed."))
        items.append((152,96,126 if fixed else (167 if vne else 138),58,"Slow group","This band can represent multiple detents if adjacent dividers are disabled in Profile."))
    # All visible flap cells have a hover target. The current and suggested cells
    # retain their distinct explanations above; the other bands are speed ranges.
    if grouped:
        other_bands=[(298,378),(378,469),(469,597),(597,704),(704,1009)]
    elif fixed:
        other_bands=[(350,427),(427,506),(506,633)]
    elif vne:
        other_bands=[(411,516),(516,663),(663,786),(786,1009)]
    elif manual:
        other_bands=[(368,455),(580,688),(688,1009)]
    else:
        other_bands=[(378,469),(597,704),(704,1009)]
        if minimal: other_bands.insert(1,(469,597))
    for left,right in other_bands:
        items.append((left,96+(6 if grouped else 0),right-left,58,"Flap speed band","The cell represents a configured IAS range. Grey labels are neither the current blue cell nor an amber suggestion."))
    if not minimal:
        items += [(131,166+dy,879,39,"IAS boundary labels","Light/heavy reference speeds are interpolated by weight or ballast. Settings > Flap transitions shows these numbers."),
                  (16,216+dy,780,49,"Manual ballast slider" if manual else "Flying weight indicator", "Drag to set the stored manual ballast fraction; the speed boundaries move." if manual else "Read-only position between the profile's light and heavy reference weights."),
                  (813,216+dy,196,49,"Ballast percentage" if manual else "Actual weight","Selected ballast fraction." if manual else "Actual loaded aircraft mass from the sim. Change units in Settings > Weight."),
                  (18,278+dy,130,60,"AGL","Height above ground. Settings > AGL bar; Advanced controls range and green band."),
                  (155,278+dy,190,60,"Wind speed","Ambient speed, not direction or the headwind component. The Wind units setting is independent."),
                  (348,278+dy,520,60,"AGL bar and marker","The fill turns green within the configured Low–High band. Blue is outside it."),
                  (871,278+dy,138,60,"Height readout","Current averaged height above ground in ft or m.")]
    if paused:
        items.append((17,0,120,23,"Paused","Held simulator snapshot, not fresh flight data. It resumes when telemetry resumes."))
    if vne:
        items[1]=(150,21,647 if fixed else 722,63,"Fixed VNE scale" if fixed else "Dynamic VNE scale","Fixed scale retains its nominal extent; red marks the portion reached beyond the converted IAS limit." if fixed else "Dynamic scale ends at the estimated equivalent IAS limit; over VNE, the blue fill reaches the right edge.")
        if fixed:
            items.append((797,23,72,57,"Red VNE line","Estimated equivalent IAS limit at the current air density. Actual TAS decides the exceedance."))
    add(name,*items)

ribbon("01-ribbon.png")
ribbon("02-grouped.png",grouped=True)
ribbon("03-minimal.png",minimal=True)
ribbon("06-dynamic-vne.png",vne=True)
ribbon("07-fixed-vne.png",vne=True,fixed=True)
ribbon("08-manual-ballast.png",manual=True)
ribbon("09-paused.png",paused=True)
ribbon("15-overweight.png")
maps["15-overweight.png"] = [(x,y,w,h,label, "Red weight indicates actual mass exceeds the profile Heavy reference. Speed interpolation is clamped to Heavy." if label=="Actual weight" else detail) for x,y,w,h,label,detail in maps["15-overweight.png"] if label not in ("Actual flap", "Suggested flap", "Slow group", "Flap speed band")]
maps["15-overweight.png"] += [(310,96,90,58,"Actual flap","Blue means the selected physical flap, not the recommendation."), (493,96,133,58,"Suggested flap","Amber identifies the flap suggested by the IAS bands."), *[(left,96,right-left,58,"Flap speed band","Configured IAS range.") for left,right in [(152,310),(400,493),(626,736),(736,1009)]]]

for name, slower in [("04-simple-faster.png",False),("05-simple-slower.png",True)]:
    add(name,
        (389,36,255,122,"Actual flap and direction","The blue box identifies the physical flap; the triangle points toward the suggested slower or faster IAS band."),
        ((180 if slower else 792),60,59,76,"Suggested flap","The amber box identifies the recommended profile flap. Change Simple flap indicator in Settings."),
        (25,187,680,66,"Flying weight","Actual loaded weight position. Weight / ballast bar may be hidden independently."),
        (743,187,250,66,"Weight readout","Actual weight in the selected mass unit."),
        (24,273,182,83,"AGL","Height above ground. Configure the scale under Advanced."),
        (210,276,223,79,"Wind speed","Ambient wind speed with independently selected units."),
        (434,276,377,79,"AGL marker","White marker indicates height; green fill indicates the configured target band."),
        (812,276,187,79,"Height readout","Averaged AGL in ft or m."))

add("10-main-window.png",
    (955,12,120,49,"User guide","Open this same interactive help in a separate local window."),
    (22,72,253,177,"Simulator connection","Shows connection status; DEMO indicates simulated data rather than the aircraft."),
    (285,72,255,177,"Detected aircraft","Aircraft title received from MSFS or the Demo source."),
    (552,72,254,177,"Active profile","Profile used by both panels. Check that it matches your glider."),
    (817,72,255,177,"External panel","Open or close the external flight ribbon; optionally remember opening it on launch."),
    (22,263,400,66,"In-sim panel status","Shows whether the bundled cockpit panel is installed and its installed version."),
    (35,336,169,37,"Enable or disable in-sim panel","Use this main-window button to install or remove the panel; install or update with MSFS closed. An Update button appears when an older version is installed."))
add("11-settings.png",
    *[(12,y,290 if title=="AGL bar" else 450,32,title,desc) for y,title,desc in [
    (44,"Speed units","IAS and transitions are shown in kt, km/h or mph."),
    (83,"Altitude units","Choose ft or m for AGL."),
    (120,"Weight units","Choose kg or lb."),
    (158,"Wind units","Follow airspeed, knots, or m/s."),
    (196,"VNE ribbon scale","Choose dynamic equivalent IAS limit or fixed nominal scale."),
    (237,"Show all flap transitions","Reveal hidden dividers with valid speeds without changing the profile. Missing or conflicting speeds stay grouped."),
    (270,"Group hidden flap labels","Show all labels in merged flap bands. Disabled while Show all flap transitions is enabled; the previous choice is preserved."),
    (303,"Simple flap indicator","Replace the full ribbon with actual flap and directional suggestion."),
    (336,"Flap transitions","Show boundary labels. Disabled in Simple mode."),
    (369,"Highlight suggested flap","Show the amber recommended cell."),
    (402,"Weight / ballast bar","Show or hide the weight or manual ballast control."),
    (435,"AGL bar","Display height above ground. Wind depends on AGL being enabled."),
    (474,"WSG catalogue updates","Check automatically at startup or manually with Check now.")]],
    (304,435,150,32,"Wind speed","Show the ambient wind value inside the AGL bar."))
add("12-profile-editor.png",
    (15,44,568,40,"Profile selection","Choose a local profile, import an external file, or save as a new profile."),
    (13,92,660,80,"Weight mode and anchors","Live flying weight requires two positive loaded reference weights, Light below Heavy. Manual mode uses the saved ballast fraction."),
    (15,181,608,55,"Max (Vne TAS)","Upper limit in true airspeed, independent of displayed IAS."),
    *[(125,y,854,48,"Flap label and mapping","Each physical detent has a display label and simulator handle index. Drag rows to correct their ordering.") for y in [238,350,462,574,686,798,910,1022]],
    *[(195,y,712,51,"Transition boundary","This divider and its light/heavy IAS speeds define the adjacent ranges.") for y in [293,405,517,629,741]],
    (408,851,294,50,"Hidden divider","Disabled transition merges adjacent displayed bands without deleting the underlying speed."),
    (408,963,294,50,"Hidden divider","Disabled transition merges L and 6 into the larger group."),
    (15,1069,753,49,"Min (stall)","Stall speeds at the light and heavy loaded weights."),
    (15,1131,132,37,"Add flap row","Add a physical flap detent to the profile."),
    (15,1180,245,37,"Validation","Check profile validity and address errors before saving."),
    (1031,5,58,35,"Save profile","Applies the edited speed/mapping data; appearance settings save separately."))
add("13-advanced.png",
    (14,70,594,49,"Marker smoothing","Profile-specific smoothing time in milliseconds; zero is off."),
    (14,115,437,40,"Bar shading","Toggle decorative shading, not the telemetry or speed calculations."),
    (14,203,423,42,"AGL range","Bottom and Top determine the displayed height range."),
    (14,246,423,43,"Green AGL band","Low and High select the band where the height fill turns green."),
    (14,325,554,45,"Default ballast","Default fraction for manual-ballast profiles."),
    (14,370,554,40,"Drag snap","Step size for the manual ballast slider."),
    (14,429,866,40,"Aircraft matching","Comma-separated title fragments used to identify a matching profile."),
    (14,469,866,40,"Notes","Profile notes and source information."))
add("14-window-app.png",
    (14,40,380,29,"Always on top","Keep the external ribbon above the simulator window."),
    (14,69,542,28,"Opacity","Change the transparency of the external window."),
    (14,97,542,28,"Zoom","Scale the panel content."),
    (14,129,388,42,"Demo mode","Use simulated data rather than live MSFS telemetry."),
    (14,174,416,27,"Auto-hide","Hide only the in-sim panel in recognized external camera views."))

STYLE = """
body{background:#0e131a;color:#e8eef6;font:16px/1.65 Segoe UI,Arial,sans-serif;margin:0;padding:48px 25px}main{max-width:1050px;margin:auto}h1{font-size:40px;line-height:1.2}h2{font-size:28px;margin-top:64px;border-bottom:1px solid #354353;padding-bottom:8px}h3{font-size:21px;margin-top:28px}a{color:#80c6ff}table{border-collapse:collapse;width:100%;margin:24px 0}th,td{border:1px solid #354353;text-align:left;padding:10px;vertical-align:top}th{background:#263346}tr:nth-child(even){background:#171f2a}hr{border:0;border-top:1px solid #354353}strong{color:#fff}li{margin-bottom:5px}
.image-map{margin:24px auto 28px;max-width:100%;text-align:center}.image-surface{position:relative;display:inline-block;max-width:100%;vertical-align:top;text-align:left}.image-surface img{display:block;width:100%;height:auto;border-radius:10px;box-shadow:0 0 0 1px #374658}.hotspot{position:absolute;display:block;margin:0;padding:0;background:transparent;border:1px solid transparent;border-radius:5px;cursor:help;color:inherit}.hotspot:hover,.hotspot:focus-visible,.hotspot[aria-expanded=true]{background:#70b6ff22;border-color:#9cd1ff;outline:1px solid #0b0e13;z-index:2}.map-hint{color:#b2c3d9;font-size:13px;margin-top:7px}.guide-tip{position:fixed;z-index:100;max-width:min(340px,calc(100vw - 28px));width:max-content;box-sizing:border-box;background:#18293c;color:#e8eef6;border:1px solid #80c6ff;border-radius:10px;box-shadow:0 8px 30px #0009;padding:12px 15px;font-size:14px;line-height:1.45;pointer-events:none}.guide-tip strong{display:block;margin-bottom:5px;color:#9ed6ff;font-size:16px}.guide-tip[hidden]{display:none}@media(max-width:600px){body{padding:20px 14px}h1{font-size:30px}h2{font-size:23px}th,td{padding:6px;font-size:13px}}@media print{body{color:#111;background:#fff;padding:0}h1,h2,h3,strong{color:#000}table,th,td{border-color:#bbb}th,tr:nth-child(even){background:#eee}.image-map{break-inside:avoid}.map-hint,.guide-tip{display:none!important}}
"""
SCRIPT = """
(() => {
 const tip = document.getElementById('guide-tip'), title = tip.querySelector('strong'), detail = tip.querySelector('span');
 let active = null, pinned = false;
 function close() { if(active) active.setAttribute('aria-expanded','false'); active=null; pinned=false; tip.hidden=true; }
 function show(button, pin=false) {
   if(active && active !== button) active.setAttribute('aria-expanded','false');
   active=button; pinned=pin; button.setAttribute('aria-expanded','true');
   title.textContent=button.dataset.label; detail.textContent=button.dataset.detail;
   tip.hidden=false;
   const r=button.getBoundingClientRect(), tr=tip.getBoundingClientRect();
   let left=Math.min(window.innerWidth-tr.width-8,Math.max(8,r.left+(r.width-tr.width)/2));
   let top=r.top-tr.height-8;
   if(top<8) top=Math.min(window.innerHeight-tr.height-8,r.bottom+8);
   tip.style.left=Math.max(8,left)+'px'; tip.style.top=Math.max(8,top)+'px';
 }
 document.querySelectorAll('.hotspot').forEach(button=>{
   button.addEventListener('mouseenter',()=>{if(!pinned)show(button)});
   button.addEventListener('mousemove',()=>{if(!pinned&&active!==button)show(button)});
   button.addEventListener('mouseleave',()=>{if(active===button&&!pinned&&document.activeElement!==button)close()});
   button.addEventListener('focus',()=>{if(active!==button||!pinned)show(button)});
   button.addEventListener('blur',()=>{if(active===button&&!pinned)close()});
   button.addEventListener('click',()=>{if(active===button&&pinned)close();else show(button,true)});
 });
 document.addEventListener('click',e=>{if(!e.target.closest('.hotspot'))close()});
 document.addEventListener('keydown',e=>{if(e.key==='Escape')close()});
 function repositionFocused() {
   // Keyboard Tab can scroll the next hotspot into view after focus opens its help.
   // Keep that explanation anchored; ordinary pointer/touch scrolling still dismisses it.
   if(active && document.activeElement===active && active.matches(':focus-visible')) {
     const r=active.getBoundingClientRect();
     if(r.bottom>0 && r.top<window.innerHeight && r.right>0 && r.left<window.innerWidth) {
       show(active,pinned); return;
     }
   }
   close();
 }
 window.addEventListener('scroll',repositionFocused,true); window.addEventListener('resize',repositionFocused);
})();
"""

def generate():
    md = (DOC / "README.md").read_text(encoding="utf-8")
    markup = MarkdownIt("commonmark").enable("table").render(md)
    def heading(m):
        level, content = m.groups()
        slug = re.sub(r"[^a-z0-9 -]", "", content.lower()).replace(" ", "-")
        return f'<h{level} id="{slug}">{content}</h{level}>'
    markup = re.sub(r'<h([123])>([^<]+)</h\1>', heading, markup)
    count = 0
    def map_image(m):
        nonlocal count
        name, alt = m.groups()
        data = (DOC/name).read_bytes()
        w,h = struct.unpack(">II",data[16:24])
        buttons = []
        for x,y,bw,bh,label,detail in maps[name]:
            assert x>=0 and y>=0 and x+bw<=w and y+bh<=h, (name,x,y,bw,bh,w,h)
            style=f"left:{100*x/w:.4f}%;top:{100*y/h:.4f}%;width:{100*bw/w:.4f}%;height:{100*bh/h:.4f}%"
            label,detail=html.escape(label,quote=True),html.escape(detail,quote=True)
            buttons.append(f'<button class="hotspot" type="button" style="{style}" data-label="{label}" data-detail="{detail}" aria-label="{label}: {detail}" aria-expanded="false" aria-describedby="guide-tip"></button>')
            count += 1
        return f'<figure class="image-map" data-image="{name}"><div class="image-surface" style="width:{w}px"><img src="data:image/png;base64,{base64.b64encode(data).decode()}" alt="{alt}" width="{w}" height="{h}">{"".join(buttons)}</div><figcaption class="map-hint">Hover, tap or tab to an element for an explanation.</figcaption></figure>'
    markup,images = re.subn(r'<p><img src="([^"]+\.png)" alt="([^"]*)"\s*/?></p>',map_image,markup)
    assert images==len(maps)==15, (images,len(maps))
    markup=markup.replace('href="../../README.md"','href="https://github.com/S-Bartfast/FlapHappy"')
    document=f'''<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Flap Happy illustrated guide</title><style>{STYLE}</style></head><body><main>{markup}</main><div id="guide-tip" class="guide-tip" role="tooltip" hidden><strong></strong><span></span></div><script>{SCRIPT}</script></body></html>\n'''
    target=DOC/"FlapHappy-user-guide.html"
    target.write_text(document,encoding="utf-8",newline="\n")
    preview=ROOT/"release"/target.name
    preview.parent.mkdir(exist_ok=True)
    preview.write_text(document,encoding="utf-8",newline="\n")
    print(f"{images} images, {count} hotspots; {target.stat().st_size} bytes")

if __name__=="__main__":
    generate()
