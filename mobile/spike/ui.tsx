import type { ReactNode } from "react";
import { Platform, Pressable, StyleSheet, Text, useColorScheme, View, type StyleProp, type ViewStyle } from "react-native";

export type Theme = {
  readonly background: string;
  readonly card: string;
  readonly border: string;
  readonly text: string;
  readonly muted: string;
  readonly accent: string;
  readonly onAccent: string;
  readonly good: string;
  readonly bad: string;
};

const light: Theme = {
  background: "#f6f6f4", card: "#ffffff", border: "#d9d9d4", text: "#1b1b1a", muted: "#6b6b66",
  accent: "#2f5fd0", onAccent: "#ffffff", good: "#1f7a3d", bad: "#b3261e",
};
const dark: Theme = {
  background: "#111110", card: "#1c1c1a", border: "#34342f", text: "#ededea", muted: "#9c9c95",
  accent: "#7ea2ff", onAccent: "#0b1020", good: "#58c27d", bad: "#ff8a80",
};

export const useTheme = (): Theme => (useColorScheme() === "dark" ? dark : light);

/** The fixed-width face each platform ships. */
export const MONO = Platform.select({ ios: "Menlo", default: "monospace" });

export function Button({ label, onPress, disabled, quiet }: { label: string; onPress: () => void; disabled?: boolean; quiet?: boolean }) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        quiet ? { borderColor: theme.border, borderWidth: StyleSheet.hairlineWidth, backgroundColor: theme.card } : { backgroundColor: theme.accent },
        (pressed || disabled) && { opacity: 0.5 },
      ]}
    >
      <Text style={[styles.buttonLabel, { color: quiet ? theme.text : theme.onAccent }]}>{label}</Text>
    </Pressable>
  );
}

/** A titled group of rows. */
export function Section({ title, children, style }: { title?: string; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const theme = useTheme();
  return (
    <View style={[styles.section, { backgroundColor: theme.card, borderColor: theme.border }, style]}>
      {title ? <Text style={[styles.sectionTitle, { color: theme.muted }]}>{title}</Text> : null}
      {children}
    </View>
  );
}

/** One measurement: what it is, and its value in a fixed-width face so digits line up. */
export function Stat({ label, value, tone }: { label: string; value: string; tone?: "good" | "bad" }) {
  const theme = useTheme();
  return (
    <View style={styles.stat}>
      <Text style={[styles.statLabel, { color: theme.muted }]}>{label}</Text>
      <Text selectable style={[styles.statValue, { color: tone ? theme[tone] : theme.text }]}>{value}</Text>
    </View>
  );
}

export function Note({ children, tone }: { children: ReactNode; tone?: "good" | "bad" }) {
  const theme = useTheme();
  return <Text style={[styles.note, { color: tone ? theme[tone] : theme.muted }]}>{children}</Text>;
}

/** Milliseconds for a person to read: one decimal under ten, none above. */
export const ms = (value: number | null | undefined): string =>
  value == null || !Number.isFinite(value) ? "–" : `${value < 10 ? value.toFixed(1) : Math.round(value)} ms`;

const styles = StyleSheet.create({
  button: { minHeight: 44, paddingHorizontal: 16, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  buttonLabel: { fontSize: 16, fontWeight: "600" },
  section: { borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, padding: 12, gap: 8 },
  sectionTitle: { fontSize: 13, fontWeight: "600", textTransform: "uppercase", letterSpacing: 0.4 },
  stat: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", gap: 12 },
  statLabel: { fontSize: 15, flexShrink: 1 },
  statValue: { fontSize: 15, fontFamily: MONO, fontVariant: ["tabular-nums"], textAlign: "right", flexShrink: 1 },
  note: { fontSize: 14, lineHeight: 20 },
});
