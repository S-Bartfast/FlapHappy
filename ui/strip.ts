import type { DisplayModel } from '../core/display-model';
import type { Profile } from '../core/types';
import { nativeWidth } from '../core/scale';
import { aglMarkPositions } from '../core/units';
import { clear, h, setText, toggleClass } from './dom';
import { SimpleFlapView } from './simple-flap';

export interface StripOptions {
  /** Content area for the weight indicator (shown under the tick row). */
  weightRow?: HTMLElement | null;
  title?: string;
}

/**
 * The display strip: IAS bar with ticks and marker, the FLAPS row and tick labels.
 * Positions are absolute percentages so the bar and cells always share the same N columns.
 * Flexbox plus absolute positioning only (Coherent-safe).
 */
export class StripView {
  readonly el: HTMLElement;
  private fit: HTMLElement;
  private panel: HTMLElement;
  private pauseIndicator = h('div', { class: 'fh-pause-indicator', role: 'status' }, 'Paused');
  private readonly simple = new SimpleFlapView();
  private iasRow!: HTMLElement;
  private flapsRow!: HTMLElement;
  private track!: HTMLElement;
  private cols!: HTMLElement;
  private fill!: HTMLElement;
  private marker!: HTMLElement;
  private vneFill!: HTMLElement;
  private vneMarker!: HTMLElement;
  private tasExt!: HTMLElement;
  private vneStatus!: HTMLElement;
  private scaleNotice!: HTMLElement;
  private barMsg!: HTMLElement;
  private readout!: HTMLElement;
  private aglTrack!: HTMLElement;
  private aglFill!: HTMLElement;
  private aglMarker!: HTMLElement;
  private aglMarks: HTMLElement[] = [];
  private aglReadout!: HTMLElement;
  private windReadout!: HTMLElement;
  private aglRow!: HTMLElement;
  private cellsWrap!: HTMLElement;
  private badge!: HTMLElement;
  private tickLabels!: HTMLElement;
  private tickRow!: HTMLElement;
  private flapsLabel!: HTMLElement;
  private cellEls: HTMLElement[] = [];
  private cellFitWidths: number[] = [];
  private cellWraps: HTMLElement[] = [];
  private tickEls: HTMLElement[] = [];
  private tickLines: HTMLElement[] = [];
  private tickTexts: HTMLElement[] = [];
  private colEls: HTMLElement[] = [];
  private sig = '';
  private native = 560;

  constructor(private opts: StripOptions = {}) {
    this.panel = h('div', { class: 'fh-panel' });
    this.fit = h('div', { class: 'fh-fit' }, this.panel);
    this.el = this.fit;
    this.buildChrome();
    window.addEventListener('resize', () => this.rescale());
  }

  get panelEl(): HTMLElement {
    return this.panel;
  }

