import { createPrepareSend } from "./prepare-send.js?v=21";
import { bindDownloadSelected } from "./download-selected.js?v=19";
import { isAppleMobileDevice, shouldPreloadAdjacentPages, limitedDevicePixelRatio, canShareJpegs } from "./mobile-compat.js?v=23";

const PDFJS_VERSION = "4.10.38";
const PDFJS_BASE_URL = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}/build`;
const SESSION_STORAGE_KEY = "dossier-pdf-last-session";
// Intermediate resolution: legible in the two-column review without paying the
// memory and rendering cost of the full-resolution download image.
const THUMBNAIL_MAX_WIDTH = 900;
const THUMBNAIL_MAX_HEIGHT = 1260;
const IS_IOS = isAppleMobileDevice(navigator);
const IOS_SHARE_LIMIT = 20;
const IOS_SHARE_MAX_BYTES = 40 * 1024 * 1024;

let pdfjsLib = null;
let pdfJsLoadPromise = null;

const elements = {
  fileInput: document.querySelector("#pdf-file"),
  welcome: document.querySelector("#welcome"),
  reader: document.querySelector("#reader"),
  close: document.querySelector("#close-file"),
  name: document.querySelector("#document-name"),
  stage: document.querySelector("#page-stage"),
  resetZoomButton: document.querySelector("#reset-zoom"),
  wrap: document.querySelector("#page-wrap"),
  canvas: document.querySelector("#pdf-canvas"),
  loading: document.querySelector("#loading"),
  error: document.querySelector("#error-message"),
  errorDetail: document.querySelector("#error-detail"),
  selectAndContinue: document.querySelector("#select-and-continue"),
  selectionActionLabel: document.querySelector("#selection-action-label"),
  selectFeatured: document.querySelector("#select-featured"),
  selectFeaturedLabel: document.querySelector("#select-featured-label"),
  selectionPositionStatus: document.querySelector("#selection-position-status"),
  continue: document.querySelector("#continue"),
  current: document.querySelector("#current-page"),
  total: document.querySelector("#total-pages"),
  selectedCount: document.querySelector("#selected-count"),
  downloadSelected: document.querySelector("#download-selected"),
  exportProgress: document.querySelector("#export-progress"),
  exportProgressBar: document.querySelector("#export-progress-bar"),
  exportProgressText: document.querySelector("#export-progress-text"),
  prepareSend: document.querySelector("#send-review"),
  prepareGrid: document.querySelector("#send-review-list"),
  prepareProgress: document.querySelector("#send-review-progress"),
  prepareProgressBar: document.querySelector("#send-review-progress-bar"),
  prepareProgressText: document.querySelector("#send-review-progress-text"),
  backToReader: document.querySelector("#back-to-reader"),
  confirmDownload: document.querySelector("#confirm-download"),
  shareImages: document.querySelector("#share-images"),
  diagnosticRender: document.querySelector("#diagnostic-render"),
  sessionRestore: document.querySelector("#session-restore"),
  restoreSession: document.querySelector("#restore-session"),
  discardSession: document.querySelector("#discard-session"),
  diagnosticName: document.querySelector("#diagnostic-name"),
  diagnosticSize: document.querySelector("#diagnostic-size"),
  diagnosticType: document.querySelector("#diagnostic-type"),
  diagnosticChange: document.querySelector("#diagnostic-change"),
  diagnosticPdfJs: document.querySelector("#diagnostic-pdfjs"),
  diagnosticDocument: document.querySelector("#diagnostic-document"),
  diagnosticPages: document.querySelector("#diagnostic-pages"),
  diagnosticError: document.querySelector("#diagnostic-error"),
  diagnosticPreviewsRequested: document.querySelector("#diagnostic-previews-requested"),
  diagnosticPreviewsCompleted: document.querySelector("#diagnostic-previews-completed"),
  diagnosticPreviewsFailed: document.querySelector("#diagnostic-previews-failed"),
  diagnosticPreviewError: document.querySelector("#diagnostic-preview-error"),
  diagnostics: document.querySelector("#diagnostics"),
  diagnosticsToggle: document.querySelector("#diagnostics-toggle"),
  clearCache: document.querySelector("#clear-cache"),
};

let documentTask = null;
let pdfDocument = null;
let currentPage = 1;
let renderTask = null;
let renderSequence = 0;
let preloadTask = null;
let renderedPageNumber = null;
const adjacentPageCache = new Map();
let touchStartX = 0;
let touchStartY = 0;
let zoomScale = 1;
let panX = 0;
let panY = 0;
let touchMode = null;
let touchStartPanX = 0;
let touchStartPanY = 0;
let pinchStartDistance = 0;
let pinchStartScale = 1;
let pinchAnchorX = 0;
let pinchAnchorY = 0;
let suppressTap = false;
let lastTapTime = 0;
let lastTapX = 0;
let lastTapY = 0;
let selectedPages = new Set();
let featuredPages = [];
let fileLoadSequence = 0;
let documentBaseName = "documento";
let isExporting = false;
let currentFileIdentity = null;
let pendingSession = null;
let prepareSendController = null;
let activePdfSize = 0;
let shareBatch = null;

async function loadPdfJs() {
  if (pdfjsLib) {
    setOptionalText(elements.diagnosticPdfJs, "Cargado correctamente");
    return pdfjsLib;
  }

  if (!pdfJsLoadPromise) {
    setOptionalText(elements.diagnosticPdfJs, "Cargando módulo…");
    pdfJsLoadPromise = import(`${PDFJS_BASE_URL}/pdf.min.mjs`)
      .then((library) => {
        library.GlobalWorkerOptions.workerSrc = `${PDFJS_BASE_URL}/pdf.worker.min.mjs`;
        pdfjsLib = library;
        setOptionalText(elements.diagnosticPdfJs, "Cargado correctamente");
        return library;
      })
      .catch((error) => {
        pdfJsLoadPromise = null;
        setOptionalText(elements.diagnosticPdfJs, "Erro ao cargar");
        reportDiagnosticError(error);
        throw error;
      });
  }

  return pdfJsLoadPromise;
}

async function openPdf(file) {
  if (!file) return;

  const loadSequence = ++fileLoadSequence;

  setOptionalText(elements.diagnosticName, file.name || "(sen nome)");
  setOptionalText(elements.diagnosticSize, `${file.size.toLocaleString("gl-ES")} bytes`);
  setOptionalText(elements.diagnosticType, file.type || "Non informado");
  setOptionalText(elements.diagnosticDocument, "Non iniciado");
  setOptionalText(elements.diagnosticPages, "—");
  setOptionalText(elements.diagnosticError, "Sen erros");

  showReader(file.name);
  setLoading(true);
  clearError();
  pendingSession = null;
  if (elements.sessionRestore) elements.sessionRestore.hidden = true;

  try {
    validatePdfFile(file);
    await closeDocument();
    activePdfSize = file.size;
    const [library, buffer] = await Promise.all([loadPdfJs(), file.arrayBuffer()]);
    if (loadSequence !== fileLoadSequence) return;

    const bytes = new Uint8Array(buffer);
    setOptionalText(elements.diagnosticDocument, "Iniciado");
    documentTask = library.getDocument({ data: bytes });
    pdfDocument = await documentTask.promise;
    if (loadSequence !== fileLoadSequence) return;

    if (pdfDocument.numPages < 1) throw new Error("EMPTY_PDF");
    setOptionalText(elements.diagnosticDocument, "Completado");
    setOptionalText(elements.diagnosticPages, String(pdfDocument.numPages));
    currentPage = 1;
    selectedPages = new Set();
    featuredPages = [];
    currentFileIdentity = getFileIdentity(file, bytes);
    documentBaseName = getSafeFileName(file.name);
    if (elements.exportProgress) elements.exportProgress.hidden = true;
    updateSelectionCount();
    elements.total.textContent = pdfDocument.numPages;
    const savedSession = readSavedSession();
    const canOfferRestore = elements.sessionRestore && elements.restoreSession && elements.discardSession;
    if (savedSession?.fileIdentity === currentFileIdentity && canOfferRestore) {
      pendingSession = savedSession;
    } else {
      discardSavedSession();
      pendingSession = null;
    }
    await renderPage();
    if (pendingSession && elements.sessionRestore) elements.sessionRestore.hidden = false;
  } catch (error) {
    console.error(error);
    reportDiagnosticError(error);
    if (loadSequence === fileLoadSequence) showError(getReadableError(error));
  } finally {
    if (loadSequence === fileLoadSequence) setLoading(false);
  }
}

function reportDiagnosticError(error) {
  const name = error?.name || "Error";
  const message = error?.message || String(error);
  setOptionalText(elements.diagnosticError, error?.stack || `${name}: ${message}`);
}

function setOptionalText(element, text) {
  if (element) element.textContent = text;
}

function resetShareBatch() {
  shareBatch = null;
  if (elements.shareImages) elements.shareImages.textContent = "Preparar para compartir";
}

function getSafeFileName(fileName) {
  const withoutExtension = fileName.replace(/\.pdf$/i, "");
  return withoutExtension.replace(/[\\/:*?"<>|]+/g, "-").trim() || "documento";
}

function getFileIdentity(file, bytes) {
  let fingerprint = 2166136261;
  const step = Math.max(1, Math.floor(bytes.length / 4096));
  for (let index = 0; index < bytes.length; index += step) {
    fingerprint = Math.imul(fingerprint ^ bytes[index], 16777619);
  }
  return JSON.stringify([file.name, file.size, file.lastModified, file.type, fingerprint >>> 0]);
}

function readSavedSession() {
  try {
    const session = JSON.parse(localStorage.getItem(SESSION_STORAGE_KEY));
    if (!session || typeof session.fileIdentity !== "string" || !Number.isInteger(session.currentPage) || !Array.isArray(session.selectedPages)) {
      return null;
    }
    return session;
  } catch {
    return null;
  }
}

function saveCurrentSession() {
  if (!pdfDocument || !currentFileIdentity || pendingSession) return;
  try {
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify({
      fileIdentity: currentFileIdentity,
      currentPage,
      selectedPages: [...selectedPages],
      featuredPages: [...featuredPages],
    }));
  } catch {
    // Reading the PDF must continue even when storage is unavailable.
  }
}

function discardSavedSession() {
  try {
    localStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // Reading the PDF must continue even when storage is unavailable.
  }
}

async function restoreSavedSession() {
  if (!pdfDocument || !pendingSession) return;
  resetZoom();
  currentPage = Math.min(Math.max(pendingSession.currentPage, 1), pdfDocument.numPages);
  const restoredPages = pendingSession.selectedPages.filter((page) => Number.isInteger(page) && page >= 1 && page <= pdfDocument.numPages);
  const restoredPageSet = new Set(restoredPages);
  featuredPages = (Array.isArray(pendingSession.featuredPages) ? pendingSession.featuredPages : [])
    .filter((page, index, pages) => restoredPageSet.has(page) && pages.indexOf(page) === index);
  selectedPages = new Set([...featuredPages, ...restoredPages.filter((page) => !featuredPages.includes(page))]);
  pendingSession = null;
  if (elements.sessionRestore) elements.sessionRestore.hidden = true;
  updateSelectionCount();
  await renderPage();
}

async function startFreshSession() {
  if (!pdfDocument) return;
  resetZoom();
  pendingSession = null;
  discardSavedSession();
  currentPage = 1;
  selectedPages = new Set();
  featuredPages = [];
  if (elements.sessionRestore) elements.sessionRestore.hidden = true;
  updateSelectionCount();
  await renderPage();
}

function validatePdfFile(file) {
  const hasPdfName = file.name.toLowerCase().endsWith(".pdf");
  const hasPdfType = file.type === "application/pdf";

  if (!hasPdfName && !hasPdfType) throw new Error("NOT_PDF");
  if (file.size === 0) throw new Error("EMPTY_FILE");
}

function getReadableError(error) {
  if (error?.message === "NOT_PDF") return "O arquivo seleccionado non parece ser un PDF.";
  if (error?.message === "EMPTY_FILE" || error?.message === "EMPTY_PDF") return "O arquivo está baleiro e non contén páxinas.";
  if (error?.name === "PasswordException") return "Este PDF está protexido con contrasinal e aínda non se pode abrir.";
  if (error?.name === "InvalidPDFException") return "O arquivo está danado ou non contén un PDF válido.";
  if (error instanceof TypeError && !pdfjsLib) return "Non se puido cargar PDF.js. Comproba a conexión e téntao de novo.";
  return "Comproba que o arquivo sexa un PDF válido e téntao de novo.";
}

function showReader(fileName) {
  elements.name.textContent = fileName.replace(/\.pdf$/i, "") || "Documento";
  elements.welcome.hidden = true;
  elements.reader.hidden = false;
}

function isZoomed() {
  return zoomScale > 1.001;
}

function getTouchDistance(firstTouch, secondTouch) {
  return Math.hypot(secondTouch.clientX - firstTouch.clientX, secondTouch.clientY - firstTouch.clientY);
}

function getTouchMidpoint(firstTouch, secondTouch) {
  return {
    x: (firstTouch.clientX + secondTouch.clientX) / 2,
    y: (firstTouch.clientY + secondTouch.clientY) / 2,
  };
}

function clampPan() {
  if (!isZoomed()) {
    panX = 0;
    panY = 0;
    return;
  }
  const maxPanX = Math.max(0, (elements.wrap.offsetWidth * zoomScale - elements.stage.clientWidth) / 2);
  const maxPanY = Math.max(0, (elements.wrap.offsetHeight * zoomScale - elements.stage.clientHeight) / 2);
  panX = Math.min(Math.max(panX, -maxPanX), maxPanX);
  panY = Math.min(Math.max(panY, -maxPanY), maxPanY);
}

function applyZoomTransform() {
  clampPan();
  const zoomed = isZoomed();
  elements.wrap.classList.toggle("is-zoomed", zoomed);
  elements.wrap.style.transform = zoomed ? `translate3d(${panX}px, ${panY}px, 0) scale(${zoomScale})` : "";
  // Outside the transformed page: this control stays reachable after a pinch.
  if (elements.resetZoomButton) elements.resetZoomButton.hidden = !zoomed;
}

function resetZoom() {
  zoomScale = 1;
  panX = 0;
  panY = 0;
  touchMode = null;
  suppressTap = false;
  lastTapTime = 0;
  applyZoomTransform();
}

function beginPinch(firstTouch, secondTouch) {
  const midpoint = getTouchMidpoint(firstTouch, secondTouch);
  const stageRect = elements.stage.getBoundingClientRect();
  const focalX = midpoint.x - (stageRect.left + stageRect.width / 2);
  const focalY = midpoint.y - (stageRect.top + stageRect.height / 2);
  touchMode = "pinch";
  suppressTap = true;
  pinchStartDistance = getTouchDistance(firstTouch, secondTouch) || 1;
  pinchStartScale = zoomScale;
  pinchAnchorX = (focalX - panX) / zoomScale;
  pinchAnchorY = (focalY - panY) / zoomScale;
}

function zoomAroundPoint(nextScale, clientX, clientY) {
  const stageRect = elements.stage.getBoundingClientRect();
  const focalX = clientX - (stageRect.left + stageRect.width / 2);
  const focalY = clientY - (stageRect.top + stageRect.height / 2);
  const contentX = (focalX - panX) / zoomScale;
  const contentY = (focalY - panY) / zoomScale;
  zoomScale = Math.min(4, Math.max(1, nextScale));
  panX = focalX - contentX * zoomScale;
  panY = focalY - contentY * zoomScale;
  applyZoomTransform();
}

function handleTap(clientX, clientY) {
  const now = Date.now();
  const isDoubleTap = now - lastTapTime < 300 && Math.hypot(clientX - lastTapX, clientY - lastTapY) < 32;
  if (isDoubleTap) {
    zoomAroundPoint(isZoomed() ? 1 : 2, clientX, clientY);
    lastTapTime = 0;
    return;
  }
  lastTapTime = now;
  lastTapX = clientX;
  lastTapY = clientY;
}

function getPageViewport(page) {
  const baseViewport = page.getViewport({ scale: 1 });
  const stageStyles = getComputedStyle(elements.stage);
  const availableWidth = elements.stage.clientWidth - parseFloat(stageStyles.paddingLeft) - parseFloat(stageStyles.paddingRight);
  const availableHeight = elements.stage.clientHeight - parseFloat(stageStyles.paddingTop) - parseFloat(stageStyles.paddingBottom);
  const displayScale = Math.min(availableWidth / baseViewport.width, availableHeight / baseViewport.height);
  const pixelRatio = limitedDevicePixelRatio(
    window.devicePixelRatio || 1,
    baseViewport.width * displayScale,
    baseViewport.height * displayScale,
    IS_IOS,
  );
  return {
    pixelRatio,
    viewport: page.getViewport({ scale: displayScale * pixelRatio }),
  };
}

function releaseCachedPage(cachedPage) {
  cachedPage.canvas.width = 1;
  cachedPage.canvas.height = 1;
}

function clearAdjacentPageCache() {
  for (const cachedPage of adjacentPageCache.values()) releaseCachedPage(cachedPage);
  adjacentPageCache.clear();
}

function pruneAdjacentPageCache() {
  for (const [pageNumber, cachedPage] of adjacentPageCache) {
    if (Math.abs(pageNumber - currentPage) > 1) {
      releaseCachedPage(cachedPage);
      adjacentPageCache.delete(pageNumber);
    }
  }
}

function cacheVisiblePage() {
  if (!shouldPreloadAdjacentPages(IS_IOS, activePdfSize)) return;
  if (renderedPageNumber !== currentPage || !elements.canvas.width || adjacentPageCache.has(currentPage)) return;
  const canvas = document.createElement("canvas");
  canvas.width = elements.canvas.width;
  canvas.height = elements.canvas.height;
  canvas.getContext("2d").drawImage(elements.canvas, 0, 0);
  adjacentPageCache.set(currentPage, {
    canvas,
    cssWidth: elements.canvas.style.width,
    cssHeight: elements.canvas.style.height,
  });
}

function showCachedPage(cachedPage) {
  elements.canvas.width = cachedPage.canvas.width;
  elements.canvas.height = cachedPage.canvas.height;
  elements.canvas.style.width = cachedPage.cssWidth;
  elements.canvas.style.height = cachedPage.cssHeight;
  elements.canvas.getContext("2d").drawImage(cachedPage.canvas, 0, 0);
  releaseCachedPage(cachedPage);
}

async function preloadAdjacentPages(sequence) {
  if (!shouldPreloadAdjacentPages(IS_IOS, activePdfSize)) return;
  for (const pageNumber of [currentPage - 1, currentPage + 1]) {
    if (sequence !== renderSequence || !pdfDocument || pageNumber < 1 || pageNumber > pdfDocument.numPages || adjacentPageCache.has(pageNumber)) continue;

    let page = null;
    let task = null;
    const canvas = document.createElement("canvas");
    try {
      page = await pdfDocument.getPage(pageNumber);
      if (sequence !== renderSequence) return;
      const { pixelRatio, viewport } = getPageViewport(page);
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      task = page.render({ canvasContext: canvas.getContext("2d"), viewport });
      preloadTask = task;
      await task.promise;
      if (preloadTask === task) preloadTask = null;
      if (sequence !== renderSequence) return;
      adjacentPageCache.set(pageNumber, {
        canvas,
        cssWidth: `${Math.floor(viewport.width / pixelRatio)}px`,
        cssHeight: `${Math.floor(viewport.height / pixelRatio)}px`,
      });
      pruneAdjacentPageCache();
    } catch (error) {
      if (error?.name !== "RenderingCancelledException") console.warn("Non se puido precargar unha páxina adxacente.", error);
    } finally {
      if (preloadTask === task) preloadTask = null;
      page?.cleanup();
      if (!adjacentPageCache.has(pageNumber)) releaseCachedPage({ canvas });
    }
  }
}

async function renderPage(direction = 0) {
  if (!pdfDocument) return;
  const sequence = ++renderSequence;
  const requestedPage = currentPage;
  const startedAt = performance.now();
  setOptionalText(elements.diagnosticRender, `Páxina ${requestedPage}: debuxando…`);
  setLoading(true);
  clearError();

  if (renderTask) {
    renderTask.cancel();
    renderTask = null;
  }
  if (preloadTask) {
    preloadTask.cancel();
    preloadTask = null;
  }

  let page = null;
  try {
    const cachedPage = adjacentPageCache.get(currentPage);
    if (cachedPage) {
      adjacentPageCache.delete(currentPage);
      showCachedPage(cachedPage);
    } else {
      page = await pdfDocument.getPage(currentPage);
      if (sequence !== renderSequence) return;
      const { pixelRatio, viewport } = getPageViewport(page);
      elements.canvas.width = Math.floor(viewport.width);
      elements.canvas.height = Math.floor(viewport.height);
      elements.canvas.style.width = `${Math.floor(viewport.width / pixelRatio)}px`;
      elements.canvas.style.height = `${Math.floor(viewport.height / pixelRatio)}px`;
      renderTask = page.render({ canvasContext: elements.canvas.getContext("2d"), viewport });
      await renderTask.promise;
      renderTask = null;
    }
    if (sequence !== renderSequence) return;
    renderedPageNumber = requestedPage;
    setOptionalText(elements.diagnosticRender, `Páxina ${requestedPage}: lista (${Math.round(performance.now() - startedAt)} ms)`);
    if (isZoomed()) applyZoomTransform();
    pruneAdjacentPageCache();
    elements.current.textContent = currentPage;
    updateControls();
    updateSelectedState();
    animatePage(direction);
    preloadAdjacentPages(sequence);
  } catch (error) {
    if (error?.name !== "RenderingCancelledException") {
      console.error(error);
      reportDiagnosticError(error);
      setOptionalText(elements.diagnosticRender, `Páxina ${requestedPage}: erro`);
      showError("Produciuse un erro ao debuxar esta páxina.");
    }
  } finally {
    page?.cleanup();
    if (sequence === renderSequence) setLoading(false);
  }
}

function changePage(offset) {
  if (!pdfDocument || pendingSession) return;
  const nextPage = currentPage + offset;
  if (nextPage < 1 || nextPage > pdfDocument.numPages) return;
  cacheVisiblePage();
  resetZoom();
  currentPage = nextPage;
  pruneAdjacentPageCache();
  saveCurrentSession();
  renderPage(offset);
}

function selectAndContinue() {
  if (!pdfDocument || pendingSession) return;
  if (selectedPages.has(currentPage)) {
    selectedPages.delete(currentPage);
    featuredPages = featuredPages.filter((pageNumber) => pageNumber !== currentPage);
  } else {
    selectedPages.add(currentPage);
  }
  updateSelectionCount();
  updateSelectedState();
  saveCurrentSession();
  if (currentPage < pdfDocument.numPages) changePage(1);
}

function getFeaturedOrdinal(position) {
  const ordinals = ["primeira", "segunda", "terceira", "cuarta"];
  return ordinals[position - 1] || `${position}ª`;
}

function selectFeaturedAndContinue() {
  if (!pdfDocument || pendingSession || isExporting) return;
  if (selectedPages.has(currentPage)) return;
  featuredPages.push(currentPage);
  selectedPages = new Set([...featuredPages, ...selectedPages]);
  updateSelectionCount();
  updateSelectedState();
  saveCurrentSession();
  if (currentPage < pdfDocument.numPages) changePage(1);
}

function updateSelectionCount() {
  elements.selectedCount.textContent = selectedPages.size;
  const count = selectedPages.size;
  if (elements.downloadSelected) {
    elements.downloadSelected.textContent = count === 0 ? "Non hai páxinas seleccionadas." : "Descargar imaxes";
    elements.downloadSelected.disabled = isExporting || !pdfDocument || count === 0;
  }
}

function updateSelectedState() {
  const isSelected = selectedPages.has(currentPage);
  const selectedPosition = [...selectedPages].indexOf(currentPage) + 1;
  elements.wrap.classList.toggle("is-selected", isSelected);
  elements.selectAndContinue.classList.toggle("is-selected", isSelected);
  elements.selectAndContinue.setAttribute("aria-pressed", String(isSelected));
  elements.selectionActionLabel.textContent = isSelected ? "Deseleccionar e continuar" : "Seleccionar e continuar";
  elements.selectFeatured.hidden = isSelected;
  elements.selectFeatured.setAttribute("aria-pressed", "false");
  elements.selectFeaturedLabel.textContent = `Seleccionar como ${getFeaturedOrdinal(featuredPages.length + 1)}`;
  elements.selectionPositionStatus.textContent = isSelected ? `Seleccionada como ${selectedPosition}ª` : "";
  elements.selectionPositionStatus.hidden = !isSelected;
}

function animatePage(direction) {
  if (!direction) return;
  const className = direction > 0 ? "turn-right" : "turn-left";
  elements.wrap.classList.add(className);
  requestAnimationFrame(() => requestAnimationFrame(() => elements.wrap.classList.remove(className)));
}

function updateControls() {
  elements.continue.disabled = isExporting || Boolean(pendingSession) || !pdfDocument || currentPage >= pdfDocument.numPages;
  elements.selectAndContinue.disabled = isExporting || Boolean(pendingSession) || !pdfDocument;
  elements.selectFeatured.disabled = isExporting || Boolean(pendingSession) || !pdfDocument;
  if (elements.downloadSelected) {
    elements.downloadSelected.disabled = isExporting || !pdfDocument || selectedPages.size === 0;
  }
  elements.close.disabled = isExporting;
  elements.fileInput.disabled = isExporting;
}

function canvasToJpeg(canvas, quality = 0.9) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Non se puido crear a imaxe JPG."));
    }, "image/jpeg", quality);
  });
}

function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  return url;
}

function waitForDownload() {
  return new Promise((resolve) => setTimeout(resolve, 150));
}

function getLocalDatePrefix(date) {
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}${month}${day}`;
}

