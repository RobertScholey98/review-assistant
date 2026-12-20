import { memo } from "react";
import { windowColours, type ThemeAppearance, type ThemeDefinition } from "../../core/appearance/reviewTheme";

/** Draw the guide, review and action bar with the same contrast correction as the real window. */
export const ThemePreview = memo(function ThemePreview({ theme, mode }: { theme: ThemeDefinition | null; mode: ThemeAppearance }) {
  const c = windowColours(theme, mode);
  return <svg viewBox="0 0 120 72" aria-hidden preserveAspectRatio="xMidYMid slice" className="block size-full">
    <rect width="120" height="72" fill={c.app} />
    <rect x="4" y="7" width="22" height="4" rx="2" fill={c.fg} opacity=".6" />
    <rect x="3" y="16" width="29" height="9" rx="2" fill={c.accent} opacity=".24" />
    {[19, 30, 38, 46].map((y, i) => <rect key={y} x="6" y={y} width={i === 2 ? 16 : 21} height="2.5" rx="1.25" fill={i ? c["fg-muted"] : c.accent} opacity={i ? ".54" : "1"} />)}
    <rect x="35" y="4" width="81" height="64" rx="4" fill={c.canvas} />
    <rect x="42" y="12" width="42" height="5" rx="2" fill={c.fg} />
    {[65, 57, 45].map((w, i) => <rect key={w} x="42" y={23 + i * 6} width={w} height="2.5" rx="1.25" fill={c["fg-muted"]} opacity=".55" />)}
    <rect x="42" y="44" width="67" height="17" rx="3" fill={c.card} stroke={c.border} />
    <rect x="47" y="51" width="25" height="3" rx="1.5" fill={c["fg-muted"]} opacity=".6" />
    <rect x="84" y="48" width="21" height="9" rx="2" fill={c.accent} />
  </svg>;
});