  private buildChrome(): void {
    this.track = h('div', { class: 'fh-track' });
    this.cols = h('div', { class: 'fh-cols' });
    this.fill = h('div', { class: 'fh-fill' });
    this.marker = h('div', { class: 'fh-marker' });
    this.barMsg = h('div', { class: 'fh-barmsg' });
    this.track.appendChild(this.cols);
    this.track.appendChild(this.fill);
    this.vneFill = h('div', { class: 'fh-vne-fill', 'aria-hidden': 'true' });
    this.vneMarker = h('div', { class: 'fh-vne-marker' });
    this.tasExt = h('div', { class: 'fh-tas-ext', 'aria-hidden': 'true' });
    this.track.appendChild(this.vneFill);
    this.track.appendChild(this.tasExt);
    this.track.appendChild(this.marker);
    this.track.appendChild(this.vneMarker);
    this.track.appendChild(this.barMsg);
    this.readout = h('div', { class: 'fh-readout' }, '--- kt');
    this.track.appendChild(h('div', { class: 'fh-barread' }, this.readout));
    this.iasRow = h('div', { class: 'fh-row fh-ias-row' }, h('div', { class: 'fh-label' }, 'IAS'), this.track);

    this.aglTrack = h('div', { class: 'fh-agltrack' });
    this.aglFill = h('div', { class: 'fh-aglfill' });
    this.aglMarker = h('div', { class: 'fh-aglmarker' });
    this.aglReadout = h('div', { class: 'fh-aglread' }, '--- ft');
    this.windReadout = h('span', { class: 'fh-aglwindtext' }, '--- kt');
    this.aglTrack.appendChild(this.aglFill);
    const markPos = aglMarkPositions();
    for (let i = 0; i < markPos.length; i++) {
      const mark = h('div', { class: 'fh-aglmark' }, h('div', { class: 'fh-aglline' }));
      if (markPos[i] === null) mark.style.display = 'none';
      else mark.style.left = pct(markPos[i] as number);
      this.aglMarks.push(mark);
      this.aglTrack.appendChild(mark);
    }
    this.aglTrack.appendChild(this.aglMarker);
    this.aglTrack.appendChild(h('div', { class: 'fh-aglwind' }, windPuff(), this.windReadout));
    this.aglTrack.appendChild(h('div', { class: 'fh-barread' }, this.aglReadout));
    this.aglRow = h('div', { class: 'fh-row fh-agl-row' }, h('div', { class: 'fh-label' }, 'AGL'), this.aglTrack);

    this.cellsWrap = h('div', { class: 'fh-cells' });
    this.badge = h('div', { class: 'fh-badge' });
    this.flapsLabel = h('div', { class: 'fh-label fh-flaps-label' }, 'FLAPS', this.badge);
    this.flapsRow = h('div', { class: 'fh-row fh-flaps-row' }, this.flapsLabel, this.cellsWrap);

    this.tickLabels = h('div', { class: 'fh-ticklabels' });
    this.tickRow = h('div', { class: 'fh-row fh-tick-row' }, h('div', { class: 'fh-label' }), this.tickLabels);

    clear(this.panel);
    this.vneStatus = h('div', { class: 'fh-vne-status', role: 'status', 'aria-atomic': 'true' });
    this.panel.appendChild(this.vneStatus);
    this.scaleNotice = h('div', { class: 'fh-scale-notice' });
    this.panel.appendChild(this.scaleNotice);
    this.panel.appendChild(this.iasRow);
    this.panel.appendChild(this.flapsRow);
    this.panel.appendChild(this.simple.el);
    this.panel.appendChild(this.tickRow);
    if (this.opts.weightRow) this.panel.appendChild(this.opts.weightRow);
    this.panel.appendChild(this.aglRow);
    this.panel.appendChild(this.pauseIndicator);
  }

  /** Rebuild cell/tick elements only when the layout signature changes. */
  private ensureStructure(model: DisplayModel): void {
    const sig = JSON.stringify([model.cells.map((c) => c.label), model.ticks ? model.ticks.length : 0, model.mode]);
    if (sig === this.sig) return;
    this.sig = sig;
    const n = model.cells.length;
    const cols = Math.max(n, 1);

    clear(this.cols);
    this.colEls = [];
    for (let i = 0; i < cols; i++) {
      const c = h('div', { class: 'fh-col ' + (i % 2 ? 'odd' : 'even') });
      this.colEls.push(c);
      this.cols.appendChild(c);
    }

    clear(this.cellsWrap);
    this.cellEls = [];
    this.cellFitWidths = [];
    this.cellWraps = [];
    model.cells.forEach((cell) => {
      const long = cell.label.length > 4;
      const inner = h('div', { class: 'fh-cell' + (long ? ' fh-long' : ''), title: cell.label },
        h('span', { class: 'fh-cell-text' }, cell.label));
      const wrap = h('div', { class: 'fh-cellwrap' }, inner);
      this.cellEls.push(inner);
      this.cellWraps.push(wrap);
      this.cellsWrap.appendChild(wrap);
    });
    if (n === 0) this.cellsWrap.appendChild(h('div', { class: 'fh-noflaps' }, 'no flaps'));

    // Remove old ticks (they live in the track and the label row).
    this.tickLines.forEach((t) => t.parentNode && t.parentNode.removeChild(t));
    this.tickEls = [];
    this.tickLines = [];
    this.tickTexts = [];
    clear(this.tickLabels);
    const count = model.ticks ? model.ticks.length : 0;
    for (let i = 0; i < count; i++) {
      const line = h('div', { class: 'fh-tick' });
      this.track.insertBefore(line, this.marker);
      const txt = h('div', { class: 'fh-ticktext' });
      this.tickLabels.appendChild(txt);
      this.tickLines.push(line);
      this.tickTexts.push(txt);
    }
  }

