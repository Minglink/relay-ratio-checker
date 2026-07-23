const DATE_SUFFIX = /-(?:20\d{2}-?\d{2}-?\d{2})$/;

export function normalizeModelId(modelId: string): string {
  let value = modelId.trim().toLowerCase();
  value = value.replace(/\[1m\]$/i, "");
  value = value.replace(/:.+$/, "");
  value = value.replace(/@/g, "-");
  value = value.replace(/[.]/g, "-");
  value = value.replace(/-+/g, "-").replace(/^-|-$/g, "");
  return value;
}

export function stripProviderPrefix(modelId: string): string {
  return modelId.replace(/^.*\//, "");
}

export function stripDateSuffix(modelId: string): string {
  return modelId.replace(DATE_SUFFIX, "");
}

export function modelLookupCandidates(modelId: string): string[] {
  const original = modelId.trim().toLowerCase();
  const normalized = normalizeModelId(modelId);
  const withoutProvider = stripProviderPrefix(original);
  const dateFree = stripDateSuffix(withoutProvider);
  return [...new Set([original, withoutProvider, dateFree, normalized, normalizeModelId(dateFree)])];
}
