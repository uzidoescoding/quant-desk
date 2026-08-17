"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";

// The registry component drives WebGL and reads `window` on mount, so it must
// never render on the server.
const DarkVeil = dynamic(() => import("./DarkVeil"), { ssr: false });

/**
 * Full-viewport animated backdrop.
 *
 * DarkVeil has no `pause` prop, so under prefers-reduced-motion it is not
 * mounted at all and a still gradient stands in. That is the honest reading of
 * the setting: a slowly drifting full-screen field is exactly the kind of
 * motion it exists to switch off.
 *
 * The `.scrim` on top is what keeps small tabular numbers readable; card
 * legibility itself comes from --surface-alpha, so the veil stays visible
 * rather than being darkened into nothing.
 */
export default function Background() {
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 z-0 overflow-hidden">
      {!reduced && (
        <div className="absolute inset-0">
          <DarkVeil
            hueShift={20}
            noiseIntensity={0}
            scanlineIntensity={0}
            speed={0.5}
            scanlineFrequency={0}
            warpAmount={0}
            resolutionScale={1}
          />
        </div>
      )}
      {reduced && <div className="veil-still absolute inset-0" />}

      <div className="scrim absolute inset-0" />
    </div>
  );
}