async function renderSendPreview(pageNumber, registerTask, isCancelled) {
  await yieldToMainThread();
  if (isCancelled()) return null;
  if (!pdfDocument) throw new Error("Non hai ningún documento PDF dispoñible para renderizar a miniatura.");
  const canvas = document.createElement("canvas");
  let page = null;
  try {
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error(`Non se puido crear o contexto 2D da miniatura da páxina ${pageNumber}.`);
    if (pageNumber === renderedPageNumber && elements.canvas.width > 1) {
      const scale = Math.min(1, THUMBNAIL_MAX_WIDTH / elements.canvas.width, THUMBNAIL_MAX_HEIGHT / elements.canvas.height);
      canvas.width = Math.max(1, Math.floor(elements.canvas.width * scale));
      canvas.height = Math.max(1, Math.floor(elements.canvas.height * scale));
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(elements.canvas, 0, 0, canvas.width, canvas.height);
    } else {
      page = await pdfDocument.getPage(pageNumber);
      if (isCancelled()) return null;
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({
        scale: Math.min(1, THUMBNAIL_MAX_WIDTH / base.width, THUMBNAIL_MAX_HEIGHT / base.height),
      });
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      const task = page.render({ canvasContext: context, viewport });
      registerTask(task);
      await task.promise;
    }
    if (isCancelled()) return null;
    const blob = await canvasToJpeg(canvas, 0.86);
    if (!(blob instanceof Blob) || !blob.type.startsWith("image/") || blob.size === 0) {
      throw new TypeError(`A conversión da páxina ${pageNumber} non produciu un Blob de imaxe válido.`);
    }
    return blob;
  } finally {
    page?.cleanup();
    canvas.width = 1;
    canvas.height = 1;
  }
}

