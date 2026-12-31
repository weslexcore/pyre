// The sheet on /admin/ask/artifacts/<id>/print: the artifact drawn black on
// white, its live data read as it is opened. The bar's Print button
// (PrintLayout) is answered here: the artifact's frame prints itself, so its
// pages break where the browser breaks any document's.

import { useEffect, useState } from 'react';
import { ArtifactFrame } from './ArtifactFrame';

export function ArtifactPrint({
  id,
  title,
  html,
  printedOn,
}: {
  id: string;
  title: string;
  html: string;
  printedOn: string;
}) {
  const [printKey, setPrintKey] = useState(0);
  useEffect(() => {
    const onPrint = (event: Event) => {
      event.preventDefault();
      setPrintKey((key) => key + 1);
    };
    window.addEventListener('pyre:print-sheet', onPrint);
    return () => window.removeEventListener('pyre:print-sheet', onPrint);
  }, []);
  return (
    <ArtifactFrame
      artifactId={id}
      title={title}
      html={html}
      maxHeight={Number.POSITIVE_INFINITY}
      printing={{ title, printedOn }}
      printKey={printKey}
    />
  );
}
