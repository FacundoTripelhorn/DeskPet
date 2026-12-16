import { SPRITE_URLS } from "./sprite-urls";

/**
 * Temporary, face-only portrait from the same verified head crop as the tray
 * icon (src/main/tray.ts). The 208x109 source canvas is NOT scaled down into
 * the tile; clipping 44x44 shows only Dinosaurio's head and ears.
 *
 * Production art will replace this with state-specific close-up portraits.
 * `decorative` drops the accessible name where the row around it already says
 * what it is (History's rows).
 */
export function DinosaurioPortrait({ decorative = false }: { decorative?: boolean }) {
  return (
    <span
      className="panel-portrait"
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : "Dinosaurio, golden cat with green eyes"}
    >
      <img
        className="panel-portrait-source"
        src={SPRITE_URLS["idle-1.png"]}
        alt=""
        draggable={false}
        width={208}
        height={109}
      />
    </span>
  );
}
