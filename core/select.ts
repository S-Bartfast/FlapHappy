import type { ProfileMeta, Settings } from './types';
import { profileMatchesTitle } from './profile';

/** The Demo's made-up glider. It is not a real aircraft, so it never leaves the Demo without a profile. */
export const DEMO_AIRCRAFT_TITLE = 'Simulated glider';

/**
 * Auto-select: the pilot's remembered choice for this aircraft title, then a profile whose
 * `match.title_contains` matches it. When the simulator reports a title and neither finds a profile,
 * there is none: showing the last-used profile would put another aircraft's speeds on this one.
 * The last-used profile is only the fallback when no title is known (or for the Demo's glider).
 */
export function selectProfileId(metas: ProfileMeta[], settings: Settings, title: string | null): string | null {
  const usable = metas.filter((m) => !m.error);
  const has = (id: string | null | undefined): id is string => !!id && usable.some((m) => m.id === id);
  if (title === DEMO_AIRCRAFT_TITLE) title = null;
  if (title) {
    // A remembered choice whose profile has gone is ignored, as if it had never been made.
    if (has(settings.active_by_title[title])) return settings.active_by_title[title];
    const hit = usable.find((m) => !m.incomplete && profileMatchesTitle(m.match, title)) ?? usable.find((m) => profileMatchesTitle(m.match, title));
    return hit ? hit.id : null;
  }
  if (has(settings.last_profile_id)) return settings.last_profile_id;
  return usable.length ? usable[0].id : null;
}
