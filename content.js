(() => {
  // Prevent duplicate listener registration if injected multiple times
  if (window.__screenshot_content_injected__) {
    return;
  }
  window.__screenshot_content_injected__ = true;

  let originalScrollX = 0;
  let originalScrollY = 0;
  let hiddenElements = [];
  let overrideStyleTag = null;
  let lastRecordedY = -1;
  let activeTarget = null;

  function injectOverrideStyles() {
    if (!overrideStyleTag) {
      overrideStyleTag = document.createElement('style');
      overrideStyleTag.id = '__screenshot_override_style__';
      overrideStyleTag.textContent = `
        /* Kill smooth scrolling so programmatic scroll jumps instantly */
        *, html, body {
          scroll-behavior: auto !important;
          -webkit-scroll-behavior: auto !important;
        }
        /* Hide scrollbars during capture */
        ::-webkit-scrollbar {
          display: none !important;
          width: 0 !important;
          height: 0 !important;
        }
        html, body {
          scrollbar-width: none !important;
          -ms-overflow-style: none !important;
        }
      `;
      (document.head || document.documentElement).appendChild(overrideStyleTag);
    }
  }

  function removeOverrideStyles() {
    if (overrideStyleTag && overrideStyleTag.parentNode) {
      overrideStyleTag.parentNode.removeChild(overrideStyleTag);
      overrideStyleTag = null;
    }
  }

  function hideStickyAndFixedElements() {
    if (hiddenElements.length > 0) return;

    const allElements = document.querySelectorAll('*');
    for (const el of allElements) {
      const computed = window.getComputedStyle(el);
      if (computed.position === 'fixed' || computed.position === 'sticky') {
        hiddenElements.push({
          element: el,
          originalVisibility: el.style.visibility,
          originalTransition: el.style.transition
        });
        el.style.setProperty('transition', 'none', 'important');
        el.style.setProperty('visibility', 'hidden', 'important');
      }
    }
  }

  function restoreStickyAndFixedElements() {
    for (const item of hiddenElements) {
      item.element.style.visibility = item.originalVisibility;
      item.element.style.transition = item.originalTransition;
    }
    hiddenElements = [];
  }

  function resolveScrollTarget() {
    const doc = document.documentElement;
    const body = document.body;
    const docHeight = Math.max(
      doc ? doc.scrollHeight : 0,
      body ? body.scrollHeight : 0,
      document.scrollingElement ? document.scrollingElement.scrollHeight : 0
    );

    if (docHeight > window.innerHeight + 30) {
      return {
        isWindow: true,
        element: window,
        getScrollY: () => {
          return window.scrollY || window.pageYOffset || (document.scrollingElement ? document.scrollingElement.scrollTop : 0) || (doc ? doc.scrollTop : 0) || (body ? body.scrollTop : 0) || 0;
        },
        scrollTo: (y) => {
          window.scrollTo({ left: 0, top: y, behavior: 'instant' });
          if (document.scrollingElement) document.scrollingElement.scrollTop = y;
          if (doc) doc.scrollTop = y;
          if (body) body.scrollTop = y;
        },
        getTotalHeight: () => {
          return Math.max(
            doc ? doc.scrollHeight : 0,
            body ? body.scrollHeight : 0,
            document.scrollingElement ? document.scrollingElement.scrollHeight : 0,
            window.innerHeight
          );
        },
        getTotalWidth: () => {
          return Math.max(
            doc ? doc.scrollWidth : 0,
            body ? body.scrollWidth : 0,
            document.scrollingElement ? document.scrollingElement.scrollWidth : 0,
            window.innerWidth
          );
        },
        getViewportHeight: () => window.innerHeight,
        getViewportWidth: () => window.innerWidth
      };
    }

    let bestEl = null;
    let maxDiff = 0;
    const candidates = document.querySelectorAll('main, [role="main"], #root, #__next, #app, .app, div, section');

    for (const el of candidates) {
      if (el.scrollHeight > el.clientHeight + 30 && el.clientHeight > 150) {
        const style = window.getComputedStyle(el);
        const ovY = style.overflowY;
        const ov = style.overflow;
        if (['auto', 'scroll', 'overlay'].includes(ovY) || ['auto', 'scroll', 'overlay'].includes(ov)) {
          const diff = el.scrollHeight - el.clientHeight;
          if (diff > maxDiff) {
            maxDiff = diff;
            bestEl = el;
          }
        }
      }
    }

    if (bestEl) {
      return {
        isWindow: false,
        element: bestEl,
        getScrollY: () => bestEl.scrollTop,
        scrollTo: (y) => {
          bestEl.scrollTop = y;
        },
        getTotalHeight: () => bestEl.scrollHeight,
        getTotalWidth: () => Math.max(bestEl.scrollWidth, window.innerWidth),
        getViewportHeight: () => window.innerHeight,
        getViewportWidth: () => window.innerWidth
      };
    }

    return {
      isWindow: true,
      element: window,
      getScrollY: () => window.scrollY || 0,
      scrollTo: (y) => { window.scrollTo({ left: 0, top: y, behavior: 'instant' }); },
      getTotalHeight: () => Math.max(doc ? doc.scrollHeight : 0, window.innerHeight),
      getTotalWidth: () => Math.max(doc ? doc.scrollWidth : 0, window.innerWidth),
      getViewportHeight: () => window.innerHeight,
      getViewportWidth: () => window.innerWidth
    };
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    // CRITICAL: Ignore messages not explicitly intended for content script (prevents intercepting offscreen messages)
    if (message.target && message.target !== 'content') {
      return false;
    }
    if (!['INIT_CAPTURE', 'SCROLL_TO', 'CLEANUP'].includes(message.action)) {
      return false;
    }

    (async () => {
      switch (message.action) {
        case 'INIT_CAPTURE': {
          activeTarget = resolveScrollTarget();
          originalScrollX = window.scrollX;
          originalScrollY = activeTarget.getScrollY();
          lastRecordedY = -1;

          injectOverrideStyles();

          activeTarget.scrollTo(0);
          await new Promise((resolve) => setTimeout(resolve, 150));

          const totalHeight = activeTarget.getTotalHeight();
          const totalWidth = activeTarget.getTotalWidth();
          const viewportHeight = activeTarget.getViewportHeight();
          const viewportWidth = activeTarget.getViewportWidth();
          const dpr = window.devicePixelRatio || 1;

          sendResponse({
            totalWidth,
            totalHeight,
            viewportWidth,
            viewportHeight,
            devicePixelRatio: dpr
          });
          break;
        }

        case 'SCROLL_TO': {
          if (!activeTarget) {
            activeTarget = resolveScrollTarget();
          }

          if (message.hideSticky) {
            hideStickyAndFixedElements();
          }

          activeTarget.scrollTo(message.y);
          await new Promise((resolve) => setTimeout(resolve, 200));

          const actualY = activeTarget.getScrollY();
          const currentTotalHeight = activeTarget.getTotalHeight();
          const viewportHeight = activeTarget.getViewportHeight();
          const maxScrollY = Math.max(currentTotalHeight - viewportHeight, 0);

          let isAtBottom = false;

          if (message.y > 0) {
            if (actualY >= maxScrollY - 2) {
              isAtBottom = true;
            } else if (actualY <= lastRecordedY) {
              isAtBottom = true;
            }
          } else {
            if (currentTotalHeight <= viewportHeight + 10) {
              isAtBottom = true;
            }
          }

          lastRecordedY = actualY;

          sendResponse({
            actualY,
            isAtBottom,
            totalHeight: currentTotalHeight
          });
          break;
        }

        case 'CLEANUP': {
          restoreStickyAndFixedElements();
          removeOverrideStyles();
          if (activeTarget) {
            activeTarget.scrollTo(originalScrollY);
          }
          window.scrollTo(originalScrollX, originalScrollY);
          activeTarget = null;
          sendResponse({ success: true });
          break;
        }
      }
    })();

    return true; // Keep message channel open for async response
  });
})();
