import { useEffect, useRef } from "react";
import type { ShareCardModel } from "./model";
import { paintShareCard, waitForCardFonts } from "./export";
import { shareCardSize } from "./render";

// Live preview: the same canvas drawing the exported PNG uses, scaled down by CSS.
export default function SharePreview({ model, loadingLabel }: { model: ShareCardModel | null; loadingLabel: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!model || !canvas.current) return;
    let active = true;
    const node = canvas.current;
    paintShareCard(node, model);
    // Repaint once the web font is ready so the preview matches the exported PNG.
    void waitForCardFonts().then(() => { if (active) paintShareCard(node, model); });
    return () => { active = false; };
  }, [model]);
  if (!model) return <div className="t3-share-preview" data-orientation="portrait" aria-busy="true"><span>{loadingLabel}</span></div>;
  const { width, height } = shareCardSize(model);
  return <div className="t3-share-preview" data-orientation={model.orientation} data-theme={model.theme}>
    <canvas ref={canvas} width={width} height={height} role="img" aria-label={model.altText} data-testid="share-card-canvas" />
  </div>;
}
