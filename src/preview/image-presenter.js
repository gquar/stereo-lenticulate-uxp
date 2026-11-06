// Presents fully loaded image URLs using a two-image, double-buffered swap.
// Frame construction and URL creation are supplied by the host so this module
// has no dependency on DOM, canvas, or Photoshop globals.
"use strict";

function createImagePresenter(options) {
  const {
    images,
    createURL,
    revokeURL,
    requestFrame,
    cancelFrame,
    onFrame,
    onError,
    loadTimeoutMs,
  } = options || {};

  if (!images || images.length !== 2) throw new TypeError("images must contain exactly two image elements");
  if (typeof createURL !== "function" || typeof revokeURL !== "function") {
    throw new TypeError("createURL and revokeURL must be functions");
  }
  if (typeof requestFrame !== "function" || typeof cancelFrame !== "function") {
    throw new TypeError("requestFrame and cancelFrame must be functions");
  }

  const stats = {
    requested: 0,
    built: 0,
    shown: 0,
    discarded: 0,
    errors: 0,
    latestGeneration: 0,
    inflight: false,
    pending: false,
  };
  const imageURLs = [null, null];
  let latestRequest = null;
  let activeIndex = null;
  let rafHandle = null;
  let rafPending = false;
  let inFlight = null;
  let disposed = false;
  let lifecycleEpoch = 0;

  function setVisible(index, visible) {
    const image = images[index];
    if (image && image.style) {
      image.style.display = "block";
      image.style.visibility = visible ? "visible" : "hidden";
    }
  }

  function releaseImageSource(index) {
    try { images[index].src = ""; } catch (_) { /* release is best-effort */ }
  }

  function safeRevoke(url) {
    if (!url) return;
    try {
      revokeURL(url);
    } catch (error) {
      reportError(error, { phase: "revoke", url });
    }
  }

  function reportError(error, info) {
    stats.errors++;
    if (typeof onError === "function") {
      try { onError(error, info); } catch (_) { /* user callback errors do not interrupt cleanup */ }
    }
  }

  function updatePending() {
    stats.inflight = !!inFlight;
    stats.pending = !!latestRequest && (!inFlight || latestRequest.generation !== inFlight.request.generation);
  }

  function clearImageURL(index) {
    const url = imageURLs[index];
    imageURLs[index] = null;
    safeRevoke(url);
  }

  function cancelScheduledFrame() {
    if (!rafPending) return;
    try { cancelFrame(rafHandle); } catch (_) { /* cancellation is best-effort */ }
    rafPending = false;
    rafHandle = null;
  }

  function scheduleLatest() {
    if (disposed || inFlight || rafPending || !latestRequest) {
      updatePending();
      return;
    }
    rafPending = true;
    updatePending();
    try {
      rafHandle = requestFrame(() => {
        rafPending = false;
        rafHandle = null;
        if (disposed || inFlight || !latestRequest) {
          updatePending();
          return;
        }
        const request = latestRequest;
        latestRequest = null;
        updatePending();
        startBuild(request);
      });
    } catch (error) {
      rafPending = false;
      rafHandle = null;
      if (latestRequest) {
        const request = latestRequest;
        latestRequest = null;
        updatePending();
        failRequest(error, request, "request-frame");
      }
    }
  }

  function failRequest(error, request, phase) {
    if (disposed || request.generation !== stats.latestGeneration) {
      stats.discarded++;
      return;
    }
    reportError(error, { phase, generation: request.generation, meta: request.meta });
    if (latestRequest && latestRequest.generation === request.generation) latestRequest = null;
    updatePending();
    scheduleLatest();
  }

  function startBuild(request) {
    if (disposed) { stats.discarded++; return; }
    if (request.generation !== stats.latestGeneration) {
      stats.discarded++;
      scheduleLatest();
      return;
    }
    stats.built++;
    let frame;
    const buildStartedAt = Date.now();
    try {
      frame = request.buildFrame();
      if (!frame || !Number.isFinite(frame.width) || !Number.isFinite(frame.height) ||
          !(frame.data instanceof Uint8Array)) {
        throw new TypeError("buildFrame must return { width, height, data: Uint8Array, stats? }");
      }
    } catch (error) {
      failRequest(error, request, "build", Date.now() - buildStartedAt);
      return;
    }
    const buildMs = Date.now() - buildStartedAt;

    let url;
    try {
      url = createURL(frame);
      if (!url) throw new TypeError("createURL must return a URL");
    } catch (error) {
      failRequest(error, request, "create-url", buildMs);
      return;
    }

    const targetIndex = activeIndex === 0 ? 1 : 0;
    // A non-active image can only own a URL left from an interrupted request.
    releaseImageSource(targetIndex);
    clearImageURL(targetIndex);
    const flight = {
      request,
      frame,
      url,
      targetIndex,
      settled: false,
      timer: null,
      epoch: lifecycleEpoch,
      buildMs,
      loadStartedAt: Date.now(),
    };
    inFlight = flight;
    imageURLs[targetIndex] = url;
    updatePending();

    const image = images[targetIndex];
    const cleanupHandlers = () => {
      if (flight.timer !== null) {
        clearTimeout(flight.timer);
        flight.timer = null;
      }
      image.onload = null;
      image.onerror = null;
    };
    const settle = (kind, error) => {
      if (flight.settled) return;
      flight.settled = true;
      cleanupHandlers();
      if (inFlight !== flight || disposed || flight.epoch !== lifecycleEpoch) {
        if (inFlight === flight) inFlight = null;
        clearImageURL(targetIndex);
        stats.discarded++;
        updatePending();
        scheduleLatest();
        return;
      }

      inFlight = null;
      if (kind === "load") {
        // Reveal the complete new buffer before hiding the old one.
        setVisible(targetIndex, true);
        const oldIndex = activeIndex;
        activeIndex = targetIndex;
        if (oldIndex !== null && oldIndex !== targetIndex) {
          setVisible(oldIndex, false);
          releaseImageSource(oldIndex);
          clearImageURL(oldIndex);
        }
        stats.shown++;
        if (typeof onFrame === "function") {
          try {
            onFrame({
              generation: request.generation,
              meta: request.meta,
              width: frame.width,
              height: frame.height,
              buildMs: flight.buildMs,
              loadMs: Date.now() - flight.loadStartedAt,
              stats: frame.stats,
            });
          } catch (callbackError) {
            reportError(callbackError, { phase: "on-frame", generation: request.generation, meta: request.meta });
          }
        }
      } else {
        clearImageURL(targetIndex);
        releaseImageSource(targetIndex);
        reportError(error || new Error("Image failed to load"), {
          phase: kind,
          generation: request.generation,
          meta: request.meta,
          buildMs: flight.buildMs,
          loadMs: Date.now() - flight.loadStartedAt,
        });
      }
      updatePending();
      scheduleLatest();
    };

    image.onload = () => settle("load");
    image.onerror = event => settle("load-error", event instanceof Error ? event : new Error("Image failed to load"));
    if (Number.isFinite(loadTimeoutMs) && loadTimeoutMs > 0) {
      flight.timer = setTimeout(() => settle("load-timeout", new Error(`Image load timed out after ${loadTimeoutMs} ms`)), loadTimeoutMs);
    }
    try {
      image.src = url;
    } catch (error) {
      settle("src-error", error);
    }
  }

  function request(buildFrame, meta) {
    if (disposed) return null;
    if (typeof buildFrame !== "function") throw new TypeError("request expects a synchronous buildFrame function");
    const generation = ++stats.latestGeneration;
    stats.requested++;
    const next = { buildFrame, meta, generation };
    if (latestRequest) stats.discarded++;
    latestRequest = next;
    updatePending();
    scheduleLatest();
    return generation;
  }

  function invalidate() {
    lifecycleEpoch++;
    stats.latestGeneration++;
    cancelScheduledFrame();
    latestRequest = null;
    const flight = inFlight;
    inFlight = null;
    if (flight) {
      flight.settled = true;
      if (flight.timer !== null) clearTimeout(flight.timer);
      const image = images[flight.targetIndex];
      image.onload = null;
      image.onerror = null;
    }
    for (let i = 0; i < 2; i++) {
      setVisible(i, false);
      try { images[i].onload = null; images[i].onerror = null; } catch (_) { /* best-effort */ }
      releaseImageSource(i);
      clearImageURL(i);
    }
    activeIndex = null;
    updatePending();
  }

  function reset() {
    if (disposed) return;
    invalidate();
  }

  function dispose() {
    if (disposed) return;
    invalidate();
    disposed = true;
  }

  // Start with both buffers hidden so neither can expose an incomplete frame.
  setVisible(0, false);
  setVisible(1, false);

  return {
    request,
    reset,
    dispose,
    getStats() { return { ...stats }; },
  };
}

module.exports = { createImagePresenter };
