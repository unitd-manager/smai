export type MediaAssetReferenceState = {
  postTarget: boolean;
  videoJob: boolean;
  brandLogo: boolean;
  generatedVisual: boolean;
  design: boolean;
  designVersion: boolean;
};

export function hasKnownMediaAssetReferences(references: MediaAssetReferenceState): boolean {
  return Object.values(references).some(Boolean);
}

export function shouldDeleteStoredMedia(input: {
  mediaObjectId: string | null;
  hasKnownReferences: boolean;
  sharedStorageKey: boolean;
}): boolean {
  return input.mediaObjectId === null && !input.hasKnownReferences && !input.sharedStorageKey;
}