function yieldToMainThread() {
  if (globalThis.scheduler?.yield) return globalThis.scheduler.yield();
  return new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
}

// iOS Safari can block programmatic downloads from an installed PWA.
// Generate JPEG Files first, then share on a SECOND tap so Web Share receives
// a fresh user activation. The PDF and JPGs remain on this device.
async function shareSelectedPages() {
  if (!IS_IOS || !elements.shareImages || !pdfDocument || isExporting) return;
  const pages = prepareSendController.getPages();
  if (!pages.length) return;

  if (shareBatch && shareBatch.identity === currentFileIdentity &&
      shareBatch.pages.length === pages.length &&
      shareBatch.pages.every((page, index) => page === pages[index])) {
    if (!navigator.canShare({ files: shareBatch.files })) {
      setOptionalText(elements.prepareProgressText, "Este iPhone non admite compartir este lote. Usa a descarga desde Safari.");
      return;
    }
    elements.shareImages.disabled = true;
    try {
      // This call must be initiated by the user's click, not by an async render completion.
      await navigator.share({ files: shareBatch.files });
      setOptionalText(elements.prepareProgressText, "Menú de compartir pechado.");
    } catch (error) {
      if (error?.name !== "AbortError") {
        reportDiagnosticError(error);
        setOptionalText(elements.prepareProgressText, `Non se puido compartir: ${error?.message || String(error)}`);
      }
    } finally {
      elements.shareImages.disabled = false;
    }
    return;
  }

  if (pages.length > IOS_SHARE_LIMIT) {
    elements.prepareProgress.hidden = false;
    setOptionalText(elements.prepareProgressText, `Para compartir en iPhone, escolle ata ${IOS_SHARE_LIMIT} páxinas por lote.`);
    return;
  }

  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) {
    reportDiagnosticError(new Error("Non se puido crear o lenzo para compartir."));
    return;
  }

  const files = [];
  const orderWidth = Math.max(2, String(pages.length).length);
  const datePrefix = getLocalDatePrefix(new Date());
  isExporting = true;
  elements.shareImages.disabled = true;
  elements.prepareProgress.hidden = false;
  elements.prepareProgressBar.max = pages.length;
  elements.prepareProgressBar.value = 0;
  prepareSendController.setExporting(true);
  updateControls();

  try {
    for (let index = 0; index < pages.length; index++) {
      const pageNumber = pages[index];
      setOptionalText(elements.prepareProgressText, `Preparando imaxe ${index + 1} de ${pages.length}…`);
      let page = null;
      try {
        page = await pdfDocument.getPage(pageNumber);
        const baseViewport = page.getViewport({ scale: 1 });
        const scale = Math.min(
          2, 2400 / Math.max(baseViewport.width, baseViewport.height),
          Math.sqrt(6_000_000 / (baseViewport.width * baseViewport.height)),
        );
        const viewport = page.getViewport({ scale });
        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));
        context.fillStyle = "#fff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: context, viewport }).promise;
        const blob = await canvasToJpeg(canvas);
        const orderPrefix = String(index + 1).padStart(orderWidth, "0");
        const filename = `${datePrefix}_${orderPrefix}_paxina-${pageNumber}.jpg`;
        files.push(new File([blob], filename, { type: "image/jpeg" }));
        if (files.reduce((total, file) => total + file.size, 0) > IOS_SHARE_MAX_BYTES) {
          throw new Error("O lote supera os 40 MB para compartir. Selecciona menos páxinas.");
        }
        elements.prepareProgressBar.value = index + 1;
      } finally {
        page?.cleanup();
        canvas.width = 1;
        canvas.height = 1;
      }
    }
    if (!navigator.canShare({ files })) {
      throw new Error("Este iPhone non permite compartir todas esas imaxes xuntas. Proba con menos páxinas.");
    }
    shareBatch = { pages: [...pages], files, identity: currentFileIdentity };
    elements.shareImages.textContent = `Compartir ${files.length} imaxe${files.length === 1 ? "" : "s"}`;
    setOptionalText(elements.prepareProgressText, "Imaxes preparadas. Preme Compartir para abrir o menú do iPhone.");
  } catch (error) {
    resetShareBatch();
    reportDiagnosticError(error);
    setOptionalText(elements.prepareProgressText, `Erro: ${error?.message || String(error)}`);
  } finally {
    canvas.width = 1;
    canvas.height = 1;
    isExporting = false;
    elements.shareImages.disabled = false;
    prepareSendController.setExporting(false);
    updateControls();
  }
}

