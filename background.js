let isPrinting = false;

function updateBadge(tabId, text, color = '#2563EB') {
  try {
    chrome.action.setBadgeBackgroundColor({ tabId, color });
    chrome.action.setBadgeText({ tabId, text });
  } catch (_) {}
}

function clearBadge(tabId) {
  try {
    chrome.action.setBadgeText({ tabId, text: '' });
  } catch (_) {}
}

chrome.action.onClicked.addListener(async (tab) => {
  if (isPrinting) return;

  if (!tab.id || !tab.url || tab.url.startsWith('chrome://') || tab.url.startsWith('chrome-extension://')) {
    console.warn('[FullPage PDF] Cannot run on internal Chrome pages.');
    return;
  }

  const debugTarget = { tabId: tab.id };
  isPrinting = true;
  updateBadge(tab.id, 'PDF', '#2563EB');

  try {
    // 1. Attach native Chrome DevTools Protocol
    await chrome.debugger.attach(debugTarget, '1.3');

    // 2. Emulate 'screen' media so print stylesheets don't collapse Google Forms, Podio, or CRM panels
    await chrome.debugger.sendCommand(debugTarget, 'Emulation.setEmulatedMedia', { media: 'screen' });

    // 3. Detect if this is a multi-page form (e.g. Google Forms with a 'Next' button)
    const formDetectionResult = await chrome.debugger.sendCommand(debugTarget, 'Runtime.evaluate', {
      expression: `(() => {
        const buttons = Array.from(document.querySelectorAll('button, [role="button"], input[type="button"], input[type="submit"]'));
        const nextBtn = buttons.find(b => {
          const txt = (b.innerText || b.textContent || b.value || b.getAttribute('aria-label') || '').trim();
          return /^(next|siguiente|continue|continuar|proceed)/i.test(txt);
        });
        return {
          hasNext: !!nextBtn,
          label: nextBtn ? (nextBtn.innerText || nextBtn.value || 'Next').trim() : null
        };
      })()`,
      returnByValue: true
    });

    const isMultiPageForm = formDetectionResult?.result?.value?.hasNext || false;
    const nextBtnLabel = formDetectionResult?.result?.value?.label || 'Next';

    // 4. Inject universal all-terrain unclipping stylesheet
    // Handles Google Forms, Citrix Podio, real estate portals, county assessors, and arbitrary web apps
    const universalUnclipScript = `
      (() => {
        const styleId = '__pdf_universal_unclip_style__';
        let style = document.getElementById(styleId);
        if (!style) {
          style = document.createElement('style');
          style.id = styleId;
          style.textContent = \`
            /* 1. Unconstrain outer document shell */
            html, body {
              height: auto !important;
              min-height: 100% !important;
              overflow: visible !important;
              overflow-y: visible !important;
              position: static !important;
            }

            /* 2. Remove max-height and overflow clipping across all scrollable containers */
            * {
              max-height: none !important;
            }

            div[class*="scroll"], div[class*="content"], div[class*="item"], div[class*="body"],
            div[class*="view"], div[class*="pane"], div[class*="modal"], div[class*="container"],
            .item-view, .app-item, .scrollable, .scrollable-area, .items-container, .main-content,
            .table-responsive, table,
            .freebirdFormviewerViewItemList, .freebirdFormviewerViewFormCard {
              height: auto !important;
              overflow: visible !important;
              overflow-y: visible !important;
              position: static !important;
            }

            /* 3. Convert sticky / fixed headers to absolute so they appear ONCE at top instead of every page */
            header, nav, [class*="navbar"], [class*="header"], [style*="position: fixed"] {
              position: absolute !important;
            }

            /* 4. Hide intrusive floating chat bubbles (Intercom, Zendesk, Drift) and cookie notices */
            [class*="intercom"], [class*="drift"], [class*="chat-widget"], [id*="chat"],
            [class*="cookie-banner"], [id*="cookie"], [class*="floating-action"] {
              display: none !important;
            }
          \`;
          (document.head || document.documentElement).appendChild(style);
        }
      })()
    `;
    await chrome.debugger.sendCommand(debugTarget, 'Runtime.evaluate', { expression: universalUnclipScript });

    // Allow browser reflow
    await new Promise((r) => setTimeout(r, 250));

    // 5. Generate vector PDF via Chromium Skia engine
    const result = await chrome.debugger.sendCommand(debugTarget, 'Page.printToPDF', {
      printBackground: true,
      preferCSSPageSize: false,
      generateTaggedPDF: true,
      marginTop: 0.25,
      marginBottom: 0.25,
      marginLeft: 0.25,
      marginRight: 0.25
    });

    // 6. Remove injected stylesheet immediately
    try {
      await chrome.debugger.sendCommand(debugTarget, 'Runtime.evaluate', {
        expression: `document.getElementById('__pdf_universal_unclip_style__')?.remove();`
      });
    } catch (_) {}

    if (!result || !result.data) {
      throw new Error('Chrome printToPDF engine returned empty data');
    }

    // 7. Detach debugger
    try {
      await chrome.debugger.detach(debugTarget);
    } catch (_) {}

    // 8. Download the PDF
    const sanitizedTitle = (tab.title || 'document')
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .substring(0, 40);
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const suffix = isMultiPageForm ? '-Part' : '';
    const filename = `${sanitizedTitle}${suffix}-${timestamp}.pdf`;
    const dataUrl = 'data:application/pdf;base64,' + result.data;

    await chrome.downloads.download({
      url: dataUrl,
      filename: filename,
      saveAs: false
    });

    // 9. User feedback: if a 'Next' button was detected, alert the user via badge
    if (isMultiPageForm) {
      updateBadge(tab.id, 'NEXT', '#F59E0B');
      chrome.action.setTitle({
        tabId: tab.id,
        title: `Captured! This form has a '${nextBtnLabel}' button. Click '${nextBtnLabel}' on the form, then click here again to save the next section.`
      });
      setTimeout(() => {
        clearBadge(tab.id);
        chrome.action.setTitle({ tabId: tab.id, title: 'Save Webpage as PDF Document' });
      }, 5000);
    } else {
      updateBadge(tab.id, 'DONE', '#10B981');
      setTimeout(() => clearBadge(tab.id), 2500);
    }

    console.log('[FullPage PDF] Document saved successfully:', filename, isMultiPageForm ? '(Multi-page form detected)' : '');

  } catch (error) {
    console.error('[FullPage PDF] Error:', error);
    updateBadge(tab.id, 'ERR', '#EF4444');
    try {
      chrome.action.setTitle({ tabId: tab.id, title: `Error: ${error.message}` });
    } catch (_) {}
    setTimeout(() => {
      clearBadge(tab.id);
      try {
        chrome.action.setTitle({ tabId: tab.id, title: 'Save Webpage as PDF Document' });
      } catch (_) {}
    }, 4000);

    try {
      await chrome.debugger.sendCommand(debugTarget, 'Runtime.evaluate', {
        expression: `document.getElementById('__pdf_universal_unclip_style__')?.remove();`
      });
    } catch (_) {}
    try {
      await chrome.debugger.detach(debugTarget);
    } catch (_) {}
  } finally {
    isPrinting = false;
  }
});
