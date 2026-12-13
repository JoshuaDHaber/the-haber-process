/** The app icon: a lowercase h whose arch is the bell hump and whose right leg is the tail past the line (forest, cream, mustard).
 *  Same drawing as pwa/icon.svg; the cream hairline keeps the forest tile's edge visible on the dark theme's forest background. */
export default function Logo({ size = 30 }: { size?: number }) {
  return (
    <svg className="logo" viewBox="0 0 140 140" width={size} height={size} aria-hidden="true">
      <rect x="1" y="1" width="138" height="138" rx="31" fill="#0f3d2e" stroke="color-mix(in srgb, #f4efe0 22%, transparent)" strokeWidth="2" />
      <g transform="translate(0 3)" fill="none" strokeWidth="18">
        <path d="M44 22V112" stroke="#f4efe0" />
        <path d="M44 72C48 44 96 36 96 72" stroke="#f4efe0" />
        <path d="M96 70V112" stroke="#f2c94c" />
      </g>
    </svg>
  );
}