async function downloadSelectedPages(pages) {
  if (!pdfDocument || pages.length === 0 || isExporting) return;
  const datePrefix = getLocalDatePrefix(new Date());
  const orderWidth = Math.max(2, String(pages.length).length);
  const exportCanvas = document.createElement("canvas");
  const context = exportCanvas.getContext("2d", { alpha: false });
  if (!context) {
    reportDiagnosticError(new Error("Non se puido crear o lenzo para exportar."));
    return;
  }
  isExporting = true;
  elements.prepareProgress.hidden = false;
  elements.prepareProgressBar.max = pages.length;
  elements.prepareProgressBar.value = 0;
  prepareSendController.setExporting(true);
  updateControls();

  try {
    for (let index = 0; index < pages.length; index++) {
      const pageNumber = pages[index];
      setOptionalText(elements.prepareProgressText, `Xerando páxina ${index + 1} de ${pages.length}…`);
      let page = null;
      let objectUrl = null;

      try {
        page = await pdfDocument.getPage(pageNumber);
        const baseViewport = page.getViewport({ scale: 1 });
        const scale = Math.min(
          2,
          2400 / Math.max(baseViewport.width, baseViewport.height),
          Math.sqrt(6_000_000 / (baseViewport.width * baseViewport.height)),
        );
        const viewport = page.getViewport({ scale });
        exportCanvas.width = Math.max(1, Math.floor(viewport.width));
        exportCanvas.height = Math.max(1, Math.floor(viewport.height));
        context.fillStyle = "#fff";
        context.fillRect(0, 0, exportCanvas.width, exportCanvas.height);
        await page.render({ canvasContext: context, viewport }).promise;

        const blob = await canvasToJpeg(exportCanvas);
        const orderPrefix = String(index + 1).padStart(orderWidth, "0");
        objectUrl = downloadBlob(blob, `${datePrefix}_${orderPrefix}_paxina-${pageNumber}.jpg`);
        elements.prepareProgressBar.value = index + 1;
        setOptionalText(elements.prepareProgressText, `Gardada ${index + 1} de ${pages.length}`);
        await waitForDownload();
      } finally {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        page?.cleanup();
        exportCanvas.width = 1;
        exportCanvas.height = 1;
      }
    }
    setOptionalText(elements.prepareProgressText, "Imaxes gardadas correctamente.");
  } catch (error) {
    console.error(error);
    reportDiagnosticError(error);
    setOptionalText(elements.prepareProgressText, `Error: ${error?.message || String(error)}`);
  } finally {
    exportCanvas.width = 1;
    exportCanvas.height = 1;
    isExporting = false;
    prepareSendController.setExporting(false);
    updateControls();
  }
}

