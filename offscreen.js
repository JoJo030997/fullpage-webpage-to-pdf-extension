let canvas = null;
let ctx = null;

/**
 * Pure JavaScript ISO-32000-1 compliant multi-page PDF builder.
 * Embeds binary DCT-encoded JPEG slices into standard Letter-proportioned pages.
 * 100% local, zero external libraries or network dependencies.
 */
function buildPdfFromJpegBytes(images) {
  const objects = [];
  const numPages = images.length;
  const pageObjIds = [];
  const enc = new TextEncoder();

  // Slots 0 & 1 reserved for Catalog (1 0 obj) and Pages (2 0 obj)
  objects.push(null);
  objects.push(null);

  for (let i = 0; i < images.length; i++) {
    const img = images[i];
    const bytes = img.bytes;
    const len = bytes.length;

    const imgObjIndex = objects.length + 1;
    const imgHeader = enc.encode(`<< /Type /XObject /Subtype /Image /Width ${img.widthPx} /Height ${img.heightPx} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${len} >>\nstream\n`);
    const imgFooter = enc.encode('\nendstream');

    const imgObjBytes = new Uint8Array(imgHeader.length + len + imgFooter.length);
    imgObjBytes.set(imgHeader, 0);
    imgObjBytes.set(bytes, imgHeader.length);
    imgObjBytes.set(imgFooter, imgHeader.length + len);
    objects.push(imgObjBytes);

    const contentStream = enc.encode(`q\n${img.widthPt.toFixed(2)} 0 0 ${img.heightPt.toFixed(2)} 0 0 cm\n/Im1 Do\nQ\n`);
    const contentHeader = enc.encode(`<< /Length ${contentStream.length} >>\nstream\n`);
    const contentObjBytes = new Uint8Array(contentHeader.length + contentStream.length + imgFooter.length);
    contentObjBytes.set(contentHeader, 0);
    contentObjBytes.set(contentStream, contentHeader.length);
    contentObjBytes.set(imgFooter, contentHeader.length + contentStream.length);
    const contentObjIndex = objects.length + 1;
    objects.push(contentObjBytes);

    const pageObjStr = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${img.widthPt.toFixed(2)} ${img.heightPt.toFixed(2)}] /Resources << /XObject << /Im1 ${imgObjIndex} 0 R >> >> /Contents ${contentObjIndex} 0 R >>`;
    const pageObjIndex = objects.length + 1;
    objects.push(enc.encode(pageObjStr));
    pageObjIds.push(pageObjIndex);
  }

  objects[0] = enc.encode('<< /Type /Catalog /Pages 2 0 R >>');
  const kidsStr = pageObjIds.map((id) => `${id} 0 R`).join(' ');
  objects[1] = enc.encode(`<< /Type /Pages /Kids [${kidsStr}] /Count ${numPages} >>`);

  // Assemble full PDF byte stream with cross-reference table
  const parts = [];
  const headerComment = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]);
  parts.push(headerComment);
  const offsets = [];

  let currentOffset = headerComment.length;
  for (let i = 0; i < objects.length; i++) {
    offsets.push(currentOffset);
    const objNum = i + 1;
    const header = enc.encode(`${objNum} 0 obj\n`);
    const footer = enc.encode('\nendobj\n');
    parts.push(header);
    parts.push(objects[i]);
    parts.push(footer);
    currentOffset += header.length + objects[i].length + footer.length;
  }

  const startxref = currentOffset;
  let xrefStr = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 0; i < offsets.length; i++) {
    xrefStr += offsets[i].toString().padStart(10, '0') + ' 00000 n \n';
  }
  xrefStr += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${startxref}\n%%EOF\n`;
  parts.push(enc.encode(xrefStr));

  const totalLen = parts.reduce((acc, p) => acc + p.length, 0);
  const finalPdf = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of parts) {
    finalPdf.set(p, pos);
    pos += p.length;
  }
  return finalPdf;
}

