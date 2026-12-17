import assert from "node:assert/strict";
import test from "node:test";
import { hasKnownMediaAssetReferences, shouldDeleteStoredMedia } from "../src/services/media-deletion-safety.js";

test("stored media is eligible for deletion only when it is unlinked, unreferenced, and unshared", () => {
  const noReferences = {
    postTarget: false,
    videoJob: false,
    brandLogo: false,
    generatedVisual: false,
    design: false,
    designVersion: false,
  };
  assert.equal(hasKnownMediaAssetReferences(noReferences), false);
  assert.equal(shouldDeleteStoredMedia({
    mediaObjectId: null,
    hasKnownReferences: false,
    sharedStorageKey: false,
  }), true);
  assert.equal(shouldDeleteStoredMedia({
    mediaObjectId: "object-a",
    hasKnownReferences: false,
    sharedStorageKey: false,
  }), false);
  assert.equal(shouldDeleteStoredMedia({
    mediaObjectId: null,
    hasKnownReferences: false,
    sharedStorageKey: true,
  }), false);
});

test("every tracked application reference blocks media deletion", () => {
  const referenceKinds = [
    "postTarget",
    "videoJob",
    "brandLogo",
    "generatedVisual",
    "design",
    "designVersion",
  ] as const;
  for (const referenceKind of referenceKinds) {
    assert.equal(hasKnownMediaAssetReferences({
      postTarget: false,
      videoJob: false,
      brandLogo: false,
      generatedVisual: false,
      design: false,
      designVersion: false,
      [referenceKind]: true,
    }), true, `${referenceKind} should block deletion`);
  }
});