function setLoading(isLoading) {
  elements.loading.hidden = !isLoading;
  elements.wrap.style.visibility = isLoading && !pdfDocument ? "hidden" : "visible";
}

function showError(message) {
  elements.errorDetail.textContent = message;
  elements.error.hidden = false;
  elements.wrap.hidden = true;
}

function clearError() {
  elements.error.hidden = true;
  elements.wrap.hidden = false;
}

async function closeDocument() {
  renderSequence++;
  activePdfSize = 0;
  resetShareBatch();
  resetZoom();
  prepareSendController?.dispose();
  if (renderTask) {
    renderTask.cancel();
    renderTask = null;
  }
  if (preloadTask) {
    preloadTask.cancel();
    preloadTask = null;
  }
  clearAdjacentPageCache();
  renderedPageNumber = null;
  elements.canvas.width = 1;
  elements.canvas.height = 1;
  if (documentTask) {
    await documentTask.destroy();
    documentTask = null;
  }
  pdfDocument = null;
}

async function returnHome() {
  if (isExporting) return;
  fileLoadSequence++;
  await closeDocument();
  pendingSession = null;
  currentFileIdentity = null;
  if (elements.sessionRestore) elements.sessionRestore.hidden = true;
  elements.fileInput.value = "";
  elements.reader.hidden = true;
  elements.prepareSend.hidden = true;
  elements.welcome.hidden = false;
}

