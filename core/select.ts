import type { ProfileMeta, Settings } from './types';
import { profileMatchesTitle } from './profile';

/** Auto-select: manual choice remembered per aircraft title, then `match.title_contains`, then last used. */
export function selectProfileId(metas: ProfileMeta[], settings: Settings, title: string | null, keepMissingSelection = false): string | null {
  const usable = metas.filter((m) => !m.error);
  const has = (id: string | null | undefined): id is string => !!id && usable.some((m) => m.id === id);
  if (title && has(settings.active_by_title[title])) return settings.active_by_title[title];
  if (keepMissingSelection && title && settings.active_by_title[title]) return null;
  if (title) {
    const hit = usable.find((m) => !m.incomplete && profileMatchesTitle(m.match, title)) ?? usable.find((m) => profileMatchesTitle(m.match, title));
    if (hit) return hit.id;
  }
  if (has(settings.last_profile_id)) return settings.last_profile_id;
  // A fetched-only default can be missing on an offline restart. Preserve
  // the remembered choice until it is available or explicitly changed.
  if (keepMissingSelection && settings.last_profile_id) return null;
  return usable.length ? usable[0].id : null;
}
