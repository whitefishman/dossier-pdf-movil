import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  isAppleMobileDevice, shouldPreloadAdjacentPages,
  limitedDevicePixelRatio, canShareJpegs,
} from "./mobile-compat.js";

test("iPhone, iPad and touch-enabled iPadOS desktop UAs are detected", () => {
  assert.equal(isAppleMobileDevice({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 27_2_1 like Mac OS X)" }), true);
  assert.equal(isAppleMobileDevice({ userAgent: "Mozilla/5.0 (iPad; CPU OS 27_2_1 like Mac OS X)" }), true);
  assert.equal(isAppleMobileDevice({ platform: "MacIntel", maxTouchPoints: 5 }), true);
  assert.equal(isAppleMobileDevice({ platform: "MacIntel", maxTouchPoints: 0 }), false);
  assert.equal(isAppleMobileDevice({ userAgent: "Mozilla/5.0 (Linux; Android 15)" }), false);
});

test("mobile Apple devices and large PDFs do not preload adjacent pages", () => {
  assert.equal(shouldPreloadAdjacentPages(true, 1_000), false);
  assert.equal(shouldPreloadAdjacentPages(false, 80_000_000), false);
  assert.equal(shouldPreloadAdjacentPages(false, 3_000_000), true);
});

test("viewer canvas DPR is bounded without dropping below 0.5", () => {
  assert.equal(limitedDevicePixelRatio(3, 400, 800, true), 1.5);
  assert.equal(limitedDevicePixelRatio(3, 400, 800, false), 2);
  assert.ok(limitedDevicePixelRatio(3, 4_000, 4_000, true) < 1);
  assert.equal(limitedDevicePixelRatio(1, 100, 100, true), 1);
});

test("file sharing requires a valid feature-detected file", () => {
  class FakeFile { constructor(content, name, options) { this.name = name; this.type = options.type; } }
  assert.equal(canShareJpegs({}, FakeFile), false);
  const supported = { share() {}, canShare({ files }) { return files.length === 1 && files[0].type === "image/jpeg"; } };
  assert.equal(canShareJpegs(supported, FakeFile), true);
  assert.equal(canShareJpegs({ share() {}, canShare() { return false; } }, FakeFile), false);
  assert.equal(canShareJpegs({ share() {}, canShare() { throw new Error("blocked"); } }, FakeFile), false);
});

test("zoom reset is always reachable outside the transformed PDF page", () => {
  const app = readFileSync(new URL("./app.js", import.meta.url), "utf8");
  const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
  assert.match(html, /id="reset-zoom"[^>]+hidden/);
  assert.match(app, /resetZoomButton: document\.querySelector\("#reset-zoom"\)/);
  assert.match(app, /resetZoomButton\.hidden = !zoomed/);
  assert.match(app, /resetZoomButton\?\.addEventListener\("click", resetZoom\)/);
  assert.match(app, /addEventListener\("gesturestart", \(event\) => event\.preventDefault\(\), \{ passive: false \}\)/);
  assert.match(css, /\.reset-zoom\s*\{[^}]*position:\s*absolute;[^}]*z-index:/);
});
