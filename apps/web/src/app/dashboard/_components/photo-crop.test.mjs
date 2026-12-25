import assert from "node:assert/strict";
import test from "node:test";

import { boundedSize, CENTERED_CROP, cropSquare, dragCrop, MAX_SOURCE_BYTES, photoFileError } from "./photo-crop.ts";

const portrait = { width: 1200, height: 1600 };

test("a normal phone picture is accepted and unusable files get a French reason", () => {
  assert.equal(photoFileError({ type: "image/jpeg", size: 5 * 1_048_576 }), null);
  assert.match(photoFileError({ type: "image/heic", size: 10 }), /JPEG, PNG ou WebP/);
  assert.match(photoFileError({ type: "image/png", size: 0 }), /vide/);
  assert.match(photoFileError({ type: "image/png", size: MAX_SOURCE_BYTES + 1 }), /25 Mo/);
});

test("the working picture is bounded without enlarging or distorting it", () => {
  assert.deepEqual(boundedSize({ width: 3000, height: 4000 }), { width: 1600, height: 2133 });
  assert.deepEqual(boundedSize({ width: 300, height: 200 }), { width: 300, height: 200 });
  assert.deepEqual(boundedSize({ width: 20_000, height: 1000 }), { width: 3200, height: 160 });
});

test("the crop stays a square inside the picture", () => {
  assert.deepEqual(cropSquare(portrait, CENTERED_CROP), { left: 0, top: 200, side: 1200 });
  assert.deepEqual(cropSquare(portrait, { zoom: 2, x: 1, y: 1 }), { left: 600, top: 1000, side: 600 });
  assert.deepEqual(cropSquare(portrait, { zoom: 0, x: -5, y: 9 }), { left: 0, top: 400, side: 1200 });
});

test("dragging follows the pointer and stops at the picture edge", () => {
  assert.deepEqual(dragCrop(portrait, CENTERED_CROP, { x: 40, y: 20 }, 240), { zoom: 1, x: 0.5, y: 0.25 });
  assert.equal(dragCrop(portrait, CENTERED_CROP, { x: 0, y: -900 }, 240).y, 1);
});