  render(model: DisplayModel, extra: { profile: Profile | null; zoom?: number; showBallast?: boolean; showAgl?: boolean; simpleFlap?: boolean; showTransitions?: boolean; highlightRecommended?: boolean; showWind?: boolean; showTas?: boolean; barShading?: boolean }): void {
    this.ensureStructure(model);
    const n = model.cells.length;
    const simpleMode = extra.simpleFlap === true;
    // Hidden dividers and the dynamic VNE limit can change visible bands,
    // but not physical flap count. Keep IAS, weight and AGL scale stable.
    const desiredWidth = simpleMode ? nativeWidth(0) : nativeWidth(extra.profile?.flaps.length ?? model.fullCellCount);
    if (this.native !== desiredWidth || this.panel.style.width !== desiredWidth + 'px') {
      this.native = desiredWidth;
      this.panel.style.width = this.native + 'px';
    }
    this.iasRow.style.display = simpleMode ? 'none' : '';
    this.flapsRow.style.display = simpleMode ? 'none' : '';
    this.simple.render(model, simpleMode && model.mode !== 'noflaps');
    const edges = model.edges;
    const cols = Math.max(n, 1);

    // One column per flap, lined up with the speed ticks.
    const colEdges = model.cellEdges && model.cellEdges.length === cols + 1 ? model.cellEdges : edges && edges.length === cols + 1 ? edges : equalEdges(cols);
    this.colEls.forEach((c, i) => {
      c.style.left = pct(colEdges[i]);
      c.style.width = pct(colEdges[i + 1] - colEdges[i]);
    });
    this.cellWraps.forEach((w, i) => {
      w.style.left = pct(colEdges[i]);
      w.style.width = pct(colEdges[i + 1] - colEdges[i]);
    });
    this.cellEls.forEach((c, i) => {
      const cell = model.cells[i];
      toggleClass(c, 'current', cell.state === 'current');
      toggleClass(c,'recommended',extra.highlightRecommended===true&&model.recommendedRow===i&&cell.state!=='current');
    });

    toggleClass(this.panel, 'fh-nobar', !model.barVisible);
    toggleClass(this.panel, 'fh-noshade', extra.barShading === false);
    this.tickLines.forEach((t, i) => {
      const pos = model.edges && model.ticks ? model.edges[i] : 0;
      t.style.left = pct(pos);
      toggleClass(t, 'hidden', !model.barVisible);
    });
    this.tickTexts.forEach((t, i) => {
      const pos = model.edges ? model.edges[i] : 0;
      t.style.left = pct(pos);
      setText(t, model.ticks ? model.ticks[i] : '');
      toggleClass(t, 'hidden', !model.barVisible);
      toggleClass(t, 'first', i === 0);
      toggleClass(t, 'last', model.ticks ? i === model.ticks.length - 1 : false);
    });

    const limit = model.vneLimit;
    const m = model.marker;
    const showLimit = limit && model.vneRibbonScale === 'fixed';
    this.vneMarker.style.display = showLimit ? 'block' : 'none';
    if (limit) {
      this.vneMarker.style.left = pct(limit.pos);
      this.vneMarker.title = limit.text;
      toggleClass(this.vneMarker, 'start', limit.pos === 0);
      toggleClass(this.vneMarker, 'end', limit.pos === 1);
    }
    // Color only the part that the existing IAS fill has reached.
    const overflow = model.barVisible && showLimit && model.vneOverflowEnd !== null ? model.vneOverflowEnd - limit.pos : 0;
    this.vneFill.style.display = overflow > 0 ? 'block' : 'none';
    if (limit && overflow > 0) {
      this.vneFill.style.left = pct(limit.pos);
      this.vneFill.style.width = pct(overflow);
    }
    // Fixed scale: TAS is drawn as an extension of the fill, from the IAS marker to where TAS falls on the ribbon.
    const tas = model.barVisible && model.vneRibbonScale === 'fixed' && extra.showTas === true ? model.tasMarker : null;
    const tasStart = m.pos !== null ? m.pos : 0;
    const showTas = tas !== null && m.pos !== null && tas.pos > tasStart;
    this.tasExt.style.display = showTas ? 'block' : 'none';
    if (tas && showTas) {
      this.tasExt.style.left = pct(tasStart);
      this.tasExt.style.width = pct(tas.pos - tasStart);
    }
    // This cue follows raw TAS even if the IAS line or fill is unavailable.
    toggleClass(this.panel, 'tas-exceeded', model.vneExceeded);
    toggleClass(this.panel, 'fh-vne-fixed', model.vneRibbonScale === 'fixed');
    setText(this.scaleNotice, simpleMode ? '' : model.scaleNotice ?? '');
    this.scaleNotice.style.display = !simpleMode && model.scaleNotice ? 'block' : 'none';
    setText(this.vneStatus, model.vneExceeded ? 'VNE exceeded (TAS)' : '');
    const visualLive = model.link === 'live' || model.frozen;
    toggleClass(this.panel, 'fh-frozen', model.frozen);
    toggleClass(this.track, 'grey', m.greyed || !visualLive);
    if (model.barVisible && m.pos !== null) {
      this.fill.style.width = pct(m.pos);
      this.fill.style.display = 'block';
      this.marker.style.display = 'block';
      this.marker.style.left = pct(m.pos);
    } else {
      this.fill.style.display = 'none';
      this.marker.style.display = 'none';
    }
    setText(this.barMsg, model.barVisible ? '' : model.incompleteMessage ?? '');
    toggleClass(this.barMsg, 'on', !model.barVisible && !!model.incompleteMessage);
    setText(this.readout, model.iasText);
    this.pauseIndicator.style.display = model.frozen ? 'block' : 'none';
    toggleClass(this.readout, 'dim', !visualLive);
    setText(this.aglReadout, model.aglText);
    toggleClass(this.aglReadout, 'dim', !visualLive);
    setText(this.windReadout, model.windText);
    const windBox = this.windReadout.parentNode as HTMLElement;
    toggleClass(windBox, 'dim', !visualLive);
    windBox.style.display = extra.showWind === false ? 'none' : '';
    toggleClass(this.aglTrack, 'grey', !visualLive);
    if (model.aglPos !== null) {
      this.aglFill.style.width = pct(model.aglPos);
      this.aglFill.style.display = 'block';
      this.aglMarker.style.display = 'block';
      this.aglMarker.style.left = pct(model.aglPos);
    } else {
      this.aglFill.style.display = 'none';
      this.aglMarker.style.display = 'none';
    }
    toggleClass(this.aglFill, 'inband', model.aglInBand);
    for (let i = 0; i < this.aglMarks.length; i++) {
      const pos = model.aglMarkPos[i];
      if (pos === null || pos === undefined) this.aglMarks[i].style.display = 'none';
      else {
        this.aglMarks[i].style.display = 'block';
        this.aglMarks[i].style.left = pct(pos);
      }
    }
    const visualAlert = model.frozen ? model.frozenAlert : model.alert;
    toggleClass(this.readout, 'low', visualAlert === 'LOW');
    toggleClass(this.readout, 'fast', visualAlert === 'FAST');

    if (model.badge) {
      setText(this.badge, model.badge.text);
      this.badge.className = 'fh-badge on ' + model.badge.kind;
    } else {
      setText(this.badge, '');
      this.badge.className = 'fh-badge';
    }
    toggleClass(this.cellsWrap, 'grey', model.mode === 'noflaps');
    if (this.opts.weightRow) this.opts.weightRow.style.display = extra.showBallast === false ? 'none' : '';
    this.aglRow.style.display = extra.showAgl === false ? 'none' : '';
    this.tickRow.style.display = !simpleMode && extra.showTransitions === true ? '' : 'none';
    this.rescale(extra.zoom);
  }