prepareSendController = createPrepareSend({
  screen: elements.prepareSend,
  list: elements.prepareGrid,
  progress: elements.prepareProgress,
  progressBar: elements.prepareProgressBar,
  progressText: elements.prepareProgressText,
  backButton: elements.backToReader,
  downloadButton: elements.confirmDownload,
  renderPreview: renderSendPreview,
  onPreviewError: reportDiagnosticError,
  onPreviewStats: ({ requested, completed, failed, lastError }) => {
    setOptionalText(elements.diagnosticPreviewsRequested, String(requested));
    setOptionalText(elements.diagnosticPreviewsCompleted, String(completed));
    setOptionalText(elements.diagnosticPreviewsFailed, String(failed));
    setOptionalText(elements.diagnosticPreviewError, lastError);
  },
  onOrderChanged: (pages) => {
    resetShareBatch();
    const featuredSet = new Set(featuredPages);
    featuredPages = pages.filter((page) => featuredSet.has(page));
    selectedPages = new Set(pages);
    updateSelectionCount(); saveCurrentSession();
  },
  onBack: () => {
    resetShareBatch();
    elements.reader.hidden = false;
    updateSelectionCount(); updateSelectedState();
  },
  onDownload: downloadSelectedPages,
});

document.body.classList.toggle("ios-device", IS_IOS);
if (elements.shareImages) {
  elements.shareImages.hidden = !(IS_IOS && canShareJpegs(navigator, typeof File === "function" ? File : null));
}

