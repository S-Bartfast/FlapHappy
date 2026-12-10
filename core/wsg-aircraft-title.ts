/**
 * Verified simulator TITLE aliases for the WSG canonical variants. SimConnect
 * TITLE is a livery title, not WSG's glider key (or the IGC type). Keep these
 * exact and variant-specific: the JS3 B21-CalVR and Madolo, and AS33 15/18m
 * variants must never be conflated merely because a title contains "JS3".
 * This local lookup also works offline and for previously downloaded profiles
 * whose title_contains arrays are empty. A pilot's per-title choice wins.
 */
const variantTitles: Record<string, readonly string[]> = {
  'js3-18-bc': [
    'Jonker JS3 (18m) WHITE', 'Jonker JS3 (18m) SSC', 'Jonker JS3 (18m) MARTINI',
    'Jonker JS3 (18m) SHARK', 'Jonker JS3 (18m) WSG', 'Jonker JS3 (18m) DIAMONDS',
  ],
  'as33-15-gf': ['AS 33 Me (15m)'],
  'as33-18-gf': ['AS 33 Me (18m)'],
  'as33-18-md': [
    'AS-33me', 'AS-33me B21', ...Array.from({ length: 16 }, (_, i) => 'AS-33me ' + (i + 2)),
    'AS-33me BGLS', 'AS-33me XCKEN', 'AS-33me Clayton', 'AS-33me G-CHRS',
  ],
  'dg808s-18-tc': [
    'DG808S', ...['AUSTRIAN','AMERICAN','AUSTRALIA','BLACK','WHITE','BRITAIN','NEW ZEALAND',
      'RUSSIA','SOUTH AFRICA','GEORG','B21','D-KLDG','I-XPLR','Red Bull','Shark','X-Alps'].map(v => 'DG808S ' + v),
  ],
  'szd562-15-61t': ['Diana 2: Default','Diana2'],
  'l13-tc': [
    ...['Plzen-Letkov Aeroklub','Uralsk Aeroklub','US Airforce','Stock','Aeroklub Velika Gorica',
      'Planeadores de Vitacura Airclub','Blanik Blanix Team','Bobruisk Aeroklub','Aeroklub Frolovo',
      'First Prototype','Slovacky Aeroklub','Gliding Group Bienne','Benesov Airfield',
      'Queensland Airfield','Magdeburg Airfield','Tocna Airfield','Spanish Air Force',
      'Italian Air Force','Lithuanian Air Force','Uruguay Air Force'].map(v => 'LET L-13 Blanik ' + v),
  ],
  // The model keys are canonical WSG identities; additional livery TITLES
  // for these variants require confirmation from their aircraft.cfg.
  'js3-15-bc': [], 'js3-15-md': [], 'js3-18-md': [],
  's12g-gf': ['S12-G: Passengers'],
};

const normal = (title: string): string => title.trim().toLowerCase();
const byTitle = new Map<string,string>();
for (const id of Object.keys(variantTitles)) {
  for (const alias of [id, ...variantTitles[id]]) {
    const key = normal(alias);
    if (byTitle.has(key) && byTitle.get(key) !== id) throw Error('Ambiguous WSG aircraft TITLE alias');
    byTitle.set(key, id);
  }
}

export function wsgProfileForAircraftTitle(title: string): string | undefined {
  const key = normal(title);
  const exact = byTitle.get(key);
  if (exact) return exact;
  // The official S12-G has one supported canonical variant. Its live TITLE
  // uses an exact model namespace followed by the livery/payload suffix.
  if (/^s12-g:\s*\S.+$/.test(key)) return 's12g-gf';
  return undefined;
}
