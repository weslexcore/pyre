// The sheet on /admin/ask/artifacts/<id>/print: the artifact drawn black on
// white, its live data read as it is opened. The bar's Print button
// (PrintLayout) is answered here: the artifact's frame prints itself, so its
// pages break where the browser breaks any document's. Opened from an
// artifact's own Print button, it asks for the print dialog at once.

import { useEffect, useState } from 'react';
import type { ArtifactPrintState } from '@/lib/pyre-agent/artifact-frame';
import { ArtifactFrame } from './ArtifactFrame';

export function ArtifactPrint({
  id,
  title,
  html,
  printedOn,
  openDialog = false,
}: {
  id: string;
  title: string;
  html: string;
  printedOn: string;
  openDialog?: boolean;
}) {
  const [printKey, setPrintKey] = useState(openDialog ? 1 : 0);
  const [state, setState] = useState<ArtifactPrintState | null>(null);
  useEffect(() => {
    // Once is enough: a reload is not another press of Print.
    if (openDialog) window.history.replaceState(null, '', window.location.pathname);
    const onPrint = (event: Event) => {
      event.preventDefault();
      setPrintKey((key) => key + 1);
    };
    window.addEventListener('pyre:print-sheet', onPrint);
    return () => window.removeEventListener('pyre:print-sheet', onPrint);
  }, [openDialog]);
  return (
    <>
      <div role="status" className="text-sm text-black/70 print:hidden">
        {state === 'waiting' && (
          <p className="mb-4">Getting its live data. The print dialog opens when it is in.</p>
        )}
        {state === 'failed' && (
          <p className="mb-4">
            No print dialog? This browser may not print from here.{' '}
            <button type="button" className="underline" onClick={() => window.print()}>
              Print the whole page instead
            </button>
          </p>
        )}
      </div>
      <ArtifactFrame
        artifactId={id}
        title={title}
        html={html}
        maxHeight={Number.POSITIVE_INFINITY}
        printing={{ title, printedOn }}
        printKey={printKey}
        onPrintState={setState}
      />
    </>
  );
}
