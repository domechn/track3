import { useEffect, useRef, type CSSProperties } from "react";
import type { ShareCardModel } from "./model";
import { paintShareCard, waitForCardFonts } from "./export";
import { shareCardSize } from "./render";

// Live preview: the same canvas drawing the exported PNG uses, scaled down by CSS. The display
// width is computed from the box and the card's aspect ratio (style.css, mobile.css) rather
// than left to auto sizing of a replaced flex item, so no engine shows it wider than the box.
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
  const style = { "--share-ratio": width / height, "--share-aspect": `${width} / ${height}` } as CSSProperties;
  return <div className="t3-share-preview" data-orientation={model.orientation} data-theme={model.theme} style={style}>
    <canvas ref={canvas} width={width} height={height} role="img" aria-label={model.altText} data-testid="share-card-canvas" />
  </div>;
}
