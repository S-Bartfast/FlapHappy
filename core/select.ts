import type { ProfileMeta, Settings } from './types';
import { profileMatchesTitle } from './profile';
import { wsgProfileForAircraftTitle } from './wsg-aircraft-title';

/** Auto-select: manual per-title choice, explicit profile match, verified WSG title, then last used. */
export function selectProfileId(metas: ProfileMeta[], settings: Settings, title: string | null): string | null {
  const usable = metas.filter((m) => !m.error);
  const has = (id: string | null | undefined): id is string => !!id && usable.some((m) => m.id === id);
  if (title && has(settings.active_by_title[title])) return settings.active_by_title[title];
  if (title) {
    const hit = usable.find((m) => !m.incomplete && profileMatchesTitle(m.match, title)) ?? usable.find((m) => profileMatchesTitle(m.match, title));
    if (hit) return hit.id;
    const wsg = wsgProfileForAircraftTitle(title);
    if (wsg) return has(wsg) ? wsg : null; // Never display an unrelated profile for a known aircraft.
  }
  if (has(settings.last_profile_id)) return settings.last_profile_id;
  return usable.length ? usable[0].id : null;
}
