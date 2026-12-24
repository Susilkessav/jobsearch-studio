/// <reference types="vite/client" />
import React, {useEffect, useRef} from 'react';
import {getDocument, GlobalWorkerOptions} from 'pdfjs-dist';
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = worker;

// Resume checks enforce one page. Keep the canvas mounted while it moves from next to current.
export default function CheckedPdf({pdf, label, ready, allPages = false}: {pdf: Uint8Array; label: string; ready: (error?: string) => void; allPages?: boolean}) {
  const canvas = useRef<HTMLCanvasElement>(null), notify = useRef(ready);
  const pages = useRef<HTMLDivElement>(null);
  notify.current = ready;
  useEffect(() => {
    let active = true;
    const doc = getDocument({data: pdf.slice(), isEvalSupported: false});
    const render = async () => {
      const document = await doc.promise;
      const list = pages.current;
      list?.replaceChildren();
      for (let index = 1; index <= (allPages ? document.numPages : 1); index++) {
        const page = await document.getPage(index);
        if (!active) return;
        const output = list ? list.ownerDocument.createElement('canvas') : canvas.current;
        if (!output) return;
        const view = page.getViewport({scale: 2});
        output.width = Math.ceil(view.width);
        output.height = Math.ceil(view.height);
        const context = output.getContext('2d');
        if (!context) throw new Error('Unable to display PDF.');
        await page.render({canvasContext: context, viewport: view}).promise;
        if (!active) return;
        if (list) {
          output.className = 'checked-resume-page';
          output.setAttribute('role', 'img');
          output.setAttribute('aria-label', `${label}, page ${index}`);
          list.append(output);
        }
      }
      if (active) notify.current();
    };
    void render().catch(() => {
      if (active) notify.current(allPages ? 'The compiled PDF could not be displayed. You can still download it.'
        : 'The checked PDF could not be displayed. Check this resume again.');
    });
    return () => { active = false; void doc.destroy().catch(() => {}); };
  }, [pdf, allPages, label]);
  if (allPages) return <div ref={pages} className="fo-rendered-pdf"/>;
  return <canvas ref={canvas} className="checked-resume-page" aria-label={label} role="img"/>;
}
