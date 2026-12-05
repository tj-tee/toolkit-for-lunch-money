import { allFeatures, featureSettingsMap } from "../content/features/features";
import { FeatureSettings, FeatureOption } from "../types";

type FeatureMap = Record<string, FeatureSettings>;

/**
 * Stored settings merged with each feature's definition. Only the user's
 * choices come from storage (on/off, option values); names, descriptions and
 * which options exist come from the code, so a renamed feature or a removed
 * option doesn't linger in storage. A feature added since the last save gets
 * its defaults. Pure, so the caller can tell whether anything changed.
 */
export function mergeWithDefaults(stored: FeatureMap): FeatureMap {
  const merged: FeatureMap = {};
  for (const feature of allFeatures) {
    const saved = stored[feature.id];
    const { options, ...definition } = feature;
    merged[feature.id] = {
      ...definition,
      enabled: saved?.enabled ?? feature.default,
      ...(options
        ? {
            options: options.map((defaultOpt) => {
              const existing = saved?.options?.find((opt: FeatureOption) => opt.id === defaultOpt.id);
              return { ...defaultOpt, value: existing?.value ?? defaultOpt.default };
            }),
          }
        : {}),
    };
  }
  return merged;
}

/**
 * The feature settings. Writes back to `chrome.storage.sync` only when the
 * merge with defaults actually changed something. Sync storage has a
 * per-minute write quota, and this used to write on every call.
 */
export async function getFeatures(): Promise<FeatureMap> {
  const result = await chrome.storage.sync.get("featureSettings");
  const stored: FeatureMap = result.featureSettings || {};
  const merged = mergeWithDefaults(stored);
  if (JSON.stringify(merged) !== JSON.stringify(stored)) {
    await saveFeatures(merged);
  }
  return merged;
}

export async function saveFeatures(settings: FeatureMap): Promise<void> {
  await chrome.storage.sync.set({ featureSettings: settings });
}

/** Calls `listener` with fresh settings whenever they change in storage. */
export function onFeaturesChanged(listener: (features: FeatureMap) => void): () => void {
  const handler = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area === "sync" && changes.featureSettings) {
      listener(mergeWithDefaults(changes.featureSettings.newValue || {}));
    }
  };
  chrome.storage.onChanged.addListener(handler);
  return () => chrome.storage.onChanged.removeListener(handler);
}

export async function isFeatureEnabled(featureId: string): Promise<boolean> {
  const features = await getFeatures();
  return features[featureId]?.enabled ?? featureSettingsMap[featureId]?.default ?? false;
}

/** An option's current value from already-loaded settings. */
export function optionValue<T = unknown>(features: FeatureMap, featureId: string, optionId: string): T | undefined {
  const option = features[featureId]?.options?.find((opt) => opt.id === optionId);
  return (option?.value ?? option?.default) as T | undefined;
}