function getCanvasJpegBytes(c, quality = 0.88) {
  return new Promise((resolve, reject) => {
    c.toBlob((blob) => {
      if (!blob) {
        reject(new Error('Canvas toBlob returned null'));
        return;
      }
      blob.arrayBuffer().then((buf) => {
        resolve(new Uint8Array(buf));
      }).catch(reject);
    }, 'image/jpeg', quality);
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.target !== 'offscreen') {
    return false;
  }

  if (message.action === 'PING') {
    sendResponse({ pong: true });
    return false;
  }

  switch (message.action) {
    case 'INIT_CANVAS': {
      canvas = document.getElementById('stitch-canvas');
      ctx = canvas.getContext('2d', { willReadFrequently: false });

      canvas.width = Math.round(message.width * message.dpr);
      canvas.height = Math.round(message.height * message.dpr);

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      sendResponse({ success: true });
      break;
    }

    case 'DRAW_SLICE': {
      const img = new Image();
      img.onload = () => {
        const destY = Math.round(message.drawY * message.dpr);

        const requiredHeight = destY + img.height;
        if (canvas.height < requiredHeight) {
          const tempCanvas = document.createElement('canvas');
          tempCanvas.width = canvas.width;
          tempCanvas.height = canvas.height;
          const tempCtx = tempCanvas.getContext('2d');
          tempCtx.drawImage(canvas, 0, 0);

          canvas.height = requiredHeight;
          ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(tempCanvas, 0, 0);
        }

        ctx.drawImage(img, 0, destY);
        sendResponse({ success: true });
      };
      img.onerror = (err) => {
        sendResponse({ success: false, error: err?.message || 'Image failed to load' });
      };
      img.src = message.dataUrl;
      return true;
    }

    case 'COMPILE_PDF': {
      (async () => {
        if (!canvas || canvas.width === 0 || canvas.height === 0) {
          sendResponse({ success: false, error: 'Canvas is empty or not initialized' });
          return;
        }

        try {
          const pageHeightPx = Math.round(canvas.width * (792 / 612));
          const totalPages = Math.ceil(canvas.height / pageHeightPx);
          const pageImages = [];

          for (let i = 0; i < totalPages; i++) {
            const srcY = i * pageHeightPx;
            const sliceHeight = Math.min(pageHeightPx, canvas.height - srcY);
            const heightPt = Math.round(612 * (sliceHeight / canvas.width));

            const pageCanvas = document.createElement('canvas');
            pageCanvas.width = canvas.width;
            pageCanvas.height = sliceHeight;
            const pageCtx = pageCanvas.getContext('2d');

            pageCtx.fillStyle = '#ffffff';
            pageCtx.fillRect(0, 0, pageCanvas.width, pageCanvas.height);
            pageCtx.drawImage(canvas, 0, srcY, canvas.width, sliceHeight, 0, 0, canvas.width, sliceHeight);

            const bytes = await getCanvasJpegBytes(pageCanvas, 0.88);

            pageImages.push({
              bytes,
              widthPx: canvas.width,
              heightPx: sliceHeight,
              widthPt: 612,
              heightPt: heightPt
            });
          }

          const pdfBytes = buildPdfFromJpegBytes(pageImages);
          const pdfBlob = new Blob([pdfBytes], { type: 'application/pdf' });

          // Convert blob to Data URL via FileReader for service worker download
          const reader = new FileReader();
          reader.onload = function() {
            sendResponse({
              success: true,
              dataUrl: reader.result,
              pageCount: totalPages
            });
          };
          reader.onerror = function() {
            sendResponse({ success: false, error: 'FileReader failed to encode PDF' });
          };
          reader.readAsDataURL(pdfBlob);
        } catch (err) {
          console.error('[FullPage PDF] PDF construction failed:', err);
          sendResponse({ success: false, error: err.message });
        }
      })();

      return true;
    }
  }
});
