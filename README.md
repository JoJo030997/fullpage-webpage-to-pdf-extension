# Full-Page Webpage to PDF (Chrome Extension)

![Full-Page Webpage to PDF Workflow Overview](docs/screenshot.png)

A lightweight, 100% local Manifest V3 Chrome extension that captures an entire scrolling webpage and saves it cleanly as a PDF document. Ideal for website QA reviews, visual documentation, and archiving web layouts before and after updates.

## Features

- One-click full-page capture using Chrome's `debugger`, `activeTab`, and `downloads` APIs
- Runs completely locally with no external servers or uploads
- Clean Manifest V3 architecture with offscreen document rendering

## Install Locally (Chrome / Edge)

1. Open `chrome://extensions` (or `edge://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select this repository folder.
4. Click the extension icon on any webpage to save it as a PDF.