elements.fileInput.addEventListener("change", (event) => {
  setOptionalText(elements.diagnosticChange, `Disparado (${new Date().toLocaleTimeString("gl-ES")})`);
  const [file] = event.target.files;
  event.target.value = "";
  openPdf(file);
});
elements.close.addEventListener("click", returnHome);
elements.selectAndContinue.addEventListener("click", selectAndContinue);
elements.selectFeatured.addEventListener("click", selectFeaturedAndContinue);
elements.continue.addEventListener("click", () => changePage(1));
elements.resetZoomButton?.addEventListener("click", resetZoom);
elements.shareImages?.addEventListener("click", shareSelectedPages);
bindDownloadSelected(elements.downloadSelected, {
  getSelectedPages: () => selectedPages,
  canOpen: () => Boolean(pdfDocument) && !isExporting,
  controller: prepareSendController,
  reader: elements.reader,
});

elements.restoreSession?.addEventListener("click", restoreSavedSession);
elements.discardSession?.addEventListener("click", startFreshSession);
elements.diagnosticsToggle?.addEventListener("click", () => {
  if (!elements.diagnostics) return;
  const willShow = elements.diagnostics.hidden;
  elements.diagnostics.hidden = !willShow;
  elements.diagnosticsToggle.setAttribute("aria-expanded", String(willShow));
});
elements.clearCache?.addEventListener("click", async () => {
  elements.clearCache.disabled = true;
  elements.clearCache.textContent = "Borrando…";
  if ("caches" in window) {
    const cacheNames = await caches.keys();
    await Promise.all(cacheNames.map((cacheName) => caches.delete(cacheName)));
  }
  if ("serviceWorker" in navigator) {
    const registrations = await navigator.serviceWorker.getRegistrations();
    await Promise.all(registrations.map((registration) => registration.unregister()));
  }
  const url = new URL(window.location.href);
  url.searchParams.set("cache-bust", Date.now());
  window.location.replace(url);
});