  /** Measure the real text widths at the current zoom. Keep trigger positions
   * anchored to their dividers, switching to two alternating lanes only if
   * the one-lane arrangement would intersect. */
  private layoutTriggerLabels(scale:number): void {
    if(this.tickRow.style.display==='none'||!this.tickTexts.length)return;
    const width=this.tickLabels.clientWidth;
    if(!width)return;
    const labels=this.tickTexts.filter(t=>!t.classList.contains('hidden'));
    if(!labels.length)return;
    let font=Math.min(32,Math.max(20,Math.ceil(11/Math.max(scale,.1))));
    const gap=Math.max(2,Math.ceil(3/Math.max(scale,.1)));
    const place=(lanes:number, size:number, omit=false)=>{
      let ends=[-Infinity,-Infinity], fit=true;
      labels.forEach((label,i)=>{
        label.style.fontSize=size+'px';label.style.visibility='visible';
        const lane=i%lanes, x=parseFloat(label.style.left)/100*width;
        const textWidth=label.offsetWidth;
        const start=label.classList.contains('last')?x-textWidth:x-textWidth/2;
        if(start<ends[lane]+gap){fit=false;if(omit){label.style.visibility='hidden';return;}}
        ends[lane]=Math.max(ends[lane],start+textWidth);
        label.style.top=(lane*Math.ceil(size*1.25))+'px';
      });
      return fit;
    };
    let lanes=place(1,font)?1:2;
    if(lanes===2){
      while(!place(2,font)&&font>10)font--;
      place(2,font,true);
    }
    this.tickLabels.style.height=Math.ceil(font*1.3*lanes)+'px';
    this.tickLabels.setAttribute('data-lanes',String(lanes));
    // Extremely dense profiles may not fit every number even at two lanes.
    // All exact labels remain available on their divider and to assistive tech.
    const hidden=labels.filter(t=>t.style.visibility==='hidden').map(t=>t.textContent??'');
    this.tickLabels.title=hidden.length?'Additional trigger values: '+hidden.join(', '):'';
    labels.forEach((t,i)=>{this.tickLines[i].title=t.textContent??'';});
  }

