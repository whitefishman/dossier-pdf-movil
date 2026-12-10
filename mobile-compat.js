// Pure helpers: keep browser/device policy testable without a DOM.
export function isAppleMobileDevice(device = {}) {
  const userAgent = device.userAgent || "";
  const platform = device.platform || "";
  return /iPhone|iPad|iPod/i.test(userAgent) ||
    (platform === "MacIntel" && Number(device.maxTouchPoints) > 1);
}

export function shouldPreloadAdjacentPages(isAppleMobile, fileBytes) {
  return !isAppleMobile && Number(fileBytes) < 25 * 1024 * 1024;
}

export function limitedDevicePixelRatio(deviceRatio, width, height, isAppleMobile) {
  const maxRatio = isAppleMobile ? 1.5 : 2;
  const maxPixels = isAppleMobile ? 1_500_000 : 3_000_000;
  const availableRatio = Math.sqrt(maxPixels / Math.max(1, width * height));
  return Math.max(0.5, Math.min(Number(deviceRatio) || 1, maxRatio, availableRatio));
}

export function canShareJpegs(deviceNavigator, FileConstructor) {
  if (typeof deviceNavigator?.share !== "function" ||
      typeof deviceNavigator?.canShare !== "function" ||
      typeof FileConstructor !== "function") return false;
  try {
    const sample = new FileConstructor(["x"], "proba.jpg", { type: "image/jpeg" });
    return deviceNavigator.canShare({ files: [sample] });
  } catch {
    return false;
  }
}