// Keep Safari's viewport pinch gesture from taking over the PDF's custom zoom.
// All other parts of the PWA retain their normal browser accessibility controls.
elements.stage.addEventListener("gesturestart", (event) => event.preventDefault(), { passive: false });
elements.stage.addEventListener("gesturechange", (event) => event.preventDefault(), { passive: false });

elements.stage.addEventListener("touchstart", (event) => {
  if (event.target.closest?.("#reset-zoom")) return;
  if (pendingSession) return;
  if (event.touches.length >= 2) {
    beginPinch(event.touches[0], event.touches[1]);
    event.preventDefault();
    return;
  }
  const [touch] = event.touches;
  touchMode = "single";
  suppressTap = false;
  touchStartX = touch.clientX;
  touchStartY = touch.clientY;
  touchStartPanX = panX;
  touchStartPanY = panY;
}, { passive: false });

elements.stage.addEventListener("touchmove", (event) => {
  if (event.touches.length >= 2) {
    if (touchMode !== "pinch") beginPinch(event.touches[0], event.touches[1]);
    const midpoint = getTouchMidpoint(event.touches[0], event.touches[1]);
    const stageRect = elements.stage.getBoundingClientRect();
    const focalX = midpoint.x - (stageRect.left + stageRect.width / 2);
    const focalY = midpoint.y - (stageRect.top + stageRect.height / 2);
    zoomScale = Math.min(4, Math.max(1, pinchStartScale * getTouchDistance(event.touches[0], event.touches[1]) / pinchStartDistance));
    panX = focalX - pinchAnchorX * zoomScale;
    panY = focalY - pinchAnchorY * zoomScale;
    applyZoomTransform();
    event.preventDefault();
    return;
  }
  if (event.touches.length === 1 && touchMode === "single" && isZoomed()) {
    const [touch] = event.touches;
    panX = touchStartPanX + touch.clientX - touchStartX;
    panY = touchStartPanY + touch.clientY - touchStartY;
    applyZoomTransform();
    event.preventDefault();
  }
}, { passive: false });

elements.stage.addEventListener("touchend", (event) => {
  if (event.target.closest?.("#reset-zoom")) return;
  if (event.touches.length === 1) {
    const [touch] = event.touches;
    touchMode = "single";
    suppressTap = true;
    touchStartX = touch.clientX;
    touchStartY = touch.clientY;
    touchStartPanX = panX;
    touchStartPanY = panY;
    return;
  }

  const [touch] = event.changedTouches;
  const deltaX = touch.clientX - touchStartX;
  const deltaY = touch.clientY - touchStartY;
  const wasSingleTouch = touchMode === "single";
  if (wasSingleTouch && !suppressTap && Math.hypot(deltaX, deltaY) < 12) {
    handleTap(touch.clientX, touch.clientY);
  } else if (wasSingleTouch && !isZoomed() && Math.abs(deltaX) > 55 && Math.abs(deltaX) > Math.abs(deltaY) * 1.25) {
    changePage(deltaX < 0 ? 1 : -1);
  }
  touchMode = null;
  suppressTap = false;
}, { passive: false });

elements.stage.addEventListener("touchcancel", () => {
  touchMode = null;
  suppressTap = false;
});

window.addEventListener("keydown", (event) => {
  if (elements.reader.hidden) return;
  if (event.key === "ArrowLeft") changePage(-1);
  if (event.key === "ArrowRight") changePage(1);
  if (event.key === "Escape") returnHome();
});

let resizeTimer;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    clearAdjacentPageCache();
    renderedPageNumber = null;
    renderPage();
  }, 150);
});

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => navigator.serviceWorker.register("./service-worker.js", { updateViaCache: "none" }));
}

updateControls();