  private zoom = 1;

  rescale(zoom?: number): void {
    if (zoom !== undefined) this.zoom = zoom;
    this.simple.fit();
    // A proportional band can be narrower than the nominal long-label font.
    // Fit the full text, without changing the band or its physical mapping.
    this.cellEls.forEach((cell, i) => {
      const available = cell.clientWidth - 2;
      if (available <= 0 || this.cellFitWidths[i] === available) return;
      this.cellFitWidths[i] = available;
      const text = cell.firstElementChild as HTMLElement;
      text.style.fontSize = '';
      const natural = text.offsetWidth;
      if (natural > available) {
        const size = parseFloat(getComputedStyle(cell).fontSize);
        text.style.fontSize = Math.max(1, Math.floor(size * available / natural)) + 'px';
      }
    });
    const avail = this.fit.clientWidth || this.native;
    const s = (avail / this.native) * this.zoom;
    this.panel.style.transform = 'scale(' + s + ')';
    this.layoutTriggerLabels(s);
    this.fit.style.height = Math.ceil(this.panel.offsetHeight * s) + 'px';
  }
}

function equalEdges(cols: number): number[] {
  const out: number[] = [];
  for (let i = 0; i <= cols; i++) out.push(i / cols);
  return out;
}

function pct(x: number): string {
  return (Math.round(x * 10000) / 100).toFixed(2) + '%';
}

/** Three gusts with a curl at the end, drawn in the wind readout's colour. */
function windPuff(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'fh-windicon');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const lines = ['M9.8 4.4A2 2 0 1 1 11 8H2', 'M17.5 8a2.5 2.5 0 1 1 2 4H2', 'M12.8 19.6A2 2 0 1 0 14 16H2'];
  for (let i = 0; i < lines.length; i++) {
    const gust = document.createElementNS(ns, 'path');
    gust.setAttribute('fill', 'none');
    gust.setAttribute('stroke', 'currentColor');
    gust.setAttribute('stroke-width', '2');
    gust.setAttribute('stroke-linecap', 'round');
    gust.setAttribute('stroke-linejoin', 'round');
    gust.setAttribute('d', lines[i]);
    svg.appendChild(gust);
  }
  return svg;
}

export { clear, setText };
